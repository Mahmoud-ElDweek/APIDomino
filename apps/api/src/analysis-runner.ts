import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OasdiffProvider,
  analyze,
  compileCheckAdapter,
  defaultConfig,
  normalizeConfig,
  type AnalyzeResult,
  type ApiDominoConfig,
} from "@api-dominoo/core";
import { typescriptVueAdapter } from "@api-dominoo/adapter-typescript-vue";
import { parse } from "yaml";
import { assertSafeSpec } from "./spec-safety.js";

export interface RunAnalysisInput {
  /** Absolute consumer root on this server. */
  rootPath: string;
  /** api-domino.config.yaml content; null = one typescript-vue consumer at rootPath. */
  configYaml: string | null;
  baseSpec: string;
  headSpec: string;
  baseName: string;
  headName: string;
  runTests: boolean;
}

/** Parses a project's config the same way the CLI does, with paths relative to the project root. */
export function projectConfig(rootPath: string, configYaml: string | null): ApiDominoConfig {
  return configYaml ? normalizeConfig(parse(configYaml), rootPath) : defaultConfig(rootPath);
}

/** Runs core.analyze() on uploaded spec text. The worker and the tests both use this. */
export async function runAnalysis(input: RunAnalysisInput): Promise<AnalyzeResult> {
  assertSafeSpec(input.baseSpec, "base spec");
  assertSafeSpec(input.headSpec, "head spec");
  const dir = await mkdtemp(join(tmpdir(), "api-domino-upload-"));
  try {
    const base = join(dir, "base.yaml");
    const head = join(dir, "head.yaml");
    await writeFile(base, input.baseSpec, "utf8");
    await writeFile(head, input.headSpec, "utf8");
    const result = await analyze({
      config: projectConfig(input.rootPath, input.configYaml),
      base,
      head,
      cwd: dir,
      adapters: { "typescript-vue": typescriptVueAdapter, "compile-check": compileCheckAdapter },
      runTests: input.runTests,
      // Uploads are untrusted: no file or URL $refs, in the loader and in oasdiff.
      allowExternalRefs: false,
      diffProvider: new OasdiffProvider({ allowExternalRefs: false }),
    });
    result.report.base = `upload:${input.baseName}`;
    result.report.head = `upload:${input.headName}`;
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
