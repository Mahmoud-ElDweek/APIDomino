import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { AuthError, httpGet, type HttpGetResult } from "./http.js";
import { redact } from "./redact.js";

export interface UrlSourceConfig {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  allowStale?: boolean;
}

/** Paths tried when a URL returns a Swagger UI page instead of a spec (relative to the page's origin). */
export const DISCOVERY_PATHS = ["/api-json", "/v3/api-docs", "/swagger.json", "/openapi.json", "/swagger/v1/swagger.json"];

function looksLikeHtml(res: HttpGetResult): boolean {
  return /text\/html/i.test(res.contentType) || /^\s*</.test(res.body);
}

function isSpec(text: string): boolean {
  try {
    const doc = parse(text) as Record<string, unknown> | null;
    return !!doc && typeof doc === "object" && ("openapi" in doc || "swagger" in doc);
  } catch {
    return false;
  }
}

/** Spec URLs that a Swagger UI page (or its init script) configures statically: `url: "..."` / `urls: [{ url }]`. */
export function configuredSpecUrls(script: string): string[] {
  return [...script.matchAll(/\burl\s*:\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]!).filter((u) => !/\.(css|js)(\?|$)/.test(u));
}

/** Init scripts referenced by the page (swagger-initializer.js, swagger-ui-init.js, ...). */
function initScripts(html: string): string[] {
  return [...html.matchAll(/<script[^>]+src=["']([^"']*(?:init|initializer|config)[^"']*\.js)["']/gi)].map((m) => m[1]!);
}

/**
 * Fetches a spec from a URL. If the URL serves Swagger UI (HTML), finds the spec: first the URL the
 * page configures (inline or in its init script), then the common JSON paths. Only same-origin
 * candidates are tried, so credentials are never sent to another host.
 */
export async function fetchUrlSpec(cfg: UrlSourceConfig, describe: string): Promise<{ dir: string; path: string; finalUrl: string; notes: string[] }> {
  const opts = { headers: cfg.headers, timeoutMs: cfg.timeoutMs };
  const first = await httpGet(cfg.url, opts);
  const notes: string[] = [];
  let found: HttpGetResult | undefined = looksLikeHtml(first) ? undefined : first;

  if (!found) {
    const origin = new URL(first.url).origin;
    const candidates: string[] = [];
    const add = (u: string, base: string) => {
      try {
        const abs = new URL(u, base);
        if (abs.origin === origin && !candidates.includes(abs.toString())) candidates.push(abs.toString());
      } catch {
        /* not a URL */
      }
    };
    for (const u of configuredSpecUrls(first.body)) add(u, first.url);
    for (const src of initScripts(first.body)) {
      try {
        const script = await httpGet(new URL(src, first.url).toString(), opts);
        for (const u of configuredSpecUrls(script.body)) add(u, script.url);
      } catch (err) {
        if (err instanceof AuthError) throw err;
      }
    }
    // NestJS serves the JSON next to the UI path ("/docs" -> "/docs-json").
    add(`${new URL(first.url).pathname.replace(/\/$/, "")}-json`, first.url);
    for (const p of DISCOVERY_PATHS) add(p, origin);

    for (const candidate of candidates) {
      try {
        const res = await httpGet(candidate, opts);
        if (!looksLikeHtml(res) && isSpec(res.body)) {
          found = res;
          notes.push(`${describe}: the URL serves Swagger UI; using the spec found at ${redact(candidate)}.`);
          break;
        }
      } catch (err) {
        if (err instanceof AuthError) throw err;
      }
    }
    if (!found) {
      throw new Error(
        `${describe}: the URL returned an HTML page (Swagger UI?) and no spec was found at the URL it configures or at ` +
          `${DISCOVERY_PATHS.join(", ")}. Point the source at the JSON/YAML spec URL directly.`,
      );
    }
  }
  // A non-spec body is saved as-is: the spec loader then reports the precise parse error.
  const dir = await mkdtemp(join(tmpdir(), "api-domino-url-"));
  const file = /json/i.test(found.contentType) || /^\s*[{[]/.test(found.body) ? "openapi.json" : "openapi.yaml";
  await writeFile(join(dir, file), found.body, "utf8");
  return { dir, path: join(dir, file), finalUrl: found.url, notes };
}
