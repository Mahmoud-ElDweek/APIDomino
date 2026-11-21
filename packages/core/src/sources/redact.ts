/**
 * Central redaction. Every logger, error message and report path goes through `redact()`.
 *
 * Two layers:
 * 1. Known secrets: every credential API Domino resolves (header values, tokens, their encoded
 *    forms) is registered with `registerSecret()` and replaced verbatim wherever it appears.
 * 2. Patterns, for secrets we never saw: `user:password@` in URLs, secret-looking query parameters,
 *    and `Bearer`/`Basic`/`token` credentials.
 */

const secrets = new Set<string>();
export const REDACTED = "***";

/** Registers a credential so it is removed from all output. Also registers its common encodings. */
export function registerSecret(value: string | undefined): void {
  if (!value || value.length < 4) return;
  secrets.add(value);
  secrets.add(encodeURIComponent(value));
  secrets.add(Buffer.from(value, "utf8").toString("base64"));
}

/** For tests only. */
export function clearSecrets(): void {
  secrets.clear();
}

const QUERY_SECRET =
  /([?&](?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|api[_-]?key|apikey|key|secret|client[_-]?secret|password|passwd|pwd|sig|signature|auth|authorization|code|session|jwt)=)[^&\s#"'<>]+/gi;
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@"']+):([^/\s@"']+)@/gi;
const AUTH_SCHEME = /\b(Bearer|Basic|token|Token)(\s+)[A-Za-z0-9._~+/=-]{8,}/g;

export function redact(text: string): string {
  if (!text) return text;
  let out = text;
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) {
    if (out.includes(s)) out = out.split(s).join(REDACTED);
  }
  return out
    .replace(URL_USERINFO, `$1$2:${REDACTED}@`)
    .replace(QUERY_SECRET, `$1${REDACTED}`)
    .replace(AUTH_SCHEME, `$1$2${REDACTED}`);
}

/** Redacts every string in a JSON-compatible value (used for reports and cache metadata). */
export function redactDeep<T>(value: T): T {
  return JSON.parse(redact(JSON.stringify(value))) as T;
}

/** An Error whose message (and stack) are already redacted. */
export function redactError(err: unknown): Error {
  const e = err instanceof Error ? err : new Error(String(err));
  const out = new Error(redact(e.message));
  out.name = e.name;
  if (e.stack) out.stack = redact(e.stack);
  return out;
}
