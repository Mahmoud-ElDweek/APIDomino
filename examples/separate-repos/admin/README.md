# Example admin app: a second frontend on the same backend

A small Vite + Vue app (a price editor) that uses the same backend as [`../frontend`](../frontend/README.md)
(the shop). It's here so the backend's page (`pnpm ui` in [`../backend`](../backend/README.md)) shows
more than one app.

It reads a product's `name` and `price`, never its `id` field. So when the backend renames `id` to
`productId`, the shop is **BLOCKED** and this app stays **SAFE**, proven by its own compiler and test.

```sh
pnpm dev     # the app on http://localhost:5174, its dashboard on http://localhost:5174/__api-domino/
```

It was set up the same way as the shop: `api-domino.config.yaml` (`base: lock`, `head:` the backend's
spec), the plugin in `vite.config.ts`, and a first `api-domino sync` that wrote
`api-domino.lock.json`, `specs/openapi.yaml` and `src/api/schema.d.ts`.
