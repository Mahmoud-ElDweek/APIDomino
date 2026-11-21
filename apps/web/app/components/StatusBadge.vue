<script setup lang="ts">
/** Badge for an analysis status or a report verdict. */
const props = defineProps<{ status: string }>();
const classes: Record<string, string> = {
  queued: "bg-slate-100 text-slate-700",
  running: "bg-blue-100 text-blue-800",
  done: "bg-emerald-100 text-emerald-800",
  failed: "bg-red-100 text-red-800",
  safe: "bg-emerald-100 text-emerald-800",
  "review-required": "bg-amber-100 text-amber-800",
  blocked: "bg-red-100 text-red-800",
  breaking: "bg-red-100 text-red-800",
  warning: "bg-amber-100 text-amber-800",
  info: "bg-slate-100 text-slate-700",
};
const cls = computed(() => classes[props.status] ?? "bg-slate-100 text-slate-700");
</script>

<template>
  <span class="rounded px-2 py-0.5 text-xs font-medium" :class="cls">{{ status }}</span>
</template>
