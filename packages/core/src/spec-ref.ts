import { existsSync } from "node:fs";
import { isAbsolute, posix, resolve } from "node:path";
import { exec } from "./exec.js";
import { extractGitSpec } from "./sources/git.js";

/** A spec argument resolved to a file on disk. */
export interface ResolvedSpec {
  /** How the spec was given, redacted (e.g. "git:main:specs/openapi.yaml", "url:https://host/api-json"). */
  ref: string;
  /** Absolute path to a readable spec file. */
  path: string;
  /** Notes for the report (cache use, discovery, ...). */
  notes?: string[];
}

const GIT_REF = /^git:([^:]+):(.+)$/;

export function isGitRef(ref: string): boolean {
  return GIT_REF.test(ref);
}

/**
 * Resolves a file path (relative to `cwd`) or `git:<ref>:<path>` of the local repository, read with
 * `git show <ref>:<path>` (git semantics: "./x" is relative to `cwd`, a bare path to the repo root).
 * For git refs, files the spec references with relative `$ref`s are extracted from the same commit,
 * keeping the same layout, so multi-file specs work for the base commit too.
 */
export async function resolveSpecRef(ref: string, cwd: string): Promise<ResolvedSpec> {
  const m = GIT_REF.exec(ref);
  if (!m) {
    const path = isAbsolute(ref) ? ref : resolve(cwd, ref);
    if (!existsSync(path)) throw new Error(`Spec file not found: ${path}`);
    return { ref, path };
  }
  const gitRef = m[1]!;
  let gitPath = m[2]!.replace(/\\/g, "/");
  if (gitPath.startsWith("./") || gitPath.startsWith("../")) {
    // Make it repo-root relative so referenced files can be found with the same rule.
    const prefix = await exec("git", ["rev-parse", "--show-prefix"], { cwd });
    if (prefix.code !== 0) throw new Error(`Could not read ${ref}: ${prefix.stderr.trim() || "not a git repository"}`);
    gitPath = posix.normalize(posix.join(prefix.stdout.trim(), gitPath));
  }
  const { path } = await extractGitSpec(gitRef, gitPath, { cwd, describe: ref });
  return { ref, path };
}
