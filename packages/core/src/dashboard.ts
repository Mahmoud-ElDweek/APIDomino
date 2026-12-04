import { Ajv } from "ajv";
import type { Report } from "./model.js";
import { reportSchema } from "./schema.js";
import { suggestion } from "./report/helpers.js";
import { redactDeep } from "./sources/redact.js";

/**
 * Data for the API Domino dashboards ("Swagger for consumers").
 * Every frontend app serves an AppDashboard at /__api-domino/report.json (live or as a snapshot);
 * the backend page (`api-domino ui`) serves a BackendDashboard that collects them.
 */

/** live = a running dev server that re-checks on change; snapshot = computed at build time. */
export type DashboardMode = "live" | "snapshot";

export interface AppDashboard {
  kind: "app";
  /** App (consumer) name, e.g. "web". */
  app: string;
  mode: DashboardMode;
  checkedAt: string;
  /** The backend spec that was checked, redacted (e.g. "url:http://localhost:3000/docs-json"). */
  source: string;
  /** The spec this app is synced to (its lock), if any. */
  lock?: { specPath: string; sha256: string; fetchedAt: string };
  /** The backend spec has the same hash as the lock: nothing changed. */
  upToDate: boolean;
  /** Present when something changed (and the analysis ran). */
  report?: Report;
  /** Plain-language fix direction (rename hint, ...). */
  suggestion?: string;
  /** The check could not run (bad spec, backend unreachable, ...). */
  error?: string;
}

/** One row of the backend page. */
export type AppState = "live" | "snapshot" | "last-known" | "unreachable" | "checking";

export interface AppStatus {
  name: string;
  /** The app's dashboard link, e.g. http://localhost:5173/__api-domino */
  url: string;
  state: AppState;
  /** When `dashboard` was produced. */
  checkedAt?: string;
  dashboard?: AppDashboard;
  /** Why the app is unreachable or failed, redacted. */
  error?: string;
}

export interface BackendDashboard {
  kind: "backend";
  checkedAt: string;
  spec: {
    /** Where the backend spec is read from, redacted. */
    ref?: string;
    status: "ok" | "waiting" | "error";
    /** sha256 of the current spec. */
    sha256?: string;
    /** When the spec last changed (a backend restart). */
    changedAt?: string;
    error?: string;
  };
  apps: AppStatus[];
}

export type DashboardData = AppDashboard | BackendDashboard;

const appDashboardSchema = {
  type: "object",
  required: ["kind", "app", "mode", "checkedAt", "source", "upToDate"],
  properties: {
    kind: { const: "app" },
    app: { type: "string", minLength: 1 },
    mode: { enum: ["live", "snapshot"] },
    checkedAt: { type: "string" },
    source: { type: "string" },
    upToDate: { type: "boolean" },
    lock: {
      type: "object",
      required: ["specPath", "sha256", "fetchedAt"],
      properties: { specPath: { type: "string" }, sha256: { type: "string" }, fetchedAt: { type: "string" } },
    },
    report: reportSchema,
    suggestion: { type: "string" },
    error: { type: "string" },
  },
} as const;

const ajv = new Ajv({ allErrors: true, strict: false });
const validateApp = ajv.compile<AppDashboard>(appDashboardSchema);

/** Validates an app dashboard fetched from another app (untrusted input). */
export function parseAppDashboard(value: unknown): AppDashboard {
  if (!validateApp(value)) throw new Error(`Not an API Domino app dashboard: ${ajv.errorsText(validateApp.errors)}`);
  return value as AppDashboard;
}

/** One line for the terminal, e.g. "web BLOCKED (2 components, 2 failed tests)". */
export function describeApp(status: Pick<AppStatus, "name" | "state" | "dashboard" | "error">): string {
  const d = status.dashboard;
  if (!d) return `${status.name} ${status.state.toUpperCase()}${status.error ? ` (${status.error})` : ""}`;
  if (d.error) return `${status.name} ERROR (${d.error})`;
  if (d.upToDate || !d.report) return `${status.name} UP TO DATE`;
  const s = d.report.summary;
  const parts = [`${s.fallen} fallen`, `${s.wobbling} wobbling`];
  if (s.failedTests) parts.push(`${s.failedTests} failed tests`);
  const stale = status.state === "live" ? "" : `, ${status.state}`;
  return `${status.name} ${s.verdict.toUpperCase().replace("-", " ")} (${parts.join(", ")}${stale})`;
}

export interface AppDashboardInput {
  app: string;
  mode: DashboardMode;
  source: string;
  lock?: AppDashboard["lock"];
  upToDate: boolean;
  report?: Report;
  error?: string;
  checkedAt?: string;
}

/** Builds the data an app's dashboard serves (adds the suggested fix from the report). */
export function toAppDashboard(input: AppDashboardInput): AppDashboard {
  const out: AppDashboard = {
    kind: "app",
    app: input.app,
    mode: input.mode,
    checkedAt: input.checkedAt ?? new Date().toISOString(),
    source: input.source,
    upToDate: input.upToDate,
  };
  if (input.lock) out.lock = { specPath: input.lock.specPath, sha256: input.lock.sha256, fetchedAt: input.lock.fetchedAt };
  if (input.report && !input.upToDate) {
    out.report = input.report;
    const fix = suggestion(input.report);
    if (fix) out.suggestion = fix;
  }
  if (input.error) out.error = input.error;
  return redactDeep(out);
}
