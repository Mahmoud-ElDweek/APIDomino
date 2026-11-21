# Build the API Domino proof of concept

You are building a working proof of concept (POC) of **API Domino**: a tool that detects breaking changes between two OpenAPI specs, finds the exact consumer code that breaks, scores the risk, picks and runs the related tests, and reports the result. It must be usable from a CLI, an MCP server / Claude Code plugin, a GitHub Action, and a small web dashboard.

Tagline: *"Know what falls before you push."*

This POC will be refactored later by a student team, so **architecture and boundaries matter more than polish**. Build every core feature for real, but keep each one as simple as possible. Do not fake results: every number in a report must come from real analysis.

---

## Ground rules

- **Language:** TypeScript everywhere, `strict: true`. Node 22 LTS. Monorepo with **pnpm workspaces**. Build packages with **tsup**, test with **Vitest**.
- **No AI in detection.** All change detection and impact analysis is deterministic.
- **`packages/core` must not depend on NestJS, Nuxt, MCP, or any UI.** Everything else is a thin layer over core.
- **Cross-platform:** every script must run on Linux, macOS and Windows. Write scripts in Node (`.mjs`/`.ts`), never Bash.
- **Pin dependency versions.** Use current stable versions; check them rather than guessing.
- **Use real tool output.** Before writing a parser for any tool's output (oasdiff JSON, vue-tsc errors, Vitest JSON reporter), run the tool, save the real output as a test fixture, and write the parser and its unit tests against that fixture.
- **Work in milestones, in order** (below). After each milestone, run its verification step. Fix failures before moving on. Commit after each milestone with a clear message.
- If something can't be done properly, implement the simplest honest version, and write it down in `docs/LIMITATIONS.md`. Never silently skip.

---

## Domain vocabulary (use these names in code, reports and UI)

| Concept | Name |
|---|---|
| A single API change | **First domino** (`Change`) |
| The dependency path API → client → store/service → component | **Chain** |
| Confirmed breakage (proven by the compiler or a failing test) | **Fallen** (`confidence: "confirmed"`) |
| Potential breakage (found by heuristic AST scan) | **Wobbling** (`confidence: "potential"`) |

---

## Repository layout

```
api-domino/
├── packages/
│   ├── core/                      # domain logic, no framework deps
│   ├── adapter-typescript-vue/    # consumer analysis for TS + Vue
│   ├── cli/                       # `api-domino` command
│   └── mcp-server/                # MCP server exposing core as tools
├── plugin/                        # Claude Code plugin (packaging only)
├── action/                        # GitHub Action (composite)
├── apps/
│   ├── api/                       # NestJS + BullMQ + PostgreSQL
│   └── web/                       # Nuxt 4 dashboard
├── examples/
│   └── demo-frontend/             # Vue 3 demo app used for end-to-end proof
│       └── specs/openapi.v1.yaml, openapi.v2.yaml
├── docs/ARCHITECTURE.md, docs/ADAPTER-PROTOCOL.md, docs/LIMITATIONS.md
├── docker-compose.yml             # postgres + redis
└── README.md
```

---

## Core data model (`packages/core/src/model.ts`)

```ts
type Severity = "breaking" | "warning" | "info";
type Location = "request" | "response" | "parameter" | "endpoint";

interface Change {
  id: string;               // stable, e.g. hash of the fields below
  ruleId: string;           // oasdiff check id, e.g. "response-property-removed"
  severity: Severity;
  method: string;           // "GET"
  path: string;             // "/products/{id}"
  location: Location;
  fieldPath?: string;       // "id" or "items[].price"
  kind: "removed" | "added" | "type-changed" | "required-changed" | "other";
  message: string;          // human-readable text from oasdiff
}

interface Usage {
  changeId: string;
  consumer: string;         // consumer name from config
  file: string;             // relative to consumer root
  line: number;
  confidence: "confirmed" | "potential";
  strategy: string;         // "typed-check" | "ast-scan" | "compile-check"
  evidence: string;         // e.g. the compiler error text
}

interface GraphNode { id: string; kind: "endpoint" | "file"; label: string; status?: "fallen" | "wobbling" | "safe"; }
interface GraphEdge { from: string; to: string; kind: "calls" | "imports" | "uses-field"; }

interface TestResult { file: string; name: string; status: "passed" | "failed" | "skipped"; message?: string; }

interface Report {
  version: 1;
  generatedAt: string;
  base: string; head: string;
  changes: Change[];
  usages: Usage[];
  graph: { nodes: GraphNode[]; edges: GraphEdge[] };
  tests: { selected: string[]; results: TestResult[] };
  risk: { score: number; level: "none" | "low" | "medium" | "high"; perChange: Record<string, number> };
  summary: { firstDominoes: number; fallen: number; wobbling: number; relatedTests: number; failedTests: number; verdict: "safe" | "review-required" | "blocked" };
}
```

