import { createHash } from "node:crypto";
import { existsSync, readFileSync, unwatchFile, watchFile } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  CONFIG_FILE,
  SpecError,
  describeApp,
  findConfig,
  httpGet,
  interpolate,
  loadConfig,
  loadProjectEnv,
  loadSpec,
  parseAppDashboard,
  proxyFetch,
  redact,
  redactDeep,
  registerSecret,
  userCacheDir,
  type ApiDominoConfig,
  type AppLink,
  type AppStatus,
  type BackendDashboard,
} from "@api-dominoo/core";
import { parseDocument, stringify } from "yaml";
import { renderDashboardHtml } from "./html.js";
import { EventStreams, readBody, sendHtml, sendJson, sendText } from "./http-util.js";
import { detectSpecFile, detectSpecUrl } from "./spec-detect.js";

/**
 * `api-domino ui`: the backend developer's page. It watches the backend's spec (any backend tech),
 * sends each new version to every frontend app's dashboard (POST <app>/check) and shows what each app
 * proves breaks. Apps that only serve a snapshot are read as-is; unreachable apps show their last result.
 */
export interface UiServerOptions {
  cwd: string;
  port?: number;
  /** Spec URL or file, overriding the config and auto-detection. */
  spec?: string;
  configFile?: string;
  pollMs?: number;
  /** How often apps that didn't answer are asked again, in ms (default 10000). */
  retryMs?: number;
  /** Ports to probe for a running backend (tests narrow this). */
  probePorts?: number[];
  log?: (line: string) => void;
}

const SHA = (t: string) => createHash("sha256").update(t).digest("hex");
const NAME = /^[A-Za-z0-9._-]+$/;

export class BackendUi {
  private config?: ApiDominoConfig;
  private configPath?: string;
  private specRef?: string;
  private specText?: string;
  private specSha?: string;
  private specStatus: BackendDashboard["spec"]["status"] = "waiting";
  private specError?: string;
  private changedAt?: string;
  private readonly apps = new Map<string, AppStatus>();
  private readonly streams = new EventStreams();
  private timer?: NodeJS.Timeout;
  private retryTimer?: NodeJS.Timeout;
  private retryQueued = false;
  private watched?: string;
  private server?: Server;
  private running?: Promise<void>;
  url = "";

  constructor(private readonly opts: UiServerOptions) {}

  private log(line: string): void {
    this.opts.log?.(redact(line));
  }

  private loadConfigFile(): void {
    const path = this.opts.configFile ? resolve(this.opts.cwd, this.opts.configFile) : findConfig(this.opts.cwd);
    this.configPath = path ?? join(this.opts.cwd, CONFIG_FILE);
    this.config = path && existsSync(path) ? loadConfig(path) : undefined;
    for (const a of this.config?.apps ?? []) {
      if (!this.apps.has(a.name)) this.apps.set(a.name, this.lastKnown(a) ?? { name: a.name, url: a.url, state: "checking" });
    }
    for (const name of [...this.apps.keys()]) if (!this.config?.apps.some((a) => a.name === name)) this.apps.delete(name);
  }

  dashboard(): BackendDashboard & { canEdit: boolean } {
    return redactDeep({
      kind: "backend" as const,
      checkedAt: new Date().toISOString(),
      spec: { ref: this.specRef, status: this.specStatus, sha256: this.specSha, changedAt: this.changedAt, error: this.specError },
      apps: [...this.apps.values()],
      canEdit: true,
    });
  }

  private broadcast(): void {
    this.streams.broadcast(this.dashboard());
  }

  // ---- the backend spec ---------------------------------------------------------------------

  private async findSpec(): Promise<string | undefined> {
    if (this.opts.spec) return this.opts.spec;
    const head = this.config?.spec.head;
    if (typeof head === "string") return head;
    if (head && "url" in head) return head.url;
    if (head && "file" in head && !("npm" in head)) return head.file;
    return (await detectSpecUrl({ ports: this.opts.probePorts })) ?? detectSpecFile(this.opts.cwd);
  }

