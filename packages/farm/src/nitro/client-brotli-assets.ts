import crypto from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants } from "node:zlib";

const compress = promisify(brotliCompress);

/** The client files a page loads as text before it runs. */
const SCRIPT_OR_STYLESHEET = /\.(?:m?js|css)$/;

/** Nitro compresses no public file under 1 KB; the headers would outweigh the saving. */
const MIN_COMPRESSED_BYTES = 1024;

/** Quality 8 delivers ~93% of q11 size reduction at ~50x higher throughput on Node/libuv. */
const DEFAULT_CLIENT_BROTLI_QUALITY = 8;

export interface FarmClientBrotliOptions {
  /**
   * Optional directory for content-addressed `.br` cache entries. Unchanged content-hashed client
   * chunks reuse their previously compressed bytes instead of re-running Brotli.
   */
  cacheDir?: string;
  /**
   * Maximum concurrent Brotli jobs. Background callers overlapping with disk I/O should cap this
   * below Node's default 4-thread libuv pool so `fs` operations are not queued behind compression
   * jobs.
   */
  concurrency?: number;
}

export interface PendingFarmClientBrotliAssets {
  /**
   * Every file under `clientOutputDir` as a URL path (e.g. `/chunks/page-h1a2b3c4d.js`), including
   * the `.br` copies that `writeTo()` will emit.
   */
  outputUrlPaths: string[];
  /**
   * Wait for background compression to complete and write every newly compressed `.br` file into
   * each directory in `targetDirs` (e.g. `[clientOutputDir, nitroPublicDir]`).
   */
  writeTo: (targetDirs: readonly string[]) => Promise<string[]>;
  /** Suppress unhandled rejections when the caller aborts before calling `writeTo()`. */
  discard: () => void;
}

interface CompressedBrotliEntry {
  file: string;
  relativePath: string;
  brotli: Buffer;
}

function toUrlPath(clientOutputDir: string, file: string): string {
  const relative = path.relative(clientOutputDir, file);
  return `/${relative.split(path.sep).join("/")}`;
}

async function compressWithCache(
  source: Buffer,
  quality: number,
  cacheDir?: string,
): Promise<Buffer> {
  let cacheFile: string | undefined;
  if (cacheDir) {
    const hash = crypto.createHash("sha256").update(source).digest("hex");
    cacheFile = path.join(cacheDir, `q${quality}-t-${hash}.br`);
    try {
      return await readFile(cacheFile);
    } catch {
      // Cache miss; compute and persist below.
    }
  }

  const brotli = await compress(source, {
    params: {
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_QUALITY]: quality,
      [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
    },
  });

  if (cacheFile && cacheDir) {
    const tmp = `${cacheFile}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(tmp, brotli);
      await rename(tmp, cacheFile);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }

  return brotli;
}

/**
 * Discovers which client scripts and stylesheets qualify for a brotli copy and starts compressing
 * them in the background without mutating `clientOutputDir` yet. Call `writeTo(targetDirs)` once
 * `copyPublicAssets` has finished so compression overlaps with Nitro setup and prerendering.
 */
export async function startFarmClientBrotliAssets(
  clientOutputDir: string,
  quality: number = DEFAULT_CLIENT_BROTLI_QUALITY,
  options: FarmClientBrotliOptions = {},
): Promise<PendingFarmClientBrotliAssets> {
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
  const existing = scripts.filter((file) => files.has(`${file}.br`));
  const candidates = scripts.filter((file) => !files.has(`${file}.br`));

  // Predict synchronously from file size which candidates will produce a `.br` copy so
  // `planFarmImmutableAssets` sees the exact final URL set without waiting on Brotli compression.
  const eligible: Array<{ file: string; size: number }> = [];
  await Promise.all(
    candidates.map(async (file) => {
      try {
        const info = await stat(file);
        if (info.size >= MIN_COMPRESSED_BYTES) {
          eligible.push({ file, size: info.size });
          outputUrlPaths.add(toUrlPath(clientOutputDir, `${file}.br`));
        }
      } catch {
        // Ignore files that disappeared.
      }
    }),
  );

  // Start compressing larger chunks first (queue.pop() takes from the end) so the slowest single
  // file begins immediately.
  eligible.sort((left, right) => left.size - right.size);
  const queue = eligible.map((entry) => entry.file);
  const generated: CompressedBrotliEntry[] = [];
  const worker = async (): Promise<void> => {
    while (queue.length > 0) {
      const file = queue.pop();
      if (file === undefined) return;
      const source = await readFile(file);
      if (source.length < MIN_COMPRESSED_BYTES) continue;
      const brotli = await compressWithCache(source, quality, options.cacheDir);
      generated.push({
        file,
        relativePath: path.relative(clientOutputDir, `${file}.br`),
        brotli,
      });
    }
  };
  const requestedConcurrency = options.concurrency ?? availableParallelism();
  const concurrency = Math.max(1, Math.min(requestedConcurrency, queue.length || 1));
  const compressionPromise = Promise.all(Array.from({ length: concurrency }, worker)).then(
    () => generated,
  );
  // Prevent unhandled rejections if the caller fails before awaiting writeTo();
  // awaiting compressionPromise inside writeTo() still surfaces any error.
  void compressionPromise.catch(() => {});

  return {
    outputUrlPaths: [...outputUrlPaths].sort(),
    async writeTo(targetDirs: readonly string[]): Promise<string[]> {
      const results = await compressionPromise;
      await Promise.all(
        results.flatMap((entry) =>
          targetDirs.map(async (dir) => {
            const destination = path.join(dir, entry.relativePath);
            await mkdir(path.dirname(destination), { recursive: true });
            await writeFile(destination, entry.brotli);
          }),
        ),
      );
      return [...existing, ...results.map((entry) => entry.file)].sort();
    },
    discard() {
      void compressionPromise.catch(() => {});
    },
  };
}

/**
 * Writes a brotli copy (`<file>.br`) of every client script and stylesheet for a server that
 * sends its static files itself. Nitro's static handler sends the copy to a browser that accepts
 * `br` and the gzip copy from `compressPublicAssets` to the rest.
 *
 * Scripts and stylesheets only: brotli at max quality on every public file added seconds of CPU.
 * A `.br` file the app ships in `public/` is kept, as Nitro keeps one.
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
