import { execFile, type ChildProcess } from "node:child_process";
import path from "node:path";
import {
  createFarmCompileCacheLauncher,
  FARM_COMPILE_CACHE_DIR,
  FARM_COMPILE_CACHE_WARM_SOURCE,
  FARM_SERVER_MODULE_FILE,
} from "./node-server-entry";

/**
 * Put the compile-cache launcher at `index.mjs` and move Nitro's built server beside it,
 * so `node .output/server/index.mjs` keeps working and starts from V8's code cache.
 *
 * A build that already installed the launcher (a rebuild into the same directory) is left
 * alone rather than wrapping the launcher in itself.
 */
export async function installFarmCompileCacheLauncher(
  serverDir: string,
  fs: typeof import("fs/promises"),
): Promise<boolean> {
  const entryPath = path.join(serverDir, "index.mjs");
  const serverPath = path.join(serverDir, FARM_SERVER_MODULE_FILE);
  const entry = await fs.readFile(entryPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (entry === null) return false;
  if (entry.includes(`./${FARM_SERVER_MODULE_FILE}`)) return false;

  await fs.rename(entryPath, serverPath);
  await fs.writeFile(entryPath, createFarmCompileCacheLauncher(FARM_SERVER_MODULE_FILE));
  // A cache from an earlier build describes code this one replaced. Node would reject
  // those entries anyway; removing them keeps the output from carrying dead bytes.
  const cacheDir = path.join(serverDir, FARM_COMPILE_CACHE_DIR);
  await fs.rm(cacheDir, { recursive: true, force: true });
  // Created now, empty, so the server's first start writes inside it and leaves the rest of
  // the output as the build wrote it: the build cache reuses the build only while it is.
  await fs.mkdir(cacheDir);
  return true;
}

export type FarmCompileCacheWarmResult =
  | { status: "compiled"; modules: number; skipped: string[]; portable: boolean }
  /** `NODE_DISABLE_COMPILE_CACHE` is set, or the build does not run on Node. */
  | { status: "off"; reason: string }
  | { status: "failed"; reason: string };

export interface FarmCompileCacheWarmer {
  /** Fill the code cache of a finished server, which has the launcher. Call it once. */
  warm(serverDir: string, fs: typeof import("fs/promises")): Promise<FarmCompileCacheWarmResult>;
  /** End the process. A build that fails before `warm` would leave it waiting. */
  stop(): void;
}

/**
 * Fill the launcher's code cache at build time, so the server's first start reads it too: for a
 * container started from an image, every start is a first start.
 *
 * A separate Node process does it, because a process enables one compile cache and loads each
 * module once. It starts now and waits for `warm`, so a build that calls this while it still
 * bundles does not wait for Node to start. Nothing depends on the result. When it fails, the folder
 * is left empty and the server writes the cache when it first starts, as it did before.
 */
export function startFarmCompileCacheWarmer(): FarmCompileCacheWarmer {
  if (process.versions.bun || process.versions.deno) {
    return {
      warm: async () => ({ status: "off", reason: "The build does not run on Node." }),
      stop() {},
    };
  }
  const env = { ...process.env };
  // The launcher ignores the output's folder when NODE_COMPILE_CACHE is set, but the deployment
  // decides that, not the machine that builds it.
  delete env.NODE_COMPILE_CACHE;
  // Preloads belong to the app's runtime, and none of its code runs here.
  delete env.NODE_OPTIONS;
  let child!: ChildProcess;
  const output = new Promise<string>((resolve, reject) => {
    child = execFile(
      process.execPath,
      ["--input-type=module", "--eval", FARM_COMPILE_CACHE_WARM_SOURCE],
      { env, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout),
    );
  });
  // `warm` reports a process that failed. Until it is called, nothing waits for the output.
  output.catch(() => {});
  // Writing to a process that already ended fails here too, and `output` has the reason.
  child.stdin!.on("error", () => {});

  return {
    async warm(serverDir, fs) {
      let result: FarmCompileCacheWarmResult;
      try {
        child.stdin!.end(serverDir);
        result = JSON.parse((await output).trim().split("\n").at(-1) ?? "");
      } catch (error) {
        result = {
          status: "failed",
          reason: error instanceof Error ? error.message : String(error),
        };
      }
      if (result.status === "failed") {
        // Node checks every entry before it uses one, but a run that failed part way leaves bytes
        // the output has no use for.
        const cacheDir = path.join(serverDir, FARM_COMPILE_CACHE_DIR);
        await fs.rm(cacheDir, { recursive: true, force: true });
        await fs.mkdir(cacheDir);
      }
      return result;
    },
    stop() {
      child.kill();
    },
  };
}

/** Fill the code cache of a server that is already built. */
export function prewarmFarmCompileCache(
  serverDir: string,
  fs: typeof import("fs/promises"),
): Promise<FarmCompileCacheWarmResult> {
  return startFarmCompileCacheWarmer().warm(serverDir, fs);
}
