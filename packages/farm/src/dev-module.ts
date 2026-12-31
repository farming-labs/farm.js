import { statSync } from "node:fs";
import type {
  EnvironmentModuleGraph,
  EnvironmentModuleNode,
  EnvironmentOptions,
  Plugin,
  RunnableDevEnvironment,
  UserConfig,
  ViteDevServer,
} from "vite";

const LAZY_FARM_DEV_SERVER = Symbol.for("farm.lazyDevModuleServer");

interface LazyFarmDevServerState {
  load(): Promise<ViteDevServer>;
  getLoaded(): ViteDevServer | undefined;
  close(): Promise<void>;
}

/** @internal The environment registry is owned and closed by Vite. */
export interface FarmDevModuleServer {
  // Environment classes contain private fields. Keep this boundary structural
  // so a plugin's Vite peer can differ from core's installed Vite instance.
  environments: Record<string, unknown>;
  config?: { root?: string; experimental?: { bundledDev?: boolean } };
  [LAZY_FARM_DEV_SERVER]?: LazyFarmDevServerState;
}

/**
 * @internal Wraps a Vite server factory so production builds only boot `projectModuleServer`
 * if a module actually requires runtime evaluation (API routes, programmatic routes, dynamic
 * `getStaticPaths`, non-literal route configs, or non-React server renderers).
 */
export function createLazyFarmDevModuleServer(
  factory: () => Promise<ViteDevServer>,
  options?: { root?: string },
): ViteDevServer {
  let loaded: ViteDevServer | undefined;
  let pending: Promise<ViteDevServer> | undefined;
  let closed = false;

  const state: LazyFarmDevServerState = {
    load() {
      if (closed) return Promise.reject(new Error("The project module server is closed."));
      if (loaded) return Promise.resolve(loaded);
      pending ??= factory()
        .then((server) => {
          loaded = server;
          return server;
        })
        .catch((error) => {
          pending = undefined;
          throw error;
        });
      return pending;
    },
    getLoaded() {
      return loaded;
    },
    async close() {
      closed = true;
      // A server still booting (a failed build's route manifest was loading a module) is closed
      // once it is up; otherwise nothing would close it.
      const server = loaded ?? (await pending?.catch(() => undefined));
      await server?.close();
    },
  };

  return {
    environments: {},
    config: { root: options?.root },
    [LAZY_FARM_DEV_SERVER]: state,
  } as unknown as ViteDevServer;
}

/** @internal Returns the already-instantiated ViteDevServer if lazy, or the server itself. */
export function getLoadedFarmDevModuleServer(
  server: FarmDevModuleServer | ViteDevServer | undefined,
): ViteDevServer | undefined {
  if (!server) return undefined;
  const lazy = (server as FarmDevModuleServer)[LAZY_FARM_DEV_SERVER];
  return lazy ? lazy.getLoaded() : (server as ViteDevServer);
}

/**
 * @internal Closes `server`: a lazy one's server whether it is up or still booting, and no later
 * module evaluation boots it again.
 */
export async function closeFarmDevModuleServer(
  server: FarmDevModuleServer | ViteDevServer | undefined,
): Promise<void> {
  if (!server) return;
  const lazy = (server as FarmDevModuleServer)[LAZY_FARM_DEV_SERVER];
  if (lazy) await lazy.close();
  else await (server as ViteDevServer).close();
}

/** @internal Resolves a lazy ViteDevServer on first actual module evaluation. */
export async function resolveFarmDevModuleServer(
  server: FarmDevModuleServer,
): Promise<FarmDevModuleServer> {
  const lazy = server[LAZY_FARM_DEV_SERVER];
  return lazy ? await lazy.load() : server;
}

/**
 * @internal The SSR environment's options in development. Vite compiles the imports of a module as
 * it serves the module to the browser, and off by default for SSR, where the runner then asks for
 * them one by one: a page waited for each of its components in turn. The app's own setting wins.
 */
