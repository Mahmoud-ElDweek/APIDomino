import { createServer, type RequestListener, type Server } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectSpecFile, detectSpecUrl, isSpecText } from "../src/spec-detect.js";

const spec = JSON.stringify({ openapi: "3.0.3", info: { title: "t", version: "1" }, paths: {} });

function listen(handler: RequestListener): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port }));
  });
}

describe("spec auto-detection", () => {
  let specServer: { server: Server; port: number };
  let otherServer: { server: Server; port: number };

  beforeAll(async () => {
    specServer = await listen((req, res) => {
      if (req.url === "/v3/api-docs") res.writeHead(200, { "Content-Type": "application/json" }).end(spec);
      else res.writeHead(404).end("not found");
    });
    // A server that answers everything with something that is not a spec.
    otherServer = await listen((_req, res) => res.writeHead(200, { "Content-Type": "text/html" }).end("<html>hello</html>"));
  });

  afterAll(() => {
    specServer.server.close();
    otherServer.server.close();
  });

  it("finds the running server that serves a spec, skipping servers that don't", async () => {
    const url = await detectSpecUrl({ ports: [otherServer.port, specServer.port], host: "127.0.0.1" });
    expect(url).toBe(`http://127.0.0.1:${specServer.port}/v3/api-docs`);
  });

  it("finds nothing when no server serves a spec", async () => {
    expect(await detectSpecUrl({ ports: [otherServer.port], host: "127.0.0.1" })).toBeUndefined();
  });

  it("finds a spec file in the folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "api-domino-detect-"));
    expect(detectSpecFile(dir)).toBeUndefined();
    mkdirSync(join(dir, "specs"));
    writeFileSync(join(dir, "specs", "openapi.yaml"), "openapi: 3.0.3\ninfo: { title: t, version: '1' }\npaths: {}\n");
    expect(detectSpecFile(dir)).toBe("specs/openapi.yaml");
    // A non-spec file with a spec-like name is ignored.
    writeFileSync(join(dir, "openapi.json"), '{"hello": 1}');
    expect(detectSpecFile(dir)).toBe("specs/openapi.yaml");
  });

  it("recognizes OpenAPI 3 and Swagger 2 documents", () => {
    expect(isSpecText(spec)).toBe(true);
    expect(isSpecText("swagger: '2.0'\ninfo: {}\n")).toBe(true);
    expect(isSpecText("<html></html>")).toBe(false);
    expect(isSpecText("{ not json")).toBe(false);
  });
});
