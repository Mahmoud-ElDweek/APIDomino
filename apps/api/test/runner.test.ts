import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectConfig, runAnalysis } from "../src/analysis-runner.js";
import { assertSafeSpec } from "../src/spec-safety.js";

const demo = join(import.meta.dirname, "..", "..", "..", "examples", "demo-frontend");
const spec = (v: string) => readFileSync(join(demo, "specs", `openapi.${v}.yaml`), "utf8");

describe("spec safety for uploads", () => {
  it("accepts in-document refs and rejects external refs and non-OpenAPI files", () => {
    expect(() => assertSafeSpec(spec("v1"), "base")).not.toThrow();
    expect(() => assertSafeSpec("openapi: 3.0.3\nx:\n  $ref: ./other.yaml\n", "base")).toThrow(/external \$ref/);
    expect(() => assertSafeSpec("openapi: 3.0.3\nx:\n  - $ref: 'https://evil.example/x.yaml'\n", "base")).toThrow(/external \$ref/);
    expect(() => assertSafeSpec("hello: world\n", "base")).toThrow(/not an OpenAPI document/);
    expect(() => assertSafeSpec("a: [", "base")).toThrow(/not valid YAML/);
  });
});

describe("runAnalysis (what the BullMQ worker runs)", () => {
  it("analyzes uploaded spec text against the demo project", async () => {
    const config = readFileSync(join(demo, "api-domino.config.yaml"), "utf8");
    const { report } = await runAnalysis({
      rootPath: demo,
      configYaml: config,
      baseSpec: spec("v1"),
      headSpec: spec("v2"),
      baseName: "openapi.v1.yaml",
      headName: "openapi.v2.yaml",
      runTests: false,
    });
    expect(report.base).toBe("upload:openapi.v1.yaml");
    expect(report.summary).toMatchObject({ fallen: 2, wobbling: 1, verdict: "blocked" });
  }, 300_000);

  it("uses the default config when none is given", () => {
    expect(projectConfig(demo, null).consumers[0]).toMatchObject({ adapter: "typescript-vue", root: demo });
  });
});