export function getFarmSsrDevEnvironmentOptions(userConfig: UserConfig): EnvironmentOptions {
  const preTransformRequests =
    userConfig.environments?.ssr?.dev?.preTransformRequests ??
    userConfig.server?.preTransformRequests ??
    true;
  return { dev: { preTransformRequests } };
}

/**
 * @internal Leaves a module that fails to compile ahead of time to the render that imports it, which
 * reports the error: Vite would log it a second time.
 */
export function silenceFarmSsrPreTransformErrors(server: ViteDevServer): void {
  const ssr = server.environments?.ssr;
  // Files an app lists to warm up have no render waiting for them, so Vite reports those.
  if (!ssr?.warmupRequest || server.config.server?.warmup?.ssrFiles?.length) return;
  ssr.warmupRequest = async (url) => {
    await ssr.transformRequest(url).catch(() => {});
  };
}

const failedModules = new WeakMap<object, Map<string, Promise<unknown>>>();
const startedContainers = new WeakSet<object>();

interface FarmDevPluginContainer {
  buildStart?(options?: unknown): Promise<void>;
}

/**
 * Vite runs plugins' `buildStart` when the HTTP server starts listening, but Farm loads routes
 * files and middleware from `configureServer`, earlier. Plugins such as `vite:css` keep state
 * that `buildStart` creates, so a module that imports a stylesheet failed to transform. Start
 * the shared client container first, as Vite's own init does. Once per container, so a restart's
 * new container starts too; later calls return at once.
 */
async function startPluginContainer(server: FarmDevModuleServer): Promise<void> {
  if (server.config?.experimental?.bundledDev) return;
  const container = (server.environments.client as { pluginContainer?: FarmDevPluginContainer })
    ?.pluginContainer;
  if (!container || startedContainers.has(container)) return;
  await container.buildStart?.();
  startedContainers.add(container);
}

/**
 * @internal A check that the module whose `exports` the environment's runner returned is still
 * the copy the runner keeps. A full reload of the server graph clears the runner, which evaluates
 * every module again on its next import, so a caller holding the old copy (and the modules it
 * imported, such as a UI library) would no longer match the modules a page imports.
 */
export function createFarmDevModuleCheck(
  server: FarmDevModuleServer,
  exports: unknown,
  environmentName: "ssr" | "rsc" = "ssr",
): () => boolean {
  const resolved = getLoadedFarmDevModuleServer(server) ?? server;
  const environments = resolved.environments as Record<string, unknown>;
  const modules = (environments[environmentName] as RunnableDevEnvironment | undefined)?.runner
    ?.evaluatedModules;
  // The runner keys a module by its resolved id and URL, not by the specifier it was imported by.
  const node = modules
    ? Array.from(modules.idToModuleMap.values()).find((module) => module.exports === exports)
    : undefined;
  if (!modules || !node) return () => true;
  return () => node.evaluated && modules.getModuleById(node.id) === node;
}

/** @internal Distinguishes an unsupported runtime from a module evaluation error. */
export class FarmDevEnvironmentError extends Error {}

/** @internal Load in the selected environment without sharing SSR/RSC module state. */
export async function loadFarmDevModule<T = Record<string, any>>(
  server: FarmDevModuleServer,
  id: string,
  environmentName: "ssr" | "rsc" = "ssr",
): Promise<T> {
  const resolved = await resolveFarmDevModuleServer(server);
  const environment = resolved.environments[environmentName] as RunnableDevEnvironment | undefined;
  // Use the runner capability rather than instanceof: plugins can provide an
  // environment from a separate Vite installation. Do not create a second runner
  // or silently execute a remote runtime's modules inside Node.
  const runner = environment?.runner;
  if (!environment || !runner || typeof runner.import !== "function") {
    throw new FarmDevEnvironmentError(
      `[Farm.js] Cannot load ${JSON.stringify(id)}: the "${environmentName}" development environment must provide a module runner. Remote runtimes require a request/response adapter.`,
    );
  }
  try {
    await startPluginContainer(resolved);
    return await runner.import<T>(id);
  } catch (error) {
    // The runner no longer writes the legacy graph's ssrError field. Remember
    // settled failures so creating a missing dependency can retry its importers.
    // Do not wait for unrelated imports that are still evaluating.
    const failures = failedModules.get(environment) ?? new Map<string, Promise<unknown>>();
    failedModules.set(environment, failures);
    await Promise.all(
      [...(runner.evaluatedModules?.idToModuleMap.values() ?? [])]
        .filter((module) => module.evaluated && module.promise)
        .map(async (module) => {
          try {
            await module.promise;
          } catch {
            failures.set(module.id, module.promise!);
          }
        }),
    );
    throw error;
  }
}

