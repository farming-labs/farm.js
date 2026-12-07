import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

/**
 * Compiled code of the Markdown pages a build prerenders, keyed by page body, being compiled in
 * worker threads while the bundles build.
 */
export interface FarmMarkdownPrecompile {
  /** Settles with whatever compiled; a page missing from it compiles when it renders. */
  pages: Promise<Map<string, string>>;
  /** Stops any running workers if they are still compiling. */
  dispose(): void;
}

export interface FarmMarkdownPrecompileOptions {
  /** Content-addressed disk cache path (e.g. `.farm/cache/mdx-precompile.json`). */
  cacheFile?: string;
}

interface MarkdownPrecompileDiskCache {
  schemaVersion: number;
  runtimeStamp: string;
  entries: Record<string, string>;
}

const CACHE_SCHEMA_VERSION = 1;
const MIN_BODIES_PER_WORKER = 12;
const MAX_WORKERS = 4;

// A CommonJS script, as `eval: true` runs it. It compiles with the runtime's own function, so the
// code is what a render would compile. A page that fails to compile is left out: its render
// compiles it again and fails as it would without this.
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
import(workerData.runtime).then(async ({ compileFarmMarkdownPage }) => {
  const pages = [];
  for (const body of workerData.bodies) {
    try {
      pages.push([body, await compileFarmMarkdownPage(body)]);
    } catch {}
  }
  parentPort.postMessage(pages);
});
`;

function hashBody(body: string): string {
  return createHash("sha256").update(body).digest("base64url");
}

function getRuntimeStamp(runtimeFile: string): string {
  const stat = statSync(runtimeFile, { throwIfNoEntry: false });
  if (!stat) return "";
  try {
    const contentHash = createHash("sha256")
      .update(readFileSync(runtimeFile))
      .digest("base64url")
      .slice(0, 16);
    return `${stat.size}:${Math.trunc(stat.mtimeMs)}:${contentHash}`;
  } catch {
    return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  }
}

function readDiskCache(cacheFile: string, runtimeStamp: string): Record<string, string> {
  try {
    const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as MarkdownPrecompileDiskCache;
    if (
      parsed &&
      parsed.schemaVersion === CACHE_SCHEMA_VERSION &&
      parsed.runtimeStamp === runtimeStamp &&
      parsed.entries &&
      typeof parsed.entries === "object"
    ) {
      return parsed.entries;
    }
  } catch {
    // Missing or corrupt cache is ignored and rebuilt cleanly.
  }
  return {};
}

function writeDiskCache(
  cacheFile: string,
  runtimeStamp: string,
  entries: Record<string, string>,
): void {
  const tempFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(path.dirname(cacheFile), { recursive: true });
    const payload: MarkdownPrecompileDiskCache = {
      schemaVersion: CACHE_SCHEMA_VERSION,
      runtimeStamp,
      entries,
    };
    writeFileSync(tempFile, JSON.stringify(payload));
    renameSync(tempFile, cacheFile);
  } catch {
    // Cache writes are best-effort; builds succeed without persisting cache. A failed rename
    // (Windows answers EPERM while another process holds the cache open) must not leave a copy
    // of the whole cache behind on every build.
    try {
      rmSync(tempFile, { force: true });
    } catch {}
  }
}

/**
 * Starts compiling these page bodies off the main thread, with `@farm.js/core`'s built Markdown
 * runtime. Without it (core run from source and not built) nothing is compiled.
 */
export function precompileFarmMarkdownPages(
  bodies: readonly string[],
  coreRoot: string | null,
  options?: FarmMarkdownPrecompileOptions,
): FarmMarkdownPrecompile {
  const runtime = coreRoot
    ? path.join(coreRoot, "dist", "internal", "app-markdown-runtime.mjs")
    : null;
  if (bodies.length === 0 || !runtime || !existsSync(runtime)) {
    return { pages: Promise.resolve(new Map()), dispose() {} };
  }

  const uniqueBodies = [...new Set(bodies)];
  const cacheFile = options?.cacheFile;
  const runtimeStamp = cacheFile ? getRuntimeStamp(runtime) : "";
  const cachedEntries = cacheFile && runtimeStamp ? readDiskCache(cacheFile, runtimeStamp) : {};

  const precompiled = new Map<string, string>();
  const bodyHashes = new Map<string, string>();
  const uncachedBodies: string[] = [];

  for (const body of uniqueBodies) {
    if (cacheFile && runtimeStamp) {
      const hash = hashBody(body);
      bodyHashes.set(body, hash);
      const hit = cachedEntries[hash];
      if (typeof hit === "string") {
        precompiled.set(body, hit);
        continue;
      }
    }
    uncachedBodies.push(body);
  }

  if (uncachedBodies.length === 0) {
    return { pages: Promise.resolve(precompiled), dispose() {} };
  }

  const available =
    typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
  const workerCount = Math.min(
    MAX_WORKERS,
    Math.max(1, available - 1),
    Math.max(1, Math.ceil(uncachedBodies.length / MIN_BODIES_PER_WORKER)),
  );
  const runtimeUrl = pathToFileURL(runtime).href;
  const workers: Worker[] = [];
  let disposed = false;

  const chunks: string[][] = Array.from({ length: workerCount }, () => []);
  for (let i = 0; i < uncachedBodies.length; i++) {
    chunks[i % workerCount]!.push(uncachedBodies[i]!);
  }

  const workerPromises = chunks
    .filter((chunk) => chunk.length > 0)
    .map(
      (chunk) =>
        new Promise<Array<[string, string]>>((resolve) => {
          let settled = false;
          let worker: Worker | undefined;
          const done = (entries: Array<[string, string]> = []) => {
            if (settled) return;
            settled = true;
            resolve(entries);
          };
          if (disposed) {
            done();
            return;
          }
          try {
            worker = new Worker(WORKER_SOURCE, {
              eval: true,
              workerData: { runtime: runtimeUrl, bodies: chunk },
            });
            workers.push(worker);
          } catch {
            done();
            return;
          }
          // Precompiling only saves time: any failure leaves the pages to compile when they render.
          worker.once("message", (entries: Array<[string, string]>) => {
            void worker?.terminate();
            done(entries);
          });
          worker.once("error", () => done());
          worker.once("exit", () => done());
        }),
    );

  const pages = Promise.all(workerPromises).then((results) => {
    const nextCacheEntries: Record<string, string> = {};
    for (const [body, code] of precompiled) {
      const hash = bodyHashes.get(body);
      if (hash) nextCacheEntries[hash] = code;
    }
    let compiledAny = false;
    for (const entries of results) {
      for (const [body, code] of entries) {
        precompiled.set(body, code);
        const hash = bodyHashes.get(body);
        if (hash) {
          nextCacheEntries[hash] = code;
          compiledAny = true;
        }
      }
    }
    if (cacheFile && runtimeStamp && compiledAny) {
      writeDiskCache(cacheFile, runtimeStamp, nextCacheEntries);
    }
    return precompiled;
  });

  return {
    pages,
    dispose() {
      disposed = true;
      for (const worker of workers) {
        void worker.terminate();
      }
      workers.length = 0;
    },
  };
}
