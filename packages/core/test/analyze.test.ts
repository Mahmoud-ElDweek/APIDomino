import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Adapter } from "../src/adapter.js";
import { analyze, chainFiles, mergeGraphs } from "../src/analyze.js";
import { normalizeConfig } from "../src/config.js";
import { UNMAPPED_CHANGE_ID } from "../src/model.js";
import { normalizeOasdiff, type OasdiffEntry } from "../src/oasdiff/normalize.js";
import { chainsOf, renameHints } from "../src/report/helpers.js";
import { formatReport } from "../src/report/format.js";
import { validateReport } from "../src/schema.js";

const fixtures = join(import.meta.dirname, "fixtures");
const demoChanges = normalizeOasdiff(JSON.parse(readFileSync(join(fixtures, "oasdiff-demo.fixture.json"), "utf8")) as OasdiffEntry[]);
const removed = demoChanges.find((c) => c.kind === "removed")!;
const diffProvider = { diff: async () => demoChanges };
const specs = join(fixtures, "specs");

const ep = "endpoint:GET /products/{id}";
const f = (p: string) => `file:web:${p}`;
const stubAdapter: Adapter = {
  name: "stub",
  analyze: async (input) => ({
    usages: [
      { changeId: removed.id, consumer: "web", file: "src/B.vue", line: 3, confidence: "confirmed", strategy: "typed-check", evidence: "TS2339: Property 'id' does not exist" },
      { changeId: removed.id, consumer: "web", file: "src/C.ts", line: 9, confidence: "potential", strategy: "ast-scan", evidence: "res.data.id" },
      { changeId: UNMAPPED_CHANGE_ID, consumer: "web", file: "src/D.ts", line: 1, confidence: "confirmed", strategy: "typed-check", evidence: "TS2322: odd" },
    ],
    graph: {
      nodes: [
        { id: ep, kind: "endpoint", label: "GET /products/{id}" },
        { id: f("src/A.ts"), kind: "file", label: "src/A.ts", status: "safe" },
        { id: f("src/B.vue"), kind: "file", label: "src/B.vue", status: "fallen" },
        { id: f("src/C.ts"), kind: "file", label: "src/C.ts", status: "wobbling" },
      ],
      edges: [
        { from: ep, to: f("src/A.ts"), kind: "calls" },
        { from: f("src/A.ts"), to: f("src/B.vue"), kind: "imports" },
        { from: ep, to: f("src/C.ts"), kind: "calls" },
      ],
    },
    diagnostics: [`saw ${input.changes.length} changes`],
  }),
};

describe("analyze() with a stub adapter (no tests)", () => {
  it("builds a valid report with risk, verdict and the synthetic unmapped change", async () => {
    const config = normalizeConfig({ consumers: [{ name: "web", root: ".", adapter: "stub" }] }, import.meta.dirname);
    const { report, diagnostics } = await analyze({
      config,
      base: join(specs, "base.yaml"),
      head: join(specs, "head.yaml"),
      adapters: { stub: stubAdapter },
      diffProvider,
      runTests: false,
    });
    expect(() => validateReport(report)).not.toThrow();
    expect(report.changes.map((c) => c.id)).toEqual([...demoChanges.map((c) => c.id), UNMAPPED_CHANGE_ID]);
    expect(report.summary).toEqual({ firstDominoes: 3, fallen: 2, wobbling: 1, relatedTests: 0, failedTests: 0, verdict: "blocked" });
    // removed id: 10 × (1 + 1 fallen + 0.4 wobbling) = 24; unmapped (breaking): 10 × (1 + 1) = 20; info: 0
    expect(report.risk).toEqual({ score: 44, level: "high", perChange: { [removed.id]: 24, [demoChanges[1]!.id]: 0, unmapped: 20 } });
    expect(diagnostics).toEqual(["[web] saw 2 changes"]);
    expect(chainFiles(report.graph, ep, "web")).toEqual(["src/A.ts", "src/B.vue", "src/C.ts"]);
    expect(chainsOf(report.graph).map((c) => c.map((n) => n.label).join(" > "))).toEqual([
      "GET /products/{id} > src/A.ts > src/B.vue",
      "GET /products/{id} > src/C.ts",
    ]);

    const md = formatReport(report, "md");
    expect(md).toContain("## API Domino: BLOCKED");
    expect(md).toContain("| 3 | 2 | 1 | 0 | 0 | high (44) |");
    expect(md).toContain("**`src/B.vue`** (fallen)");
    expect(md).toContain("keep `id` as deprecated alongside `productId`");

    const agent = formatReport(report, "agent");
    expect(agent.split("\n")[0]).toBe("API Domino verdict: BLOCKED (risk high, score 44)");
    expect(agent).toContain("- src/B.vue:3  TS2339: Property 'id' does not exist");
    expect(agent).toContain("Wobbling (potential, check by hand, 1 file(s)):");
  });

  it("is safe with no changes and skips adapters", async () => {
    let called = false;
    const config = normalizeConfig({ consumers: [{ name: "web", root: ".", adapter: "stub" }] }, import.meta.dirname);
    const { report } = await analyze({
      config,
      base: join(specs, "base.yaml"),
      head: join(specs, "base.yaml"),
      adapters: { stub: { name: "stub", analyze: async () => ((called = true), { usages: [], graph: { nodes: [], edges: [] }, diagnostics: [] }) } },
      diffProvider: { diff: async () => [] },
    });
    expect(called).toBe(false);
    expect(report.summary.verdict).toBe("safe");
    expect(report.risk.level).toBe("none");
    expect(formatReport(report, "md")).toContain("No API changes.");
  });

  it("explains a missing spec or unknown adapter", async () => {
    const config = normalizeConfig({ consumers: [{ name: "web", root: ".", adapter: "nope" }] }, import.meta.dirname);
    await expect(analyze({ config, diffProvider })).rejects.toThrow(/No base spec/);
    await expect(analyze({ config, base: join(specs, "base.yaml"), head: join(specs, "head.yaml"), diffProvider })).rejects.toThrow(/Unknown adapter "nope"/);
  });
});

describe("helpers", () => {
  it("mergeGraphs keeps the strongest status", () => {
    const g = mergeGraphs([
      { nodes: [{ id: "a", kind: "file", label: "a", status: "safe" }], edges: [] },
      { nodes: [{ id: "a", kind: "file", label: "a", status: "fallen" }], edges: [{ from: "x", to: "a", kind: "calls" }] },
    ]);
    expect(g.nodes).toEqual([{ id: "a", kind: "file", label: "a", status: "fallen" }]);
    expect(g.edges).toHaveLength(1);
  });

  it("renameHints pairs one removed + one added field on the same endpoint", () => {
    expect(renameHints(demoChanges).map((h) => `${h.removed.fieldPath}->${h.added.fieldPath}`)).toEqual(["id->productId"]);
  });
});
