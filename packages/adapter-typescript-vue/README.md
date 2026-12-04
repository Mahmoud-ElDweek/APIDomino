# @api-dominoo/adapter-typescript-vue

> **Looking for API Domino?** Install the CLI instead: `npm install -D @api-dominoo/cli`, then
> `npx api-domino init`. It includes this package. [Get started](https://www.npmjs.com/package/@api-dominoo/cli)

The Vue 3 + TypeScript adapter for [API Domino](https://github.com/Mahmoud-ElDweek/APIDomino). It is
included in [`@api-dominoo/cli`](https://www.npmjs.com/package/@api-dominoo/cli); install it on its own
only if you embed `@api-dominoo/core` in your own tool.

For each API change it finds:

- **Fallen** files (confirmed): it regenerates your `openapi-typescript` types from the old and the new
  spec in a temp copy of your project, runs `vue-tsc --noEmit` on both, and keeps only the new errors.
- **Wobbling** files (potential): a scan of `.ts` files and `.vue` scripts and templates for HTTP calls
  to the changed endpoint (axios, fetch, openapi-fetch, ...) that read a removed or retyped field.
- **Chains**: the import path from the endpoint to each affected file (client, store, component).

Options (`consumers[].options` in `api-domino.config.yaml`):

| Option | Default |
|---|---|
| `generatedTypesPath` | `src/api/schema.d.ts` |
| `tsconfig` | `tsconfig.json` |
| `srcDirs` | `["src"]` |
| `typedCheck` | `true` |
| `astScan` | `true` |

Your project must have its dependencies installed (the typed check uses its `vue-tsc`).
Requires Node.js 20.19 or newer. MIT licensed.
