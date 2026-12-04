# API Domino

*Know what falls before you push.*

**Swagger UI shows your API. API Domino shows what a change to it breaks.** Every frontend app gets a
page listing the components, lines and tests that the backend's newest spec breaks. The backend gets one
page with every app on it.

[![npm](https://img.shields.io/npm/v/@api-dominoo/cli?label=%40api-dominoo%2Fcli)](https://www.npmjs.com/package/@api-dominoo/cli)
![node](https://img.shields.io/badge/node-%E2%89%A5%2020.19-informational)
![license](https://img.shields.io/badge/license-MIT-informational)

## Get started

**In your frontend app** (Vite + Vue):

```sh
npm install -D @api-dominoo/cli
npx api-domino init
npm run dev
```

`init` asks one question: *where is the backend's spec?* If your backend is running, the answer is
already filled in, so you press Enter. Then open the link Vite prints:

```
  ➜  Local:      http://localhost:5173/
  ➜  API Domino: http://localhost:5173/__api-domino/
```

**In your backend** (any language: NestJS, Spring, FastAPI, .NET, Laravel, Go, ...):

```sh
npx @api-dominoo/cli ui
```

Nothing to install. It finds your server's spec and opens `http://localhost:4400`. Paste each app's
link from above into its **Add app** box once.

That's it. Rename a field in the backend and restart it, and both pages update within seconds.

## What you'll see

```text
web    BLOCKED          2 fallen · 1 wobbling · 2 failed tests
admin  REVIEW REQUIRED  nothing in this app uses the change

GET /products/{id}: removed the required property `id`  (renamed to `productId`?)

  Fallen    src/components/ProductDetails.vue:17   Property 'id' does not exist
  Fallen    src/services/CartService.ts:14         Property 'id' does not exist
  Wobbling  src/legacy/analytics.ts:6              reads `id` from the response
  Failed    tests/CartService.spec.ts > keys cart lines by product id

Suggested fix: keep `id` as deprecated alongside `productId`, or update these 2 files.
```

| Word | Meaning |
| --- | --- |
| **Fallen** | Proven broken: the TypeScript compiler or a failing test says so. |
| **Wobbling** | Possibly broken: found by scanning code the compiler can't check. Look at it. |
| **BLOCKED** | Something is proven broken. Fix it, or keep the old field for now. |
| **REVIEW REQUIRED** | A breaking change that nothing proven depends on, or wobbling code. |
| **SAFE** | Nothing breaks. |

Nothing is guessed: the backend page sends its spec to each running app, and the app checks it with its
own compiler and tests. When you've updated the app for the change, `npx api-domino sync` accepts the new
spec and its page goes back to "up to date".

## Other ways to use it

| Where | How |
| --- | --- |
| **Terminal and CI** | `npx api-domino check`: the same result as text, Markdown or JSON. Exits with `1` when blocked. |
| **Claude Code** | `/plugin marketplace add Mahmoud-ElDweek/APIDomino`, then `/plugin install api-domino@api-dominoo`. Claude checks API changes before it says it's done. |
| **GitHub pull requests** | The [GitHub Action](examples/demo-frontend/README.md) (`uses: Mahmoud-ElDweek/APIDomino/action@main`) posts the report to the job summary and fails the check when blocked. |
| **A file to send** | `npx api-domino check --format html` writes the page as one file. |
| **Deployed apps** | `apiDomino({ publish: true })` in `vite.config.ts` puts a snapshot of the page in your build (Vercel, Netlify, ...). |

## What it works with

- **Backend:** anything that produces an OpenAPI 3.x or Swagger 2.0 spec, as a URL or a file.
- **Frontend:** Vue 3 + TypeScript with types from `openapi-typescript`. Vitest tests are optional but
  turn "possibly broken" into "proven broken". React, Next.js, Nuxt and Angular are next.
- **Node.js 20.19 or newer.** `npx api-domino doctor` checks your setup.

## Learn more

- [The live pages](docs/DASHBOARDS.md): everything about `init`, the app's page, the backend page, snapshots and security.
- [Where a spec can come from](docs/SPEC-SOURCES.md): files, git, other repos, URLs with tokens, npm packages.
- [A working example](examples/separate-repos/backend/README.md): a NestJS backend and two Vue apps.
- [What's not covered yet](docs/LIMITATIONS.md).
- [How it works](docs/ARCHITECTURE.md), and [adding another stack](docs/ADAPTER-PROTOCOL.md).
- [Contributing](CONTRIBUTING.md): build, test and work on this repo.

## Credits

Change detection is **powered by [oasdiff](https://github.com/oasdiff/oasdiff)** (Apache-2.0),
downloaded from its official releases. API Domino doesn't redistribute it. MIT licensed.
