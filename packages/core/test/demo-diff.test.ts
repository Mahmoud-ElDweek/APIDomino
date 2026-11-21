import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OasdiffProvider } from "../src/oasdiff/provider.js";

const specs = join(import.meta.dirname, "..", "..", "..", "examples", "demo-frontend", "specs");

describe("demo specs v1 -> v2", () => {
  it("yields exactly one breaking removal of `id` and one info addition of `productId`", async () => {
    const changes = await new OasdiffProvider().diff(join(specs, "openapi.v1.yaml"), join(specs, "openapi.v2.yaml"));
    const shape = changes.map(({ severity, method, path, location, fieldPath, kind }) => ({
      severity, method, path, location, fieldPath, kind,
    }));
    expect(shape).toEqual([
      { severity: "breaking", method: "GET", path: "/products/{id}", location: "response", fieldPath: "id", kind: "removed" },
      { severity: "info", method: "GET", path: "/products/{id}", location: "response", fieldPath: "productId", kind: "added" },
    ]);
  }, 120_000);
});
