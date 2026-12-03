import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Test against core's source, so `pnpm test` works without building core first.
    alias: { "@api-dominoo/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)) },
  },
});
