import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { copyConsumer, ensureOasdiff, type ConsumerCopy, type Report } from "@api-dominoo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runtimeNode } from "./runtime.js";

/**
 * Separate repos, offline: the real NestJS backend example publishes its spec (v1, then a v2 that
 * renames `id` to `productId`); the frontend example tracks it with a lock file and check/sync.
 */
const repo = join(import.meta.dirname, "..");
const cli = join(repo, "packages", "cli", "dist", "bin.js");
const backendExample = join(repo, "examples", "separate-repos", "backend");
const frontendExample = join(repo, "examples", "separate-repos", "frontend");
const TOKEN = "adtok_FAKE_sync_1a2b3c4d5e6f7a8b";

type Run = { code: number | null; stdout: string; stderr: string };
function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
const git = (cwd: string, ...a: string[]) => run("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a], cwd);
const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");

/** Hashes of every source file except the generated types (sync must not touch them). */
function sourceHashes(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const dir of ["src", "tests"]) {
    for (const f of readdirSync(join(root, dir), { recursive: true }) as string[]) {
      const p = join(root, dir, f);
      if (statSync(p).isFile() && !p.endsWith("schema.d.ts")) out[`${dir}/${f}`] = sha(p);
    }
  }
  return out;
}

/** The demo facts, asserted on any v1 -> v2 report. */
function assertDemoFacts(report: Report) {
  const fallen = new Set(report.usages.filter((u) => u.confidence === "confirmed").map((u) => u.file));
  const wobbling = new Set(report.usages.filter((u) => u.confidence === "potential").map((u) => u.file));
  expect(report.changes.filter((c) => c.severity === "breaking")).toHaveLength(1);
  expect(fallen).toEqual(new Set(["src/components/ProductDetails.vue", "src/services/CartService.ts"]));
  expect(wobbling).toEqual(new Set(["src/legacy/analytics.ts"]));
  expect(JSON.stringify(report.usages)).not.toContain("ProductCard");
  expect(report.tests.selected.some((t) => t.file.includes("ProductCard.spec.ts"))).toBe(false);
  expect(report.summary.failedTests).toBeGreaterThanOrEqual(2);
  expect(report.summary.verdict).toBe("blocked");
}

let oasdiff = "";
let backend: ConsumerCopy;
let specV1 = "";
let specV2 = "";
let bareUrl = "";

