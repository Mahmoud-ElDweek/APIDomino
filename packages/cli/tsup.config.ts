import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/bin.ts", "src/vite.ts"],
  format: ["esm"],
  dts: { entry: ["src/index.ts", "src/vite.ts"] },
  sourcemap: true,
  clean: true,
  target: "node20",
  // The Vite plugin's host provides vite; it is only a type import.
  external: ["vite"],
});