Validate the report with a JSON Schema (AJV) and export the schema from core.

---

## Milestone 1: Core diff (`packages/core`)

1. **`DiffProvider` interface** with one implementation, `OasdiffProvider`:
   ```ts
   interface DiffProvider { diff(baseSpec: string, headSpec: string): Promise<Change[]>; }
   ```
2. **`ensureOasdiff()`**: locates or installs the oasdiff binary.
   - Order: `API_DOMINO_OASDIFF_PATH` env var → cached binary → download.
   - Pin one oasdiff version (the latest stable release at build time) in a constant.
   - Download the correct release asset for the current OS/arch from oasdiff's official GitHub releases (inspect the real release asset names first). Verify the checksum against the release's checksums file. Cache it under the user cache directory (e.g. `~/.cache/api-domino/oasdiff-<version>/`).
   - Print one clear line when downloading: `Downloading oasdiff v<version> (one-time setup)...`
3. **Spec references:** a spec argument can be a file path or `git:<ref>:<path>` (read with `git show`, written to a temp file).
4. **Run** `oasdiff changelog --format json <base> <head>` (includes breaking and non-breaking changes). Normalize every entry into a `Change`. Use the structured fields first; extract `fieldPath` and `kind` from the message only when necessary, with tests for each pattern seen in real output.
5. Unit tests built from real fixtures, covering at least: response property removed, response property added, request property became required, property type changed, endpoint removed.

**Verify:** `pnpm --filter @api-domino/core test` passes, and diffing the demo v1 → v2 specs returns exactly the expected changes (see the demo section).

---

## Milestone 2: Adapter protocol + TypeScript/Vue adapter

### Adapter protocol (document it in `docs/ADAPTER-PROTOCOL.md`)

An adapter receives JSON on stdin and writes JSON to stdout:

```jsonc
// input
{ "protocolVersion": 1,
  "consumer": { "name": "web", "root": "/abs/path", "options": {} },
  "specs": { "base": "/abs/base.yaml", "head": "/abs/head.yaml" },
  "changes": [ /* Change[] */ ] }
// output
{ "usages": [ /* Usage[] */ ],
  "graph": { "nodes": [], "edges": [] },
  "diagnostics": [ "free-text warnings" ] }
```

Core defines an `Adapter` interface. Built-in adapters run in-process, and external adapters run as a child process speaking this protocol. Both paths must work.

### `packages/adapter-typescript-vue`

Two strategies; results from both are merged and deduplicated (confirmed wins over potential for the same file+line+change):

**A. Typed check (produces Fallen):**
1. Copy the consumer to a temp directory (skip `node_modules`; symlink or reuse the original `node_modules`).
2. Generate types from the **base** spec with `openapi-typescript` into the path the consumer imports its generated types from (configurable, e.g. `src/api/schema.d.ts`). Run `vue-tsc --noEmit`, record errors as the **baseline**.
3. Generate types from the **head** spec, run `vue-tsc --noEmit` again.
4. Keep only **new** errors (not in the baseline). Parse them (file, line, code, message).
5. Map each new error to a `Change` using the field name in the error (e.g. TS2339/TS2551 "Property 'id' does not exist..."), the endpoint types involved, or the closest match. Unmappable new errors are still reported as usages of a synthetic "unmapped" change with the error as evidence; never drop them.

**B. AST scan (produces Wobbling):**
- Use `ts-morph` for `.ts` files and `@vue/compiler-sfc` to extract `<script>` blocks and template expressions from `.vue` files.
- Find calls whose URL string or template literal matches a changed endpoint path (e.g. `/products/` + id, `` `/products/${id}` ``, axios/fetch/ofetch). Inside the same function or file, find property accesses on the response whose name equals a removed or renamed `fieldPath` leaf.
- Only report a wobbling usage if the typed check did not already confirm that location.

**Graph:** build the import graph of the consumer (ts-morph + resolved imports, including `.vue` files). For every usage, add the chain from the endpoint node through the files that call it to the file with the usage. Mark nodes `fallen`, `wobbling` or `safe`. Use **graphology** for graph operations.

### Generic `compile-check` adapter (proves "any stack")

Config-driven, in core: `generate` command (with `{spec}` and `{out}` placeholders), `compile` command, and an `errorPattern` regex with named groups `file` and `line`. Same baseline-vs-head logic as the typed check. Include a unit test using a tiny fake compiler script so it runs without other toolchains.

**Verify:** running the adapter on the demo frontend finds the Fallen and Wobbling files listed in the demo section, and does **not** report `ProductCard.vue`.

---