beforeAll(async () => {
  oasdiff = await ensureOasdiff();
  // A backend repo built from the real NestJS example: v1 committed, then v2 (id -> productId).
  backend = await copyConsumer(backendExample);
  const b = backend.dir;
  writeFileSync(join(b, ".gitignore"), "node_modules/\ndist/\n");
  const writeSpec = async () => {
    const tsc = await run(process.execPath, [join(b, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"], b);
    if (tsc.code !== 0) throw new Error(`backend build failed: ${tsc.stdout}${tsc.stderr}`);
    const w = await run(process.execPath, [join(b, "dist", "scripts", "write-spec.js"), "openapi.yaml"], b);
    if (w.code !== 0) throw new Error(`write-spec failed: ${w.stderr}`);
    return readFileSync(join(b, "openapi.yaml"), "utf8");
  };
  specV1 = await writeSpec();
  await git(b, "init", "-q", "-b", "main");
  await git(b, "add", "-A");
  await git(b, "commit", "-q", "-m", "v1");
  const bare = join(mkdtempSync(join(tmpdir(), "api-domino-backend-")), "backend.git");
  await git(b, "clone", "-q", "--bare", b, bare);
  bareUrl = pathToFileURL(bare).toString();

  // The breaking change, made in the backend code, not in the spec.
  const dto = join(b, "src", "products", "product.dto.ts");
  writeFileSync(dto, readFileSync(dto, "utf8").replace("  id!: number;", "  productId!: number;"));
  const ctl = join(b, "src", "products", "products.controller.ts");
  writeFileSync(ctl, readFileSync(ctl, "utf8").replace("{ id: 42,", "{ productId: 42,").replace("p.id === id", "p.productId === id"));
  specV2 = await writeSpec();
  expect(specV1).toContain("- id\n");
  expect(specV2).toContain("- productId\n");
}, 600_000);

afterAll(async () => {
  await backend?.dispose();
});

async function pushV2() {
  await git(backend.dir, "commit", "-q", "-am", "v2: rename id to productId");
  await git(backend.dir, "push", "-q", fileUrlToPath(bareUrl), "main");
}
function fileUrlToPath(u: string) {
  return new URL(u).pathname.replace(/^\/([A-Za-z]:)/, "$1");
}

/** One full separate-repos round trip for a given head source. */
function roundTrip(name: string, headYaml: string[], publishV2: () => Promise<void>, env: () => NodeJS.ProcessEnv = () => ({})) {
  describe(`separate repos with a ${name} source`, () => {
    let fe: ConsumerCopy;
    let cache: string;
    const cliEnv = () => ({ ...process.env, API_DOMINO_CACHE_DIR: cache, API_DOMINO_OASDIFF_PATH: oasdiff, ...env() });
    const outputs: string[] = [];
    const apiDomino = async (...args: string[]) => {
      const r = await run(runtimeNode, [cli, ...args], fe.dir, cliEnv());
      outputs.push(r.stdout, r.stderr);
      return r;
    };

    beforeAll(async () => {
      fe = await copyConsumer(frontendExample);
      cache = mkdtempSync(join(tmpdir(), `api-domino-${name}-cache-`));
      for (const f of ["api-domino.lock.json", "specs"]) rmSync(join(fe.dir, f), { recursive: true, force: true });
      writeFileSync(
        join(fe.dir, "api-domino.config.yaml"),
        ["spec:", "  base: lock", "  head:", ...headYaml.map((l) => `    ${l.replace(/__(GIT|URL|NPM)__/, (m) => placeholders()[m as keyof ReturnType<typeof placeholders>])}`), "consumers:", "  - name: web", "    root: ./", "    adapter: typescript-vue"].join("\n"),
      );
    });
    afterAll(async () => fe?.dispose());

    it("check before any sync says to run sync first (exit 2)", async () => {
      const r = await apiDomino("check");
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/No api-domino\.lock\.json yet .* run `api-domino sync` first/);
    });

    it("sync (first time): saves the spec, generates types, writes the lock", async () => {
      const r = await apiDomino("sync", "--no-tests");
      expect(r.code, r.stderr).toBe(0);
      expect(r.stdout).toContain("Wrote: specs/openapi.yaml, src/api/schema.d.ts, api-domino.lock.json");
      expect(readFileSync(join(fe.dir, "specs", "openapi.yaml"), "utf8")).toBe(specV1);
      const lock = JSON.parse(readFileSync(join(fe.dir, "api-domino.lock.json"), "utf8"));
      expect(lock).toMatchObject({ version: 1, specPath: "specs/openapi.yaml", generator: "openapi-typescript", sha256: sha(join(fe.dir, "specs", "openapi.yaml")) });
      expect(readFileSync(join(fe.dir, "src", "api", "schema.d.ts"), "utf8")).toMatch(/\bid: number;/);
    });

    it("check right after: up to date (exit 0)", async () => {
      const r = await apiDomino("check", "--quiet");
      expect(r.code).toBe(0);
      expect(r.stdout).toMatch(/^api-domino: up to date\./);
    });

    it("backend ships v2: check finds the same fallen/wobbling/negative-control facts as the phase 1 demo", async () => {
      await publishV2();
      const r = await apiDomino("check", "--format", "json", "--quiet");
      expect(r.code, r.stderr).toBe(1);
      const report = JSON.parse(r.stdout) as Report;
      expect(report.base).toBe("lock:specs/openapi.yaml");
      assertDemoFacts(report);
    });

    it("sync: shows the result, then updates the spec copy, the types and the lock, and nothing else", async () => {
      const before = sourceHashes(fe.dir);
      const dry = await apiDomino("sync", "--dry-run", "--no-tests");
      expect(dry.stdout).toContain("Would write: specs/openapi.yaml, api-domino.lock.json (dry run: nothing was changed)");
      expect(readFileSync(join(fe.dir, "specs", "openapi.yaml"), "utf8")).toBe(specV1);

      const r = await apiDomino("sync", "--no-tests");
      expect(r.code, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/^API Domino verdict: BLOCKED/);
      expect(readFileSync(join(fe.dir, "specs", "openapi.yaml"), "utf8")).toBe(specV2);
      expect(readFileSync(join(fe.dir, "src", "api", "schema.d.ts"), "utf8")).toMatch(/\bproductId: number;/);
      expect(JSON.parse(readFileSync(join(fe.dir, "api-domino.lock.json"), "utf8")).sha256).toBe(sha(join(fe.dir, "specs", "openapi.yaml")));
      expect(sourceHashes(fe.dir)).toEqual(before);
    });

    it("check again: up to date", async () => {
      const r = await apiDomino("check");
      expect(r.code).toBe(0);
      expect(r.stdout).toMatch(/^api-domino: up to date\./);
    });

    it("SECRET LEAK: no check/sync output, the lock, the saved spec or the cache contains the token", () => {
      expect(outputs.length).toBeGreaterThanOrEqual(14);
      const forms = [TOKEN, Buffer.from(TOKEN).toString("base64"), encodeURIComponent(TOKEN)];
      const cacheText = (readdirSync(cache, { recursive: true }) as string[])
        .map((f) => join(cache, f))
        .filter((f) => statSync(f).isFile())
        .map((f) => readFileSync(f, "latin1"))
        .join("\n");
      for (const form of forms) expect(outputs.join("\n").includes(form) || cacheText.includes(form)).toBe(false);
      for (const f of ["api-domino.lock.json", join("specs", "openapi.yaml")]) {
        expect(readFileSync(join(fe.dir, f), "utf8")).not.toContain(TOKEN);
      }
      expect(existsSync(join(fe.dir, ".env.local"))).toBe(false);
    });
  });
}

// 1. Remote git (bare repo over file://)
roundTrip("git", ["git: __GIT__", "ref: main", "path: openapi.yaml"], pushV2);

// 2. URL with a bearer token from the environment
let urlSpec = "";
const server = createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end();
  res.writeHead(200, { "Content-Type": "application/yaml" }).end(urlSpec);
});
let urlBase = "";
beforeAll(async () => {
  urlSpec = specV1;
  urlBase = `http://127.0.0.1:${await listen(server)}`;
});
afterAll(() => server.close());
roundTrip("url", ["url: __URL__", "headers:", '  Authorization: "Bearer ${env:BACKEND_SPEC_TOKEN}"'], async () => {
  urlSpec = specV2;
}, () => ({ BACKEND_SPEC_TOKEN: TOKEN }));

// 3. npm package (a local package directory, like a package published by the backend's CI)
const npmDir = mkdtempSync(join(tmpdir(), "api-domino-npm-spec-"));
roundTrip("npm", ["npm: __NPM__", "file: openapi.yaml"], async () => {
  writeFileSync(join(npmDir, "openapi.yaml"), specV2);
});
beforeAll(() => {
  writeFileSync(join(npmDir, "package.json"), JSON.stringify({ name: "@acme/api-spec", version: "1.0.0" }));
  writeFileSync(join(npmDir, "openapi.yaml"), specV1);
});

// Placeholders are filled when each round trip writes its config (after the shared setup ran).
function placeholders() {
  return { __GIT__: bareUrl, __URL__: `${urlBase}/docs-json`, __NPM__: JSON.stringify(npmDir) };
}
