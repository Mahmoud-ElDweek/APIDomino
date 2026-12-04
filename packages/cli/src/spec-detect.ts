import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { httpGet } from "@api-dominoo/core";
import { parse } from "yaml";

/**
 * Finds a backend's spec with no configuration: the URLs where common frameworks serve it on common
 * local ports (NestJS /docs-json and /api-json, Spring /v3/api-docs, FastAPI /openapi.json, ...),
 * then common spec files in the folder.
 */
export const PROBE_PORTS = [3000, 8080, 8000, 5000, 3001, 4000, 8081, 9000];
export const PROBE_PATHS = ["/docs-json", "/api-json", "/v3/api-docs", "/openapi.json", "/swagger.json", "/api-docs", "/swagger/v1/swagger.json", "/openapi.yaml"];
export const PROBE_FILES = ["openapi.yaml", "openapi.yml", "openapi.json", "swagger.yaml", "swagger.json", "specs/openapi.yaml", "docs/openapi.yaml", "api/openapi.yaml"];

export function isSpecText(text: string): boolean {
  try {
    const doc = parse(text) as Record<string, unknown> | null;
    return !!doc && typeof doc === "object" && ("openapi" in doc || "swagger" in doc);
  } catch {
    return false;
  }
}

async function probeUrl(url: string): Promise<string | undefined> {
  try {
    const res = await httpGet(url, { timeoutMs: 800, maxRedirects: 2 });
    return isSpecText(res.body) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The first running server that serves a spec, checked in parallel (port order wins). */
export async function detectSpecUrl(opts: { ports?: number[]; paths?: string[]; host?: string } = {}): Promise<string | undefined> {
  const host = opts.host ?? "localhost";
  const ports = opts.ports ?? PROBE_PORTS;
  const paths = opts.paths ?? PROBE_PATHS;
  const candidates = ports.flatMap((p) => paths.map((path) => `http://${host}:${p}${path}`));
  const found = await Promise.all(candidates.map(probeUrl));
  return found.find((u): u is string => !!u);
}

export function detectSpecFile(dir: string): string | undefined {
  for (const f of PROBE_FILES) {
    const p = join(dir, f);
    if (existsSync(p) && isSpecText(readFileSync(p, "utf8"))) return f;
  }
  return undefined;
}
