import { createHash } from "node:crypto";
import type { Change, ChangeKind, Location, Severity } from "../model.js";

/** One entry of `oasdiff changelog --format json` (fields observed in oasdiff v1.39.0 output). */
export interface OasdiffEntry {
  id: string;
  text: string;
  /** 3 = error (breaking), 2 = warning, 1 = info. */
  level: number;
  operation?: string;
  operationId?: string;
  path?: string;
  section?: string;
  fingerprint?: string;
}

export function severityFromLevel(level: number): Severity {
  if (level >= 3) return "breaking";
  if (level === 2) return "warning";
  return "info";
}

/** Location from the oasdiff check id prefix. */
export function locationFromRuleId(ruleId: string): Location {
  if (ruleId.startsWith("request-parameter") || ruleId.includes("-parameter-")) return "parameter";
  if (ruleId.startsWith("request-")) return "request";
  if (ruleId.startsWith("response-")) return "response";
  return "endpoint";
}

/** Kind from the oasdiff check id. */
export function kindFromRuleId(ruleId: string): ChangeKind {
  if (/-(type|format)-(changed|generalized|specialized)$/.test(ruleId) || ruleId.endsWith("-type-changed")) {
    return "type-changed";
  }
  if (/-became-(required|optional)/.test(ruleId)) return "required-changed";
  if (/-removed(-|$)/.test(ruleId)) return "removed";
  if (/-added(-|$)/.test(ruleId)) return "added";
  return "other";
}

/**
 * Message patterns seen in real oasdiff output (see test/fixtures/*.fixture.json).
 * Ordered: the first match wins. Each yields the raw oasdiff field path in group 1.
 */
const FIELD_PATTERNS: RegExp[] = [
  // "the `orderId` response's property `type` changed from ..." / "the `age` request property `type` changed ..."
  /^the `([^`]+)` (?:response's|request) property `[^`]+` (?:changed|was)/,
  // "the `query` request parameter `expand` became required", "deleted the `header` request parameter `x-trace`",
  // "for the `query` request parameter `dryRun`, the `type` was widened ..."
  /`[^`]+` request parameter `([^`]+)`/,
  // "removed the required property `id` from the response ...", "added the optional property `x` to the response ...",
  // "the request property `quantity` became required", "removed the request property `legacyFlag`"
  /property `([^`]+)`/,
];

/**
 * Converts an oasdiff field path to API Domino notation:
 * "/" separates levels and an inner "items" segment marks array items ("items/items/price" -> "items[].price").
 * Heuristic: a property literally named "items" in the middle of a path is read as an array marker.
 */
export function toFieldPath(raw: string): string {
  const parts = raw.split("/").filter(Boolean);
  let out = "";
  parts.forEach((part, i) => {
    if (part === "items" && i > 0 && i < parts.length - 1) {
      out += "[]";
      return;
    }
    out += out === "" ? part : `.${part}`;
  });
  return out;
}

export function extractFieldPath(text: string): string | undefined {
  for (const re of FIELD_PATTERNS) {
    const m = re.exec(text);
    if (m?.[1]) return toFieldPath(m[1]);
  }
  return undefined;
}

/** Last segment of a field path: "items[].price" -> "price", "profile.age" -> "age". */
export function fieldLeaf(fieldPath: string): string {
  const parts = fieldPath.split(/\.|\[\]/).filter(Boolean);
  return parts[parts.length - 1] ?? fieldPath;
}

export function changeId(c: Omit<Change, "id">): string {
  const key = [c.ruleId, c.severity, c.method, c.path, c.location, c.fieldPath ?? "", c.kind, c.message].join("\u0000");
  return createHash("sha1").update(key).digest("hex").slice(0, 12);
}

export function normalizeOasdiffEntry(entry: OasdiffEntry): Change {
  const base: Omit<Change, "id"> = {
    ruleId: entry.id,
    severity: severityFromLevel(entry.level),
    method: (entry.operation ?? "").toUpperCase(),
    path: entry.path ?? "",
    // No endpoint (e.g. api-version-changed): a spec-level change.
    location: entry.path ? locationFromRuleId(entry.id) : "spec",
    kind: kindFromRuleId(entry.id),
    message: entry.text,
  };
  const fieldPath = extractFieldPath(entry.text);
  if (fieldPath) base.fieldPath = fieldPath;
  return { id: changeId(base), ...base };
}

/** Normalizes and de-duplicates oasdiff entries, keeping oasdiff's order. */
export function normalizeOasdiff(entries: OasdiffEntry[]): Change[] {
  const seen = new Set<string>();
  const out: Change[] = [];
  for (const entry of entries) {
    const change = normalizeOasdiffEntry(entry);
    if (seen.has(change.id)) continue;
    seen.add(change.id);
    out.push(change);
  }
  return out;
}
