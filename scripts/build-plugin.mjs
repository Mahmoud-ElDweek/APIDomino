// Bundles the MCP server, the CLI and the hook's config reader into plugin/dist/,
// so the Claude Code plugin is self-contained (no npm install needed).
// Usage: node scripts/build-plugin.mjs
import { rm, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const at = (p) => `${root}${p}`;
const outdir = at("plugin/dist");

await rm(outdir, { recursive: true, force: true });

const common = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  logLevel: "warning",
  legalComments: "external",
  alias: {
    "@api-dominoo/core": at("packages/core/src/index.ts"),
    "@api-dominoo/adapter-typescript-vue": at("packages/adapter-typescript-vue/src/index.ts"),
  },
  // CommonJS dependencies (typescript, ts-morph, ...) use require, __filename and __dirname;
  // give every ESM output file its own.
  banner: {
    js: [
      "import { createRequire as __adCreateRequire } from 'node:module';",
      "import { fileURLToPath as __adFileURLToPath } from 'node:url';",
      "import { dirname as __adDirname } from 'node:path';",
      "const require = __adCreateRequire(import.meta.url);",
      "const __filename = __adFileURLToPath(import.meta.url);",
      "const __dirname = __adDirname(__filename);",
    ].join(" "),
  },
  plugins: [optionalSfcEngines()],
};

// @vue/compiler-sfc lazily require()s dozens of optional template engines and CSS preprocessors
// (pug, sass, twig, ...) only when a .vue file uses them. Leave those unresolved instead of bundling.
function optionalSfcEngines() {
  const real = new Set(["@babel/parser", "@vue/compiler-core", "@vue/compiler-dom", "@vue/compiler-ssr", "@vue/shared", "estree-walker", "magic-string", "postcss", "source-map-js"]);
  return {
    name: "optional-sfc-engines",
    setup(b) {
      b.onResolve({ filter: /^[^./]/ }, (args) => {
        if (!args.importer.includes("compiler-sfc")) return undefined;
        const pkg = args.path.startsWith("@") ? args.path.split("/").slice(0, 2).join("/") : args.path.split("/")[0];
        if (real.has(pkg) || args.path.startsWith("node:")) return undefined;
        return { path: args.path, external: true };
      });
    },
  };
}

await build({
  ...common,
  entryPoints: {
    "mcp-server": at("packages/mcp-server/src/bin.ts"),
    cli: at("packages/cli/src/bin.ts"),
    "hook-config": at("packages/core/src/config.ts"),
  },
  outdir,
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
});

await writeFile(`${outdir}/package.json`, `${JSON.stringify({ type: "module", private: true }, null, 2)}\n`);
for (const f of ["mcp-server.js", "cli.js", "hook-config.js"]) {
  const { size } = await stat(`${outdir}/${f}`);
  console.log(`plugin/dist/${f}  ${(size / 1024).toFixed(0)} KiB`);
}
