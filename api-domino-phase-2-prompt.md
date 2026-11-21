# API Domino, phase 2: real-world teams

You are continuing work on **API Domino**, the existing monorepo in this directory. Phase 1 built a working proof of concept for one setup: a Vue + TypeScript frontend that uses openapi-typescript types, with the spec in the same repo, and Vitest tests.

Phase 2 makes it work for how real teams actually work: **frontend and backend in separate repos**, private specs that need authentication, the common frameworks (Vue, Nuxt, React, Next.js, Angular), the common type generators, Jest, and CI defaults. It also fixes the most important items in `docs/LIMITATIONS.md`.

Read these first, and treat them as the source of truth for the current design:
- `docs/ARCHITECTURE.md`
- `docs/ADAPTER-PROTOCOL.md`
- `docs/LIMITATIONS.md`
- `packages/core/src/model.ts` and the existing e2e tests

---

## Ground rules (same as phase 1, plus three)

- TypeScript `strict`, pnpm workspaces, tsup, Vitest. Cross-platform: Node scripts only, no Bash.
- **No AI in detection.** Everything stays deterministic.
- **`packages/core` stays framework-free.** Framework knowledge lives in adapters.
- **Real tool output first.** Before parsing any tool's output (Jest JSON, ngc errors, orval/hey-api output, swagger2openapi, git errors), run the tool, save real output as a fixture, and test the parser against it.
- **Milestones in order.** After each one, run its verification step, keep **all existing tests and e2e tests green**, update `docs/LIMITATIONS.md` for anything you simplified, and commit.
- **New rule: secrets never leak.** No credential may appear in stdout, stderr, logs, reports (any format), cache files, the lock file, error messages or test snapshots. Every milestone that touches credentials adds a test that greps all outputs for the test secret.
- **New rule: backward compatibility.** Existing `api-domino.config.yaml` files from phase 1 must keep working (migrate them in memory and print a one-line deprecation note where relevant).
- **New rule: honest confidence.** Whenever a strategy is skipped or weakened (no TypeScript, `strict` off, typed check skipped, tests skipped), the report says so in its notes, and the verdict text reflects it.

---

## Milestone 0: Model cleanup and test matrix

1. **Report schema v2** (bump `Report.version` to 2, update `reportSchema`, all formats and the dashboard):
   - Add `diagnostics: string[]` to the report (today they only go to stderr).
   - Add `consumer` to `TestResult` and stop prefixing file paths with `<consumer>:`.
   - Add `"spec"` to `Location` for spec-level changes (e.g. `api-version-changed`).
   - Add optional `flaky?: boolean` to `TestResult` (used in milestone 7).
   - Add `accepted?: { reason: string; until?: string; by?: string }` to `Change` (used in milestone 8).
2. **Node versions:** find out exactly why Node 22.12+ is required. If the reason is something like `require(esm)`, support **Node 20.19+** too if feasible. Document the real minimum in the README and enforce it in `doctor` with a clear message.
3. **CI matrix:** run the test suite on Linux, macOS and Windows, on every supported Node version. Run the demo e2e with **npm, pnpm and yarn (node-modules linker)** installs of the demo consumer.

**Verify:** all existing tests pass against schema v2; the CI workflow lints; the matrix runs locally for at least the current OS + Node.

---

## Milestone 1: Spec input hardening

Add a `SpecLoader` step in core that every spec passes through before diffing:

1. **Parse and validate.** An invalid or half-written spec gives a clear error (file, line if available, what is wrong) and exit code 2. It is **never** reported as a breaking change.
2. **Swagger 2.0.** Detect it and convert it to OpenAPI 3 with `swagger2openapi` before diffing (first check what oasdiff does with 2.0 directly). Add a note to the report that conversion happened.
3. **Bundling.** Multi-file specs with external `$ref`s are bundled into one file before diffing (use a maintained bundler such as `@redocly/openapi-core`). This fixes the external-refs limitation for both the base temp copy and the working copy. In the dashboard keep external refs disabled for uploads.
4. **OpenAPI 3.1.** Check what oasdiff supports for 3.1 and document it.

