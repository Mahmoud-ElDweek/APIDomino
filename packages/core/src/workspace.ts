import { existsSync } from "node:fs";
import { cp, lstat, mkdtemp, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".nuxt", ".output", "coverage", ".api-domino"]);

/** A disposable copy of a consumer, used to swap generated types without touching the real project. */
export interface ConsumerCopy {
  dir: string;
  dispose(): Promise<void>;
}

/**
 * Copies `root` to a temp directory, skipping `node_modules` (and build output),
 * and links the original `node_modules` into the copy (a junction on Windows, so no admin rights needed).
 */
export async function copyConsumer(consumerRoot: string): Promise<ConsumerCopy> {
  // Junction targets must be absolute, so never work with a relative root.
  const root = resolve(consumerRoot);
  const dir = await mkdtemp(join(tmpdir(), `api-domino-${basename(root)}-`));
  await cp(root, dir, {
    recursive: true,
    filter: (src) => {
      const rel = relative(root, src);
      if (rel === "") return true;
      return !rel.split(sep).some((part) => SKIP_DIRS.has(part));
    },
  });
  const modules = join(root, "node_modules");
  const linked = join(dir, "node_modules");
  if (existsSync(modules)) {
    await symlink(modules, linked, process.platform === "win32" ? "junction" : "dir");
  }
  return {
    dir,
    async dispose() {
      // Remove the link first so a recursive delete can never reach the real node_modules.
      try {
        const st = await lstat(linked);
        if (st.isSymbolicLink()) await unlink(linked);
      } catch {
        /* not linked */
      }
      if (existsSync(linked)) {
        throw new Error(`Refusing to delete ${dir}: ${linked} is not a link.`);
      }
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** Converts an OS path relative to the consumer root into the report form (forward slashes). */
export function toPosix(path: string): string {
  return path.split(sep).join("/").replace(/\\/g, "/");
}
