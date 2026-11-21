import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { registerSecret } from "./redact.js";

/**
 * Variables for `${env:NAME}` in the spec config: the process environment, plus `.env` and
 * `.env.local` from the project root. The process environment wins, then `.env.local`, then `.env`.
 * These values are used only for interpolation: they are never added to `process.env`, so they
 * never reach test runs or other child processes.
 */
export interface ProjectEnv {
  vars: Record<string, string | undefined>;
  /** Warnings, e.g. a `.env` file tracked by git. */
  notes: string[];
}

function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  return parseEnv(readFileSync(path, "utf8")) as Record<string, string>;
}

/** True when `file` is tracked by git in `dir` (false if git is missing or `dir` isn't a repo). */
function isTrackedByGit(dir: string, file: string): boolean {
  const res = spawnSync("git", ["ls-files", "--error-unmatch", "--", file], { cwd: dir, encoding: "utf8", windowsHide: true });
  return res.status === 0;
}

export function loadProjectEnv(dir: string, processEnv: NodeJS.ProcessEnv = process.env): ProjectEnv {
  const notes: string[] = [];
  const dotenv = readEnvFile(join(dir, ".env"));
  const local = readEnvFile(join(dir, ".env.local"));
  if (Object.keys(dotenv).length > 0 && isTrackedByGit(dir, ".env")) {
    notes.push(".env is tracked by git: anyone with the repository can read its secrets. Move them to .env.local (untracked) or your CI secrets.");
  }
  // An empty process variable doesn't hide a value from .env files (it would count as "not set").
  const fromProcess = Object.fromEntries(Object.entries(processEnv).filter(([, v]) => v !== undefined && v !== ""));
  return { vars: { ...dotenv, ...local, ...fromProcess }, notes };
}

export class MissingEnvError extends Error {
  constructor(
    readonly variable: string,
    where: string,
  ) {
    super(`Environment variable ${variable} is not set (used in ${where}). Set it in your shell or CI secrets, or in .env.local.`);
    this.name = "MissingEnvError";
  }
}

const ENV_REF = /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Replaces `${env:NAME}`. `secret` registers the substituted values for redaction. */
export function interpolate(value: string, vars: ProjectEnv["vars"], where: string, secret = false): string {
  return value.replace(ENV_REF, (_all, name: string) => {
    const v = vars[name];
    if (v === undefined || v === "") throw new MissingEnvError(name, where);
    if (secret) registerSecret(v);
    return v;
  });
}

/** Names of the variables a string refers to. */
export function envRefs(value: string): string[] {
  return [...value.matchAll(ENV_REF)].map((m) => m[1]!);
}

/** Keys whose values are credentials: their interpolated values are registered as secrets. */
const SECRET_KEYS = new Set(["token", "password", "authorization"]);

/**
 * Interpolates every string in a spec source config. Values under `headers`, and fields named
 * token/password, are treated as secrets.
 */
export function interpolateSource<T>(source: T, vars: ProjectEnv["vars"], where: string): T {
  const walk = (node: unknown, path: string, secret: boolean): unknown => {
    if (typeof node === "string") return interpolate(node, vars, path, secret);
    if (Array.isArray(node)) return node.map((n, i) => walk(n, `${path}[${i}]`, secret));
    if (node && typeof node === "object") {
      return Object.fromEntries(
        Object.entries(node).map(([k, v]) => [k, walk(v, `${path}.${k}`, secret || k === "headers" || SECRET_KEYS.has(k.toLowerCase()))]),
      );
    }
    return node;
  };
  return walk(source, where, false) as T;
}

const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|x-api-key|api-key|apikey|x-auth-token|private-token|x-access-token)$/i;

/**
 * Finds values in a spec source config that look like literal secrets (not `${env:...}`).
 * Returns the config paths, never the values.
 */
export function findLiteralSecrets(source: unknown, where: string): string[] {
  const found: string[] = [];
  const isLiteral = (v: string) => !v.includes("${env:");
  const visit = (node: unknown, path: string, key: string, parentKey: string): void => {
    if (typeof node === "string") {
      const literal = isLiteral(node) ? node : node.replace(ENV_REF, "");
      if (parentKey === "headers" && SECRET_HEADER.test(key) && /\S{8,}/.test(literal)) found.push(path);
      else if (/^(Bearer|Basic|token)\s+\S{8,}/i.test(literal)) found.push(path);
      else if ((key === "token" || key === "password") && isLiteral(node) && node.trim().length > 0) found.push(path);
      else if (/^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i.test(literal)) found.push(path);
      else if (/[?&](access[_-]?token|token|api[_-]?key|apikey|secret|password|sig|signature)=[^&${}]{6,}/i.test(literal)) found.push(path);
      return;
    }
    if (Array.isArray(node)) node.forEach((n, i) => visit(n, `${path}[${i}]`, key, parentKey));
    else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) visit(v, `${path}.${k}`, k, key);
    }
  };
  visit(source, where, "", "");
  return found;
}
