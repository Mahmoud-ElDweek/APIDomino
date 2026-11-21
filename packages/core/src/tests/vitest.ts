import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { TestResult } from "../model.js";
import { exec } from "../exec.js";
import { toPosix } from "../workspace.js";

/** The subset of Vitest's JSON reporter output that API Domino reads (observed with Vitest 5.1.1). */
export interface VitestJson {
  success?: boolean;
  testResults: Array<{
    name: string;
    status: string;
    message?: string;
    assertionResults: Array<{
      fullName?: string;
      title: string;
      ancestorTitles?: string[];
      status: string;
      failureMessages?: string[] | null;
    }>;
  }>;
}

export interface ParsedTestRun {
  /** Test files that were part of the run, relative to the consumer root. */
  selected: string[];
  results: TestResult[];
}

function rel(root: string, file: string): string {
  const f = file.replace(/\\/g, "/");
  const r = root.replace(/\\/g, "/").replace(/\/$/, "");
  if (f.toLowerCase().startsWith(`${r.toLowerCase()}/`)) return f.slice(r.length + 1);
  return toPosix(isAbsolute(file) ? relative(root, file) : file);
}

function status(s: string): TestResult["status"] {
  if (s === "passed") return "passed";
  if (s === "failed") return "failed";
  return "skipped"; // pending, skipped, todo, disabled
}

/** Parses Vitest's `--reporter=json` output. */
export function parseVitestJson(json: VitestJson, root: string, consumer = "app"): ParsedTestRun {
  const selected: string[] = [];
  const results: TestResult[] = [];
  for (const file of json.testResults ?? []) {
    const f = rel(root, file.name);
    selected.push(f);
    for (const a of file.assertionResults ?? []) {
      const name = a.fullName ?? [...(a.ancestorTitles ?? []), a.title].join(" > ");
      const r: TestResult = { consumer, file: f, name, status: status(a.status) };
      const msg = (a.failureMessages ?? []).join("\n").split("\n")[0]?.trim();
      if (r.status === "failed" && msg) r.message = msg;
      results.push(r);
    }
    // A file that failed to load has no assertions; report it as one failed test so it is never hidden.
    if ((file.assertionResults ?? []).length === 0 && file.status === "failed") {
      results.push({ consumer, file: f, name: "(test file failed to run)", status: "failed", message: file.message?.split("\n")[0] });
    }
  }
  return { selected: [...new Set(selected)].sort(), results };
}

/** Locates the consumer's own Vitest CLI entry. */
export function findVitest(root: string): string | undefined {
  try {
    const req = createRequire(join(root, "package.json"));
    const pkgPath = req.resolve("vitest/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { bin?: string | Record<string, string> };
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.vitest;
    return bin ? join(dirname(pkgPath), bin) : undefined;
  } catch {
    return undefined;
  }
}

/** A test-name pattern no real test matches: files are collected (so selected) but no test runs. */
const SELECT_ONLY_PATTERN = "^api-domino:select-only$";

export interface VitestRunOptions {
  root: string;
  /** Consumer name recorded on each TestResult. */
  consumer?: string;
  /** Changed / chain files, relative to root. */
  files: string[];
  /** Extra environment, e.g. API_DOMINO_SPEC. */
  env?: Record<string, string>;
  /** Only select related test files; do not execute any test body. */
  selectOnly?: boolean;
  timeoutMs?: number;
}

/** Runs `vitest related <files> --run --reporter=json --outputFile=<tmp>` in the consumer root. */
export async function runVitestRelated(opts: VitestRunOptions): Promise<ParsedTestRun> {
  if (opts.files.length === 0) return { selected: [], results: [] };
  const vitest = findVitest(opts.root);
  if (!vitest) throw new Error(`Vitest is not installed in ${opts.root} (needed for test selection).`);
  const dir = await mkdtemp(join(tmpdir(), "api-domino-vitest-"));
  const out = join(dir, "results.json");
  try {
    const args = [vitest, "related", ...opts.files, "--run", "--passWithNoTests", "--reporter=json", `--outputFile=${out}`];
    if (opts.selectOnly) args.push("-t", SELECT_ONLY_PATTERN);
    const res = await exec(process.execPath, args, {
      cwd: opts.root,
      env: { ...process.env, ...opts.env, CI: "1", NO_COLOR: "1" },
      timeoutMs: opts.timeoutMs ?? 600_000,
    });
    if (!existsSync(out)) {
      throw new Error(`Vitest did not write a report (exit ${res.code}): ${(res.stderr || res.stdout).trim().slice(0, 800)}`);
    }
    return parseVitestJson(JSON.parse(await readFile(out, "utf8")) as VitestJson, opts.root, opts.consumer);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
