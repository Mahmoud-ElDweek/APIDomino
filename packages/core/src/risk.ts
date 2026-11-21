import type { Change, Report, RiskLevel, Severity, TestResult, Usage, Verdict } from "./model.js";

/**
 * All risk weights and thresholds in one place, so they can be tuned and explained
 * (see docs/ARCHITECTURE.md, "Risk scoring").
 *
 *   weight(change) = severityWeight[severity]
 *   impact(change) = weight × (1 + fallen × fallenFiles + wobbling × wobblingFiles + failedTest × failedTests)
 *   score          = Σ impact
 *   level          = 0 → none, < low → low, < medium → medium, otherwise high
 */
export const RISK_CONFIG = {
  severityWeight: { breaking: 10, warning: 4, info: 0 } satisfies Record<Severity, number>,
  factor: { fallen: 1.0, wobbling: 0.4, failedTest: 0.5 },
  thresholds: { low: 15, medium: 40 },
} as const;

export type RiskConfig = typeof RISK_CONFIG;

export interface ChangeImpactInput {
  /** Distinct files with a confirmed usage of this change. */
  fallenFiles: number;
  /** Distinct files with only potential usages of this change. */
  wobblingFiles: number;
  /** Failed tests related to this change. */
  failedTests: number;
}

export function impact(change: Change, input: ChangeImpactInput, cfg: RiskConfig = RISK_CONFIG): number {
  const weight = cfg.severityWeight[change.severity];
  const f = cfg.factor;
  const raw = weight * (1 + f.fallen * input.fallenFiles + f.wobbling * input.wobblingFiles + f.failedTest * input.failedTests);
  return Math.round(raw * 100) / 100;
}

export function riskLevel(score: number, cfg: RiskConfig = RISK_CONFIG): RiskLevel {
  if (score === 0) return "none";
  if (score < cfg.thresholds.low) return "low";
  if (score < cfg.thresholds.medium) return "medium";
  return "high";
}

const fileKey = (u: Usage) => `${u.consumer}:${u.file}`;

/** Fallen / wobbling file counts for one change. A file that is fallen is never also wobbling. */
export function fileCounts(changeId: string, usages: Usage[]): { fallen: Set<string>; wobbling: Set<string> } {
  const own = usages.filter((u) => u.changeId === changeId);
  const fallen = new Set(own.filter((u) => u.confidence === "confirmed").map(fileKey));
  const wobbling = new Set(own.filter((u) => u.confidence === "potential").map(fileKey).filter((f) => !fallen.has(f)));
  return { fallen, wobbling };
}

/**
 * Computes the risk block of the report.
 * `failedTestsByChange` maps a change id to the number of failed tests related to that change.
 */
export function scoreRisk(
  changes: Change[],
  usages: Usage[],
  failedTestsByChange: Record<string, number>,
  cfg: RiskConfig = RISK_CONFIG,
): Report["risk"] {
  const perChange: Record<string, number> = {};
  let score = 0;
  for (const change of changes) {
    const { fallen, wobbling } = fileCounts(change.id, usages);
    const value = impact(
      change,
      { fallenFiles: fallen.size, wobblingFiles: wobbling.size, failedTests: failedTestsByChange[change.id] ?? 0 },
      cfg,
    );
    perChange[change.id] = value;
    score += value;
  }
  score = Math.round(score * 100) / 100;
  return { score, level: riskLevel(score, cfg), perChange };
}

/**
 * blocked          if any failed test, or any fallen file on a breaking change;
 * review-required  if any wobbling usage, or any breaking change;
 * safe             otherwise.
 */
export function verdictOf(changes: Change[], usages: Usage[], results: TestResult[]): Verdict {
  const breaking = new Set(changes.filter((c) => c.severity === "breaking").map((c) => c.id));
  if (results.some((r) => r.status === "failed")) return "blocked";
  if (usages.some((u) => u.confidence === "confirmed" && breaking.has(u.changeId))) return "blocked";
  if (usages.some((u) => u.confidence === "potential") || breaking.size > 0) return "review-required";
  return "safe";
}

/** Exit code policy: 1 when the verdict reaches `failOn`, else 0. */
export function shouldFail(verdict: Verdict, failOn: "blocked" | "review-required" | "never"): boolean {
  if (failOn === "never") return false;
  if (failOn === "blocked") return verdict === "blocked";
  return verdict !== "safe";
}
