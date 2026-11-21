import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Adapter, AdapterInput, AdapterOutput } from "../adapter.js";
import type { GraphEdge, GraphNode, Usage } from "../model.js";
import { UNMAPPED_CHANGE_ID } from "../model.js";
import { exec, splitCommand } from "../exec.js";
import { copyConsumer, toPosix } from "../workspace.js";
import { endpointNodeId, fileNodeId } from "../graph-ids.js";
import { mapErrorToChange, newErrors, type CompilerError } from "./compiler-errors.js";

/**
 * Options of the generic `compile-check` adapter (proves "any stack"):
 * generate code from a spec, compile, and diff compiler errors between base and head.
 */
export interface CompileCheckOptions {
  /** Generator command line; `{spec}` and `{out}` are replaced with absolute paths. */
  generate: string;
  /** Output path for generated code, relative to the consumer root. */
  out: string;
  /** Compiler command line, run in the consumer copy. */
  compile: string;
  /** Regex with named groups `file` and `line` (optional `message`), applied to stdout + stderr. */
  errorPattern: string;
  timeoutMs?: number;
}

export function parseCompileCheckOptions(raw: Record<string, unknown>): CompileCheckOptions {
  for (const key of ["generate", "out", "compile", "errorPattern"] as const) {
    if (typeof raw[key] !== "string" || raw[key] === "") {
      throw new Error(`compile-check adapter: option "${key}" (string) is required.`);
    }
  }
  const pattern = raw.errorPattern as string;
  if (!pattern.includes("(?<file>") || !pattern.includes("(?<line>")) {
    throw new Error('compile-check adapter: errorPattern needs named groups "file" and "line".');
  }
  return {
    generate: raw.generate as string,
    out: raw.out as string,
    compile: raw.compile as string,
    errorPattern: pattern,
    timeoutMs: typeof raw.timeoutMs === "number" ? raw.timeoutMs : undefined,
  };
}

/** Extracts errors with the configured pattern. File paths are made relative to `cwd`. */
export function parseErrors(output: string, pattern: string, cwd: string): CompilerError[] {
  const re = new RegExp(pattern, "gm");
  const out: CompilerError[] = [];
  for (const m of output.matchAll(re)) {
    const file = m.groups?.file;
    const line = Number(m.groups?.line);
    if (!file || !Number.isFinite(line)) continue;
    const rel = isAbsolute(file) ? relative(cwd, file) : file;
    out.push({ file: toPosix(rel), line, message: (m.groups?.message ?? m[0]).trim() });
  }
  return out;
}

async function run(commandLine: string, vars: Record<string, string>, cwd: string, timeoutMs?: number) {
  const argv = splitCommand(commandLine).map((a) => a.replace(/\{(\w+)\}/g, (all, k: string) => vars[k] ?? all));
  const [program, ...args] = argv;
  if (!program) throw new Error(`Empty command: ${commandLine}`);
  // "node" always means the Node running API Domino, so it works the same on every OS.
  const bin = program === "node" ? process.execPath : program;
  return exec(bin, args, { cwd, timeoutMs: timeoutMs ?? 300_000 });
}

function sourceLine(root: string, file: string, line: number): string {
  try {
    return readFileSync(join(root, file), "utf8").split(/\r?\n/)[line - 1] ?? "";
  } catch {
    return "";
  }
}

export const compileCheckAdapter: Adapter = {
  name: "compile-check",
  async analyze(input: AdapterInput): Promise<AdapterOutput> {
    const opts = parseCompileCheckOptions(input.consumer.options);
    const diagnostics: string[] = [];
    const copy = await copyConsumer(input.consumer.root);
    try {
      const out = resolve(copy.dir, opts.out);
      await mkdir(dirname(out), { recursive: true });
      const errorsFor = async (spec: string, label: string): Promise<CompilerError[]> => {
        const gen = await run(opts.generate, { spec, out }, copy.dir, opts.timeoutMs);
        if (gen.code !== 0) throw new Error(`compile-check: generate (${label}) failed: ${gen.stderr.trim() || gen.stdout.trim()}`);
        if (!existsSync(out)) throw new Error(`compile-check: generate (${label}) did not write ${opts.out}`);
        const res = await run(opts.compile, {}, copy.dir, opts.timeoutMs);
        return parseErrors(`${res.stdout}\n${res.stderr}`, opts.errorPattern, copy.dir);
      };
      const baseline = await errorsFor(input.specs.base, "base");
      const head = await errorsFor(input.specs.head, "head");
      if (baseline.length > 0) diagnostics.push(`compile-check: ${baseline.length} pre-existing error(s) ignored (baseline).`);

      const usages: Usage[] = [];
      const nodes = new Map<string, GraphNode>();
      const edges: GraphEdge[] = [];
      for (const err of newErrors(baseline, head)) {
        const mapping = mapErrorToChange(err, input.changes, sourceLine(copy.dir, err.file, err.line));
        const changeId = mapping?.change.id ?? UNMAPPED_CHANGE_ID;
        usages.push({
          changeId,
          consumer: input.consumer.name,
          file: err.file,
          line: err.line,
          confidence: "confirmed",
          strategy: "compile-check",
          evidence: err.message,
        });
        const endpointId = endpointNodeId(mapping?.change);
        const fileId = fileNodeId(input.consumer.name, err.file);
        nodes.set(endpointId, { id: endpointId, kind: "endpoint", label: endpointId.slice("endpoint:".length) });
        nodes.set(fileId, { id: fileId, kind: "file", label: err.file, status: "fallen" });
        if (!edges.some((e) => e.from === endpointId && e.to === fileId)) {
          edges.push({ from: endpointId, to: fileId, kind: "uses-field" });
        }
      }
      return { usages, graph: { nodes: [...nodes.values()], edges }, diagnostics };
    } finally {
      await copy.dispose();
    }
  },
};
