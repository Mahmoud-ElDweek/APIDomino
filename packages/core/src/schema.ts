import { Ajv } from "ajv";
import type { Report } from "./model.js";

/**
 * JSON Schemas for the API Domino model. `reportSchema` (v2) is the public contract of `--format json`.
 * The v1 schemas are kept to read old reports (`upgradeReport`) and to talk to v1 external adapters.
 */

const changeProperties = {
  id: { type: "string", minLength: 1 },
  ruleId: { type: "string" },
  severity: { enum: ["breaking", "warning", "info"] },
  method: { type: "string" },
  path: { type: "string" },
  fieldPath: { type: "string" },
  kind: { enum: ["removed", "added", "type-changed", "required-changed", "other"] },
  message: { type: "string" },
} as const;
const changeRequired = ["id", "ruleId", "severity", "method", "path", "location", "kind", "message"] as const;

/** Change as in report v1 / adapter protocol v1: no "spec" location, no `accepted`. */
export const changeSchemaV1 = {
  type: "object",
  additionalProperties: false,
  required: changeRequired,
  properties: { ...changeProperties, location: { enum: ["request", "response", "parameter", "endpoint"] } },
} as const;

export const acceptanceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reason"],
  properties: {
    reason: { type: "string", minLength: 1 },
    until: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
    by: { type: "string" },
  },
} as const;

export const changeSchema = {
  type: "object",
  additionalProperties: false,
  required: changeRequired,
  properties: {
    ...changeProperties,
    location: { enum: ["request", "response", "parameter", "endpoint", "spec"] },
    accepted: acceptanceSchema,
  },
} as const;

export const usageSchema = {
  type: "object",
  additionalProperties: false,
  required: ["changeId", "consumer", "file", "line", "confidence", "strategy", "evidence"],
  properties: {
    changeId: { type: "string" },
    consumer: { type: "string" },
    file: { type: "string" },
    line: { type: "integer", minimum: 0 },
    confidence: { enum: ["confirmed", "potential"] },
    strategy: { type: "string" },
    evidence: { type: "string" },
  },
} as const;

export const graphSchema = {
  type: "object",
  additionalProperties: false,
  required: ["nodes", "edges"],
  properties: {
    nodes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "kind", "label"],
        properties: {
          id: { type: "string" },
          kind: { enum: ["endpoint", "file"] },
          label: { type: "string" },
          status: { enum: ["fallen", "wobbling", "safe"] },
        },
      },
    },
    edges: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from", "to", "kind"],
        properties: {
          from: { type: "string" },
          to: { type: "string" },
          kind: { enum: ["calls", "imports", "uses-field"] },
        },
      },
    },
  },
} as const;

const testResultProperties = {
  file: { type: "string" },
  name: { type: "string" },
  status: { enum: ["passed", "failed", "skipped"] },
  message: { type: "string" },
} as const;

export const testResultSchemaV1 = {
  type: "object",
  additionalProperties: false,
  required: ["file", "name", "status"],
  properties: testResultProperties,
} as const;

export const testResultSchema = {
  type: "object",
  additionalProperties: false,
  required: ["consumer", "file", "name", "status"],
  properties: { ...testResultProperties, consumer: { type: "string" }, flaky: { type: "boolean" } },
} as const;

const riskSchema = {
  type: "object",
  additionalProperties: false,
  required: ["score", "level", "perChange"],
  properties: {
    score: { type: "number", minimum: 0 },
    level: { enum: ["none", "low", "medium", "high"] },
    perChange: { type: "object", additionalProperties: { type: "number" } },
  },
} as const;

const summarySchema = {
  type: "object",
  additionalProperties: false,
  required: ["firstDominoes", "fallen", "wobbling", "relatedTests", "failedTests", "verdict"],
  properties: {
    firstDominoes: { type: "integer", minimum: 0 },
    fallen: { type: "integer", minimum: 0 },
    wobbling: { type: "integer", minimum: 0 },
    relatedTests: { type: "integer", minimum: 0 },
    failedTests: { type: "integer", minimum: 0 },
    verdict: { enum: ["safe", "review-required", "blocked"] },
  },
} as const;

