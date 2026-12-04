import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toAppDashboard, type Report } from "@api-dominoo/core";
import { dashboardTemplate, renderDashboardHtml } from "../src/html.js";
import { main, type Io } from "../src/index.js";

const report = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "demo-report.json"), "utf8")) as Report;

describe("the dashboard page (built from ui/)", () => {
  it("is one self-contained file: no external scripts, styles or CDN", () => {
    const html = dashboardTemplate();
    expect(html).toContain("<!--api-domino-data-->");
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link[^>]+stylesheet/);
    expect(html).not.toMatch(/https?:\/\/(cdn|unpkg|fonts)\./);
  });

  it("embeds the data safely", () => {
    const data = toAppDashboard({ app: "web", mode: "snapshot", source: "x", upToDate: false, report });
    const evil = { ...data, app: "</script><script>alert(1)</script>" };
    const html = renderDashboardHtml(evil);
    const block = html.slice(html.indexOf('<script id="api-domino-data"'));
    expect(block.slice(0, block.indexOf("</script>"))).not.toContain("<script>alert");
    const json = block.slice(block.indexOf(">") + 1, block.indexOf("</script>"));
    expect(JSON.parse(json).app).toBe(evil.app);
  });
});

describe("api-domino analyze --format html", () => {
  it("writes api-domino-report.html with the result inside", async () => {
    const demo = join(import.meta.dirname, "..", "..", "..", "examples", "demo-frontend");
    const out = join(mkdtempSync(join(tmpdir(), "api-domino-html-")), "report.html");
    const io: Io & { err: string } = { err: "", cwd: demo, stdout: () => {}, stderr: (t) => void (io.err += t) };
    const code = await main(["analyze", "--base", "specs/openapi.v1.yaml", "--head", "specs/openapi.v2.yaml", "--no-tests", "--format", "html", "--out", out], io);
    expect(code).toBe(1);
    expect(io.err).toContain("open it in a browser");
    const html = readFileSync(out, "utf8");
    const data = JSON.parse(html.slice(html.indexOf('type="application/json">') + 24, html.indexOf("</script>", html.indexOf('id="api-domino-data"'))));
    expect(data).toMatchObject({ kind: "app", app: "web", mode: "snapshot", upToDate: false });
    expect(data.report.summary).toMatchObject({ fallen: 2, wobbling: 1, verdict: "blocked" });
  }, 300_000);
});
