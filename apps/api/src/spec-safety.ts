import { externalRefs } from "@api-dominoo/core";
import { parse } from "yaml";

/**
 * Uploaded specs are untrusted. API Domino runs oasdiff and openapi-typescript on them, which can follow
 * `$ref`s to other files or URLs (local file reads, SSRF). Only in-document refs ("#/...") are allowed.
 */
export function assertSafeSpec(text: string, label: string): void {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (err) {
    throw new Error(`${label} is not valid YAML/JSON: ${(err as Error).message}`);
  }
  if (!doc || typeof doc !== "object" || !("openapi" in doc || "swagger" in doc)) {
    throw new Error(`${label} is not an OpenAPI document (no "openapi" field).`);
  }
  const [first] = externalRefs(doc);
  if (first) throw new Error(`${label} has an external $ref (${first}); only in-document refs ("#/...") are allowed for uploads.`);
}