  private async readSpec(ref: string): Promise<string> {
    if (/^https?:\/\//i.test(ref)) {
      const head = this.config?.spec.head;
      const headers = head && typeof head === "object" && "url" in head && head.headers ? head.headers : undefined;
      const vars = loadProjectEnv(this.config?.dir ?? this.opts.cwd).vars;
      const resolved = headers ? Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, interpolate(v, vars, `spec.head.headers.${k}`, true)])) : undefined;
      return (await httpGet(ref, { headers: resolved, timeoutMs: 10_000 })).body;
    }
    return readFile(resolve(this.config?.dir ?? this.opts.cwd, ref), "utf8");
  }

  /** Validates (and bundles) the spec, so apps receive one standalone document. */
  private async normalize(text: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "api-domino-ui-"));
    try {
      const file = join(dir, /^\s*[{[]/.test(text) ? "openapi.json" : "openapi.yaml");
      await writeFile(file, text, "utf8");
      const loaded = await loadSpec(file, { label: "backend", display: this.specRef });
      return loaded.path === file ? text : readFileSync(loaded.path, "utf8");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Reads the spec; on a change, re-checks every app. */
  async refreshSpec(force = false): Promise<void> {
    if (!this.specRef) {
      this.specRef = await this.findSpec();
      if (!this.specRef) {
        this.specStatus = "waiting";
        this.specError = undefined;
        return this.broadcast();
      }
      this.log(`api-domino: watching ${this.specRef}`);
      if (!/^https?:\/\//i.test(this.specRef)) {
        this.watched = resolve(this.config?.dir ?? this.opts.cwd, this.specRef);
        watchFile(this.watched, { interval: 1000 }, () => void this.refreshSpec());
      }
    }
    let text: string;
    try {
      text = await this.readSpec(this.specRef);
    } catch (err) {
      if (this.specStatus !== "waiting") this.log(`api-domino: waiting for ${this.specRef} (${(err as Error).message})`);
      this.specStatus = "waiting";
      this.specError = `Waiting for ${this.specRef}: ${(err as Error).message}`;
      return this.broadcast();
    }
    const sha = SHA(text);
    if (!force && sha === this.specSha && this.specStatus !== "waiting") return;
    let normalized: string;
    try {
      normalized = await this.normalize(text);
    } catch (err) {
      this.specSha = sha;
      this.specStatus = "error";
      this.specError = err instanceof SpecError ? err.message : `Could not read the spec: ${(err as Error).message}`;
      this.log(`api-domino: ${this.specError}`);
      return this.broadcast();
    }
    const changed = this.specSha !== undefined && sha !== this.specSha;
    this.specSha = sha;
    this.specText = normalized;
    this.specStatus = "ok";
    this.specError = undefined;
    this.changedAt = new Date().toISOString();
    await this.checkApps(changed ? "spec changed" : "spec loaded");
  }

  // ---- the apps -----------------------------------------------------------------------------

  private cacheFile(a: AppLink): string {
    return join(userCacheDir(), "ui", `${SHA(`${a.name}\n${a.url}`).slice(0, 24)}.json`);
  }

  private lastKnown(a: AppLink): AppStatus | undefined {
    try {
      const saved = JSON.parse(readFileSync(this.cacheFile(a), "utf8")) as AppStatus;
      return { ...saved, name: a.name, url: a.url, state: "last-known" };
    } catch {
      return undefined;
    }
  }

  private token(a: AppLink): string | undefined {
    const vars = loadProjectEnv(this.config?.dir ?? this.opts.cwd).vars;
    const t = a.token ? interpolate(a.token, vars, `apps.${a.name}.token`, true) : vars.API_DOMINO_LINK_TOKEN;
    if (t) registerSecret(t);
    return t;
  }

  /** One app: ask it to prove the impact of the current spec (live); else its snapshot; else last known. */
  async checkApp(a: AppLink, opts: { quiet?: boolean } = {}): Promise<AppStatus> {
    const base = a.url.replace(/\/+$/, "");
    const prev = this.apps.get(a.name);
    if (!opts.quiet) {
      this.apps.set(a.name, { ...(prev ?? { name: a.name, url: a.url }), name: a.name, url: a.url, state: "checking" });
      this.broadcast();
    }
    let status: AppStatus;
    try {
      let dashboard;
      let state: AppStatus["state"] = "live";
      const token = this.token(a);
      const res = this.specText
        ? await proxyFetch(`${base}/check`, {
            method: "POST",
            body: this.specText,
            headers: { "Content-Type": "text/plain", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            signal: AbortSignal.timeout(600_000),
          })
        : undefined;
      if (res?.ok) dashboard = parseAppDashboard(await res.json());
      else if (!res || res.status === 404 || res.status === 405) {
        // A static snapshot (e.g. a deployed build) can't check a new spec: show what it published.
        const snap = await httpGet(`${base}/report.json`, { timeoutMs: 15_000 });
        dashboard = parseAppDashboard(JSON.parse(snap.body));
        state = dashboard.mode === "snapshot" ? "snapshot" : "live";
      } else {
        const why = (await res.text()).slice(0, 300);
        throw new Error(res.status === 401 || res.status === 403 ? `the app refused the check (HTTP ${res.status}): ${why}` : `HTTP ${res.status}: ${why}`);
      }
      status = { name: a.name, url: a.url, state, checkedAt: dashboard.checkedAt, dashboard };
      await mkdir(dirname(this.cacheFile(a)), { recursive: true });
      await writeFile(this.cacheFile(a), JSON.stringify(redactDeep(status)), "utf8");
    } catch (err) {
      const message = redact((err as Error).message);
      const known = prev?.dashboard ? { ...prev, state: "last-known" as const } : this.lastKnown(a);
      status = known ? { ...known, error: message } : { name: a.name, url: a.url, state: "unreachable", error: message };
    }
    this.apps.set(a.name, status);
    this.broadcast();
    return status;
  }

  private checkApps(reason: string): Promise<void> {
    const run = async () => {
      const links = this.config?.apps ?? [];
      const results = await Promise.all(links.map((a) => this.checkApp(a)));
      if (results.length) this.log(`api-domino: ${reason}: ${results.map(describeApp).join(", ")} -> ${this.url}`);
      else this.log(`api-domino: ${reason}. Add your frontend apps at ${this.url}`);
    };
    this.running = (this.running ?? Promise.resolve()).then(run, run);
    return this.running;
  }

  /**
   * Apps that didn't answer (a dev server still starting, or stopped for a while) are asked again in
   * the background, without the "checking" flicker; the page updates when one answers.
   */
  private retryApps(): Promise<void> {
    if (this.retryQueued || !this.specText) return this.running ?? Promise.resolve();
    this.retryQueued = true;
    const run = async () => {
      this.retryQueued = false;
      const down = (this.config?.apps ?? []).filter((a) => {
        const s = this.apps.get(a.name)?.state;
        return s === "last-known" || s === "unreachable";
      });
      if (!down.length) return;
      const results = await Promise.all(down.map((a) => this.checkApp(a, { quiet: true })));
      const back = results.filter((r) => r.state === "live" || r.state === "snapshot");
      if (back.length) this.log(`api-domino: answering again: ${back.map(describeApp).join(", ")} -> ${this.url}`);
    };
    this.running = (this.running ?? Promise.resolve()).then(run, run);
    return this.running;
  }

  // ---- adding and removing apps -------------------------------------------------------------

  private async saveApps(apps: AppLink[]): Promise<void> {
    const path = this.configPath!;
    let text: string;
    if (existsSync(path)) {
      const doc = parseDocument(readFileSync(path, "utf8"));
      doc.set("apps", apps);
      text = doc.toString();
    } else {
      const spec = this.specRef ? { head: this.specRef } : undefined;
      text = `# API Domino (backend). Created by \`api-domino ui\`.\n${stringify({ ...(spec ? { spec } : {}), apps })}`;
    }
    await writeFile(path, text, "utf8");
    this.loadConfigFile();
  }

  async addApp(name: string, url: string): Promise<AppStatus> {
    if (!NAME.test(name)) throw Object.assign(new Error("Use letters, digits, '.', '_' or '-' for the app name."), { status: 400 });
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw Object.assign(new Error("The link must start with http:// or https://."), { status: 400 });
    const apps = (this.config?.apps ?? []).filter((a) => a.name !== name);
    const link = { name, url: url.replace(/\/+$/, "") };
    await this.saveApps([...apps, link]);
    return this.checkApp(this.config!.apps.find((a) => a.name === name)!);
  }

  async removeApp(name: string): Promise<void> {
    await this.saveApps((this.config?.apps ?? []).filter((a) => a.name !== name));
    this.apps.delete(name);
    this.broadcast();
  }

  // ---- HTTP ---------------------------------------------------------------------------------

  /** Only this page may change the config: same-origin JSON requests from this machine. */
  private sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    const port = (this.server?.address() as { port: number } | null)?.port;
    if (origin && origin !== `http://localhost:${port}` && origin !== `http://127.0.0.1:${port}`) return false;
    return (req.headers["content-type"] ?? "").startsWith("application/json");
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? "/").split("?")[0];
    try {
      if (req.method === "GET" && (path === "/" || path === "/index.html")) return sendHtml(res, renderDashboardHtml());
      if (req.method === "GET" && path === "/report.json") return sendJson(res, 200, this.dashboard());
      if (req.method === "GET" && path === "/events") return this.streams.open(req, res, this.dashboard());
      if (path === "/api/apps" && (req.method === "POST" || req.method === "DELETE")) {
        if (!this.sameOrigin(req)) return sendText(res, 403, "Apps can only be changed from this page.");
        const body = JSON.parse(await readBody(req, 64 * 1024)) as { name?: string; url?: string };
        if (req.method === "DELETE") {
          await this.removeApp(String(body.name ?? ""));
          return sendJson(res, 200, { ok: true });
        }
        return sendJson(res, 200, await this.addApp(String(body.name ?? ""), String(body.url ?? "")));
      }
      return sendText(res, 404, "Not found");
    } catch (err) {
      return sendText(res, (err as { status?: number }).status ?? 500, (err as Error).message);
    }
  }

  async start(): Promise<string> {
    this.loadConfigFile();
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r, j) => {
      this.server!.once("error", j);
      this.server!.listen(this.opts.port ?? 4400, "127.0.0.1", () => r());
    });
    const port = (this.server.address() as { port: number }).port;
    this.url = `http://localhost:${port}`;
    // The page is usable right away ("checking…"); the first checks run in the background.
    void this.refreshSpec(true).catch((err: Error) => this.log(`api-domino: ${err.message}`));
    this.timer = setInterval(() => void this.refreshSpec().catch(() => undefined), this.opts.pollMs ?? 2000);
    this.retryTimer = setInterval(() => void this.retryApps().catch(() => undefined), this.opts.retryMs ?? 10_000);
    return this.url;
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.retryTimer) clearInterval(this.retryTimer);
    if (this.watched) unwatchFile(this.watched);
    this.streams.close();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  /** Re-check every app now (e.g. after an app's code changed). */
  recheck(): Promise<void> {
    return this.checkApps("re-check");
  }
}

