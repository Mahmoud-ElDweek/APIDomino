import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exec, splitCommand } from "../src/exec.js";
import { isGitRef, resolveSpecRef } from "../src/spec-ref.js";

describe("resolveSpecRef", () => {
  it("resolves a relative file path", async () => {
    const r = await resolveSpecRef("fixtures/specs/base.yaml", import.meta.dirname);
    expect(r.path).toBe(join(import.meta.dirname, "fixtures", "specs", "base.yaml"));
  });

  it("rejects a missing file", async () => {
    await expect(resolveSpecRef("nope.yaml", import.meta.dirname)).rejects.toThrow(/not found/);
  });

  it("reads git:<ref>:<path> with git show", async () => {
    const repo = await mkdtemp(join(tmpdir(), "api-domino-git-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo });
    await git("init", "-q");
    await writeFile(join(repo, "openapi.yaml"), "openapi: 3.0.3\n# v1\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "v1");
    await writeFile(join(repo, "openapi.yaml"), "openapi: 3.0.3\n# v2\n");

    expect(isGitRef("git:HEAD:openapi.yaml")).toBe(true);
    const r = await resolveSpecRef("git:HEAD:openapi.yaml", repo);
    expect(await readFile(r.path, "utf8")).toContain("# v1");
    await expect(resolveSpecRef("git:HEAD:missing.yaml", repo)).rejects.toThrow(/git:HEAD:missing.yaml: the file is not in that commit/);
  });
});

describe("splitCommand", () => {
  it("splits with quotes", () => {
    expect(splitCommand(`node "my script.js" --x 'a b' plain`)).toEqual(["node", "my script.js", "--x", "a b", "plain"]);
    expect(splitCommand(`a ""`)).toEqual(["a", ""]);
    expect(() => splitCommand(`a "b`)).toThrow();
  });
});
