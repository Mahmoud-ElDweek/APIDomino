import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { parse } from "yaml";
import { exec } from "../exec.js";
import { userCacheDir } from "../oasdiff/ensure.js";
import { externalRefs } from "../spec-loader.js";
import { AuthError, NetworkError } from "./http.js";
import { redact, registerSecret } from "./redact.js";

/** Relative file part of an external $ref ("./schemas/a.yaml#/X" -> "./schemas/a.yaml"), or undefined for URLs. */
function refFile(ref: string): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return undefined; // http:, https:, file: ...
  return ref.split("#")[0] || undefined;
}

/**
 * Writes `<commit>:<repoPath>` and every file it references with relative `$ref`s (recursively) into
 * a new temp directory, keeping the repository layout. Returns the temp dir and the main file path.
 */
export async function extractGitSpec(
  commit: string,
  repoPath: string,
  opts: { cwd: string; env?: NodeJS.ProcessEnv; describe: string },
): Promise<{ dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), "api-domino-spec-"));
  const seen = new Set<string>();
  const extract = async (path: string): Promise<void> => {
    if (seen.has(path)) return;
    seen.add(path);
    if (path.startsWith("../")) throw new Error(`${opts.describe}: a $ref points outside the repository (${path}).`);
    const res = await exec("git", ["show", `${commit}:${path}`], { cwd: opts.cwd, env: opts.env });
    if (res.code !== 0) throw gitError(res.stderr, opts.describe);
    const out = join(dir, ...path.split("/"));
    await mkdir(join(out, ".."), { recursive: true });
    await writeFile(out, res.stdout, "utf8");
    let doc: unknown;
    try {
      doc = parse(res.stdout);
    } catch {
      return; // invalid YAML: the spec loader reports it with a line number
    }
    for (const r of externalRefs(doc)) {
      const file = refFile(r);
      if (file) await extract(posix.normalize(posix.join(posix.dirname(path), file)));
    }
  };
  await extract(repoPath);
  return { dir, path: join(dir, ...repoPath.split("/")) };
}

/**
 * Maps git's stderr (patterns from real git 2.50 output, see test/fixtures/git-errors.fixture.txt)
 * to a clear, redacted error. Auth and "not found" problems are separate from network failures,
 * because only network failures may fall back to a cached spec.
 */
export function gitError(stderr: string, describe: string): Error {
  const text = redact(stderr.trim());
  const firstFatal = text.split(/\r?\n/).find((l) => l.startsWith("fatal:"))?.replace(/^fatal:\s*/, "") ?? text;
  if (/could not read Username|terminal prompts disabled|Authentication failed|Permission denied \(publickey|Cannot prompt because user interactivity/i.test(text)) {
    return new AuthError(
      `${describe}: git could not authenticate. Locally, check that \`git ls-remote\` works for this repository with your SSH key or ` +
        `credential helper; in CI, set the source's token (e.g. token: "\${env:GIT_TOKEN}").`,
    );
  }
  if (/couldn't find remote ref/i.test(text)) return new Error(`${describe}: the ref does not exist in the repository (${firstFatal}).`);
  if (/does not exist in|exists on disk, but not in/i.test(text)) return new Error(`${describe}: the file is not in that commit (${firstFatal}).`);
  if (/does not appear to be a git repository|Repository not found|not found/i.test(text)) {
    return new Error(`${describe}: repository not found, or you have no access to it (${firstFatal}).`);
  }
  if (/unable to access|Could not resolve host|Failed to connect|Connection (timed out|refused)|Operation timed out/i.test(text)) {
    return new NetworkError(`${describe}: could not reach the repository (${firstFatal}).`);
  }
  return new Error(`${describe}: git failed: ${firstFatal}`);
}

export interface GitSourceConfig {
  git: string;
  ref?: string;
  path: string;
  /** For CI: sent as an HTTP Authorization header, never in the URL. */
  token?: string;
  /** User for the token's Basic auth (GitHub: x-access-token, GitLab: oauth2). */
  tokenUser?: string;
  allowStale?: boolean;
}

/**
 * Environment for git: never prompt (no hanging on a terminal prompt or a credential-manager window),
 * and, with a token, an Authorization header passed through GIT_CONFIG_* variables, so the token is
 * neither in the URL nor in the process arguments (`ps` shows arguments, not the environment).
 */
export function gitEnv(token?: string, tokenUser = "x-access-token"): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  if (token) {
    registerSecret(token);
    const basic = Buffer.from(`${tokenUser}:${token}`, "utf8").toString("base64");
    registerSecret(basic);
    Object.assign(env, {
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "http.extraHeader",
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
      // With an explicit token, don't let a credential helper answer (or pop up) instead.
      GIT_CONFIG_KEY_1: "credential.helper",
      GIT_CONFIG_VALUE_1: "",
    });
  }
  return env;
}

/** Fetches `ref` of a remote repository (depth 1) into a per-URL cache repo and extracts the spec. */
export async function fetchGitSpec(cfg: GitSourceConfig, describe: string): Promise<{ dir: string; path: string; commit: string }> {
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/\s@]+@/i.test(cfg.git) && /:\/\/[^/\s:@]+:[^/\s@]+@/.test(cfg.git)) {
    throw new Error(`${describe}: the repository URL contains a password; use token: "\${env:...}" instead.`);
  }
  const repo = join(userCacheDir(), "git", createHash("sha256").update(redact(cfg.git)).digest("hex").slice(0, 32));
  const env = gitEnv(cfg.token, cfg.tokenUser);
  if (!existsSync(join(repo, "HEAD"))) {
    await mkdir(repo, { recursive: true });
    const init = await exec("git", ["init", "--bare", "-q"], { cwd: repo, env });
    if (init.code !== 0) throw gitError(init.stderr, describe);
  }
  const ref = cfg.ref ?? "HEAD";
  const fetched = await exec("git", ["fetch", "--depth", "1", "--no-tags", "--quiet", cfg.git, ref], { cwd: repo, env, timeoutMs: 120_000 });
  if (fetched.code !== 0) throw gitError(fetched.stderr, describe);
  const commit = (await exec("git", ["rev-parse", "FETCH_HEAD"], { cwd: repo, env })).stdout.trim();
  const { dir, path } = await extractGitSpec(commit, cfg.path.replace(/\\/g, "/").replace(/^\.\//, ""), { cwd: repo, env, describe });
  return { dir, path, commit };
}
