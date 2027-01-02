import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FarmConfig } from "@farm.js/core";

type CoreServerModule = typeof import("@farm.js/core/internal/dev-server");

export async function startDevServer(
  config: FarmConfig = {},
  port?: number,
  host?: string | boolean,
  /**
   * Start a new server on the same port when farm.config.ts changes, so the edit applies, and
   * hand it to `onRestart`. A caller that wraps the server's `close` (as `--mobile` does to stop
   * Metro) wraps each new one too, and skips its own cleanup while `__farmRestarting` is set.
   */
  restart?: {
    onRestart(
      server: Awaited<ReturnType<typeof import("@farm.js/core/server").startDevServer>>,
    ): void;
  },
) {
  const { startDevServer: startFarmDevServer } = await importCoreServer(
    path.resolve(config.root ?? process.cwd()),
  );
  return startFarmDevServer(config, port, {
    host,
    restartOnConfigChange: restart !== undefined,
    onRestart: restart?.onRestart,
    // Core calls this only for an app with `serverComponents`. Loading it lazily keeps
    // every other `farm dev` from loading the CLI's CommonJS copy of core beside the server's own.
    ensureServerComponentsPackages: async (userConfig: unknown, root: string) => {
      const { ensureFarmRscPackages } = await import("./rsc-packages");
      return ensureFarmRscPackages(userConfig as Record<string, any>, root);
    },
  });
}

/**
 * Logs an error that nothing in the app caught, and keeps the dev server running, as a built
 * server does. Node otherwise ends the process for one rejected promise that nobody waits for.
 *
 * For the `farm dev` commands, which own the process. They call it before the start, because the
 * server answers requests a little earlier than the start ends. While no server listens, such an
 * error still ends the process, since the start may never end. The returned function says that it
 * has: a restart after a config edit then has no listening server for a moment.
 *
 * Any listening server counts, also one that a plugin opened for itself. The start then goes on
 * with the error in the log. With `--unhandled-rejections=warn` Node itself reports a rejection
 * and goes on, so this listener does not see it.
 */
export function keepRunningAfterUncaughtErrors(): () => void {
  let started = false;
  process.on("uncaughtException", (error, origin) => {
    const kind =
      origin === "unhandledRejection" ? "Unhandled promise rejection" : "Uncaught exception";
    console.error(`[farm] ${kind}:`, error);
    started ||= process.getActiveResourcesInfo().includes("TCPServerWrap");
    if (!started) process.exit(1);
  });
  return () => {
    started = true;
  };
}

interface InstalledCore {
  directory: string;
  manifest: { version?: string; exports?: Record<string, unknown> };
}

/**
 * The app's own `@farm.js/core/server`. The CLI pins core to its own release, so an app that
 * installed another core version gets a second copy for the CLI; the dev server then has to run
 * the copy the app's config and modules import, or the process loads core twice and the server
 * runs a different version than the app. The CLI's copy serves an app that has none of its own.
 */
async function importCoreServer(root: string): Promise<CoreServerModule> {
  const app = findInstalledCore(root);
  const own = findInstalledCore(moduleDirectory());
  if (app && own && app.directory !== own.directory) {
    const entry =
      resolveImportEntry(app.manifest.exports?.["./internal/dev-server"]) ??
      resolveImportEntry(app.manifest.exports?.["./server"]);
    if (entry) {
      if (app.manifest.version !== own.manifest.version) {
        console.warn(
          `[farm] Running the app's @farm.js/core ${app.manifest.version ?? "(unknown version)"}; ` +
            `@farm.js/cli ships with core ${own.manifest.version ?? "(unknown version)"}. ` +
            `Install matching versions of @farm.js/core and @farm.js/cli.`,
        );
      }
      return import(pathToFileURL(path.join(app.directory, entry)).href);
    }
  }
  return import("@farm.js/core/internal/dev-server");
}

/** This file's directory, in the CommonJS and the ES module build. */
function moduleDirectory(): string {
  return typeof __dirname === "string" ? __dirname : path.dirname(fileURLToPath(import.meta.url));
}

/** The `@farm.js/core` Node resolves from `from`, by its real directory. */
function findInstalledCore(from: string): InstalledCore | null {
  for (let directory = path.resolve(from); ; directory = path.dirname(directory)) {
    const candidate = path.join(directory, "node_modules", "@farm.js", "core");
    try {
      const real = fs.realpathSync(candidate);
      const manifest = JSON.parse(fs.readFileSync(path.join(real, "package.json"), "utf8"));
      return { directory: real, manifest };
    } catch {
      // Not installed here (or unreadable): keep walking up, as Node's lookup does.
    }
    if (path.dirname(directory) === directory) return null;
  }
}

/** The ES module file an `exports` entry names for `import`; a fallback array's first that does. */
function resolveImportEntry(target: unknown): string | null {
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    for (const candidate of target) {
      const entry = resolveImportEntry(candidate);
      if (entry) return entry;
    }
    return null;
  }
  if (!target || typeof target !== "object") return null;
  const conditions = target as Record<string, unknown>;
  return resolveImportEntry(conditions.import) ?? resolveImportEntry(conditions.default);
}
