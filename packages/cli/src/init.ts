import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { stringify } from "yaml";
import { CONFIG_FILE, isCI, loadConfig, loadProjectEnv, loadSpec, resolveSource, sync, type Adapter } from "@api-dominoo/core";
import { detectSpecFile, detectSpecUrl } from "./spec-detect.js";

/**
 * `api-domino init`: sets up a Vite + Vue app in one step. Asks one question (where the backend's
 * spec is, pre-filled when a backend is running locally), then writes api-domino.config.yaml, adds
 * the plugin to vite.config.*, and saves the current spec (the first sync).
 */

export const VITE_CONFIGS = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs"];
const PLUGIN_IMPORT = 'import apiDomino from "@api-dominoo/cli/vite";';
const DEFAULT_TYPES = "src/api/schema.d.ts";
const DEFAULT_SPEC_COPY = "specs/openapi.yaml";

interface PackageJson {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export interface InitOptions {
  cwd: string;
  /** Backend spec: URL or file path. Asked (or detected with `yes`) when missing. */
  spec?: string;
  /** Accept every default without asking. */
  yes?: boolean;
  name?: string;
  adapters: Record<string, Adapter>;
  /** Progress lines. */
  log: (line: string) => void;
  /** One answer from the user (default when empty). */
  ask?: (question: string) => Promise<string>;
  /** Where to look for running backends (tests). */
  probePorts?: number[];
}

export interface InitResult {
  name: string;
  spec: string;
  configWritten: boolean;
  vite: { file?: string; status: "added" | "already" | "manual" | "missing"; reason?: string };
  synced: boolean;
  warnings: string[];
}

// ---------------------------------------------------------------------------------------------
// vite.config.* editing

export type VitePluginEdit = { status: "added" | "already"; text: string } | { status: "manual"; reason: string };

/** Index of the bracket closing the one at `open`, skipping strings and comments; -1 if unbalanced. */
function findClosing(text: string, open: number): number {
  const pairs: Record<string, string> = { "[": "]", "(": ")", "{": "}" };
  const stack: string[] = [];
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (pairs[c]) stack.push(pairs[c]!);
    else if (c === "]" || c === ")" || c === "}") {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/**
 * Adds `import apiDomino from "@api-dominoo/cli/vite"` and `apiDomino()` to a Vite config. Edits only
 * the simple, common shape (one `plugins: [...]` array, ES module imports); anything else is left to
 * the user, with the two lines to add.
 */
export function addVitePlugin(source: string): VitePluginEdit {
  if (source.includes("@api-dominoo/cli/vite")) return { status: "already", text: source };
  if (!/^\s*import\s/m.test(source)) return { status: "manual", reason: "it does not use ES module imports" };
  const arrays = [...source.matchAll(/\bplugins\s*:\s*\[/g)];
  if (arrays.length !== 1) {
    return { status: "manual", reason: arrays.length ? "it has more than one plugins list" : "it has no plugins list" };
  }
  const m = arrays[0]!;
  const bracket = m.index! + m[0].length - 1;
  const close = findClosing(source, bracket);
  if (close < 0) return { status: "manual", reason: "its plugins list could not be read" };

  // apiDomino() goes last in the plugins list, in the list's own style.
  const inner = source.slice(bracket + 1, close);
  const content = inner.replace(/\s+$/, "");
  let pluginsEdited: string;
  if (content.trim() === "") {
    pluginsEdited = `${source.slice(0, bracket + 1)}apiDomino()${source.slice(close)}`;
  } else {
    const at = bracket + 1 + content.length;
    const comma = content.endsWith(",");
    let insertion: string;
    if (inner.includes("\n")) {
      const indent = /\n([ \t]*)[^\n]*$/.exec(content)?.[1] ?? "  ";
      insertion = `${comma ? "" : ","}\n${indent}apiDomino()${comma ? "," : ""}`;
    } else {
      insertion = `${comma ? " " : ", "}apiDomino()`;
    }
    pluginsEdited = source.slice(0, at) + insertion + source.slice(at);
  }

  // The import goes after the last import statement.
  const imports = [...pluginsEdited.matchAll(/^import\s[^;]*?from\s*["'][^"']+["'];?|^import\s*["'][^"']+["'];?/gm)];
  const last = imports.at(-1);
  if (!last) return { status: "manual", reason: "its imports could not be read" };
  const end = last.index! + last[0].length;
  const line = last[0].endsWith(";") ? PLUGIN_IMPORT : PLUGIN_IMPORT.slice(0, -1);
  return { status: "added", text: `${pluginsEdited.slice(0, end)}\n${line}${pluginsEdited.slice(end)}` };
}

// ---------------------------------------------------------------------------------------------
// Project facts

function readPackageJson(dir: string): PackageJson | undefined {
  const file = join(dir, "package.json");
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as PackageJson;
  } catch {
    return undefined;
  }
}

const hasDep = (pkg: PackageJson | undefined, name: string) => !!(pkg?.dependencies?.[name] ?? pkg?.devDependencies?.[name]);

/** The generated types file and spec copy from an `openapi-typescript <spec> -o <types>` script. */
export function typesFromScripts(scripts: Record<string, string> | undefined): { types?: string; spec?: string } {
  for (const script of Object.values(scripts ?? {})) {
    const words = script.split(/\s+/);
    const at = words.findIndex((w) => w === "openapi-typescript" || w.endsWith("/openapi-typescript"));
    if (at < 0) continue;
    let types: string | undefined;
    let spec: string | undefined;
    for (let i = at + 1; i < words.length; i++) {
      const w = words[i]!;
      if (w === "&&" || w === ";" || w === "|") break;
      if (w === "-o" || w === "--output") types = words[++i];
      else if (w.startsWith("--output=")) types = w.slice("--output=".length);
      else if (!w.startsWith("-") && !spec) spec = w;
    }
    const local = spec && !/^https?:\/\//.test(spec) ? spec : undefined;
    if (types) return { types: types.replace(/^\.\//, ""), spec: local?.replace(/^\.\//, "") };
  }
  return {};
}

/** A config-safe app name: the package name without its scope, else the folder name. */
export function appNameFor(pkg: PackageJson | undefined, dir: string): string {
  const raw = (pkg?.name ?? "").replace(/^@[^/]+\//, "") || basename(resolve(dir));
  return raw.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "app";
}

const toPosix = (p: string) => p.split(sep).join("/");

/** A running local backend's spec URL, else a spec file in a sibling folder (e.g. ../backend/openapi.yaml). */
export async function detectBackendSpec(cwd: string, ports?: number[]): Promise<string | undefined> {
  const url = await detectSpecUrl(ports ? { ports } : {});
  if (url) return url;
  const parent = dirname(resolve(cwd));
  let siblings: string[] = [];
  try {
    siblings = readdirSync(parent).filter((d) => !d.startsWith(".") && d !== "node_modules" && resolve(parent, d) !== resolve(cwd));
  } catch {
    return undefined;
  }
  for (const d of siblings.slice(0, 40)) {
    const dir = join(parent, d);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const file = detectSpecFile(dir);
    if (file) return toPosix(relative(cwd, join(dir, file)));
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------

function configText(o: { name: string; spec: string; specCopy: string; types: string; tests: boolean }): string {
  const body = stringify({
    spec: { base: "lock", head: o.spec },
    lock: { specPath: o.specCopy },
    consumers: [{ name: o.name, root: "./", adapter: "typescript-vue", options: { generatedTypesPath: o.types } }],
    tests: { command: "vitest", enabled: o.tests },
    failOn: "blocked",
  });
  return [
    "# API Domino: what the backend's spec changes break in this app (written by `api-domino init`).",
    "#   Dashboard: npm run dev, then open /__api-domino/ on the dev server.",
    "#   spec.head is the backend's current spec; the lock is the version this app was last synced to.",
    "#   After you've updated the app for a backend change: npx api-domino sync",
    "",
    body,
  ].join("\n");
}

/** Reads one line from a stream (empty when it ends first). */
export function readLine(input: NodeJS.ReadableStream): Promise<string> {
  return new Promise((done) => {
    const rl = createInterface({ input, terminal: false });
    let answered = false;
    rl.once("line", (line) => {
      answered = true;
      rl.close();
      done(line.trim());
    });
    rl.once("close", () => {
      if (!answered) done("");
    });
  });
}

export async function runInit(opts: InitOptions): Promise<InitResult> {
  const { cwd, log } = opts;
  const warnings: string[] = [];
  const warn = (w: string) => {
    warnings.push(w);
    log(`  ! ${w}`);
  };
  const pkg = readPackageJson(cwd);
  if (!pkg) throw new Error(`No package.json in ${cwd}. Run init in your frontend app's folder.`);
  const name = opts.name ?? appNameFor(pkg, cwd);
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`--name must use letters, digits, ".", "_" or "-" (got "${name}").`);
  if (!hasDep(pkg, "vue")) warn("this app doesn't depend on vue; API Domino's typed check covers Vue + TypeScript apps today.");
  if (!hasDep(pkg, "@api-dominoo/cli")) warn("install API Domino in this app so Vite can load it: npm install -D @api-dominoo/cli");

  const configFile = join(cwd, CONFIG_FILE);
  const existing = existsSync(configFile);
  let spec: string;
  if (existing) {
    const config = loadConfig(configFile);
    const head = config.spec.head;
    spec = typeof head === "string" ? head : head ? JSON.stringify(head) : "";
    log(`Keeping your ${CONFIG_FILE}.`);
  } else {
    // The one question: where is the backend's spec?
    let answer = opts.spec;
    if (!answer) {
      log("Looking for your backend's spec...");
      const found = await detectBackendSpec(cwd, opts.probePorts);
      if (opts.yes || !opts.ask) {
        if (!found) {
          throw new Error(
            "Couldn't find your backend's spec. Start the backend, or pass it: api-domino init --spec http://localhost:3000/docs-json (or a file path).",
          );
        }
        answer = found;
        log(`Found ${found}`);
      } else {
        const typed = await opts.ask(`Where is the backend's OpenAPI spec? (URL or file)${found ? ` [${found}]` : ""} `);
        answer = typed || found;
        if (!answer) throw new Error("API Domino needs the backend's spec: a URL like http://localhost:3000/docs-json, or a file path.");
      }
    }
    if (/^https?:\/\//i.test(answer)) spec = answer;
    else if (/^(git:|npm:)/.test(answer)) spec = answer;
    else {
      const abs = resolve(cwd, answer);
      if (!existsSync(abs)) throw new Error(`Spec file not found: ${abs}`);
      spec = toPosix(relative(cwd, abs)) || ".";
    }

    const fromScripts = typesFromScripts(pkg.scripts);
    const types = fromScripts.types ?? DEFAULT_TYPES;
    if (!fromScripts.types) log(`Generated types will go to ${types} (no openapi-typescript script found).`);
    const tests = hasDep(pkg, "vitest");
    if (!tests) warn("vitest isn't installed here, so related tests won't run (tests.enabled: false).");
    await writeFile(configFile, configText({ name, spec, specCopy: fromScripts.spec ?? DEFAULT_SPEC_COPY, types, tests }), "utf8");
    log(`Wrote ${CONFIG_FILE}`);
  }

  // Vite plugin.
  const viteFile = VITE_CONFIGS.find((f) => existsSync(join(cwd, f)));
  let vite: InitResult["vite"];
  if (!viteFile) {
    vite = { status: "missing" };
    warn("no vite.config.* found: the live dashboard needs Vite. Without it, use: npx api-domino check --format html");
  } else {
    const edit = addVitePlugin(readFileSync(join(cwd, viteFile), "utf8"));
    if (edit.status === "manual") {
      vite = { file: viteFile, status: "manual", reason: edit.reason };
      warn(`couldn't edit ${viteFile} safely (${edit.reason}). Add these two lines yourself:\n      ${PLUGIN_IMPORT}\n      plugins: [..., apiDomino()]`);
    } else {
      if (edit.status === "added") await writeFile(join(cwd, viteFile), edit.text, "utf8");
      vite = { file: viteFile, status: edit.status };
      log(edit.status === "added" ? `Added apiDomino() to ${viteFile}` : `${viteFile} already uses apiDomino()`);
    }
  }

  // First sync: save the backend's current spec as the version this app is on.
  const config = loadConfig(configFile);
  let synced = false;
  if (existsSync(join(cwd, config.lock.file))) {
    log(`Keeping your ${config.lock.file} (run npx api-domino sync to move to the backend's current spec).`);
  } else if (!config.spec.head) {
    warn(`spec.head isn't set in ${CONFIG_FILE}; set it, then run: npx api-domino sync`);
  } else {
    try {
      const env = loadProjectEnv(config.dir);
      const resolved = await resolveSource(config.spec.head, { cwd: config.dir, vars: env.vars, ci: isCI(), where: "spec.head" });
      await loadSpec(resolved.path, { label: "head", display: resolved.ref });
      const r = await sync({ config, cwd, adapters: opts.adapters, runTests: false, log: (l) => log(`  ${l}`) });
      for (const note of r.notes) log(`  note: ${note}`);
      log(`Saved the backend's current spec: ${r.files.join(", ")}`);
      synced = true;
    } catch (err) {
      warn(`couldn't read the backend's spec yet (${(err as Error).message.split("\n")[0]}). Once it's reachable, run: npx api-domino sync`);
    }
  }
  return { name, spec, configWritten: !existing, vite, synced, warnings };
}
