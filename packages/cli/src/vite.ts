import type { Plugin } from "vite";

/**
 * API Domino for Vite apps (Vue, React, ...): while `vite dev` runs, the app serves its live
 * dashboard at /__api-domino: what the backend's newest spec breaks in this app, proven by the
 * compiler and the tests.
 *
 *   // vite.config.ts
 *   import apiDomino from "@api-dominoo/cli/vite";
 *   export default defineConfig({ plugins: [vue(), apiDomino()] });
 */
export interface ApiDominoViteOptions {
  /** api-domino.config.yaml to use (default: the nearest one). */
  config?: string;
  /** Run the related tests on every check (default true). */
  tests?: boolean;
  /** Also include the dashboard as static files in `vite build` (a snapshot "as of this build"). */
  publish?: boolean;
  /** Token required by POST /__api-domino/check (default: API_DOMINO_LINK_TOKEN from the env or .env.local). */
  token?: string;
}

export default function apiDomino(options: ApiDominoViteOptions = {}): Plugin {
  let root = process.cwd();
  return {
    name: "api-domino",
    // Off under Vitest (it loads vite.config too, and the checks themselves run the app's tests) and
    // for SSR builds (the client build already carries the snapshot).
    apply: (_config, env) => env.mode !== "test" && !env.isSsrBuild,
    configResolved(config) {
      root = config.root;
    },
    // The heavy analysis code is loaded only when the dev server starts (or a published build runs).
    async configureServer(server) {
      const [{ AppMonitor }, { createAppHandler, DASHBOARD_PATH }] = await Promise.all([import("./app-monitor.js"), import("./app-handler.js")]);
      const logger = server.config.logger;
      const monitor = new AppMonitor({ root, configFile: options.config, runTests: options.tests, log: (l) => logger.info(l, { timestamp: true }) });
      const handler = createAppHandler(monitor, { token: options.token });
      server.middlewares.use((req, res, next) => void handler(req, res, next));
      server.watcher.on("change", (file) => monitor.onFileChange(file));
      const printUrls = server.printUrls.bind(server);
      server.printUrls = () => {
        printUrls();
        const base = server.resolvedUrls?.local[0] ?? `http://localhost:${server.config.server.port ?? 5173}/`;
        logger.info(`  \u279c  API Domino: ${new URL(`${DASHBOARD_PATH.slice(1)}/`, base).toString()}`);
      };
      server.httpServer?.once("close", () => {
        monitor.stop();
        handler.close();
      });
      monitor.start().catch((err: Error) => logger.error(`api-domino: ${err.message}`));
    },
    async generateBundle() {
      if (!options.publish) return;
      const [{ AppMonitor }, { renderDashboardHtml }] = await Promise.all([import("./app-monitor.js"), import("./html.js")]);
      const monitor = new AppMonitor({ root, configFile: options.config, runTests: options.tests });
      monitor.config = (await import("@api-dominoo/core")).resolveConfig(root, options.config);
      const live = await monitor.refresh("build");
      const snapshot = { ...live, mode: "snapshot" as const };
      this.emitFile({ type: "asset", fileName: "__api-domino/index.html", source: renderDashboardHtml(snapshot) });
      this.emitFile({ type: "asset", fileName: "__api-domino/report.json", source: JSON.stringify(snapshot) });
    },
  };
}
