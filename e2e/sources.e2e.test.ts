import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createHttps } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureOasdiff } from "@api-dominoo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runtimeNode } from "./runtime.js";

/**
 * Spec sources through the built CLI, offline. The secret-leak test runs every command with a known
 * fake token and asserts it appears nowhere: stdout, stderr, report files, cache, config dir.
 */
const repo = join(import.meta.dirname, "..");
const cli = join(repo, "packages", "cli", "dist", "bin.js");
const demo = join(repo, "examples", "demo-frontend");
const v1 = readFileSync(join(demo, "specs", "openapi.v1.yaml"), "utf8");
const v2 = readFileSync(join(demo, "specs", "openapi.v2.yaml"), "utf8");
const TOKEN = "adtok_FAKE_e2e_7b6a5f4e3d2c1b0a";
const forms = [TOKEN, Buffer.from(TOKEN).toString("base64"), encodeURIComponent(TOKEN)];

/** Isolated caches per test, but one shared oasdiff binary (no download per cache). */
let oasdiff = "";
beforeAll(async () => {
  oasdiff = await ensureOasdiff();
});

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));

/** Async spawn: the test servers live in this process, so a blocking spawnSync would deadlock them. */
function runCli(args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(runtimeNode, [cli, ...args], { cwd, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function filesText(dir: string): string {
  return (readdirSync(dir, { recursive: true }) as string[])
    .map((f) => join(dir, f))
    .filter((f) => statSync(f).isFile())
    .map((f) => readFileSync(f, "latin1"))
    .join("\n");
}

describe("URL source with a bearer token (built CLI)", () => {
  let server: Server;
  let base: string;
  let project: string;
  let cache: string;
  const outputs: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url !== "/api-json") return res.writeHead(404).end();
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end("unauthorized");
      res.writeHead(200, { "Content-Type": "application/yaml" }).end(v2);
    });
    base = `http://127.0.0.1:${await listen(server)}`;
    project = mkdtempSync(join(tmpdir(), "api-domino-sources-"));
    cache = mkdtempSync(join(tmpdir(), "api-domino-sources-cache-"));
    writeFileSync(join(project, "v1.yaml"), v1);
    writeFileSync(
      join(project, "api-domino.config.yaml"),
      [
        "spec:",
        "  base: v1.yaml",
        "  head:",
        `    url: ${base}/api-json`,
        "    headers:",
        '      Authorization: "Bearer ${env:BACKEND_SPEC_TOKEN}"',
        "consumers:",
        "  - name: web",
        `    root: ${JSON.stringify(demo)}`,
        "    adapter: typescript-vue",
        "tests:",
        "  enabled: false",
      ].join("\n"),
    );
  });
  afterAll(() => server?.close());

  const env = (extra: Record<string, string> = {}) => {
    const e: NodeJS.ProcessEnv = { ...process.env, API_DOMINO_CACHE_DIR: cache, API_DOMINO_OASDIFF_PATH: oasdiff, ...extra };
    delete e.BACKEND_SPEC_TOKEN;
    return { ...e, ...extra };
  };
  const record = (r: { stdout: string; stderr: string }) => {
    outputs.push(r.stdout, r.stderr);
    return r;
  };

  it("missing variable: clear error naming it, exit 2", async () => {
    const r = record(await runCli(["analyze", "--format", "agent"], project, env()));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("Environment variable BACKEND_SPEC_TOKEN is not set (used in spec.head.headers.Authorization)");
  });

  it("wrong token: 401 message, exit 2", async () => {
    const r = record(await runCli(["analyze", "--format", "agent"], project, env({ BACKEND_SPEC_TOKEN: `${TOKEN}-wrong` })));
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/answered HTTP 401: the credentials were missing or rejected/);
  });

  it("right token (from the environment): the analysis finds the demo's fallen files", async () => {
    const r = record(
      await runCli(
        ["analyze", "--format", "md", "--out", "report.md", "--json-out", "report.json"],
        project,
        env({ BACKEND_SPEC_TOKEN: TOKEN }),
      ),
    );
    expect(r.code).toBe(1);
    const report = JSON.parse(readFileSync(join(project, "report.json"), "utf8"));
    expect(report.head).toBe(`url:${base}/api-json`);
    expect(new Set(report.usages.filter((u: { confidence: string }) => u.confidence === "confirmed").map((u: { file: string }) => u.file))).toEqual(
      new Set(["src/components/ProductDetails.vue", "src/services/CartService.ts"]),
    );
    for (const format of ["json", "agent"]) {
      record(await runCli(["analyze", "--format", format], project, env({ BACKEND_SPEC_TOKEN: TOKEN })));
    }
  });

  it("right token from .env.local: works the same; doctor checks the source", async () => {
    writeFileSync(join(project, ".env.local"), `BACKEND_SPEC_TOKEN=${TOKEN}\n`);
    const r = record(await runCli(["analyze", "--format", "json", "--no-tests"], project, env()));
    expect(r.code).toBe(1);
    const doctor = record(await runCli(["doctor"], project, env()));
    expect(doctor.stdout).toMatch(new RegExp(`\\[ok\\] +spec\\.head: url:${base.replace(/[.]/g, "\\.")}/api-json \\(reachable, valid OpenAPI 3\\.0\\)`));
    const noToken = record(await runCli(["doctor"], project, env({ BACKEND_SPEC_TOKEN: "" })));
    expect(noToken.stdout).toMatch(/\[ok\] +spec\.head/); // .env.local still provides it
  });

  it("SECRET LEAK: the token appears nowhere (stdout, stderr, reports, cache, project files except .env.local)", () => {
    const projectFiles = (readdirSync(project) as string[])
      .filter((f) => f !== ".env.local")
      .map((f) => join(project, f))
      .filter((f) => statSync(f).isFile())
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
    const haystack = [outputs.join("\n"), projectFiles, filesText(cache)].join("\n");
    expect(outputs.length).toBeGreaterThanOrEqual(12);
    for (const form of forms) expect(haystack.includes(form), `leaked form: ${form.slice(0, 6)}…`).toBe(false);
  });
});

