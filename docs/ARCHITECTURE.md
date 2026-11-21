# Architecture

API Domino answers one question before a change ships: **if this API spec changes, what falls?**

It finds the *first dominoes* (changes between two OpenAPI specs), follows the *chains* into consumer
code, separates what has **fallen** (proven by a compiler or a failing test) from what is **wobbling**
(found by a heuristic scan), runs the related tests, scores the risk and gives a verdict.

## Layers

```mermaid
flowchart TB
  subgraph Entry points (thin)
    CLI["packages/cli<br/>api-domino"]
    MCP["packages/mcp-server<br/>MCP tools"]
    PLUGIN["plugin/<br/>Claude Code plugin (packaging)"]
    ACTION["action/<br/>GitHub Action (composite)"]
    API["apps/api<br/>NestJS + BullMQ worker"]
    WEB["apps/web<br/>Nuxt dashboard"]
  end
  subgraph Adapters
    TSV["packages/adapter-typescript-vue<br/>typed check + AST scan + import graph"]
    EXT["external adapters<br/>(any language, stdio JSON)"]
  end
  CORE["packages/core<br/>diff · adapter protocol · compile-check · tests · risk · report"]
  OAS["oasdiff binary<br/>(downloaded, checksum verified)"]

  PLUGIN --> MCP
  PLUGIN -.hook.-> CLI
  ACTION --> CLI
  WEB --> API
  CLI --> CORE
  MCP --> CORE
  API --> CORE
  CLI --> TSV
  MCP --> TSV
  API --> TSV
  TSV --> CORE
  CORE --> OAS
  CORE -. child process .-> EXT
```

| Layer | Knows about | Must not know about |
|---|---|---|
| `core` | OpenAPI changes, the adapter protocol, Vitest's JSON output, risk, report formats | NestJS, Nuxt, MCP, Vue, any UI |
| adapters | one consumer stack (TypeScript + Vue) | how results are shown |
| entry points | their host (terminal, MCP, GitHub, HTTP) | analysis details: they call `analyze()` |

**Why core has no framework dependencies.** Every entry point (CLI, MCP server, Action, API worker)
runs the exact same `analyze()` function, so a report means the same thing everywhere. Keeping NestJS,
Nuxt and MCP out of core keeps it fast to test, cheap to embed (the plugin bundles it into one file), and
lets the student team replace any entry point without touching the analysis. Core's only runtime
dependencies are `ajv` (schemas), `yaml` (config) and `tar` (extracting oasdiff).

## Data flow

```mermaid
sequenceDiagram
  participant E as Entry point
  participant C as core.analyze()
  participant O as oasdiff
  participant A as Adapter (per consumer)
  participant T as Vitest
  E->>C: config + base/head refs
  C->>C: resolve refs (file or git:<ref>:<path> via git show)
  C->>O: oasdiff changelog --format json
  O-->>C: entries -> normalized Change[] (first dominoes)
  C->>A: AdapterInput (consumer, specs, changes)
  A-->>C: usages (fallen/wobbling) + graph (chains) + diagnostics
  C->>T: vitest related <chain files> --reporter=json (API_DOMINO_SPEC=head)
  T-->>C: TestResult[]
  C->>C: risk score, verdict, JSON-Schema validation
  C-->>E: Report (+ diagnostics) -> json | md | agent
```

1. **Spec references.** A spec is a file path or `git:<ref>:<path>`. Git refs are read with `git show`
   into a temp directory. Files the spec references with relative `$ref`s are extracted from the same
   commit, with the same layout, so multi-file specs work for the base commit too.
