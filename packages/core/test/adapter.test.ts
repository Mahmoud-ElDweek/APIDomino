import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { externalAdapter, parseAdapterOutput, serveAdapterOverStdio, type Adapter, type AdapterInput } from "../src/adapter.js";

const input: AdapterInput = {
  protocolVersion: 1,
  consumer: { name: "web", root: tmpdir(), options: {} },
  specs: { base: "/b.yaml", head: "/h.yaml" },
  changes: [],
};

describe("adapter protocol", () => {
  it("runs an external adapter as a child process over stdin/stdout", async () => {
    const dir = await mkdtemp(join(tmpdir(), "api-domino-ext-"));
    const script = join(dir, "echo-adapter.mjs");
    await writeFile(
      script,
      `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const i=JSON.parse(s);` +
        `process.stdout.write(JSON.stringify({usages:[{changeId:"c1",consumer:i.consumer.name,file:"a.ts",line:1,` +
        `confidence:"potential",strategy:"echo",evidence:i.specs.head}],graph:{nodes:[],edges:[]},diagnostics:["hi"]}))});`,
    );
    const out = await externalAdapter("echo", ["node", script]).analyze(input);
    expect(out.usages[0]).toMatchObject({ consumer: "web", evidence: "/h.yaml" });
    expect(out.diagnostics).toEqual(["hi"]);
  });

  it("sends v1 input by default and v2 when the adapter declares it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "api-domino-ext-"));
    const script = join(dir, "version-adapter.mjs");
    await writeFile(
      script,
      `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const i=JSON.parse(s);` +
        `process.stdout.write(JSON.stringify({usages:[],graph:{nodes:[],edges:[]},diagnostics:["v"+i.protocolVersion+":"+i.changes.length]}))});`,
    );
    const v2Input: AdapterInput = {
      ...input,
      protocolVersion: 2,
      changes: [
        { id: "s", ruleId: "api-version-changed", severity: "info", method: "", path: "", location: "spec", kind: "other", message: "m" },
      ],
    };
    expect((await externalAdapter("old", ["node", script]).analyze(v2Input)).diagnostics).toEqual(["v1:0"]);
    expect((await externalAdapter("new", ["node", script], undefined, 2).analyze(v2Input)).diagnostics).toEqual(["v2:1"]);
  });

  it("reports a failing external adapter with its stderr", async () => {
    const adapter = externalAdapter("bad", ["node", "-e", "console.error('boom'); process.exit(3)"]);
    await expect(adapter.analyze(input)).rejects.toThrow(/exited with code 3: boom/);
  });

  it("validates adapter output", () => {
    expect(() => parseAdapterOutput({ usages: [{}], graph: { nodes: [], edges: [] }, diagnostics: [] })).toThrow(
      /Invalid adapter output/,
    );
  });

  it("serves a built-in adapter over stdio", async () => {
    const adapter: Adapter = {
      name: "fixed",
      analyze: async (i) => ({ usages: [], graph: { nodes: [], edges: [] }, diagnostics: [i.consumer.name] }),
    };
    let written = "";
    await serveAdapterOverStdio(adapter, Readable.from([JSON.stringify(input)]), (t) => (written += t));
    expect(JSON.parse(written)).toEqual({ usages: [], graph: { nodes: [], edges: [] }, diagnostics: ["web"] });
  });
});
