import { fieldLeaf, type Change, type Usage } from "@api-dominoo/core";
import { Node, SyntaxKind, type CallExpression } from "ts-morph";
import type { ConsumerSources, ScriptUnit } from "./sources.js";
import { asHttpCall, shapeMatchesPath } from "./url-shape.js";

/** "GET /products/{id}" */
export function endpointKey(method: string, path: string): string {
  return `${method} ${path}`;
}

export interface AstScanResult {
  /** Wobbling usages (confidence "potential"). */
  usages: Usage[];
  /** Files that call each changed endpoint, by endpointKey. */
  callers: Map<string, Set<string>>;
}

/** Changes the AST scan can see: fields removed or retyped in a response. */
function readableChanges(changes: Change[]): Change[] {
  return changes.filter(
    (c) => c.location === "response" && c.fieldPath && (c.kind === "removed" || c.kind === "type-changed"),
  );
}

function enclosingScope(call: CallExpression): Node {
  return call.getFirstAncestor((n) => Node.isFunctionLikeDeclaration(n) || Node.isArrowFunction(n)) ?? call.getSourceFile();
}

/** Property reads named `leaf` inside `scope`: `x.leaf`, `x["leaf"]`, `const { leaf } = x`. */
function fieldReads(scope: Node, leaf: string, exclude: CallExpression): Node[] {
  const args = exclude.getArguments();
  const inArgs = (n: Node) => args.some((a) => n.getPos() >= a.getPos() && n.getEnd() <= a.getEnd());
  const hits: Node[] = [];
  scope.forEachDescendant((n) => {
    if (Node.isPropertyAccessExpression(n) && n.getName() === leaf) hits.push(n.getNameNode());
    else if (Node.isElementAccessExpression(n)) {
      const arg = n.getArgumentExpression();
      if (arg && (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)) && arg.getLiteralValue() === leaf) {
        hits.push(arg);
      }
    } else if (Node.isBindingElement(n) && n.getParentIfKind(SyntaxKind.ObjectBindingPattern)) {
      const key = n.getPropertyNameNode()?.getText() ?? n.getNameNode().getText();
      if (key === leaf) hits.push(n);
    }
  });
  return hits.filter((n) => !inArgs(n));
}

function lineText(sources: ConsumerSources, file: string, line: number): string {
  return (sources.text.get(file)?.split(/\r?\n/)[line - 1] ?? "").trim();
}

/**
 * Strategy B: finds HTTP calls whose URL matches a changed endpoint, then property reads of
 * removed/retyped response fields in the same function (or file, for top-level code and .vue templates).
 * Heuristic, so results are Wobbling.
 */
export function astScan(sources: ConsumerSources, changes: Change[], consumer: string): AstScanResult {
  const endpoints = new Map<string, { method: string; path: string }>();
  for (const c of changes) if (c.path && c.method) endpoints.set(endpointKey(c.method, c.path), c);
  const readable = readableChanges(changes);
  const callers = new Map<string, Set<string>>();
  const usages = new Map<string, Usage>();

  const add = (change: Change, file: string, line: number, endpoint: string, leaf: string) => {
    const key = `${file}:${line}:${change.id}`;
    if (usages.has(key)) return;
    usages.set(key, {
      changeId: change.id,
      consumer,
      file,
      line,
      confidence: "potential",
      strategy: "ast-scan",
      evidence: `${lineText(sources, file, line)}  (reads \`${leaf}\` from the response of ${endpoint})`,
    });
  };

  const scanUnit = (unit: ScriptUnit) => {
    for (const call of unit.sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const http = asHttpCall(call);
      if (!http) continue;
      for (const [key, ep] of endpoints) {
        if (http.method && http.method !== ep.method) continue;
        if (!shapeMatchesPath(http.shape, ep.path)) continue;
        if (!callers.has(key)) callers.set(key, new Set());
        callers.get(key)!.add(unit.file);

        for (const change of readable.filter((c) => c.method === ep.method && c.path === ep.path)) {
          const leaf = fieldLeaf(change.fieldPath!);
          for (const hit of fieldReads(enclosingScope(call), leaf, call)) {
            add(change, unit.file, hit.getStartLineNumber() + unit.lineOffset, key, leaf);
          }
          // A .vue file that calls the endpoint may also read the field in its template.
          const tpl = sources.templates.get(unit.file) ?? [];
          const re = new RegExp(`(\\.${leaf}\\b|\\[\\s*['"]${leaf}['"]\\s*\\])`);
          for (const expr of tpl) if (re.test(expr.code)) add(change, unit.file, expr.line, key, leaf);
        }
      }
    }
  };
  sources.units.forEach(scanUnit);
  return { usages: [...usages.values()], callers };
}
