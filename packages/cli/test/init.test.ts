import { createServer, type Server } from "node:http";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addVitePlugin, appNameFor, runInit, typesFromScripts } from "../src/init.js";
import { builtinAdapters } from "../src/adapters.js";
import { main, type Io } from "../src/index.js";

const repo = join(import.meta.dirname, "..", "..", "..");
const backendSpec = join(repo, "examples", "separate-repos", "backend", "openapi.yaml");

describe("adding the plugin to vite.config", () => {
  it("adds the import and apiDomino() to a one-line plugins list", () => {
    const src = 'import vue from "@vitejs/plugin-vue";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({ plugins: [vue()] });\n';
    const r = addVitePlugin(src);
    expect(r.status).toBe("added");
    if (r.status !== "added") return;
    expect(r.text).toBe(
      'import vue from "@vitejs/plugin-vue";\nimport { defineConfig } from "vite";\nimport apiDomino from "@api-dominoo/cli/vite";\n\nexport default defineConfig({ plugins: [vue(), apiDomino()] });\n',
    );
  });

  it("keeps a multi-line list's style (indent, trailing comma) and no-semicolon imports", () => {
    const src = [
      "import vue from '@vitejs/plugin-vue'",
      "import {",
      "  defineConfig,",
      "} from 'vite'",
      "",
      "export default defineConfig({",
      "  plugins: [",
      "    vue({",
      "      template: { compilerOptions: { isCustomElement: (t) => t.includes('[') } },",
      "    }),",
      "  ],",
      "  server: { port: 5173 },",
      "})",
      "",
    ].join("\n");
    const r = addVitePlugin(src);
    expect(r.status).toBe("added");
    if (r.status !== "added") return;
    expect(r.text).toContain("} from 'vite'\nimport apiDomino from \"@api-dominoo/cli/vite\"\n");
    expect(r.text).toContain("    }),\n    apiDomino(),\n  ],\n  server");
  });

  it("fills an empty list", () => {
    const r = addVitePlugin('import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n');
    expect(r.status === "added" && r.text).toContain("plugins: [apiDomino()]");
  });

  it("leaves a config that already has it alone", () => {
    const src = 'import apiDomino from "@api-dominoo/cli/vite";\nexport default { plugins: [apiDomino()] };\n';
    expect(addVitePlugin(src)).toEqual({ status: "already", text: src });
  });

  it("asks the user to edit configs it can't edit safely", () => {
    expect(addVitePlugin('import { defineConfig } from "vite";\nexport default defineConfig({});\n')).toMatchObject({ status: "manual", reason: "it has no plugins list" });
    expect(addVitePlugin("const vue = require('@vitejs/plugin-vue');\nmodule.exports = { plugins: [vue()] };\n")).toMatchObject({ status: "manual" });
    expect(
      addVitePlugin('import { defineConfig } from "vite";\nexport default defineConfig(({ mode }) => mode === "a" ? { plugins: [a()] } : { plugins: [b()] });\n'),
    ).toMatchObject({ status: "manual", reason: "it has more than one plugins list" });
  });
});

describe("project facts", () => {
  it("reads the generated types and spec copy from an openapi-typescript script", () => {
    expect(typesFromScripts({ "gen:types": "openapi-typescript specs/openapi.yaml -o src/api/schema.d.ts" })).toEqual({ types: "src/api/schema.d.ts", spec: "specs/openapi.yaml" });
    expect(typesFromScripts({ gen: "npx openapi-typescript http://localhost:3000/docs-json --output=./src/types/api.ts && prettier -w src" })).toEqual({
      types: "src/types/api.ts",
      spec: undefined,
    });
    expect(typesFromScripts({ dev: "vite" })).toEqual({});
  });

  it("names the app from package.json or the folder", () => {
    expect(appNameFor({ name: "@acme/web-shop" }, "/x")).toBe("web-shop");
    expect(appNameFor({}, "/work/My App")).toBe("My-App");
  });
});

function makeApp(root: string, vite = true): string {
  const web = join(root, "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(
    join(web, "package.json"),
    JSON.stringify({
      name: "@acme/web",
      scripts: { dev: "vite", "gen:types": "openapi-typescript specs/openapi.yaml -o src/api/schema.d.ts" },
      dependencies: { vue: "3.5.46" },
      devDependencies: { "@api-dominoo/cli": "0.2.0", vitest: "4.1.12", vite: "8.4.1" },
    }),
  );
  if (vite) writeFileSync(join(web, "vite.config.ts"), 'import vue from "@vitejs/plugin-vue";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [vue()],\n});\n');
  return web;
}

