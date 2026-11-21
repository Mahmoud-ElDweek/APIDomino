import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { lockedSpecPath, noLockError, readLock } from "./lock.js";
import type { Adapter, AdapterInput } from "./adapter.js";
import { ADAPTER_PROTOCOL_VERSION, externalAdapter } from "./adapter.js";
import { compileCheckAdapter } from "./adapters/compile-check.js";
import type { ApiDominoConfig, ConsumerConfig } from "./config.js";
import { endpointNodeId } from "./graph-ids.js";
import type { Change, Graph, GraphEdge, GraphNode, Report, SelectedTest, TestResult, Usage } from "./model.js";
import { REPORT_VERSION, UNMAPPED_CHANGE_ID } from "./model.js";
import { OasdiffProvider, type DiffProvider } from "./oasdiff/provider.js";
import { scoreRisk, verdictOf } from "./risk.js";
import { validateReport } from "./schema.js";
import { loadSpec } from "./spec-loader.js";
import { loadProjectEnv, type ProjectEnv } from "./sources/env.js";
import { isCI, resolveSource, type ResolvedSource, type SpecSource } from "./sources/index.js";
import { runVitestRelated } from "./tests/vitest.js";

export interface AnalyzeOptions {
  config: ApiDominoConfig;
  /** Spec refs given on the command line; they win over `config.spec` and resolve against `cwd`. */
  base?: string;
  head?: string;
  cwd?: string;
  /** Built-in adapters by name. `compile-check` is always available. */
  adapters?: Record<string, Adapter>;
  /** Run related tests (default true; `--no-tests` sets false). */
  runTests?: boolean;
  /** Allow external $refs in specs (default true). The dashboard sets false for uploads. */
  allowExternalRefs?: boolean;
  /** Specs that were already resolved (e.g. by `check`, so a remote source isn't fetched twice). */
  resolved?: { base?: ResolvedSource; head?: ResolvedSource };
  diffProvider?: DiffProvider;
  /** Progress lines (stderr in the CLI). */
  log?: (line: string) => void;
}

export interface AnalyzeResult {
  report: Report;
  /** Warnings from adapters and test runs; not part of the report contract. */
  diagnostics: string[];
}

export const UNMAPPED_CHANGE: Change = {
  id: UNMAPPED_CHANGE_ID,
  ruleId: "unmapped-compile-error",
  severity: "breaking",
  method: "",
  path: "",
  location: "endpoint",
  kind: "other",
  message: "New compiler errors that API Domino could not tie to a specific API change",
};

export function resolveAdapter(consumer: ConsumerConfig, adapters: Record<string, Adapter>): Adapter {
  if (consumer.command) {
    return externalAdapter(consumer.adapter ?? consumer.name, consumer.command, consumer.root, consumer.protocolVersion ?? 1);
  }
  const name = consumer.adapter!;
  const adapter = adapters[name];
  if (!adapter) {
    throw new Error(`Unknown adapter "${name}" for consumer "${consumer.name}". Built-in: ${Object.keys(adapters).join(", ")}.`);
  }
  return adapter;
}

/** `lock`: the spec copy saved by the last `sync` (separate repos). */
export function resolveLocked(config: ApiDominoConfig): ResolvedSource {
  const lock = readLock(config);
  if (!lock) throw noLockError(config);
  const path = lockedSpecPath(config, lock);
  if (!existsSync(path)) throw new Error(`The locked spec ${lock.specPath} (from ${config.lock.file}) is missing: run \`api-domino sync\`.`);
  return { ref: `lock:${lock.specPath}`, path, remote: false, notes: [] };
}

/**
 * Resolves base/head: CLI values against cwd, config values against the config directory.
 * `${env:...}` comes from the environment plus .env/.env.local in the config directory.
 */
export async function resolveSpecs(
  opts: Pick<AnalyzeOptions, "config" | "base" | "head" | "cwd" | "resolved">,
): Promise<{ base: ResolvedSource; head: ResolvedSource; notes: string[] }> {
  const env = loadProjectEnv(opts.config.dir);
  const [base, head] = await Promise.all([resolveSide(opts, "base", env), resolveSide(opts, "head", env)]);
  return { base, head, notes: env.notes };
}

/** Resolves one side (base or head) of the comparison. */
export async function resolveSide(
  opts: Pick<AnalyzeOptions, "config" | "base" | "head" | "cwd" | "resolved">,
  which: "base" | "head",
  env: ProjectEnv = loadProjectEnv(opts.config.dir),
): Promise<ResolvedSource> {
  const pre = opts.resolved?.[which];
  if (pre) return pre;
  const cli = opts[which];
  const cfg = opts.config.spec[which];
  if (cli === "lock" || (!cli && cfg === "lock")) return resolveLocked(opts.config);
  const ci = isCI();
  if (cli) return resolveSource(cli, { cwd: resolve(opts.cwd ?? process.cwd()), vars: env.vars, ci, where: `--${which}` });
  if (cfg) return resolveSource(cfg, { cwd: opts.config.dir, vars: env.vars, ci, where: `spec.${which}` });
  throw new Error(`No ${which} spec: pass --${which} or set spec.${which} in api-domino.config.yaml.`);
}

