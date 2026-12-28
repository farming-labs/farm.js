import crypto from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import { brotliCompress, constants } from "node:zlib";

const compressBrotli = promisify(brotliCompress);

type ZstdCompressFn = (
  buf: zlib.InputType,
  options: { params?: Record<number, number>; pledgedSrcSize?: number },
  callback: (error: Error | null, result: Buffer) => void,
) => void;

const zlibRecord = zlib as unknown as { zstdCompress?: ZstdCompressFn };
const zstdConstants = constants as unknown as Record<string, number | undefined>;
const nativeZstdSupported =
  typeof zlibRecord.zstdCompress === "function" &&
  typeof zstdConstants.ZSTD_c_compressionLevel === "number";
const compressZstd = nativeZstdSupported ? promisify(zlibRecord.zstdCompress!) : undefined;

/** The client files a page loads as text before it runs. */
const SCRIPT_OR_STYLESHEET = /\.(?:m?js|css)$/;

/** Nitro compresses no public file under 1 KB; the headers would outweigh the saving. */
const MIN_COMPRESSED_BYTES = 1024;

/** Quality 8 delivers ~93% of q11 size reduction at ~50x higher throughput on Node/libuv. */
const DEFAULT_CLIENT_BROTLI_QUALITY = 8;

/** Zstd level 9 balances strong static compression with fast build throughput. */
const DEFAULT_CLIENT_ZSTD_LEVEL = 9;

export interface FarmClientBrotliOptions {
  /**
   * Optional directory for content-addressed `.br` / `.zst` cache entries. Unchanged content-hashed
   * client chunks reuse their previously compressed bytes instead of re-running compression.
   */
  cacheDir?: string;
  /**
   * Maximum concurrent compression jobs. Background callers overlapping with disk I/O should cap
   * this below Node's default 4-thread libuv pool so `fs` operations are not queued behind
   * compression jobs.
   */
  concurrency?: number;
  /**
   * Also emit `.zst` variants when Node's built-in zstd compressor is available.
   * @default false
   */
  zstd?: boolean;
  /**
   * Zstd compression level when `zstd` is enabled.
   * @default 9
   */
  zstdLevel?: number;
}

export interface PendingFarmClientBrotliAssets {
  /**
   * Every file under `clientOutputDir` as a URL path (e.g. `/chunks/page-h1a2b3c4d.js`), including
   * the `.br` (and `.zst` when enabled) copies that `writeTo()` will emit.
   */
  outputUrlPaths: string[];
  /**
   * Wait for background compression to complete and write every newly compressed `.br` / `.zst`
   * file into each directory in `targetDirs` (e.g. `[clientOutputDir, nitroPublicDir]`).
   */
  writeTo: (targetDirs: readonly string[]) => Promise<string[]>;
  /** Suppress unhandled rejections when the caller aborts before calling `writeTo()`. */
  discard: () => void;
}

interface CompressedAssetEntry {
  file: string;
  relativePath: string;
  bytes: Buffer;
}

function toUrlPath(clientOutputDir: string, file: string): string {
  const relative = path.relative(clientOutputDir, file);
  return `/${relative.split(path.sep).join("/")}`;
}

interface CompressionCache {
  dir: string;
  /** The entries `dir` held as the build started, so a miss costs no failed read. */
  names: ReadonlySet<string>;
}

async function openCompressionCache(dir: string): Promise<CompressionCache> {
  // A directory that cannot be made or read is an empty cache; its writes fail and are ignored.
  await mkdir(dir, { recursive: true }).catch(() => {});
  return { dir, names: new Set(await readdir(dir).catch(() => [])) };
}