**Verify:** fixtures for an invalid YAML spec, a Swagger 2.0 spec, a multi-file spec with external refs, and a 3.1 spec; each produces the documented result.

---

## Milestone 2: Spec sources and authentication

Today a spec is a file path or `git:<ref>:<path>`. Add a `SpecSource` abstraction in core with these sources. The short string form keeps working; an object form allows options.

```yaml
spec:
  base: lock                          # milestone 3
  head:
    url: https://staging.acme.com/api-json
    headers:
      Authorization: "Bearer ${env:BACKEND_SPEC_TOKEN}"
  # head: { git: https://github.com/acme/backend.git, ref: main, path: openapi.yaml }
  # head: { git: https://github.com/acme/backend.git, ref: main, path: openapi.yaml, token: "${env:GIT_TOKEN}" }
  # head: { npm: "@acme/api-spec@latest", file: openapi.yaml }
  # head: specs/openapi.yaml           # local file (as today)
  # head: git:HEAD:specs/openapi.yaml  # local git ref (as today)
```

**Sources:**
- **`url`**: HTTP(S) fetch with optional headers, timeout, size cap (20 MB), limited redirects.
  - **Swagger UI discovery:** if the response is HTML, try the common JSON paths relative to the URL (`/api-json`, `/v3/api-docs`, `/swagger.json`, `/openapi.json`, `/swagger/v1/swagger.json`, and the `url` configured inside the Swagger UI page if it can be read statically). Report which one worked.
- **`git` (remote)**: uses the **developer's existing git credentials** (SSH keys or credential helper). Fetch only what is needed into a cache repo (e.g. `git fetch --depth 1 origin <ref>` then `git show FETCH_HEAD:<path>`). Optional `token` for CI, passed with `git -c http.extraHeader=...`, never in the URL, never logged.
- **`npm`**: uses `npm pack <spec>` so the user's `.npmrc` auth applies; extract the file from the tarball. A local tarball or directory path also works (used by tests).
- **`file`** and **`git:<ref>:<path>`**: as today.

**Credential rules:**
- `${env:NAME}` interpolation in any string value of the spec config. Missing variable → clear error naming the variable, exit 2.
- Load `.env` and `.env.local` from the project root if present. If `.env` is **tracked by git**, warn.
- If the config file itself contains something that looks like a literal secret (e.g. `Bearer` followed by a long token without `${env:`), refuse to run and explain.
- Central `redact()` used by every logger, error and report path: removes header values, tokens, `user:password@` in URLs and secret-looking query parameters.

**Network:**
- Respect `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and `NODE_EXTRA_CA_CERTS` for spec fetches **and** the oasdiff download (e.g. undici's `EnvHttpProxyAgent`).
- TLS errors (self-signed certs) give a clear message pointing to `NODE_EXTRA_CA_CERTS`.

**Cache:**
- Every remote fetch is cached (`~/.cache/api-domino/specs/<hash of redacted source>`, with `fetchedAt`).
- On a network failure: **locally**, fall back to the cache with a warning (`using spec cached 2 days ago`); **in CI** (detect the `CI` env var), fail unless `allowStale: true`.

**`doctor`** checks every configured source: reachable, authenticated, parseable. It names the missing variable or login, never prints a credential.

**Verify (all offline, no real secrets):**
- A local HTTP test server that requires a bearer token: without the env var → clear error; with a wrong token → 401 message; with the right token → the spec loads. Swagger UI HTML page → discovery finds the JSON.
- A local bare git repo used through a `file://` URL with two commits (v1, v2).
- A local npm tarball.
- The **secret-leak test**: run every command with a known fake token and assert it appears nowhere in stdout, stderr, reports, cache or lock files.

---

## Milestone 3: Lock file, `check` and `sync` (separate repos)

This is how a frontend repo works against a backend in another repo.

