// Cross-platform `VAR=value command` (no shell syntax differences between OSes).
// Usage: node scripts/with-env.mjs A=1 B=2 -- <command> [args...]
import { spawnSync } from "node:child_process";

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
if (sep < 1 || sep === argv.length - 1) {
  console.error("usage: node scripts/with-env.mjs KEY=value ... -- command [args...]");
  process.exit(2);
}
const env = { ...process.env };
for (const pair of argv.slice(0, sep)) {
  const i = pair.indexOf("=");
  env[pair.slice(0, i)] = pair.slice(i + 1);
}
const [cmd, ...args] = argv.slice(sep + 1);
// shell: true so package-manager shims (pnpm.cmd on Windows) resolve the same way everywhere.
const res = spawnSync(cmd, args, { env, stdio: "inherit", shell: process.platform === "win32" });
process.exit(res.status ?? 1);
