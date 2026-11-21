import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OasdiffProvider } from "../src/oasdiff/provider.js";
import { normalizeOasdiff, type OasdiffEntry } from "../src/oasdiff/normalize.js";

/**
 * Integration: runs the real oasdiff binary (downloaded on first use) on the fixture specs
 * and checks that the committed fixture is still what oasdiff produces.
 */
const fixtures = join(import.meta.dirname, "fixtures");
const spec = (name: string) => join(fixtures, "specs", name);
const strip = (entries: OasdiffEntry[]) =>
  entries.map(({ id, text, level, operation, path }) => ({ id, text, level, operation, path }));

describe("OasdiffProvider (real binary)", () => {
  it("matches the committed fixture", async () => {
    const provider = new OasdiffProvider();
    const raw = await provider.raw(spec("base.yaml"), spec("head.yaml"));
    const committed = JSON.parse(readFileSync(join(fixtures, "oasdiff-changelog.fixture.json"), "utf8")) as OasdiffEntry[];
    expect(strip(raw)).toEqual(strip(committed));
    expect(await provider.diff(spec("base.yaml"), spec("head.yaml"))).toEqual(normalizeOasdiff(committed));
  }, 120_000);

  it("returns no changes for identical specs", async () => {
    expect(await new OasdiffProvider().diff(spec("base.yaml"), spec("base.yaml"))).toEqual([]);
  }, 120_000);

  it("reports a missing spec as an error", async () => {
    await expect(new OasdiffProvider().diff(spec("base.yaml"), spec("missing.yaml"))).rejects.toThrow(/oasdiff failed/);
  }, 120_000);
});
