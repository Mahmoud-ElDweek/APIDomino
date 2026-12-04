import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";
import apiDomino from "@api-dominoo/cli/vite";

export default defineConfig({
  // apiDomino(): the live dashboard at /__api-domino/ while `pnpm dev` runs.
  plugins: [vue(), apiDomino()],
  // Next to the shop (5173), so both can run at once.
  server: { port: 5174 },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.spec.ts"],
  },
});
