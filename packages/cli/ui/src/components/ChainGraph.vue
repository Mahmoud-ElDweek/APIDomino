<script setup lang="ts">
import type { Graph } from "@api-dominoo/core";
import cytoscape from "cytoscape";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";

/**
 * The domino chains: endpoint -> client -> store/service -> component.
 * Files are upright tiles: fallen = red, wobbling = amber, safe = grey. Fallen tiles tip over one by
 * one in chain order (skipped with prefers-reduced-motion).
 */
const props = defineProps<{ graph: Graph }>();
const el = ref<HTMLDivElement | null>(null);
let cy: cytoscape.Core | undefined;
let timers: ReturnType<typeof setTimeout>[] = [];

const UPRIGHT = { width: 26, height: 48 };
const TIPPED = { width: 48, height: 26 };

function token(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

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
  const c = {
    fallen: token("--fallen", "#c62828"),
    wobble: token("--wobble", "#a86200"),
    safe: token("--safe", "#8a92a3"),
    ink: token("--ink", "#141821"),
    muted: token("--muted", "#5b6273"),
    line: token("--line", "#dde1e8"),
    surface: token("--surface", "#ffffff"),
  };
  const roots = props.graph.nodes.filter((n) => n.kind === "endpoint").map((n) => n.id);
  cy = cytoscape({
    container: el.value,
    elements: [
      ...props.graph.nodes.map((n) => ({
        data: { id: n.id, kind: n.kind, status: n.status ?? "safe", label: n.kind === "file" ? (n.label.split("/").pop() ?? n.label) : n.label },
      })),
      ...props.graph.edges.map((e, i) => ({ data: { id: `e${i}`, source: e.from, target: e.to, kind: e.kind } })),
    ],
    style: [
      {
        selector: 'node[kind = "endpoint"]',
        style: {
          shape: "round-rectangle",
          "background-color": c.ink,
          color: c.surface,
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
          "background-color": c.safe,
          "border-width": 2,
          "border-color": c.surface,
          label: "data(label)",
          "text-valign": "bottom",
          "text-margin-y": 6,
          "font-size": 11,
          color: c.muted,
        },
      },
      { selector: 'node[status = "fallen"]', style: { "background-color": c.fallen, ...TIPPED, color: c.ink } },
      { selector: 'node[status = "wobbling"]', style: { "background-color": c.wobble, color: c.ink } },
      {
        selector: "edge",
        style: { width: 2, "line-color": c.line, "target-arrow-color": c.line, "target-arrow-shape": "triangle", "curve-style": "bezier" },
      },
      { selector: 'edge[kind = "uses-field"]', style: { "line-style": "dashed" } },
    ],
    layout: { name: "breadthfirst", directed: true, roots, spacingFactor: 1.15, padding: 24 },
    wheelSensitivity: 0.2,
  });
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (!reduce) {
    const depth = depths(props.graph);
    const fallen = cy.nodes('[status = "fallen"]').sort((a, b) => (depth.get(a.id()) ?? 99) - (depth.get(b.id()) ?? 99));
    fallen.forEach((n) => {
      n.style({ ...UPRIGHT, "background-color": c.safe });
    });
    fallen.forEach((n, i) => {
      timers.push(setTimeout(() => n.animate({ style: { ...TIPPED, "background-color": c.fallen } }, { duration: 450, easing: "ease-in-cubic" }), 500 + i * 500));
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
  <div ref="el" class="graph" role="img" aria-label="Domino chain: from the changed endpoint to the files it reaches" />
</template>
