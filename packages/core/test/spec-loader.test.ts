import { readFileSync } from "node:fs";
import { cp, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { normalizeConfig } from "../src/config.js";
import { exec } from "../src/exec.js";
import { OasdiffProvider } from "../src/oasdiff/provider.js";
import { SpecError, loadSpec } from "../src/spec-loader.js";
import { resolveSpecRef } from "../src/spec-ref.js";

const dir = join(import.meta.dirname, "fixtures", "specs", "loader");
const spec = (f: string) => join(dir, f);
const demoSpecs = join(import.meta.dirname, "..", "..", "..", "examples", "demo-frontend", "specs");
const noAdapterConfig = normalizeConfig(
  { consumers: [{ name: "none", root: ".", adapter: "noop" }], tests: { enabled: false } },
  import.meta.dirname,
);
const noop = { noop: { name: "noop", analyze: async () => ({ usages: [], graph: { nodes: [], edges: [] }, diagnostics: [] }) } };
const shape = (cs: { severity: string; ruleId: string; fieldPath?: string }[]) => cs.map((c) => `${c.severity} ${c.ruleId} ${c.fieldPath ?? ""}`.trim());

describe("SpecLoader: invalid input is a tool error, never a change", () => {
  it("invalid YAML: file, line and column", async () => {
    const err = await loadSpec(spec("invalid.yaml"), { label: "head", display: "specs/openapi.yaml" }).catch((e) => e);
    expect(err).toBeInstanceOf(SpecError);
    expect(err.message).toMatch(/^head spec specs\/openapi\.yaml is not valid YAML\/JSON: line 11, column \d+: /);
  });

  it("half-written spec: structural errors with JSON pointers and lines", async () => {
    const err = await loadSpec(spec("half.yaml"), { label: "head" }).catch((e) => e);
    expect(err).toBeInstanceOf(SpecError);
    expect(err.message).toContain("is not a valid OpenAPI document (is it half-written?)");
    expect(err.message).toContain("#/info (line 2): The field `version` must be present on this level.");
    expect(err.message).toContain("#/paths/~1products~1{id}/get");
  });

  it("oasdiff alone would report the half-written head as a breaking removal; analyze() refuses instead", async () => {
    const raw = await new OasdiffProvider().diff(join(demoSpecs, "openapi.v1.yaml"), spec("half.yaml"));
    expect(raw.some((c) => c.severity === "breaking")).toBe(true); // the false alarm the loader prevents
    await expect(
      analyze({ config: noAdapterConfig, base: join(demoSpecs, "openapi.v1.yaml"), head: spec("half.yaml"), adapters: noop }),
    ).rejects.toBeInstanceOf(SpecError);
  }, 60_000);

  it("empty files, non-OpenAPI files and unknown versions", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "api-domino-loader-"));
    await writeFile(join(tmp, "empty.yaml"), "  \n");
    await writeFile(join(tmp, "other.yaml"), "name: not a spec\n");
    await writeFile(join(tmp, "v4.yaml"), "openapi: 4.0.0\ninfo: { title: x, version: '1' }\npaths: {}\n");
    await expect(loadSpec(join(tmp, "empty.yaml"), { label: "base" })).rejects.toThrow(/is empty/);
    await expect(loadSpec(join(tmp, "other.yaml"), { label: "base" })).rejects.toThrow(/has no "openapi"/);
    await expect(loadSpec(join(tmp, "v4.yaml"), { label: "base" })).rejects.toThrow(/unsupported OpenAPI version "4.0.0"/);
  });
});

