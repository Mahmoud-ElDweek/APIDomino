#!/usr/bin/env node
// Starts the API Domino MCP server (stdio) for Claude Code: the local build if there is one,
// otherwise @api-dominoo/mcp-server from npm. stdin/stdout are passed straight through.
import { spawn } from "node:child_process";
import { programCommand } from "./run-package.mjs";

const { command, args } = programCommand("mcp-server");
const child = spawn(command, args, { stdio: "inherit", env: process.env, windowsHide: true });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 1)));
child.on("error", (err) => {
  process.stderr.write(`api-domino MCP server could not start: ${err.message}\n`);
  process.exit(1);
});