**Lock file** `api-domino.lock.json` (committed in the consumer repo):
```jsonc
{ "version": 1,
  "source": "url:https://staging.acme.com/api-json",   // redacted form only
  "fetchedAt": "2026-11-20T14:02:00Z",
  "sha256": "…",
  "specPath": "specs/openapi.yaml",                     // the saved copy the types are generated from
  "generator": "openapi-typescript" }
```

**Commands:**
- `api-domino check`: head = fetch from the configured source; base = the locked `specPath`. Full analysis, changes nothing. If the fetched spec's hash equals the lock, print "up to date" quickly.
- `api-domino sync [--dry-run]`: print the check summary, then write the new spec to `specPath`, regenerate types with the configured generator (milestone 4), and update the lock. It never modifies other source files.
- `base: lock` in config means "the locked spec".
- `api-domino init` (fully built in milestone 4) can create the lock from a source.

**Backend example** `examples/separate-repos/backend`: a minimal **NestJS** app using `@nestjs/swagger`, with `scripts/write-spec.ts` that builds the OpenAPI document and writes `openapi.yaml` **without starting the HTTP server**, then exits. Its README shows a GitHub workflow that runs the script on every merge and commits the spec or attaches it to a release. This is the recommended team setup.

**Frontend example** `examples/separate-repos/frontend`: the existing Vue demo, configured with `base: lock` and a remote head source.

**Verify (e2e, offline):** create a temp bare "backend" repo with spec v1 committed, `sync` the frontend to it, commit spec v2 in the backend, run `check` → the same fallen/wobbling/negative-control results as the phase 1 demo; run `sync` → lock and types updated; run `check` again → up to date. Repeat with the URL source (test server with token) and the npm source.

---

## Milestone 4: TypeScript adapter with framework profiles and configurable generators

Refactor `packages/adapter-typescript-vue` into **`packages/adapter-typescript`**: one shared engine (temp copy, baseline-vs-head compiler errors, AST scan, import graph, chains, mapping) plus small **framework profiles**. Config `adapter: typescript-vue` keeps working as an alias for `adapter: typescript` + `framework: vue`.

**Framework profiles** (each defines the type-check command, how to read templates, and file extensions):

| Framework | Type check | Templates for the AST scan |
|---|---|---|
| `vue` | `vue-tsc --noEmit` (as today) | `@vue/compiler-sfc` (as today) |
| `nuxt` | Run `nuxi prepare` in the temp copy, then `vue-tsc` with the generated Nuxt tsconfig (or `nuxi typecheck`; pick what works reliably and document why) | as Vue |
| `react` | `tsc --noEmit -p <tsconfig>` | TSX is TypeScript, nothing extra |
| `next` | `tsc --noEmit` (handle `next-env.d.ts` and the Next TS plugin) | as React |
| `angular` | `ngc -p <tsconfig.app.json>` with a **temp tsconfig that extends the project's and sets `angularCompilerOptions.strictTemplates: true`** (never modify the user's files) | `@angular/compiler` `parseTemplate` for external `.html` templates and inline `template:` strings, with line mapping |

- `framework: auto` (the default) detects from `package.json` dependencies, in this order: `nuxt` → `next` → `@angular/core` → `vue` → `react`. Ambiguous or none → clear message asking for `framework:`.
- Svelte is **not** in this phase; leave a documented extension point.

