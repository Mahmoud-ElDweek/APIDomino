<script setup lang="ts">
import type { ProjectWithAnalyses } from "~/composables/useApi";

const route = useRoute();
const api = useApi();
const id = route.params.id as string;
const project = ref<ProjectWithAnalyses | null>(null);
const error = ref("");
const base = ref<File | null>(null);
const head = ref<File | null>(null);
const runTests = ref(true);
const starting = ref(false);

async function load() {
  try {
    project.value = await api.getProject(id);
  } catch (err) {
    error.value = (err as Error).message;
  }
}

function pick(which: "base" | "head", e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0] ?? null;
  if (which === "base") base.value = file;
  else head.value = file;
}

async function start() {
  if (!base.value || !head.value) return;
  starting.value = true;
  error.value = "";
  try {
    const a = await api.startAnalysis(id, base.value, head.value, runTests.value);
    await navigateTo(`/analyses/${a.id}`);
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    starting.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div v-if="project" class="space-y-6">
    <div>
      <NuxtLink to="/" class="text-sm text-slate-500 hover:underline">← Projects</NuxtLink>
      <h1 class="text-xl font-semibold">{{ project.name }}</h1>
      <p class="font-mono text-xs text-slate-500">{{ project.rootPath }}</p>
    </div>

    <section class="rounded border border-slate-200 bg-white p-4">
      <h2 class="mb-3 font-semibold">New analysis</h2>
      <form class="grid gap-3 sm:grid-cols-2" @submit.prevent="start">
        <label class="block text-sm">
          <span class="text-slate-600">Base spec (before)</span>
          <input type="file" accept=".yaml,.yml,.json" required class="mt-1 block w-full text-sm" @change="pick('base', $event)" />
        </label>
        <label class="block text-sm">
          <span class="text-slate-600">Head spec (after)</span>
          <input type="file" accept=".yaml,.yml,.json" required class="mt-1 block w-full text-sm" @change="pick('head', $event)" />
        </label>
        <label class="flex items-center gap-2 text-sm">
          <input v-model="runTests" type="checkbox" /> Run related tests
        </label>
        <div class="sm:text-right">
          <button :disabled="starting || !base || !head" class="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
            {{ starting ? "Uploading..." : "Start analysis" }}
          </button>
        </div>
      </form>
      <p v-if="error" class="mt-2 text-sm text-red-700">{{ error }}</p>
    </section>

    <section>
      <h2 class="mb-2 font-semibold">Analyses</h2>
      <p v-if="project.analyses.length === 0" class="text-sm text-slate-500">None yet.</p>
      <ul class="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
        <li v-for="a in project.analyses" :key="a.id">
          <NuxtLink :to="`/analyses/${a.id}`" class="flex items-center justify-between px-4 py-2 text-sm hover:bg-slate-50">
            <span class="font-mono text-xs">{{ a.baseName }} → {{ a.headName }}</span>
            <span class="flex items-center gap-3">
              <span class="text-slate-500">{{ new Date(a.createdAt).toLocaleString() }}</span>
              <StatusBadge :status="a.status" />
            </span>
          </NuxtLink>
        </li>
      </ul>
    </section>
  </div>
  <p v-else-if="error" class="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{{ error }}</p>
</template>
