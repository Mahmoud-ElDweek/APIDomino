<script setup lang="ts">
import type { Change } from "@api-dominoo/core";
import type { Analysis } from "~/composables/useApi";

const route = useRoute();
const api = useApi();
const id = route.params.id as string;
const analysis = ref<Analysis | null>(null);
const error = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;

async function poll() {
  try {
    analysis.value = await api.getAnalysis(id);
    error.value = "";
  } catch (err) {
    error.value = (err as Error).message;
  }
  const s = analysis.value?.status;
  if (!s || s === "queued" || s === "running") timer = setTimeout(poll, 1500);
}
onMounted(poll);
onBeforeUnmount(() => clearTimeout(timer));

const report = computed(() => analysis.value?.report ?? null);
const changesById = computed(() => new Map((report.value?.changes ?? []).map((c) => [c.id, c])));
const failedTests = computed(() => report.value?.tests.results.filter((t) => t.status === "failed") ?? []);
const multiConsumer = computed(() => new Set(report.value?.tests.selected.map((t) => t.consumer) ?? []).size > 1);
const endpoint = (c: Change | undefined) => (c?.path ? `${c.method} ${c.path}` : "(spec)");
const cards = computed(() => {
  const s = report.value?.summary;
  if (!s) return [];
  return [
    { label: "First dominoes", value: s.firstDominoes },
    { label: "Fallen", value: s.fallen, cls: s.fallen ? "text-fallen" : "" },
    { label: "Wobbling", value: s.wobbling, cls: s.wobbling ? "text-wobbling" : "" },
    { label: "Related tests", value: s.relatedTests },
    { label: "Failed tests", value: s.failedTests, cls: s.failedTests ? "text-fallen" : "" },
  ];
});
</script>

