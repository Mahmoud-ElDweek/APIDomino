<script setup lang="ts">
import type { Project } from "~/composables/useApi";

const api = useApi();
const projects = ref<Project[]>([]);
const loadError = ref("");
const form = reactive({ name: "", rootPath: "", config: "" });
const saving = ref(false);
const saveError = ref("");

async function load() {
  try {
    projects.value = await api.listProjects();
    loadError.value = "";
  } catch (err) {
    loadError.value = (err as Error).message;
  }
}

async function create() {
  saving.value = true;
  saveError.value = "";
  try {
    const p = await api.createProject({ name: form.name, rootPath: form.rootPath, config: form.config || undefined });
    await navigateTo(`/projects/${p.id}`);
  } catch (err) {
    saveError.value = (err as Error).message;
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="grid gap-6 md:grid-cols-[1fr_22rem]">
    <section>
      <h1 class="mb-3 text-xl font-semibold">Projects</h1>
      <p v-if="loadError" class="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{{ loadError }}</p>
      <p v-else-if="projects.length === 0" class="text-sm text-slate-500">No projects yet. Create one to start.</p>
      <ul class="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
        <li v-for="p in projects" :key="p.id">
          <NuxtLink :to="`/projects/${p.id}`" class="block px-4 py-3 hover:bg-slate-50">
            <div class="font-medium">{{ p.name }}</div>
            <div class="truncate font-mono text-xs text-slate-500">{{ p.rootPath }}</div>
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section class="rounded border border-slate-200 bg-white p-4">
      <h2 class="mb-3 font-semibold">New project</h2>
      <form class="space-y-3" @submit.prevent="create">
        <label class="block text-sm">
          <span class="text-slate-600">Name</span>
          <input v-model="form.name" required class="mt-1 w-full rounded border border-slate-300 px-2 py-1.5" placeholder="demo-frontend" />
        </label>
        <label class="block text-sm">
          <span class="text-slate-600">Consumer root (absolute path on the API server)</span>
          <input v-model="form.rootPath" required class="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-xs" placeholder="/path/to/examples/demo-frontend" />
        </label>
        <label class="block text-sm">
          <span class="text-slate-600">api-domino.config.yaml (optional)</span>
          <textarea v-model="form.config" rows="6" class="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-xs" placeholder="consumers:&#10;  - name: web&#10;    root: ./&#10;    adapter: typescript-vue" />
        </label>
        <p v-if="saveError" class="text-sm text-red-700">{{ saveError }}</p>
        <button :disabled="saving" class="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
          {{ saving ? "Creating..." : "Create project" }}
        </button>
      </form>
    </section>
  </div>
</template>
