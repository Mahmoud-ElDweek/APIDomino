import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toProtocolV1, parseAdapterInput, type AdapterInput } from "../src/adapter.js";
import type { Change } from "../src/model.js";
import { formatReport } from "../src/report/format.js";
import { upgradeReport, validateReport } from "../src/schema.js";

/** A real v1 report, stored by the phase 1 dashboard (demo v1 -> v2). */
const v1 = () => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "report-v1.fixture.json"), "utf8"));

describe("upgradeReport (v1 -> v2)", () => {
  it("reads the real phase 1 report as a valid v2 report", () => {
    const r = upgradeReport(v1());
    expect(r.version).toBe(2);
    expect(r.diagnostics).toEqual([]);
    expect(r.tests.selected).toEqual([
      { consumer: "web", file: "tests/CartService.spec.ts" },
      { consumer: "web", file: "tests/ProductDetails.spec.ts" },
      { consumer: "web", file: "tests/productStore.spec.ts" },
    ]);
    expect(r.tests.results.every((t) => t.consumer === "web" && !t.file.includes(":"))).toBe(true);
    expect(r.summary).toEqual(v1().summary);
    expect(() => validateReport(r)).not.toThrow();
  });

  it("gives spec-level changes the new 'spec' location and splits consumer prefixes", () => {
    const old = v1();
    old.changes.push({ id: "x1", ruleId: "api-version-changed", severity: "info", method: "", path: "", location: "endpoint", kind: "other", message: "v" });
    old.usages.push({ ...old.usages[0], consumer: "admin" });
    old.tests.selected = ["web:tests/a.spec.ts", "admin:tests/b.spec.ts"];
    old.tests.results = [{ file: "admin:tests/b.spec.ts", name: "b", status: "passed" }];
    const r = upgradeReport(old);
    expect(r.changes.find((c) => c.id === "x1")!.location).toBe("spec");
    expect(r.tests.selected).toEqual([{ consumer: "web", file: "tests/a.spec.ts" }, { consumer: "admin", file: "tests/b.spec.ts" }]);
    expect(r.tests.results[0]).toMatchObject({ consumer: "admin", file: "tests/b.spec.ts" });
  });

  it("passes v2 through and rejects unknown versions", () => {
    const r = upgradeReport(v1());
    expect(upgradeReport(r)).toEqual(r);
    expect(() => upgradeReport({ version: 3 })).toThrow(/Unsupported/);
    expect(() => upgradeReport({ version: 1 })).toThrow(/Invalid API Domino report v1/);
  });

  it("formats use the report's own diagnostics", () => {
    const r = { ...upgradeReport(v1()), diagnostics: ["typed-check skipped: no node_modules"] };
    expect(formatReport(r, "agent")).toContain("Notes: typed-check skipped: no node_modules");
    expect(formatReport(r, "md")).toContain("- typed-check skipped: no node_modules");
    expect(JSON.parse(formatReport(r, "json")).diagnostics).toEqual(["typed-check skipped: no node_modules"]);
  });
});

describe("adapter protocol v2 -> v1 down-conversion", () => {
  const change = (id: string, location: Change["location"], extra: Partial<Change> = {}): Change => ({
    id, ruleId: "r", severity: "breaking", method: location === "spec" ? "" : "GET", path: location === "spec" ? "" : "/x",
    location, kind: "removed", message: "m", ...extra,
  });
  const input: AdapterInput = {
    protocolVersion: 2,
    consumer: { name: "web", root: "/r", options: {} },
    specs: { base: "/b", head: "/h" },
    changes: [change("a", "response", { accepted: { reason: "agreed" } }), change("s", "spec")],
  };

  it("drops spec-location changes and strips acceptances", () => {
    const v1Input = toProtocolV1(input);
    expect(v1Input.protocolVersion).toBe(1);
    expect(v1Input.changes.map((c) => c.id)).toEqual(["a"]);
    expect(v1Input.changes[0]).not.toHaveProperty("accepted");
    expect(() => parseAdapterInput(v1Input)).not.toThrow();
  });

  it("validates each version against its own schema", () => {
    expect(() => parseAdapterInput(input)).not.toThrow();
    expect(() => parseAdapterInput({ ...input, protocolVersion: 1 })).toThrow(/Invalid adapter input/);
  });
});
