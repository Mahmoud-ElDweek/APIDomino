<script setup lang="ts">
import type { Graph } from "@api-dominoo/core";
import cytoscape from "cytoscape";

/**
 * The domino chains: endpoint -> client -> store/service -> component.
 * Files are upright domino tiles: fallen = red, wobbling = amber, safe = grey.
 * With `animate`, fallen tiles tip over one by one, in chain order.
 */
const props = defineProps<{ graph: Graph; animate?: boolean }>();
const el = ref<HTMLDivElement | null>(null);
let cy: cytoscape.Core | undefined;
let timers: ReturnType<typeof setTimeout>[] = [];

const COLOR = { fallen: "#dc2626", wobbling: "#d97706", safe: "#9ca3af" } as const;
const UPRIGHT = { width: 26, height: 48 };
const TIPPED = { width: 48, height: 26 };

function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

/** Breadth-first distance from the endpoints, so tiles fall in chain order. */
function depths(graph: Graph): Map<string, number> {
  const next = new Map<string, string[]>();
  for (const e of graph.edges) next.set(e.from, [...(next.get(e.from) ?? []), e.to]);
  const depth = new Map<string, number>();
  const queue = graph.nodes.filter((n) => n.kind === "endpoint").map((n) => n.id);
  queue.forEach((id) => depth.set(id, 0));
  while (queue.length) {
    const id = queue.shift()!;
    for (const to of next.get(id) ?? []) {
      if (depth.has(to)) continue;
      depth.set(to, depth.get(id)! + 1);
      queue.push(to);
    }
  }
  return depth;
}

function render() {
  timers.forEach(clearTimeout);
  timers = [];
  cy?.destroy();
  if (!el.value) return;
  const roots = props.graph.nodes.filter((n) => n.kind === "endpoint").map((n) => n.id);
  cy = cytoscape({
    container: el.value,
    elements: [
      ...props.graph.nodes.map((n) => ({
        data: { id: n.id, kind: n.kind, status: n.status ?? "safe", label: n.kind === "file" ? basename(n.label) : n.label, full: n.label },
      })),
      ...props.graph.edges.map((e, i) => ({ data: { id: `e${i}`, source: e.from, target: e.to, kind: e.kind } })),
    ],
    style: [
      {
        selector: 'node[kind = "endpoint"]',
        style: {
          shape: "round-rectangle",
          "background-color": "#1f2937",
          color: "#ffffff",
          label: "data(label)",
          "text-valign": "center",
          "font-size": 11,
          "font-family": "ui-monospace, monospace",
          width: "label",
          height: 28,
          padding: "8px",
        },
      },
      {
        selector: 'node[kind = "file"]',
        style: {
          shape: "round-rectangle",
          ...UPRIGHT,
          "background-color": COLOR.safe,
          "border-width": 2,
          "border-color": "#ffffff",
          label: "data(label)",
          "text-valign": "bottom",
          "text-margin-y": 6,
          "font-size": 11,
          color: "#334155",
        },
      },
      { selector: 'node[status = "fallen"]', style: { "background-color": COLOR.fallen, ...TIPPED } },
      { selector: 'node[status = "wobbling"]', style: { "background-color": COLOR.wobbling } },
      {
        selector: "edge",
        style: {
          width: 2,
          "line-color": "#cbd5e1",
          "target-arrow-color": "#cbd5e1",
          "target-arrow-shape": "triangle",
          "curve-style": "bezier",
        },
      },
      { selector: 'edge[kind = "uses-field"]', style: { "line-style": "dashed" } },
    ],
    layout: { name: "breadthfirst", directed: true, roots, spacingFactor: 1.15, padding: 24 },
    wheelSensitivity: 0.2,
  });
  if (props.animate) {
    const depth = depths(props.graph);
    const fallen = cy.nodes('[status = "fallen"]').sort((a, b) => (depth.get(a.id()) ?? 99) - (depth.get(b.id()) ?? 99));
    fallen.forEach((n) => {
      n.style({ ...UPRIGHT, "background-color": COLOR.safe });
    });
    fallen.forEach((n, i) => {
      timers.push(
        setTimeout(() => n.animate({ style: { ...TIPPED, "background-color": COLOR.fallen } }, { duration: 450, easing: "ease-in-cubic" }), 600 + i * 550),
      );
    });
  }
}

onMounted(render);
watch(() => props.graph, render);
onBeforeUnmount(() => {
  timers.forEach(clearTimeout);
  cy?.destroy();
});
</script>

<template>
  <div ref="el" class="h-96 w-full rounded border border-slate-200 bg-white" role="img" aria-label="Dependency chain graph" />
</template>
