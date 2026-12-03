import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@apidominoo/core": src("../core/src/index.ts"),
      "@apidominoo/adapter-typescript-vue": src("../adapter-typescript-vue/src/index.ts"),
    },
  },
});
