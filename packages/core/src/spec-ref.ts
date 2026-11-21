import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, posix, resolve } from "node:path";
import { parse } from "yaml";
import { exec } from "./exec.js";
import { externalRefs } from "./spec-loader.js";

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

async function gitShow(object: string, cwd: string, ref: string): Promise<string> {
  let result;
  try {
    result = await exec("git", ["show", object], { cwd });
  } catch (err) {
    throw new Error(`Could not run git to read ${ref}: ${(err as Error).message}`);
  }
  if (result.code !== 0) throw new Error(`git show ${object} failed: ${result.stderr.trim() || `exit code ${result.code}`}`);
  return result.stdout;
}

/** Relative file part of an external $ref ("./schemas/a.yaml#/X" -> "./schemas/a.yaml"), or undefined for URLs. */
function refFile(ref: string): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return undefined; // http:, https:, file: ...
  const file = ref.split("#")[0];
  return file ? file : undefined;
}

/**
 * Resolves a spec reference. Accepts a file path (relative to `cwd`) or `git:<ref>:<path>`, read with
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
    const prefix = (await exec("git", ["rev-parse", "--show-prefix"], { cwd })).stdout.trim();
    gitPath = posix.normalize(posix.join(prefix, gitPath));
  }

  const dir = await mkdtemp(join(tmpdir(), "api-domino-spec-"));
  const seen = new Set<string>();
  const extract = async (repoPath: string): Promise<void> => {
    if (seen.has(repoPath)) return;
    seen.add(repoPath);
    if (repoPath.startsWith("../")) throw new Error(`${ref}: $ref points outside the repository (${repoPath}).`);
    const text = await gitShow(`${gitRef}:${repoPath}`, cwd, ref);
    const out = join(dir, ...repoPath.split("/"));
    await mkdir(join(out, ".."), { recursive: true });
    await writeFile(out, text, "utf8");
    let doc: unknown;
    try {
      doc = parse(text);
    } catch {
      return; // invalid YAML: the spec loader reports it with a line number
    }
    for (const r of externalRefs(doc)) {
      const file = refFile(r);
      if (file) await extract(posix.normalize(posix.join(posix.dirname(repoPath), file)));
    }
  };
  await extract(gitPath);
  return { ref, path: join(dir, ...gitPath.split("/")) };
}
