import {
  UNMAPPED_CHANGE_ID,
  endpointNodeId,
  fileNodeId,
  type Change,
  type Graph,
  type GraphEdge,
  type GraphNode,
  type Usage,
} from "@api-dominoo/core";
import { bidirectional } from "graphology-shortest-path/unweighted.js";
import { endpointKey } from "./ast-scan.js";
import type { ImportGraph } from "./import-graph.js";

/**
 * Builds the domino chains: endpoint -> calling file -> ... -> file with the usage.
 * Edges point in the direction the dominoes fall (from the API towards the UI), so an
 * "imports" edge A -> B means "B imports A".
 * Every caller of a changed endpoint is included (as "safe" unless it has a usage itself).
 */
export function buildChains(
  consumer: string,
  changes: Change[],
  usages: Usage[],
  callers: Map<string, Set<string>>,
  imports: ImportGraph,
): Graph {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const byId = new Map(changes.map((c) => [c.id, c]));

  const statusOf = (file: string): GraphNode["status"] => {
    const own = usages.filter((u) => u.file === file);
    if (own.some((u) => u.confidence === "confirmed")) return "fallen";
    if (own.length > 0) return "wobbling";
    return "safe";
  };
  const fileNode = (file: string) => {
    const id = fileNodeId(consumer, file);
    if (!nodes.has(id)) nodes.set(id, { id, kind: "file", label: file, status: statusOf(file) });
    return id;
  };
  const endpointNode = (change: Change | undefined) => {
    const id = endpointNodeId(change);
    if (!nodes.has(id)) nodes.set(id, { id, kind: "endpoint", label: id.slice("endpoint:".length) });
    return id;
  };
  const edge = (from: string, to: string, kind: GraphEdge["kind"]) => {
    const key = `${from}->${to}`;
    if (!edges.has(key)) edges.set(key, { from, to, kind });
  };

  // Callers of every changed endpoint.
  for (const change of changes) {
    if (!change.path) continue;
    for (const file of callers.get(endpointKey(change.method, change.path)) ?? []) {
      edge(endpointNode(change), fileNode(file), "calls");
    }
  }

  // One chain per (change, usage file).
  const seen = new Set<string>();
  for (const u of usages) {
    const key = `${u.changeId}|${u.file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const change = u.changeId === UNMAPPED_CHANGE_ID ? undefined : byId.get(u.changeId);
    const ep = endpointNode(change);
    const target = fileNode(u.file);
    const endpointCallers = change?.path ? [...(callers.get(endpointKey(change.method, change.path)) ?? [])] : [];

    if (endpointCallers.includes(u.file)) {
      edge(ep, target, "calls");
      continue;
    }
    // Shortest import path from the usage file to any caller: usage imports ... imports caller.
    let best: string[] | null = null;
    if (imports.hasNode(u.file)) {
      for (const caller of endpointCallers) {
        if (!imports.hasNode(caller)) continue;
        const path = bidirectional(imports, u.file, caller);
        if (path && (!best || path.length < best.length)) best = path;
      }
    }
    if (!best) {
      edge(ep, target, "uses-field");
      continue;
    }
    const chain = [...best].reverse(); // caller ... usage file
    edge(ep, fileNode(chain[0]!), "calls");
    for (let i = 0; i < chain.length - 1; i++) edge(fileNode(chain[i]!), fileNode(chain[i + 1]!), "imports");
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}
