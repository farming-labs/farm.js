import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const PRERENDER_GZIP_MIN_BYTES = 1024;
const PRERENDER_GZIP_DEFAULT_CONCURRENCY = 2;

/**
 * Text extensions whose MIME types are in Nitro's `COMPRESSIBLE_MIMES_RE` set, so
 * precompressing them during `prerender:route` matches `compressPublicAssets` exactly.
 */
const PRERENDER_GZIP_TEXT_EXT_RE = /\.(?:html?|json|xml|txt|css|m?js|svg|csv|rss|xhtml)$/i;

/**
 * Whether a Nitro route rule carries only the build-time `prerender: true` marker
 * (optionally alongside an empty `headers` object) and no runtime behavior.
 */
export function isPrerenderOnlyFarmRouteRule(rule: unknown): boolean {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) return false;
  const record = rule as Record<string, unknown>;
  if (record.prerender !== true) return false;
  for (const [key, value] of Object.entries(record)) {
    if (key === "prerender" || value === undefined) continue;
    if (
      key === "headers" &&
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0
    ) {
      continue;
    }
    return false;
  }
  return true;
}

/**
 * Returns a shallow copy of `routeRules` without `{ prerender: true }`-only rules
 * (optionally restricted to `allowedPaths`). Used for `prerender:config` so the
 * parent Nitro instance's `routeRules` object is never mutated while `canPrerender`
 * still needs it.
 */
export function filterPrerenderOnlyFarmRouteRules<T extends Record<string, unknown>>(
  routeRules: T,
  allowedPaths?: ReadonlySet<string>,
): T {
  const filtered: Record<string, unknown> = {};
  for (const [route, rule] of Object.entries(routeRules)) {
    if ((!allowedPaths || allowedPaths.has(route)) && isPrerenderOnlyFarmRouteRule(rule)) {
      continue;
    }
    filtered[route] = rule;
  }
  return filtered as T;
}

/**
 * Removes `{ prerender: true }`-only entries from `routeRules` in place after
 * prerendering completes. Returns `true` if at least one entry was removed.
 */
export function prunePrerenderOnlyFarmRouteRules(
  routeRules: Record<string, unknown> | undefined,
  allowedPaths?: ReadonlySet<string>,
): boolean {
  if (!routeRules) return false;
  let removed = false;
  for (const [route, rule] of Object.entries(routeRules)) {
    if ((!allowedPaths || allowedPaths.has(route)) && isPrerenderOnlyFarmRouteRule(rule)) {
      delete routeRules[route];
      removed = true;
    }
  }
  return removed;
}

/**
 * Nitro's `compressPublicAssets` skips a file if any enabled encoding's sidecar
 * already exists on disk (`gzip && existsSync(.gz) || brotli && existsSync(.br)`).
 * Pre-writing `.gz` during prerendering is therefore only safe when gzip is the sole
 * enabled encoding.
 */
export function isGzipOnlyCompressPublicAssets(option: unknown): boolean {
  if (!option || typeof option !== "object" || Array.isArray(option)) return false;
  const config = option as { gzip?: boolean; brotli?: boolean; zstd?: boolean };
  return config.gzip === true && !config.brotli && !config.zstd;
}

export interface PrerenderGzipRouteInput {
  fileName?: string;
  contents?: string;
  skip?: boolean;
  error?: unknown;
}

export interface PrerenderGzipQueue {
  enqueue(route: PrerenderGzipRouteInput): void;
  flush(): Promise<void>;
}

/**
 * Whether a prerendered page has a body. Nitro decodes the whole page each time `contents` is
 * read; `data` is the buffer behind it, which is empty only when the page is.
 */
export function hasPrerenderedBody(route: { contents?: string; data?: ArrayBuffer }): boolean {
  return route.data ? route.data.byteLength > 0 : Boolean(route.contents);
}

function gzipBuffer(payload: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.gzip(payload, (error, compressed) => {
      if (error) reject(error);
      else resolve(compressed);
    });
  });
}

/**
 * Overlaps gzip compression of prerendered text assets with remaining prerender
 * worker renders so Nitro's post-prerender `compressPublicAssets` pass finds the
 * `.gz` sidecars already on disk. Concurrency is capped below Node's default
 * libuv threadpool size so background compression does not starve prerender I/O.
 */
export function createPrerenderGzipQueue(
  publicDir: string,
  options: { concurrency?: number } = {},
): PrerenderGzipQueue {
  const resolvedPublicDir = path.resolve(publicDir);
  const publicDirPrefix = resolvedPublicDir.endsWith(path.sep)
    ? resolvedPublicDir
    : `${resolvedPublicDir}${path.sep}`;
  const concurrency = Math.max(1, options.concurrency ?? PRERENDER_GZIP_DEFAULT_CONCURRENCY);
  const pending: Array<{ targetPath: string; payload: Buffer }> = [];
  let active = 0;
  let firstError: unknown;
  let idleResolvers: Array<() => void> = [];

  const notifyIdle = () => {
    if (active === 0 && pending.length === 0 && idleResolvers.length > 0) {
      const resolvers = idleResolvers;
      idleResolvers = [];
      for (const resolve of resolvers) resolve();
    }
  };

  const pump = () => {
    while (active < concurrency && pending.length > 0) {
      const job = pending.shift()!;
      active++;
      void (async () => {
        try {
          const compressed = await gzipBuffer(job.payload);
          await fs.promises.writeFile(job.targetPath, compressed);
        } catch (error) {
          if (firstError === undefined) firstError = error;
        } finally {
          active--;
          pump();
          notifyIdle();
        }
      })();
    }
  };

  return {
    enqueue(route) {
      if (route.skip || route.error) return;
      if (typeof route.fileName !== "string") return;
      if (route.fileName.endsWith(".map") || !PRERENDER_GZIP_TEXT_EXT_RE.test(route.fileName)) {
        return;
      }
      const filePath = path.join(resolvedPublicDir, route.fileName);
      if (!filePath.startsWith(publicDirPrefix)) return;
      // Nitro decodes the whole page each time `contents` is read.
      const contents = route.contents;
      if (typeof contents !== "string") return;
      const payload = Buffer.from(contents, "utf8");
      if (payload.length < PRERENDER_GZIP_MIN_BYTES) return;
      pending.push({ targetPath: `${filePath}.gz`, payload });
      pump();
    },

    async flush() {
      if (active > 0 || pending.length > 0) {
        await new Promise<void>((resolve) => {
          idleResolvers.push(resolve);
        });
      }
      if (firstError !== undefined) {
        const error = firstError;
        firstError = undefined;
        throw error;
      }
    },
  };
}
