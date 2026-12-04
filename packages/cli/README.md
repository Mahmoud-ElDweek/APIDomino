# @api-dominoo/cli

*Know what falls before you push.*

**Swagger UI shows your API. API Domino shows what a change to it breaks:** the components, lines and
tests in each frontend app, on a page in your dev server.

## Get started

**In your frontend app** (Vite + Vue):

```sh
npm install -D @api-dominoo/cli
npx api-domino init
npm run dev
```

`init` asks one question: *where is the backend's spec?* If your backend is running, the answer is
already filled in. Then open the second link Vite prints:

```
  ➜  Local:      http://localhost:5173/
  ➜  API Domino: http://localhost:5173/__api-domino/
```

**In your backend** (any language):

```sh
npx @api-dominoo/cli ui
```

It finds your server's spec and opens `http://localhost:4400`. Paste each app's link into its **Add
app** box once. Change the API, restart the server, and both pages update within seconds.

## What you'll see

```text
web    BLOCKED  2 fallen · 1 wobbling · 2 failed tests

GET /products/{id}: removed the required property `id`  (renamed to `productId`?)
  Fallen    src/components/ProductDetails.vue:17   Property 'id' does not exist
  Fallen    src/services/CartService.ts:14         Property 'id' does not exist
  Wobbling  src/legacy/analytics.ts:6              reads `id` from the response

Suggested fix: keep `id` as deprecated alongside `productId`, or update these 2 files.
```

- **Fallen**: proven broken, by the TypeScript compiler or a failing test.
- **Wobbling**: possibly broken, found by scanning code the compiler can't check.
- **BLOCKED / REVIEW REQUIRED / SAFE**: the verdict. Blocked means something is proven broken.

When you've updated the app for the change, `npx api-domino sync` accepts the new spec.

## Commands

| Command | What it does |
| --- | --- |
| `api-domino init` | Sets up a Vite + Vue app: config, the page's plugin, the first sync. `--yes` asks nothing. |
| `api-domino ui` | The backend's page with every app. `--spec <url\|file>` if it can't find the spec. |
| `api-domino check` | The same result in the terminal. Exits `1` when blocked: use it in CI. `--format md\|json\|html`. |
| `api-domino sync` | Accept the backend's current spec: saves it, regenerates your types, updates the lock. |
| `api-domino analyze` | Compare any two specs: `--base git:main:openapi.yaml --head openapi.yaml`. |
| `api-domino doctor` | Checks Node, git, your config and the spec sources. Start here when something fails. |

## Works with

- **Backend:** anything that produces an OpenAPI 3.x or Swagger 2.0 spec.
- **Frontend:** Vue 3 + TypeScript with types from `openapi-typescript`. Vitest tests are optional but
  turn "possibly broken" into "proven broken".
- **Node.js 20.19 or newer.**

## Learn more

- [The live pages in detail](https://github.com/Mahmoud-ElDweek/APIDomino/blob/main/docs/DASHBOARDS.md):
  snapshots for deployed apps, tokens for other machines, all options.
- [Where a spec can come from](https://github.com/Mahmoud-ElDweek/APIDomino/blob/main/docs/SPEC-SOURCES.md):
  a URL with a token, another git repo, an npm package.
- [The project on GitHub](https://github.com/Mahmoud-ElDweek/APIDomino), with the Claude Code plugin and
  the GitHub Action.

Change detection is powered by [oasdiff](https://github.com/oasdiff/oasdiff) (Apache-2.0), downloaded
once and checksum-verified. MIT licensed.
