import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../src/index.js";

const demo = join(import.meta.dirname, "..", "..", "..", "examples", "demo-frontend");
type Text = { type: string; text: string };

describe("MCP server (SDK client over an in-memory transport)", () => {
  let client: Client;
  beforeAll(async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer({ cwd: demo }).connect(a);
    client = new Client({ name: "test", version: "0" });
    await client.connect(b);
  });

  it("lists both tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["analyze_api_change", "get_related_tests"]);
  });

  it("analyze_api_change returns the agent text and the JSON report", async () => {
    const res = await client.callTool({ name: "analyze_api_change", arguments: { runTests: false } });
    const [agent, json] = res.content as Text[];
    expect(res.isError).toBeFalsy();
    expect(agent!.text).toMatch(/^API Domino verdict: BLOCKED/);
    expect(agent!.text).toContain("src/services/CartService.ts:14");
    const report = JSON.parse(json!.text);
    expect(report.summary).toMatchObject({ fallen: 2, wobbling: 1, verdict: "blocked" });
  }, 300_000);

  it("get_related_tests selects without running", async () => {
    const res = await client.callTool({ name: "get_related_tests", arguments: { files: ["src/services/CartService.ts"] } });
    expect(JSON.parse((res.content as Text[])[1]!.text)).toEqual({ tests: ["tests/CartService.spec.ts"] });
  }, 300_000);

  it("returns tool errors with a doctor hint", async () => {
    const res = await client.callTool({ name: "analyze_api_change", arguments: { base: "missing.yaml" } });
    expect(res.isError).toBe(true);
    expect((res.content as Text[])[0]!.text).toMatch(/Spec file not found[\s\S]*api-domino doctor/);
  });
});
