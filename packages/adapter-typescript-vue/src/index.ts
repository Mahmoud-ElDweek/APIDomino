import { join } from "node:path";
import type { Adapter, AdapterInput, AdapterOutput, Usage } from "@api-dominoo/core";
import { astScan } from "./ast-scan.js";
import { buildChains } from "./chains.js";
import { buildImportGraph, readAliases } from "./import-graph.js";
import { parseOptions } from "./options.js";
import { loadSources } from "./sources.js";
import { generateTypes, typedCheck } from "./typed-check.js";

export { astScan, endpointKey } from "./ast-scan.js";
export { buildChains } from "./chains.js";
export { buildImportGraph, readAliases, resolveImport } from "./import-graph.js";
export { parseOptions, DEFAULT_OPTIONS, type TypescriptVueOptions } from "./options.js";
export { loadSources } from "./sources.js";
export { parseTscOutput } from "./tsc-output.js";
export { generateTypes, typedCheck, findVueTsc } from "./typed-check.js";
export { asHttpCall, shapeMatchesPath, urlShape } from "./url-shape.js";

/**
 * Merges typed-check (confirmed) and AST-scan (potential) usages.
 * A potential usage is dropped when a confirmed one exists for the same file + line + change.
 */
export function mergeUsages(confirmed: Usage[], potential: Usage[]): Usage[] {
  const key = (u: Usage) => `${u.file}:${u.line}:${u.changeId}`;
  const seen = new Set(confirmed.map(key));
  const out = [...confirmed];
  for (const u of potential) {
    if (seen.has(key(u))) continue;
    seen.add(key(u));
    out.push(u);
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** Consumer analysis for TypeScript + Vue projects. */
export const typescriptVueAdapter: Adapter = {
  name: "typescript-vue",
  async analyze(input: AdapterInput): Promise<AdapterOutput> {
    const opts = parseOptions(input.consumer.options);
    const root = input.consumer.root;
    const diagnostics: string[] = [];

    const typed = opts.typedCheck ? await typedCheck(input, opts) : { usages: [], diagnostics: [] };
    diagnostics.push(...typed.diagnostics);

    const sources = loadSources(root, opts.srcDirs, [opts.generatedTypesPath]);
    if (sources.files.size === 0) diagnostics.push(`ast-scan: no source files found in ${opts.srcDirs.join(", ")}.`);
    const scan = astScan(sources, input.changes, input.consumer.name);
    const usages = mergeUsages(typed.usages, opts.astScan ? scan.usages : []);

    const imports = buildImportGraph(sources, readAliases(root, opts.tsconfig));
    const graph = buildChains(input.consumer.name, input.changes, usages, scan.callers, imports);
    return { usages, graph, diagnostics };
  },

  /** `sync`: regenerate the consumer's openapi-typescript types from the new spec, in the real project. */
  async generate(consumer, spec) {
    const opts = parseOptions(consumer.options);
    await generateTypes(spec, join(consumer.root, opts.generatedTypesPath), "api-domino sync");
    return { generator: "openapi-typescript", files: [opts.generatedTypesPath] };
  },
};

export default typescriptVueAdapter;
