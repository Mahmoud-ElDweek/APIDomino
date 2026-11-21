import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create } from "tar";
import { writeFile, mkdir } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { OASDIFF_VERSION, ensureOasdiff, oasdiffAssetName, parseChecksums } from "../src/oasdiff/ensure.js";

describe("oasdiffAssetName (names taken from the real v1.39.0 release)", () => {
  it("maps OS/arch to the release asset", () => {
    expect(oasdiffAssetName("linux", "x64", "1.39.0")).toBe("oasdiff_1.39.0_linux_amd64.tar.gz");
    expect(oasdiffAssetName("linux", "arm64", "1.39.0")).toBe("oasdiff_1.39.0_linux_arm64.tar.gz");
    expect(oasdiffAssetName("win32", "x64", "1.39.0")).toBe("oasdiff_1.39.0_windows_amd64.tar.gz");
    expect(oasdiffAssetName("win32", "arm64", "1.39.0")).toBe("oasdiff_1.39.0_windows_arm64.tar.gz");
    expect(oasdiffAssetName("darwin", "arm64", "1.39.0")).toBe("oasdiff_1.39.0_darwin_all.tar.gz");
    expect(() => oasdiffAssetName("linux", "ia32")).toThrow(/API_DOMINO_OASDIFF_PATH/);
  });
});

describe("parseChecksums", () => {
  it("parses goreleaser checksums.txt", () => {
    const text = [
      "fe88d9950324d3b0ebeaf8e0d3a210b64cb099a0f55fce5ee5a22b276df0eac4  oasdiff_1.39.0_darwin_all.tar.gz",
      "956a73df88e03efdf3fcc5f327446cc176fefe4adcea1978b0fef464a1ee8901  oasdiff_1.39.0_windows_amd64.tar.gz",
      "",
    ].join("\n");
    const map = parseChecksums(text);
    expect(map.get("oasdiff_1.39.0_windows_amd64.tar.gz")).toBe(
      "956a73df88e03efdf3fcc5f327446cc176fefe4adcea1978b0fef464a1ee8901",
    );
    expect(map.size).toBe(2);
  });
});

describe("ensureOasdiff", () => {
  const savedEnv = process.env.API_DOMINO_OASDIFF_PATH;
  afterEach(() => {
    if (savedEnv === undefined) delete process.env.API_DOMINO_OASDIFF_PATH;
    else process.env.API_DOMINO_OASDIFF_PATH = savedEnv;
  });

  async function fakeRelease(tamper = false) {
    const work = await mkdtemp(join(tmpdir(), "api-domino-test-"));
    const src = join(work, "src");
    await mkdir(src);
    const binName = process.platform === "win32" ? "oasdiff.exe" : "oasdiff";
    await writeFile(join(src, binName), "fake-binary");
    const archivePath = join(work, "a.tar.gz");
    await create({ gzip: true, file: archivePath, cwd: src }, [binName]);
    const archive = await readFile(archivePath);
    const asset = oasdiffAssetName(process.platform, process.arch);
    const sum = createHash("sha256").update(tamper ? Buffer.from("other") : archive).digest("hex");
    const requested: string[] = [];
    const fetchImpl = (async (url: string) => {
      requested.push(url);
      if (url.endsWith("checksums.txt")) return new Response(`${sum}  ${asset}\n`);
      if (url.endsWith(asset)) return new Response(archive);
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    return { work, fetchImpl, requested, binName };
  }

  it("uses API_DOMINO_OASDIFF_PATH first", async () => {
    process.env.API_DOMINO_OASDIFF_PATH = import.meta.filename;
    expect(await ensureOasdiff({ cacheRoot: "/nonexistent" })).toBe(import.meta.filename);
  });

  it("downloads, verifies the checksum, caches, then reuses the cache", async () => {
    delete process.env.API_DOMINO_OASDIFF_PATH;
    const { work, fetchImpl, requested, binName } = await fakeRelease();
    const lines: string[] = [];
    const bin = await ensureOasdiff({ cacheRoot: work, fetchImpl, log: (l) => lines.push(l) });
    expect(bin).toBe(join(work, `oasdiff-${OASDIFF_VERSION}`, binName));
    expect(existsSync(bin)).toBe(true);
    expect(lines).toEqual([`Downloading oasdiff v${OASDIFF_VERSION} (one-time setup)...`]);
    expect(requested[0]).toContain(`/releases/download/v${OASDIFF_VERSION}/checksums.txt`);

    const again = await ensureOasdiff({ cacheRoot: work, fetchImpl, log: (l) => lines.push(l) });
    expect(again).toBe(bin);
    expect(lines).toHaveLength(1);
  });

  it("refuses a download whose checksum does not match", async () => {
    delete process.env.API_DOMINO_OASDIFF_PATH;
    const { work, fetchImpl } = await fakeRelease(true);
    await expect(ensureOasdiff({ cacheRoot: work, fetchImpl, log: () => {} })).rejects.toThrow(/Checksum mismatch/);
  });
});
