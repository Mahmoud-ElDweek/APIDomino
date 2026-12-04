import type { IncomingMessage, ServerResponse } from "node:http";
import { SpecError, loadProjectEnv, registerSecret } from "@api-dominoo/core";
import type { AppMonitor } from "./app-monitor.js";
import { renderDashboardHtml } from "./html.js";
import { EventStreams, bearer, isLoopback, readBody, sendHtml, sendJson, sendText } from "./http-util.js";

export const DASHBOARD_PATH = "/__api-domino";
const MAX_SPEC_BYTES = 5 * 1024 * 1024;

export interface AppHandlerOptions {
  /** Required for POST /check when set; without it, only requests from this machine may POST. */
  token?: string;
}

type Next = (err?: unknown) => void;

/**
 * Serves one app's dashboard under /__api-domino:
 *   GET  /__api-domino/            the page
 *   GET  /__api-domino/report.json the latest result (like Swagger's /docs-json)
 *   GET  /__api-domino/events      live updates (Server-Sent Events)
 *   POST /__api-domino/check       a spec in, this app's proven result out (used by `api-domino ui`)
 */
export function createAppHandler(monitor: AppMonitor, opts: AppHandlerOptions = {}) {
  const streams = new EventStreams();
  monitor.onUpdate((d) => streams.broadcast(d));
  const token = () => opts.token ?? loadProjectEnv(monitor.config?.dir ?? process.cwd()).vars.API_DOMINO_LINK_TOKEN;

  const handler = async (req: IncomingMessage, res: ServerResponse, next: Next = () => sendText(res, 404, "Not found")) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (path !== DASHBOARD_PATH && !path.startsWith(`${DASHBOARD_PATH}/`)) return next();
    const sub = path.slice(DASHBOARD_PATH.length);
    try {
      if (req.method === "GET" && sub === "") {
        // Relative links (./report.json) need the trailing slash.
        res.writeHead(302, { Location: `${DASHBOARD_PATH}/` });
        return res.end();
      }
      if (req.method === "GET" && (sub === "/" || sub === "/index.html")) return sendHtml(res, renderDashboardHtml());
      if (req.method === "GET" && sub === "/report.json") {
        await monitor.ready;
        return sendJson(res, 200, monitor.latest);
      }
      if (req.method === "GET" && sub === "/events") return streams.open(req, res, monitor.latest);
      if (req.method === "POST" && sub === "/check") {
        const expected = token();
        if (expected) {
          registerSecret(expected);
          if (bearer(req) !== expected) return sendText(res, 401, "A valid API Domino link token is required (Authorization: Bearer <API_DOMINO_LINK_TOKEN>).");
        } else if (!isLoopback(req)) {
          return sendText(res, 403, "This app only accepts checks from its own machine. Set API_DOMINO_LINK_TOKEN on both sides to allow other machines.");
        }
        const body = await readBody(req, MAX_SPEC_BYTES);
        if (!body.trim()) return sendText(res, 400, "Send the OpenAPI spec (YAML or JSON) as the request body.");
        return sendJson(res, 200, await monitor.checkSpec(body));
      }
      return sendText(res, 404, "Not found");
    } catch (err) {
      const status = (err as { status?: number }).status ?? (err instanceof SpecError ? 400 : 500);
      return sendText(res, status, (err as Error).message);
    }
  };
  return Object.assign(handler, { close: () => streams.close() });
}
