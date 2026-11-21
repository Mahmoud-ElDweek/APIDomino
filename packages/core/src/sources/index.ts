import { relative } from "node:path";
import { resolveSpecRef, type ResolvedSpec } from "../spec-ref.js";
import { age, readFromCache, saveToCache } from "./cache.js";
import { interpolateSource, type ProjectEnv } from "./env.js";
import { fetchGitSpec, type GitSourceConfig } from "./git.js";
import { NetworkError } from "./http.js";
import { fetchNpmSpec, type NpmSourceConfig } from "./npm.js";
import { redact } from "./redact.js";
import { assertNoLiteralSecrets, describeSource, isObject, isUrl, type SpecSource } from "./describe.js";
import { fetchUrlSpec, type UrlSourceConfig } from "./url.js";

export type { GitSourceConfig } from "./git.js";
export type { NpmSourceConfig } from "./npm.js";
export type { UrlSourceConfig } from "./url.js";
export { assertNoLiteralSecrets, describeSource, isRemoteSource, type SpecSource } from "./describe.js";

export interface SourceContext {
  /** Directory relative paths resolve against (config dir, or cwd for CLI flags). */
  cwd: string;
  /** Variables for `${env:...}`. */
  vars: ProjectEnv["vars"];
  /** Running in CI (the CI env var): never fall back to a stale cache unless allowStale. */
  ci: boolean;
  /** Where the source was configured, for messages ("spec.head", "--base"). */
  where: string;
}

export interface ResolvedSource extends ResolvedSpec {
  /** For remote sources: when the spec was fetched (from the network or, if stale, the cache). */
  fetchedAt?: string;
  remote: boolean;
}

interface Fetched {
  dir: string;
  path: string;
  notes: string[];
  details?: Record<string, string>;
}

async function fetchRemote(source: Exclude<SpecSource, string> | UrlSourceConfig, ctx: SourceContext, display: string): Promise<Fetched> {
  if ("url" in source) {
    const r = await fetchUrlSpec(source, display);
    return { ...r, details: { url: r.finalUrl } };
  }
  if ("git" in source) {
    const r = await fetchGitSpec(source, display);
    return { ...r, notes: [] as string[], details: { commit: r.commit } };
  }
  const r = await fetchNpmSpec(source as NpmSourceConfig, ctx.cwd, display);
  return { ...r, notes: [] as string[], details: r.version ? { version: r.version } : undefined };
}

/**
 * Resolves a spec source to a local file. Remote fetches are cached. On a network failure the cache is
 * used with a warning locally; in CI the run fails unless the source sets `allowStale: true`.
 * Auth failures and missing variables never fall back to the cache.
 */
export async function resolveSource(source: SpecSource, ctx: SourceContext): Promise<ResolvedSource> {
  assertNoLiteralSecrets(source, ctx.where);
  const resolved = interpolateSource(source, ctx.vars, ctx.where);
  const display = describeSource(source); // from the raw config: never contains interpolated values
  if (typeof resolved === "string" && !isUrl(resolved)) return { ...(await resolveSpecRef(resolved, ctx.cwd)), remote: false };
  if (isObject(resolved) && "file" in resolved && !("npm" in resolved)) {
    return { ...(await resolveSpecRef(resolved.file, ctx.cwd)), ref: display, remote: false };
  }
  const remote = typeof resolved === "string" ? ({ url: resolved } as UrlSourceConfig) : resolved;

  try {
    const fetched = await fetchRemote(remote, ctx, display);
    const meta = await saveToCache(display, { dir: fetched.dir, mainFile: relative(fetched.dir, fetched.path) }, fetched.details);
    return { ref: display, path: fetched.path, notes: fetched.notes, fetchedAt: meta.fetchedAt, remote: true };
  } catch (err) {
    if (!(err instanceof NetworkError)) throw err;
    const allowStale = "allowStale" in remote && remote.allowStale === true;
    if (ctx.ci && !allowStale) {
      throw new NetworkError(`${err.message} In CI a cached copy is not used; set allowStale: true on the source to allow it.`);
    }
    const cached = readFromCache(display);
    if (!cached) throw err;
    return {
      ref: display,
      path: cached.path,
      notes: [`${display}: ${redact(err.message)} Using the spec cached ${age(cached.meta.fetchedAt)} (${cached.meta.fetchedAt}).`],
      fetchedAt: cached.meta.fetchedAt,
      remote: true,
    };
  }
}

export function isCI(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.CI ?? "").toLowerCase();
  return v !== "" && v !== "0" && v !== "false";
}
