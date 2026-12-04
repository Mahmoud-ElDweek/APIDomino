# API Domino

*Know what falls before you push.*

API Domino finds the impact of an API change before it ships:

1. It detects the changes between two OpenAPI specs: the **first dominoes** (powered by
   [oasdiff](https://github.com/oasdiff/oasdiff)).
2. It follows each change through the **chain** API → client → store/service → component in your
   consumer code.
3. It separates what has **fallen** (proven by the TypeScript compiler or a failing test) from what
   is **wobbling** (found by a heuristic AST scan).
4. It selects and runs the related tests against the new spec.
5. It scores the risk and gives a verdict: `safe`, `review-required` or `blocked`.

You can use it from live pages in your dev servers (each frontend app, and one page for the backend),
a CLI, an MCP server or Claude Code plugin, or a GitHub Action. Every entry point runs the same deterministic `analyze()` from `packages/core`. No AI is
involved in detection.

```text
$ api-domino analyze --base specs/openapi.v1.yaml --head specs/openapi.v2.yaml --format agent
API Domino verdict: BLOCKED (risk high, score 44)
First dominoes: 2 (1 breaking, 0 warning, 1 info)
- [breaking] GET /products/{id}: removed the required property `id` from the response with the `200` status
Fallen (confirmed, 2 file(s)):
- src/components/ProductDetails.vue:17  TS2339: Property 'id' does not exist on type '{ productId: number; ... }'.
- src/services/CartService.ts:14  TS2339: Property 'id' does not exist on type '{ productId: number; ... }'.
Wobbling (potential, check by hand, 1 file(s)):
- src/legacy/analytics.ts:6  const productKey = res.data.id; (reads `id` from the response of GET /products/{id})
Related tests: 3 file(s), 2 failed test(s)
- tests/CartService.spec.ts > CartService keys cart lines by product id: AssertionError: ...
- tests/ProductDetails.spec.ts > ProductDetails shows the product reference number: AssertionError: ...
Suggested fix: `id` looks renamed to `productId` on GET /products/{id}: keep `id` as deprecated alongside
`productId`, or update these files to use `productId`: src/components/ProductDetails.vue, ...
```

## Architecture

```mermaid
flowchart LR
  subgraph Entry points
    CLI[CLI<br/>api-domino]
    MCP[MCP server]
    PLUGIN[Claude Code plugin<br/>skill + hook]
    ACTION[GitHub Action]
    WEB[Nuxt dashboard] --> API[NestJS API<br/>+ BullMQ worker]
  end
  PLUGIN --> MCP
  CLI & MCP & ACTION & API --> CORE
  subgraph CORE[packages/core: no framework deps]
    DIFF[Diff<br/>oasdiff] --> ADAPT[Adapter protocol]
    ADAPT --> TESTS[Related tests<br/>vitest related]
    TESTS --> RISK[Risk + verdict] --> REPORT[Report<br/>json · md · agent]
  end
  ADAPT --> TSV[typescript-vue adapter<br/>vue-tsc typed check · ts-morph AST scan · import graph]
  ADAPT --> CC[compile-check adapter<br/>any generator + compiler]
  ADAPT -.stdin/stdout JSON.-> EXT[external adapters<br/>any language]
  API --> PG[(PostgreSQL)]
  API --> RD[(Redis)]
```

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (layers, data flow, risk formula),
[docs/ADAPTER-PROTOCOL.md](docs/ADAPTER-PROTOCOL.md) (write an adapter for another stack), and
[docs/LIMITATIONS.md](docs/LIMITATIONS.md) (what is heuristic or missing).

| Path | What |
|---|---|
| `packages/core` | Change detection, adapter protocol, compile-check adapter, tests, risk, report, config |
| `packages/adapter-typescript-vue` | Consumer analysis for TypeScript + Vue |
| `packages/cli` | `api-domino init \| check \| sync \| ui \| analyze \| doctor`, the Vite plugin (`@api-dominoo/cli/vite`) and the dashboard page |
| `packages/mcp-server` | MCP tools `analyze_api_change`, `get_related_tests` |
| `plugin/` | Claude Code plugin (packaging only) |
| `action/` | GitHub Action (composite) |
| `apps/api`, `apps/web` | NestJS + BullMQ + PostgreSQL API, and a Nuxt 4 dashboard |
| `examples/demo-frontend` | Vue 3 demo app with v1/v2 specs, used as end-to-end proof |
| `examples/separate-repos` | A NestJS backend and two Vite + Vue apps (shop, admin) with live dashboards |
| `e2e/` | End-to-end assertions against the built tools |

## Requirements

- **Using API Domino** (CLI, MCP server, plugin, Action): Node.js **20.19 or newer**. `api-domino doctor`
  checks it, and the CLI refuses older versions with a clear message. Nothing in the runtime needs a
  newer Node; 20.19 is the oldest Node 20 release its dependencies support. CI runs the built CLI's
  end-to-end tests on Node 20.19.0, 22 and 24, on Linux, macOS and Windows.
- **Contributing** (building and testing this repo): Node.js **22.12+** (Vitest 5, tsup and Nuxt need it)
  and pnpm 12 (the version is pinned in `package.json`; pnpm switches to it automatically).
- git on `PATH` (for `git:<ref>:<path>` specs).
- Docker, only for the optional self-hosted analysis server.
- oasdiff is downloaded on first use (v1.39.0, checksum-verified, cached in your user cache dir), or
  set `API_DOMINO_OASDIFF_PATH` to your own binary.

```sh
pnpm install
pnpm build
```

## Quick start

Like Swagger UI, but for the consumers: every frontend app serves a page showing what the backend's
newest spec breaks in it, and the backend gets one page with every app.

**Frontend app** (Vite + Vue), in the app's folder:

```sh
npm install -D @api-dominoo/cli
npx api-domino init      # one question: where is the backend's spec? (found by itself if the backend runs)
npm run dev              # Vite prints:  ➜  API Domino: http://localhost:5173/__api-domino/
```

The page shows the verdict, the domino chain, the components that break (file and line), the tests that
fail and a suggested fix. When the backend's spec changes, it updates by itself. When you've updated the
app, `npx api-domino sync` moves it to the new spec.

**Backend** (any language or framework), next to the running server:

```sh
npx @api-dominoo/cli ui  # finds the server's spec, opens http://localhost:4400
```

Paste each app's dashboard link (e.g. `http://localhost:5173/__api-domino`) into the page's "Add app"
box once. Each row shows what your current spec breaks in that app, proven by the app's own compiler and
tests. Deployed apps can publish a snapshot with their build (`apiDomino({ publish: true })`).
Everything about the pages: [docs/DASHBOARDS.md](docs/DASHBOARDS.md). A working setup with a NestJS
backend and two apps: [examples/separate-repos](examples/separate-repos/backend/README.md).

### CLI

For CI and scripts. A frontend synced with `init` uses `check` (backend's current spec against the
app's lock; changes nothing) and `sync` (accept it). To compare two specs directly, add an
`api-domino.config.yaml` to the consumer project:

```yaml
spec:
  base: git:main:specs/openapi.yaml   # a file path or git:<ref>:<path>
  head: specs/openapi.yaml
consumers:
  - name: web
    root: ./
    adapter: typescript-vue
    options:
      generatedTypesPath: src/api/schema.d.ts   # where openapi-typescript output lives
tests:
  command: vitest
failOn: blocked        # blocked | review-required | never
```

Then:

```sh
api-domino doctor                                  # what is missing?
api-domino check --format html                     # the dashboard page as one file to share
api-domino analyze                                 # markdown report, specs from the config
api-domino analyze --base git:main:specs/openapi.yaml --head specs/openapi.yaml --format agent
api-domino analyze --format json --out report.json --no-tests
```

Exit codes: `0` safe, `1` the verdict reached `failOn`, `2` tool error.

Try it on the demo:

```sh
cd examples/demo-frontend
pnpm exec api-domino analyze --base specs/openapi.v1.yaml --head specs/openapi.v2.yaml --format md
```

### Claude Code plugin

```sh
pnpm build:plugin                  # bundles the MCP server + CLI into plugin/dist/
claude plugin validate ./plugin
claude --plugin-dir ./plugin
```

The skill makes Claude call `analyze_api_change` before finishing an API change. The `PostToolUse`
hook checks every edit to the configured head spec against `git:HEAD`. See
[plugin/README.md](plugin/README.md), including how to test the MCP server with the MCP Inspector.

### GitHub Action

```yaml
- uses: actions/checkout@v7
  with: { fetch-depth: 0 }
- run: pnpm install --frozen-lockfile        # the consumer's own dependencies
- uses: <owner>/api-domino/action@main
  with:
    spec: specs/openapi.yaml
```

The action writes the Markdown report to the job summary, uploads the JSON report as an artifact, and
fails according to `failOn`. Full example: [examples/demo-frontend/README.md](examples/demo-frontend/README.md).

### Self-hosted analysis server (optional)

A separate, heavier option for running analyses on a server and keeping their history. The pages above
don't need it.

```sh
docker compose up -d --wait                       # PostgreSQL :55432, Redis :56379
pnpm --filter @api-dominoo/api db:migrate
pnpm --filter @api-dominoo/api build && pnpm --filter @api-dominoo/api start   # http://localhost:3001
pnpm --filter @api-dominoo/web dev                                             # http://localhost:3000
```

Create a project whose root is the absolute path of `examples/demo-frontend`, upload
`specs/openapi.v1.yaml` and `specs/openapi.v2.yaml`, and open the report. It is the same report the
CLI produces (checked by `pnpm e2e:api`). Connection settings are in `apps/api/.env.example`.
There's no authentication: keep it on localhost.

## Development

```sh
pnpm typecheck        # packages + apps
pnpm test             # unit + integration tests (runs real oasdiff, vue-tsc, Vitest)
pnpm e2e              # builds everything + the plugin, then runs the end-to-end demo assertions
pnpm e2e:api          # starts docker services, migrates, checks the API report equals the CLI report
pnpm lint:workflows   # GitHub workflow/action schema + semantic lint
```

Every parser in this repository (oasdiff JSON, vue-tsc errors, Vitest JSON reporter) is tested against
real tool output saved as a fixture.

## Credits

Change detection is **powered by [oasdiff](https://github.com/oasdiff/oasdiff)** (Apache-2.0),
downloaded from its official releases. API Domino does not redistribute it.