describe("SpecLoader: Swagger 2.0", () => {
  it("oasdiff alone misses the change in Swagger 2.0 specs", async () => {
    expect(await new OasdiffProvider().diff(spec("swagger2-v1.yaml"), spec("swagger2-v2.yaml"))).toEqual([]);
  }, 60_000);

  it("converts to OpenAPI 3 with swagger2openapi (same output as the real tool) and notes it", async () => {
    const loaded = await loadSpec(spec("swagger2-v1.yaml"), { label: "base" });
    expect(loaded.version).toBe("2.0");
    expect(JSON.parse(readFileSync(loaded.path, "utf8"))).toEqual(
      JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "swagger2openapi-v1.fixture.json"), "utf8")),
    );
    expect(loaded.notes).toEqual(["base spec: converted Swagger 2.0 to OpenAPI 3.0.0 with swagger2openapi before diffing."]);
  });

  it("analyze() finds the breaking change after conversion", async () => {
    const { report } = await analyze({ config: noAdapterConfig, base: spec("swagger2-v1.yaml"), head: spec("swagger2-v2.yaml"), adapters: noop });
    expect(shape(report.changes)).toEqual(["breaking response-required-property-removed id", "info response-required-property-added productId"]);
    expect(report.diagnostics.filter((d) => d.includes("converted Swagger 2.0"))).toHaveLength(2);
  }, 60_000);
});

describe("SpecLoader: multi-file specs", () => {
  it("bundles external $refs into one document", async () => {
    const loaded = await loadSpec(spec("multi-v1/openapi.yaml"), { label: "head" });
    const doc = JSON.parse(readFileSync(loaded.path, "utf8"));
    expect(JSON.stringify(doc)).not.toMatch(/"\$ref":"\.\//);
    expect(doc.components.schemas.product.properties.id).toEqual({ type: "integer" });
    expect(loaded.notes[0]).toMatch(/bundled 2 external file\(s\)/);
  });

  it("refuses external refs when they are not allowed (dashboard uploads)", async () => {
    await expect(loadSpec(spec("multi-v1/openapi.yaml"), { label: "base", allowExternalRefs: false })).rejects.toThrow(
      /external \$refs \(\.\/schemas\/product\.yaml\)/,
    );
  });

  it("works for a git base: referenced files are extracted from the same commit", async () => {
    const repo = await mkdtemp(join(tmpdir(), "api-domino-multi-git-"));
    const git = (...a: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: repo });
    await git("init", "-q");
    await cp(join(dir, "multi-v1"), join(repo, "api"), { recursive: true });
    await git("add", ".");
    await git("commit", "-q", "-m", "v1");
    await cp(join(dir, "multi-v2"), join(repo, "api"), { recursive: true, force: true });

    const base = await resolveSpecRef("git:HEAD:api/openapi.yaml", repo);
    expect(readFileSync(join(base.path, "..", "schemas", "product.yaml"), "utf8")).toContain("required: [id, name, price]");
    const relative = await resolveSpecRef("git:HEAD:./api/openapi.yaml", repo);
    expect(readFileSync(join(relative.path, "..", "schemas", "money.yaml"), "utf8")).toContain("type: number");

    const { report } = await analyze({ config: noAdapterConfig, base: "git:HEAD:api/openapi.yaml", head: "api/openapi.yaml", cwd: repo, adapters: noop });
    expect(shape(report.changes)).toEqual(["breaking response-required-property-removed id", "info response-required-property-added productId"]);
  }, 60_000);
});

describe("SpecLoader: OpenAPI 3.1", () => {
  it("loads 3.1 as-is and oasdiff detects the change", async () => {
    const loaded = await loadSpec(spec("openapi31-v1.yaml"), { label: "base" });
    expect(loaded).toEqual({ path: spec("openapi31-v1.yaml"), version: "3.1", notes: [] });
    const { report } = await analyze({ config: noAdapterConfig, base: spec("openapi31-v1.yaml"), head: spec("openapi31-v2.yaml"), adapters: noop });
    expect(shape(report.changes)).toEqual(["breaking response-required-property-removed id", "info response-required-property-added productId"]);
    expect(report.diagnostics).toEqual([]);
  }, 60_000);

  it("notes a 3.0 base compared with a 3.1 head", async () => {
    const { report } = await analyze({ config: noAdapterConfig, base: join(demoSpecs, "openapi.v1.yaml"), head: spec("openapi31-v1.yaml"), adapters: noop });
    expect(report.diagnostics).toContain(
      "base spec is OpenAPI 3.0 and head is OpenAPI 3.1: differences caused only by the version change may be reported.",
    );
  }, 60_000);
});
