import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Ajv } from "ajv";
import type { ApiDominoConfig } from "./config.js";
import { redact } from "./sources/redact.js";

/**
 * `api-domino.lock.json`, committed in the consumer repo: which spec the consumer's code (and its
 * generated types) was last synced to. It only ever holds the redacted source description.
 */
export interface SpecLock {
  version: 1;
  /** Redacted source, e.g. "url:https://staging.acme.com/api-json". */
  source: string;
  fetchedAt: string;
  /** sha256 of the saved spec copy (`specPath`). */
  sha256: string;
  /** The saved copy the types are generated from, relative to the config file. */
  specPath: string;
  /** Type generator used for the last sync, e.g. "openapi-typescript". */
  generator?: string;
}

const lockSchema = {
  type: "object",
  additionalProperties: false,
  required: ["version", "source", "fetchedAt", "sha256", "specPath"],
  properties: {
    version: { const: 1 },
    source: { type: "string" },
    fetchedAt: { type: "string" },
    sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
    specPath: { type: "string", minLength: 1 },
    generator: { type: "string" },
  },
} as const;
const validate = new Ajv({ allErrors: true, strict: false }).compile(lockSchema);

export function lockFilePath(config: ApiDominoConfig): string {
  return resolve(config.dir, config.lock.file);
}

export function readLock(config: ApiDominoConfig): SpecLock | undefined {
  const file = lockFilePath(config);
  if (!existsSync(file)) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`${config.lock.file} is not valid JSON: ${(err as Error).message}`);
  }
  if (!validate(json)) throw new Error(`${config.lock.file} is invalid: ${JSON.stringify(validate.errors?.[0])}`);
  return json as SpecLock;
}

/** Absolute path of the locked spec copy. */
export function lockedSpecPath(config: ApiDominoConfig, lock: SpecLock): string {
  return resolve(config.dir, lock.specPath);
}

export async function writeLock(config: ApiDominoConfig, lock: SpecLock): Promise<string> {
  const file = lockFilePath(config);
  await mkdir(dirname(file), { recursive: true });
  const safe: SpecLock = { ...lock, source: redact(lock.source) };
  await writeFile(file, `${JSON.stringify(safe, null, 2)}\n`, "utf8");
  return file;
}

export function noLockError(config: ApiDominoConfig): Error {
  return new Error(
    `No ${config.lock.file} yet in ${config.dir}: run \`api-domino sync\` first to save the current spec and create the lock.`,
  );
}

