/**
 * API Domino domain model.
 *
 * Vocabulary:
 * - First domino  = a single API change (`Change`).
 * - Chain         = dependency path API -> client -> store/service -> component.
 * - Fallen        = confirmed breakage (`confidence: "confirmed"`), proven by a compiler or failing test.
 * - Wobbling      = potential breakage (`confidence: "potential"`), found by a heuristic scan.
 */

export type Severity = "breaking" | "warning" | "info";
export type Location = "request" | "response" | "parameter" | "endpoint";
export type ChangeKind = "removed" | "added" | "type-changed" | "required-changed" | "other";
export type Confidence = "confirmed" | "potential";

/** A first domino: one change between the base and head API specs. */
export interface Change {
  /** Stable id: hash of the other fields. */
  id: string;
  /** oasdiff check id, e.g. "response-property-removed". */
  ruleId: string;
  severity: Severity;
  /** Upper-case HTTP method, e.g. "GET". Empty for synthetic changes. */
  method: string;
  /** OpenAPI path, e.g. "/products/{id}". Empty for synthetic changes. */
  path: string;
  location: Location;
  /** Field path inside the location, e.g. "id" or "items[].price". */
  fieldPath?: string;
  kind: ChangeKind;
  /** Human-readable text from oasdiff. */
  message: string;
}

/** A place in a consumer that depends on a change. */
export interface Usage {
  changeId: string;
  /** Consumer name from config. */
  consumer: string;
  /** File path relative to the consumer root, always with forward slashes. */
  file: string;
  /** 1-based line number. */
  line: number;
  confidence: Confidence;
  /** "typed-check" | "ast-scan" | "compile-check" (or an external adapter's own strategy name). */
  strategy: string;
  /** Proof, e.g. the compiler error text or the matched source line. */
  evidence: string;
}

export type NodeStatus = "fallen" | "wobbling" | "safe";

export interface GraphNode {
  id: string;
  kind: "endpoint" | "file";
  label: string;
  status?: NodeStatus;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: "calls" | "imports" | "uses-field";
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export type TestStatus = "passed" | "failed" | "skipped";

export interface TestResult {
  /** Test file path relative to the consumer root. */
  file: string;
  /** Full test name, e.g. "ProductDetails > shows the product id". */
  name: string;
  status: TestStatus;
  message?: string;
}

export type RiskLevel = "none" | "low" | "medium" | "high";
export type Verdict = "safe" | "review-required" | "blocked";

export interface Report {
  version: 1;
  generatedAt: string;
  base: string;
  head: string;
  changes: Change[];
  usages: Usage[];
  graph: Graph;
  tests: { selected: string[]; results: TestResult[] };
  risk: { score: number; level: RiskLevel; perChange: Record<string, number> };
  summary: {
    firstDominoes: number;
    fallen: number;
    wobbling: number;
    relatedTests: number;
    failedTests: number;
    verdict: Verdict;
  };
}

/** Id of the synthetic change that new, unmappable compiler errors are attached to. */
export const UNMAPPED_CHANGE_ID = "unmapped";
