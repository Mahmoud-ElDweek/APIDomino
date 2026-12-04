import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { DashboardData } from "@api-dominoo/core";

/**
 * The dashboard page: one self-contained HTML file built from ui/ (packages/cli/dist/ui/index.html).
 * Candidates cover the published package (dist/ui next to the code), the plugin bundle
 * (chunks one level down) and running from source in tests (src/ -> ../dist/ui).
 */
const CANDIDATES = ["./ui/index.html", "../ui/index.html", "../dist/ui/index.html"];

let cached: string | undefined;

export function dashboardTemplate(): string {
  if (cached) return cached;
  for (const rel of CANDIDATES) {
    const file = fileURLToPath(new URL(rel, import.meta.url));
    if (!existsSync(file)) continue;
    const html = readFileSync(file, "utf8");
    // Skip the unbuilt source template (packages/cli/ui/index.html), which loads ./src/main.ts.
    if (html.includes('src="./src/main.ts"')) continue;
    return (cached = html);
  }
  throw new Error("The API Domino dashboard UI is missing from this install (dist/ui/index.html). Reinstall @api-dominoo/cli.");
}

/**
 * The page with `data` embedded, so it works as a single file with no server. Without data, the page
 * loads ./report.json and live updates from ./events (how the dev servers serve it).
 */
export function renderDashboardHtml(data?: DashboardData): string {
  const html = dashboardTemplate();
  if (!data) return html;
  // Safe inside <script>: no "</script>", no U+2028/2029 line separators.
  const json = JSON.stringify(data).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return html.replace("<!--api-domino-data-->", () => `<script id="api-domino-data" type="application/json">${json}</script>`);
}