async function readOrWriteCache(
  cache: CompressionCache | undefined,
  cacheName: string,
  compute: () => Promise<Buffer>,
): Promise<Buffer> {
  if (!cache) return compute();
  const cacheFile = path.join(cache.dir, cacheName);
  if (cache.names.has(cacheName)) {
    try {
      return await readFile(cacheFile);
    } catch {
      // Removed since the listing; compute and persist below.
    }
  }

  const bytes = await compute();
  const tmp = `${cacheFile}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(tmp, bytes);
    await rename(tmp, cacheFile);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
  }
  return bytes;
}

/** Compresses a script, stylesheet or page for a server that sends its static files itself. */
export function compressFarmBrotliText(
  source: Buffer,
  quality: number = DEFAULT_CLIENT_BROTLI_QUALITY,
): Promise<Buffer> {
  return compressBrotli(source, {
    params: {
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_QUALITY]: quality,
      [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
    },
  });
}

function compressBrotliWithCache(
  source: Buffer,
  quality: number,
  cache?: CompressionCache,
  sourceHash?: string,
): Promise<Buffer> {
  const hash = sourceHash ?? crypto.createHash("sha256").update(source).digest("hex");
  return readOrWriteCache(cache, `q${quality}-t-${hash}.br`, () =>
    compressFarmBrotliText(source, quality),
  );
}

function compressZstdWithCache(
  source: Buffer,
  level: number,
  cache?: CompressionCache,
  sourceHash?: string,
): Promise<Buffer> {
  if (!compressZstd) {
    throw new Error("zstd compression is not supported in this Node runtime.");
  }
  const hash = sourceHash ?? crypto.createHash("sha256").update(source).digest("hex");
  return readOrWriteCache(cache, `z${level}-${hash}.zst`, () =>
    compressZstd(source, {
      params: {
        [zstdConstants.ZSTD_c_compressionLevel!]: level,
      },
      // Without the size, zstd allocates and clears a window for files of any size: at level 9,
      // milliseconds of work for a chunk that compresses in a tenth of one.
      pledgedSrcSize: source.length,
    }),
  );
}

/**
 * Discovers which client scripts and stylesheets qualify for a brotli (and optional zstd) copy
 * and starts compressing them in the background without mutating `clientOutputDir` yet. Call
 * `writeTo(targetDirs)` once `copyPublicAssets` has finished so compression overlaps with Nitro
 * setup and prerendering.
 */
export async function startFarmClientBrotliAssets(
  clientOutputDir: string,
  quality: number = DEFAULT_CLIENT_BROTLI_QUALITY,
  options: FarmClientBrotliOptions = {},
): Promise<PendingFarmClientBrotliAssets> {
  const emitZstd = options.zstd === true && nativeZstdSupported;
  const zstdLevel = options.zstdLevel ?? DEFAULT_CLIENT_ZSTD_LEVEL;

  const entries = await readdir(clientOutputDir, { recursive: true, withFileTypes: true }).catch(
    () => [],
  );
  const files = new Set(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name)),
  );
  const outputUrlPaths = new Set<string>();
  for (const file of files) outputUrlPaths.add(toUrlPath(clientOutputDir, file));

  const scripts = [...files].filter((file) => SCRIPT_OR_STYLESHEET.test(file));
  const existingBrotli = scripts.filter((file) => files.has(`${file}.br`));
  const needsBrotliSet = new Set(scripts.filter((file) => !files.has(`${file}.br`)));
  const needsZstdSet = new Set(emitZstd ? scripts.filter((file) => !files.has(`${file}.zst`)) : []);
  const candidates = scripts.filter((file) => needsBrotliSet.has(file) || needsZstdSet.has(file));

  // Predict synchronously from file size which candidates will produce sidecar copies so
  // `planFarmImmutableAssets` sees the exact final URL set without waiting on compression.
  const eligible: Array<{ file: string; size: number; needBr: boolean; needZst: boolean }> = [];
  await Promise.all(
    candidates.map(async (file) => {
      try {
        const info = await stat(file);
        if (info.size >= MIN_COMPRESSED_BYTES) {
          const needBr = needsBrotliSet.has(file);
          const needZst = needsZstdSet.has(file);
          eligible.push({ file, size: info.size, needBr, needZst });
          if (needBr) outputUrlPaths.add(toUrlPath(clientOutputDir, `${file}.br`));
          if (needZst) outputUrlPaths.add(toUrlPath(clientOutputDir, `${file}.zst`));
        }
      } catch {
        // Ignore files that disappeared.
      }
    }),
  );

  // Start compressing larger chunks first (queue.pop() takes from the end) so the slowest single
  // file begins immediately.
  eligible.sort((left, right) => left.size - right.size);
  const queue = [...eligible];
  const cache =
    options.cacheDir && queue.length > 0 ? await openCompressionCache(options.cacheDir) : undefined;
  const generatedBrotli: CompressedAssetEntry[] = [];
  const generatedZstd: CompressedAssetEntry[] = [];
  const worker = async (): Promise<void> => {
    while (queue.length > 0) {
      const item = queue.pop();
      if (item === undefined) return;
      const source = await readFile(item.file);
      if (source.length < MIN_COMPRESSED_BYTES) continue;
      const sourceHash = cache
        ? crypto.createHash("sha256").update(source).digest("hex")
        : undefined;
      if (item.needBr) {
        const bytes = await compressBrotliWithCache(source, quality, cache, sourceHash);
        generatedBrotli.push({
          file: item.file,
          relativePath: path.relative(clientOutputDir, `${item.file}.br`),
          bytes,
        });
      }
      if (item.needZst) {
        const bytes = await compressZstdWithCache(source, zstdLevel, cache, sourceHash);
        generatedZstd.push({
          file: item.file,
          relativePath: path.relative(clientOutputDir, `${item.file}.zst`),
          bytes,
        });
      }
    }
  };
  const requestedConcurrency = options.concurrency ?? availableParallelism();
  const concurrency = Math.max(1, Math.min(requestedConcurrency, queue.length || 1));
  const compressionPromise = Promise.all(Array.from({ length: concurrency }, worker)).then(() => ({
    generatedBrotli,
    generatedZstd,
  }));
  // Prevent unhandled rejections if the caller fails before awaiting writeTo();
  // awaiting compressionPromise inside writeTo() still surfaces any error.
  void compressionPromise.catch(() => {});

  return {
    outputUrlPaths: [...outputUrlPaths].sort(),
    async writeTo(targetDirs: readonly string[]): Promise<string[]> {
      const { generatedBrotli: brEntries, generatedZstd: zstEntries } = await compressionPromise;
      const allEntries = [...brEntries, ...zstEntries];
      const folders = new Set(allEntries.map((entry) => path.dirname(entry.relativePath)));
      await Promise.all(
        targetDirs.flatMap((dir) =>
          [...folders].map((folder) => mkdir(path.join(dir, folder), { recursive: true })),
        ),
      );
      await Promise.all(
        allEntries.flatMap((entry) =>
          targetDirs.map((dir) => writeFile(path.join(dir, entry.relativePath), entry.bytes)),
        ),
      );
      return [...existingBrotli, ...brEntries.map((entry) => entry.file)].sort();
    },
    discard() {
      void compressionPromise.catch(() => {});
    },
  };
}

/**
 * Writes a brotli copy (`<file>.br`, and `<file>.zst` when `options.zstd` is enabled and supported)
 * of every client script and stylesheet for a server that sends its static files itself. Nitro's
 * static handler sends the copy matching the client's `Accept-Encoding` and the gzip copy from
 * `compressPublicAssets` to the rest.
 *
 * Scripts and stylesheets only: brotli at max quality on every public file added seconds of CPU.
 * A `.br` or `.zst` file the app ships in `public/` is kept, as Nitro keeps one.
 *
 * `quality` overrides the default text compression quality.
 *
 * Returns the scripts and stylesheets that have a brotli copy, written now or already there. The
 * Vercel output serves exactly those copies (createFarmVercelBrotliRoutes).
 */
export async function writeFarmClientBrotliAssets(
  clientOutputDir: string,
  quality: number = DEFAULT_CLIENT_BROTLI_QUALITY,
  options: FarmClientBrotliOptions = {},
): Promise<string[]> {
  const pending = await startFarmClientBrotliAssets(clientOutputDir, quality, options);
  return pending.writeTo([clientOutputDir]);
}
