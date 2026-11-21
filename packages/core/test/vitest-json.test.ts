import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseVitestJson, type VitestJson } from "../src/tests/vitest.js";

const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8")) as VitestJson;
// The fixtures were captured in examples/demo-frontend on Windows (absolute paths with forward slashes).
const ROOT = "D:/Work/APIDomino/examples/demo-frontend";

describe("parseVitestJson (real Vitest 5.1.1 JSON reporter output)", () => {
  it("parses the v2 run: 3 related files, 2 failures", () => {
    const run = parseVitestJson(fixture("vitest-related-v2.fixture.json"), ROOT);
    expect(run.selected).toEqual(["tests/CartService.spec.ts", "tests/ProductDetails.spec.ts", "tests/productStore.spec.ts"]);
    const failed = run.results.filter((r) => r.status === "failed");
    expect(failed.map((r) => `${r.file} > ${r.name}`)).toEqual([
      "tests/CartService.spec.ts > CartService keys cart lines by product id",
      "tests/ProductDetails.spec.ts > ProductDetails shows the product reference number",
    ]);
    expect(failed[1]!.message).toBe("AssertionError: expected 'Product #' to be 'Product #42' // Object.is equality");
    expect(run.results.filter((r) => r.status === "passed")).toHaveLength(3);
  });

  it("parses Vitest 4.1.12 output the same way (the demo's runner, Node 20 compatible)", () => {
    const run = parseVitestJson(fixture("vitest4-related-v2.fixture.json"), ROOT, "web");
    expect(run.selected).toEqual(["tests/CartService.spec.ts", "tests/ProductDetails.spec.ts", "tests/productStore.spec.ts"]);
    expect(run.results.filter((r) => r.status === "failed").map((r) => r.name)).toEqual([
      "CartService keys cart lines by product id",
      "ProductDetails shows the product reference number",
    ]);
    expect(run.results.every((r) => r.consumer === "web")).toBe(true);
  });

  it("parses a select-only run (all skipped) and an empty run", () => {
    const sel = parseVitestJson(fixture("vitest-related-select-only.fixture.json"), ROOT);
    expect(sel.selected).toHaveLength(3);
    expect(sel.results.every((r) => r.status === "skipped")).toBe(true);
    expect(parseVitestJson(fixture("vitest-related-none.fixture.json"), ROOT)).toEqual({ selected: [], results: [] });
  });

  it("reports a test file that failed to load as a failed test", () => {
    const run = parseVitestJson(
      { testResults: [{ name: `${ROOT}/tests/x.spec.ts`, status: "failed", message: "SyntaxError: boom\n at x", assertionResults: [] }] },
      ROOT,
    );
    expect(run.results).toEqual([{ consumer: "app", file: "tests/x.spec.ts", name: "(test file failed to run)", status: "failed", message: "SyntaxError: boom" }]);
  });
});
