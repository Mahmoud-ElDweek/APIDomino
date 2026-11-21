import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractFieldPath,
  fieldLeaf,
  kindFromRuleId,
  normalizeOasdiff,
  toFieldPath,
  type OasdiffEntry,
} from "../src/oasdiff/normalize.js";

const fixture = (name: string): OasdiffEntry[] =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8")) as OasdiffEntry[];

const main = normalizeOasdiff(fixture("oasdiff-changelog.fixture.json"));
const more = normalizeOasdiff(fixture("oasdiff-changelog-more.fixture.json"));
const byRule = (changes: typeof main, ruleId: string) => {
  const c = changes.find((x) => x.ruleId === ruleId);
  if (!c) throw new Error(`fixture has no ${ruleId}`);
  return c;
};

describe("normalizeOasdiff (real oasdiff v1.39.0 output)", () => {
  it("response property removed", () => {
    expect(byRule(main, "response-required-property-removed")).toMatchObject({
      severity: "breaking",
      method: "GET",
      path: "/products/{id}",
      location: "response",
      fieldPath: "id",
      kind: "removed",
    });
  });

  it("response property added", () => {
    expect(byRule(main, "response-required-property-added")).toMatchObject({
      severity: "info",
      location: "response",
      fieldPath: "productId",
      kind: "added",
    });
    expect(byRule(more, "response-optional-property-added")).toMatchObject({ fieldPath: "displayName", kind: "added" });
  });

  it("request property became required", () => {
    expect(byRule(main, "request-property-became-required")).toMatchObject({
      severity: "breaking",
      method: "POST",
      path: "/orders",
      location: "request",
      fieldPath: "quantity",
      kind: "required-changed",
    });
  });

  it("property type changed (response and request)", () => {
    expect(byRule(main, "response-property-type-changed")).toMatchObject({
      location: "response",
      fieldPath: "orderId",
      kind: "type-changed",
    });
    expect(byRule(more, "response-property-type-changed")).toMatchObject({ fieldPath: "profile.age" });
    expect(byRule(more, "request-property-type-changed")).toMatchObject({
      location: "request",
      fieldPath: "age",
      kind: "type-changed",
    });
  });

  it("endpoint removed", () => {
    const c = byRule(main, "api-path-removed-without-deprecation");
    expect(c).toMatchObject({ severity: "breaking", method: "GET", path: "/legacy/report", location: "endpoint", kind: "removed" });
    expect(c.fieldPath).toBeUndefined();
  });

  it("parameters", () => {
    expect(byRule(more, "request-parameter-became-required")).toMatchObject({
      location: "parameter",
      fieldPath: "expand",
      kind: "required-changed",
    });
    expect(byRule(more, "request-parameter-removed")).toMatchObject({
      severity: "warning",
      location: "parameter",
      fieldPath: "x-trace",
      kind: "removed",
    });
    expect(byRule(main, "request-parameter-type-generalized")).toMatchObject({
      location: "parameter",
      fieldPath: "dryRun",
      kind: "type-changed",
    });
  });

  it("nested array path and spec-level changes", () => {
    expect(byRule(main, "response-optional-property-removed").fieldPath).toBe("items[].price");
    expect(byRule(main, "api-version-changed")).toMatchObject({ method: "", path: "", location: "endpoint", kind: "other" });
    expect(byRule(more, "request-body-became-required")).toMatchObject({ location: "request", kind: "required-changed" });
    expect(byRule(more, "request-body-became-required").fieldPath).toBeUndefined();
  });

  it("produces stable, unique ids", () => {
    const again = normalizeOasdiff(fixture("oasdiff-changelog.fixture.json"));
    expect(again.map((c) => c.id)).toEqual(main.map((c) => c.id));
    expect(new Set(main.map((c) => c.id)).size).toBe(main.length);
    const dup = fixture("oasdiff-changelog.fixture.json");
    expect(normalizeOasdiff([...dup, ...dup])).toHaveLength(main.length);
  });
});

describe("helpers", () => {
  it("toFieldPath / fieldLeaf", () => {
    expect(toFieldPath("id")).toBe("id");
    expect(toFieldPath("profile/age")).toBe("profile.age");
    expect(toFieldPath("items/items/price")).toBe("items[].price");
    expect(fieldLeaf("items[].price")).toBe("price");
    expect(fieldLeaf("profile.age")).toBe("age");
    expect(fieldLeaf("id")).toBe("id");
  });

  it("extractFieldPath returns undefined when no pattern matches", () => {
    expect(extractFieldPath("endpoint added")).toBeUndefined();
  });

  it("kindFromRuleId", () => {
    expect(kindFromRuleId("response-non-success-status-removed")).toBe("removed");
    expect(kindFromRuleId("endpoint-added")).toBe("added");
    expect(kindFromRuleId("request-parameter-type-generalized")).toBe("type-changed");
  });
});