## Milestone 3: Risk, tests, report, CLI

### Risk scoring (`core/risk.ts`, document the formula in `docs/ARCHITECTURE.md`)

```
weight(change)   = breaking: 10, warning: 4, info: 0
impact(change)   = weight × (1 + 1.0 × fallenFiles + 0.4 × wobblingFiles + 0.5 × failedTests)
score            = sum of impact over all changes
level            = 0 → none, < 15 → low, < 40 → medium, otherwise high
verdict          = blocked if any failed test or fallen file on a breaking change;
                   review-required if any wobbling usage or breaking change;
                   otherwise safe
```

Keep the weights and thresholds in one config object so they can be tuned and explained.

### Test selection and execution

- Config: `tests.command` (default for the demo: Vitest).
- Selected tests = tests related to every file in the chains, using `vitest related <files> --run --reporter=json --outputFile=<tmp>`.
- The test run receives `API_DOMINO_SPEC=<head spec path>` in its environment (the demo tests use it; see below).
- Parse the JSON reporter output into `TestResult[]`.
- `--no-tests` flag skips this step.

### Report output

Formats: `json` (the `Report`), `md` (for PR comments and `$GITHUB_STEP_SUMMARY`), `agent` (short plain text for AI agents: verdict, first dominoes, fallen/wobbling files with line numbers, failed tests, a suggested fix direction such as "keep `id` as deprecated alongside `productId`, or update these files").

### `packages/cli`, command `api-domino`

```
api-domino analyze [--base <spec>] [--head <spec>] [--config api-domino.config.yaml]
                   [--format json|md|agent] [--out <file>] [--no-tests]
api-domino adapter <name>     # runs a built-in adapter over the stdin/stdout protocol
api-domino doctor             # checks oasdiff, node, config; prints what is missing
```

Exit codes: `0` safe, `1` review-required or blocked (configurable `failOn`), `2` tool error.

Config file (`api-domino.config.yaml`), validated with a schema:

```yaml
spec:
  base: git:main:specs/openapi.yaml
  head: specs/openapi.yaml
consumers:
  - name: web
    root: ./
    adapter: typescript-vue
    options:
      generatedTypesPath: src/api/schema.d.ts
tests:
  command: vitest
failOn: blocked
```

**Verify:** from `examples/demo-frontend`, `api-domino analyze --base specs/openapi.v1.yaml --head specs/openapi.v2.yaml --format md` prints a correct report, and an end-to-end test in the repo asserts the demo expectations below.

---

## Demo frontend (`examples/demo-frontend`)

A small Vue 3 + Vite + Pinia app. It must exercise every analysis path, including a negative control.

**Specs:**
- `openapi.v1.yaml`: `GET /products/{id}` returns `Product { id: integer, name: string, price: number }` with an `example`.
- `openapi.v2.yaml`: same, but `id` is renamed to `productId`.
- Expected changes: one **breaking** (response property `id` removed) and one **info/non-breaking** (response property `productId` added).

**Code:**
- `src/api/schema.d.ts`: generated by openapi-typescript from v1 (script `pnpm gen:types`).
- `src/api/client.ts`: typed client using `openapi-fetch`.
- `src/api/products.ts`: `getProduct(id)`.
- `src/stores/product.ts`: Pinia store that calls `getProduct` and exposes the product.
- `src/components/ProductDetails.vue`: shows `{{ product.id }}` in its template. **Expected: Fallen.**
- `src/services/CartService.ts`: `addToCart(product)` uses `product.id`. **Expected: Fallen.**
- `src/legacy/analytics.ts`: calls `axios.get('/products/' + id)` with an untyped (`any`) response and reads `res.data.id`. **Expected: Wobbling** (AST scan only).
- `src/components/ProductCard.vue`: uses only `name` and `price`. **Expected: not affected** (negative control).

**Tests (Vitest):**
- A helper `mockFromSpec(method, path)` reads the spec at `process.env.API_DOMINO_SPEC` (default: v1) and returns the endpoint's response `example`. Tests mock the API with it.
- `ProductDetails.spec.ts` and `CartService.spec.ts` assert behavior that depends on the product id. **They pass with v1 and fail with v2.**
- `productStore.spec.ts`: passes with both specs.
- `ProductCard.spec.ts`: must **not** be selected by test selection.
- `pnpm test` passes on v1.

**End-to-end assertions** (a test in the repo, run in CI): 1 breaking change; Fallen includes `ProductDetails.vue` and `CartService.ts`; Wobbling includes `legacy/analytics.ts`; `ProductCard.vue` absent; `ProductCard.spec.ts` not selected; at least 2 failed tests; verdict `blocked`. Assert these as facts about the output; never hardcode them in the tool.

---

## Milestone 4: MCP server + Claude Code plugin