/**
 * @internal Compiles a module that `loadFarmDevModule` loads next, without running it. A failure is
 * left for that load to report.
 */
export async function compileFarmDevModule(server: FarmDevModuleServer, id: string): Promise<void> {
  const environments = getLoadedFarmDevModuleServer(server)?.environments;
  // The first load starts the plugins, which a module must not be compiled before.
  const container = (environments?.client as { pluginContainer?: object } | undefined)
    ?.pluginContainer;
  if (!container || !startedContainers.has(container)) return;
  await environments!.ssr?.transformRequest?.(id).catch(() => {});
}

/**
 * @internal Sent to the dev client after an edit to a module that both browser code and a page or
 * layout the server renders import: `{ pages, shared }`, the page modules that render it, and
 * whether a layout or another module that is not a page does.
 */
export const FARM_DEV_SERVER_EDIT_EVENT = "farm:server-edit";

const toPosixFile = (filePath: string) => filePath.replace(/\\/g, "/");

/**
 * @internal The `targets` that import `file` in a graph, directly or through other modules. An
 * import through one of `boundaries` does not count.
 */
export function findFarmDevDependents(
  graph: Pick<EnvironmentModuleGraph, "getModulesByFile">,
  file: string,
  targets: ReadonlySet<string>,
  boundaries?: ReadonlySet<string>,
): string[] {
  const byFile = new Map([...targets].map((target) => [toPosixFile(target), target]));
  const stops = new Set([...(boundaries ?? [])].map(toPosixFile));
  const reached = new Set<string>();
  const seen = new Set<EnvironmentModuleNode>();
  const queue = [...(graph.getModulesByFile(toPosixFile(file)) ?? [])];
  while (queue.length > 0) {
    const node = queue.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    const nodeFile = node.file ? toPosixFile(node.file) : undefined;
    if (nodeFile && stops.has(nodeFile)) continue;
    const target = nodeFile ? byFile.get(nodeFile) : undefined;
    if (target) reached.add(target);
    queue.push(...node.importers);
  }
  return [...reached];
}

/**
 * @internal Invalidates `file` and the SSR modules that import it, up to an importer that accepts
 * its updates, when that chain reaches one of `targets` (modules whose exports something still
 * holds, such as API route handlers), so importing a target next runs the new code. Returns the
 * targets reached; with none, it leaves the graph to Vite.
 */
export function invalidateFarmDevDependents(
  server: FarmDevModuleServer,
  file: string,
  targets: ReadonlySet<string>,
  environmentName: "ssr" | "rsc" = "ssr",
): string[] {
  const environment = server.environments[environmentName] as RunnableDevEnvironment | undefined;
  const graph = environment?.moduleGraph;
  if (!graph || targets.size === 0) return [];
  const reached = findFarmDevDependents(graph, file, targets);
  if (reached.length > 0) invalidateFarmDevImporters(server, file, environmentName);
  return reached;
}

/**
 * @internal Invalidates `file` and the SSR modules that import it, up to an importer that accepts
 * its updates. The module runner evaluates them again on their next import: Vite can compile a
 * module ahead of that import, and the runner then takes the copy it holds for current.
 */