1. **Spec loading** (`loadSpec`, every spec, before diffing):
   - **Parse** YAML/JSON. An error names the spec, the line and the column. It's a tool error (exit 2),
     never a change.
   - **Swagger 2.0** is converted to OpenAPI 3.0 with `swagger2openapi`. oasdiff v1.39.0 reports *no
     changes at all* for two Swagger 2.0 files, even when a field is renamed, so this step is required.
   - **External `$ref`s** are bundled into one document with `@redocly/openapi-core`. Uploads in the
     dashboard refuse external refs instead.
   - **Structural validation** with Redocly's `struct` rule. A half-written spec is an error with
     JSON pointers and line numbers. Without this step oasdiff reports the missing parts as breaking
     changes ("API removed without deprecation").
   - **OpenAPI 3.1** is passed to oasdiff as-is: oasdiff v1.39.0 supports 3.1, including type arrays
     (`type: [number, "null"]` changes are reported as `response-property-became-nullable` /
     `-not-nullable`). Comparing a 3.0 base with a 3.1 head works, with a note in the report that some
     differences may come only from the version change.
   - Each step that changed the document (conversion, bundling) adds a note to the report's diagnostics.
2. **Diff.** `DiffProvider` has one implementation, `OasdiffProvider`. `ensureOasdiff()` finds the
   binary in this order: `API_DOMINO_OASDIFF_PATH`, then the user cache, then a download of the pinned
   release from GitHub, verified against the release's `checksums.txt`. Each oasdiff entry becomes a
   `Change`: severity from `level`, location and kind from the check id, and `fieldPath` from the message
   (oasdiff's JSON has no structured field name).
3. **Consumer analysis.** For each consumer in the config, the adapter returns usages and a graph.
   Built-in adapters run in-process; external adapters run as child processes over the
   [adapter protocol](ADAPTER-PROTOCOL.md). Usages that can't be tied to a change hang off a synthetic
   `unmapped` change, so no confirmed finding is ever dropped.
4. **Tests.** Chain files (every file reachable from a changed endpoint in the graph) go to
   `vitest related`. The test run gets `API_DOMINO_SPEC=<head spec>`, so spec-driven mocks behave like
   the new API. Failed tests are attributed to a change through the tests related to that change's chain
   files. With more than one distinct chain, API Domino selects per chain without running tests (a
   test-name filter that matches nothing).
5. **Risk and verdict.** See below. The report is validated against `reportSchema` before it is
   returned.

## The typescript-vue adapter

- **Typed check (Fallen).** Copy the consumer to a temp dir (with `node_modules` linked, using a
  junction on Windows), generate types from the base spec with openapi-typescript into
  `generatedTypesPath`, run `vue-tsc --noEmit` (the baseline), regenerate from the head spec, and run it
  again. Only new errors count. Each one is mapped to a change by the field name in the message, the
  field accessed on the source line, or the endpoint path.
- **AST scan (Wobbling).** ts-morph parses `.ts` files and the `<script>` blocks of `.vue` files
  (extracted with `@vue/compiler-sfc`, with line offsets kept), plus template expressions. HTTP calls whose
  URL shape (`"/products/{id}"`, `'/products/' + id`, `` `/products/${id}` ``) matches a changed endpoint
  are the endpoint's callers. Reads of removed or retyped response fields in the same function are
  wobbling, unless the typed check already confirmed that file + line + change.
- **Chains.** An import graph (graphology) over the consumer's files, `.vue` included. Each affected file
  is linked to the nearest caller by the shortest import path. Edges point the way the dominoes fall:
  endpoint → client → store/service → component.

## Risk scoring

All weights and thresholds live in `RISK_CONFIG` (`packages/core/src/risk.ts`).

```
weight(change) = breaking: 10, warning: 4, info: 0
impact(change) = weight × (1 + 1.0 × fallenFiles + 0.4 × wobblingFiles + 0.5 × failedTests)
score          = Σ impact(change)
level          = 0 → none, < 15 → low, < 40 → medium, otherwise high
verdict        = blocked          if any failed test, or any fallen file on a breaking change
                 review-required  if any wobbling usage, or any breaking change
                 safe             otherwise
```

- `fallenFiles` / `wobblingFiles` are distinct files per change. A file with both kinds of usage counts
  as fallen only.
- `failedTests` are the failed tests related to that change's chain files.
- The `1 +` keeps a breaking change risky even when nothing in the analysed consumers uses it, because
  consumers you did not configure may.
- **Demo:** `id` removed (breaking) gives 10 × (1 + 2 fallen + 0.4 × 1 wobbling + 0.5 × 2 failed) = 44,
  which is **high**. `productId` added (info) gives 0.

Exit codes: `0` safe, `1` when the verdict reaches `failOn` (`blocked` by default, or `review-required`,
or `never`), `2` tool error.

## Report formats

- `json`: the `Report` (`packages/core/src/model.ts`, schema exported as `reportSchema`). The current
  version is **2**: it includes `diagnostics` (skipped or weakened strategies), a `consumer` on every
  test result and selected test, `location: "spec"` for spec-level changes, and room for `flaky` tests
  and `accepted` changes. `upgradeReport()` reads v1 reports as v2; the dashboard API uses it for every
  stored report.
- `md`: for PR comments and `$GITHUB_STEP_SUMMARY`. Summary table, first dominoes, fallen and wobbling
  tables with evidence, chains, tests and a suggested fix.
- `agent`: short plain text for AI agents. Verdict, first dominoes, files with line numbers, failed tests,
  and a fix direction (e.g. "keep `id` as deprecated alongside `productId`, or update these files").

## Separate repos: lock file, check and sync

When the backend is in another repository, the consumer keeps a **saved copy** of the backend spec
(`lock.specPath`, default `specs/openapi.yaml`) and `api-domino.lock.json` (redacted source,
`fetchedAt`, `sha256`, generator). `spec.base: lock` means "the saved copy".

- `check`: head = the configured live source, base = the saved copy. If the live spec's hash equals the
  lock, it prints "up to date" without analyzing. Otherwise it runs the full analysis. It changes nothing.
- `sync`: prints the check result, then writes the new spec to `lock.specPath`, asks each adapter that
  supports it to regenerate the consumer's types (`Adapter.generate`), and updates the lock. It never
  touches other source files.

The recommended setup is that the backend's CI publishes the spec (committed, as a release asset, or as an
npm package) and frontends `check` against it on PRs and nightly. See
`examples/separate-repos/`.