/** Report v1 (phase 1). Read-only: use `upgradeReport()` to get a v2 report. */
export const reportSchemaV1 = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://api-domino.dev/schema/report-v1.json",
  title: "API Domino report v1",
  type: "object",
  additionalProperties: false,
  required: ["version", "generatedAt", "base", "head", "changes", "usages", "graph", "tests", "risk", "summary"],
  properties: {
    version: { const: 1 },
    generatedAt: { type: "string" },
    base: { type: "string" },
    head: { type: "string" },
    changes: { type: "array", items: changeSchemaV1 },
    usages: { type: "array", items: usageSchema },
    graph: graphSchema,
    tests: {
      type: "object",
      additionalProperties: false,
      required: ["selected", "results"],
      properties: {
        selected: { type: "array", items: { type: "string" } },
        results: { type: "array", items: testResultSchemaV1 },
      },
    },
    risk: riskSchema,
    summary: summarySchema,
  },
} as const;

/** Report v2: the current contract. */
export const reportSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://api-domino.dev/schema/report-v2.json",
  title: "API Domino report",
  type: "object",
  additionalProperties: false,
  required: ["version", "generatedAt", "base", "head", "changes", "usages", "graph", "tests", "risk", "summary", "diagnostics"],
  properties: {
    version: { const: 2 },
    generatedAt: { type: "string" },
    base: { type: "string" },
    head: { type: "string" },
    changes: { type: "array", items: changeSchema },
    usages: { type: "array", items: usageSchema },
    graph: graphSchema,
    tests: {
      type: "object",
      additionalProperties: false,
      required: ["selected", "results"],
      properties: {
        selected: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["consumer", "file"],
            properties: { consumer: { type: "string" }, file: { type: "string" } },
          },
        },
        results: { type: "array", items: testResultSchema },
      },
    },
    risk: riskSchema,
    summary: summarySchema,
    diagnostics: { type: "array", items: { type: "string" } },
  },
} as const;

const ajv = new Ajv({ allErrors: true, strict: false });
const validate = ajv.compile(reportSchema);
const validateV1 = ajv.compile(reportSchemaV1);

/** Throws with a readable message if `value` is not a valid v2 Report. */
export function validateReport(value: unknown): Report {
  if (!validate(value)) throw new Error(`Invalid API Domino report: ${ajv.errorsText(validate.errors)}`);
  return value as Report;
}

type ReportV1 = {
  version: 1;
  changes: Array<Report["changes"][number] & { location: string }>;
  usages: Report["usages"];
  tests: { selected: string[]; results: Array<{ file: string; name: string; status: string; message?: string }> };
} & Omit<Report, "version" | "changes" | "tests" | "diagnostics">;

/**
 * Reads a report of any supported version and returns a valid v2 report.
 * v1 -> v2: spec-level changes (no path) get location "spec"; test files get their consumer back from
 * the "<consumer>:<file>" prefix (several consumers) or the only consumer; `diagnostics` starts empty.
 * Use it everywhere a stored report is read (dashboard API, files).
 */
export function upgradeReport(value: unknown): Report {
  const version = (value as { version?: unknown } | null)?.version;
  if (version === 2) return validateReport(value);
  if (version !== 1) throw new Error(`Unsupported API Domino report version: ${String(version)}`);
  if (!validateV1(value)) throw new Error(`Invalid API Domino report v1: ${ajv.errorsText(validateV1.errors)}`);
  const v1 = value as unknown as ReportV1;
  const consumers = [...new Set(v1.usages.map((u) => u.consumer))];
  const split = (entry: string): { consumer: string; file: string } => {
    const i = entry.indexOf(":");
    const prefix = i > 0 ? entry.slice(0, i) : "";
    // Windows drive letters ("C:/...") are never consumer names here: phase 1 files were relative.
    if (consumers.length > 1 && consumers.includes(prefix)) return { consumer: prefix, file: entry.slice(i + 1) };
    return { consumer: consumers[0] ?? "app", file: entry };
  };
  const upgraded: Report = {
    ...v1,
    version: 2,
    changes: v1.changes.map((c) => ({
      ...c,
      location: (!c.path && c.id !== "unmapped" ? "spec" : c.location) as Report["changes"][number]["location"],
    })),
    tests: {
      selected: v1.tests.selected.map(split),
      results: v1.tests.results.map((r) => {
        const { consumer, file } = split(r.file);
        return { ...r, consumer, file, status: r.status as Report["tests"]["results"][number]["status"] };
      }),
    },
    diagnostics: [],
  };
  return validateReport(upgraded);
}
