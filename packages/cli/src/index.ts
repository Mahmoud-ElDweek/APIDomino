import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  MIN_NODE_VERSION,
  OASDIFF_VERSION,
  analyze,
  check,
  sync,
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
  toAppDashboard,
  toJson,
  userCacheDir,
  type Adapter,
  type AnalyzeResult,
  type AppDashboard,
  type ApiDominoConfig,
  type FailOn,
  type ReportFormat,
} from "@api-dominoo/core";
import { findVueTsc, typescriptVueAdapter } from "@api-dominoo/adapter-typescript-vue";
import { renderDashboardHtml } from "./html.js";

export const VERSION = "0.2.0";

export { builtinAdapters } from "./adapters.js";
import { builtinAdapters } from "./adapters.js";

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
  api-domino init [--spec <url|file>] [--yes] [--name <app>]
                                Set up this Vite + Vue app: config, the dashboard plugin, the first sync
  api-domino analyze [--base <spec>] [--head <spec>] [--config api-domino.config.yaml]
                     [--format md|agent|json|html] [--out <file>] [--json-out <file>]
                     [--no-tests] [--fail-on blocked|review-required|never] [--quiet]
  api-domino check [--head <spec>] [--config <file>] [--format json|md|agent] [--no-tests] ...
                                The live spec source (spec.head) against api-domino.lock.json; changes nothing
  api-domino sync [--dry-run] [--no-tests] [--config <file>]
                                Show the check, then save the spec, regenerate types and update the lock
  api-domino ui [--spec <url|file>] [--port 4400] [--no-open]
                                The backend's page: what your current spec breaks in each frontend app
  api-domino adapter <name>     Run a built-in adapter over the stdin/stdout protocol
  api-domino doctor [--install] Check oasdiff, node, git and the config; --install downloads oasdiff

A spec is a file path, git:<ref>:<path> (e.g. git:main:specs/openapi.yaml), an https:// URL, or "lock".
Remote sources (url, git, npm) and credentials: see docs/SPEC-SOURCES.md.
Exit codes: 0 safe, 1 verdict reached failOn (default: blocked), 2 tool error.
`;

async function writeOut(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, redact(text), "utf8");
}

const reportOptions = {
  config: { type: "string" },
  head: { type: "string" },
  format: { type: "string", default: "md" },
  out: { type: "string" },
  "json-out": { type: "string" },
  "no-tests": { type: "boolean", default: false },
  "fail-on": { type: "string" },
  quiet: { type: "boolean", default: false },
} as const;

type ReportValues = { format?: string; out?: string; "json-out"?: string; "fail-on"?: string; quiet?: boolean };
type OutFormat = ReportFormat | "html";

function parseFormat(values: ReportValues): { format: OutFormat; failOn?: FailOn } {
  const format = (values.format ?? "md") as OutFormat;
  if (!["json", "md", "agent", "html"].includes(format)) throw new Error(`--format must be json, md, agent or html (got "${format}").`);
  const failOn = values["fail-on"] as FailOn | undefined;
  if (failOn && !["blocked", "review-required", "never"].includes(failOn)) {
    throw new Error(`--fail-on must be blocked, review-required or never (got "${failOn}").`);
  }
  return { format, failOn };
}

const appName = (config: ApiDominoConfig) => config.consumers.map((c) => c.name).join(", ");

/** --format html: the dashboard page with the result inside, one file to open or share. */
async function writeHtml(dashboard: AppDashboard, values: ReportValues, io: Io): Promise<void> {
  const file = resolve(io.cwd, values.out ?? "api-domino-report.html");
  await writeOut(file, renderDashboardHtml(dashboard));
  if (!values.quiet) io.stderr(`api-domino: wrote ${file}; open it in a browser.\n`);
}

/** Prints or writes a report and returns the exit code for the verdict. */
async function emitReport(result: AnalyzeResult, values: ReportValues, config: ApiDominoConfig, io: Io, lock?: AppDashboard["lock"]): Promise<number> {
  const { report, diagnostics } = result;
  const { format, failOn } = parseFormat(values);
  if (format === "html") {
    await writeHtml(toAppDashboard({ app: appName(config), mode: "snapshot", source: report.head, lock, upToDate: false, report }), values, io);
  } else {
    const text = formatReport(report, format, diagnostics);
    if (values.out) await writeOut(resolve(io.cwd, values.out), text);
    else io.stdout(text);
  }
  if (values["json-out"]) await writeOut(resolve(io.cwd, values["json-out"]), toJson(report));
  if (!values.quiet && format === "json" && diagnostics.length) io.stderr(diagnostics.map((d) => `note: ${d}\n`).join(""));
  if (!values.quiet) {
    const s = report.summary;
    io.stderr(`api-domino: ${s.verdict} (${s.firstDominoes} first dominoes, ${s.fallen} fallen, ${s.wobbling} wobbling, ${s.failedTests} failed tests)\n`);
  }
  return shouldFail(report.summary.verdict, failOn ?? config.failOn) ? 1 : 0;
}

const logTo = (values: { quiet?: boolean }, io: Io) => (values.quiet ? undefined : (l: string) => io.stderr(`${l}\n`));

async function cmdAnalyze(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({ args, options: { ...reportOptions, base: { type: "string" } }, strict: true });
  parseFormat(values);
  const config = resolveConfig(io.cwd, values.config, values.quiet ? undefined : io.stderr);
  const result = await analyze({
    config,
    base: values.base,
    head: values.head,
    cwd: io.cwd,
    adapters: builtinAdapters,
    runTests: !values["no-tests"],
    log: logTo(values, io),
  });
  return emitReport(result, values, config, io);
}

/** `check`: the live spec source against the lock (separate repos). Changes nothing. */
async function cmdCheck(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({ args, options: reportOptions, strict: true });
  const { format } = parseFormat(values);
  const config = resolveConfig(io.cwd, values.config, values.quiet ? undefined : io.stderr);
  const r = await check({ config, head: values.head, cwd: io.cwd, adapters: builtinAdapters, runTests: !values["no-tests"], log: logTo(values, io) });
  if (r.upToDate || !r.analysis) {
    if (format === "html") await writeHtml(toAppDashboard({ app: appName(config), mode: "snapshot", source: r.head.ref, lock: r.lock, upToDate: true }), values, io);
    else if (format === "json") io.stdout(`${JSON.stringify({ upToDate: true, lock: r.lock }, null, 2)}\n`);
    else io.stdout(`api-domino: up to date. ${r.head.ref} matches ${r.lock.specPath} (sha256 ${r.lock.sha256.slice(0, 12)}, synced ${r.lock.fetchedAt}).\n`);
    return 0;
  }
  return emitReport(r.analysis, values, config, io, r.lock);
}

/** `sync`: show the check result, then save the live spec, regenerate types and update the lock. */
async function cmdSync(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { config: reportOptions.config, head: reportOptions.head, "dry-run": { type: "boolean", default: false }, "no-tests": reportOptions["no-tests"], format: { type: "string", default: "agent" }, quiet: reportOptions.quiet },
    strict: true,
  });
  const { format: parsed } = parseFormat(values);
  if (parsed === "html") throw new Error("sync prints a short summary; for the dashboard page use `api-domino check --format html`.");
  const format = parsed;
  const config = resolveConfig(io.cwd, values.config, values.quiet ? undefined : io.stderr);
  const r = await sync({
    config,
    head: values.head,
    cwd: io.cwd,
    adapters: builtinAdapters,
    runTests: !values["no-tests"],
    dryRun: values["dry-run"],
    log: values.quiet ? undefined : (l) => io.stderr(`${l}
