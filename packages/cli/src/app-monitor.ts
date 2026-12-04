import { createHash } from "node:crypto";
import { unwatchFile, watchFile } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import {
  analyze,
  check,
  describeSource,
  httpGet,
  interpolateSource,
  isRemoteSource,
  loadProjectEnv,
  loadSpec,
  readLock,
  redact,
  resolveConfig,
  toAppDashboard,
  type ApiDominoConfig,
  type AppDashboard,
  type SpecSource,
} from "@api-dominoo/core";
import { builtinAdapters } from "./adapters.js";

/**
 * Keeps one frontend app's dashboard up to date while its dev server runs:
 * watches the backend spec (a URL is polled by hash, a file is watched) and the app's own files, and
 * re-runs `check` (one run at a time). It also checks specs that the backend page sends (POST /check).
 */
export interface AppMonitorOptions {
  /** The app's root (where api-domino.config.yaml is found). */
  root: string;
  /** Explicit config file. */
  configFile?: string;
  /** Run the related tests (default true: proof, not prediction). */
  runTests?: boolean;
  /** How often to poll a URL spec, in ms (default 2000). */
  pollMs?: number;
  log?: (line: string) => void;
}

const SHA = (text: string) => createHash("sha256").update(text).digest("hex");

export class AppMonitor {
  config!: ApiDominoConfig;
  latest?: AppDashboard;
  private readonly listeners = new Set<(d: AppDashboard) => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private timers: NodeJS.Timeout[] = [];
  private watchedFile?: string;
  private fingerprint?: string;
  private debounce?: NodeJS.Timeout;
  private readonly posted = new Map<string, AppDashboard>();
  private readyResolve!: () => void;
  readonly ready = new Promise<void>((r) => (this.readyResolve = r));

  constructor(private readonly opts: AppMonitorOptions) {}

  get appName(): string {
    return this.config.consumers.map((c) => c.name).join(", ");
  }

  private log(line: string): void {
    this.opts.log?.(redact(line));
  }

  onUpdate(listener: (d: AppDashboard) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Serializes work: type checks and test runs never overlap. */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async start(): Promise<void> {
    this.config = resolveConfig(this.opts.root, this.opts.configFile);
    // Fingerprint a URL spec BEFORE the first check, so a change right after start is never missed.
    const head = this.headSource();
    if (head && this.headUrl(head)) await this.pollUrl(head).catch(() => undefined);
    await this.refresh("start");
    this.watchSpec();
  }

  stop(): void {
    this.timers.forEach(clearInterval);
    this.timers = [];
    if (this.watchedFile) unwatchFile(this.watchedFile);
    if (this.debounce) clearTimeout(this.debounce);
  }

  private headSource(): SpecSource | undefined {
    return this.config.spec.head;
  }

  private headUrl(head: SpecSource): string | undefined {
    if (typeof head === "string") return /^https?:\/\//i.test(head) ? head : undefined;
    return "url" in head ? head.url : undefined;
  }

  /** Watches the backend spec: URL polled by hash, file watched, git/npm re-checked every minute. */
  private watchSpec(): void {
    const head = this.headSource();
    if (!head) return;
    if (this.headUrl(head)) {
      const poll = () => void this.pollUrl(head).catch(() => undefined);
      this.timers.push(setInterval(poll, this.opts.pollMs ?? 2000));
      return;
    }
    if (isRemoteSource(head)) {
      this.timers.push(setInterval(() => void this.refresh("scheduled re-check"), 60_000));
      return;
    }
    const file = typeof head === "string" ? head : "file" in head ? head.file : undefined;
    if (!file || file.startsWith("git:")) return;
    const abs = resolve(this.config.dir, file);
    this.watchedFile = abs;
    watchFile(abs, { interval: 1000 }, () => void this.refresh("backend spec changed"));
  }

  /** Fetches the URL spec and re-checks only when its content changed (a backend restart). */
  private async pollUrl(head: SpecSource): Promise<void> {
    const vars = loadProjectEnv(this.config.dir).vars;
    const src = interpolateSource(typeof head === "string" ? { url: head } : (head as { url: string; headers?: Record<string, string> }), vars, "spec.head");
    const res = await httpGet(src.url, { headers: src.headers, timeoutMs: 10_000 });
    const fp = SHA(res.body);
    if (this.fingerprint === undefined) {
      this.fingerprint = fp; // set by start(), before the first check
      return;
    }
    if (fp !== this.fingerprint) {
      this.fingerprint = fp;
      await this.refresh("backend spec changed");
    }
  }

  /** The app's code changed: re-check (debounced). Ignores generated files and API Domino's own files. */
  onFileChange(file: string): void {
    const root = resolve(this.config.dir);
    const rel = relative(root, file);
    if (rel.startsWith("..") || /(^|[\\/])(node_modules|dist|\.vite|\.git)([\\/]|$)/.test(rel)) return;
    if (!/\.(vue|tsx?|jsx?|mts|cts)$/.test(rel) || /\.d\.ts$/.test(rel)) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.refresh(`changed ${rel.split(sep).join("/")}`), 1500);
  }

