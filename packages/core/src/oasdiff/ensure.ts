import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { extract } from "tar";
import { proxyFetch } from "../sources/http.js";

/** Pinned oasdiff version (latest stable at build time). Bump deliberately. */
export const OASDIFF_VERSION = "1.39.0";

const RELEASE_BASE = `https://github.com/oasdiff/oasdiff/releases/download/v${OASDIFF_VERSION}`;

export interface EnsureOasdiffOptions {
  /** Override the cache root (defaults to the user cache dir + "/api-domino"). */
  cacheRoot?: string;
  /** Where to print the one-line download notice. Defaults to stderr. */
  log?: (line: string) => void;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
}

/** Name of the release asset for an OS/arch pair, matching oasdiff's real GitHub release assets. */
export function oasdiffAssetName(platform: NodeJS.Platform, arch: string, version = OASDIFF_VERSION): string {
  if (platform === "darwin") return `oasdiff_${version}_darwin_all.tar.gz`;
  const os = platform === "win32" ? "windows" : platform === "linux" ? "linux" : undefined;
  const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : undefined;
  if (!os || !cpu) {
    throw new Error(
      `No oasdiff release asset for ${platform}/${arch}. Install oasdiff manually and set API_DOMINO_OASDIFF_PATH.`,
    );
  }
  return `oasdiff_${version}_${os}_${cpu}.tar.gz`;
}

/** Per-user cache root (override with API_DOMINO_CACHE_DIR): XDG on Linux, ~/Library/Caches on macOS, %LOCALAPPDATA% on Windows. */
export function userCacheDir(): string {
  if (process.env.API_DOMINO_CACHE_DIR) return process.env.API_DOMINO_CACHE_DIR;
  if (process.env.XDG_CACHE_HOME) return join(process.env.XDG_CACHE_HOME, "api-domino");
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
    return join(base, "api-domino", "cache");
  }
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "api-domino");
  return join(homedir(), ".cache", "api-domino");
}

/** Parses a goreleaser `checksums.txt` ("<sha256>  <file>" per line). */
export function parseChecksums(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m) map.set(m[2]!.trim(), m[1]!.toLowerCase());
  }
  return map;
}

function binaryName(): string {
  return process.platform === "win32" ? "oasdiff.exe" : "oasdiff";
}

/**
 * Locates or installs the oasdiff binary and returns its absolute path.
 * Order: API_DOMINO_OASDIFF_PATH -> cached binary -> download (checksum verified).
 */
export async function ensureOasdiff(options: EnsureOasdiffOptions = {}): Promise<string> {
  const fromEnv = process.env.API_DOMINO_OASDIFF_PATH;
  if (fromEnv) {
    if (!existsSync(fromEnv)) throw new Error(`API_DOMINO_OASDIFF_PATH points to a missing file: ${fromEnv}`);
    return fromEnv;
  }

  const dir = join(options.cacheRoot ?? userCacheDir(), `oasdiff-${OASDIFF_VERSION}`);
  const bin = join(dir, binaryName());
  if (existsSync(bin)) return bin;

  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  // Proxy-aware (HTTPS_PROXY / NO_PROXY), like spec fetches.
  const doFetch = options.fetchImpl ?? proxyFetch;
  const asset = oasdiffAssetName(process.platform, process.arch);
  log(`Downloading oasdiff v${OASDIFF_VERSION} (one-time setup)...`);

  const sumsRes = await doFetch(`${RELEASE_BASE}/checksums.txt`);
  if (!sumsRes.ok) throw new Error(`Could not download oasdiff checksums (HTTP ${sumsRes.status}).`);
  const expected = parseChecksums(await sumsRes.text()).get(asset);
  if (!expected) throw new Error(`oasdiff checksums.txt has no entry for ${asset}.`);

  const res = await doFetch(`${RELEASE_BASE}/${asset}`);
  if (!res.ok) throw new Error(`Could not download ${asset} (HTTP ${res.status}).`);
  const archive = Buffer.from(await res.arrayBuffer());
  const actual = createHash("sha256").update(archive).digest("hex");
  if (actual !== expected) {
    throw new Error(`Checksum mismatch for ${asset}: expected ${expected}, got ${actual}. Refusing to install.`);
  }

  // Extract into a temp dir, then move the binary into the cache atomically.
  const work = await mkdtemp(join(tmpdir(), "api-domino-oasdiff-"));
  try {
    const archivePath = join(work, asset);
    await writeFile(archivePath, archive);
    await extract({ file: archivePath, cwd: work });
    const extracted = join(work, binaryName());
    if (!existsSync(extracted)) throw new Error(`${asset} did not contain ${binaryName()}.`);
    await mkdir(dir, { recursive: true });
    if (process.platform !== "win32") await chmod(extracted, 0o755);
    await rename(extracted, bin).catch(async () => {
      // Cross-device rename: fall back to copy.
      await writeFile(bin, await readFile(extracted));
      if (process.platform !== "win32") await chmod(bin, 0o755);
    });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return bin;
}
