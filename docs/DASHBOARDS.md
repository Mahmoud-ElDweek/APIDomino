# Dashboards: Swagger UI for the consumers

Swagger UI shows a backend's API. API Domino's pages show the other side: **what the backend's
current spec breaks in each frontend app**, down to the component, the line and the failing test.

- Every frontend app serves its own page at `/__api-domino/` while `vite dev` runs.
- The backend runs one page, `api-domino ui`, with a row per app.
- Both pages show the same result: it's computed by the app, from the app's own code.

## Set up a frontend app (Vite + Vue)

```sh
npm install -D @api-dominoo/cli
npx api-domino init
npm run dev
```

`init` asks one question, where the backend's OpenAPI spec is. If the backend is running locally, the
answer is already filled in: it probes common ports (3000, 8080, 8000, 5000, 3001, 4000, 8081, 9000) for
`/docs-json`, `/api-json`, `/v3/api-docs`, `/openapi.json`, `/swagger.json`, `/api-docs`,
`/swagger/v1/swagger.json` and `/openapi.yaml`, then looks for a spec file in the folders next to the app
(e.g. `../backend/openapi.yaml`). Then it:

1. writes `api-domino.config.yaml` (`spec.base: lock`, `spec.head:` the backend's spec). The generated
   types path and the spec copy come from your `openapi-typescript` script if you have one;
2. adds the plugin to `vite.config.*`:
   ```ts
   import apiDomino from "@api-dominoo/cli/vite";
   export default defineConfig({ plugins: [vue(), apiDomino()] });
   ```
   It edits only the simple, common shape (one `plugins: [...]` list). Otherwise it prints these two lines
   for you to add;
3. saves the backend's current spec as the version the app is on (the first `sync`): the spec copy,
   regenerated types and `api-domino.lock.json`. Commit them.

`npx api-domino init --yes` asks nothing (CI, scripts); `--spec <url|file>` skips detection;
`--name <app>` sets the app's name (default: from `package.json`). Running it again changes nothing that
exists. If the backend isn't reachable yet, the config is still written; run `npx api-domino sync` once
it is.

### The app's page

`npm run dev` prints the link next to Vite's own:

```
  ➜  Local:   http://localhost:5173/
  ➜  API Domino: http://localhost:5173/__api-domino/
```

It shows the verdict (`safe`, `review-required`, `blocked`), the domino chain, the components that
break (**Fallen**: proven by the typed check or a failing test) and the ones to check by hand
(**Wobbling**: found by the scan), the API changes, the related tests, and a suggested fix.

It updates by itself (Server-Sent Events) when:

- the backend's spec changes: a URL is fetched every 2 seconds and compared by sha256, a file is
  watched, git and npm sources are re-checked every minute;
- you save a source file in the app.

Checks run one at a time and are cached by the spec's sha256. When you've updated the app for the
change (or the backend kept the old field), `npx api-domino sync` moves the app to the new spec and the
page goes back to "up to date".

The same data as JSON: `/__api-domino/report.json`.

The plugin is off under Vitest (it loads `vite.config` too) and in SSR builds.

### Plugin options

```ts
apiDomino({
  config: "api-domino.config.yaml", // default: the nearest one
  tests: true,                       // run the related tests on every check
  publish: false,                    // include a snapshot in `vite build` (below)
  token: undefined,                  // link token for POST /check (below)
});
```

### Deployed apps: a snapshot with the build

With `apiDomino({ publish: true })`, `vite build` runs the check once and adds
`dist/__api-domino/index.html` and `dist/__api-domino/report.json`. Any static host (Vercel, Netlify, S3,
...) serves them, labelled "snapshot" with the build time. The backend page reads them like a live app,
but can't ask a snapshot to check a newer spec.

## The backend's page

```sh
npx @api-dominoo/cli ui
```

Run it next to your backend, in any language or framework. It needs Node.js 20.19+ but nothing
installed in the project. It opens `http://localhost:4400` (`--port`, `--no-open`).

It finds the spec in this order: `--spec <url|file>`, `spec.head` in an `api-domino.config.yaml` here, a
running server on the common ports and paths above, then a spec file in the folder (`openapi.yaml`,
`swagger.json`, `specs/openapi.yaml`, ...). It re-reads the spec every 2 seconds.

Add each app in the page's "Add app" box with its dashboard link, for example
`http://localhost:5173/__api-domino`. Apps are saved in `api-domino.config.yaml` (created if needed):

```yaml
spec:
  head: http://localhost:3000/docs-json
apps:
  - name: web
    url: http://localhost:5173/__api-domino
  - name: admin
    url: https://admin-preview.example.com/__api-domino
    token: ${env:ADMIN_LINK_TOKEN}     # optional, see "Security"
```

When the spec changes, the page asks every app again and prints one line per app:

```
api-domino: spec changed: web BLOCKED (2 fallen, 1 wobbling, 2 failed tests), admin SAFE -> http://localhost:4400
```

Each row is in one of these states:

| State | Meaning |
| --- | --- |
| live | The app's dev server checked the backend's current spec just now (`POST /__api-domino/check`). |
| snapshot | A published build; its result is as of that build, with its time. |
| last known | The app didn't answer; its last result, with its time (also kept across restarts). |
| unreachable | The app didn't answer and there's no earlier result. |

**Why the result is the same as the app's own page:** the backend page never analyzes anything itself.
It sends its current spec to the app, and the app runs the same check as for its own page, with its own
code, compiler and tests. So there's no prediction and no index of the frontend's code to keep up to
date.

## Security

- The app's page is served by Vite, so it's reachable where Vite is: `localhost` by default.
- `POST /__api-domino/check` (where the backend page sends its spec) accepts requests **only from the
  same machine** by default. To allow other machines (e.g. `vite --host`, or a backend page on another
  computer), set the same secret on both sides:
  - in the app: `API_DOMINO_LINK_TOKEN` in the environment or `.env.local`;
  - in the backend page: `API_DOMINO_LINK_TOKEN`, or the app's `token: ${env:...}` in `apps:`.

  `init` doesn't create a token, so the default local setup works with nothing to share.
- A posted spec is limited to 5 MB, and references to external files or URLs (`$ref`) are refused.
- The backend page listens on `127.0.0.1` only. It accepts changes to the app list only from its own
  origin with a JSON body.
- Every page, JSON response and log line is passed through the same secret redaction as the CLI. Tokens
  in the config must be `${env:...}` references, never literal values.

## Sharing a result by hand

```sh
npx api-domino check --format html    # writes api-domino-report.html: the same page, one file
```

The file has the data inside and loads nothing from the network.

## Limits

- Live pages need Vite. Next.js, Nuxt and Angular apps can use `check --format html` for now.
- The typed check covers TypeScript + Vue apps (see [LIMITATIONS.md](LIMITATIONS.md)).
- The backend page can't run inside your backend's own server (e.g. as a NestJS route). It runs next to
  it.
- Security is a shared token, not user accounts.
