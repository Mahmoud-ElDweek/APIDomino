import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyConsumer, type ConsumerCopy } from "@api-dominoo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runtimeNode } from "./runtime.js";

/** Runs action/run.mjs exactly as the composite action does, with simulated GitHub env files. */
const repo = join(import.meta.dirname, "..");
const demo = join(repo, "examples", "demo-frontend");

describe("GitHub Action runner (action/run.mjs) on a simulated pull request", () => {
  let project: ConsumerCopy;
  let gh: string;
  let base: string;

  beforeAll(async () => {
    project = await copyConsumer(demo);
    await writeFile(join(project.dir, "api-domino.config.yaml"), "consumers:\n  - name: web\n    root: ./\n    adapter: typescript-vue\n");
    // Like any real repo: never commit node_modules (on Windows it also exceeds git's path length limit).
    await writeFile(join(project.dir, ".gitignore"), "node_modules/\n");
    const spec = join(project.dir, "specs", "openapi.yaml");
    await writeFile(spec, readFileSync(join(demo, "specs", "openapi.v1.yaml")));
    const git = (...a: string[]) =>
      spawnSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a], { cwd: project.dir, encoding: "utf8" });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    base = git("rev-parse", "HEAD").stdout.trim();
    await writeFile(spec, readFileSync(join(demo, "specs", "openapi.v2.yaml"))); // the PR's change
    gh = await mkdtemp(join(tmpdir(), "api-domino-gh-"));
    await writeFile(join(gh, "output"), "");
    await writeFile(join(gh, "summary"), "");
  });
  afterAll(async () => project?.dispose());

  it("writes the step summary, the JSON report and outputs; exit-code follows failOn", () => {
    const res = spawnSync(runtimeNode, [join(repo, "action", "run.mjs")], {
      cwd: project.dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_WORKSPACE: project.dir,
        GITHUB_OUTPUT: join(gh, "output"),
        GITHUB_STEP_SUMMARY: join(gh, "summary"),
        RUNNER_TEMP: gh,
        AD_SPEC: "specs/openapi.yaml",
        AD_BASE_REF: base,
        AD_RUN_TESTS: "true",
        AD_CLI: join(repo, "packages", "cli", "dist", "bin.js"),
      },
    });
    expect(res.status).toBe(0); // the runner never fails itself; "Apply failOn" does
    const outputs = Object.fromEntries(
      readFileSync(join(gh, "output"), "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
    expect(outputs["exit-code"]).toBe("1");
    expect(outputs.verdict).toBe("blocked");
    expect(existsSync(outputs.report!)).toBe(true);
    const summary = readFileSync(join(gh, "summary"), "utf8");
    expect(summary).toContain("## API Domino: BLOCKED");
    expect(summary).toContain("`src/services/CartService.ts`");
    expect(summary).toContain(`git:${base}:specs/openapi.yaml`);
  });
});
