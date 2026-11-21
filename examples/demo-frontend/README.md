# Demo frontend

A small Vue 3 + Vite + Pinia shop used to prove API Domino end to end. Every analysis path is
exercised, including a negative control.

| File | Uses `id`? | Expected with v1 → v2 |
|---|---|---|
| `src/api/client.ts` | – | typed `openapi-fetch` client |
| `src/api/products.ts` | – | `getProduct(id)`: calls `GET /products/{id}` (safe, part of the chain) |
| `src/stores/product.ts` | – | Pinia store calling `getProduct` (safe, part of the chain) |
| `src/components/ProductDetails.vue` | `{{ product.id }}` | **Fallen** (typed check) |
| `src/services/CartService.ts` | `product.id` | **Fallen** (typed check) |
| `src/legacy/analytics.ts` | `res.data.id` (untyped axios) | **Wobbling** (AST scan only) |
| `src/components/ProductCard.vue` | – (name, price) | **not affected** (negative control) |

The specs: `specs/openapi.v1.yaml` returns `Product { id, name, price }`. `specs/openapi.v2.yaml`
renames `id` to `productId`, which oasdiff reports as one **breaking** change (`id` removed) and one
**info** change (`productId` added).

Tests mock the API with `mockFromSpec(method, path)` (`tests/helpers/mockFromSpec.ts`), which returns
the response `example` from the spec in `API_DOMINO_SPEC` (v1 by default). API Domino sets that
variable to the head spec, so `ProductDetails.spec.ts` and `CartService.spec.ts` pass with v1 and fail
with v2. `productStore.spec.ts` passes with both, and `ProductCard.spec.ts` is never selected.

## Run it

From the repository root:

```sh
pnpm install
pnpm build
cd examples/demo-frontend
pnpm test                       # all tests pass on v1
pnpm exec api-domino analyze --base specs/openapi.v1.yaml --head specs/openapi.v2.yaml --format md
pnpm exec api-domino analyze --format agent --no-tests   # uses spec.base/spec.head from the config
```

`pnpm gen:types` regenerates `src/api/schema.d.ts` from v1.

## Example pull request workflow

To check every pull request that touches your spec, add this to your repository as
`.github/workflows/api-domino.yml`. It writes the report to the job summary, uploads the JSON report
as an artifact, and fails the check according to `failOn`.

```yaml
name: API Domino

on:
  pull_request:
    paths:
      - "specs/openapi.yaml"
      - "src/**"

permissions:
  contents: read

jobs:
  api-domino:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0          # the base commit must be available for git:<sha>:<spec>

      - uses: pnpm/action-setup@v6
        with:
          version: 10.33.0

      - uses: actions/setup-node@v7
        with:
          node-version: 22
          cache: pnpm

      - name: Install the consumer's dependencies (needed for vue-tsc and vitest)
        run: pnpm install --frozen-lockfile

      - name: API Domino
        uses: <owner>/api-domino/action@main
        with:
          spec: specs/openapi.yaml   # relative to the repository root
          # working-directory: .     # where api-domino.config.yaml is
          # fail-on: blocked         # or review-required / never
          # run-tests: "true"
```

The action compares `git:<PR base SHA>:<spec>` with the PR's working copy of `<spec>`. It is
equivalent to running:

```sh
api-domino analyze --format md --base git:$BASE_SHA:specs/openapi.yaml --head specs/openapi.yaml \
  --out summary.md --json-out api-domino-report.json
```
