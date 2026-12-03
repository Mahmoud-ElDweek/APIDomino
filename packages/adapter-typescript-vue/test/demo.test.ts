import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeOasdiff, type AdapterOutput, type OasdiffEntry } from "@api-dominoo/core";
import { beforeAll, describe, expect, it } from "vitest";
import { astScan, buildImportGraph, loadSources, typescriptVueAdapter } from "../src/index.js";

/**
 * Runs the adapter on examples/demo-frontend with the real demo changes (oasdiff fixture).
 * The expectations are facts about the demo; nothing here is hardcoded in the adapter.
 */
const demo = join(import.meta.dirname, "..", "..", "..", "examples", "demo-frontend");
const changes = normalizeOasdiff(
  JSON.parse(
    readFileSync(join(import.meta.dirname, "..", "..", "core", "test", "fixtures", "oasdiff-demo.fixture.json"), "utf8"),
  ) as OasdiffEntry[],
);
const removed = changes.find((c) => c.kind === "removed")!;

describe("AST scan and import graph on the demo (no compiler)", () => {
  const sources = loadSources(demo, ["src"], ["src/api/schema.d.ts"]);

  it("finds the endpoint callers and only the legacy untyped read", () => {
    const scan = astScan(sources, changes, "web");
    expect([...(scan.callers.get("GET /products/{id}") ?? [])].sort()).toEqual(["src/api/products.ts", "src/legacy/analytics.ts"]);
    expect(scan.usages.map((u) => `${u.file}:${u.line}:${u.confidence}`)).toEqual(["src/legacy/analytics.ts:6:potential"]);
    expect(scan.usages[0]!.changeId).toBe(removed.id);
    expect(scan.usages[0]!.evidence).toContain("res.data.id");
  });

  it("maps .vue script and template lines to the right file lines", () => {
    const tpl = sources.templates.get("src/components/ProductDetails.vue")!;
    expect(tpl.find((t) => t.code === "product.id")?.line).toBe(17);
    const unit = sources.units.find((u) => u.file === "src/components/ProductDetails.vue")!;
    const call = unit.sourceFile.getDescendants().find((n) => n.getText() === "useProductStore()")!;
    expect(call.getStartLineNumber() + unit.lineOffset).toBe(7);
  });

  it("builds the import graph including .vue files", () => {
    const g = buildImportGraph(sources, []);
    expect(g.hasEdge("src/stores/product.ts", "src/api/products.ts")).toBe(true);
    expect(g.hasEdge("src/components/ProductDetails.vue", "src/stores/product.ts")).toBe(true);
    expect(g.hasEdge("src/services/CartService.ts", "src/api/products.ts")).toBe(true);
    expect(g.hasEdge("src/App.vue", "src/components/ProductCard.vue")).toBe(true);
    expect(g.outDegree("src/components/ProductCard.vue")).toBe(0);
  });
});

describe("typescript-vue adapter on the demo (vue-tsc, real)", () => {
  let out: AdapterOutput;
  beforeAll(async () => {
    out = await typescriptVueAdapter.analyze({
      protocolVersion: 1,
      consumer: { name: "web", root: demo, options: { generatedTypesPath: "src/api/schema.d.ts" } },
      specs: { base: join(demo, "specs", "openapi.v1.yaml"), head: join(demo, "specs", "openapi.v2.yaml") },
      changes,
    });
  }, 300_000);

  const files = (confidence: string) => [...new Set(out.usages.filter((u) => u.confidence === confidence).map((u) => u.file))].sort();

  it("Fallen: ProductDetails.vue and CartService.ts (typed check)", () => {
    expect(files("confirmed")).toEqual(["src/components/ProductDetails.vue", "src/services/CartService.ts"]);
    const pd = out.usages.find((u) => u.file === "src/components/ProductDetails.vue")!;
    expect(pd).toMatchObject({ line: 17, strategy: "typed-check", changeId: removed.id });
    expect(pd.evidence).toMatch(/^TS2339: Property 'id' does not exist/);
  });

  it("Wobbling: legacy/analytics.ts (AST scan only)", () => {
    expect(files("potential")).toEqual(["src/legacy/analytics.ts"]);
  });

  it("does not report ProductCard.vue anywhere", () => {
    expect(out.usages.some((u) => u.file.includes("ProductCard"))).toBe(false);
    expect(out.graph.nodes.some((n) => n.label.includes("ProductCard"))).toBe(false);
  });

  it("builds the chains endpoint -> client -> store -> component", () => {
    const ep = "endpoint:GET /products/{id}";
    const f = (p: string) => `file:web:${p}`;
    const has = (from: string, to: string) => out.graph.edges.some((e) => e.from === from && e.to === to);
    expect(has(ep, f("src/api/products.ts"))).toBe(true);
    expect(has(f("src/api/products.ts"), f("src/stores/product.ts"))).toBe(true);
    expect(has(f("src/stores/product.ts"), f("src/components/ProductDetails.vue"))).toBe(true);
    expect(has(f("src/api/products.ts"), f("src/services/CartService.ts"))).toBe(true);
    expect(has(ep, f("src/legacy/analytics.ts"))).toBe(true);
    const status = Object.fromEntries(out.graph.nodes.map((n) => [n.label, n.status]));
    expect(status).toMatchObject({
      "src/api/products.ts": "safe",
      "src/stores/product.ts": "safe",
      "src/components/ProductDetails.vue": "fallen",
      "src/services/CartService.ts": "fallen",
      "src/legacy/analytics.ts": "wobbling",
    });
  });

  it("leaves no unmapped errors and no surprises in diagnostics", () => {
    expect(out.usages.every((u) => u.changeId === removed.id)).toBe(true);
    expect(out.diagnostics).toEqual([]);
  });
});
