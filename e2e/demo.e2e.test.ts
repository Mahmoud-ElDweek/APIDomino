import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import type { Report } from "@api-domino/core";

/**
 * End-to-end: runs the *built* CLI on examples/demo-frontend and asserts the demo expectations
 * as facts about the output. Nothing here is hardcoded in the tool. Run `pnpm build` first.
 */
const repo = join(import.meta.dirname, "..");
const demo = join(repo, "examples", "demo-frontend");
const cli = join(repo, "packages", "cli", "dist", "bin.js");

function run(args: string[], cwd = demo) {
  const res = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

const fallenFiles = (r: Report) => new Set(r.usages.filter((u) => u.confidence === "confirmed").map((u) => u.file));
const wobblingFiles = (r: Report) => new Set(r.usages.filter((u) => u.confidence === "potential").map((u) => u.file));

describe("demo frontend v1 -> v2 (built CLI, real oasdiff, vue-tsc and Vitest)", () => {
  let report: Report;
  let code: number | null;

  beforeAll(() => {
    expect(existsSync(cli), "run `pnpm build` before the e2e tests").toBe(true);
    const res = run(["analyze", "--base", "specs/openapi.v1.yaml", "--head", "specs/openapi.v2.yaml", "--format", "json", "--quiet"]);
    code = res.code;
    if (!res.stdout.trim().startsWith("{")) throw new Error(`analyze failed (exit ${res.code}): ${res.stderr}`);
    report = JSON.parse(res.stdout) as Report;
  });

  it("finds exactly 1 breaking change", () => {
    expect(report.changes.filter((c) => c.severity === "breaking")).toHaveLength(1);
  });

  it("Fallen includes ProductDetails.vue and CartService.ts", () => {
    expect(fallenFiles(report)).toContain("src/components/ProductDetails.vue");
    expect(fallenFiles(report)).toContain("src/services/CartService.ts");
  });

  it("Wobbling includes legacy/analytics.ts", () => {
    expect([...wobblingFiles(report)].some((f) => f.endsWith("legacy/analytics.ts"))).toBe(true);
  });

  it("ProductCard.vue is absent", () => {
    expect(JSON.stringify(report.usages)).not.toContain("ProductCard");
    expect(report.graph.nodes.some((n) => n.label.includes("ProductCard"))).toBe(false);
  });

  it("ProductCard.spec.ts is not selected", () => {
    expect(report.tests.selected.length).toBeGreaterThan(0);
    expect(report.tests.selected.some((f) => f.includes("ProductCard.spec.ts"))).toBe(false);
  });

  it("at least 2 tests failed", () => {
    expect(report.tests.results.filter((r) => r.status === "failed").length).toBeGreaterThanOrEqual(2);
    expect(report.summary.failedTests).toBeGreaterThanOrEqual(2);
  });

  it("verdict is blocked and the CLI exits 1 (failOn: blocked)", () => {
    expect(report.summary.verdict).toBe("blocked");
    expect(code).toBe(1);
  });

  it("the external adapter path (child process over stdio) gives the same usages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "api-domino-e2e-"));
    const config = join(dir, "api-domino.config.yaml");
    await writeFile(
      config,
      [
        "consumers:",
        "  - name: web",
        `    root: ${JSON.stringify(demo)}`,
        `    command: ${JSON.stringify(["node", cli, "adapter", "typescript-vue"])}`,
        "    options:",
        "      generatedTypesPath: src/api/schema.d.ts",
      ].join("\n"),
    );
    const res = run(["analyze", "--config", config, "--base", "specs/openapi.v1.yaml", "--head", "specs/openapi.v2.yaml", "--format", "json", "--no-tests", "--quiet"]);
    const external = JSON.parse(res.stdout) as Report;
    const key = (r: Report) => r.usages.map((u) => `${u.file}:${u.line}:${u.confidence}:${u.changeId}`).sort();
    expect(key(external)).toEqual(key(report));
  });
});
