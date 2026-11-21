import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { DirectedGraph } from "graphology";
import { Node, SyntaxKind, ts } from "ts-morph";
import type { ConsumerSources } from "./sources.js";

export type ImportGraph = DirectedGraph;

export interface PathAlias {
  /** "@/" for `"@/*": ["./src/*"]` */
  prefix: string;
  /** "src/" (relative to the consumer root) */
  target: string;
}

/** Reads simple `paths` aliases ("x/*" -> ["y/*"]) from the consumer's tsconfig. `extends` is not followed. */
export function readAliases(root: string, tsconfig: string): PathAlias[] {
  const file = join(root, tsconfig);
  if (!existsSync(file)) return [];
  const { config } = ts.readConfigFile(file, ts.sys.readFile);
  const options = (config?.compilerOptions ?? {}) as { baseUrl?: string; paths?: Record<string, string[]> };
  const base = posix.normalize((options.baseUrl ?? ".").replace(/\\/g, "/"));
  const out: PathAlias[] = [];
  for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
    const target = targets[0];
    if (!pattern.endsWith("*") || !target?.endsWith("*")) continue;
    const dir = posix.normalize(posix.join(base, target.slice(0, -1)));
    out.push({ prefix: pattern.slice(0, -1), target: dir === "." || dir === "./" ? "" : dir.replace(/^\.\//, "") });
  }
  return out;
}

const CANDIDATE_SUFFIXES = ["", ".ts", ".tsx", ".vue", ".js", ".mjs", ".jsx", "/index.ts", "/index.js", "/index.vue"];

/** Resolves a module specifier to a consumer file, or undefined for packages and unknown files. */
export function resolveImport(from: string, specifier: string, files: Set<string>, aliases: PathAlias[]): string | undefined {
  let base: string | undefined;
  if (specifier.startsWith("./") || specifier.startsWith("../")) base = posix.join(posix.dirname(from), specifier);
  else {
    const alias = aliases.find((a) => specifier.startsWith(a.prefix));
    if (alias) base = posix.join(alias.target, specifier.slice(alias.prefix.length));
  }
  if (base === undefined) return undefined;
  base = posix.normalize(base);
  const stripped = base.replace(/\.(js|mjs|cjs|jsx)$/, ""); // "./x.js" may point at x.ts
  for (const b of new Set([base, stripped])) {
    for (const suffix of CANDIDATE_SUFFIXES) if (files.has(b + suffix)) return b + suffix;
  }
  return undefined;
}

/** Builds the consumer import graph: an edge importer -> imported for every resolved import. */
export function buildImportGraph(sources: ConsumerSources, aliases: PathAlias[]): ImportGraph {
  const graph = new DirectedGraph();
  for (const file of sources.files) graph.mergeNode(file);
  for (const unit of sources.units) {
    const specifiers: string[] = [];
    for (const d of unit.sourceFile.getImportDeclarations()) specifiers.push(d.getModuleSpecifierValue());
    for (const d of unit.sourceFile.getExportDeclarations()) {
      const v = d.getModuleSpecifierValue();
      if (v) specifiers.push(v);
    }
    for (const call of unit.sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const arg = call.getArguments()[0];
      if (call.getExpression().getKind() === SyntaxKind.ImportKeyword && arg && Node.isStringLiteral(arg)) {
        specifiers.push(arg.getLiteralValue());
      }
    }
    for (const spec of specifiers) {
      const target = resolveImport(unit.file, spec, sources.files, aliases);
      if (target && target !== unit.file) graph.mergeEdge(unit.file, target);
    }
  }
  return graph;
}
