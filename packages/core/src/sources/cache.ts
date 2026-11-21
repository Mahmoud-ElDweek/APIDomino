import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { userCacheDir } from "../oasdiff/ensure.js";
import { redact } from "./redact.js";

/**
 * Cache of fetched specs: <cache>/specs/<sha256 of the redacted source>/{files..., meta.json}.
 * Keys and metadata only ever contain the redacted source, never a credential.
 */
export interface CacheMeta {
  /** Redacted source description, e.g. "url:https://staging.acme.com/api-json". */
  source: string;
  fetchedAt: string;
  /** sha256 of the main spec file. */
  sha256: string;
  /** Main spec file, relative to the cache entry. */
  mainFile: string;
  /** Extra details (final URL, git commit, npm version), already redacted. */
  details?: Record<string, string>;
}

export function specCacheRoot(): string {
  return join(userCacheDir(), "specs");
}

export function cacheKey(redactedSource: string): string {
  return createHash("sha256").update(redactedSource).digest("hex").slice(0, 32);
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Stores `dir` (or a single file) as the cache entry for `source`. */
export async function saveToCache(source: string, from: { dir: string; mainFile: string }, details?: Record<string, string>): Promise<CacheMeta> {
  const redacted = redact(source);
  const entry = join(specCacheRoot(), cacheKey(redacted));
  await rm(entry, { recursive: true, force: true });
  await mkdir(entry, { recursive: true });
  await cp(from.dir, join(entry, "files"), { recursive: true });
  const meta: CacheMeta = {
    source: redacted,
    fetchedAt: new Date().toISOString(),
    sha256: sha256File(join(from.dir, from.mainFile)),
    mainFile: from.mainFile,
    ...(details ? { details: Object.fromEntries(Object.entries(details).map(([k, v]) => [k, redact(v)])) } : {}),
  };
  await writeFile(join(entry, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  return meta;
}

export function readFromCache(source: string): { path: string; meta: CacheMeta } | undefined {
  const entry = join(specCacheRoot(), cacheKey(redact(source)));
  const metaPath = join(entry, "meta.json");
  if (!existsSync(metaPath)) return undefined;
  const meta = JSON.parse(readFileSync(metaPath, "utf8")) as CacheMeta;
  const path = join(entry, "files", meta.mainFile);
  return existsSync(path) ? { path, meta } : undefined;
}

/** "2 days ago", "3 hours ago", "just now". */
export function age(fetchedAt: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(fetchedAt)) / 1000));
  const units: Array<[number, string]> = [[86_400, "day"], [3_600, "hour"], [60, "minute"]];
  for (const [size, name] of units) {
    const n = Math.floor(s / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? "" : "s"} ago`;
  }
  return "just now";
}
