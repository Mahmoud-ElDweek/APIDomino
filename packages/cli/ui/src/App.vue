<script setup lang="ts">
import type { DashboardData } from "@api-dominoo/core";
import { onBeforeUnmount, onMounted, ref } from "vue";
import AppView from "./components/AppView.vue";
import BackendView from "./components/BackendView.vue";
import { embeddedData, fetchData, subscribe } from "./data";

const props = defineProps<{ initial?: DashboardData }>();
const data = ref<DashboardData | undefined>(props.initial ?? embeddedData());
const error = ref("");
const connected = ref(false);
let stop: (() => void) | undefined;

onMounted(async () => {
  if (data.value) return; // embedded snapshot: nothing to fetch
  try {
    data.value = await fetchData();
  } catch (err) {
    error.value = (err as Error).message;
  }
  stop = subscribe(
    (d) => {
      data.value = d;
      error.value = "";
    },
    (live) => (connected.value = live),
  );
});
onBeforeUnmount(() => stop?.());

async function refresh() {
  try {
    data.value = await fetchData();
  } catch (err) {
    error.value = (err as Error).message;
  }
}
</script>

<template>
  <div class="wrap">
    <header class="top">
      <div class="brand">
        <span class="tiles" aria-hidden="true"><i></i><i></i><i></i></span>
        <span>API Domino</span>
      </div>
      <span class="meta">
        <span v-if="connected" class="badge live">live updates</span>
        <span>Know what falls before you push.</span>
      </span>
    </header>
    <p v-if="error" class="note error">Can't load the dashboard data: {{ error }}</p>
    <p v-else-if="!data" class="empty">Loading…</p>
    <AppView v-else-if="data.kind === 'app'" :data="data" />
    <BackendView v-else :data="data" @changed="refresh" />
  </div>
</template>
