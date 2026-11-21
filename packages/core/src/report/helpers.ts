import type { Change, Graph, GraphNode, Report, Usage } from "../model.js";
import { fieldLeaf } from "../oasdiff/normalize.js";

/**
 * Every chain (endpoint -> ... -> affected file) in the graph, as lists of nodes.
 * Walks edges backwards from each fallen/wobbling file to an endpoint (shortest path, BFS).
 */
export function chainsOf(graph: Graph): GraphNode[][] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (!incoming.has(e.to)) incoming.set(e.to, []);
    incoming.get(e.to)!.push(e.from);
  }
  const chains: GraphNode[][] = [];
  for (const target of graph.nodes) {
    if (target.kind !== "file" || (target.status !== "fallen" && target.status !== "wobbling")) continue;
    const prev = new Map<string, string | null>([[target.id, null]]);
    const queue = [target.id];
    let found: string | undefined;
    while (queue.length && !found) {
      const id = queue.shift()!;
      for (const from of incoming.get(id) ?? []) {
        if (prev.has(from)) continue;
        prev.set(from, id);
        if (byId.get(from)?.kind === "endpoint") {
          found = from;
          break;
        }
        queue.push(from);
      }
    }
    if (!found) continue;
    const chain: GraphNode[] = [];
    for (let id: string | null | undefined = found; id; id = prev.get(id)) chain.push(byId.get(id)!);
    chains.push(chain);
  }
  return chains;
}

export interface RenameHint {
  removed: Change;
  added: Change;
}

/**
 * oasdiff reports a rename as "removed" + "added". When an endpoint/location has exactly one removed
 * field and one added field under the same parent, it looks like a rename. A hint, not an analysis.
 */
export function renameHints(changes: Change[]): RenameHint[] {
  const parent = (p: string) => p.slice(0, Math.max(0, p.length - fieldLeaf(p).length)).replace(/\.$/, "");
  const groups = new Map<string, { removed: Change[]; added: Change[] }>();
  for (const c of changes) {
    if (!c.fieldPath || (c.kind !== "removed" && c.kind !== "added")) continue;
    const key = `${c.method} ${c.path} ${c.location} ${parent(c.fieldPath)}`;
    if (!groups.has(key)) groups.set(key, { removed: [], added: [] });
    groups.get(key)![c.kind].push(c);
  }
  const hints: RenameHint[] = [];
  for (const g of groups.values()) {
    if (g.removed.length === 1 && g.added.length === 1) hints.push({ removed: g.removed[0]!, added: g.added[0]! });
  }
  return hints;
}

export function endpointLabel(c: Change): string {
  return c.path ? `${c.method} ${c.path}` : "(spec)";
}

/** Distinct affected files for a set of usages, "consumer:file" when there are several consumers. */
export function affectedFiles(usages: Usage[], multiConsumer: boolean): string[] {
  return [...new Set(usages.map((u) => (multiConsumer ? `${u.consumer}:${u.file}` : u.file)))].sort();
}

/** Plain-language fix direction for agents and PR comments. */
export function suggestion(report: Report): string | undefined {
  const blocking = report.changes.filter((c) => c.severity !== "info");
  if (blocking.length === 0 && report.usages.length === 0) return undefined;
  const multi = new Set(report.usages.map((u) => u.consumer)).size > 1;
  const lines: string[] = [];
  for (const hint of renameHints(report.changes)) {
    const files = affectedFiles(report.usages.filter((u) => u.changeId === hint.removed.id), multi);
    const from = hint.removed.fieldPath!;
    const to = hint.added.fieldPath!;
    lines.push(
      `\`${from}\` looks renamed to \`${to}\` on ${endpointLabel(hint.removed)}: keep \`${from}\` as deprecated alongside \`${to}\`` +
        (files.length ? `, or update these files to use \`${to}\`: ${files.join(", ")}.` : "."),
    );
  }
  const hinted = new Set(renameHints(report.changes).map((h) => h.removed.id));
  for (const c of report.changes) {
    if (hinted.has(c.id) || c.severity !== "breaking") continue;
    const files = affectedFiles(report.usages.filter((u) => u.changeId === c.id), multi);
    const what = c.fieldPath ? `\`${c.fieldPath}\`` : "this change";
    lines.push(
      `${endpointLabel(c)}: revert or make ${what} backward compatible` + (files.length ? `, or update: ${files.join(", ")}.` : "."),
    );
  }
  return lines.join("\n") || undefined;
}
