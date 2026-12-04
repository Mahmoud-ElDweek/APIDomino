# Example backend: publish the OpenAPI spec

A minimal NestJS API (`GET /products/{id}`) documented with `@nestjs/swagger`. It shows the setup
API Domino recommends for teams with **separate frontend and backend repositories**: the backend's
CI publishes the spec on every merge, and frontends check against it.

```sh
pnpm spec      # builds, then writes openapi.yaml WITHOUT starting the HTTP server
pnpm start     # the real server on :3000: Swagger UI at /docs, the spec at /docs-json
```

`pnpm start` also rewrites `openapi.yaml` before it listens, so the file and `/docs-json` always match.

## See what your change breaks in every frontend app

```sh
pnpm start              # the API on :3000
pnpm ui                 # in a second terminal: API Domino's backend page, http://localhost:4400
```

Outside this repo it's one command with nothing to install: `npx @api-dominoo/cli ui`. It finds the
running server's spec by itself (`/docs-json` here; also `/v3/api-docs`, `/openapi.json`, ... on common
ports), or a spec file in the folder.

The page has one row per frontend app: its verdict, the components that break (file and line), the
tests that fail, and a suggested fix. Apps are added in the page's "Add app" box with their dashboard
link; this example's [`api-domino.config.yaml`](api-domino.config.yaml) already lists the two apps:

| app | start it | its own page |
| --- | --- | --- |
| [`../frontend`](../frontend/README.md) (the shop) | `pnpm dev` | http://localhost:5173/__api-domino/ |
| [`../admin`](../admin/README.md) (price editor) | `pnpm dev` | http://localhost:5174/__api-domino/ |

Try it: rename `id` to `productId` in `src/products/product.dto.ts` (and in the controller), then
restart (`pnpm start`). Within seconds the page shows the shop **BLOCKED** (`ProductDetails.vue` and
`CartService.ts` fall, two tests fail) and the admin **SAFE**: it never reads `id`. Each app proves
its own result with its own compiler and tests; the backend page asks every running app, so it shows
exactly what the app's own page shows. An app that isn't running shows its last known result, with
its time.

## Write the spec without a server

`scripts/write-spec.ts` creates the Nest application (which builds the module graph and the
document) and writes `openapi.yaml`, but never calls `listen()`, so no port is opened, no database is
needed, and it runs in a few seconds in CI.

The committed `openapi.yaml` is real output of `pnpm spec`.

## Publish the spec from CI

Pick one place frontends read from: committed in this repo, a release asset, or an npm package.

```yaml
# .github/workflows/publish-spec.yml
name: Publish OpenAPI spec

on:
  push:
    branches: [main]
  release:
    types: [published]

permissions:
  contents: write        # to commit the spec and attach it to releases

jobs:
  spec:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: pnpm/action-setup@v6
      - uses: actions/setup-node@v7
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - name: Write openapi.yaml (no server needed)
        run: pnpm spec

      # Option 1: keep the committed spec in sync on main (frontends use a git source).
      - name: Commit the spec if it changed
        if: github.event_name == 'push'
        run: |
          if ! git diff --quiet -- openapi.yaml; then
            git config user.name "github-actions[bot]"
            git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
            git add openapi.yaml
            git commit -m "chore: update openapi.yaml"
            git push
          fi

      # Option 2: attach the spec to the release (frontends use a url source).
      - name: Attach the spec to the release
        if: github.event_name == 'release'
        env:
          GH_TOKEN: ${{ github.token }}
        run: gh release upload "${{ github.event.release.tag_name }}" openapi.yaml --clobber
```

The frontend side is in [`../frontend`](../frontend/README.md).
