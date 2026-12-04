// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { toAppDashboard, type AppStatus, type BackendDashboard, type Report } from "@api-dominoo/core";
import AppView from "../ui/src/components/AppView.vue";
import BackendView from "../ui/src/components/BackendView.vue";
import { ago, componentName } from "../ui/src/data";

/** A real report: the demo, v1 -> v2 (id renamed to productId). */
const report = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "demo-report.json"), "utf8")) as Report;
const stubs = { ChainGraph: { template: "<div class='graph-stub' />" } };
const blocked = toAppDashboard({ app: "web", mode: "live", source: "url:http://localhost:3000/docs-json", upToDate: false, report });

describe("app view", () => {
  it("names the broken components, proven first, and the suggested fix", () => {
    const w = mount(AppView, { props: { data: blocked }, global: { stubs } });
    const text = w.text();
    expect(text).toContain("web");
    expect(text).toContain("Blocked");
    const breaks = w.get('[aria-label="What breaks"]');
    expect(breaks.findAll(".comp.fallen .name").map((n) => n.text().split(" ")[0])).toEqual(["ProductDetails", "CartService"]);
    expect(breaks.findAll(".comp.wobbling .name").map((n) => n.text().split(" ")[0])).toEqual(["analytics"]);
    expect(w.get('[aria-label="Tests"]').findAll(".comp.fallen")).toHaveLength(2);
    expect(text).toContain("line 17");
    expect(text).not.toContain("ProductCard");
    expect(text).toContain("keep `id` as deprecated alongside `productId`");
    expect(w.find('[aria-label="Chain"]').exists()).toBe(true);
  });

  it("up to date and error states", () => {
    const up = mount(AppView, { props: { data: toAppDashboard({ app: "web", mode: "live", source: "x", upToDate: true }) }, global: { stubs } });
    expect(up.text()).toContain("Up to date");
    const err = mount(AppView, { props: { data: toAppDashboard({ app: "web", mode: "live", source: "x", upToDate: false, error: "backend unreachable" }) }, global: { stubs } });
    expect(err.text()).toContain("The check could not run. backend unreachable");
  });

  it("labels a snapshot with its age", () => {
    const old = new Date(Date.now() - 2 * 3600_000).toISOString();
    const w = mount(AppView, { props: { data: { ...blocked, mode: "snapshot", checkedAt: old } }, global: { stubs } });
    expect(w.text()).toContain("snapshot · 2 h ago");
  });
});

describe("backend view", () => {
  const apps: AppStatus[] = [
    { name: "web", url: "http://localhost:5173/__api-domino", state: "live", checkedAt: new Date().toISOString(), dashboard: blocked },
    { name: "admin", url: "http://localhost:5174/__api-domino", state: "live", dashboard: toAppDashboard({ app: "admin", mode: "live", source: "x", upToDate: true }) },
    { name: "mobile", url: "https://ci.example/mobile/__api-domino", state: "last-known", checkedAt: new Date(Date.now() - 600_000).toISOString(), dashboard: { ...blocked, app: "mobile" } },
    { name: "kiosk", url: "http://localhost:5175/__api-domino", state: "unreachable", error: "Could not reach http://localhost:5175/__api-domino/report.json" },
  ];
  const data: BackendDashboard & { canEdit: boolean } = {
    kind: "backend",
    checkedAt: new Date().toISOString(),
    spec: { ref: "url:http://localhost:3000/docs-json", status: "ok", changedAt: new Date().toISOString() },
    apps,
    canEdit: true,
  };

  it("one row per app: verdict, what breaks by name, live / last-known / unreachable", () => {
    const w = mount(BackendView, { props: { data }, global: { stubs } });
    const rows = w.findAll(".app-row");
    expect(rows).toHaveLength(4);
    expect(rows[0]!.text()).toContain("Blocked");
    expect(rows[0]!.find(".what").text()).toBe("breaks ProductDetails, CartService · might break analytics · 2 failed tests");
    expect(rows[1]!.text()).toContain("Up to date");
    expect(rows[2]!.text()).toContain("last known · 10 min ago");
    expect(rows[3]!.text()).toContain("Unreachable");
    expect(w.text()).toContain("4 apps: 2 blocked, 0 to review, 1 fine, 1 unknown");
    expect(w.find("form").exists()).toBe(true);
  });

  it("empty state explains what to add", () => {
    const w = mount(BackendView, { props: { data: { ...data, apps: [] } }, global: { stubs } });
    expect(w.text()).toContain("No apps yet");
    expect(w.text()).toContain("http://localhost:5173/__api-domino");
  });
});

describe("helpers", () => {
  it("ago and componentName", () => {
    const now = Date.parse("2026-12-04T12:00:00Z");
    expect(ago("2026-12-04T11:59:50Z", now)).toBe("just now");
    expect(ago("2026-12-04T11:40:00Z", now)).toBe("20 min ago");
    expect(ago("2026-12-02T12:00:00Z", now)).toBe("2 days ago");
    expect(componentName("src/components/ProductDetails.vue")).toBe("ProductDetails");
    expect(componentName("src/services/CartService.ts")).toBe("CartService");
  });
});
