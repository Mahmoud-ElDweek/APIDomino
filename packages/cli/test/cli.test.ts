import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/index.js";

const demo = join(import.meta.dirname, "..", "..", "..", "examples", "demo-frontend");

function capture(cwd = demo): Io & { out: string; err: string } {
  const io = { out: "", err: "", cwd, stdout: (t: string) => void (io.out += t), stderr: (t: string) => void (io.err += t) };
  return io;
}

describe("api-domino CLI", () => {
  it("prints help; no command is a usage error", async () => {
    const io = capture();
    expect(await main(["--help"], io)).toBe(0);
    expect(io.out).toContain("api-domino analyze");
    expect(await main([], capture())).toBe(2);
  });

  it("returns 2 for tool errors with a doctor hint", async () => {
    const io = capture();
    expect(await main(["analyze", "--format", "pdf"], io)).toBe(2);
    expect(io.err).toMatch(/--format must be json, md, agent or html[\s\S]*api-domino doctor/);
    expect(await main(["adapter", "cobol"], capture())).toBe(2);
    expect(await main(["frobnicate"], capture())).toBe(2);
  });

  it("doctor checks the demo setup", async () => {
    const io = capture();
    const code = await main(["doctor"], io);
    expect(io.out).toContain("[ok]      config:");
    expect(io.out).toContain('consumer "web": vitest found');
    expect(io.out).toMatch(/spec\.head: specs\/openapi\.v2\.yaml/);
    expect(code).toBe(io.out.includes("[missing]") ? 1 : 0);
  });

  it("an invalid spec is a tool error (exit 2), not a breaking change", async () => {
    const io = capture();
    const invalid = join(import.meta.dirname, "..", "..", "core", "test", "fixtures", "specs", "loader", "invalid.yaml");
    expect(await main(["analyze", "--base", "specs/openapi.v1.yaml", "--head", invalid, "--format", "json", "--quiet"], io)).toBe(2);
    expect(io.out).toBe("");
    expect(io.err).toMatch(/head spec .*invalid\.yaml is not valid YAML\/JSON: line 11, column \d+/);
  });

  it("analyze on identical specs is safe and exits 0", async () => {
    const io = capture();
    const code = await main(["analyze", "--base", "specs/openapi.v1.yaml", "--head", "specs/openapi.v1.yaml", "--format", "json", "--quiet"], io);
    expect(code).toBe(0);
    expect(JSON.parse(io.out).summary.verdict).toBe("safe");
  }, 120_000);
});
