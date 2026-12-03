# @api-dominoo/core

The engine behind [API Domino](https://github.com/Mahmoud-ElDweek/APIDomino): OpenAPI change
detection (powered by [oasdiff](https://github.com/oasdiff/oasdiff)), spec loading (Swagger 2.0
conversion, bundling, validation), spec sources (file, git, URL, npm) with credential redaction, the
adapter protocol, test selection, risk scoring and report formats. It has no framework dependencies.

**Most people want the command line tool instead:** [`@api-dominoo/cli`](https://www.npmjs.com/package/@api-dominoo/cli).

Use this package to embed the analysis in your own tool:

```ts
import { analyze, formatReport, resolveConfig } from "@api-dominoo/core";
import { typescriptVueAdapter } from "@api-dominoo/adapter-typescript-vue";

const config = resolveConfig(process.cwd());
const { report } = await analyze({
  config,
  base: "git:main:specs/openapi.yaml",
  head: "specs/openapi.yaml",
  adapters: { "typescript-vue": typescriptVueAdapter },
});
console.log(formatReport(report, "agent"));
```

The report format (schema v2) is exported as `reportSchema`; `upgradeReport()` reads older reports.
To support another stack, write an adapter: see the
[adapter protocol](https://github.com/Mahmoud-ElDweek/APIDomino/blob/main/docs/ADAPTER-PROTOCOL.md).

Requires Node.js 20.19 or newer. MIT licensed.