export function invalidateFarmDevImporters(
  server: FarmDevModuleServer,
  file: string,
  environmentName: "ssr" | "rsc" = "ssr",
): void {
  const environment = server.environments[environmentName] as RunnableDevEnvironment | undefined;
  const graph = environment?.moduleGraph;
  if (!graph) return;
  // Stop where Vite's own invalidation stops: an importer that accepts the module's updates (an
  // HMR boundary) keeps its state, so a content index that only loads pages stays evaluated.
  const stale = new Set<EnvironmentModuleNode>();
  const staleQueue = [...(graph.getModulesByFile(toPosixFile(file)) ?? [])];
  while (staleQueue.length > 0) {
    const node = staleQueue.pop()!;
    if (stale.has(node)) continue;
    stale.add(node);
    for (const importer of node.importers) {
      if (!importer.acceptedHmrDeps.has(node)) staleQueue.push(importer);
    }
  }
  const evaluatedModules = environment.runner?.evaluatedModules;
  for (const node of stale) {
    graph.invalidateModule(node);
    const evaluated = node.id ? evaluatedModules?.getModuleById(node.id) : undefined;
    if (evaluated) evaluatedModules!.invalidateModule(evaluated);
  }
}

/**
 * @internal Farm imports each route module, API handler and middleware file itself, so nothing in
 * the server graph imports one. Vite answers the deletion of such a module with a full reload, and
 * the module runner then imports the module's entries again: the deleted file, which fails and
 * logs "An error happened during full reload". Route and middleware discovery already drop the
 * file, so reload nothing: until they do, a request still gets the module's last copy instead of an
 * error, and a file created at the same path is a `create` update that loads its new source. A
 * deleted module that something imports still reloads, since importing its importer fails for real.
 */
export function farmDevDeletedEntriesPlugin(): Plugin {
  return {
    name: "farm:dev-deleted-entries",
    applyToEnvironment: (environment) => environment.name === "ssr" || environment.name === "rsc",
    hotUpdate: {
      // Other plugins see the deleted module before this one leaves nothing to reload.
      order: "post",
      handler({ type, modules }) {
        if (type !== "delete" || modules.length === 0) return;
        if (modules.some((node) => node.importers.size > 0)) return;
        return [];
      },
    },
  };
}

/**
 * @internal Holds an update while the saved file is empty. An editor that saves in place empties
 * the file first, and the watcher can report the edit before the new content lands. The page then
 * reloads into the empty file: an error page, or an element without the classes it composes. The
 * content sends a second reload, but one that arrives before that page's socket opens is lost, and
 * the page stays that way. Vite's read() waits up to 100ms for the content.
 *
 * Any other update has to go on without waiting. Vite has dropped the file's modules by now, and
 * the module runner hears of it only after the hooks. A request that starts in between renders
 * while the runner's reload clears its modules, and fails.
 */
export function farmDevSavedFilesPlugin(): Plugin {
  return {
    name: "farm:dev-saved-files",
    hotUpdate: {
      // Before any other plugin, and Vite's own update, reads the file.
      order: "pre",
      handler({ type, file, read }) {
        if (type !== "update" || !isEmptyFile(file)) return;
        // A file that is gone again has its own `delete` update.
        return Promise.resolve(read()).then(
          () => {},
          () => {},
        );
      },
    },
  };
}

function isEmptyFile(file: string): boolean {
  try {
    return statSync(file).size === 0;
  } catch {
    return false;
  }
}

/** @internal Retry failed imports after a file appears, preserving healthy modules. */
export function invalidateFailedFarmDevModules(server: FarmDevModuleServer): void {
  for (const entry of Object.values(server.environments)) {
    const environment = entry as RunnableDevEnvironment;
    const failures = failedModules.get(environment);
    if (!failures?.size) continue;
    const runner = environment.runner;
    for (const [id, failed] of failures) {
      const evaluated = runner.evaluatedModules.getModuleById(id);
      // HMR may already have recovered it; do not invalidate fresh module state.
      if (evaluated?.promise !== failed) continue;
      const transformed = environment.moduleGraph.getModuleById(id);
      if (transformed) environment.moduleGraph.invalidateModule(transformed);
      if (evaluated) runner.evaluatedModules.invalidateModule(evaluated);
    }
    failures.clear();
  }
}
