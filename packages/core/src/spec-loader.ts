/// <reference path="./types/swagger2openapi.d.ts" />
import { readFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bundle, createConfig, getLineColLocation, lint } from "@redocly/openapi-core";
import { parseDocument } from "yaml";

/**
 * Every spec passes through here before diffing:
 * 1. parse (YAML or JSON) with a clear file:line error;
 * 2. Swagger 2.0 is converted to OpenAPI 3.0 (oasdiff silently reports no changes for 2.0);
 * 3. external $refs are bundled into one document;
 * 4. structural validation (Redocly's `struct` rule), so a half-written spec is an error,
 *    never a "breaking change" (oasdiff would report removed endpoints).
 */

export type SpecVersion = "2.0" | "3.0" | "3.1";

export interface LoadedSpec {
  /** The file to diff: the original when nothing changed, else a normalized temp file. */
  path: string;
  /** Version of the input document (before any conversion). */
  version: SpecVersion;
  /** Human-readable notes for the report (conversion, bundling). */
  notes: string[];
}

export interface LoadSpecOptions {
  /** "base" or "head", used in messages. */
  label: string;
  /** How the user wrote the spec (e.g. "git:main:specs/openapi.yaml"); defaults to the path. */
  display?: string;
  /** Allow $refs to other files or URLs. Keep false for untrusted specs (dashboard uploads). */
  allowExternalRefs?: boolean;
}

/** An invalid spec. Always a tool error (exit code 2), never a change. */
export class SpecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpecError";
  }
}

type Json = Record<string, unknown>;

/** All `$ref` values that point outside the document (other files or URLs). */
export function externalRefs(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach((n) => externalRefs(n, out));
  else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string" && !value.startsWith("#")) out.add(value);
      else externalRefs(value, out);
    }
  }
  return out;
}

function detectVersion(doc: Json, where: string): SpecVersion {
  if (doc.swagger === "2.0" || doc.swagger === 2) return "2.0";
  const v = typeof doc.openapi === "string" ? doc.openapi : "";
  if (/^3\.0(\.\d+)?$/.test(v)) return "3.0";
  if (/^3\.1(\.\d+)?$/.test(v)) return "3.1";
  if (v) throw new SpecError(`${where}: unsupported OpenAPI version "${v}" (supported: Swagger 2.0, OpenAPI 3.0 and 3.1).`);
  throw new SpecError(`${where} is not an OpenAPI document: it has no "openapi" (or "swagger: 2.0") field.`);
}

async function writeNormalized(label: string, doc: unknown): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `api-domino-${label}-`));
  const path = join(dir, "openapi.json");
  await writeFile(path, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  return path;
}

async function convertSwagger2(doc: Json, file: string, allowExternalRefs: boolean): Promise<Json> {
  // swagger2openapi is CommonJS without types.
  const s2o = (await import("swagger2openapi")) as unknown as {
    convertObj(o: unknown, opts: Record<string, unknown>): Promise<{ openapi: Json }>;
    default?: { convertObj(o: unknown, opts: Record<string, unknown>): Promise<{ openapi: Json }> };
  };
  const convertObj = s2o.convertObj ?? s2o.default!.convertObj;
  const result = await convertObj(doc, { patch: true, warnOnly: true, resolve: allowExternalRefs, source: file });
  return result.openapi;
}

/** Validates a 3.x file with Redocly's structural rule and throws a readable SpecError. */
async function validateStructure(path: string, where: string): Promise<void> {
  const config = await createConfig({ rules: { struct: "error" } });
  const problems = (await lint({ ref: path, config })).filter((p) => p.severity === "error");
  if (problems.length === 0) return;
  const lines = problems.slice(0, 10).map((p) => {
    const loc = p.location[0];
    let at = loc?.pointer ?? "";
    try {
      if (loc) at += ` (line ${getLineColLocation(loc).start.line})`;
    } catch {
      /* no line info */
    }
    return `  - ${at}: ${p.message}`;
  });
  const more = problems.length > 10 ? `\n  ... and ${problems.length - 10} more` : "";
  throw new SpecError(`${where} is not a valid OpenAPI document (is it half-written?):\n${lines.join("\n")}${more}`);
}

export async function loadSpec(file: string, opts: LoadSpecOptions): Promise<LoadedSpec> {
  const where = `${opts.label} spec ${opts.display ?? file}`;
  const allowExternal = opts.allowExternalRefs ?? true;
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    throw new SpecError(`Cannot read ${where}: ${(err as Error).message}`);
  }
  if (!text.trim()) throw new SpecError(`${where} is empty.`);

  // prettyErrors fills in line/column positions.
  const parsed = parseDocument(text, { prettyErrors: true, uniqueKeys: false });
  if (parsed.errors.length > 0) {
    const e = parsed.errors[0]!;
    const pos = e.linePos?.[0] ? `line ${e.linePos[0].line}, column ${e.linePos[0].col}: ` : "";
    const what = (e.message.split("\n")[0] ?? "").replace(/ at line \d+, column \d+:?$/, "");
    throw new SpecError(`${where} is not valid YAML/JSON: ${pos}${what}`);
  }
  const doc = parsed.toJS() as unknown;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new SpecError(`${where} is not an OpenAPI document (not an object).`);
  const version = detectVersion(doc as Json, where);

  const refs = externalRefs(doc);
  if (refs.size > 0 && !allowExternal) {
    throw new SpecError(`${where} has external $refs (${[...refs].slice(0, 3).join(", ")}); only in-document refs ("#/...") are allowed here.`);
  }

  const notes: string[] = [];
  let path = file;
  if (version === "2.0") {
    const converted = await convertSwagger2(doc as Json, file, allowExternal);
    path = await writeNormalized(opts.label, converted);
    notes.push(`${opts.label} spec: converted Swagger 2.0 to OpenAPI ${String(converted.openapi)} with swagger2openapi before diffing.`);
  } else if (refs.size > 0) {
    const config = await createConfig({});
    const result = await bundle({ ref: file, config, dereference: false });
    const missing = result.problems.filter((p) => p.severity === "error");
    if (missing.length) {
      throw new SpecError(`${where}: could not resolve external $refs: ${missing.slice(0, 3).map((p) => p.message).join("; ")}`);
    }
    path = await writeNormalized(opts.label, result.bundle.parsed);
    const external = [...result.fileDependencies].filter((f) => resolve(f) !== resolve(file)).length;
    notes.push(`${opts.label} spec: bundled ${external} external file(s) into one document before diffing.`);
  }
  await validateStructure(path, where);
  return { path, version, notes };
}