### `packages/mcp-server`

Use `@modelcontextprotocol/sdk` (stdio transport) and `zod`. Tools:
- `analyze_api_change` (`base?`, `head?`, `configPath?`, `runTests?`): returns the `agent` format plus the JSON report.
- `get_related_tests` (`files[]`, `configPath?`): returns the selected test files without running them.

Errors are returned as tool errors with a helpful message (e.g. run `api-domino doctor`).

### `plugin/` (packaging only, no logic)

```
plugin/
├── .claude-plugin/plugin.json      # only the manifest lives in this folder
├── .mcp.json                       # runs node ${CLAUDE_PLUGIN_ROOT}/dist/mcp-server.js
├── skills/api-domino/SKILL.md
├── hooks/hooks.json
└── scripts/check-spec.mjs
```

- Bundle the MCP server and its dependencies into `plugin/dist/` with a build script, so the plugin is self-contained.
- **SKILL.md** (frontmatter `name` + `description`): tells Claude that before finishing any change to an API (OpenAPI spec, controllers, DTOs), it must call `analyze_api_change`, show the fallen and wobbling files, and then either update them or keep the old field as deprecated next to the new one.
- **Hook:** `PostToolUse` with matcher `Write|Edit` runs `check-spec.mjs`. The script reads the hook JSON from stdin, gets the edited file path, finds `api-domino.config.yaml` by walking up from the project directory, and exits 0 quickly unless the file is the configured head spec. If it is, it runs the analysis with base = `git:HEAD:<spec path>` and head = the working copy, with tests skipped (keep it fast). If the verdict is not `safe`, it prints the `agent` summary to stderr and exits with code 2, so Claude sees it. Any internal failure exits 0 with a short note to stderr (never block the user because of a tool bug).
- Check the current Claude Code plugin docs for the exact manifest and hook formats, then validate with `claude plugin validate` if the CLI is available. Write local test instructions in `plugin/README.md` (`claude --plugin-dir ./plugin`, and the MCP Inspector for testing the server without an AI).

**Verify:** the MCP server starts and both tools return correct results on the demo (test with a small script using the SDK client); the hook script returns exit code 2 with a summary when fed a simulated hook payload for the v2 spec, and exit 0 for an unrelated file.

---

## Milestone 5: GitHub Action

`action/action.yml` (composite): installs Node and pnpm, runs `api-domino analyze --format md --base git:${{ github.event.pull_request.base.sha }}:<spec> --head <spec>`, writes the markdown to `$GITHUB_STEP_SUMMARY`, uploads the JSON report as an artifact, and fails the step according to `failOn`. Add `.github/workflows/ci.yml` that runs the repo's tests and the end-to-end demo assertions, plus an example PR workflow in `examples/demo-frontend/README.md`.

**Verify:** the workflow YAML is valid (lint it), and the commands it runs work locally.

---

## Milestone 6: API + dashboard (thin slice)

Keep this slice minimal: its job is to prove the layers connect, not to be complete. No auth in the POC (note it in LIMITATIONS).

- `docker-compose.yml`: PostgreSQL + Redis.
- `apps/api` (NestJS): Prisma with PostgreSQL. Tables: `projects` (name, consumer root path, config), `analyses` (project, status, base/head spec text, report JSONB, timestamps).
  - `POST /projects`, `GET /projects`
  - `POST /projects/:id/analyses` (multipart: base + head spec files) → enqueue a **BullMQ** job → the worker calls `core.analyze()` → stores the report.
  - `GET /analyses/:id` (status + report).
- `apps/web` (Nuxt 4 + Tailwind):
  - Projects list + create form.
  - Upload two specs and start an analysis; poll its status.
  - Report page: summary card (verdict, first dominoes, fallen, wobbling, related tests, failed tests, risk level), changes table, usages table with file:line and evidence, and a **Cytoscape.js** graph of the chain (fallen = red, wobbling = amber, safe = grey). Animate fallen nodes tipping over one by one along the chain (optional, only if time allows).

**Verify:** with docker-compose up, create a project pointing at the demo frontend, upload v1 and v2, and see the same results as the CLI.

---

## Finish

1. `README.md`: what API Domino is, quick start (CLI, plugin, Action, dashboard), and an architecture diagram (Mermaid).
2. `docs/ARCHITECTURE.md`: layers, data flow, adapter protocol summary, risk formula, why oasdiff is used (credit it: "powered by oasdiff", Apache-2.0) and why core has no framework dependencies.
3. `docs/LIMITATIONS.md`: honest list of what is heuristic, stubbed or missing.
4. Run the full test suite and the end-to-end demo one last time.
5. End with a summary: what works and was verified, what is partial, and the exact commands to run the demo.
