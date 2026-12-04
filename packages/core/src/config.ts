import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Ajv } from "ajv";
import { parse } from "yaml";
import { splitCommand } from "./exec.js";
import { assertNoLiteralSecrets, type SpecSource } from "./sources/describe.js";

export type FailOn = "blocked" | "review-required" | "never";

export interface TestsConfig {
  /** Test runner. Only "vitest" is supported in the POC. */
  command: string;
  enabled: boolean;
}

export interface ConsumerConfig {
  name: string;
  /** Absolute after loading (relative to the config file in YAML). */
  root: string;
  /** Built-in adapter name. Ignored when `command` is set. */
  adapter?: string;
  /** External adapter argv (or a command line string), run in the consumer root. */
  command?: string[];
  /** Adapter protocol version the external adapter speaks (default 1). */
  protocolVersion?: 1 | 2;
  options: Record<string, unknown>;
  /** Per-consumer override of the top-level `tests`. */
  tests?: TestsConfig;
}

/** A frontend app's API Domino dashboard, as the backend page sees it. */
export interface AppLink {
  name: string;
  /** e.g. http://localhost:5173/__api-domino */
  url: string;
  /** Link token for POST /check; defaults to API_DOMINO_LINK_TOKEN. Must be ${env:...}. */
  token?: string;
}

export interface ApiDominoConfig {
  spec: { base?: SpecSource; head?: SpecSource };
  consumers: ConsumerConfig[];
  tests: TestsConfig;
  failOn: FailOn;
  /** Lock file for separate repos (`spec.base: lock`, `check`, `sync`). */
  lock: { file: string; specPath: string };
  /** Frontend apps whose dashboards the backend page (`api-domino ui`) collects. */
  apps: AppLink[];
  /** Directory of the config file (or cwd for the default config); spec paths resolve against it. */
  dir: string;
  /** Path of the loaded file, if any. */
  file?: string;
}

export const CONFIG_FILE = "api-domino.config.yaml";

const allowStale = { type: "boolean" } as const;

/** A spec source: a string (file, git:<ref>:<path>, http(s) URL) or an object with options. */
export const specSourceSchema = {
  oneOf: [
    { type: "string", minLength: 1 },
    {
      type: "object",
      additionalProperties: false,
      required: ["url"],
      properties: {
        url: { type: "string", pattern: "^https?://" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        timeoutMs: { type: "integer", minimum: 1 },
        allowStale,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["git", "path"],
      properties: {
        git: { type: "string", minLength: 1 },
        ref: { type: "string", minLength: 1 },
        path: { type: "string", minLength: 1 },
        token: { type: "string" },
        tokenUser: { type: "string" },
        allowStale,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["npm", "file"],
      properties: { npm: { type: "string", minLength: 1 }, file: { type: "string", minLength: 1 }, allowStale },
    },
    { type: "object", additionalProperties: false, required: ["file"], properties: { file: { type: "string", minLength: 1 } } },
  ],
} as const;

const testsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { command: { type: "string", minLength: 1 }, enabled: { type: "boolean" } },
} as const;

/** JSON Schema of api-domino.config.yaml. */
export const configSchema = {
  type: "object",
  additionalProperties: false,
  // A frontend config has consumers; a backend config may only list the apps it watches.
  anyOf: [{ required: ["consumers"] }, { required: ["apps"] }],
  properties: {
    spec: {
      type: "object",
      additionalProperties: false,
      properties: { base: specSourceSchema, head: specSourceSchema },
    },
    apps: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "url"],
        properties: {
          name: { type: "string", pattern: "^[A-Za-z0-9._-]+$" },
          url: { type: "string", pattern: "^https?://" },
          token: { type: "string" },
        },
      },
    },
    consumers: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "root"],
        properties: {
          name: { type: "string", pattern: "^[A-Za-z0-9._-]+$" },
          root: { type: "string" },
          adapter: { type: "string" },
          command: {
            oneOf: [{ type: "string", minLength: 1 }, { type: "array", minItems: 1, items: { type: "string" } }],
          },
          protocolVersion: { enum: [1, 2] },
          options: { type: "object" },
          tests: testsSchema,
        },
        anyOf: [{ required: ["adapter"] }, { required: ["command"] }],
      },
    },
    tests: testsSchema,
    failOn: { enum: ["blocked", "review-required", "never"] },
    lock: {
      type: "object",
      additionalProperties: false,
      properties: { file: { type: "string", minLength: 1 }, specPath: { type: "string", minLength: 1 } },
    },
  },
} as const;

