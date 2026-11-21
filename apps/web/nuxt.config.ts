import tailwindcss from "@tailwindcss/vite";

export default defineNuxtConfig({
  compatibilityDate: "2026-11-01",
  // A dashboard behind a local API: render in the browser only.
  ssr: false,
  devtools: { enabled: false },
  css: ["~/assets/css/main.css"],
  vite: { plugins: [tailwindcss()] },
  runtimeConfig: {
    public: {
      // Override with NUXT_PUBLIC_API_BASE.
      apiBase: "http://localhost:3001",
    },
  },
  app: {
    head: { title: "API Domino", meta: [{ name: "description", content: "Know what falls before you push." }] },
  },
  typescript: { strict: true },
});
