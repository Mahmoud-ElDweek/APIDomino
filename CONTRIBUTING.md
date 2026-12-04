# Contributing to API Domino

## How it works

API Domino finds the impact of an API change before it ships:

1. It detects the changes between two OpenAPI specs: the **first dominoes** (powered by
   [oasdiff](https://github.com/oasdiff/oasdiff)).
2. It follows each change through the **chain** API → client → store/service → component in the
   consumer code.
3. It separates what has **fallen** (proven by the TypeScript compiler or a failing test) from what is
   **wobbling** (found by a heuristic AST scan).
4. It selects and runs the related tests against the new spec.
5. It scores the risk and gives a verdict: `safe`, `review-required` or `blocked`.

Every entry point (the live pages, CLI, MCP server and Claude Code plugin, GitHub Action, self-hosted
server) runs the same deterministic `analyze()` from `packages/core`. No AI is involved in detection.

```mermaid
flowchart LR
  subgraph Entry points
    PAGES[Live pages<br/>Vite plugin · api-domino ui]
    CLI[CLI<br/>api-domino]
    MCP[MCP server]
    PLUGIN[Claude Code plugin<br/>skill + hook]
    ACTION[GitHub Action]
    WEB[Nuxt dashboard] --> API[NestJS API<br/>+ BullMQ worker]
  end
  PLUGIN --> MCP
  PAGES & CLI & MCP & ACTION & API --> CORE
  subgraph CORE[packages/core: no framework deps]
    DIFF[Diff<br/>oasdiff] --> ADAPT[Adapter protocol]
    ADAPT --> TESTS[Related tests<br/>vitest related]
    TESTS --> RISK[Risk + verdict] --> REPORT[Report<br/>json · md · agent · html]
  end
  ADAPT --> TSV[typescript-vue adapter<br/>vue-tsc typed check · ts-morph AST scan · import graph]
  ADAPT --> CC[compile-check adapter<br/>any generator + compiler]
  ADAPT -.stdin/stdout JSON.-> EXT[external adapters<br/>any language]
  API --> PG[(PostgreSQL)]
  API --> RD[(Redis)]
```

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (layers, data flow, risk formula),
[docs/ADAPTER-PROTOCOL.md](docs/ADAPTER-PROTOCOL.md) (write an adapter for another stack) and
[docs/LIMITATIONS.md](docs/LIMITATIONS.md) (what is heuristic or missing).

## Repository layout

| Path | What |
|---|---|
| `packages/core` | Change detection, adapter protocol, compile-check adapter, tests, risk, report, config |
| `packages/adapter-typescript-vue` | Consumer analysis for TypeScript + Vue |
| `packages/cli` | `api-domino init \| check \| sync \| ui \| analyze \| doctor`, the Vite plugin (`@api-dominoo/cli/vite`) and the dashboard page (`packages/cli/ui`) |
| `packages/mcp-server` | MCP tools `analyze_api_change`, `get_related_tests` |
| `plugin/` | Claude Code plugin (packaging only) |
| `action/` | GitHub Action (composite) |
| `apps/api`, `apps/web` | Optional self-hosted server: NestJS + BullMQ + PostgreSQL API, and a Nuxt 4 dashboard |
| `examples/demo-frontend` | Vue 3 demo app with v1/v2 specs, used as end-to-end proof |
| `examples/separate-repos` | A NestJS backend and two Vite + Vue apps (shop, admin) with live pages |
| `e2e/` | End-to-end assertions against the built tools |

## Requirements

- Node.js **22.12+** to build and test this repo (Vitest 5, tsup and Nuxt need it). The published
  packages run on Node.js **20.19+**; CI runs the built CLI's end-to-end tests on Node 20.19.0, 22 and
  24, on Linux, macOS and Windows.
- pnpm 12 (pinned in `package.json`; pnpm switches to it automatically).
- git on `PATH`.
- Docker, only for the self-hosted server.
- oasdiff is downloaded on first use (v1.39.0, checksum-verified, cached in your user cache dir), or set
  `API_DOMINO_OASDIFF_PATH` to your own binary.

```sh
pnpm install
pnpm build
```

## Development

```sh
pnpm typecheck        # packages + apps
pnpm test             # unit + integration tests (runs real oasdiff, vue-tsc, Vitest)
pnpm e2e              # builds everything + the plugin, then runs the end-to-end assertions
pnpm e2e:api          # starts docker services, migrates, checks the API report equals the CLI report
pnpm lint:workflows   # GitHub workflow/action schema + semantic lint
```

Every parser in this repository (oasdiff JSON, vue-tsc errors, Vitest JSON reporter) is tested against
real tool output saved as a fixture.

Try the live pages on the examples: in `examples/separate-repos`, run `pnpm start` in `backend`,
`pnpm dev` in `frontend` and `admin`, and `pnpm ui` in `backend`.

Work on the Claude Code plugin from source:

```sh
pnpm build:plugin                  # bundles the MCP server + CLI into plugin/dist/
claude plugin validate ./plugin
claude --plugin-dir ./plugin
```

See [plugin/README.md](plugin/README.md), including how to test the MCP server with the MCP Inspector.

## Self-hosted analysis server (optional)

A separate, heavier option for running analyses on a server and keeping their history. The live pages
don't need it.

```sh
docker compose up -d --wait                       # PostgreSQL :55432, Redis :56379
pnpm --filter @api-dominoo/api db:migrate
pnpm --filter @api-dominoo/api build && pnpm --filter @api-dominoo/api start   # http://localhost:3001
pnpm --filter @api-dominoo/web dev                                             # http://localhost:3000
```

Create a project whose root is the absolute path of `examples/demo-frontend`, upload
`specs/openapi.v1.yaml` and `specs/openapi.v2.yaml`, and open the report. It's the same report the CLI
produces (checked by `pnpm e2e:api`). Connection settings are in `apps/api/.env.example`. There's no
authentication: keep it on localhost.

## Releasing

All four packages share one version. Bump them together with `packages/cli/src/index.ts` (`VERSION`),
`packages/mcp-server/src/index.ts`, `plugin/scripts/version.mjs` and `plugin/.claude-plugin/plugin.json`
(a test checks they match), then `pnpm build` and `pnpm -r publish`. Push the version bump only after
publishing: the plugin installs from `main` and pins that npm version.