const STATUS_RANK = { fallen: 3, wobbling: 2, safe: 1 } as const;

export function mergeGraphs(graphs: Graph[]): Graph {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  for (const g of graphs) {
    for (const n of g.nodes) {
      const prev = nodes.get(n.id);
      if (!prev) nodes.set(n.id, { ...n });
      else if (n.status && (!prev.status || STATUS_RANK[n.status] > STATUS_RANK[prev.status])) prev.status = n.status;
    }
    for (const e of g.edges) edges.set(`${e.from}->${e.to}`, e);
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** Files of `consumer` reachable from `endpointId` in the graph (the change's chains). */
export function chainFiles(graph: Graph, endpointId: string, consumer: string): string[] {
  const out = new Map<string, string>();
  const next = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (!next.has(e.from)) next.set(e.from, []);
    next.get(e.from)!.push(e.to);
  }
  const prefix = `file:${consumer}:`;
  const seen = new Set([endpointId]);
  const queue = [endpointId];
  while (queue.length) {
    for (const to of next.get(queue.shift()!) ?? []) {
      if (seen.has(to)) continue;
      seen.add(to);
      queue.push(to);
      if (to.startsWith(prefix)) out.set(to, to.slice(prefix.length));
    }
  }
  return [...out.values()].sort();
}

interface TestOutcome {
  selected: SelectedTest[];
  results: TestResult[];
  failedByChange: Record<string, number>;
}

async function runTestsForConsumer(
  consumer: ConsumerConfig,
  config: ApiDominoConfig,
  graph: Graph,
  changes: Change[],
  headSpec: string,
  diagnostics: string[],
  log: (l: string) => void,
): Promise<TestOutcome> {
  const empty: TestOutcome = { selected: [], results: [], failedByChange: {} };
  const tests = consumer.tests ?? config.tests;
  if (!tests.enabled) return empty;
  if (tests.command !== "vitest") {
    diagnostics.push(`tests: runner "${tests.command}" is not supported in this POC (only "vitest"); tests skipped for ${consumer.name}.`);
    return empty;
  }
  const perChange = new Map<string, string[]>();
  for (const c of changes) {
    // Spec-level changes (no path) have no chain; unmapped usages hang off "endpoint:unmapped".
    if (c.id === UNMAPPED_CHANGE_ID) perChange.set(c.id, chainFiles(graph, endpointNodeId(undefined), consumer.name));
    else perChange.set(c.id, c.path ? chainFiles(graph, endpointNodeId(c), consumer.name) : []);
  }
  const all = [...new Set([...perChange.values()].flat())].sort();
  if (all.length === 0) return empty;

  const env = { API_DOMINO_SPEC: headSpec };
  log(`Running related tests for ${consumer.name} (${all.length} chain file(s))...`);
  const run = await runVitestRelated({ root: consumer.root, consumer: consumer.name, files: all, env });

  // Attribute failed tests to changes. With one distinct chain set, everything belongs to it;
  // otherwise select (without running) per distinct set.
  const distinct = new Map<string, string[]>();
  for (const files of perChange.values()) if (files.length) distinct.set(files.join("\n"), files);
  const relatedBySet = new Map<string, Set<string>>();
  for (const [key, files] of distinct) {
    if (distinct.size === 1) relatedBySet.set(key, new Set(run.selected));
    else relatedBySet.set(key, new Set((await runVitestRelated({ root: consumer.root, files, env, selectOnly: true })).selected));
  }
  const failedByChange: Record<string, number> = {};
  for (const [id, files] of perChange) {
    const related = relatedBySet.get(files.join("\n"));
    failedByChange[id] = related ? run.results.filter((r) => r.status === "failed" && related.has(r.file)).length : 0;
  }
  return { selected: run.selected.map((file) => ({ consumer: consumer.name, file })), results: run.results, failedByChange };
}

/** Related test files for changed files, without running any test (MCP `get_related_tests`). */
export async function selectRelatedTests(config: ApiDominoConfig, files: string[], consumerName?: string): Promise<string[]> {
  const consumers = consumerName ? config.consumers.filter((c) => c.name === consumerName) : config.consumers;
  if (consumers.length === 0) throw new Error(`No consumer named "${consumerName}" in the config.`);
  const multi = consumers.length > 1;
  const out: string[] = [];
  for (const c of consumers) {
    const tests = c.tests ?? config.tests;
    if (tests.command !== "vitest") throw new Error(`tests.command "${tests.command}" is not supported (only "vitest").`);
    const run = await runVitestRelated({ root: c.root, files, selectOnly: true });
    out.push(...run.selected.map((f) => (multi ? `${c.name}:${f}` : f)));
  }
  return out;
}

/** The whole pipeline: diff -> consumer analysis -> tests -> risk -> report. */
export async function analyze(opts: AnalyzeOptions): Promise<AnalyzeResult> {
  const log = opts.log ?? (() => {});
  const { config } = opts;
  const adapters: Record<string, Adapter> = { "compile-check": compileCheckAdapter, ...opts.adapters };
  const diagnostics: string[] = [];

  const refs = await resolveSpecs(opts);
  const allowExternalRefs = opts.allowExternalRefs ?? true;
  // Parse, convert (Swagger 2.0), bundle and validate before diffing: an invalid spec is a tool error.
  const [baseSpec, headSpec] = await Promise.all([
    loadSpec(refs.base.path, { label: "base", display: refs.base.ref, allowExternalRefs }),
    loadSpec(refs.head.path, { label: "head", display: refs.head.ref, allowExternalRefs }),
  ]);
  diagnostics.push(...refs.notes, ...(refs.base.notes ?? []), ...(refs.head.notes ?? []), ...baseSpec.notes, ...headSpec.notes);
  if (baseSpec.version !== headSpec.version) {
    diagnostics.push(`base spec is ${baseSpec.version === "2.0" ? "Swagger" : "OpenAPI"} ${baseSpec.version} and head is ${headSpec.version === "2.0" ? "Swagger" : "OpenAPI"} ${headSpec.version}: differences caused only by the version change may be reported.`);
  }
  const specs = { base: { ref: refs.base.ref, path: baseSpec.path }, head: { ref: refs.head.ref, path: headSpec.path } };
  log(`Diffing ${specs.base.ref} -> ${specs.head.ref}...`);
  const changes = await (opts.diffProvider ?? new OasdiffProvider({ allowExternalRefs })).diff(specs.base.path, specs.head.path);

  const usages: Usage[] = [];
  const graphs: Graph[] = [];
  if (changes.length > 0) {
    for (const consumer of config.consumers) {
      const adapter = resolveAdapter(consumer, adapters);
      log(`Analyzing consumer ${consumer.name} with ${adapter.name}...`);
      const input: AdapterInput = {
        protocolVersion: ADAPTER_PROTOCOL_VERSION,
        consumer: { name: consumer.name, root: consumer.root, options: consumer.options },
        specs: { base: specs.base.path, head: specs.head.path },
        changes,
      };
      const out = await adapter.analyze(input);
      usages.push(...out.usages);
      graphs.push(out.graph);
      diagnostics.push(...out.diagnostics.map((d) => `[${consumer.name}] ${d}`));
    }
  }

  // Usages must point at a known change; anything else becomes the synthetic "unmapped" change.
  const known = new Set(changes.map((c) => c.id));
  for (const u of usages) {
    if (u.changeId !== UNMAPPED_CHANGE_ID && !known.has(u.changeId)) {
      diagnostics.push(`usage ${u.file}:${u.line} referenced unknown change ${u.changeId}; reported as unmapped.`);
      u.changeId = UNMAPPED_CHANGE_ID;
    }
  }
  const allChanges = usages.some((u) => u.changeId === UNMAPPED_CHANGE_ID) ? [...changes, UNMAPPED_CHANGE] : changes;
  const graph = mergeGraphs(graphs);

  const selected: SelectedTest[] = [];
  const results: TestResult[] = [];
  const failedByChange: Record<string, number> = {};
  if (opts.runTests !== false && allChanges.length > 0) {
    for (const consumer of config.consumers) {
      const t = await runTestsForConsumer(consumer, config, graph, allChanges, specs.head.path, diagnostics, log);
      selected.push(...t.selected);
      results.push(...t.results);
      for (const [id, n] of Object.entries(t.failedByChange)) failedByChange[id] = (failedByChange[id] ?? 0) + n;
    }
  }

  const risk = scoreRisk(allChanges, usages, failedByChange);
  const fileKey = (u: Usage) => `${u.consumer}:${u.file}`;
  const fallenFiles = new Set(usages.filter((u) => u.confidence === "confirmed").map(fileKey));
  const wobblingFiles = new Set(usages.filter((u) => u.confidence === "potential").map(fileKey).filter((f) => !fallenFiles.has(f)));

  const report: Report = {
    version: REPORT_VERSION,
    generatedAt: new Date().toISOString(),
    base: specs.base.ref,
    head: specs.head.ref,
    changes: allChanges,
    usages,
    graph,
    tests: { selected, results },
    risk,
    summary: {
      firstDominoes: allChanges.length,
      fallen: fallenFiles.size,
      wobbling: wobblingFiles.size,
      relatedTests: selected.length,
      failedTests: results.filter((r) => r.status === "failed").length,
      verdict: verdictOf(allChanges, usages, results),
    },
    diagnostics,
  };
  return { report: validateReport(report), diagnostics };
}
