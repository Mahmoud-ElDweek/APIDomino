# Adapter protocol (version 2)

An **adapter** analyses one consumer (a frontend, a mobile app, another service) and reports where it
depends on the first dominoes found by core. Core knows nothing about any language; adapters do.

Two ways to run an adapter, same contract:

| Mode | How | Used for |
|---|---|---|
| Built-in | In-process: an object implementing `Adapter` from `@api-dominoo/core` | `typescript-vue`, `compile-check` |
| External | Child process: JSON on stdin, JSON on stdout | Any language, any tool |

## Versions

| Version | Change shape in `changes` | Who speaks it |
|---|---|---|
| **2** (current) | `location` may be `"spec"` (spec-level changes such as `api-version-changed`); a change may carry `accepted: { reason, until?, by? }` | All built-in adapters |
| 1 | No `"spec"` location, no `accepted` field | External adapters written for phase 1 |

The output shape is the same in both versions.

An external adapter declares the version it speaks in the config (`protocolVersion`, default `1`).
For a v1 adapter, core converts the input down: **spec-level changes are dropped** (a v1 adapter can't
represent them) and **`accepted` is stripped**. Built-in adapters accept v1 and v2 input, so
`api-domino adapter <name>` works for callers of either version.

## TypeScript interface

```ts
interface Adapter {
  name: string;
  analyze(input: AdapterInput): Promise<AdapterOutput>;
}
```

## Input (stdin for external adapters)

```jsonc
{
  "protocolVersion": 2,                // 1 for adapters that declare protocolVersion: 1 (the default)
  "consumer": {
    "name": "web",                   // consumers[].name from api-domino.config.yaml
    "root": "/abs/path/to/consumer",  // absolute
    "options": {}                     // consumers[].options, passed through untouched
  },
  "specs": {
    "base": "/abs/base.yaml",         // always a real file (git refs are already resolved)
    "head": "/abs/head.yaml"
  },
  "changes": [ /* Change[]: see packages/core/src/model.ts */ ]
}
```

## Output (stdout for external adapters)

```jsonc
{
  "usages": [
    {
      "changeId": "1a2b3c4d5e6f",       // a Change.id from the input, or "unmapped"
      "consumer": "web",
      "file": "src/services/CartService.ts", // relative to consumer.root, forward slashes
      "line": 14,                        // 1-based
      "confidence": "confirmed",         // "confirmed" = Fallen, "potential" = Wobbling
      "strategy": "typed-check",         // free text naming how it was found
      "evidence": "TS2339: Property 'id' does not exist on type ..."
    }
  ],
  "graph": {
    "nodes": [
      { "id": "endpoint:GET /products/{id}", "kind": "endpoint", "label": "GET /products/{id}" },
      { "id": "file:web:src/api/products.ts", "kind": "file", "label": "src/api/products.ts", "status": "safe" }
    ],
    "edges": [
      { "from": "endpoint:GET /products/{id}", "to": "file:web:src/api/products.ts", "kind": "calls" }
    ]
  },
  "diagnostics": [ "free-text warnings, e.g. a strategy that was skipped and why" ]
}
```

Rules:

- **Node ids.** Endpoints are `endpoint:<METHOD> <path>` (`endpoint:unmapped` for unmapped usages);
  files are `file:<consumer>:<relative path>`. Core merges graphs from several consumers by id, so
  use the helpers `endpointNodeId()` / `fileNodeId()` or the same format.
- **Edge direction is the direction the dominoes fall**: endpoint → calling file → ... → affected file.
  An `imports` edge `A → B` means "B imports A".
- **Never drop a confirmed finding.** If a compiler error can't be tied to a change, report it with
  `changeId: "unmapped"`; core adds a synthetic "unmapped" first domino for it.
- **Exit code.** Exit 0 with valid JSON on success. Any non-zero exit is a tool error: core reports
  the adapter name and its stderr, and the CLI exits with code 2.
- **stdout is only for the result.** Write logs to stderr.
- Output is validated with a JSON Schema (`parseAdapterOutput` in core). Unknown fields are rejected.

## Configuring an adapter

```yaml
consumers:
  - name: web
    root: ./
    adapter: typescript-vue          # built-in
    options:
      generatedTypesPath: src/api/schema.d.ts

  - name: legacy
    root: ../legacy-app
    adapter: compile-check           # built-in, generic, config-driven
    options:
      generate: node tools/gen-client.mjs {spec} {out}
      out: src/generated/api.json
      compile: node tools/build.mjs
      errorPattern: "^(?<file>[^:]+):(?<line>\\d+): error: (?<message>.+)$"

  - name: android
    root: ../android
    command: ["node", "tools/api-domino-kotlin-adapter.mjs"]   # external: any program
    protocolVersion: 2                                          # default 1
```

`command` is an argv list run without a shell, in the consumer root. `"node"` always means the Node
that runs API Domino. A built-in adapter can also be run as an external one, which is how the external
path is tested: `command: ["api-domino", "adapter", "typescript-vue"]`.

## Built-in adapters

### `typescript-vue`

| Option | Default | Meaning |
|---|---|---|
| `generatedTypesPath` | `src/api/schema.d.ts` | Where the consumer imports its openapi-typescript types from |
| `tsconfig` | `tsconfig.json` | Project passed to `vue-tsc -p` |
| `srcDirs` | `["src"]` | Directories for the AST scan and import graph |
| `typedCheck` | `true` | Strategy A: vue-tsc with base types (baseline) vs head types; new errors are **Fallen** |
| `astScan` | `true` | Strategy B: heuristic scan of HTTP calls and response field reads; results are **Wobbling** |

### `compile-check`

Works for any stack with a code generator and a compiler. `generate` runs twice (with `{spec}` = base,
then head, and `{out}` = the absolute output path inside a temp copy of the consumer), `compile` runs
after each, and errors matched by `errorPattern` (named groups `file`, `line`, optional `message`) that
exist only with the head spec are reported as Fallen.
