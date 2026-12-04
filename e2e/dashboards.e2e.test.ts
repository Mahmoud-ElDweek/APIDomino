import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttp, type Server } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { copyConsumer, ensureOasdiff, type AppDashboard, type ConsumerCopy } from "@api-dominoo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The live app dashboard: a real `vite dev` server with the API Domino plugin, on a copy of the
 * separate-repos frontend, watching a backend spec served at a local URL (v1, then v2).
 */
const repo = join(import.meta.dirname, "..");
const frontendExample = join(repo, "examples", "separate-repos", "frontend");
const specV1 = readFileSync(join(repo, "examples", "separate-repos", "backend", "openapi.yaml"), "utf8");
// The backend renames ProductDto.id to productId (path parameter "name: id" is untouched).
const specV2 = specV1.replace(/^(\s+)id:/gm, "$1productId:").replace(/^(\s+)- id$/m, "$1- productId");

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type ViteModule = typeof import("vite");

describe("vite plugin: the live app dashboard", () => {
  let fe: ConsumerCopy;
  let backend: Server;
  let backendSpec = specV1;
  let vite: Awaited<ReturnType<ViteModule["createServer"]>>;
  let base = "";

  beforeAll(async () => {
    expect(specV2).not.toBe(specV1);
    process.env.API_DOMINO_OASDIFF_PATH = await ensureOasdiff();
    backend = createHttp((_req, res) => res.writeHead(200, { "Content-Type": "application/yaml" }).end(backendSpec));
    const backendUrl = `http://127.0.0.1:${await listen(backend)}/docs-json`;

    // The frontend example is synced (locked) to backend v1 already.
    fe = await copyConsumer(frontendExample);
    writeFileSync(
      join(fe.dir, "api-domino.config.yaml"),
      `spec:\n  base: lock\n  head: ${backendUrl}\nlock:\n  specPath: specs/openapi.yaml\nconsumers:\n  - name: web\n    root: ./\n    adapter: typescript-vue\n`,
    );

    // The frontend's own vite and vue plugin; API Domino's plugin from the built CLI.
    const req = createRequire(join(fe.dir, "package.json"));
    const { createServer } = (await import(pathToFileURL(req.resolve("vite")).href)) as ViteModule;
    const vue = (await import(pathToFileURL(req.resolve("@vitejs/plugin-vue")).href)).default;
    const apiDomino = (await import(pathToFileURL(join(repo, "packages", "cli", "dist", "vite.js")).href)).default;
    vite = await createServer({
      root: fe.dir,
      configFile: false,
      logLevel: "silent",
      plugins: [vue(), apiDomino()],
      server: { port: 0, host: "127.0.0.1" },
    });
    await vite.listen();
    base = `${vite.resolvedUrls!.local[0]!.replace(/\/$/, "")}/__api-domino`;
  }, 600_000);

  afterAll(async () => {
    await vite?.close();
    backend?.close();
    await fe?.dispose();
  });

  const report = async () => (await (await fetch(`${base}/report.json`)).json()) as AppDashboard;

  it("serves the page (the bare path redirects to the trailing slash)", async () => {
    const res = await fetch(base, { redirect: "manual" });
    expect(res.status).toBe(302);
    const page = await (await fetch(`${base}/`)).text();
    expect(page).toContain('<div id="app">');
  });

  it("starts up to date with the backend (v1)", async () => {
    const d = await report();
    expect(d).toMatchObject({ kind: "app", app: "web", mode: "live", upToDate: true });
    expect(d.lock?.specPath).toBe("specs/openapi.yaml");
  }, 300_000);

  it("the backend restarts with v2: the dashboard updates by itself, proven", async () => {
    backendSpec = specV2;
    let d = await report();
    for (let i = 0; i < 120 && (d.upToDate || !d.report); i++) {
      await sleep(1000);
      d = await report();
    }
    expect(d.upToDate).toBe(false);
    const fallen = new Set(d.report!.usages.filter((u) => u.confidence === "confirmed").map((u) => u.file));
    expect(fallen).toEqual(new Set(["src/components/ProductDetails.vue", "src/services/CartService.ts"]));
    expect(d.report!.summary).toMatchObject({ verdict: "blocked" });
    expect(d.report!.summary.failedTests).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(d.report!.usages)).not.toContain("ProductCard");
    expect(d.suggestion).toContain("keep `id` as deprecated alongside `productId`");
  }, 300_000);

  it("POST /check: any spec in, this app's proven result out", async () => {
    const res = await fetch(`${base}/check`, { method: "POST", body: specV2 });
    expect(res.status).toBe(200);
    const d = (await res.json()) as AppDashboard;
    expect(d.report!.summary.verdict).toBe("blocked");
    expect(d.source).toBe("spec sent by api-domino ui");
    const same = (await (await fetch(`${base}/check`, { method: "POST", body: specV1 })).json()) as AppDashboard;
    expect(same.report?.summary.fallen ?? 0).toBe(0);
  }, 300_000);

  it("POST /check refuses unsafe input", async () => {
    const external = specV1.replace("$ref: \"#/components/schemas/ProductDto\"", "$ref: \"https://evil.example/x.yaml\"");
    expect(external).not.toBe(specV1);
    const r1 = await fetch(`${base}/check`, { method: "POST", body: external });
    expect(r1.status).toBe(400);
    expect(await r1.text()).toMatch(/external \$refs/);
    const r2 = await fetch(`${base}/check`, { method: "POST", body: "x".repeat(6 * 1024 * 1024) });
    expect(r2.status).toBe(413);
  }, 120_000);
});