`),
  });
  if (r.upToDate) {
    io.stdout(`api-domino: already up to date with ${r.lock.source}; nothing to sync.
`);
    return 0;
  }
  if (r.check?.analysis) io.stdout(formatReport(r.check.analysis.report, format, r.check.analysis.diagnostics));
  else io.stdout(`api-domino: no lock yet; saving the current spec from ${r.lock.source}.
`);
  for (const note of r.notes) io.stdout(`note: ${note}
`);
  const verb = r.dryRun ? "Would write" : "Wrote";
  io.stdout(`${verb}: ${r.files.join(", ")}${r.dryRun ? " (dry run: nothing was changed)" : ` (lock sha256 ${r.lock.sha256.slice(0, 12)})`}
`);
  return 0;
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

/** `ui`: the backend's page. One row per frontend app: what the current spec breaks in it. */
async function cmdUi(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: "string", default: "4400" },
      spec: { type: "string" },
      config: { type: "string" },
      "no-open": { type: "boolean", default: false },
    },
    strict: true,
  });
  const { BackendUi } = await import("./ui-server.js");
  const ui = new BackendUi({ cwd: io.cwd, port: Number(values.port), spec: values.spec, configFile: values.config, log: (l) => io.stderr(`${l}\n`) });
  const url = await ui.start();
  io.stdout(`\n  API Domino (backend): ${url}\n  Add your frontend apps there. Press Ctrl+C to stop.\n\n`);
  if (!values["no-open"] && !isCI()) openBrowser(url);
  await new Promise<void>((done) => {
    const stop = () => void ui.stop().then(done);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

/** `init`: one question (where is the backend's spec?), then config, Vite plugin and first sync. */
async function cmdInit(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { spec: { type: "string" }, yes: { type: "boolean", short: "y", default: false }, name: { type: "string" } },
    strict: true,
  });
  const { runInit, readLine } = await import("./init.js");
  const stdin = io.stdin;
  const interactive = !values.yes && !isCI() && !!stdin;
  const r = await runInit({
    cwd: io.cwd,
    spec: values.spec,
    yes: values.yes,
    name: values.name,
    adapters: builtinAdapters,
    log: (l) => io.stderr(`${l}\n`),
    ask: interactive
      ? async (q) => {
          io.stderr(q);
          return readLine(stdin);
        }
      : undefined,
  });
  const next = r.vite.status === "added" || r.vite.status === "already" ? "npm run dev, then open the API Domino link Vite prints (/__api-domino/)" : "npx api-domino check";
  io.stdout(`\n  API Domino is set up for "${r.name}" (backend spec: ${r.spec}).\n  Next: ${next}\n\n`);
  return 0;
}

/** Opens a URL in the default browser (best effort, no shell string building). */
function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd as string, args as string[], { stdio: "ignore", detached: true, windowsHide: true }).unref();
  } catch {
    /* no browser: the URL is printed */
  }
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
    if (command === "init") return await cmdInit(rest, io);
    if (command === "analyze") return await cmdAnalyze(rest, io);
    if (command === "check") return await cmdCheck(rest, io);
    if (command === "sync") return await cmdSync(rest, io);
    if (command === "ui") return await cmdUi(rest, io);
    if (command === "adapter") return await cmdAdapter(rest, io);
    if (command === "doctor") return await cmdDoctor(rest, io);
    io.stderr(`api-domino: unknown command "${command}"\n\n${HELP}`);
    return 2;
  } catch (err) {
    io.stderr(`api-domino: ${(err as Error).message}\nRun \`api-domino doctor\` to check your setup.\n`);
    return 2;
  }
}
