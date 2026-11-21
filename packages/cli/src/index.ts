import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  MIN_NODE_VERSION,
  OASDIFF_VERSION,
  analyze,
  compileCheckAdapter,
  defaultConfig,
  ensureOasdiff,
  exec,
  findConfig,
  findVitest,
  describeSource,
  formatReport,
  isCI,
  loadProjectEnv,
  loadSpec,
  redact,
  resolveSource,
  isSupportedNode,
  nodeVersionError,
  loadConfig,
  resolveConfig,
  oasdiffAssetName,
  serveAdapterOverStdio,
  shouldFail,
  toJson,
  userCacheDir,
  type Adapter,
  type ApiDominoConfig,
  type FailOn,
  type ReportFormat,
} from "@api-domino/core";
import { findVueTsc, typescriptVueAdapter } from "@api-domino/adapter-typescript-vue";

export const VERSION = "0.1.0";

/** Adapters that ship with the CLI. */
export const builtinAdapters: Record<string, Adapter> = {
  "typescript-vue": typescriptVueAdapter,
  "compile-check": compileCheckAdapter,
};

export interface Io {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  stdin?: NodeJS.ReadableStream;
}

const defaultIo = (): Io => ({
  stdout: (t) => process.stdout.write(t),
  stderr: (t) => process.stderr.write(t),
  cwd: process.cwd(),
  stdin: process.stdin,
});

const HELP = `api-domino ${VERSION}: know what falls before you push.

Usage:
  api-domino analyze [--base <spec>] [--head <spec>] [--config api-domino.config.yaml]
                     [--format json|md|agent] [--out <file>] [--json-out <file>]
                     [--no-tests] [--fail-on blocked|review-required|never] [--quiet]
  api-domino adapter <name>     Run a built-in adapter over the stdin/stdout protocol
  api-domino doctor [--install] Check oasdiff, node, git and the config; --install downloads oasdiff

A spec is a file path or git:<ref>:<path> (e.g. git:main:specs/openapi.yaml).
Exit codes: 0 safe, 1 verdict reached failOn (default: blocked), 2 tool error.
`;

async function writeOut(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, redact(text), "utf8");
}

async function cmdAnalyze(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      base: { type: "string" },
      head: { type: "string" },
      config: { type: "string" },
      format: { type: "string", default: "md" },
      out: { type: "string" },
      "json-out": { type: "string" },
      "no-tests": { type: "boolean", default: false },
      "fail-on": { type: "string" },
      quiet: { type: "boolean", default: false },
    },
    strict: true,
  });
  const format = values.format as ReportFormat;
  if (!["json", "md", "agent"].includes(format)) throw new Error(`--format must be json, md or agent (got "${format}").`);
  const failOnArg = values["fail-on"] as FailOn | undefined;
  if (failOnArg && !["blocked", "review-required", "never"].includes(failOnArg)) {
    throw new Error(`--fail-on must be blocked, review-required or never (got "${failOnArg}").`);
  }
  const config = resolveConfig(io.cwd, values.config, values.quiet ? undefined : io.stderr);
  const { report, diagnostics } = await analyze({
    config,
    base: values.base,
    head: values.head,
    cwd: io.cwd,
    adapters: builtinAdapters,
    runTests: !values["no-tests"],
    log: values.quiet ? undefined : (l) => io.stderr(`${l}\n`),
  });
  const text = formatReport(report, format, diagnostics);
  if (values.out) await writeOut(resolve(io.cwd, values.out), text);
  else io.stdout(text);
  if (values["json-out"]) await writeOut(resolve(io.cwd, values["json-out"]), toJson(report));
  if (!values.quiet && format === "json" && diagnostics.length) io.stderr(diagnostics.map((d) => `note: ${d}\n`).join(""));
  if (!values.quiet) {
    const s = report.summary;
    io.stderr(`api-domino: ${s.verdict} (${s.firstDominoes} first dominoes, ${s.fallen} fallen, ${s.wobbling} wobbling, ${s.failedTests} failed tests)\n`);
  }
  return shouldFail(report.summary.verdict, failOnArg ?? config.failOn) ? 1 : 0;
}

async function cmdAdapter(args: string[], io: Io): Promise<number> {
  const name = args[0];
  const adapter = name ? builtinAdapters[name] : undefined;
  if (!adapter) throw new Error(`Unknown adapter "${name ?? ""}". Built-in: ${Object.keys(builtinAdapters).join(", ")}.`);
  await serveAdapterOverStdio(adapter, io.stdin ?? process.stdin, io.stdout);
  return 0;
}

