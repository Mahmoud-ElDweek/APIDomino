#!/usr/bin/env node
// Claude Code PostToolUse hook (matcher Write|Edit).
// Exits 0 quickly unless the edited file is the configured head spec. If it is, runs a fast
// analysis (base = git:HEAD:<spec>, head = working copy, no tests). If the verdict isn't "safe",
// prints the agent summary to stderr and exits 2 so Claude sees it.
// Any internal failure exits 0 with a short note: a tool bug must never block the user.
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { pluginRoot, programCommand } from "./run-package.mjs";

const note = (msg) => process.stderr.write(`api-domino hook: ${msg}\n`);
const norm = (p) => {
  const s = resolve(p).replaceAll("\\", "/");
  return process.platform === "win32" ? s.toLowerCase() : s;
};

async function readStdin() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

async function main() {
  const raw = await readStdin();
  const payload = raw.trim() ? JSON.parse(raw) : {};
  const filePath = payload.tool_input?.file_path ?? payload.tool_response?.filePath;
  // Cheap filter first: only spec-like files can be the head spec.
  if (typeof filePath !== "string" || !/\.(ya?ml|json)$/i.test(filePath)) return 0;

  const projectDir = process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd();
  const edited = isAbsolute(filePath) ? filePath : resolve(projectDir, filePath);
  // A small self-contained config reader, committed in lib/ so this check is fast and offline.
  const { findConfig, loadConfig } = await import(pathToFileURL(join(pluginRoot, "lib", "hook-config.mjs")).href);
  // Walk up from the edited file (configs can live in a sub-project), then from the project dir.
  const configFile = findConfig(dirname(edited)) ?? findConfig(projectDir);
  if (!configFile) return 0;
  const config = loadConfig(configFile);
  // Only a local head file can be the file Claude just edited (url/git/npm heads are remote).
  const source = config.spec.head;
  const head = typeof source === "string" ? source : source && "file" in source && !("npm" in source) ? source.file : undefined;
  if (!head || head.startsWith("git:") || /^https?:\/\//i.test(head)) return 0;
  const headPath = resolve(config.dir, head);
  if (norm(headPath) !== norm(edited)) return 0;

  const rel = relative(config.dir, headPath).replaceAll("\\", "/");
  // The local build if there is one, else @api-dominoo/cli from npm (pinned version).
  const cli = programCommand("cli");
  const res = spawnSync(
    cli.command,
    [
      ...cli.args,
      "analyze",
      "--config", configFile,
      "--base", `git:HEAD:./${rel}`,
      "--head", headPath,
      "--no-tests",
      "--format", "agent",
      "--fail-on", "review-required",
      "--quiet",
    ],
    { cwd: config.dir, encoding: "utf8", timeout: 110_000 },
  );
  if (res.status === 0) return 0; // safe
  if (res.status === 1) {
    process.stderr.write(`API Domino checked your edit to ${rel} (against git HEAD, tests skipped):\n${res.stdout}`);
    return 2;
  }
  const why = (res.error?.message || res.stderr || `exit ${res.status}`).trim().split("\n")[0];
  note(`analysis could not run (${why}); not blocking.`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    note(`internal error (${err?.message ?? err}); not blocking.`);
    process.exit(0);
  },
);
