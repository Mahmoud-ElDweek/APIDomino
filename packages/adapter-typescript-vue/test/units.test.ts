import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Project, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";
import { mergeUsages, parseOptions, parseTscOutput, resolveImport, shapeMatchesPath, urlShape, asHttpCall } from "../src/index.js";

const fixtures = join(import.meta.dirname, "fixtures");

describe("parseTscOutput (real vue-tsc output)", () => {
  it("parses the demo v2 errors", () => {
    const errors = parseTscOutput(readFileSync(join(fixtures, "vue-tsc-v2.fixture.txt"), "utf8"), "/tmp/x");
    expect(errors.map((e) => `${e.file}:${e.line}:${e.code}`)).toEqual([
      "src/components/ProductDetails.vue:17:TS2339",
      "src/services/CartService.ts:14:TS2339",
      "src/services/CartService.ts:19:TS2339",
      "src/services/CartService.ts:20:TS2339",
    ]);
    expect(errors[0]!.message).toBe("Property 'id' does not exist on type '{ productId: number; name: string; price: number; }'.");
  });

  it("handles CRLF output and other error codes", () => {
    const text = readFileSync(join(fixtures, "vue-tsc-multiline.fixture.txt"), "utf8");
    expect(text).toContain("\r\n");
    const errors = parseTscOutput(text, "/tmp/x");
    expect(errors.map((e) => e.code)).toEqual(["TS2322", "TS2353"]);
    expect(errors[1]!.message).toContain("'id' does not exist in type 'Product'");
  });

  it("appends indented elaboration lines and relativizes absolute paths", () => {
    const cwd = process.platform === "win32" ? "C:\\work\\app" : "/work/app";
    const file = process.platform === "win32" ? "C:\\work\\app\\src\\a.ts" : "/work/app/src/a.ts";
    const errors = parseTscOutput(`${file}(3,5): error TS2322: Type 'A' is not assignable to type 'B'.\n  Types of property 'id' are incompatible.\n`, cwd);
    expect(errors).toEqual([
      { file: "src/a.ts", line: 3, column: 5, code: "TS2322", message: "Type 'A' is not assignable to type 'B'. Types of property 'id' are incompatible." },
    ]);
  });
});

function firstCall(code: string) {
  const sf = new Project({ useInMemoryFileSystem: true }).createSourceFile("/a.ts", code);
  return sf.getFirstDescendantByKindOrThrow(SyntaxKind.CallExpression);
}

describe("URL shapes", () => {
  const matches = (code: string, path = "/products/{id}") => {
    const http = asHttpCall(firstCall(code));
    return http ? shapeMatchesPath(http.shape, path) : false;
  };

  it("matches the common ways of writing an endpoint URL", () => {
    expect(matches(`client.GET("/products/{id}", {})`)).toBe(true);
    expect(matches(`axios.get('/products/' + id)`)).toBe(true);
    expect(matches("axios.get(`/products/${id}`)")).toBe(true);
    expect(matches("fetch(`${base}/products/${id}?expand=1`)")).toBe(true);
    expect(matches(`fetch("https://api.example.com/products/42")`)).toBe(true);
    expect(matches(`$fetch("/products/" + (id))`)).toBe(true);
  });

  it("rejects other endpoints and non-URL strings", () => {
    expect(matches("axios.get(`/products/${id}/reviews`)")).toBe(false);
    expect(matches(`axios.get('/products')`)).toBe(false);
    expect(matches(`map.get('id')`)).toBe(false);
    expect(matches(`console.log('/products/' + id)`)).toBe(false);
  });

  it("reads the HTTP method", () => {
    expect(asHttpCall(firstCall(`axios.post('/x/' + id)`))?.method).toBe("POST");
    expect(asHttpCall(firstCall(`fetch('/x/1', { method: 'DELETE' })`))?.method).toBe("DELETE");
    expect(asHttpCall(firstCall(`fetch('/x/1', { method: m })`))?.method).toBeUndefined();
    expect(urlShape(firstCall(`f('/a/' + b + '/c')`).getArguments()[0]!)).toEqual([{ lit: "/a/" }, { dyn: true }, { lit: "/c" }]);
  });
});

describe("resolveImport", () => {
  const files = new Set(["src/api/products.ts", "src/components/X.vue", "src/lib/index.ts"]);
  it("resolves relative, extensionless, .js, .vue, index and alias imports", () => {
    expect(resolveImport("src/stores/a.ts", "../api/products", files, [])).toBe("src/api/products.ts");
    expect(resolveImport("src/stores/a.ts", "../api/products.js", files, [])).toBe("src/api/products.ts");
    expect(resolveImport("src/App.vue", "./components/X.vue", files, [])).toBe("src/components/X.vue");
    expect(resolveImport("src/App.vue", "./lib", files, [])).toBe("src/lib/index.ts");
    expect(resolveImport("src/App.vue", "@/api/products", files, [{ prefix: "@/", target: "src/" }])).toBe("src/api/products.ts");
    expect(resolveImport("src/App.vue", "vue", files, [])).toBeUndefined();
  });
});

describe("options and merging", () => {
  it("parses and validates options", () => {
    expect(parseOptions({ generatedTypesPath: "src\\api\\types.d.ts" }).generatedTypesPath).toBe("src/api/types.d.ts");
    expect(() => parseOptions({ typedCheck: "yes" })).toThrow(/boolean/);
  });

  it("confirmed wins over potential for the same file + line + change", () => {
    const u = (confidence: "confirmed" | "potential", line: number) => ({
      changeId: "c", consumer: "w", file: "a.ts", line, confidence, strategy: "s", evidence: "e",
    });
    expect(mergeUsages([u("confirmed", 3)], [u("potential", 3), u("potential", 4)]).map((x) => `${x.line}:${x.confidence}`)).toEqual([
      "3:confirmed",
      "4:potential",
    ]);
  });
});
