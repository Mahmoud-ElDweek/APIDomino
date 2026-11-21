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
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string" && !value.startsWith("#")) {
        throw new Error(`${label} has an external $ref (${value}); only in-document refs ("#/...") are allowed for uploads.`);
      }
      walk(value);
    }
  };
  walk(doc);
}
