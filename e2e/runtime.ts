import { spawnSync } from "node:child_process";

/**
 * The Node.js that runs API Domino's built artifacts (CLI, MCP server, hook, Action) in the e2e tests.
 * The test harness itself (Vitest 5) needs Node 22.12+, but the runtime supports Node 20.19+,
 * so CI sets API_DOMINO_E2E_NODE to a Node 20/22/24 binary to check the runtime on each.
 */
export const runtimeNode = process.env.API_DOMINO_E2E_NODE || process.execPath;

export const runtimeNodeVersion = spawnSync(runtimeNode, ["--version"], { encoding: "utf8" }).stdout.trim();