describe("TLS with a private CA (NODE_EXTRA_CA_CERTS)", () => {
  it("fails with a pointer to NODE_EXTRA_CA_CERTS, then works once it is set", async () => {
    const tls = join(repo, "packages", "core", "test", "fixtures", "tls");
    const s = createHttps({ key: readFileSync(join(tls, "localhost-key.pem")), cert: readFileSync(join(tls, "localhost-cert.pem")) }, (_q, r) =>
      r.writeHead(200, { "Content-Type": "application/yaml" }).end(v2),
    );
    const port = await listen(s as unknown as Server);
    try {
      const project = mkdtempSync(join(tmpdir(), "api-domino-tls-"));
      writeFileSync(join(project, "v1.yaml"), v1);
      writeFileSync(
        join(project, "api-domino.config.yaml"),
        `spec:\n  base: v1.yaml\n  head: https://localhost:${port}/openapi.yaml\nconsumers:\n  - name: web\n    root: ${JSON.stringify(demo)}\n    adapter: typescript-vue\n    options: { typedCheck: false }\ntests:\n  enabled: false\n`,
      );
      const cache = mkdtempSync(join(tmpdir(), "api-domino-tls-cache-"));
      const base = { ...process.env, API_DOMINO_CACHE_DIR: cache, API_DOMINO_OASDIFF_PATH: oasdiff, NODE_EXTRA_CA_CERTS: "" };
      const fail = await runCli(["analyze", "--format", "agent"], project, base);
      expect(fail.code).toBe(2);
      expect(fail.stderr).toMatch(/TLS error fetching https:\/\/localhost:\d+\/openapi\.yaml: .*point NODE_EXTRA_CA_CERTS at its PEM file/);
      const ok = await runCli(["analyze", "--format", "agent"], project, { ...base, NODE_EXTRA_CA_CERTS: join(tls, "localhost-cert.pem") });
      expect(ok.stdout).toMatch(/^API Domino verdict: /);
    } finally {
      s.close();
    }
  });
});