describe("api-domino init", () => {
  let server: Server;
  let port = 0;
  beforeAll(async () => {
    const text = readFileSync(backendSpec, "utf8");
    server = createServer((req, res) => {
      if (req.url === "/docs-json") res.writeHead(200, { "Content-Type": "application/yaml" }).end(text);
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => server.close());

  it("finds the running backend, writes the config, adds the plugin and saves the spec", async () => {
    const web = makeApp(mkdtempSync(join(tmpdir(), "api-domino-init-")));
    const lines: string[] = [];
    // Detection probes "localhost"; the test server listens on 127.0.0.1, so pass the URL the probe would find.
    const r = await runInit({ cwd: web, yes: true, adapters: builtinAdapters, log: (l) => lines.push(l), spec: `http://127.0.0.1:${port}/docs-json` });
    expect(r).toMatchObject({ name: "web", configWritten: true, vite: { file: "vite.config.ts", status: "added" }, synced: true, warnings: [] });
    const config = readFileSync(join(web, "api-domino.config.yaml"), "utf8");
    expect(config).toContain(`head: http://127.0.0.1:${port}/docs-json`);
    expect(config).toContain("base: lock");
    expect(config).toContain("specPath: specs/openapi.yaml");
    expect(config).toContain("generatedTypesPath: src/api/schema.d.ts");
    expect(readFileSync(join(web, "vite.config.ts"), "utf8")).toContain("plugins: [vue(), apiDomino()]");
    expect(existsSync(join(web, "api-domino.lock.json"))).toBe(true);
    expect(existsSync(join(web, "specs", "openapi.yaml"))).toBe(true);
    expect(readFileSync(join(web, "src", "api", "schema.d.ts"), "utf8")).toContain("paths");
  }, 120_000);

  it("auto-detects a running backend's spec URL", async () => {
    const web = makeApp(mkdtempSync(join(tmpdir(), "api-domino-init-")));
    const { detectSpecUrl } = await import("../src/spec-detect.js");
    expect(await detectSpecUrl({ ports: [port], host: "127.0.0.1" })).toBe(`http://127.0.0.1:${port}/docs-json`);
    // With nothing running on the probed ports, init falls back to a spec file next to the app.
    const root = join(web, "..");
    mkdirSync(join(root, "backend"));
    copyFileSync(backendSpec, join(root, "backend", "openapi.yaml"));
    const r = await runInit({ cwd: web, yes: true, adapters: builtinAdapters, log: () => undefined, probePorts: [] });
    expect(r.spec).toBe("../backend/openapi.yaml");
    expect(r.synced).toBe(true);
  }, 120_000);

  it("is safe to run twice: keeps the config and lock, doesn't add the plugin again", async () => {
    const web = makeApp(mkdtempSync(join(tmpdir(), "api-domino-init-")));
    const spec = `http://127.0.0.1:${port}/docs-json`;
    await runInit({ cwd: web, yes: true, adapters: builtinAdapters, log: () => undefined, spec });
    const before = readFileSync(join(web, "vite.config.ts"), "utf8");
    const r = await runInit({ cwd: web, yes: true, adapters: builtinAdapters, log: () => undefined });
    expect(r).toMatchObject({ configWritten: false, vite: { status: "already" }, synced: false, spec });
    expect(readFileSync(join(web, "vite.config.ts"), "utf8")).toBe(before);
  }, 120_000);

  it("writes the config even when the backend isn't up yet, and says to sync later", async () => {
    const web = makeApp(mkdtempSync(join(tmpdir(), "api-domino-init-")), false);
    const r = await runInit({ cwd: web, yes: true, adapters: builtinAdapters, log: () => undefined, spec: "http://127.0.0.1:9/docs-json" });
    expect(r.configWritten).toBe(true);
    expect(r.synced).toBe(false);
    expect(r.vite.status).toBe("missing");
    expect(r.warnings.join("\n")).toMatch(/npx api-domino sync/);
  }, 120_000);

  it("asks where the spec is (the detected one is the default) through the CLI", async () => {
    const web = makeApp(mkdtempSync(join(tmpdir(), "api-domino-init-")));
    const out: string[] = [];
    const err: string[] = [];
    const { Readable } = await import("node:stream");
    const io: Io = { cwd: web, stdout: (t) => out.push(t), stderr: (t) => err.push(t), stdin: Readable.from([`http://127.0.0.1:${port}/docs-json\n`]) };
    // Interactive only outside CI: pretend we're on a developer's machine for this one call.
    const saved = { CI: process.env.CI, GITHUB_ACTIONS: process.env.GITHUB_ACTIONS };
    delete process.env.CI;
    delete process.env.GITHUB_ACTIONS;
    try {
      expect(await main(["init"], io)).toBe(0);
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    }
    expect(err.join("")).toContain("Where is the backend's OpenAPI spec?");
    expect(out.join("")).toContain('API Domino is set up for "web"');
    expect(out.join("")).toContain("npm run dev");
  }, 120_000);

  it("refuses a folder with no package.json", async () => {
    await expect(runInit({ cwd: mkdtempSync(join(tmpdir(), "api-domino-init-")), yes: true, adapters: builtinAdapters, log: () => undefined })).rejects.toThrow(/No package\.json/);
  });
});