<template>
  <div class="space-y-6">
    <div>
      <NuxtLink v-if="analysis" :to="`/projects/${analysis.projectId}`" class="text-sm text-slate-500 hover:underline">← Project</NuxtLink>
      <h1 class="flex items-center gap-3 text-xl font-semibold">
        Analysis
        <StatusBadge v-if="analysis" :status="analysis.status" />
      </h1>
      <p v-if="analysis" class="font-mono text-xs text-slate-500">{{ analysis.baseName }} → {{ analysis.headName }}</p>
    </div>

    <p v-if="error" class="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{{ error }}</p>
    <p v-if="analysis && (analysis.status === 'queued' || analysis.status === 'running')" class="text-sm text-slate-600">
      {{ analysis.status === "queued" ? "Waiting for the worker..." : "Analyzing: diffing specs, checking consumers, running tests..." }}
    </p>
    <p v-if="analysis?.status === 'failed'" class="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{{ analysis.error }}</p>

    <template v-if="report">
      <!-- Summary card -->
      <section class="rounded border border-slate-200 bg-white p-4">
        <div class="mb-4 flex flex-wrap items-center gap-3">
          <span class="text-sm text-slate-500">Verdict</span>
          <StatusBadge :status="report.summary.verdict" />
          <span class="text-sm text-slate-500">Risk</span>
          <span class="font-medium">{{ report.risk.level }} ({{ report.risk.score }})</span>
        </div>
        <dl class="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div v-for="c in cards" :key="c.label" class="rounded bg-slate-50 p-3">
            <dt class="text-xs text-slate-500">{{ c.label }}</dt>
            <dd class="text-2xl font-semibold" :class="c.cls">{{ c.value }}</dd>
          </div>
        </dl>
      </section>

      <!-- Chain graph -->
      <section>
        <h2 class="mb-2 font-semibold">Chain</h2>
        <ChainGraph v-if="report.graph.nodes.length" :graph="report.graph" animate />
        <p v-else class="text-sm text-slate-500">No consumer code depends on these changes.</p>
        <p class="mt-2 flex gap-4 text-xs text-slate-500">
          <span><span class="inline-block h-2 w-3 rounded-sm bg-fallen" /> fallen (confirmed)</span>
          <span><span class="inline-block h-3 w-2 rounded-sm bg-wobbling" /> wobbling (potential)</span>
          <span><span class="inline-block h-3 w-2 rounded-sm bg-safe" /> safe (in the chain)</span>
        </p>
      </section>

      <!-- Changes -->
      <section>
        <h2 class="mb-2 font-semibold">First dominoes</h2>
        <div class="overflow-x-auto rounded border border-slate-200 bg-white">
          <table class="w-full text-left text-sm">
            <thead class="bg-slate-50 text-xs text-slate-500">
              <tr><th class="px-3 py-2">Severity</th><th class="px-3 py-2">Endpoint</th><th class="px-3 py-2">Change</th><th class="px-3 py-2 text-right">Impact</th></tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="c in report.changes" :key="c.id">
                <td class="px-3 py-2"><StatusBadge :status="c.severity" /></td>
                <td class="px-3 py-2 font-mono text-xs">{{ endpoint(c) }}</td>
                <td class="px-3 py-2">{{ c.message }}</td>
                <td class="px-3 py-2 text-right">{{ report.risk.perChange[c.id] ?? 0 }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Usages -->
      <section>
        <h2 class="mb-2 font-semibold">Usages</h2>
        <p v-if="report.usages.length === 0" class="text-sm text-slate-500">None.</p>
        <div v-else class="overflow-x-auto rounded border border-slate-200 bg-white">
          <table class="w-full text-left text-sm">
            <thead class="bg-slate-50 text-xs text-slate-500">
              <tr><th class="px-3 py-2">State</th><th class="px-3 py-2">File:line</th><th class="px-3 py-2">Change</th><th class="px-3 py-2">Evidence</th></tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="(u, i) in report.usages" :key="i">
                <td class="px-3 py-2">
                  <span class="text-xs font-medium" :class="u.confidence === 'confirmed' ? 'text-fallen' : 'text-wobbling'">
                    {{ u.confidence === "confirmed" ? "fallen" : "wobbling" }}
                  </span>
                </td>
                <td class="whitespace-nowrap px-3 py-2 font-mono text-xs">{{ u.file }}:{{ u.line }}</td>
                <td class="px-3 py-2 font-mono text-xs">{{ endpoint(changesById.get(u.changeId)) }} {{ changesById.get(u.changeId)?.fieldPath }}</td>
                <td class="px-3 py-2 font-mono text-xs text-slate-600">{{ u.evidence }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Tests -->
      <section>
        <h2 class="mb-2 font-semibold">Related tests</h2>
        <p v-if="report.tests.selected.length === 0" class="text-sm text-slate-500">No related tests selected{{ analysis?.runTests ? "" : " (tests were skipped)" }}.</p>
        <ul v-else class="space-y-1 text-sm">
          <li v-for="t in report.tests.selected" :key="t.consumer + t.file" class="font-mono text-xs">{{ t.file }}<span v-if="multiConsumer" class="text-slate-400"> ({{ t.consumer }})</span></li>
        </ul>
        <ul v-if="failedTests.length" class="mt-3 space-y-2">
          <li v-for="t in failedTests" :key="t.file + t.name" class="rounded border border-red-200 bg-red-50 p-2 text-sm">
            <div class="font-medium text-red-800">{{ t.name }}</div>
            <div class="font-mono text-xs text-red-700">{{ t.file }}: {{ t.message }}</div>
          </li>
        </ul>
      </section>

      <details v-if="report.diagnostics.length" class="text-sm text-slate-600">
        <summary class="cursor-pointer">Diagnostics</summary>
        <ul class="mt-1 list-disc pl-5">
          <li v-for="d in report.diagnostics" :key="d">{{ d }}</li>
        </ul>
      </details>
      <p class="text-xs text-slate-400">Change detection powered by oasdiff (Apache-2.0).</p>
    </template>
  </div>
</template>
