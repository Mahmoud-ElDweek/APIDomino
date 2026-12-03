import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Report } from "@api-dominoo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runtimeNode } from "./runtime.js";

/**
 * The demo consumer installed the way a real project would install API Domino: outside this
 * monorepo, with npm, pnpm or yarn (node-modules linker), from the packed tarballs.
 * Enable with API_DOMINO_E2E_PM=npm|pnpm|yarn (CI runs all three). Needs `pnpm build` first.
 */
const pm = process.env.API_DOMINO_E2E_PM as "npm" | "pnpm" | "yarn" | undefined;
const repo = join(import.meta.dirname, "..");
const demo = join(repo, "examples", "demo-frontend");
const YARN = "yarn@4.19.0";

/** Package managers are .cmd shims on Windows, which need a shell; arguments here are fixed, not user input. */
function run(cmd: string, args: string[], opts: SpawnSyncOptions = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32", ...opts });
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed (${res.status}):\n${String(res.stdout).slice(-1500)}\n${String(res.stderr).slice(-1500)}`);
  }
  return res;
}

describe.skipIf(!pm)(`demo consumer installed with ${pm ?? "(none)"}`, () => {
  let work: string;
  let app: string;
  let report: Report;
  let code: number | null;

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), `api-domino-${pm}-`));
    const tarballs = join(work, "tarballs");
    for (const p of ["core", "adapter-typescript-vue", "cli"]) {
      // pnpm pack rewrites workspace:* dependencies to real versions.
      run("pnpm", ["pack", "--pack-destination", tarballs], { cwd: join(repo, "packages", p) });
    }
    const tgz = (name: string) => `file:${join(tarballs, `api-dominoo-${name}-0.1.0.tgz`).replaceAll("\\", "/")}`;

    app = join(work, "my-shop");
    cpSync(demo, app, { recursive: true, filter: (src) => !/[\\/](node_modules|dist|\.vite)([\\/]|$)/.test(src) });
    const pkg = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
    pkg.name = "my-shop";
    delete pkg.devDependencies["@api-dominoo/cli"];
    pkg.devDependencies["@api-dominoo/cli"] = tgz("cli");
    // The packages aren't published, so point the CLI's own dependencies at the tarballs too.
    const local = { "@api-dominoo/core": tgz("core"), "@api-dominoo/adapter-typescript-vue": tgz("adapter-typescript-vue") };
    if (pm === "npm") pkg.overrides = local;
    // pnpm 10+ reads overrides from pnpm-workspace.yaml (pnpm 11+ ignores the package.json "pnpm" field).
    if (pm === "pnpm") {
      writeFileSync(join(app, "pnpm-workspace.yaml"), `overrides:\n${Object.entries(local).map(([k, v]) => `  "${k}": "${v}"`).join("\n")}\n`);
    }
    if (pm === "yarn") {
      pkg.resolutions = local;
      pkg.packageManager = YARN;
      writeFileSync(join(app, ".yarnrc.yml"), "nodeLinker: node-modules\nenableTelemetry: false\n");
    }
    writeFileSync(join(app, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);

    const env = { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0", YARN_ENABLE_IMMUTABLE_INSTALLS: "false", CI: "1" };
    if (pm === "npm") run("npm", ["install", "--no-audit", "--no-fund"], { cwd: app, env });
    if (pm === "pnpm") run("pnpm", ["install"], { cwd: app, env });
    // corepack runs the Yarn version pinned in package.json's "packageManager".
    if (pm === "yarn") {
      // Node 25+ no longer bundles corepack: run it from npm then.
      const bundled = spawnSync("corepack", ["--version"], { shell: process.platform === "win32" }).status === 0;
      if (bundled) run("corepack", ["yarn", "install"], { cwd: app, env });
      else run("npx", ["--yes", "corepack@0.36.0", "yarn", "install"], { cwd: app, env });
    }

    const cli = join(app, "node_modules", "@api-dominoo", "cli", "dist", "bin.js");
    const res = spawnSync(runtimeNode, [cli, "analyze", "--base", "specs/openapi.v1.yaml", "--head", "specs/openapi.v2.yaml", "--format", "json", "--quiet"], {
      cwd: app,
      encoding: "utf8",
    });
    code = res.status;
    if (!res.stdout.trim().startsWith("{")) throw new Error(`analyze failed (exit ${res.status}): ${res.stderr}`);
    report = JSON.parse(res.stdout) as Report;
  }, 900_000);

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("gives the same demo facts as the workspace install", () => {
    const fallen = new Set(report.usages.filter((u) => u.confidence === "confirmed").map((u) => u.file));
    const wobbling = new Set(report.usages.filter((u) => u.confidence === "potential").map((u) => u.file));
    expect(report.changes.filter((c) => c.severity === "breaking")).toHaveLength(1);
    expect(fallen).toContain("src/components/ProductDetails.vue");
    expect(fallen).toContain("src/services/CartService.ts");
    expect(wobbling).toContain("src/legacy/analytics.ts");
    expect(JSON.stringify(report.usages)).not.toContain("ProductCard");
    expect(report.tests.selected.some((t) => t.file.includes("ProductCard.spec.ts"))).toBe(false);
    expect(report.summary.failedTests).toBeGreaterThanOrEqual(2);
    expect(report.summary.verdict).toBe("blocked");
    expect(code).toBe(1);
  });
});
