import { createServer, type InlineConfig, type Plugin, type ViteDevServer } from "vite";
import { FarmRuntimeShutdownError, type PluginManager } from "../plugin";
import type { FarmInstrumentationLifecycle } from "../instrumentation";
import { logger } from "../utils";

/**
 * Upper bound on waiting for Vite's own close. Vite 5.4 can strand its plugin
 * container's in-flight promises when closed after dependency discovery has
 * started (#1263); farm's shutdown must not inherit that hang.
 */
const VITE_CLOSE_TIMEOUT_MS = 10_000;

/**
 * The environments of each first server generation `createViteDevServer` returned. Vite closes a
 * server whose construction fails before it rejects, through the close wrappers already installed
 * on it, so Farm.js's runtime is not that server's to close until Farm.js has received it.
 */
const returnedGenerations = new WeakSet<ViteDevServer["environments"]>();

export async function createViteDevServer(config: InlineConfig): Promise<ViteDevServer> {
  const server = await createServer(config);
  returnedGenerations.add(server.environments);
  return server;
}

type VitePendingRequest = {
  request: Promise<unknown>;
};

/**
 * Vite starts an environment's dependency optimizer when the server listens. Until then nothing
 * processes the dependencies a transform discovers, and the requests that load them wait for the
 * optimizer's own close to release them. Waiting for those before Vite's close would never end.
 */
function startedEnvironments(server: ViteDevServer) {
  return Object.values(server.environments ?? {}).filter(
    ({ depsOptimizer }) => depsOptimizer?.initState !== "idle",
  );
}

async function settleViteDepsOptimizers(server: ViteDevServer): Promise<void> {
  // Vite 8 can cancel an optimizer without awaiting its active Rolldown write.
  // Let discovery finish before collecting processing promises: the scan can
  // add dependencies that have no pending transform in the request registry.
  await Promise.allSettled(
    startedEnvironments(server).map(async ({ depsOptimizer }) => {
      await depsOptimizer?.scanProcessing;
      await Promise.allSettled(
        Object.values(depsOptimizer?.metadata.discovered ?? {}).map((dep) => dep.processing),
      );
    }),
  );
}

/**
 * Vite's restart closes the live generation without this drain. A dependency build that started
 * after the startup scan, once the static import crawl has ended, is not cancelled by that close
 * and keeps writing into the project after close() resolves. Let it finish first, bounded like
 * close() so a stuck optimizer cannot block the restart that would replace it.
 */
