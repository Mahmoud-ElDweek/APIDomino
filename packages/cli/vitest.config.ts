import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@api-domino/core": src("../core/src/index.ts"),
      "@api-domino/adapter-typescript-vue": src("../adapter-typescript-vue/src/index.ts"),
    },
  },
});
