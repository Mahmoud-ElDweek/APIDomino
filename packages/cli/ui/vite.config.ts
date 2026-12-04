import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig, type Plugin } from "vite";

/**
 * Builds the dashboard into ONE self-contained HTML file (packages/cli/dist/ui/index.html):
 * scripts and styles are inlined, no CDN, no other files. The same file is served live by the Vite
 * plugin and `api-domino ui`, written as a snapshot, or shared as report.html.
 */
function singleFile(): Plugin {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    name: "api-domino-single-file",
    enforce: "post",
    generateBundle(_options, bundle) {
      const htmlAsset = Object.values(bundle).find((a) => a.type === "asset" && a.fileName.endsWith(".html"));
      if (!htmlAsset || htmlAsset.type !== "asset") return;
      let html = String(htmlAsset.source);
      for (const [name, item] of Object.entries(bundle)) {
        if (item.type === "chunk" && item.isEntry) {
          // A literal "</script" inside the code would end the inline <script> early.
          const code = item.code.replace(/<\/script/gi, "<\\/script");
          html = html.replace(new RegExp(`<script[^>]*src="[^"]*${escape(item.fileName)}"[^>]*></script>`), () => `<script type="module">${code}</script>`);
          delete bundle[name];
        } else if (item.type === "asset" && name.endsWith(".css")) {
          html = html.replace(new RegExp(`<link[^>]*href="[^"]*${escape(name)}"[^>]*>`), () => `<style>${String(item.source)}</style>`);
          delete bundle[name];
        }
      }
      htmlAsset.source = html;
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [vue(), singleFile()],
  build: {
    outDir: fileURLToPath(new URL("../dist/ui", import.meta.url)),
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: { output: { codeSplitting: false } },
  },
});
