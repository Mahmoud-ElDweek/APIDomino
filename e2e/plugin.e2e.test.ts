import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { copyConsumer, type ConsumerCopy } from "@api-dominoo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runtimeNode } from "./runtime.js";

/** Verifies the bundled plugin: MCP server over real stdio, and the PostToolUse hook script. */
const repo = join(import.meta.dirname, "..");
const plugin = join(repo, "plugin");
const demo = join(repo, "examples", "demo-frontend");
type Text = { type: string; text: string };

describe("plugin MCP server (bundled, stdio, SDK client)", () => {
  let client: Client;
  beforeAll(async () => {
    expect(existsSync(join(plugin, "dist", "mcp-server.js")), "run `pnpm build:plugin` first").toBe(true);
    client = new Client({ name: "e2e", version: "0" });
    await client.connect(
      // Through the plugin's launcher (what .mcp.json runs); it picks the local build when it exists.
      new StdioClientTransport({ command: runtimeNode, args: [join(plugin, "scripts", "mcp-server.mjs")], cwd: demo, stderr: "ignore" }),
    );
  });
  afterAll(async () => client?.close());

  it("analyze_api_change (with tests) reports the demo correctly", async () => {
    const res = await client.callTool({ name: "analyze_api_change", arguments: {} });
    const [agent, json] = res.content as Text[];
    expect(agent!.text).toMatch(/^API Domino verdict: BLOCKED/);
    const report = JSON.parse(json!.text);
    expect(report.summary).toMatchObject({ fallen: 2, wobbling: 1, verdict: "blocked" });
    expect(report.summary.failedTests).toBeGreaterThanOrEqual(2);
    expect(report.tests.selected.map((t: { file: string }) => t.file)).not.toContain("tests/ProductCard.spec.ts");
    expect(report.tests.selected.length).toBeGreaterThan(0);
  });

  it("get_related_tests returns the selected test files without running them", async () => {
    const res = await client.callTool({
      name: "get_related_tests",
      arguments: { files: ["src/components/ProductDetails.vue", "src/components/ProductCard.vue"] },
    });
    expect(JSON.parse((res.content as Text[])[1]!.text).tests).toEqual(["tests/ProductCard.spec.ts", "tests/ProductDetails.spec.ts"]);
  });
});

describe("plugin hook check-spec.mjs (simulated PostToolUse payloads)", () => {
  let project: ConsumerCopy;
  const spec = () => join(project.dir, "specs", "openapi.yaml");
  const hook = (payload: unknown) =>
    spawnSync(runtimeNode, [join(plugin, "scripts", "check-spec.mjs")], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: project.dir, CLAUDE_PLUGIN_ROOT: plugin },
    });

  beforeAll(async () => {
    // A throwaway git repo of the demo: v1 committed as specs/openapi.yaml, v2 in the working copy.
    project = await copyConsumer(demo);
    await writeFile(
      join(project.dir, "api-domino.config.yaml"),
      "spec:\n  head: specs/openapi.yaml\nconsumers:\n  - name: web\n    root: ./\n    adapter: typescript-vue\n",
    );
    await writeFile(spec(), readFileSync(join(demo, "specs", "openapi.v1.yaml")));
    const git = (...a: string[]) => spawnSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a], { cwd: project.dir });
    git("init", "-q");
    git("add", "specs/openapi.yaml", "api-domino.config.yaml");
    git("commit", "-q", "-m", "v1");
    await writeFile(spec(), readFileSync(join(demo, "specs", "openapi.v2.yaml")));
  });
  afterAll(async () => project?.dispose());

  it("exits 2 with the agent summary when the head spec is edited into a breaking change", () => {
    const res = hook({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: spec() }, cwd: project.dir });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("API Domino verdict: BLOCKED");
    expect(res.stderr).toContain("src/services/CartService.ts:14");
  });

  it("exits 0 for an unrelated file", () => {
    const res = hook({ tool_name: "Write", tool_input: { file_path: join(project.dir, "src", "main.ts") } });
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");
  });

  it("exits 0 for a YAML file that is not the head spec", () => {
    expect(hook({ tool_name: "Write", tool_input: { file_path: join(project.dir, "specs", "openapi.v1.yaml") } }).status).toBe(0);
  });

  it("exits 0 (with a note) on internal failure", () => {
    const res = spawnSync(runtimeNode, [join(plugin, "scripts", "check-spec.mjs")], { input: "not json", encoding: "utf8" });
    expect(res.status).toBe(0);
    expect(res.stderr).toMatch(/internal error.*not blocking/);
  });
});

describe("plugin packaging for the marketplace", () => {
  const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));

  it("the marketplace lists the plugin under its manifest name and source", () => {
    const market = json(join(repo, ".claude-plugin", "marketplace.json"));
    const manifest = json(join(plugin, ".claude-plugin", "plugin.json"));
    expect(market.plugins).toEqual([expect.objectContaining({ name: manifest.name, source: "./plugin" })]);
  });

  it("pins the same version as the npm packages and the plugin manifest", async () => {
    const { API_DOMINO_VERSION } = await import(pathToFileURL(join(plugin, "scripts", "version.mjs")).href);
    expect(API_DOMINO_VERSION).toBe(json(join(repo, "packages", "cli", "package.json")).version);
    expect(API_DOMINO_VERSION).toBe(json(join(repo, "packages", "mcp-server", "package.json")).version);
    expect(API_DOMINO_VERSION).toBe(json(join(plugin, ".claude-plugin", "plugin.json")).version);
  });

  it("without a local build, runs the pinned npm packages through npx (no shell)", () => {
    const bare = mkdtempSync(join(tmpdir(), "api-domino-plugin-"));
    const code = `import { programCommand } from ${JSON.stringify(pathToFileURL(join(plugin, "scripts", "run-package.mjs")).href)};
      process.stdout.write(JSON.stringify([programCommand("cli"), programCommand("mcp-server")]));`;
    const res = spawnSync(runtimeNode, ["--input-type=module", "-e", code], { encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_ROOT: bare } });
    const [cli, mcp] = JSON.parse(res.stdout);
    expect(cli.source).toBe("npm");
    expect(cli.args.slice(1)).toEqual(["--yes", "--package", "@api-dominoo/cli@0.1.0", "--", "api-domino"]);
    expect(mcp.args.slice(1)).toEqual(["--yes", "--package", "@api-dominoo/mcp-server@0.1.0", "--", "api-domino-mcp"]);
    expect(cli.args[0]).toMatch(/npx-cli.js$/);
  });
});