async function settleViteDepsOptimizersBeforeRestart(server: ViteDevServer): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), VITE_CLOSE_TIMEOUT_MS);
    timer.unref?.();
  });
  try {
    const outcome = await Promise.race([settleViteDepsOptimizers(server), timedOut]);
    if (outcome === "timeout") {
      logger.warn(
        `Vite's dependency optimizer did not settle within ${VITE_CLOSE_TIMEOUT_MS}ms; restarting without it`,
      );
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function drainVitePendingWork(server: ViteDevServer): Promise<void> {
  const environments = startedEnvironments(server);
  await settleViteDepsOptimizers(server);
  // Each Vite environment waits for this registry while it closes its plugin
  // container and dependency optimizer. That order can strand
  // optimized-dependency loads: the optimizer is gone, but the plugin hook
  // still awaits its processing promise. Drain every registry first while the
  // optimizers can finish; a request in one environment can start another.
  const registries = environments.map(
    (environment) =>
      (environment as { _pendingRequests?: Map<string, VitePendingRequest> })._pendingRequests,
  );
  const pending = () => registries.flatMap((registry) => (registry ? [...registry.values()] : []));

  for (let requests = pending(); requests.length > 0; requests = pending()) {
    await Promise.allSettled(requests.map(({ request }) => request));
  }
}

/** Close Vite even during partial construction, without stranding Farm's cleanup. */
export async function closeViteDevServer(
  server: ViteDevServer,
  closeViteServer: () => Promise<void>,
): Promise<void> {
  const closingHttpServer = server.httpServer;
  const closingWatcher = server.watcher;
  const closingWebSocket = server.ws;
  // Vite's close() can deadlock after the client entry has been transformed:
  // pending bare imports can wait for an optimizer that close cancels (#1263).
  // Drain first, but keep Farm's own teardown bounded if Vite cannot settle.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), VITE_CLOSE_TIMEOUT_MS);
    timer.unref?.();
  });
  try {
    const outcome = await Promise.race([
      (async () => {
        await drainVitePendingWork(server);
        await closeViteServer();
        return "closed" as const;
      })(),
      timedOut,
    ]);
    if (outcome === "timeout") {
      logger.error(
        `Vite server close did not settle within ${VITE_CLOSE_TIMEOUT_MS}ms; ` +
          "continuing shutdown without it (https://github.com/farming-labs/farm.js/issues/1263)",
      );
      // Best effort, all idempotent: stop serving even if a container is stranded.
      await Promise.allSettled([
        new Promise<void>((resolve) => {
          if (!closingHttpServer || !closingHttpServer.listening) return resolve();
          closingHttpServer.close(() => resolve());
        }),
        Promise.resolve(closingWatcher?.close?.()).catch(() => {}),
        Promise.resolve(closingWebSocket?.close?.()).catch(() => {}),
      ]);
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * One Farm runtime spans Vite's server generations. configureServer runs again
 * on native restart, so install the public close/restart wrappers each time.
 */
export function createFarmDevLifecyclePlugin(
  pluginManager: PluginManager,
  instrumentation: FarmInstrumentationLifecycle | null,
): Plugin {
  let runtimeServer: ViteDevServer | undefined;
  let firstGeneration: ViteDevServer["environments"] | undefined;
  const pendingRestarts = new Set<Promise<void>>();
  // A failed restart may construct a candidate without adopting it. Resolve
  // the native closer by the live environment set, not the latest candidate.
  const viteClosers = new WeakMap<ViteDevServer["environments"], () => Promise<void>>();

  /**
   * Tear the whole dev runtime down once, collecting every failure.
   *
   * Plugin disposers own real resources — database pools, queue consumers —
   * so a caller awaiting close() has to be able to await them too, and a
   * failure has to surface instead of disappearing into an event listener.
   */
  let shutdownPromise: Promise<void> | undefined;
  const shutdownFarmDevRuntime = (server: ViteDevServer): Promise<void> => {
    shutdownPromise ??= (async () => {
      // A native restart replaces Vite's environments on this same server.
      // Finish that handoff before closing its current generation.
      await Promise.allSettled(pendingRestarts);
      const closeViteServer = viteClosers.get(server.environments)!;
      const failures: Array<{ label: string; error: unknown }> = [];
      const step = async (label: string, run: () => Promise<unknown> | undefined) => {
        try {
          await run();
        } catch (error) {
          failures.push({ label, error });
        }
      };

      // Finish Vite's active optimizer and transforms, stop serving, release
      // what the plugins hold, then flush telemetry last so shutdown problems
      // are still reported.
      await step("Vite server close", () => closeViteDevServer(server, closeViteServer));
      await step("Plugin runtime shutdown", () => pluginManager.closeRuntime("dev-server-closed"));
      if (instrumentation) {
        await step("Instrumentation shutdown", () => instrumentation.shutdown());
      }

      // A single failure propagates unchanged so existing callers keep the
      // error they already handle; several are aggregated with their stage.
      if (failures.length === 1) throw failures[0]!.error;
      if (failures.length > 1) {
        throw new FarmRuntimeShutdownError(
          `Dev server shutdown failed during ${failures.map(({ label }) => label).join(", ")}`,
          failures.map(({ error }) => error),
        );
      }
    })();
    return shutdownPromise;
  };

  return {
    name: "farm:dev-lifecycle",
    configureServer: {
      order: "post",
      handler(server) {
        // Capture app-provided close wrappers after configureServer hooks have
        // installed them, matching Farm's original outer shutdown ownership.
        return () => {
          // Vite keeps this public server identity across successful restarts.
          // A candidate that fails construction must not take runtime ownership.
          runtimeServer ??= server;
          firstGeneration ??= server.environments;
          const owner = runtimeServer;
          const environments = server.environments;
          const closeViteServer = server.close.bind(server);
          viteClosers.set(environments, closeViteServer);
          server.close = () =>
            // A restart's Object.assign makes an adopted generation's environments the owner's.
            // Any other generation is one Vite is closing because its construction failed: a
            // replacement that never served, or a first start whose runtime createServer
            // releases after reporting the error.
            owner.environments === environments && returnedGenerations.has(firstGeneration!)
              ? shutdownFarmDevRuntime(owner)
              : closeViteDevServer(server, closeViteServer);

          const restartViteServer = server.restart.bind(server);
          server.restart = async (forceOptimize) => {
            if (shutdownPromise) {
              throw new Error("Cannot restart the Farm dev server during or after shutdown");
            }
            // Retain Vite's coalescing and forceOptimize behavior. The shared set
            // also covers calls made through a replacement generation's wrapper.
            const restart = settleViteDepsOptimizersBeforeRestart(owner).then(() =>
              restartViteServer(forceOptimize),
            );
            pendingRestarts.add(restart);
            try {
              await restart;
            } finally {
              pendingRestarts.delete(restart);
            }
          };

          // After a restart, ignore retired/candidate HTTP listeners. A direct
          // HTTP close still owns final cleanup, even if a concurrent restart fails
          // and leaves the closed listener as the current generation.
          const httpServer = server.httpServer;
          httpServer?.once("close", () => {
            const closeIfCurrent = () => {
              if (owner.httpServer !== httpServer) return;
              shutdownFarmDevRuntime(owner).catch((error) => {
                logger.warn(`Dev server shutdown failed: ${error}`);
              });
            };
            if (pendingRestarts.size > 0) {
              void Promise.allSettled(pendingRestarts).then(closeIfCurrent);
            } else {
              closeIfCurrent();
            }
          });
        };
      },
    },
  };
}
