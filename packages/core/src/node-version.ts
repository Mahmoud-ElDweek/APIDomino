/**
 * Runtime Node.js floor for API Domino's CLI, MCP server, plugin and Action.
 * Nothing in the runtime code needs newer APIs (checked); 20.19 is the oldest Node 20 release the
 * dependency tree supports. Contributing (Vitest 5, tsup, Nuxt) needs Node 22.12+.
 */
export const MIN_NODE_VERSION = "20.19.0";

function parse(v: string): [number, number, number] {
  const [a = 0, b = 0, c = 0] = v.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  return [a, b, c];
}

export function isSupportedNode(version: string = process.versions.node): boolean {
  const [a, b, c] = parse(version);
  const [x, y, z] = parse(MIN_NODE_VERSION);
  return a !== x ? a > x : b !== y ? b > y : c >= z;
}

export function nodeVersionError(version: string = process.versions.node): string {
  return `API Domino needs Node.js ${MIN_NODE_VERSION} or newer; this is ${version}. Install a current LTS from https://nodejs.org.`;
}
