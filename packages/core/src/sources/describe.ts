import { findLiteralSecrets } from "./env.js";
import type { GitSourceConfig } from "./git.js";
import type { NpmSourceConfig } from "./npm.js";
import { redact } from "./redact.js";
import type { UrlSourceConfig } from "./url.js";

// Lightweight helpers (no network or parser dependencies): used by config loading and the plugin hook.

/**
 * Where a spec comes from. The short string form is a file path, `git:<ref>:<path>` (local repo),
 * or an http(s) URL. The object forms allow options (headers, tokens, ...).
 */
export type SpecSource = string | UrlSourceConfig | GitSourceConfig | NpmSourceConfig | { file: string };

export const isObject = (s: SpecSource): s is Exclude<SpecSource, string> => typeof s === "object" && s !== null;
export const isUrl = (s: string) => /^https?:\/\//i.test(s);

/** Redacted, human-readable form of a source (used in reports, the lock file and cache keys). */
export function describeSource(source: SpecSource): string {
  if (typeof source === "string") return isUrl(source) ? `url:${redact(source)}` : redact(source);
  if ("url" in source) return `url:${redact(source.url)}`;
  if ("git" in source) return `git:${redact(source.git)}#${source.ref ?? "HEAD"}:${source.path}`;
  if ("npm" in source) return `npm:${redact(source.npm)}:${source.file}`;
  return redact(source.file);
}

export function isRemoteSource(source: SpecSource): boolean {
  if (typeof source === "string") return isUrl(source);
  return "url" in source || "git" in source || "npm" in source;
}

/** Throws if the source contains something that looks like a literal credential (not `${env:...}`). */
export function assertNoLiteralSecrets(source: SpecSource, where: string): void {
  const found = findLiteralSecrets(source, where);
  if (found.length > 0) {
    throw new Error(
      `Refusing to run: ${found.join(", ")} looks like a literal secret in the config. Put it in an environment ` +
        `variable and refer to it, e.g. "Bearer \${env:BACKEND_SPEC_TOKEN}". (The value is not shown.)`,
    );
  }
}

