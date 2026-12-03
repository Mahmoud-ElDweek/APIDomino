import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@api-dominoo/core": src("../core/src/index.ts"),
      "@api-dominoo/adapter-typescript-vue": src("../adapter-typescript-vue/src/index.ts"),
    },
  },
});
