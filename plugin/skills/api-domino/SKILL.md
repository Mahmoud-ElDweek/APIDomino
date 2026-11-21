---
name: api-domino
description: Use when changing an HTTP API (an OpenAPI spec, a controller, a route handler, a DTO or a response/request model). Before finishing, run the analyze_api_change tool to find which consumer files break (fallen) or might break (wobbling), then fix them or keep the old field as deprecated.
---

# API Domino: know what falls before you push

When you change an API contract, the code that consumes it can break. API Domino detects the
change between two OpenAPI specs (the *first dominoes*), follows it into consumer code, and tells
you what has **fallen** (proven by the compiler or a failing test) and what is **wobbling** (found
by a heuristic scan, so check it by hand).

## When this applies

Any change to an API's contract: the OpenAPI spec, a controller or route, a DTO, or a
request/response model. That includes renaming, removing or retyping a field, making a field
required, and removing an endpoint or parameter.

## What to do before you finish

1. **Call the `analyze_api_change` tool** (MCP server `api-domino`).
   - With no arguments it uses `spec.base` / `spec.head` from `api-domino.config.yaml`.
   - To compare against the last commit, pass `base: "git:HEAD:<path to spec>"` and `head: "<path to spec>"`.
   - Pass `runTests: false` for a quick check; run with tests before you finish.
2. **Show the user the result.** Show the verdict, the first dominoes, and every fallen and
   wobbling file with its line number (the tool's text output already lists them).
3. **Act on it:**
   - If the verdict is `blocked` or `review-required`, either
     - **update every fallen and wobbling file** to the new contract, or
     - **keep the old field as deprecated next to the new one** (e.g. keep `id` alongside
       `productId`, marked `deprecated: true` in the spec), so existing consumers keep working.
   - Ask the user which one they want if it isn't clear. Removing a field consumers still read is
     a breaking change for them.
4. **Run the analysis again** until the verdict is `safe`, or the user has accepted the remaining
   risk.

Use `get_related_tests` with a list of changed files to find which tests to run, without running them.

## Notes

- Wobbling results are heuristic: confirm each one by reading the code.
- If the tool fails, tell the user to run `api-domino doctor` (or read the error) instead of guessing.
- Detection is deterministic (oasdiff, the TypeScript compiler, the test runner). Don't make up
  impact that the tool didn't report.
