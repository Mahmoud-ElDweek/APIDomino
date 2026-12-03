import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Report } from "@api-dominoo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Dashboard slice: NestJS API + BullMQ worker + PostgreSQL must produce the same report as the CLI.
 * Needs `docker compose up -d` and migrations (`pnpm e2e:api` does both); skipped otherwise.
 */
const enabled = process.env.API_DOMINO_E2E_SERVICES === "1";
const repo = join(import.meta.dirname, "..");
const demo = join(repo, "examples", "demo-frontend");
const port = 3911;
const api = `http://localhost:${port}`;

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

describe.skipIf(!enabled)("API + worker (real Postgres and Redis)", () => {
  let server: ChildProcess;
  let log = "";

  beforeAll(async () => {
    server = spawn(process.execPath, [join(repo, "apps", "api", "dist", "main.js")], {
      env: { ...process.env, PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout!.on("data", (d) => (log += d));
    server.stderr!.on("data", (d) => (log += d));
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`${api}/projects`)).ok) return;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`API did not start:\n${log.slice(-2000)}`);
  });
  afterAll(() => {
    server?.kill();
  });

  it("validates input", async () => {
    const res = await fetch(`${api}/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "x", rootPath: "relative/path" }),
    });
    expect(res.status).toBe(400);
  });

  it("uploads v1 + v2 for the demo and stores the same report as the CLI", async () => {
    const project = await json<{ id: string }>(
      await fetch(`${api}/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "demo-frontend", rootPath: demo, config: readFileSync(join(demo, "api-domino.config.yaml"), "utf8") }),
      }),
    );
    const form = new FormData();
    form.append("base", new Blob([readFileSync(join(demo, "specs", "openapi.v1.yaml"))]), "openapi.v1.yaml");
    form.append("head", new Blob([readFileSync(join(demo, "specs", "openapi.v2.yaml"))]), "openapi.v2.yaml");
    const created = await json<{ id: string; status: string }>(
      await fetch(`${api}/projects/${project.id}/analyses`, { method: "POST", body: form }),
    );
    expect(created.status).toBe("queued");

    let analysis: { status: string; report: Report | null; error: string | null } = { status: "queued", report: null, error: null };
    for (let i = 0; i < 300 && (analysis.status === "queued" || analysis.status === "running"); i++) {
      await new Promise((r) => setTimeout(r, 1000));
      analysis = await json(await fetch(`${api}/analyses/${created.id}`));
    }
    expect(analysis.error).toBeNull();
    expect(analysis.status).toBe("done");
    const fromApi = analysis.report!;

    const cli = spawnSync(
      process.execPath,
      [join(repo, "packages", "cli", "dist", "bin.js"), "analyze", "--base", "specs/openapi.v1.yaml", "--head", "specs/openapi.v2.yaml", "--format", "json", "--quiet"],
      { cwd: demo, encoding: "utf8" },
    );
    const fromCli = JSON.parse(cli.stdout) as Report;

    expect(fromApi.base).toBe("upload:openapi.v1.yaml");
    expect(fromApi.summary).toEqual(fromCli.summary);
    expect(fromApi.risk).toEqual(fromCli.risk);
    expect(fromApi.changes).toEqual(fromCli.changes);
    expect(fromApi.usages).toEqual(fromCli.usages);
    expect(fromApi.graph).toEqual(fromCli.graph);
    expect(fromApi.tests.selected).toEqual(fromCli.tests.selected);
    const failed = (r: Report) => r.tests.results.filter((t) => t.status === "failed").map((t) => t.name).sort();
    expect(failed(fromApi)).toEqual(failed(fromCli));

    const rejected = new FormData();
    rejected.append("base", new Blob(["openapi: 3.0.3\npaths: {}\ncomponents:\n  schemas:\n    A:\n      $ref: 'http://169.254.169.254/x.yaml'\n"]), "a.yaml");
    rejected.append("head", new Blob([readFileSync(join(demo, "specs", "openapi.v2.yaml"))]), "b.yaml");
    const bad = await fetch(`${api}/projects/${project.id}/analyses`, { method: "POST", body: rejected });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("external $ref");
  });
});