async function cmdDoctor(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({ args, options: { install: { type: "boolean", default: false }, config: { type: "string" } } });
  let problems = 0;
  const ok = (t: string) => io.stdout(`[ok]      ${t}\n`);
  const warn = (t: string) => io.stdout(`[warn]    ${t}\n`);
  const bad = (t: string) => {
    problems++;
    io.stdout(`[missing] ${t}\n`);
  };

  if (isSupportedNode()) ok(`node ${process.versions.node} (minimum ${MIN_NODE_VERSION})`);
  else bad(nodeVersionError());

  try {
    const git = await exec("git", ["--version"]);
    if (git.code === 0) ok(git.stdout.trim());
    else bad("git: not working (needed for git:<ref>:<path> specs)");
  } catch {
    bad("git: not found on PATH (needed for git:<ref>:<path> specs)");
  }

  const envPath = process.env.API_DOMINO_OASDIFF_PATH;
  const cached = join(userCacheDir(), `oasdiff-${OASDIFF_VERSION}`, process.platform === "win32" ? "oasdiff.exe" : "oasdiff");
  if (envPath) {
    if (existsSync(envPath)) ok(`oasdiff from API_DOMINO_OASDIFF_PATH: ${envPath}`);
    else bad(`API_DOMINO_OASDIFF_PATH points to a missing file: ${envPath}`);
  } else if (existsSync(cached)) ok(`oasdiff v${OASDIFF_VERSION}: ${cached}`);
  else if (values.install) {
    try {
      ok(`oasdiff v${OASDIFF_VERSION} installed: ${await ensureOasdiff({ log: (l) => io.stderr(`${l}\n`) })}`);
    } catch (err) {
      bad(`oasdiff download failed: ${(err as Error).message}`);
    }
  } else {
    try {
      warn(`oasdiff v${OASDIFF_VERSION} not cached yet; it downloads on first analyze (${oasdiffAssetName(process.platform, process.arch)}), or run: api-domino doctor --install`);
    } catch (err) {
      bad((err as Error).message);
    }
  }

  let config: ApiDominoConfig | undefined;
  try {
    const found = values.config ? resolve(io.cwd, values.config) : findConfig(io.cwd);
    if (found) {
      config = loadConfig(found);
      ok(`config: ${found}`);
    } else {
      warn("config: no api-domino.config.yaml found (the default single typescript-vue consumer would be used)");
      config = defaultConfig(io.cwd);
    }
  } catch (err) {
    bad(`config: ${(err as Error).message}`);
  }

  for (const c of config?.consumers ?? []) {
    const label = `consumer "${c.name}"`;
    if (!existsSync(c.root)) {
      bad(`${label}: root does not exist: ${c.root}`);
      continue;
    }
    if (c.command) ok(`${label}: external adapter: ${c.command.join(" ")}`);
    else if (!builtinAdapters[c.adapter!]) bad(`${label}: unknown adapter "${c.adapter}"`);
    else ok(`${label}: adapter ${c.adapter} at ${c.root}`);
    if (c.adapter === "typescript-vue" && !c.command) {
      if (!existsSync(join(c.root, "node_modules"))) bad(`${label}: no node_modules (install dependencies; the typed check needs them)`);
      if (!findVueTsc(c.root)) bad(`${label}: vue-tsc not found`);
      const types = String(c.options.generatedTypesPath ?? "src/api/schema.d.ts");
      if (!existsSync(join(c.root, types))) warn(`${label}: generated types not found at ${types}`);
    }
    const tests = c.tests ?? config!.tests;
    if (tests.enabled) {
      if (tests.command !== "vitest") bad(`${label}: tests.command "${tests.command}" is not supported (only vitest)`);
      else if (!findVitest(c.root)) bad(`${label}: vitest not installed (use --no-tests or tests.enabled: false)`);
      else ok(`${label}: vitest found`);
    }
  }
  if (config) {
    const env = loadProjectEnv(config.dir);
    for (const note of env.notes) warn(note);
    for (const which of ["base", "head"] as const) {
      const source = config.spec[which];
      if (!source) {
        warn(`spec.${which} not set in config (pass --${which})`);
        continue;
      }
      // Reachable, authenticated and parseable: resolve the source and load the spec, like analyze does.
      const label = `spec.${which}: ${describeSource(source)}`;
      try {
        const resolved = await resolveSource(source, { cwd: config.dir, vars: env.vars, ci: isCI(), where: `spec.${which}` });
        const loaded = await loadSpec(resolved.path, { label: which, display: resolved.ref });
        const how = resolved.remote ? (resolved.notes?.length ? "cached copy (source unreachable)" : "reachable") : "found";
        ok(`${label} (${how}, valid ${loaded.version === "2.0" ? "Swagger" : "OpenAPI"} ${loaded.version})`);
        for (const note of [...(resolved.notes ?? []), ...loaded.notes]) warn(note);
      } catch (err) {
        bad(`${label}: ${(err as Error).message}`);
      }
    }
  }
  io.stdout(problems ? `\n${problems} problem(s) found.\n` : "\nAll checks passed.\n");
  return problems ? 1 : 0;
}

/** Every byte the CLI prints goes through redact(): no credential can reach stdout or stderr. */
function safeIo(io: Io): Io {
  return { ...io, stdout: (t) => io.stdout(redact(t)), stderr: (t) => io.stderr(redact(t)) };
}

/** Entry point. Returns the process exit code: 0 safe, 1 failOn reached, 2 tool error. */
export async function main(argv: string[], rawIo: Io = defaultIo()): Promise<number> {
  const io = safeIo(rawIo);
  const [command, ...rest] = argv;
  if (!isSupportedNode() && command !== "doctor") {
    io.stderr(`api-domino: ${nodeVersionError()}\n`);
    return 2;
  }
  try {
    if (!command || command === "--help" || command === "-h" || command === "help") {
      io.stdout(HELP);
      return command ? 0 : 2;
    }
    if (command === "--version" || command === "-v") {
      io.stdout(`${VERSION}\n`);
      return 0;
    }
    if (command === "analyze") return await cmdAnalyze(rest, io);
    if (command === "adapter") return await cmdAdapter(rest, io);
    if (command === "doctor") return await cmdDoctor(rest, io);
    io.stderr(`api-domino: unknown command "${command}"\n\n${HELP}`);
    return 2;
  } catch (err) {
    io.stderr(`api-domino: ${(err as Error).message}\nRun \`api-domino doctor\` to check your setup.\n`);
    return 2;
  }
}
