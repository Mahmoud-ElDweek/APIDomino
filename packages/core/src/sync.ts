import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { stringify } from "yaml";
import type { Adapter } from "./adapter.js";
import { compileCheckAdapter } from "./adapters/compile-check.js";
import { analyze, resolveAdapter, resolveSide, type AnalyzeOptions, type AnalyzeResult } from "./analyze.js";
import { lockFilePath, noLockError, readLock, writeLock, type SpecLock } from "./lock.js";
import { loadSpec } from "./spec-loader.js";
import type { ResolvedSource } from "./sources/index.js";

/**
 * Separate repos: the consumer keeps a saved copy of the backend spec (`lock.specPath`) plus
 * `api-domino.lock.json`. `check` compares the live source against the lock; `sync` moves the lock.
 */

export interface SpecSnapshot {
  /** Text to save as the locked copy: the spec as fetched, or the normalized document if it was
   * bundled from several files or converted from Swagger 2.0 (the copy must stand alone). */
  content: string;
  sha256: string;
  notes: string[];
}

export async function snapshotSpec(resolved: ResolvedSource): Promise<SpecSnapshot> {
  const loaded = await loadSpec(resolved.path, { label: "head", display: resolved.ref });
  const content = loaded.path === resolved.path ? readFileSync(resolved.path, "utf8") : stringify(JSON.parse(readFileSync(loaded.path, "utf8")));
  return { content, sha256: createHash("sha256").update(content).digest("hex"), notes: loaded.notes };
}

export type CheckOptions = Omit<AnalyzeOptions, "base" | "resolved">;

export interface CheckResult {
  lock: SpecLock;
  head: ResolvedSource;
  snapshot: SpecSnapshot;
  /** The live spec has the same hash as the lock: nothing to analyze. */
  upToDate: boolean;
  /** The analysis lock -> live spec (absent when up to date). */
  analysis?: AnalyzeResult;
}

/** `check`: base = the locked copy, head = the configured (live) source. Changes nothing. */
export async function check(opts: CheckOptions): Promise<CheckResult> {
  const lock = readLock(opts.config);
  if (!lock) throw noLockError(opts.config);
  const head = await resolveSide({ config: opts.config, head: opts.head, cwd: opts.cwd }, "head");
  const snapshot = await snapshotSpec(head);
  if (snapshot.sha256 === lock.sha256) return { lock, head, snapshot, upToDate: true };
  const analysis = await analyze({ ...opts, base: "lock", resolved: { head } });
  return { lock, head, snapshot, upToDate: false, analysis };
}

export interface SyncOptions extends CheckOptions {
  dryRun?: boolean;
}

export interface SyncResult {
  /** Undefined for the first sync (no lock yet: nothing to compare). */
  check?: CheckResult;
  lock: SpecLock;
  /** Files written (or, with dryRun, that would be written), relative to the config dir. */
  files: string[];
  upToDate: boolean;
  dryRun: boolean;
}

async function generateTypes(opts: SyncOptions, specPath: string, dryRun: boolean): Promise<{ generator?: string; files: string[]; notes: string[] }> {
  const adapters: Record<string, Adapter> = { "compile-check": compileCheckAdapter, ...opts.adapters };
  const files: string[] = [];
  const notes: string[] = [];
  let generator: string | undefined;
  for (const consumer of opts.config.consumers) {
    const adapter = resolveAdapter(consumer, adapters);
    if (!adapter.generate) {
      notes.push(`${consumer.name}: the ${adapter.name} adapter can't regenerate types; regenerate them yourself from ${relative(opts.config.dir, specPath)}.`);
      continue;
    }
    if (dryRun) {
      notes.push(`${consumer.name}: would regenerate types with the ${adapter.name} adapter.`);
      continue;
    }
    const out = await adapter.generate({ name: consumer.name, root: consumer.root, options: consumer.options }, specPath);
    generator ??= out.generator;
    files.push(...out.files.map((f) => relative(opts.config.dir, resolve(consumer.root, f)).split("\\").join("/")));
  }
  return { generator, files, notes };
}

/**
 * `sync`: shows the check result, then saves the live spec to `lock.specPath`, regenerates the
 * consumers' types and updates the lock. It writes nothing else.
 */
export async function sync(opts: SyncOptions): Promise<SyncResult & { notes: string[] }> {
  const dryRun = opts.dryRun === true;
  const existing = readLock(opts.config);
  let checked: CheckResult | undefined;
  let head: ResolvedSource;
  let snapshot: SpecSnapshot;
  if (existing) {
    checked = await check(opts);
    head = checked.head;
    snapshot = checked.snapshot;
    if (checked.upToDate) return { check: checked, lock: existing, files: [], upToDate: true, dryRun, notes: [] };
  } else {
    head = await resolveSide({ config: opts.config, head: opts.head, cwd: opts.cwd }, "head");
    snapshot = await snapshotSpec(head);
  }

  const specRel = existing?.specPath ?? opts.config.lock.specPath;
  const specPath = resolve(opts.config.dir, specRel);
  const lockRel = relative(opts.config.dir, lockFilePath(opts.config)).split("\\").join("/");
  if (!dryRun) {
    await mkdir(dirname(specPath), { recursive: true });
    await writeFile(specPath, snapshot.content, "utf8");
  }
  const gen = await generateTypes(opts, specPath, dryRun);
  const lock: SpecLock = {
    version: 1,
    source: head.ref,
    fetchedAt: head.fetchedAt ?? new Date().toISOString(),
    sha256: snapshot.sha256,
    specPath: specRel.split("\\").join("/"),
    ...(gen.generator ?? existing?.generator ? { generator: gen.generator ?? existing!.generator! } : {}),
  };
  if (!dryRun) await writeLock(opts.config, lock);
  const files = [lock.specPath, ...gen.files, lockRel];
  return { check: checked, lock, files, upToDate: false, dryRun, notes: [...snapshot.notes, ...gen.notes] };
}

