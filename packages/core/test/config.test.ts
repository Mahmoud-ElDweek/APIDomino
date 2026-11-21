import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig, findConfig, loadConfig, normalizeConfig } from "../src/config.js";

describe("config", () => {
  it("loads, validates and resolves paths against the config file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "api-domino-cfg-"));
    await writeFile(
      join(dir, "api-domino.config.yaml"),
      [
        "spec:",
        "  base: git:main:specs/openapi.yaml",
        "  head: specs/openapi.yaml",
        "consumers:",
        "  - name: web",
        "    root: ./app",
        "    adapter: typescript-vue",
        "    options:",
        "      generatedTypesPath: src/api/schema.d.ts",
        "  - name: ext",
        "    root: ./ext",
        "    command: node my-adapter.mjs --fast",
        "    tests:",
        "      enabled: false",
        "tests:",
        "  command: vitest",
        "failOn: review-required",
      ].join("\n"),
    );
    await mkdir(join(dir, "app", "src"), { recursive: true });
    expect(findConfig(join(dir, "app", "src"))).toBe(join(dir, "api-domino.config.yaml"));

    const cfg = loadConfig(join(dir, "api-domino.config.yaml"));
    expect(cfg.spec).toEqual({ base: "git:main:specs/openapi.yaml", head: "specs/openapi.yaml" });
    expect(cfg.consumers[0]).toMatchObject({ name: "web", root: join(dir, "app"), adapter: "typescript-vue" });
    expect(cfg.consumers[1]!.command).toEqual(["node", "my-adapter.mjs", "--fast"]);
    expect(cfg.consumers[1]!.tests).toEqual({ command: "vitest", enabled: false });
    expect(cfg.failOn).toBe("review-required");
    expect(cfg.dir).toBe(dir);
  });

  it("rejects invalid configs with a readable message", () => {
    expect(() => normalizeConfig({ consumers: [] }, "/")).toThrow(/must NOT have fewer than 1 items/);
    expect(() => normalizeConfig({ consumers: [{ name: "a", root: "." }] }, "/")).toThrow(/Invalid/);
    expect(() => normalizeConfig({ consumers: [{ name: "a", root: ".", adapter: "x" }], failOn: "always" }, "/")).toThrow(/failOn/);
    expect(() =>
      normalizeConfig({ consumers: [{ name: "a", root: ".", adapter: "x" }, { name: "a", root: ".", adapter: "x" }] }, "/"),
    ).toThrow(/Duplicate/);
  });

  it("has a default single-consumer config", () => {
    const cfg = defaultConfig(tmpdir());
    expect(cfg.consumers).toHaveLength(1);
    expect(cfg).toMatchObject({ failOn: "blocked", tests: { command: "vitest", enabled: true } });
  });
});