describe("vite plugin: token for POST /check, and publish: true", () => {
  let fe: ConsumerCopy;
  beforeAll(async () => {
    process.env.API_DOMINO_OASDIFF_PATH = await ensureOasdiff();
    fe = await copyConsumer(frontendExample);
    // Head = the locked copy itself: up to date, fast.
    writeFileSync(
      join(fe.dir, "api-domino.config.yaml"),
      "spec:\n  base: lock\n  head: specs/openapi.yaml\nlock:\n  specPath: specs/openapi.yaml\nconsumers:\n  - name: web\n    root: ./\n    adapter: typescript-vue\n",
    );
  });
  afterAll(async () => fe?.dispose());

  it("with a token, POST /check needs it", async () => {
    const req = createRequire(join(fe.dir, "package.json"));
    const { createServer } = (await import(pathToFileURL(req.resolve("vite")).href)) as ViteModule;
    const apiDomino = (await import(pathToFileURL(join(repo, "packages", "cli", "dist", "vite.js")).href)).default;
    const vite = await createServer({ root: fe.dir, configFile: false, logLevel: "silent", plugins: [apiDomino({ token: "link-token-123", tests: false })], server: { port: 0, host: "127.0.0.1" } });
    await vite.listen();
    const url = `${vite.resolvedUrls!.local[0]!.replace(/\/$/, "")}/__api-domino/check`;
    try {
      expect((await fetch(url, { method: "POST", body: specV1 })).status).toBe(401);
      expect((await fetch(url, { method: "POST", body: specV1, headers: { Authorization: "Bearer link-token-123" } })).status).toBe(200);
    } finally {
      await vite.close();
    }
  }, 300_000);

  it("publish: true puts a snapshot dashboard into the build output", async () => {
    const req = createRequire(join(fe.dir, "package.json"));
    const { build } = (await import(pathToFileURL(req.resolve("vite")).href)) as ViteModule;
    const vue = (await import(pathToFileURL(req.resolve("@vitejs/plugin-vue")).href)).default;
    const apiDomino = (await import(pathToFileURL(join(repo, "packages", "cli", "dist", "vite.js")).href)).default;
    await build({ root: fe.dir, configFile: false, logLevel: "silent", plugins: [vue(), apiDomino({ publish: true, tests: false })] });
    const out = join(fe.dir, "dist", "__api-domino");
    expect(existsSync(join(out, "index.html"))).toBe(true);
    const snap = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as AppDashboard;
    expect(snap).toMatchObject({ kind: "app", app: "web", mode: "snapshot", upToDate: true });
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain('id="api-domino-data"');
  }, 300_000);
});