  private emit(d: AppDashboard): void {
    this.latest = d;
    for (const l of this.listeners) l(d);
  }

  /** Runs `check` (backend spec vs this app's lock) and publishes the result. */
  refresh(reason: string): Promise<AppDashboard> {
    return this.enqueue(async () => {
      const lock = safeLock(this.config);
      let d: AppDashboard;
      try {
        const r = await check({ config: this.config, adapters: builtinAdapters, runTests: this.opts.runTests !== false });
        d = toAppDashboard({ app: this.appName, mode: "live", source: r.head.ref, lock: r.lock, upToDate: r.upToDate, report: r.analysis?.report });
      } catch (err) {
        const source = this.headSource() ? describeSource(this.headSource()!) : "(no spec.head)";
        d = toAppDashboard({ app: this.appName, mode: "live", source, lock, upToDate: false, error: (err as Error).message });
      }
      this.log(`api-domino: ${reason}: ${summary(d)}`);
      this.emit(d);
      this.readyResolve();
      return d;
    });
  }

  /**
   * Checks a spec sent by the backend page against this app's lock, with this app's code (proof).
   * The spec is untrusted: no external $refs. Results are cached by the spec's sha256.
   */
  checkSpec(text: string): Promise<AppDashboard> {
    const sha = SHA(text);
    const hit = this.posted.get(sha);
    if (hit) return Promise.resolve(hit);
    return this.enqueue(async () => {
      const dir = await mkdtemp(join(tmpdir(), "api-domino-posted-"));
      try {
        const path = join(dir, /^\s*[{[]/.test(text) ? "openapi.json" : "openapi.yaml");
        await writeFile(path, text, "utf8");
        await loadSpec(path, { label: "head", display: "the spec sent by api-domino ui", allowExternalRefs: false });
        const lock = safeLock(this.config);
        const head = { ref: "spec sent by api-domino ui", path, remote: false, notes: [] as string[] };
        const { report } = await analyze({
          config: this.config,
          base: "lock",
          resolved: { head },
          adapters: builtinAdapters,
          runTests: this.opts.runTests !== false,
          allowExternalRefs: false,
        });
        const d = toAppDashboard({ app: this.appName, mode: "live", source: head.ref, lock, upToDate: lock?.sha256 === sha, report });
        this.posted.set(sha, d);
        if (this.posted.size > 10) this.posted.delete(this.posted.keys().next().value!);
        return d;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }
}

function safeLock(config: ApiDominoConfig) {
  try {
    const l = readLock(config);
    return l ? { specPath: l.specPath, sha256: l.sha256, fetchedAt: l.fetchedAt } : undefined;
  } catch {
    return undefined;
  }
}

export function summary(d: AppDashboard): string {
  if (d.error) return `could not check (${d.error.split("\n")[0]})`;
  if (d.upToDate || !d.report) return "up to date";
  const s = d.report.summary;
  return `${s.verdict} (${s.fallen} fallen, ${s.wobbling} wobbling, ${s.failedTests} failed tests)`;
}

