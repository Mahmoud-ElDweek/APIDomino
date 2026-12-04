# Limitations

An honest list of what in this proof of concept is heuristic, simplified, or missing.
Each entry says what the POC does today and what a full version would do.

## Spec input (core)

- **Swagger 2.0 conversion uses `swagger2openapi` 7.0.8**, the standard converter, which has had no
  release since 2022. It converts the demo-style specs correctly; unusual 2.0 constructs may convert
  imperfectly.
- **Validation is structural only** (Redocly's `struct` rule: required fields, types of sections). It
  doesn't lint style or semantics, so a structurally valid but nonsensical spec is accepted.
- Specs that were converted or bundled are diffed as a normalized temp file, so oasdiff's source
  locations point at that file, not at your original files.
- Remote `$ref`s (`https://...`) are fetched by the bundler when external refs are allowed (CLI);
  they're refused for dashboard uploads.

## Spec sources and credentials

- **Swagger UI discovery reads pages statically.** A UI that computes its spec URL at runtime (in code,
  not a literal `url: "..."`) is only found if the spec also sits at one of the common paths.
- **Git authentication failures are classified by message text** (real git 2.50 output, fixtured). Other
  git versions or hosts with different wording get a generic "git failed" error with git's own message.
- SSH authentication errors ("Permission denied (publickey)") are matched by pattern but couldn't be
  captured offline; HTTP 401 cases were captured against a local server.
- **npm sources need npm** for registry packages (found next to the running Node, or on `PATH`).
  Local tarballs and directories don't.
- Redaction can only remove secrets API Domino resolved itself, plus the patterns. A credential that a
  user hardcodes somewhere API Domino doesn't read (for example inside the spec text) isn't known to it.
- The remote git cache keeps one shallow repository per URL and is never pruned automatically.

## Separate repos (lock file, check, sync)

- **One lock per config.** Several consumers in one config share one locked spec.
- `sync` regenerates types only through adapters that support it (`typescript-vue`, with
  openapi-typescript until configurable generators land). Other adapters get a note telling you to
  regenerate yourself.
- `sync` always applies the new spec, even when the verdict is `blocked`: running `sync` is the
  decision. Use `check` (or `sync --dry-run`) to look first.
- The lock hash is over the saved copy: the spec as fetched, or the bundled / converted document when
  the source was multi-file or Swagger 2.0 (the saved copy must stand alone). A change that only
  reorders or reformats the backend spec still counts as "not up to date" and needs a `sync`.
- `init --source` (creating the first lock from a source) comes with `init` itself; until then, the
  first `sync` creates the lock.

## Change detection (core)

- **`fieldPath` comes from oasdiff's message text.** oasdiff v1.39.0's JSON changelog has no structured
  field-name attribute, so `fieldPath` is extracted from the English message (`--lang en` is forced) with
  three regex patterns, each covered by a test against real output. A new oasdiff message wording would
  leave `fieldPath` empty (the change is still reported, just not mapped to a field).
- **Array notation is a heuristic.** oasdiff writes nested paths as `items/items/price`; an inner `items`
  segment is read as "array items" and becomes `items[].price`. A property literally named `items` in the
  middle of a path would be misread. A full version would resolve the path against the schema.
- **No rename detection.** oasdiff reports a rename as "removed" + "added". The agent report suggests a
  rename when one field is removed and another is added on the same endpoint and location, but this is a
  presentation hint, not analysis.
- **Spec-level changes** (e.g. `api-version-changed`) have no endpoint; they get `location: "endpoint"`
  with empty `method`/`path`, because the `Location` type has no "spec" value.

## Consumer analysis (typescript-vue adapter)

- **Typed check needs an installed consumer.** It reuses the consumer's `node_modules` (linked into a
  temp copy) and its `vue-tsc`. Without `node_modules` the typed check is skipped with a diagnostic, and
  only the heuristic AST scan runs.
- **Error mapping is name-based.** A new compiler error is tied to a change when a quoted name in the
  message, or a field access on the source line, equals a changed field's leaf name; then by endpoint
  path in the message. Two changed fields with the same leaf name (e.g. `id` on two endpoints) can be
  confused. Unmappable errors are kept as usages of the synthetic `unmapped` change, never dropped.
