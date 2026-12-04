# Example frontend: a separate repo that tracks the backend spec

The phase 1 Vue demo (product details, cart, legacy analytics, product card), set up the way a
frontend in **its own repository** uses API Domino:

- `specs/openapi.yaml`: the copy of the backend spec this frontend was last synced to. The types in
  `src/api/schema.d.ts` are generated from it.
- `api-domino.lock.json` (committed): where that copy came from, when, and its sha256.
- `api-domino.config.yaml`: `base: lock` (the saved copy) and `head:` the backend's current spec.

```sh
pnpm exec api-domino check     # live backend spec vs the lock; changes nothing
pnpm exec api-domino sync      # show the check, then save the new spec, regenerate types, update the lock
pnpm exec api-domino sync --dry-run
```

`check` prints "up to date" quickly when the backend spec hasn't changed (same sha256). When it has, it
runs the full analysis: which files fall (compiler-proven), which wobble, which tests fail.

## The dashboard

`vite.config.ts` uses the API Domino plugin (`apiDomino()`), so `pnpm dev` prints a second link:

```
  ➜  Local:   http://localhost:5173/
  ➜  API Domino: http://localhost:5173/__api-domino/
```

That page shows, live, what the backend's newest spec breaks in this app: the verdict, the domino
chain, the components that break with file and line, the tests that fail, and a suggested fix. It
updates by itself when the backend's spec changes. A new app gets all of this with
`npx api-domino init` (config, plugin line and first sync in one step).

## Where the backend spec comes from

In this monorepo the config points at the neighbouring [`../backend`](../backend/README.md) example
(`head: ../backend/openapi.yaml`). In a real project, use one of:

```yaml
spec:
  base: lock
  # Committed in the backend repo (your SSH key or credential helper is used; in CI, a token):
  head: { git: git@github.com:acme/backend.git, ref: main, path: openapi.yaml }
  # head: { git: https://github.com/acme/backend.git, ref: main, path: openapi.yaml, token: "${env:BACKEND_REPO_TOKEN}" }
  # A running service or release asset:
  # head: { url: https://staging.acme.com/docs-json, headers: { Authorization: "Bearer ${env:BACKEND_SPEC_TOKEN}" } }
  # An npm package the backend publishes:
  # head: { npm: "@acme/api-spec@latest", file: openapi.yaml }
lock:
  specPath: specs/openapi.yaml
```

Credentials always go through `${env:...}` (from the environment, `.env` or `.env.local`); see
[docs/SPEC-SOURCES.md](../../../docs/SPEC-SOURCES.md).

## Try the flow

1. In `../backend`, rename `id` to `productId` in `src/products/product.dto.ts` (and in the controller),
   then run `pnpm spec`.
2. Here, run `pnpm exec api-domino check`: `ProductDetails.vue` and `CartService.ts` fall,
   `legacy/analytics.ts` wobbles, `ProductCard.vue` is untouched, and two tests fail.
3. Fix the frontend (or ask the backend team to keep `id` as deprecated), then run
   `pnpm exec api-domino sync` to move the lock.

`e2e/separate-repos.e2e.test.ts` runs exactly this flow for a git, a URL (with a token) and an npm
source.
