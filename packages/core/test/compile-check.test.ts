import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileCheckAdapter, parseErrors } from "../src/adapters/compile-check.js";
import { mapErrorToChange, newErrors } from "../src/adapters/compiler-errors.js";
import { UNMAPPED_CHANGE_ID } from "../src/model.js";
import { normalizeOasdiff, type OasdiffEntry } from "../src/oasdiff/normalize.js";

const fixtures = join(import.meta.dirname, "fixtures");
const demoSpecs = join(import.meta.dirname, "..", "..", "..", "examples", "demo-frontend", "specs");
const changes = normalizeOasdiff(
  JSON.parse(readFileSync(join(fixtures, "oasdiff-demo.fixture.json"), "utf8")) as OasdiffEntry[],
);
const tools = join(fixtures, "fake-compiler", "tools");

describe("compile-check adapter (fake compiler, no other toolchain needed)", () => {
  it("reports only new errors, mapped to the change that caused them", async () => {
    const out = await compileCheckAdapter.analyze({
      protocolVersion: 1,
      consumer: {
        name: "fake",
        root: join(fixtures, "fake-compiler", "project"),
        options: {
          generate: `node "${join(tools, "gen.mjs")}" {spec} {out}`,
          out: "generated/fields.json",
          compile: `node "${join(tools, "compile.mjs")}"`,
          errorPattern: String.raw`^(?<file>[^:\r\n]+):(?<line>\d+): error: (?<message>.+)$`,
        },
      },
      specs: { base: join(demoSpecs, "openapi.v1.yaml"), head: join(demoSpecs, "openapi.v2.yaml") },
      changes,
    });
    const removedId = changes.find((c) => c.fieldPath === "id")!.id;
    // "use ghost" fails with both specs (baseline) and must not be reported.
    expect(out.usages).toEqual([
      {
        changeId: removedId,
        consumer: "fake",
        file: "app.txt",
        line: 4,
        confidence: "confirmed",
        strategy: "compile-check",
        evidence: "unknown field 'id'",
      },
    ]);
    expect(out.diagnostics.join(" ")).toMatch(/1 pre-existing error/);
    expect(out.graph.nodes.map((n) => n.id).sort()).toEqual(["endpoint:GET /products/{id}", "file:fake:app.txt"]);
    expect(out.graph.edges).toEqual([
      { from: "endpoint:GET /products/{id}", to: "file:fake:app.txt", kind: "uses-field" },
    ]);
  }, 60_000);

  it("rejects options without named groups", async () => {
    await expect(
      compileCheckAdapter.analyze({
        protocolVersion: 1,
        consumer: { name: "x", root: ".", options: { generate: "a", out: "b", compile: "c", errorPattern: "(.*)" } },
        specs: { base: "a", head: "b" },
        changes: [],
      }),
    ).rejects.toThrow(/named groups/);
  });
});

describe("compiler error helpers", () => {
  it("parseErrors applies the pattern per line", () => {
    const errs = parseErrors("a.txt:3: error: x\nnoise\nb.txt:10: error: y\n", String.raw`^(?<file>[^:\n]+):(?<line>\d+): error: (?<message>.+)$`, "/r");
    expect(errs).toEqual([
      { file: "a.txt", line: 3, message: "x" },
      { file: "b.txt", line: 10, message: "y" },
    ]);
  });

  it("newErrors drops baseline errors and duplicates", () => {
    const a = { file: "f", line: 1, message: "m" };
    const b = { file: "f", line: 2, message: "m" };
    expect(newErrors([a], [a, b, b])).toEqual([b]);
  });

  it("mapErrorToChange prefers the breaking removal over the info addition", () => {
    const msg = "Property 'id' does not exist on type '{ productId: number; }'. Did you mean 'productId'?";
    expect(mapErrorToChange({ file: "f", line: 1, message: msg }, changes)?.change.fieldPath).toBe("id");
    expect(mapErrorToChange({ file: "f", line: 1, message: "Type mismatch" }, changes, "  return p.id;")?.via).toBe(
      "field-in-source",
    );
    expect(mapErrorToChange({ file: "f", line: 1, message: "nothing" }, changes, "foo()")).toBeUndefined();
    expect(UNMAPPED_CHANGE_ID).toBe("unmapped");
  });
});
