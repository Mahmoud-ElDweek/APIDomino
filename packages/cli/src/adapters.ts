import { compileCheckAdapter, type Adapter } from "@api-dominoo/core";
import { typescriptVueAdapter } from "@api-dominoo/adapter-typescript-vue";

/** Adapters that ship with the CLI (and the Vite plugin). */
export const builtinAdapters: Record<string, Adapter> = {
  "typescript-vue": typescriptVueAdapter,
  "compile-check": compileCheckAdapter,
};
