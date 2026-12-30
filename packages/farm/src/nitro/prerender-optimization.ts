import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { compressFarmBrotliText } from "./client-brotli-assets";

const PRERENDER_COMPRESSION_MIN_BYTES = 1024;
const PRERENDER_COMPRESSION_DEFAULT_CONCURRENCY = 2;

/**
 * Text extensions whose MIME types are in Nitro's `COMPRESSIBLE_MIMES_RE` set, so
 * precompressing them during `prerender:route` matches `compressPublicAssets` exactly. Nitro
 * takes a page's RSC payload (`.rsc`) for plain text.
 */
const PRERENDER_COMPRESSION_TEXT_EXT_RE =
  /\.(?:html?|json|xml|txt|css|m?js|svg|csv|rss|xhtml|rsc)$/i;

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
 * The response headers that decide what the prerenderer saves for a page: Nitro reads the page's
 * type and the routes it asks to prerender next, and the client decodes the body by its encoding.
 */
const PRERENDER_READ_HEADERS = new Set(["content-type", "content-encoding", "x-nitro-prerender"]);

/**
 * Whether the prerender server renders and saves a page the same without this rule: it only marks
 * the page and sets headers the prerenderer does not read.
 */
function isUnusedByPrerenderServer(rule: unknown): boolean {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) return false;
  const { headers, ...rest } = rule as Record<string, unknown>;
  if (!isPrerenderOnlyFarmRouteRule(rest)) return false;
  if (headers === undefined) return true;
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return false;
  return Object.keys(headers).every((name) => !PRERENDER_READ_HEADERS.has(name.toLowerCase()));
}

/**
 * Returns a shallow copy of `routeRules` without the rules of `pagePaths` that change nothing the
 * prerenderer saves. Every prerendered page has a rule with its static file's headers, and h3
 * compares each rule with every other as it compiles them into a server, so the temporary
 * prerender server of a large site would spend longer on those rules than on its pages. The final
 * server gets them from the parent Nitro instance, whose `routeRules` are left as they are.
 */
export function filterPrerenderServerRouteRules<T extends Record<string, unknown>>(
  routeRules: T,
  pagePaths: ReadonlySet<string>,
): T {
  return Object.fromEntries(
    Object.entries(routeRules).filter(
      ([route, rule]) => !pagePaths.has(route) || !isUnusedByPrerenderServer(rule),
    ),
  ) as T;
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

export interface PrerenderCompressionRouteInput {
  fileName?: string;
  contents?: string;
  skip?: boolean;
  error?: unknown;
}

export interface PrerenderCompressionQueue {
  enqueue(route: PrerenderCompressionRouteInput): void;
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
 * Writes a gzip and a Brotli copy of each prerendered text file while the other pages still
 * render. Nitro's `compressPublicAssets` pass then finds the `.gz` file on disk and skips the page,
 * and its static handler sends the copy that fits the request. Concurrency is capped below Node's
 * default libuv threadpool size so background compression does not starve prerender I/O.
 */
export function createPrerenderCompressionQueue(
  publicDir: string,
  options: { concurrency?: number } = {},
): PrerenderCompressionQueue {
  const resolvedPublicDir = path.resolve(publicDir);
  const publicDirPrefix = resolvedPublicDir.endsWith(path.sep)
    ? resolvedPublicDir
    : `${resolvedPublicDir}${path.sep}`;
  const concurrency = Math.max(1, options.concurrency ?? PRERENDER_COMPRESSION_DEFAULT_CONCURRENCY);
  const pending: Array<{
    targetPath: string;
    payload: Buffer;
    compress: (payload: Buffer) => Promise<Buffer>;
  }> = [];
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
          const compressed = await job.compress(job.payload);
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
      if (
        route.fileName.endsWith(".map") ||
        !PRERENDER_COMPRESSION_TEXT_EXT_RE.test(route.fileName)
      ) {
        return;
      }
      const filePath = path.join(resolvedPublicDir, route.fileName);
      if (!filePath.startsWith(publicDirPrefix)) return;
      // Nitro decodes the whole page each time `contents` is read.
      const contents = route.contents;
      if (typeof contents !== "string") return;
      const payload = Buffer.from(contents, "utf8");
      if (payload.length < PRERENDER_COMPRESSION_MIN_BYTES) return;
      pending.push(
        { targetPath: `${filePath}.gz`, payload, compress: gzipBuffer },
        { targetPath: `${filePath}.br`, payload, compress: (page) => compressFarmBrotliText(page) },
      );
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