- **Baseline identity includes the message.** A pre-existing error whose text changes because a type
  changed shows up as new. That is arguably correct (the change affected it) but may surprise.
- **AST scan is deliberately narrow.** It recognizes `x.get|post|...(url)`, `x.GET|POST|...(url)`
  (openapi-fetch), and `fetch|$fetch|ofetch|useFetch|ky(url, { method })`. It does not follow URLs
  built in another function, axios config-object calls (`axios({ url })`), or wrapper functions. It
  looks for reads of removed/retyped **response** fields only, in the same function as the call (or the
  same file for top-level code and `.vue` templates). Request-side changes are found only by the typed
  check.
- **Import graph** resolves relative imports, extension-less and `.js`-suffixed TS imports, `.vue`
  files, `index` files and simple tsconfig `paths` aliases (`"@/*": ["./src/*"]`). It does not follow
  tsconfig `extends`, package `exports`, or Vite `resolve.alias`.
- **Chains** use the shortest import path from the affected file to a file that calls the endpoint. If
  no path exists, the file is linked straight to the endpoint with a `uses-field` edge.
- **Generic `compile-check`** treats `node` specially (it means the running Node). Other programs are
  started without a shell, so on Windows a `.cmd` shim (e.g. `npx`) must be called as `node <script>`.

## Tests

- **Only Vitest.** `tests.command` must be `vitest` and Vitest must be installed in the consumer. Other
  runners are reported as a diagnostic and skipped (no fake results).
- **Selection is Vitest's `related`**, which follows runtime imports. Type-only imports are erased before
  Vitest sees them, so a test that depends on a file only through types is not selected.
- **Selecting without running** (MCP `get_related_tests`, per-change attribution) uses a test-name filter
  that matches nothing. Test files are still *loaded* (their top-level code runs), but no test body runs.
- **Attribution of failed tests to changes** is by chain: a failed test counts for every change whose
  chain files the test is related to. Changes on the same endpoint share their chains, so they share
  failures.
- Tests run in the real consumer directory (not the temp copy) with `API_DOMINO_SPEC` set to the head
  spec. Tests that ignore `API_DOMINO_SPEC` test the old behaviour and can't fail because of the spec.

## Reports and CLI

- Report v2 moved diagnostics into the report and gave test results a `consumer` field. v1 reports are
  read through `upgradeReport()` (no DB migration). Upgrading cannot recover a consumer name for a v1
  report with no usages: it falls back to `app`.
- Node 20.19 and 24 are verified in CI only (the development machine has a single Node 22). The e2e
  harness itself always runs on Node 22; only the built artifacts run on the Node under test.
- The package-manager e2e installs API Domino from packed tarballs with `overrides`/`resolutions`,
  because the packages aren't published yet. Yarn is tested with the `node-modules` linker only (Yarn
  PnP is out of scope).
- Without a config file, the CLI assumes one `typescript-vue` consumer in the current directory and says so.

## MCP server and Claude Code plugin

- **`plugin/dist/` is built, not committed** (about 29 MB, mostly two copies of TypeScript: ts-morph's
  and openapi-typescript's). Run `pnpm build:plugin` before loading the plugin. A published plugin
  would ship the bundle through a release or marketplace step.
- **The bundle needs the consumer's own `vue-tsc` and `vitest`.** They can't run from inside a bundle,
  so the typed check and tests use the consumer's installs (the typed check is skipped with a
  diagnostic if `vue-tsc` is missing).
- **The hook compares against `git:HEAD`**, so the head spec must be committed at least once. For a new,
  untracked spec the hook notes that the analysis could not run and exits 0. It skips tests to stay
  fast, so its verdict is based on compiler and scan results only.
- The hook looks for `api-domino.config.yaml` by walking up from the edited file first, then from the
  project directory, so configs in sub-projects (like `examples/demo-frontend`) are found.
- No plugin icon and no marketplace entry yet (the `claude plugin validate` directory warnings).

