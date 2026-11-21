import { describe, expect, it } from "vitest";
import { MIN_NODE_VERSION, isSupportedNode, nodeVersionError } from "../src/node-version.js";

describe("runtime Node.js floor", () => {
  it("is 20.19.0", () => expect(MIN_NODE_VERSION).toBe("20.19.0"));

  it("accepts 20.19+ and rejects older versions", () => {
    expect(["20.19.0", "v20.19.5", "20.20.0", "22.12.0", "22.17.0", "24.0.0", "26.1.0"].map((v) => isSupportedNode(v))).toEqual(
      Array(7).fill(true),
    );
    expect(["20.18.3", "v20.0.0", "18.20.4", "16.0.0"].map((v) => isSupportedNode(v))).toEqual(Array(4).fill(false));
  });

  it("explains how to fix it", () => {
    expect(nodeVersionError("18.20.4")).toBe(
      "API Domino needs Node.js 20.19.0 or newer; this is 18.20.4. Install a current LTS from https://nodejs.org.",
    );
  });
});