**Configurable type generators** (most teams don't use openapi-typescript):

```yaml
options:
  generator: openapi-typescript   # openapi-typescript | orval | hey-api | command
  generatedPath: src/api/schema.d.ts   # a file or a directory
  generatorCommand: "node ./scripts/gen-api.mjs {spec} {out}"   # only for generator: command
```

- Built-in presets: **openapi-typescript**, **orval** (override input/output with its CLI flags so the user's orval config is reused), **@hey-api/openapi-ts**. Run each one for real and fixture its output.
- `command` covers anything else (openapi-generator, NSwag, RTK Query codegen…). Document examples in `docs/FRAMEWORKS.md`.
- The typed check regenerates with the **same** generator for both base and head.

**`api-domino init`**: detects framework, generator (from dependencies, `package.json` scripts, `orval.config.*`, `openapi-ts.config.*`), test runner, tsconfig, spec location, and writes `api-domino.config.yaml`. Non-interactive by default (prints what it detected and why), `--yes` to overwrite. With `--source <url|git|npm>` it also creates the lock.

**`doctor`** additionally reports: detected framework and generator, whether `strict`/`strictNullChecks` are on (warn if not: "nullable and optional changes may be missed"), for Angular whether templates can be strictly checked, and whether the project is JavaScript-only.

**Verify:** the existing Vue demo and all its e2e tests pass through the new adapter, via both `typescript-vue` (alias) and `typescript` + `framework: auto`.

---

## Milestone 5: Demo per framework and a parity e2e matrix

Create demos that implement the **same scenario** as the Vue demo, idiomatically for each framework:

- `examples/demo-react` (Vite + React + TanStack Query + **orval** client + **Jest**).
- `examples/demo-next` (Next.js App Router, one server component that fetches the product + one client component + **@hey-api/openapi-ts** + Vitest).
- `examples/demo-angular` (standalone components, `HttpClient`, external `.html` template that shows `product.id`, generator: openapi-typescript or a `command` generator, tests with **Jest** or the Angular default runner, whichever is reliable with related-test selection; document the choice).
- `examples/demo-nuxt` (Nuxt 4, `useFetch`/`$fetch`, Vitest).

Each demo has the same roles: **product details view** (Fallen), **cart service** (Fallen), **legacy untyped analytics** (Wobbling), **product card** using only name and price (must **not** be affected), and tests where details and cart tests fail with v2 while the card test is not selected.

**Parity e2e:** one test file runs v1 → v2 on every demo and asserts the same facts for each: 1 breaking change; details + cart Fallen; analytics Wobbling; card absent; card test not selected; ≥ 2 failed tests; verdict `blocked`.

**Verify:** the parity matrix is green for all five demos (Vue, Nuxt, React, Next, Angular).

---

## Milestone 6: Analysis accuracy

1. **URL matching**
   - Strip the path part of the spec's `servers` URLs.
   - Detect client base URLs: `axios.create({ baseURL })`, openapi-fetch `createClient({ baseUrl })`, Angular interceptors are out of scope. Env-based base URLs (`import.meta.env.X`, `process.env.X`, `environment.apiUrl`) count as an unknown prefix.
   - Match by **path segment suffix**: a call matches an endpoint when its path segments, after any prefix, equal the endpoint template's segments (parameters match any segment or expression).
   - Resolve URLs from **constants** (const strings, template literals, object maps like `ENDPOINTS.product(id)`, one level of simple functions returning a template).
   - Follow **simple wrappers**: a function whose parameter flows into a recognized HTTP call's URL becomes a recognized call itself (one level deep is enough).
   - Support `axios({ url, method })` and `fetch(url, { method })` config forms.
2. **Module resolution:** follow tsconfig `extends` (e.g. with `get-tsconfig`), read static `resolve.alias` from `vite.config.*` / `nuxt.config.*` via the AST (never execute config files), and package `exports` for workspace packages.
3. **Drift check (handwritten types):** find exported interfaces/type aliases that correspond to spec schemas, by matching names (`Product` ↔ `components.schemas.Product`) or by an explicit map:
   ```yaml
   options:
     handwrittenTypes: { Product: "#/components/schemas/Product" }
   ```
   When a mapped schema loses or changes a property, report the interface property **and every reference to it** (ts-morph `findReferences`) as **Wobbling** with `strategy: "drift-check"`.
4. **Suppression scan:** when a git base is available, find `as any`, `as unknown as`, `@ts-ignore`, `@ts-expect-error` and `eslint-disable` lines **added** in chain files since the base, and report them as Wobbling with `strategy: "suppression-scan"` (this catches "silencing" fixes, including ones made by AI agents).
5. **JavaScript-only projects:** no tsconfig → typed check skipped, AST scan + drift (JSDoc types ignored) run, and the report says so.
6. **Speed:** cache the typed-check baseline keyed by (hash of consumer sources excluding generated files, base spec hash, generator, compiler and API Domino versions). Add per-step timeouts (`timeouts.typecheck`, `timeouts.tests`) with clear messages.

**Verify:** fixtures for each URL pattern (prefix, servers, constants, object map, wrapper, axios config, env base URL); a project with a Vite alias and a tsconfig `extends` chain; a handwritten-types variant of the Vue demo that finds the same files as Wobbling via drift check; a suppression fixture; a JS-only fixture; a second run that uses the baseline cache and is measurably faster.

---

## Milestone 7: Tests

1. **Jest:** related-test selection with `jest --listTests --findRelatedTests <files>` (selection without running) and running with `--findRelatedTests <files> --json --outputFile=<tmp>`. Fixture the real JSON output.
2. `tests.command: auto` (new default) detects Vitest or Jest. **Karma/Jasmine** (or anything else): `tests.fallback: all | skip` (default `skip`), with a diagnostic.
3. **Flaky tests:** rerun failed tests once; if they pass the second time, mark them `flaky: true`. Flaky tests do **not** count as failed in the verdict, but are listed.
4. **New package `@api-domino/test-helpers`:**
   - `mockFromSpec(method, path, { status? })`: moved from the demo. Uses the response `example`, or a **deterministic** sample generated from the schema (e.g. `openapi-sampler`) when there is no example.
   - `mswHandlersFromSpec(options?)`: returns MSW `http` handlers for every operation (or a filtered set), built the same way. Reads `API_DOMINO_SPEC`, defaulting to the locked or configured spec.
   - The React demo uses MSW handlers from this package.

**Verify:** the React and Angular demos select and run tests through Jest; a flaky-test fixture (fails once, then passes) is reported as flaky and does not block; a spec without examples still produces mocks; MSW handlers work in the React demo.

---

## Milestone 8: Accepting intentional breaking changes

Teams sometimes break an API on purpose (agreed migration, new version). Without a way to say so, they turn the tool off.

```yaml
accepted:
  - match: { method: GET, path: "/products/{id}", fieldPath: id, ruleId: response-property-removed }
    reason: "Migrating to productId, agreed in ticket WEB-142"
    until: 2026-12-31
    by: mahmoud
```

- Match on readable fields (any subset), not on the opaque `Change.id`.
- Accepted changes are still analyzed and shown in every report as **accepted** (with reason, owner and expiry), but they do not affect the verdict or the score.
- Expired acceptances stop applying, and the report says the acceptance expired.
- An acceptance with no `reason` is rejected by config validation.
- `api-domino accept <selector> --reason "..." [--until date]` adds an entry.

**Verify:** accepting the demo's `id` removal turns the verdict from `blocked` to `safe`, with the change listed as accepted; an expired acceptance brings `blocked` back with an "expired" note.

---

## Milestone 9: Plugin and MCP for real teams

1. **Fast mode:** `analyze --mode fast` = spec diff + AST scan + drift check, no typed check, no tests. The report says it is a fast check.
2. **Hook:** uses fast mode. An invalid or half-written spec → exit 0 silently (Claude edits specs in several steps). When the verdict is not safe, the stderr message ends with: run `/api-domino:check` for the full analysis (use the real command name the plugin exposes).
3. **Skill update:** before finishing any API-related change, run the analysis; to fix fallen files, update them properly; **never** silence errors with `as any`, `@ts-ignore`, `@ts-expect-error` or by deleting or skipping tests (mention that the suppression scan reports these); ask the user before running `sync` or adding an acceptance.
4. **Skills/commands for teams:** a `check` skill (runs `api-domino check` against the configured source) and a `sync` skill (shows the check result, then asks before syncing).
5. **MCP tools:** add `check_spec_source` (same as `check`) and `sync_spec` (with `dryRun`); the MCP server reads the same `${env:…}` variables. Document how to pass them through `.mcp.json` `env` for Claude Code and other MCP clients (Cursor, VS Code), and note that clients without hooks only get the tools.
6. **Bundle:** reduce `plugin/dist` size if possible (e.g. one shared TypeScript copy); in any case, a release workflow attaches the built plugin bundle so users don't build it.

**Verify:** the hook returns within a few seconds on the demos in fast mode; invalid YAML → exit 0; the MCP tools work with the URL source and a token from the environment, and the secret-leak test covers MCP outputs.

---

## Milestone 10: CI and the GitHub Action

1. **Shallow clones:** the Action fetches what it needs itself (the base commit and enough history for `git merge-base`), so it works with the default `fetch-depth: 1`. Clear error if it still can't.
2. **Merge-base:** for pull requests, base = `git merge-base <base sha> <head sha>`, not the base branch tip.
3. **Prebuilt:** stop building from source on every run. Convert to a **JavaScript action** with a bundled `dist/` (use the newest Node runtime GitHub supports for JS actions; check the current docs), produced by a release workflow.
4. **Inputs:** `config`, `mode` (`full`/`fast`), `fail-on`, `summary-only` (post only the verdict and counts, not endpoint names: for public repos), and env passthrough for spec-source secrets.
5. **Separate-repos workflow example:** a frontend workflow that runs `check` nightly and on PRs, using a backend spec source with a secret.

**Verify:** lint all workflows; run the Action's e2e simulation with a shallow-clone fixture and a merge-base scenario; `summary-only` output contains no endpoint paths.

---

## Milestone 11: Dashboard safety

1. **Authentication:** minimal email + password login (hashed with argon2 or bcrypt), JWT or session cookies; every API route except login requires it. A first admin user is created from env vars on startup.
2. **URL spec source in the dashboard** (new): projects can use a `url` or `git` source. Because the server makes the request, prevent **SSRF**: resolve DNS and block private, loopback and link-local ranges (check again after every redirect), and support an allowlist of hosts in server config. Credentials for sources are stored encrypted at rest (key from env), never returned by the API, and redacted in logs.
3. Keep uploads limited to in-document `$ref`s.

**Verify:** e2e: unauthenticated requests get 401; login works; a URL source pointing at `127.0.0.1` or `169.254.169.254` is rejected; an allowed host works; the stored token is never returned by any endpoint.

---

## Finish

1. **Docs:**
   - Update `README.md`, `docs/ARCHITECTURE.md` and `docs/ADAPTER-PROTOCOL.md` (bump the protocol version only if the input/output shape changed; support the old version if you do).
   - New `docs/SPEC-SOURCES.md`: every source, authentication, env vars, proxies, certificates, caching, CI behavior.
   - New `docs/FRAMEWORKS.md`: each framework profile, generator presets, `command` examples (openapi-generator, NSwag), known gaps.
   - New `docs/TEAM-WORKFLOWS.md`: separate repos with lock + `check`/`sync`, the recommended "backend CI publishes the spec" setup, accepting intentional breaks, using it in PRs, using it with AI agents.
2. **`docs/LIMITATIONS.md`:** rewrite it for the new state: remove what is fixed, keep what isn't, add what is new.
3. **Out of scope for this phase** (list them in LIMITATIONS as planned): usage manifest for cross-repo checks from the backend side, rename detection, deprecation/sunset reporting, multiple specs per run, Svelte, GitLab/Bitbucket/Azure CI templates, API registries (SwaggerHub, Postman, Bump.sh), Yarn PnP support beyond a clear fallback message.
4. Run the full test suite, the parity matrix and the separate-repos e2e one last time.
5. End with a summary: what works and was verified, what is partial, and exact commands to try the separate-repos flow and each framework demo.