## GitHub Action

- The action builds API Domino from source on every run (`pnpm install && pnpm build` in the action's
  checkout), which takes about a minute. A published action would ship a prebuilt bundle.
- The consumer's own dependencies must be installed by the workflow before the action runs (the typed
  check uses its `vue-tsc`, and tests use its `vitest`).
- Workflows are linted with `scripts/lint-workflows.mjs` (YAML + SchemaStore JSON Schemas + a few
  semantic checks), not actionlint. The action has only been run locally (`e2e/action.e2e.test.ts`
  simulates the GitHub env files); it has not yet run on GitHub-hosted runners.

## API and dashboard (thin slice)

- **No authentication or authorization.** Anyone who can reach the API can create projects and run
  analyses. Run it only on localhost or a trusted network.
- **Projects point at a path on the API server's disk.** The server must already have the consumer
  checked out with its dependencies installed. There is no git clone or upload of consumer code.
  `rootPath` is trusted input, so analyses run that project's own `vue-tsc` and tests on the server.
- **Uploaded specs are untrusted:** only in-document `$ref`s (`#/...`) are accepted, and oasdiff runs
  with `--allow-external-refs=false`. Upload size is capped at 5 MB per file.
- The **worker runs inside the API process** (one BullMQ job at a time). A production setup would run
  workers separately and in parallel.
- Polling, not push: the dashboard polls `GET /analyses/:id` every 1.5 s.
- The dashboard is client-rendered only (`ssr: false`). It was built, type-checked and smoke-tested
  (pages served, API reachable with CORS), but not tested in a browser by an automated UI test.
- The "tipping domino" animation is simple: fallen tiles animate from upright to flat, in chain order.
- `msgpackr-extract` (an optional native speed-up used by BullMQ) is not built (pnpm's build-script
  allowlist); BullMQ falls back to plain JavaScript.

## Dashboards (app pages, `api-domino ui`, `init`)

See [DASHBOARDS.md](DASHBOARDS.md).

- Live app pages need Vite (`@api-dominoo/cli/vite`). Next.js, Nuxt and Angular apps don't have a live
  integration yet; they can use `check --format html`. The typed check covers TypeScript + Vue.
- `init` sets up Vite + Vue apps only. It edits `vite.config.*` only when the file has a single
  `plugins: [...]` list and ES module imports; otherwise it prints the two lines to add.
- Spec detection probes a fixed list of local ports and paths. A backend elsewhere is given with
  `--spec`.
- The backend page runs next to the backend, not inside it (no NestJS/Spring/FastAPI route yet).
- A snapshot (`publish: true`) is as of its build. The backend page can't ask it to check a newer
  spec, so a snapshot row can be older than the backend's current spec; the page shows its time.
- Apps on other machines need a shared link token (`API_DOMINO_LINK_TOKEN`). There are no user accounts
  or roles.
- The pages are tested with component tests (jsdom) and end-to-end through their JSON and HTML, but not
  in a real browser by an automated UI test.

## Dependencies held back on purpose

All dependencies are on their latest version except these, each for a concrete reason:

- **TypeScript stays on 5.9.** TypeScript 7 is the native rewrite without the JavaScript compiler API that
  openapi-typescript (which requires 5.x), vue-tsc and tsup's type bundling use.
- **undici stays on 7.x and tar on 7.x.** undici 8 needs Node 22.19 and tar 8 needs Node 22, but the
  published packages support Node 20.19.
- **Prisma stays on 7.10.** Prisma 8 is still a release candidate.
- **The demo apps stay on Vitest 4 and jsdom 29.** Vitest 5 and jsdom 30+ need Node 22, and the demos'
  own tests run inside the Node 20.19 end-to-end job.
- **@types/node stays on 22.** Newer type definitions would let code use Node APIs the Node 20.19 runtime
  doesn't have, without a compile error.
- `msgpackr-extract` (optional BullMQ speed-up) and `@scarf/scarf` (a telemetry script) are not allowed to
  run install scripts (`allowBuilds` in pnpm-workspace.yaml).
