<template>
  <div class="min-h-screen bg-slate-50 text-slate-900">
    <header class="border-b border-slate-200 bg-white">
      <div class="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
        <NuxtLink to="/" class="flex items-center gap-2 font-semibold">
          <span class="inline-flex gap-0.5" aria-hidden="true">
            <span class="h-5 w-2.5 rounded-sm bg-slate-800" />
            <span class="h-5 w-2.5 rotate-12 rounded-sm bg-slate-500" />
            <span class="mt-2 h-2.5 w-5 rounded-sm bg-fallen" />
          </span>
          API Domino
        </NuxtLink>
        <span class="text-sm text-slate-500">Know what falls before you push.</span>
      </div>
    </header>
    <main class="mx-auto max-w-6xl px-4 py-6">
      <NuxtPage />
    </main>
  </div>
</template>
