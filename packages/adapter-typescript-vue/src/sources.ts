import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseSfc } from "@vue/compiler-sfc";
import { Project, type SourceFile } from "ts-morph";

const CODE_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP = new Set(["node_modules", ".git", "dist", ".nuxt", ".output", "coverage"]);

/** A template expression from a .vue file, e.g. `product.id` in `{{ product.id }}`. */
export interface TemplateExpression {
  code: string;
  /** 1-based line in the .vue file. */
  line: number;
}

/** One parseable unit: a .ts file, or one <script> block of a .vue file. */
export interface ScriptUnit {
  /** File path relative to the consumer root (forward slashes). */
  file: string;
  sourceFile: SourceFile;
  /** Add to a ts-morph line number to get the line in `file`. */
  lineOffset: number;
}

export interface ConsumerSources {
  /** All consumer files (relative, forward slashes) that take part in the graph. */
  files: Set<string>;
  units: ScriptUnit[];
  templates: Map<string, TemplateExpression[]>;
  /** Raw file text by relative path, for evidence lines. */
  text: Map<string, string>;
}

function walk(root: string, dir: string, out: string[]): void {
  const abs = join(root, dir);
  if (!existsSync(abs)) return;
  for (const name of readdirSync(abs)) {
    if (SKIP.has(name)) continue;
    const rel = dir ? `${dir}/${name}` : name;
    if (statSync(join(root, rel)).isDirectory()) walk(root, rel, out);
    else out.push(rel);
  }
}

// Vue template AST node types (from @vue/compiler-core NodeTypes).
const ELEMENT = 1;
const SIMPLE_EXPRESSION = 4;
const INTERPOLATION = 5;
const DIRECTIVE = 7;

interface TplNode {
  type: number;
  children?: TplNode[];
  props?: TplNode[];
  content?: TplNode | string;
  exp?: TplNode;
  loc: { start: { line: number }; source: string };
}

function collectTemplate(node: TplNode, out: TemplateExpression[]): void {
  if (node.type === INTERPOLATION && typeof node.content === "object" && node.content.type === SIMPLE_EXPRESSION) {
    out.push({ code: node.content.loc.source, line: node.content.loc.start.line });
  }
  if (node.type === ELEMENT) {
    for (const p of node.props ?? []) {
      if (p.type === DIRECTIVE && p.exp) out.push({ code: p.exp.loc.source, line: p.exp.loc.start.line });
    }
  }
  for (const child of node.children ?? []) collectTemplate(child, out);
}

/**
 * Loads the consumer's sources from `srcDirs`, skipping `.d.ts` files and the generated types file.
 * Uses an in-memory ts-morph project: files are parsed, never type-checked.
 */
export function loadSources(root: string, srcDirs: string[], exclude: string[] = []): ConsumerSources {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const files = new Set<string>();
  const units: ScriptUnit[] = [];
  const templates = new Map<string, TemplateExpression[]>();
  const text = new Map<string, string>();
  const excluded = new Set(exclude);

  const all: string[] = [];
  for (const dir of srcDirs) walk(root, dir.replace(/\\/g, "/").replace(/\/$/, ""), all);

  for (const rel of all) {
    if (excluded.has(rel) || rel.endsWith(".d.ts")) continue;
    const isVue = rel.endsWith(".vue");
    if (!isVue && !CODE_EXT.test(rel)) continue;
    const content = readFileSync(join(root, rel), "utf8");
    files.add(rel);
    text.set(rel, content);

    if (!isVue) {
      units.push({ file: rel, sourceFile: project.createSourceFile(`/${rel}`, content, { overwrite: true }), lineOffset: 0 });
      continue;
    }
    const { descriptor } = parseSfc(content, { filename: rel });
    [descriptor.script, descriptor.scriptSetup].forEach((block, i) => {
      if (!block) return;
      const ext = block.lang === "ts" || block.lang === "tsx" ? block.lang : "js";
      const sf = project.createSourceFile(`/${rel}.__script${i}.${ext}`, block.content, { overwrite: true });
      units.push({ file: rel, sourceFile: sf, lineOffset: block.loc.start.line - 1 });
    });
    const exprs: TemplateExpression[] = [];
    if (descriptor.template?.ast) collectTemplate(descriptor.template.ast as unknown as TplNode, exprs);
    templates.set(rel, exprs);
  }
  return { files, units, templates, text };
}
