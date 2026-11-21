import { Ajv } from "ajv";
import type { Report } from "./model.js";

/** JSON Schemas for the API Domino model. `reportSchema` is the public contract of `--format json`. */

export const changeSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "ruleId", "severity", "method", "path", "location", "kind", "message"],
  properties: {
    id: { type: "string", minLength: 1 },
    ruleId: { type: "string" },
    severity: { enum: ["breaking", "warning", "info"] },
    method: { type: "string" },
    path: { type: "string" },
    location: { enum: ["request", "response", "parameter", "endpoint"] },
    fieldPath: { type: "string" },
    kind: { enum: ["removed", "added", "type-changed", "required-changed", "other"] },
    message: { type: "string" },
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

export const testResultSchema = {
  type: "object",
  additionalProperties: false,
  required: ["file", "name", "status"],
  properties: {
    file: { type: "string" },
    name: { type: "string" },
    status: { enum: ["passed", "failed", "skipped"] },
    message: { type: "string" },
  },
} as const;

export const reportSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://api-domino.dev/schema/report-v1.json",
  title: "API Domino report",
  type: "object",
  additionalProperties: false,
  required: ["version", "generatedAt", "base", "head", "changes", "usages", "graph", "tests", "risk", "summary"],
  properties: {
    version: { const: 1 },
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
        selected: { type: "array", items: { type: "string" } },
        results: { type: "array", items: testResultSchema },
      },
    },
    risk: {
      type: "object",
      additionalProperties: false,
      required: ["score", "level", "perChange"],
      properties: {
        score: { type: "number", minimum: 0 },
        level: { enum: ["none", "low", "medium", "high"] },
        perChange: { type: "object", additionalProperties: { type: "number" } },
      },
    },
    summary: {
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
    },
  },
} as const;

const ajv = new Ajv({ allErrors: true, strict: false });
const validate = ajv.compile(reportSchema);

/** Throws with a readable message if `value` is not a valid Report. */
export function validateReport(value: unknown): Report {
  if (!validate(value)) throw new Error(`Invalid API Domino report: ${ajv.errorsText(validate.errors)}`);
  return value as Report;
}
