# API Domino: Claude Code plugin

*Know what falls before you push.* This plugin gives Claude the API Domino tools, so that before
finishing any change to an API (an OpenAPI spec, a controller, a DTO) it checks which consumer files
break and runs the related tests.

This folder is **packaging only**. All logic lives in `packages/` and is bundled into `dist/`.

| Part | File | What it does |
|---|---|---|
| Manifest | `.claude-plugin/plugin.json` | Plugin name, version, description |
| MCP server | `.mcp.json` → `scripts/mcp-server.mjs` | Tools `analyze_api_change` and `get_related_tests` (stdio) |
| Skill | `skills/api-domino/SKILL.md` | Tells Claude to analyze before finishing an API change, show fallen/wobbling files, then fix them or keep the old field as deprecated |
| Hook | `hooks/hooks.json` → `scripts/check-spec.mjs` | After `Write`/`Edit` of the configured head spec: fast analysis against `git:HEAD` (no tests); if the verdict isn't `safe`, Claude gets the summary (exit code 2) |

## Install

```text
/plugin marketplace add Mahmoud-ElDweek/APIDomino
/plugin install api-domino@api-dominoo
```

Or from a shell: `claude plugin marketplace add Mahmoud-ElDweek/APIDomino`, then
`claude plugin install api-domino@api-dominoo`. The marketplace file is `.claude-plugin/marketplace.json`
at the repository root.

## How it runs

An installed plugin only contains committed files, so it doesn't ship the analysis engine itself:

- The MCP server and the analysis run **`@api-dominoo/mcp-server` and `@api-dominoo/cli` from npm**, at
  the version pinned in `scripts/version.mjs` (through npm's own `npx`, without a shell). The first call
  downloads them; later calls use npm's cache.
- The hook's "is this the spec?" check uses `lib/hook-config.mjs`, a small committed config reader,
  so edits to other files cost almost nothing and need no network.
- If `dist/` exists (a local build, see below), the plugin uses it instead of npm.

## Requirements

- Node.js 20.19 or newer and git on `PATH`.
- An `api-domino.config.yaml` in the project (or one of its parent folders). See the root `README.md`.
- oasdiff downloads automatically on first use (checksum verified), or set `API_DOMINO_OASDIFF_PATH`.
- For the typed check, the consumer's dependencies must be installed (it uses the consumer's `vue-tsc`).

## Build (for local development)

`dist/` is a local build and is not committed. From the repository root:

```sh
pnpm install
pnpm build:plugin        # builds the packages, bundles plugin/dist/ and regenerates lib/hook-config.mjs
```

## Try it locally

```sh
claude plugin validate ./plugin
claude --plugin-dir ./plugin          # start Claude Code with the plugin loaded
```

Then, in a project with an `api-domino.config.yaml` (for example `examples/demo-frontend`), ask Claude to
rename a field in the spec. The hook reports what falls, and the skill makes Claude call
`analyze_api_change`.

### Test the MCP server without an AI

Use the MCP Inspector:

```sh
cd examples/demo-frontend
npx @modelcontextprotocol/inspector node ../../plugin/scripts/mcp-server.mjs
```

In the Inspector, run `analyze_api_change` with `{ "runTests": false }`, or `get_related_tests` with
`{ "files": ["src/services/CartService.ts"] }`. The repository also has an automated check that does the
same with the SDK client: `pnpm --filter @api-dominoo/e2e test`.

### Test the hook by hand

The hook reads the PostToolUse JSON on stdin:

```sh
echo '{"tool_name":"Edit","tool_input":{"file_path":"/abs/path/to/specs/openapi.yaml"}}' \
  | CLAUDE_PROJECT_DIR=/abs/path/to/project node plugin/scripts/check-spec.mjs; echo "exit $?"
```

- `0`: not the head spec, verdict `safe`, or an internal problem (a note goes to stderr; it never blocks you).
- `2`: verdict `review-required` or `blocked`; the agent summary is on stderr for Claude.

Change detection is powered by [oasdiff](https://github.com/oasdiff/oasdiff) (Apache-2.0).