const ajv = new Ajv({ allErrors: true, strict: false });
const validate = ajv.compile(configSchema);

interface RawConsumer {
  name: string;
  root: string;
  adapter?: string;
  command?: string | string[];
  protocolVersion?: 1 | 2;
  options?: Record<string, unknown>;
  tests?: Partial<TestsConfig>;
}
interface RawConfig {
  spec?: { base?: SpecSource; head?: SpecSource };
  consumers?: RawConsumer[];
  apps?: AppLink[];
  tests?: Partial<TestsConfig>;
  failOn?: FailOn;
  lock?: { file?: string; specPath?: string };
}

function testsFrom(raw: Partial<TestsConfig> | undefined, fallback: TestsConfig): TestsConfig {
  return { command: raw?.command ?? fallback.command, enabled: raw?.enabled ?? fallback.enabled };
}

/** Validates a parsed config object and resolves paths against `dir`. */
export function normalizeConfig(raw: unknown, dir: string, file?: string): ApiDominoConfig {
  if (!validate(raw)) {
    throw new Error(`Invalid ${file ?? CONFIG_FILE}: ${ajv.errorsText(validate.errors, { dataVar: "config" })}`);
  }
  const cfg = raw as RawConfig;
  const tests = testsFrom(cfg.tests, { command: "vitest", enabled: true });
  const names = new Set<string>();
  const consumers = (cfg.consumers ?? []).map((c): ConsumerConfig => {
    if (names.has(c.name)) throw new Error(`Duplicate consumer name "${c.name}" in ${file ?? CONFIG_FILE}.`);
    names.add(c.name);
    const out: ConsumerConfig = { name: c.name, root: resolve(dir, c.root), options: c.options ?? {} };
    if (c.adapter) out.adapter = c.adapter;
    if (c.command) out.command = Array.isArray(c.command) ? c.command : splitCommand(c.command);
    if (c.protocolVersion) out.protocolVersion = c.protocolVersion;
    if (c.tests) out.tests = testsFrom(c.tests, tests);
    return out;
  });
  const spec = cfg.spec ?? {};
  // Refuse literal credentials before anything runs (they belong in ${env:...}).
  for (const which of ["base", "head"] as const) if (spec[which]) assertNoLiteralSecrets(spec[which]!, `spec.${which}`);
  const lock = { file: cfg.lock?.file ?? "api-domino.lock.json", specPath: cfg.lock?.specPath ?? "specs/openapi.yaml" };
  const apps = cfg.apps ?? [];
  for (const [i, a] of apps.entries()) assertNoLiteralSecrets(a as unknown as SpecSource, `apps[${i}]`);
  return { spec, consumers, tests, failOn: cfg.failOn ?? "blocked", lock, apps, dir, file };
}

/** Walks up from `start` to find api-domino.config.yaml. */
export function findConfig(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, CONFIG_FILE);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function loadConfig(file: string): ApiDominoConfig {
  const path = resolve(file);
  if (!existsSync(path)) throw new Error(`Config file not found: ${path}`);
  let raw: unknown;
  try {
    raw = parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`Could not parse ${path}: ${(err as Error).message}`);
  }
  return normalizeConfig(raw, dirname(path), path);
}

/** Used when no config file exists: one TypeScript/Vue consumer in `cwd`. */
export function defaultConfig(cwd: string): ApiDominoConfig {
  return normalizeConfig({ consumers: [{ name: "app", root: ".", adapter: "typescript-vue" }] }, cwd);
}

/** Loads the explicit config, else the nearest api-domino.config.yaml above `cwd`, else the default config. */
export function resolveConfig(cwd: string, explicit?: string, note?: (text: string) => void): ApiDominoConfig {
  if (explicit) return loadConfig(resolve(cwd, explicit));
  const found = findConfig(cwd);
  if (found) return loadConfig(found);
  note?.("api-domino: no api-domino.config.yaml found; using one typescript-vue consumer in the current directory.\n");
  return defaultConfig(cwd);
}
