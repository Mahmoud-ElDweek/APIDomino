// Runs `api-domino analyze` for the composite action. Kept in Node so it works on every runner OS.
// Writes the Markdown report to $GITHUB_STEP_SUMMARY, the JSON report to $RUNNER_TEMP, and the
// outputs verdict/report/exit-code to $GITHUB_OUTPUT. Always exits 0: the "Apply failOn" step fails
// the job afterwards, so the JSON report can still be uploaded.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const env = process.env;
const out = (key, value) => env.GITHUB_OUTPUT && appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
const fail = (msg) => {
  console.log(`::error::${msg}`);
  out("exit-code", "2");
  process.exit(0);
};

if (!env.AD_SPEC) fail("Input `spec` is required.");
if (!env.AD_BASE_REF) fail("No base ref: set input `base-ref` or run on a pull_request event.");
const workspace = env.GITHUB_WORKSPACE ?? process.cwd();
const spec = env.AD_SPEC.replaceAll("\\", "/");
const tmp = env.RUNNER_TEMP ?? process.cwd();
const md = join(tmp, "api-domino.md");
const json = join(tmp, "api-domino-report.json");

const args = [
  env.AD_CLI,
  "analyze",
  "--base", `git:${env.AD_BASE_REF}:${spec}`,
  "--head", resolve(workspace, spec),
  "--format", "md",
  "--out", md,
  "--json-out", json,
];
if (env.AD_CONFIG) args.push("--config", env.AD_CONFIG);
if (env.AD_FAIL_ON) args.push("--fail-on", env.AD_FAIL_ON);
if (env.AD_RUN_TESTS === "false") args.push("--no-tests");

console.log(`api-domino ${args.slice(1).join(" ")}`);
const res = spawnSync(process.execPath, args, { stdio: "inherit" });
const code = res.status ?? 2;
out("exit-code", String(code));

if (existsSync(md) && env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, readFileSync(md, "utf8"));
if (existsSync(json)) {
  out("report", json);
  out("verdict", JSON.parse(readFileSync(json, "utf8")).summary.verdict);
}
