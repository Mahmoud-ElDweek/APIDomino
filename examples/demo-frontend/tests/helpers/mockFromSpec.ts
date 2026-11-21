import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { vi } from "vitest";
import { parse } from "yaml";

type Json = Record<string, unknown>;

/** The spec the tests mock against: API_DOMINO_SPEC (set by API Domino to the head spec) or v1. */
export function specPath(): string {
  return process.env.API_DOMINO_SPEC ?? resolve(import.meta.dirname, "..", "..", "specs", "openapi.v1.yaml");
}

function resolveRef(spec: Json, node: unknown): Json | undefined {
  if (!node || typeof node !== "object") return undefined;
  const ref = (node as Json).$ref;
  if (typeof ref !== "string") return node as Json;
  let cur: unknown = spec;
  for (const part of ref.replace(/^#\//, "").split("/")) cur = (cur as Json | undefined)?.[part];
  return cur as Json | undefined;
}

/** Returns the `example` of the first 2xx JSON response of `method path` in the current spec. */
export function mockFromSpec(method: string, path: string): unknown {
  const spec = parse(readFileSync(specPath(), "utf8")) as Json;
  const op = ((spec.paths as Json)?.[path] as Json | undefined)?.[method.toLowerCase()] as Json | undefined;
  if (!op) throw new Error(`${method} ${path} is not in ${specPath()}`);
  const responses = op.responses as Json;
  const status = Object.keys(responses).find((s) => s.startsWith("2"));
  const media = ((responses[status ?? ""] as Json)?.content as Json)?.["application/json"] as Json | undefined;
  if (media?.example !== undefined) return media.example;
  const schema = resolveRef(spec, media?.schema);
  if (schema?.example !== undefined) return schema.example;
  throw new Error(`${method} ${path} has no response example in ${specPath()}`);
}

/** Stubs global fetch so every request answers with the spec example of `method path`. */
export function mockApi(method: string, path: string): void {
  const body = JSON.stringify(mockFromSpec(method, path));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body, { status: 200, headers: { "Content-Type": "application/json" } })),
  );
}
