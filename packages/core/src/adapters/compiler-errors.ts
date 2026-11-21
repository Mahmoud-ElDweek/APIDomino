import type { Change } from "../model.js";
import { fieldLeaf } from "../oasdiff/normalize.js";

/** One compiler diagnostic, already relative to the consumer root (forward slashes). */
export interface CompilerError {
  file: string;
  line: number;
  column?: number;
  code?: string;
  message: string;
}

/** Identity used for baseline comparison. Line numbers are stable because only generated types change. */
export function errorKey(e: CompilerError): string {
  return [e.file, e.line, e.column ?? "", e.code ?? "", e.message].join("|");
}

/** Errors present with head types but not with base types (de-duplicated, order kept). */
export function newErrors(baseline: CompilerError[], head: CompilerError[]): CompilerError[] {
  const before = new Set(baseline.map(errorKey));
  const seen = new Set<string>();
  const out: CompilerError[] = [];
  for (const e of head) {
    const key = errorKey(e);
    if (before.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

export interface ErrorMapping {
  change: Change;
  /** How the mapping was made, for evidence and debugging. */
  via: "field-in-message" | "field-in-source" | "endpoint-in-message";
}

const KIND_RANK: Record<Change["kind"], number> = {
  removed: 0,
  "type-changed": 1,
  "required-changed": 2,
  other: 3,
  added: 4,
};
const SEVERITY_RANK: Record<Change["severity"], number> = { breaking: 0, warning: 1, info: 2 };

function best(candidates: Change[]): Change | undefined {
  return [...candidates].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || KIND_RANK[a.kind] - KIND_RANK[b.kind],
  )[0];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Maps a new compiler error to the change that most likely caused it:
 * 1. a quoted name in the message equals a changed field's leaf (e.g. TS2339 "Property 'id' does not exist");
 * 2. the source line accesses a changed field's leaf (`.id`, `id:`, `['id']`);
 * 3. the message or source line mentions a changed endpoint path.
 * Ties prefer breaking over non-breaking and removals over other kinds.
 * Returns undefined when nothing matches; callers must still report the error as unmapped.
 */
export function mapErrorToChange(error: CompilerError, changes: Change[], sourceLine = ""): ErrorMapping | undefined {
  const withField = changes.filter((c) => c.fieldPath);

  const quoted = new Set([...error.message.matchAll(/['"`]([^'"`]+)['"`]/g)].map((m) => m[1]!));
  const byMessage = best(withField.filter((c) => quoted.has(fieldLeaf(c.fieldPath!))));
  if (byMessage) return { change: byMessage, via: "field-in-message" };

  if (sourceLine) {
    const bySource = best(
      withField.filter((c) => {
        const leaf = escapeRegExp(fieldLeaf(c.fieldPath!));
        return new RegExp(`(\\.${leaf}\\b|\\b${leaf}\\s*:|\\[\\s*['"\`]${leaf}['"\`]\\s*\\])`).test(sourceLine);
      }),
    );
    if (bySource) return { change: bySource, via: "field-in-source" };
  }

  const byPath = best(changes.filter((c) => c.path && (error.message.includes(c.path) || sourceLine.includes(c.path))));
  if (byPath) return { change: byPath, via: "endpoint-in-message" };
  return undefined;
}
