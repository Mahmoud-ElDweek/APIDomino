# @api-dominoo/mcp-server

An [MCP](https://modelcontextprotocol.io) server (stdio) that gives AI agents
[API Domino](https://github.com/Mahmoud-ElDweek/APIDomino)'s analysis as tools:

| Tool | What it does |
|---|---|
| `analyze_api_change` | Compares two specs (`base`, `head`, `configPath`, `runTests`), returns a short summary plus the JSON report: verdict, fallen and wobbling files with line numbers, failed tests, a suggested fix. |
| `get_related_tests` | Lists the test files related to the given source files, without running them. |

It reads `api-domino.config.yaml` from the project (`CLAUDE_PROJECT_DIR` or the working directory).
Errors come back as tool errors that point to `api-domino doctor`. Credentials are never returned.

## Use it

```json
{
  "mcpServers": {
    "api-domino": {
      "command": "npx",
      "args": ["-y", "@api-dominoo/mcp-server"],
      "env": { "BACKEND_SPEC_TOKEN": "${BACKEND_SPEC_TOKEN}" }
    }
  }
}
```

Pass any `${env:...}` variables your spec sources need through `env`. In Claude Code, the API Domino
plugin bundles this server together with a skill and a hook.

Requires Node.js 20.19 or newer. MIT licensed.
