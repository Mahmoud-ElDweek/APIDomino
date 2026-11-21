/** Options of the typescript-vue adapter (`consumers[].options` in api-domino.config.yaml). */
export interface TypescriptVueOptions {
  /** Where the consumer imports its openapi-typescript output from, relative to the consumer root. */
  generatedTypesPath: string;
  /** tsconfig used by vue-tsc, relative to the consumer root. */
  tsconfig: string;
  /** Source directories scanned by the AST scan and import graph. */
  srcDirs: string[];
  /** Run strategy A (vue-tsc baseline vs head). */
  typedCheck: boolean;
  /** Run strategy B (heuristic AST scan). */
  astScan: boolean;
}

export const DEFAULT_OPTIONS: TypescriptVueOptions = {
  generatedTypesPath: "src/api/schema.d.ts",
  tsconfig: "tsconfig.json",
  srcDirs: ["src"],
  typedCheck: true,
  astScan: true,
};

export function parseOptions(raw: Record<string, unknown> = {}): TypescriptVueOptions {
  const out = { ...DEFAULT_OPTIONS };
  const str = (k: "generatedTypesPath" | "tsconfig") => {
    if (raw[k] === undefined) return;
    if (typeof raw[k] !== "string") throw new Error(`typescript-vue adapter: option "${k}" must be a string.`);
    out[k] = raw[k] as string;
  };
  const bool = (k: "typedCheck" | "astScan") => {
    if (raw[k] === undefined) return;
    if (typeof raw[k] !== "boolean") throw new Error(`typescript-vue adapter: option "${k}" must be a boolean.`);
    out[k] = raw[k] as boolean;
  };
  str("generatedTypesPath");
  str("tsconfig");
  bool("typedCheck");
  bool("astScan");
  if (raw.srcDirs !== undefined) {
    if (!Array.isArray(raw.srcDirs) || raw.srcDirs.some((d) => typeof d !== "string")) {
      throw new Error('typescript-vue adapter: option "srcDirs" must be a list of strings.');
    }
    out.srcDirs = raw.srcDirs as string[];
  }
  out.generatedTypesPath = out.generatedTypesPath.replace(/\\/g, "/");
  return out;
}
