import { existsSync, statSync } from "node:fs";
import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { extract } from "tar";
import { exec } from "../exec.js";
import { AuthError, NetworkError } from "./http.js";
import { redact } from "./redact.js";

export interface NpmSourceConfig {
  /** Package spec ("@acme/api-spec@latest"), or a local .tgz / directory path. */
  npm: string;
  /** The spec file inside the package, e.g. "openapi.yaml". */
  file: string;
  allowStale?: boolean;
}

/** `npm pack --json` output (fields observed with npm 11.12, see test/fixtures/npm-pack-*.fixture.json). */
type NpmPackJson = Array<{ id: string; filename: string; version: string }> | { error: { code: string; summary: string; detail?: string } };

const PACKAGE_SPEC = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[a-z0-9.*^~<>=| -]+)?$/i;

function isLocal(spec: string, cwd: string): boolean {
  return /\.(tgz|tar\.gz)$/i.test(spec) || spec.startsWith(".") || isAbsolute(spec) || existsSync(resolve(cwd, spec));
}

/** Finds npm's JS entry point next to the running Node, so npm runs without a shell on every OS. */
function npmCli(): string | undefined {
  const fromEnv = process.env.npm_execpath;
  if (fromEnv && /npm-cli\.js$/.test(fromEnv) && existsSync(fromEnv)) return fromEnv;
  const nodeDir = dirname(process.execPath);
  for (const c of [join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"), join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")]) {
    if (existsSync(c)) return c;
  }
  return undefined;
}

/** Maps `npm pack --json` errors to clear messages. */
export function npmError(json: NpmPackJson | undefined, stderr: string, describe: string): Error {
  const err = json && !Array.isArray(json) ? json.error : undefined;
  const code = err?.code ?? /npm error code (\w+)/.exec(stderr)?.[1] ?? "";
  const summary = redact(err?.summary ?? stderr.split(/\r?\n/).find((l) => l.trim()) ?? "unknown error");
  if (code === "E401" || code === "E403" || code === "ENEEDAUTH") {
    return new AuthError(`${describe}: the registry refused access (${code}). Log in with \`npm login\` or configure the registry token in .npmrc.`);
  }
  if (code === "E404") return new Error(`${describe}: package not found, or you have no access to it (${summary}).`);
  if (/^(ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ECONNRESET|ENETUNREACH)$/.test(code)) {
    return new NetworkError(`${describe}: could not reach the npm registry (${code}).`);
  }
  return new Error(`${describe}: npm pack failed${code ? ` (${code})` : ""}: ${summary}`);
}

/**
 * Gets the spec from an npm package. Registry packages are downloaded with `npm pack` (so the user's
 * .npmrc auth applies) with --ignore-scripts; local tarballs are extracted directly and local
 * directories are copied, so no package script ever runs.
 */
export async function fetchNpmSpec(cfg: NpmSourceConfig, cwd: string, describe: string): Promise<{ dir: string; path: string; version?: string }> {
  const out = await mkdtemp(join(tmpdir(), "api-domino-npm-"));
  const file = cfg.file.replace(/\\/g, "/").replace(/^\.\//, "");
  let packageDir: string;
  let version: string | undefined;

  if (isLocal(cfg.npm, cwd)) {
    const local = resolve(cwd, cfg.npm);
    if (!existsSync(local)) throw new Error(`${describe}: ${local} does not exist.`);
    if (statSync(local).isDirectory()) {
      packageDir = join(out, "package");
      await cp(local, packageDir, { recursive: true, filter: (src) => !/[\\/]node_modules([\\/]|$)/.test(src) });
    } else {
      await extract({ file: local, cwd: out });
      packageDir = join(out, "package");
    }
  } else {
    if (!PACKAGE_SPEC.test(cfg.npm)) throw new Error(`${describe}: "${redact(cfg.npm)}" is not a valid npm package spec.`);
    const cli = npmCli();
    const args = ["pack", cfg.npm, "--json", "--ignore-scripts", "--pack-destination", out];
    const res = cli ? await exec(process.execPath, [cli, ...args], { cwd, timeoutMs: 120_000 }) : await exec("npm", args, { cwd, timeoutMs: 120_000 });
    let json: NpmPackJson | undefined;
    try {
      json = JSON.parse(res.stdout) as NpmPackJson;
    } catch {
      json = undefined;
    }
    if (res.code !== 0 || !Array.isArray(json) || !json[0]) throw npmError(json, res.stderr, describe);
    version = json[0].version;
    await extract({ file: join(out, json[0].filename), cwd: out });
    packageDir = join(out, "package");
  }
  const path = join(packageDir, ...file.split("/"));
  if (!existsSync(path)) throw new Error(`${describe}: the package has no file ${file}.`);
  return { dir: packageDir, path, version };
}
