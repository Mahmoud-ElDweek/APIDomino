import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttp, type Server } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { copyConsumer, ensureOasdiff, findVitest, type AppDashboard, type ConsumerCopy } from "@api-dominoo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runtimeNode } from "./runtime.js";

/**
 * `api-domino init` on a fresh frontend (the separate-repos example with no config, no lock and no
 * plugin line), with the built CLI; then the app's own `vite dev`, with the vite.config.ts that init
 * edited, serves the dashboard.
 */
const repo = join(import.meta.dirname, "..");
const cli = join(repo, "packages", "cli", "dist", "bin.js");
const frontendExample = join(repo, "examples", "separate-repos", "frontend");
const specV1 = readFileSync(join(repo, "examples", "separate-repos", "backend", "openapi.yaml"), "utf8");
const specV2 = specV1.replace(/^(\s+)id:/gm, "$1productId:").replace(/^(\s+)- id$/m, "$1- productId");

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function run(args: string[], cwd: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const c = spawn(runtimeNode, [cli, ...args], { cwd, env: { ...process.env, CI: "" } });
    let out = "";
    let err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.stdin.end();
    c.on("close", (code) => resolve({ code, out, err }));
  });
}

type ViteModule = typeof import("vite");

describe("api-domino init: a fresh Vite + Vue app in one command", () => {
  let fe: ConsumerCopy;
  let backend: Server;
  let backendSpec = specV1;
  let backendUrl = "";
  let vite: Awaited<ReturnType<ViteModule["createServer"]>> | undefined;

  beforeAll(async () => {
    process.env.API_DOMINO_OASDIFF_PATH = await ensureOasdiff();
    backend = createHttp((_req, res) => res.writeHead(200, { "Content-Type": "application/yaml" }).end(backendSpec));
    backendUrl = `http://127.0.0.1:${await listen(backend)}/docs-json`;
    fe = await copyConsumer(frontendExample);
    for (const f of ["api-domino.config.yaml", "api-domino.lock.json", "specs"]) rmSync(join(fe.dir, f), { recursive: true, force: true });
    // The app as it was before API Domino (the example itself already uses the plugin).
    writeFileSync(
      join(fe.dir, "vite.config.ts"),
      'import vue from "@vitejs/plugin-vue";\nimport { defineConfig } from "vitest/config";\n\nexport default defineConfig({\n  plugins: [vue()],\n  test: {\n    environment: "jsdom",\n    include: ["tests/**/*.spec.ts"],\n  },\n});\n',
    );
  }, 600_000);

  afterAll(async () => {
    await vite?.close();
    backend?.close();
    await fe?.dispose();
  });

  it("init --yes writes the config, adds the plugin and saves the backend's spec", async () => {
    const r = await run(["init", "--yes", "--spec", backendUrl], fe.dir);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('API Domino is set up for "separate-repos-frontend"');
    expect(r.out).toContain("npm run dev");
    const config = readFileSync(join(fe.dir, "api-domino.config.yaml"), "utf8");
    expect(config).toContain(`head: ${backendUrl}`);
    // Found from the app's "gen:types" script.
    expect(config).toContain("generatedTypesPath: src/api/schema.d.ts");
    expect(config).toContain("specPath: specs/openapi.yaml");
    const viteConfig = readFileSync(join(fe.dir, "vite.config.ts"), "utf8");
    expect(viteConfig).toContain('import apiDomino from "@api-dominoo/cli/vite";');
    expect(viteConfig).toContain("plugins: [vue(), apiDomino()]");
    expect(existsSync(join(fe.dir, "api-domino.lock.json"))).toBe(true);
    expect(readFileSync(join(fe.dir, "specs", "openapi.yaml"), "utf8")).toBe(specV1);

    const again = await run(["init", "--yes"], fe.dir);
    expect(again.code, again.err).toBe(0);
    expect(readFileSync(join(fe.dir, "vite.config.ts"), "utf8")).toBe(viteConfig);
  }, 300_000);

  it("the plugin stays out of the app's own test runs (Vitest loads vite.config too)", async () => {
    const vitest = findVitest(fe.dir)!;
    const r = await new Promise<{ code: number | null; out: string }>((resolve) => {
      const c = spawn(process.execPath, [vitest, "run"], { cwd: fe.dir, env: { ...process.env, CI: "1" } });
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.stderr.on("data", (d) => (out += d));
      c.on("close", (code) => resolve({ code, out }));
    });
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/api-domino: |API Domino: |__api-domino|prevents Vite server from exiting/);
  }, 300_000);

  it("npm run dev: the app's own Vite config serves the dashboard, which follows the backend", async () => {
    const req = createRequire(join(fe.dir, "package.json"));
    const { createServer } = (await import(pathToFileURL(req.resolve("vite")).href)) as ViteModule;
    vite = await createServer({ root: fe.dir, configFile: join(fe.dir, "vite.config.ts"), logLevel: "silent", server: { port: 0, host: "127.0.0.1" } });
    await vite.listen();
    const base = `${vite.resolvedUrls!.local[0]!.replace(/\/$/, "")}/__api-domino`;
    const report = async () => (await (await fetch(`${base}/report.json`)).json()) as AppDashboard;

    expect(await (await fetch(`${base}/`)).text()).toContain('<div id="app">');
    expect(await report()).toMatchObject({ kind: "app", app: "separate-repos-frontend", mode: "live", upToDate: true });

    backendSpec = specV2;
    let d = await report();
    for (let i = 0; i < 180 && (d.upToDate || !d.report); i++) {
      await sleep(1000);
      d = await report();
    }
    expect(d.report?.summary.verdict).toBe("blocked");
    expect(new Set(d.report!.usages.filter((u) => u.confidence === "confirmed").map((u) => u.file))).toEqual(
      new Set(["src/components/ProductDetails.vue", "src/services/CartService.ts"]),
    );
  }, 600_000);
});