## API and dashboard (thin slice)

```mermaid
sequenceDiagram
  participant W as Nuxt dashboard
  participant A as NestJS API
  participant DB as PostgreSQL
  participant Q as Redis (BullMQ)
  participant K as Worker (same process)
  W->>A: POST /projects {name, rootPath, config}
  W->>A: POST /projects/:id/analyses (multipart base + head)
  A->>DB: analyses row (status queued, spec text)
  A->>Q: job {analysisId}
  Q->>K: job
  K->>K: core.analyze() on temp copies of the uploaded specs
  K->>DB: report (JSONB), status done | failed
  W->>A: GET /analyses/:id (polling)
  A-->>W: status + report -> summary, tables, Cytoscape chain graph
```

The worker calls the same `analyze()` as the CLI, so the dashboard shows the same report
(`e2e/api.e2e.test.ts` checks that field for field). Uploaded specs are untrusted: only in-document
`$ref`s are accepted, and oasdiff runs with external refs disabled.

## Why oasdiff

API Domino's change detection is **powered by [oasdiff](https://github.com/oasdiff/oasdiff)**
(Apache-2.0). oasdiff is a mature, well-tested OpenAPI diff engine with hundreds of named checks and
severity levels. Writing our own would be slower and less correct. API Domino adds what oasdiff does not
do: following changes into consumer code, running the right tests and scoring the result. The binary is
not redistributed. It is downloaded from oasdiff's official GitHub release, pinned to one version and
checksum-verified.

## No AI in detection

Every result is deterministic: the same specs and code give the same report. AI agents are *consumers*
of the report (the `agent` format and the MCP tools), never part of producing it.
