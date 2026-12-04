import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttp, type Server } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { copyConsumer, ensureOasdiff, type BackendDashboard, type ConsumerCopy } from "@api-dominoo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runtimeNode } from "./runtime.js";

/**
 * The whole live setup with real servers:
 * - backend: the real NestJS example (built, started, restarted after a DTO change);
 * - web:     `vite dev` + API Domino plugin (uses `id`)        -> live;
 * - admin:   `vite dev` + plugin, a variant that never uses `id` -> live;
 * - mobile:  a `publish: true` build served as static files      -> snapshot;
 * - `api-domino ui` (the backend page) as a real child process.
 */
const repo = join(import.meta.dirname, "..");
const cli = join(repo, "packages", "cli", "dist", "bin.js");
const viteEntry = join(repo, "packages", "cli", "dist", "vite.js");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (s: Server, port = 0) => new Promise<number>((r) => s.listen(port, "127.0.0.1", () => r((s.address() as { port: number }).port)));
async function freePort(): Promise<number> {
  const s = createHttp();
  const p = await listen(s);
  await new Promise((r) => s.close(r));
  return p;
}
function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { cwd, env });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("close", (code) => resolve({ code, out }));
  });
}

type ViteModule = typeof import("vite");

describe("api-domino ui: one page for every frontend app (real servers)", () => {
  let backend: ConsumerCopy;
  let backendProc: ChildProcess | undefined;
  let backendPort = 0;
  const vites: Array<{ close(): Promise<void> }> = [];
  const copies: ConsumerCopy[] = [];
  let staticServer: Server;
  let uiProc: ChildProcess;
  let uiUrl = "";
  let uiLog = "";
  let webUrl = "";
  let webVite: { close(): Promise<void> };

  async function buildBackend() {
    const tsc = await run(runtimeNode, [join(backend.dir, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"], backend.dir);
    if (tsc.code !== 0) throw new Error(`backend build failed: ${tsc.out}`);
  }
  async function startBackend() {
    backendProc = spawn(runtimeNode, [join(backend.dir, "dist", "src", "main.js")], { cwd: backend.dir, env: { ...process.env, PORT: String(backendPort) } });
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${backendPort}/docs-json`)).ok) return;
      } catch {
        /* starting */
      }
      await sleep(500);
    }
    throw new Error("backend did not start");
  }
  async function stopBackend() {
    if (!backendProc) return;
    const p = backendProc;
    backendProc = undefined;
    await new Promise<void>((r) => {
      p.once("exit", () => r());
      p.kill();
    });
  }
  function editDto(from: string, to: string) {
    const dto = join(backend.dir, "src", "products", "product.dto.ts");
    writeFileSync(dto, readFileSync(dto, "utf8").replace(from, to));
  }

  async function startApp(dir: string, opts: Record<string, unknown> = {}) {
    const req = createRequire(join(dir, "package.json"));
    const { createServer } = (await import(pathToFileURL(req.resolve("vite")).href)) as ViteModule;
    const vue = (await import(pathToFileURL(req.resolve("@vitejs/plugin-vue")).href)).default;
    const apiDomino = (await import(pathToFileURL(viteEntry).href)).default;
    const vite = await createServer({ root: dir, configFile: false, logLevel: "silent", plugins: [vue(), apiDomino(opts)], server: { port: 0, host: "127.0.0.1" } });
    await vite.listen();
    vites.push(vite);
    return { vite, url: `${vite.resolvedUrls!.local[0]!.replace(/\/$/, "")}/__api-domino` };
  }

  function frontendConfig(dir: string, name: string) {
    writeFileSync(
      join(dir, "api-domino.config.yaml"),
      `spec:\n  base: lock\n  head: http://127.0.0.1:${backendPort}/docs-json\nlock:\n  specPath: specs/openapi.yaml\nconsumers:\n  - name: ${name}\n    root: ./\n    adapter: typescript-vue\n`,
    );
  }

  const page = async () => (await (await fetch(`${uiUrl}/report.json`)).json()) as BackendDashboard;
  async function waitFor(pred: (d: BackendDashboard) => boolean, what: string, seconds = 240) {
    let d = await page();
    for (let i = 0; i < seconds && !pred(d); i++) {
      await sleep(1000);
      d = await page();
    }
    if (!pred(d)) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(d.apps.map((a) => [a.name, a.state, a.dashboard?.report?.summary?.verdict, a.error]))}\n${uiLog.slice(-2000)}`);
    return d;
  }

  beforeAll(async () => {
    process.env.API_DOMINO_OASDIFF_PATH = await ensureOasdiff();
    // Backend: the real NestJS example.
    backend = await copyConsumer(join(repo, "examples", "separate-repos", "backend"));
    backendPort = await freePort();
    await buildBackend();
    await startBackend();
    const v1 = await (await fetch(`http://127.0.0.1:${backendPort}/docs-json`)).text();

    // web: the frontend example, synced to the running backend (v1).
    const web = await copyConsumer(join(repo, "examples", "separate-repos", "frontend"));
    copies.push(web);
    frontendConfig(web.dir, "web");
    const sync = await run(runtimeNode, [cli, "sync", "--no-tests", "--quiet"], web.dir);
    expect(sync.code, sync.out).toBe(0);

    // admin: same app without anything that reads `id`.
    const admin = await copyConsumer(join(repo, "examples", "separate-repos", "frontend"));
    copies.push(admin);
    for (const f of ["src/components/ProductDetails.vue", "src/services/CartService.ts", "src/legacy/analytics.ts", "tests/ProductDetails.spec.ts", "tests/CartService.spec.ts"]) {
      rmSync(join(admin.dir, f));
    }
    writeFileSync(join(admin.dir, "src", "App.vue"), `<script setup lang="ts">\nimport ProductCard from "./components/ProductCard.vue";\n</script>\n<template><ProductCard name="Admin" :price="1" /></template>\n`);
    frontendConfig(admin.dir, "admin");
    expect((await run(runtimeNode, [cli, "sync", "--no-tests", "--quiet"], admin.dir)).code).toBe(0);

    // mobile: a published snapshot (vite build, publish: true), served as static files.
    const mobile = await copyConsumer(join(repo, "examples", "separate-repos", "frontend"));
    copies.push(mobile);
    frontendConfig(mobile.dir, "mobile");
    expect((await run(runtimeNode, [cli, "sync", "--no-tests", "--quiet"], mobile.dir)).code).toBe(0);
    const req = createRequire(join(mobile.dir, "package.json"));
    const { build } = (await import(pathToFileURL(req.resolve("vite")).href)) as ViteModule;
    const vue = (await import(pathToFileURL(req.resolve("@vitejs/plugin-vue")).href)).default;
    const apiDomino = (await import(pathToFileURL(viteEntry).href)).default;
    await build({ root: mobile.dir, configFile: false, logLevel: "silent", plugins: [vue(), apiDomino({ publish: true, tests: false })] });
    staticServer = createHttp((rq, rs) => {
      const p = (rq.url ?? "").split("?")[0];
      if (rq.method !== "GET") return rs.writeHead(405).end();
      if (p === "/__api-domino/report.json") return rs.writeHead(200, { "Content-Type": "application/json" }).end(readFileSync(join(mobile.dir, "dist", "__api-domino", "report.json")));
      return rs.writeHead(404).end();
    });
    const mobilePort = await listen(staticServer);

    const webApp = await startApp(web.dir);
    webUrl = webApp.url;
    webVite = webApp.vite;
    const adminApp = await startApp(admin.dir);

    // The backend page, configured with two apps; the third is added through the page.
    const uiDir = backend.dir;
    writeFileSync(
      join(uiDir, "api-domino.config.yaml"),
      `apps:\n  - name: web\n    url: ${webUrl}\n  - name: mobile\n    url: http://127.0.0.1:${mobilePort}/__api-domino\n`,
    );
    uiProc = spawn(runtimeNode, [cli, "ui", "--port", "0", "--no-open", "--spec", `http://127.0.0.1:${backendPort}/docs-json`], { cwd: uiDir });
    uiProc.stderr!.on("data", (d) => (uiLog += d));
    let out = "";
    uiProc.stdout!.on("data", (d) => (out += d));
    for (let i = 0; i < 120 && !/http:\/\/localhost:\d+/.test(out); i++) await sleep(250);
    const m = /http:\/\/localhost:\d+/.exec(out);
    if (!m) throw new Error(`api-domino ui did not start:\n${out}\n${uiLog}`);
    uiUrl = m[0];

    const added = await fetch(`${uiUrl}/api/apps`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "admin", url: adminApp.url }) });
    expect(added.status, await added.clone().text()).toBe(200);
    expect(v1).toContain('"id"');
  }, 900_000);

  afterAll(async () => {
    uiProc?.kill();
    for (const v of vites) await v.close().catch(() => undefined);
    staticServer?.close();
    await stopBackend();
    for (const c of copies) await c.dispose().catch(() => undefined);
    await backend?.dispose().catch(() => undefined);
  });

  it("starts with every app checked against the backend's current spec", async () => {
    const d = await waitFor((x) => x.apps.length === 3 && x.apps.every((a) => a.state !== "checking"), "first checks");
    expect(d.spec).toMatchObject({ status: "ok" });
    const byName = Object.fromEntries(d.apps.map((a) => [a.name, a]));
    expect(byName.web!.state).toBe("live");
    expect(byName.admin!.state).toBe("live");
    expect(byName.mobile!.state).toBe("snapshot");
    expect(readFileSync(join(backend.dir, "api-domino.config.yaml"), "utf8")).toContain("name: admin");
  }, 300_000);

  it("the backend renames id -> productId and restarts: every app shows its own proven result", async () => {
    await stopBackend();
    editDto("  id!: number;", "  productId!: number;");
    const ctl = join(backend.dir, "src", "products", "products.controller.ts");
    writeFileSync(ctl, readFileSync(ctl, "utf8").replace("{ id: 42,", "{ productId: 42,").replace("p.id === id", "p.productId === id"));
    await buildBackend();
    await startBackend();

    const d = await waitFor((x) => x.apps.find((a) => a.name === "web")?.dashboard?.report?.summary.verdict === "blocked", "web blocked");
    const byName = Object.fromEntries(d.apps.map((a) => [a.name, a]));
    const web = byName.web!.dashboard!.report!;
    expect(new Set(web.usages.filter((u) => u.confidence === "confirmed").map((u) => u.file))).toEqual(
      new Set(["src/components/ProductDetails.vue", "src/services/CartService.ts"]),
    );
    expect(web.summary.failedTests).toBeGreaterThanOrEqual(2);
    await waitFor((x) => x.apps.find((a) => a.name === "admin")?.dashboard?.report !== undefined, "admin checked");
    const admin = (await page()).apps.find((a) => a.name === "admin")!.dashboard!.report!;
    expect(admin.summary.fallen).toBe(0);
    expect(admin.usages).toEqual([]);
    expect(byName.mobile!.state).toBe("snapshot");

    // The same proof the app shows on its own page.
    // (web's own monitor re-checks on its own schedule; give it time to catch up.)
    const ownPage = async () => (await fetch(`${webUrl}/report.json`)).json();
    let own = await ownPage();
    for (let i = 0; i < 240 && own.report?.summary?.verdict !== "blocked"; i++) {
      await sleep(1000);
      own = await ownPage();
    }
    expect(own.report?.summary?.verdict).toBe("blocked");
    expect(own.report.usages.filter((u: { confidence: string }) => u.confidence === "confirmed").length).toBe(
      web.usages.filter((u) => u.confidence === "confirmed").length,
    );
    expect(uiLog).toMatch(/spec changed: .*web BLOCKED \(2 fallen/);
  }, 600_000);

  it("an app that goes away shows its last known result", async () => {
    await webVite.close();
    await stopBackend();
    editDto("  name!: string;", "  name!: string;\n\n  @ApiProperty({ type: String, required: false })\n  sku?: string;");
    await buildBackend();
    await startBackend();
    const d = await waitFor((x) => x.apps.find((a) => a.name === "web")?.state === "last-known", "web last known");
    const web = d.apps.find((a) => a.name === "web")!;
    expect(web.dashboard?.report?.summary.verdict).toBe("blocked");
    expect(web.error).toBeTruthy();
  }, 600_000);
});
