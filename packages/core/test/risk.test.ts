import { describe, expect, it } from "vitest";
import type { Change, Usage } from "../src/model.js";
import { RISK_CONFIG, impact, riskLevel, scoreRisk, shouldFail, verdictOf } from "../src/risk.js";

const change = (id: string, severity: Change["severity"]): Change => ({
  id, ruleId: "r", severity, method: "GET", path: "/x", location: "response", kind: "removed", message: "m",
});
const usage = (changeId: string, file: string, confidence: Usage["confidence"]): Usage => ({
  changeId, consumer: "web", file, line: 1, confidence, strategy: "s", evidence: "e",
});

describe("risk formula", () => {
  it("impact = weight × (1 + 1.0×fallen + 0.4×wobbling + 0.5×failed)", () => {
    expect(impact(change("a", "breaking"), { fallenFiles: 2, wobblingFiles: 1, failedTests: 2 })).toBe(44);
    expect(impact(change("a", "warning"), { fallenFiles: 0, wobblingFiles: 0, failedTests: 0 })).toBe(4);
    expect(impact(change("a", "info"), { fallenFiles: 5, wobblingFiles: 5, failedTests: 5 })).toBe(0);
  });

  it("levels: 0 none, <15 low, <40 medium, else high", () => {
    expect([0, 4, 14.9, 15, 39.9, 40].map((s) => riskLevel(s))).toEqual(["none", "low", "low", "medium", "medium", "high"]);
    expect(RISK_CONFIG.thresholds).toEqual({ low: 15, medium: 40 });
  });

  it("counts a file once, and never as both fallen and wobbling", () => {
    const changes = [change("a", "breaking")];
    const usages = [usage("a", "x.ts", "confirmed"), usage("a", "x.ts", "confirmed"), usage("a", "x.ts", "potential"), usage("a", "y.ts", "potential")];
    // weight 10 × (1 + 1×1 fallen + 0.4×1 wobbling) = 24
    expect(scoreRisk(changes, usages, {})).toEqual({ score: 24, level: "medium", perChange: { a: 24 } });
  });
});

describe("verdict", () => {
  const breaking = change("b", "breaking");
  const info = change("i", "info");
  it("blocked on a failed test or a fallen file on a breaking change", () => {
    expect(verdictOf([info], [], [{ consumer: "web", file: "t", name: "n", status: "failed" }])).toBe("blocked");
    expect(verdictOf([breaking], [usage("b", "x", "confirmed")], [])).toBe("blocked");
  });
  it("review-required on wobbling usages or any breaking change", () => {
    expect(verdictOf([info], [usage("i", "x", "potential")], [])).toBe("review-required");
    expect(verdictOf([breaking], [], [])).toBe("review-required");
    expect(verdictOf([info], [usage("i", "x", "confirmed")], [])).toBe("safe");
  });
  it("failOn policy", () => {
    expect(shouldFail("blocked", "blocked")).toBe(true);
    expect(shouldFail("review-required", "blocked")).toBe(false);
    expect(shouldFail("review-required", "review-required")).toBe(true);
    expect(shouldFail("blocked", "never")).toBe(false);
  });
});
