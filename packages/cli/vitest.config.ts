import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  // .vue files for the dashboard UI component tests (ui/src).
  plugins: [vue()],
  resolve: {
    alias: {
      "@api-dominoo/core": src("../core/src/index.ts"),
      "@api-dominoo/adapter-typescript-vue": src("../adapter-typescript-vue/src/index.ts"),
    },
  },
});
