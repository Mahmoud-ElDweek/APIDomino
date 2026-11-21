import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { exec } from "./exec.js";

/** A spec argument resolved to a file on disk. */
export interface ResolvedSpec {
  /** The reference exactly as given, e.g. "git:main:specs/openapi.yaml". */
  ref: string;
  /** Absolute path to a readable spec file. */
  path: string;
}

const GIT_REF = /^git:([^:]+):(.+)$/;

export function isGitRef(ref: string): boolean {
  return GIT_REF.test(ref);
}

/**
 * Resolves a spec reference. Accepts a file path (relative to `cwd`) or `git:<ref>:<path>`,
 * which is read with `git show <ref>:<path>` (path relative to the repo root, as git expects)
 * and written to a temp file.
 */
export async function resolveSpecRef(ref: string, cwd: string): Promise<ResolvedSpec> {
  const m = GIT_REF.exec(ref);
  if (!m) {
    const path = isAbsolute(ref) ? ref : resolve(cwd, ref);
    if (!existsSync(path)) throw new Error(`Spec file not found: ${path}`);
    return { ref, path };
  }
  const gitRef = m[1]!;
  const gitPath = m[2]!.replace(/\\/g, "/");
  // git semantics: "<ref>:./x" is relative to `cwd`; a bare "<ref>:x" is relative to the repo root.
  const object = `${gitRef}:${gitPath}`;
  let result;
  try {
    result = await exec("git", ["show", object], { cwd });
  } catch (err) {
    throw new Error(`Could not run git to read ${ref}: ${(err as Error).message}`);
  }
  if (result.code !== 0) {
    throw new Error(`git show ${object} failed: ${result.stderr.trim() || `exit code ${result.code}`}`);
  }
  const dir = await mkdtemp(join(tmpdir(), "api-domino-spec-"));
  const path = join(dir, basename(gitPath));
  await writeFile(path, result.stdout, "utf8");
  return { ref, path };
}
