// How the plugin starts the API Domino programs:
// 1. plugin/dist/<file> if it exists (a local build: `pnpm build:plugin`), else
// 2. the published npm package at the pinned version, through npm's own npx script.
// Both run with the current Node and no shell, so paths with spaces are safe on every OS.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { API_DOMINO_VERSION } from "./version.mjs";

export const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** npm's npx entry point next to the running Node (Windows and Unix layouts). */
function npxCli() {
  const nodeDir = dirname(process.execPath);
  const candidates = [
    join(nodeDir, "node_modules", "npm", "bin", "npx-cli.js"),
    join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npx-cli.js"),
  ];
  return candidates.find((c) => existsSync(c));
}

/**
 * The command for one of the plugin's programs.
 * @param {"cli" | "mcp-server"} program
 * @returns {{ command: string, args: string[], source: "local" | "npm" }}
 */
export function programCommand(program) {
  const local = join(pluginRoot, "dist", `${program}.js`);
  if (existsSync(local)) return { command: process.execPath, args: [local], source: "local" };
  const pkg = `@api-dominoo/${program}@${API_DOMINO_VERSION}`;
  const bin = program === "cli" ? "api-domino" : "api-domino-mcp";
  const npx = npxCli();
  if (!npx) throw new Error(`npm's npx was not found next to Node (${process.execPath}); install npm, or build the plugin locally.`);
  return { command: process.execPath, args: [npx, "--yes", "--package", pkg, "--", bin], source: "npm" };
}
