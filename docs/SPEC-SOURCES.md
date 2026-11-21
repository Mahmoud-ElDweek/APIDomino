# Spec sources

A spec (`spec.base`, `spec.head`, or `--base`/`--head`) can come from a local file, the local git
history, a URL, a remote git repository, or an npm package. Every spec then goes through the same
loader (parse, Swagger 2.0 conversion, bundling, validation) before diffing.

## Forms

```yaml
spec:
  # Short forms (strings)
  head: specs/openapi.yaml                    # local file, relative to this config file
  base: git:main:specs/openapi.yaml           # local git ref (bare path = repo root; ./path = relative)
  # head: https://staging.acme.com/api-json   # URL, no options

  # Object forms
  head:
    url: https://staging.acme.com/api-json
    headers:
      Authorization: "Bearer ${env:BACKEND_SPEC_TOKEN}"
    timeoutMs: 30000          # optional, default 30 s
    allowStale: false         # optional, see "Cache"
  # head: { git: git@github.com:acme/backend.git, ref: main, path: openapi.yaml }
  # head: { git: https://github.com/acme/backend.git, ref: main, path: openapi.yaml, token: "${env:GIT_TOKEN}" }
  # head: { npm: "@acme/api-spec@latest", file: openapi.yaml }
  # head: { npm: ./vendor/acme-api-spec-2.0.0.tgz, file: openapi.yaml }   # local tarball or directory
  # head: { file: specs/openapi.yaml }
```

On the command line, `--base`/`--head` accept the short forms (file, `git:<ref>:<path>`, `https://...`).

## `url`

- HTTP(S) GET with your `headers`, a timeout, a **20 MB** size cap and at most **5 redirects**.
  Headers are sent only to the URL's own origin: they are **dropped when a redirect leaves it**.
- **Swagger UI discovery.** If the URL returns an HTML page (Swagger UI), API Domino looks for the spec:
  1. the spec URL the page configures (`url: "..."` inline, or in `swagger-initializer.js` /
     `swagger-ui-init.js`), read statically, never executed;
  2. `<page path>-json` (NestJS serves `/docs-json` next to `/docs`);
  3. `/api-json`, `/v3/api-docs`, `/swagger.json`, `/openapi.json`, `/swagger/v1/swagger.json`.

  Only same-origin candidates are tried. The report says which one worked.
- `401`/`403` is an authentication error (never falls back to the cache). `5xx`, timeouts and
  connection errors are network errors (may use the cache).

## `git` (remote repository)

- Uses **your existing git credentials**: SSH keys, or your credential helper (Git Credential Manager,
  macOS keychain, ...). API Domino never prompts: it runs git with `GIT_TERMINAL_PROMPT=0` and
  `GCM_INTERACTIVE=never`, so a missing login fails with a clear message instead of hanging on a prompt
  or opening a sign-in window.
- Fetches only what it needs: `git fetch --depth 1 <url> <ref>` into a cache repository, then
  `git show FETCH_HEAD:<path>`. Files the spec references with relative `$ref`s are read from the same
  commit.
- **`token`** (for CI): sent as an HTTP `Authorization: Basic` header (`tokenUser`, default
  `x-access-token`, which GitHub expects; GitLab uses `oauth2`). It is passed to git through the
  `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` environment variables: **never in the URL,
  never in the process arguments** (which other users on the machine can see), never logged. With a
  token, credential helpers are disabled for that call.
- A repository URL with a password in it (`https://user:pass@...`) is refused.

## `npm`

- Registry packages are downloaded with `npm pack <spec> --ignore-scripts`, so your `.npmrc` (registry,
  scopes, auth tokens) applies, and **no package script ever runs**.
- A local `.tgz` or directory works too: tarballs are extracted directly, directories are copied
  (no npm involved).
- The whole package is extracted, so multi-file specs inside it work.

## Credentials

- **`${env:NAME}`** works in any string of a spec source. A missing variable is a clear error naming the
  variable and where it's used (exit code 2).
- **`.env` and `.env.local`** next to the config file are read for `${env:...}` (precedence: the real
  environment, then `.env.local`, then `.env`; an *empty* environment variable doesn't hide a file
  value). These values are **only** used for interpolation: they are never added to the environment of
  child processes, so they never reach your test runs.
- If `.env` is **tracked by git**, API Domino warns (in the report notes and in `doctor`).
- **Literal secrets are refused.** If the config contains something that looks like a credential without
  `${env:`, API Domino refuses to run and names the config path, never the value. That includes
  `Authorization`-style headers, `Bearer`/`Basic` values, `token`/`password` fields, `user:password@` in
  URLs, and secret-looking query parameters (`?api_key=...`).
- **Redaction.** Every resolved credential (and its base64 and URL-encoded forms) is registered and
  removed from all output: stdout, stderr, error messages, reports in every format, report files, cache
  metadata, MCP tool results. Patterns also catch `user:password@` in URLs, secret-looking query
  parameters and `Bearer`/`Basic` values. `e2e/sources.e2e.test.ts` runs every command with a known
  fake token and greps all of these outputs for it.

## Network: proxies and certificates

- `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` are respected for spec fetches **and** the oasdiff download
  (undici's `EnvHttpProxyAgent`). Remote git uses git's own proxy settings (`http.proxy`, or the same
  environment variables, which git reads too).
- **Corporate certificates:** point `NODE_EXTRA_CA_CERTS` at your CA's PEM file. A TLS error (for example
  a self-signed certificate) names the problem and tells you to do exactly that. Don't disable TLS
  verification.

## Cache

- Every remote fetch is cached in `<user cache>/api-domino/specs/<hash>/` with `meta.json`
  (`source`, `fetchedAt`, `sha256`). The hash is of the **redacted** source description, and the
  metadata holds only redacted text. Override the location with `API_DOMINO_CACHE_DIR`.
- **On a network failure:**
  - **Locally**, the cached copy is used, with a note in the report: `... Using the spec cached 2 days
    ago (2026-11-19T14:02:00Z).`
  - **In CI** (the `CI` environment variable is set), the run fails, unless the source sets
    `allowStale: true`.
- Authentication failures, missing variables and "not found" errors never fall back to the cache.

## `doctor`

`api-domino doctor` resolves every configured source and loads it, like `analyze` does: reachable,
authenticated, valid OpenAPI. A failure names the missing variable or the login problem. It never prints
a credential.

## CI

- Set `CI=true` (GitHub Actions does) to fail instead of using a stale cache.
- Pass secrets as environment variables (`env:` in the workflow), referenced from the config with
  `${env:NAME}`.
