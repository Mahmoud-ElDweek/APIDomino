# Example backend: publish the OpenAPI spec

A minimal NestJS API (`GET /products/{id}`) documented with `@nestjs/swagger`. It shows the setup
API Domino recommends for teams with **separate frontend and backend repositories**: the backend's
CI publishes the spec on every merge, and frontends check against it.

```sh
pnpm spec      # builds, then writes openapi.yaml WITHOUT starting the HTTP server
pnpm start     # the real server: Swagger UI at /docs, the spec at /docs-json
```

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
