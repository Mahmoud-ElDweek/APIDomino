#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { isSupportedNode, nodeVersionError } from "@api-dominoo/core";
import { createServer } from "./index.js";

if (!isSupportedNode()) {
  process.stderr.write(`api-domino MCP server: ${nodeVersionError()}
`);
  process.exit(2);
}

// stdout carries the MCP protocol: all logging must go to stderr.
const server = createServer();
await server.connect(new StdioServerTransport());
process.stderr.write("api-domino MCP server ready (stdio)\n");
