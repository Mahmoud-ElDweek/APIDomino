import type { Change } from "../model.js";
import { exec } from "../exec.js";
import { ensureOasdiff } from "./ensure.js";
import { normalizeOasdiff, type OasdiffEntry } from "./normalize.js";

/** Produces the first dominoes between two spec files. */
export interface DiffProvider {
  diff(baseSpec: string, headSpec: string): Promise<Change[]>;
}

export interface OasdiffProviderOptions {
  /** Explicit binary; otherwise `ensureOasdiff()` is used. */
  binaryPath?: string;
  /**
   * Allow `$ref`s to other files/URLs. Keep `false` for untrusted specs (e.g. dashboard uploads)
   * to prevent SSRF and local file reads.
   */
  allowExternalRefs?: boolean;
}

/** DiffProvider backed by `oasdiff changelog --format json` (powered by oasdiff, Apache-2.0). */
export class OasdiffProvider implements DiffProvider {
  constructor(private readonly options: OasdiffProviderOptions = {}) {}

  async diff(baseSpec: string, headSpec: string): Promise<Change[]> {
    const entries = await this.raw(baseSpec, headSpec);
    return normalizeOasdiff(entries);
  }

  /** Raw oasdiff JSON entries (useful for capturing fixtures). */
  async raw(baseSpec: string, headSpec: string): Promise<OasdiffEntry[]> {
    const bin = this.options.binaryPath ?? (await ensureOasdiff());
    const args = [
      "changelog",
      "--format",
      "json",
      "--lang",
      "en",
      `--allow-external-refs=${this.options.allowExternalRefs ?? true}`,
      baseSpec,
      headSpec,
    ];
    const result = await exec(bin, args);
    if (result.code !== 0) {
      throw new Error(`oasdiff failed (exit ${result.code}): ${result.stderr.trim() || result.stdout.trim()}`);
    }
    const text = result.stdout.trim();
    if (text === "" || text === "null") return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`oasdiff returned invalid JSON: ${text.slice(0, 200)}`);
    }
    if (!Array.isArray(parsed)) throw new Error("oasdiff JSON output was not an array.");
    return parsed as OasdiffEntry[];
  }
}
