<script setup lang="ts">
import type { AppStatus, BackendDashboard } from "@api-dominoo/core";
import { computed, ref } from "vue";
import { ago, componentName } from "../data";
import AppView from "./AppView.vue";

/** The backend developer's page: one row per frontend app, each with its own proven result. */
const props = defineProps<{ data: BackendDashboard & { canEdit?: boolean } }>();
const emit = defineEmits<{ changed: [] }>();

const name = ref("");
const url = ref("");
const busy = ref(false);
const formError = ref("");

const verdictOf = (a: AppStatus) => {
  const d = a.dashboard;
  if (!d) return a.state === "checking" ? "checking" : "unreachable";
  if (d.error) return "error";
  if (d.upToDate || !d.report) return "uptodate";
  return d.report.summary.verdict;
};
const label: Record<string, string> = {
  blocked: "Blocked",
  "review-required": "Review required",
  safe: "Safe",
  uptodate: "Up to date",
  error: "Check failed",
  unreachable: "Unreachable",
  checking: "Checking…",
};
const stateText = (a: AppStatus) =>
  a.state === "live" ? "live" : a.state === "snapshot" ? `snapshot · ${ago(a.checkedAt)}` : a.state === "last-known" ? `last known · ${ago(a.checkedAt)}` : a.state;

function whatBreaks(a: AppStatus): string {
  const r = a.dashboard?.report;
  if (a.error && !a.dashboard) return a.error;
  if (a.dashboard?.error) return a.dashboard.error;
  if (!r || a.dashboard?.upToDate) return "Nothing changed for this app.";
  const fallen = [...new Set(r.usages.filter((u) => u.confidence === "confirmed").map((u) => componentName(u.file)))];
  const wobbling = [...new Set(r.usages.filter((u) => u.confidence === "potential").map((u) => componentName(u.file)))].filter((n) => !fallen.includes(n));
  const parts: string[] = [];
  if (fallen.length) parts.push(`breaks ${fallen.join(", ")}`);
  if (wobbling.length) parts.push(`might break ${wobbling.join(", ")}`);
  if (r.summary.failedTests) parts.push(`${r.summary.failedTests} failed test${r.summary.failedTests === 1 ? "" : "s"}`);
  return parts.length ? parts.join(" · ") : "No component uses what changed.";
}

const summary = computed(() => {
  const counts = { blocked: 0, review: 0, ok: 0, unknown: 0 };
  for (const a of props.data.apps) {
    const v = verdictOf(a);
    if (v === "blocked") counts.blocked++;
    else if (v === "review-required") counts.review++;
    else if (v === "safe" || v === "uptodate") counts.ok++;
    else counts.unknown++;
  }
  return counts;
});

async function call(method: string, body: unknown) {
  busy.value = true;
  formError.value = "";
  try {
    const res = await fetch("./api/apps", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
    emit("changed");
    return true;
  } catch (err) {
    formError.value = (err as Error).message;
    return false;
  } finally {
    busy.value = false;
  }
}
async function add() {
  if (await call("POST", { name: name.value.trim(), url: url.value.trim() })) {
    name.value = "";
    url.value = "";
  }
}
</script>

<template>
  <section class="panel" aria-label="Your API">
    <div class="top">
      <h1>Your API changes, as your frontend apps see them</h1>
      <span class="badge" :class="data.spec.status === 'ok' ? 'live' : data.spec.status === 'error' ? 'error' : ''">
        {{ data.spec.status === "ok" ? "watching" : data.spec.status === "waiting" ? "waiting for the backend" : "spec error" }}
      </span>
    </div>
    <p class="meta">
      <span v-if="data.spec.ref">Spec: <code>{{ data.spec.ref }}</code></span>
      <span v-if="data.spec.changedAt">Last change {{ ago(data.spec.changedAt) }}</span>
      <span>{{ data.apps.length }} app{{ data.apps.length === 1 ? "" : "s" }}: {{ summary.blocked }} blocked, {{ summary.review }} to review, {{ summary.ok }} fine<template v-if="summary.unknown">, {{ summary.unknown }} unknown</template></span>
    </p>
    <p v-if="data.spec.error" class="note error">{{ data.spec.error }}</p>
  </section>

  <section class="apps" aria-label="Apps">
    <p v-if="data.apps.length === 0" class="panel empty">
      <span>No apps yet. Add a frontend app's API Domino link below.</span>
      <span class="mono">It looks like http://localhost:5173/__api-domino</span>
    </p>
    <details v-for="a in data.apps" :key="a.name" class="app-row" :open="data.apps.length === 1">
      <summary>
        <div>
          <div class="head">
            <h2>{{ a.name }}</h2>
            <span class="badge" :class="verdictOf(a)">{{ label[verdictOf(a)] ?? verdictOf(a) }}</span>
            <span class="badge" :class="a.state === 'live' ? 'live' : a.state === 'unreachable' ? 'unreachable' : ''">{{ stateText(a) }}</span>
          </div>
          <p class="what">{{ whatBreaks(a) }}</p>
        </div>
        <a :href="a.url" target="_blank" rel="noopener" @click.stop>Open app's page</a>
      </summary>
      <div class="inner">
        <AppView v-if="a.dashboard" :data="a.dashboard" embedded />
        <p v-else-if="a.error" class="note error">{{ a.error }}</p>
        <button v-if="data.canEdit" type="button" :disabled="busy" @click="call('DELETE', { name: a.name })">Remove {{ a.name }}</button>
      </div>
    </details>
  </section>

  <form v-if="data.canEdit" class="panel" aria-label="Add an app" @submit.prevent="add">
    <h2>Add a frontend app</h2>
    <div class="add">
      <input id="app-name" v-model="name" required placeholder="Name, e.g. web" aria-label="App name" />
      <input id="app-url" v-model="url" required placeholder="http://localhost:5173/__api-domino" aria-label="App's API Domino link" />
      <button class="primary" type="submit" :disabled="busy">{{ busy ? "Adding…" : "Add app" }}</button>
    </div>
    <p v-if="formError" class="note error">{{ formError }}</p>
    <p class="meta">The link is shown by the app's dev server (<code>npm run dev</code>) under "API Domino". It's saved in this project's api-domino.config.yaml.</p>
  </form>
</template>
