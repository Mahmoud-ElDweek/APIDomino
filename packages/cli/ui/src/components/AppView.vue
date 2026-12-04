<script setup lang="ts">
import type { AppDashboard } from "@api-dominoo/core";
import { ago } from "../data";
import ReportView from "./ReportView.vue";

/** One frontend app's dashboard: what the backend's newest spec breaks in this app. */
defineProps<{ data: AppDashboard; embedded?: boolean }>();
</script>

<template>
  <section v-if="!embedded" class="panel" aria-label="App">
    <div class="top">
      <h1>{{ data.app }}</h1>
      <span class="badge" :class="data.mode === 'live' ? 'live' : ''">{{ data.mode === "live" ? "live" : `snapshot · ${ago(data.checkedAt)}` }}</span>
    </div>
    <p class="meta">
      <span>Backend spec: <code>{{ data.source }}</code></span>
      <span v-if="data.lock">Synced to <code>{{ data.lock.specPath }}</code> ({{ data.lock.sha256.slice(0, 12) }}, {{ ago(data.lock.fetchedAt) }})</span>
      <span>Checked {{ ago(data.checkedAt) }}</span>
    </p>
  </section>

  <p v-if="data.error" class="note error"><strong>The check could not run.</strong> {{ data.error }}</p>
  <section v-else-if="data.upToDate || !data.report" class="panel empty" aria-label="Up to date">
    <span class="big">Up to date</span>
    <span>The backend spec matches the spec this app is synced to. Nothing falls.</span>
  </section>
  <ReportView v-else :report="data.report" :suggestion="data.suggestion" />
</template>
