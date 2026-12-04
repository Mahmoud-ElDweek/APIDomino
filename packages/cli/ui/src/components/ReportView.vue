<script setup lang="ts">
import type { Change, Report, Usage } from "@api-dominoo/core";
import { computed } from "vue";
import { componentName } from "../data";
import ChainGraph from "./ChainGraph.vue";

/** One app's proven result: verdict, what breaks (by component), chain, changes, tests, fix. */
const props = defineProps<{ report: Report; suggestion?: string; hideGraph?: boolean }>();

const verdictText = { safe: "Safe", "review-required": "Review required", blocked: "Blocked" } as const;
const endpoint = (c: Change | undefined) => (c?.path ? `${c.method} ${c.path}` : "(spec)");

interface Broken {
  file: string;
  name: string;
  state: "fallen" | "wobbling";
  uses: Usage[];
}
/** Usages grouped by file: a file with any confirmed usage is fallen. */
const broken = computed<Broken[]>(() => {
  const map = new Map<string, Broken>();
  for (const u of props.report.usages) {
    const key = `${u.consumer}:${u.file}`;
    const b = map.get(key) ?? { file: u.file, name: componentName(u.file), state: "wobbling", uses: [] };
    if (u.confidence === "confirmed") b.state = "fallen";
    b.uses.push(u);
    map.set(key, b);
  }
  return [...map.values()].sort((a, b) => (a.state === b.state ? a.file.localeCompare(b.file) : a.state === "fallen" ? -1 : 1));
});
const failed = computed(() => props.report.tests.results.filter((t) => t.status === "failed"));
const flaky = computed(() => props.report.tests.results.filter((t) => t.flaky));
</script>

<template>
  <div class="hero">
    <section class="panel" aria-label="Verdict">
      <div class="verdict" :class="report.summary.verdict">{{ verdictText[report.summary.verdict] }}</div>
      <p class="meta">
        <span>Risk {{ report.risk.level }} ({{ report.risk.score }})</span>
        <span>{{ report.summary.firstDominoes }} API change{{ report.summary.firstDominoes === 1 ? "" : "s" }}</span>
      </p>
      <div class="stats">
        <div class="stat f"><b>{{ report.summary.fallen }}</b><span>fallen (proven)</span></div>
        <div class="stat w"><b>{{ report.summary.wobbling }}</b><span>wobbling (check)</span></div>
        <div class="stat"><b>{{ report.summary.relatedTests }}</b><span>related tests</span></div>
        <div class="stat f"><b>{{ report.summary.failedTests }}</b><span>failed tests</span></div>
      </div>
      <p v-if="suggestion" class="note"><strong>Suggested fix:</strong> {{ suggestion }}</p>
    </section>

    <section class="panel" aria-label="What breaks">
      <h2>What breaks</h2>
      <p v-if="broken.length === 0" class="meta">No code depends on these changes.</p>
      <ul class="list">
        <li v-for="b in broken" :key="b.file" class="comp" :class="b.state">
          <span class="dot" aria-hidden="true"></span>
          <div>
            <div class="name">
              {{ b.name }}
              <span class="badge" :class="b.state === 'fallen' ? 'blocked' : 'review-required'">{{ b.state === "fallen" ? "fallen" : "wobbling" }}</span>
            </div>
            <div class="mono meta">{{ b.file }}</div>
            <div class="lines">
              <span v-for="(u, i) in b.uses" :key="i" class="mono">line {{ u.line }}: {{ u.evidence }}</span>
            </div>
          </div>
        </li>
      </ul>
    </section>
  </div>

  <section v-if="!hideGraph && report.graph.nodes.length" class="panel" aria-label="Chain">
    <h2>Chain</h2>
    <ChainGraph :graph="report.graph" />
    <p class="legend">
      <span><i style="background: var(--fallen)"></i>fallen (proven by the compiler or a test)</span>
      <span><i style="background: var(--wobble)"></i>wobbling (untyped code, check by hand)</span>
      <span><i style="background: var(--safe)"></i>safe (in the chain)</span>
    </p>
  </section>

  <section class="panel" aria-label="API changes">
    <h2>API changes</h2>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Severity</th><th>Endpoint</th><th>Change</th><th class="num">Impact</th></tr></thead>
        <tbody>
          <tr v-for="c in report.changes" :key="c.id">
            <td><span class="badge" :class="c.severity === 'breaking' ? 'blocked' : c.severity === 'warning' ? 'review-required' : ''">{{ c.severity }}</span></td>
            <td class="mono">{{ endpoint(c) }}</td>
            <td>{{ c.message }}<span v-if="c.accepted" class="meta"> (accepted: {{ c.accepted.reason }})</span></td>
            <td class="num">{{ report.risk.perChange[c.id] ?? 0 }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <section class="panel" aria-label="Tests">
    <h2>Related tests</h2>
    <p v-if="report.tests.selected.length === 0" class="meta">No related tests were selected or run.</p>
    <p v-else class="meta">{{ report.tests.selected.length }} test file(s): {{ report.tests.selected.map((t) => t.file).join(", ") }}</p>
    <ul v-if="failed.length" class="list">
      <li v-for="t in failed" :key="t.file + t.name" class="comp fallen">
        <span class="dot" aria-hidden="true"></span>
        <div>
          <div class="name">{{ t.name }}</div>
          <div class="mono meta">{{ t.file }}<template v-if="t.message">: {{ t.message }}</template></div>
        </div>
      </li>
    </ul>
    <p v-else-if="report.tests.results.length" class="meta">All related tests passed.</p>
    <p v-if="flaky.length" class="meta">{{ flaky.length }} flaky test(s) passed on retry and don't count as failed.</p>
  </section>

  <details v-if="report.diagnostics.length" class="panel">
    <summary>Notes ({{ report.diagnostics.length }})</summary>
    <ul>
      <li v-for="d in report.diagnostics" :key="d">{{ d }}</li>
    </ul>
  </details>
  <p class="meta">Comparing <code>{{ report.base }}</code> with <code>{{ report.head }}</code> · change detection powered by oasdiff</p>
</template>
