import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
import { redact } from "./redact.js";

/**
 * HTTP for spec fetches and the oasdiff download. Uses undici's EnvHttpProxyAgent, so HTTPS_PROXY,
 * HTTP_PROXY and NO_PROXY are respected. NODE_EXTRA_CA_CERTS works because Node reads it at startup
 * for every TLS connection.
 */

export const MAX_SPEC_BYTES = 20 * 1024 * 1024;

/** A failure where a cached copy may be used (unreachable host, timeout, 5xx). */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkError";
  }
}

/** 401/403 or a rejected login. Never falls back to the cache. */
export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

const TLS_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** Turns a low-level fetch failure into a clear, redacted error. */
export function describeFetchError(err: unknown, url: string): Error {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = e.cause?.code ?? "";
  const where = redact(url);
  if (TLS_CODES.has(code)) {
    return new Error(
      `TLS error fetching ${where}: ${e.cause?.message ?? code} (${code}). If your company uses its own certificate ` +
        `authority, point NODE_EXTRA_CA_CERTS at its PEM file and run again. Don't disable TLS verification.`,
    );
  }
  if (e.name === "TimeoutError" || e.name === "AbortError") return new NetworkError(`Timed out fetching ${where}.`);
  const reason = code || e.cause?.message || e.message || "unknown error";
  return new NetworkError(`Could not reach ${where} (${redact(String(reason))}). Check the URL, your network, and HTTPS_PROXY/NO_PROXY.`);
}

/** fetch() that honors the proxy environment variables. Same signature as the global fetch. */
export const proxyFetch: typeof fetch = ((input: string | URL, init?: RequestInit) =>
  undiciFetch(input as string, { ...(init as object), dispatcher: new EnvHttpProxyAgent() })) as unknown as typeof fetch;

export interface HttpGetOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

export interface HttpGetResult {
  /** Final URL after redirects. */
  url: string;
  status: number;
  contentType: string;
  body: string;
}

async function readCapped(res: Response, maxBytes: number, url: string): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new Error(`${redact(url)} is larger than ${maxBytes} bytes; refusing to download it.`);
  if (!res.body) return "";
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > maxBytes) throw new Error(`${redact(url)} is larger than ${maxBytes} bytes; refusing to download it.`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * GET with a timeout, a size cap and at most `maxRedirects` redirects. Configured headers (credentials)
 * are sent only to the original origin: they are dropped when a redirect leaves it.
 */
export async function httpGet(url: string, opts: HttpGetOptions = {}): Promise<HttpGetResult> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxBytes = opts.maxBytes ?? MAX_SPEC_BYTES;
  const maxRedirects = opts.maxRedirects ?? 5;
  const origin = new URL(url).origin;
  let current = url;
  for (let hop = 0; ; hop++) {
    const sameOrigin = new URL(current).origin === origin;
    let res: Response;
    try {
      res = await proxyFetch(current, {
        redirect: "manual",
        headers: { Accept: "application/json, application/yaml, text/yaml, */*;q=0.5", ...(sameOrigin ? opts.headers : {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw describeFetchError(err, current);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      if (hop >= maxRedirects) throw new Error(`Too many redirects fetching ${redact(url)} (more than ${maxRedirects}).`);
      current = new URL(res.headers.get("location")!, current).toString();
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      throw new AuthError(`${redact(current)} answered HTTP ${res.status}: the credentials were missing or rejected.`);
    }
    if (res.status >= 500) throw new NetworkError(`${redact(current)} answered HTTP ${res.status}.`);
    if (res.status >= 400) throw new Error(`${redact(current)} answered HTTP ${res.status}.`);
    const body = await readCapped(res, maxBytes, current);
    return { url: current, status: res.status, contentType: res.headers.get("content-type") ?? "", body };
  }
}
