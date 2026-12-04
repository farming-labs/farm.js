import {
  readFarmServerComponentsConfig,
  resolveFarmServerComponentsMode,
} from "../server-components-mode";
import type { ViteDevServer } from "vite";
import { resolveFarmPlatform, validateFarmDesktopConfig } from "../desktop/config";
import { farmDesktopDevGuardPlugin } from "../desktop/dev-guard-plugin";
import type { FarmConfig } from "../types";
import {
  farmI18nClientBridgePlugin,
  farmIslandContainersPlugin,
  farmNavigationPlugin,
  farmPlugin,
  farmServerOnlyEntriesPlugin,
} from "../vite";
import { logger } from "../utils";
import { readSchemaTables } from "../schema-owner";
import {
  isResolvedFarmConfig,
  loadConfig,
  resolveConfig,
  type FarmUserConfig,
  type ResolvedFarmConfig,
} from "../config";
import { setEnv, type EnvParser } from "../env";
import { PluginManager } from "../plugin";
import {
  closeViteDevServer,
  createFarmDevLifecyclePlugin,
  createViteDevServer,
} from "./dev-lifecycle";
import { farmEnvironmentFunctionsPlugin } from "../environment-vite";
import fs from "fs";
import path from "path";
import { farmDevServerStylesheetsPlugin } from "./dev-styles";
import {
  createRedirectsPlugin,
  createHeadersPlugin,
  createRewritesPlugin,
  createCompressionPlugin,
} from "../plugins";
import {
  _farmWebMCPReportsEnabled,
  createFarmInfraAnalyticsPlugin,
} from "../plugins/infra-analytics";
import {
  createFarmClientOptimizeDepsConfig,
  createFarmClientOptimizeDepsEntries,
  mergeFarmViteConfig,
} from "./vite-config";
import { FARM_VERSION } from "../version";
import { hasPolyroutePlugin, isPolyrouteRouteFileName } from "../api/route-files";
import { getFarmAppDirectories } from "../layers";
import { createCliColors } from "../cli-colors";
import { createFarmThemeCssPlugin } from "../theme/vite";
import { loadTailwindVitePlugin } from "../build/tailwind";
import { loadFarmDocsEngine } from "../docs/engine";
import { resolveFarmImageProviderForRuntime } from "../image-runtime";
import {
  createFarmInstrumentationLifecycle,
  loadFarmInstrumentation,
  resolveFarmInstrumentationFile,
  type FarmInstrumentationLifecycle,
} from "../instrumentation";
import { isReactRenderer, loadFarmRendererVitePlugins, resolveFarmRenderer } from "../renderer";
import { createFarmReactRefreshPlugins } from "../react-refresh";
import { createFarmDevLoopbackPlugin } from "./dev-loopback";
import type { FarmDeferredDevSetup } from "../dev/deferred-setup";

export const DEFAULT_FARM_DEV_SERVER_PORT = 3000;

// Farm.js branding plugin for createServer
function createBrandingPlugin() {
  let serverStarted = false;
  let startTime = Date.now();

  return {
    name: "farm:branding",
    enforce: "pre" as const,
    configureServer(server: ViteDevServer) {
      startTime = Date.now();

      const originalListen = server.listen.bind(server);
      server.listen = async (port?: number, ...args: any[]) => {
        const result = await originalListen(port, ...args);
        if (!serverStarted) {
          serverStarted = true;
          const elapsed = Date.now() - startTime;
          const address = server.httpServer?.address();
          const resolvedPort =
            typeof address === "object" && address
              ? address.port
              : server.config.server.port || port || 3000;

          const pc = createCliColors();
          console.log("");
          console.log(
            `  ${pc.bold(pc.green("Farm.js"))} ${pc.dim(`v${FARM_VERSION}`)} ${pc.dim(`ready in ${elapsed}ms`)}`,
          );
          console.log("");
          console.log(
            `  ${pc.dim("➜")}  ${pc.bold("Local:")}   ${pc.cyan(`http://localhost:${resolvedPort}/`)}`,
          );
          const network = server.resolvedUrls?.network ?? [];
          for (const url of network) {
            console.log(`  ${pc.dim("➜")}  ${pc.bold("Network:")} ${pc.cyan(url)}`);
          }
          if (network.length === 0) {
            console.log(
              `  ${pc.dim("➜")}  ${pc.bold("Network:")} ${pc.dim("use --host to expose")}`,
            );
          }
          console.log("");
        }
        return result;
      };
    },
  };
}

function hasProjectPostcssConfig(root: string): boolean {
  const candidates = [
    "postcss.config.js",
    "postcss.config.cjs",
    "postcss.config.mjs",
    "postcss.config.ts",
    "postcss.config.json",
    ".postcssrc",
    ".postcssrc.json",
    ".postcssrc.js",
    ".postcssrc.cjs",
    ".postcssrc.mjs",
    ".postcssrc.ts",
  ];

  return candidates.some((file) => fs.existsSync(path.join(root, file)));
}

function createDevDependencyStubsPlugin() {
  const stubs: Record<string, string> = {
    "supports-color":
      "const disabled = false; export default { stdout: disabled, stderr: disabled }; export const stdout = disabled; export const stderr = disabled;",
  };

  return {
    name: "farm:dev-dependency-stubs",
    enforce: "pre" as const,
    resolveId(id: string) {
      if (id in stubs) {
        return `\0farm-dev-dependency-stub:${id}`;
      }
      return null;
    },
    load(id: string) {
      if (!id.startsWith("\0farm-dev-dependency-stub:")) {
        return null;
      }

      const moduleName = id.slice("\0farm-dev-dependency-stub:".length);
      return stubs[moduleName] || null;
    },
  };
}

/**
 * A --port flag outranks the app's config. It goes into the config, not only
 * listen(), because Vite rebuilds the server from config when it restarts (an
 * edited .env does that) and would otherwise move to the configured port.
 */
function withPortFlag(vite: FarmConfig["vite"], port: number | undefined): FarmConfig["vite"] {
  return port === undefined ? vite : { ...vite, server: { ...vite?.server, port } };
}

/** A --host flag outranks the app's config, and is kept in the config for restarts like --port. */
function withHostFlag(
  vite: FarmConfig["vite"],
  host: string | boolean | undefined,
): FarmConfig["vite"] {
  return host === undefined ? vite : { ...vite, server: { ...vite?.server, host } };
}

function inlineEnvScope(scope: Record<string, unknown> | undefined) {
  return Object.fromEntries(
    Object.entries(scope || {}).map(([key, value]) => [
      key,
      typeof value === "function" ||
      (value && typeof value === "object" && "parse" in value && typeof value.parse === "function")
        ? (value as EnvParser)
        : () => value,
    ]),
  );
}

async function resolveInlineConfig(
  config: FarmConfig,
  mode: "development" | "production",
): Promise<ResolvedFarmConfig> {
  // Programmatic callers can pass resolveConfig's output. Re-resolving it would
  // parse environment values again and duplicate layer/integration plugins.
  if (isResolvedFarmConfig(config)) {
    setEnv(config.env);
    return { ...config };
  }

  // The runtime config type also permits individually resolved fields. Keep
  // their ownership and disabled state instead of treating them as user input.
  const docs = config.docs;
  const resolvedDocs =
    docs && typeof docs === "object" && "enabled" in docs && "entry" in docs && "config" in docs
      ? docs
      : undefined;
  const i18n = config.i18n;
  const resolvedI18n = i18n && "enabled" in i18n ? i18n : undefined;
  const auth = config.auth;
  const resolvedAuth =
    auth &&
    typeof auth === "object" &&
    typeof auth.emailAndPassword === "object" &&
    "enabled" in auth.emailAndPassword
      ? auth
      : undefined;
  const resolved = await resolveConfig(
    {
      ...config,
      ...(resolvedDocs ? { docs: false } : {}),
      ...(resolvedI18n ? { i18n: false } : {}),
      ...(resolvedAuth ? { auth: false } : {}),
      ...(config.layers ? { extends: [] } : {}),
      // FarmConfig also accepts literal runtime env values. Adapt only inline
      // input; file/layer config keeps the normal parser validation contract.
      env: config.env && {
        server: inlineEnvScope(config.env.server),
        public: inlineEnvScope(config.env.public),
      },
    },
    mode,
  );
  if (resolvedDocs) resolved.docs = resolvedDocs as ResolvedFarmConfig["docs"];
  if (resolvedI18n) resolved.i18n = resolvedI18n;
  if (resolvedAuth) resolved.auth = resolvedAuth as ResolvedFarmConfig["auth"];
  if (config.layers) {
    resolved.extends = config.extends || [];
    resolved.layers = [...config.layers];
  }
  return resolved;
}

/**
 * A web session still catches a malformed static `desktop` block. A function-valued block is
 * only called by `--desktop`.
 */
function checkWebDesktopBlock(desktop: unknown): void {
  if (desktop === undefined || typeof desktop === "function") return;
  if (resolveFarmPlatform() === "web") validateFarmDesktopConfig(desktop);
}

/**
 * Create a Vite development server with Farm.js integration
 */
export async function createServer(
  config: FarmConfig | FarmUserConfig = {},
  options: {
    port?: number;
    /**
     * Vite's `server.host`: `true` or `"0.0.0.0"` listens on every interface, for an emulator or a
     * device on the LAN. Unset, the server stays on loopback (`127.0.0.1` and `::1`).
     */
    host?: string | boolean;
    /**
     * Installs what `serverComponents` needs before the server starts. The CLI passes
     * it; core stays free of package-manager orchestration.
     */
    ensureServerComponentsPackages?: (
      config: FarmConfig | FarmUserConfig,
      root: string,
    ) => Promise<unknown>;
    /**
     * @internal Return once Vite is created and finish Farm's setup in the background, so the
     * caller can open the port first. `startDevServer` passes it and awaits the setup after
     * listening; requests that arrive before then wait for it.
     */
    deferSetup?: boolean;
    /**
     * @internal A Farm config file changed. `startDevServer` passes it when it restarts the
     * server for such an edit; without it, the server logs that a restart is needed.
     */
    onConfigChange?: (file: string) => void;
    /**
     * @internal The config `startDevServer` already loaded and resolved to check a config edit,
     * so its module and callbacks run once per edit.
     */
    preloadedConfig?: PreloadedFarmConfig;
  } = {},
) {
  let pluginManager: PluginManager | null = null;
  let instrumentation: FarmInstrumentationLifecycle | null = null;
  let server: ViteDevServer | undefined;
  let pendingViteServer: ViteDevServer | undefined;
  try {
    const root = config.root || process.cwd();

    // Load farm.config.ts if it exists
    const mode = process.env.NODE_ENV === "production" ? "production" : "development";
    const userConfig = options.preloadedConfig
      ? options.preloadedConfig.userConfig
      : await loadConfig(root, undefined, mode);
    checkWebDesktopBlock(userConfig?.desktop);
    // serverComponents: the RSC pipeline serves the app instead of Farm's renderer.
    const rscConfig = userConfig ?? config;
    if (resolveFarmServerComponentsMode(readFarmServerComponentsConfig(rscConfig))) {
      const { createFarmRscDevServer, farmAppUsesRscPipeline, resolveFarmRscCheckConfig } =
        await import("../rsc-pipeline");
      await options.ensureServerComponentsPackages?.(rscConfig, root);
      if (farmAppUsesRscPipeline(await resolveFarmRscCheckConfig(rscConfig, root, mode), root)) {
        return await createFarmRscDevServer(rscConfig, {
          root,
          port: options.port,
          host: options.host,
        });
      }
    }

    const resolvedConfig =
      options.preloadedConfig?.resolvedConfig ??
      (userConfig
        ? await resolveConfig(userConfig, mode)
        : await resolveInlineConfig(config, mode));
    const instrumentationRoot = resolvedConfig.root;
    const instrumentationFile = resolveFarmInstrumentationFile(
      instrumentationRoot,
      resolvedConfig.srcDir,
    );
    const instrumentationModule = await loadFarmInstrumentation(
      instrumentationFile,
      instrumentationRoot,
    );
    instrumentation = createFarmInstrumentationLifecycle(instrumentationModule, {
      root: instrumentationRoot,
      mode,
      runtime: "nodejs",
    });
    await instrumentation.start();

    // Initialize plugin manager
    pluginManager = new PluginManager({
      config: resolvedConfig,
      isDev: mode === "development",
      isProd: mode === "production",
    });

    // File and inline config share the same plugin registration path.
    const redirects = await resolvedConfig.redirects();
    const headers = await resolvedConfig.headers();
    const rewrites = await resolvedConfig.rewrites();

    const configRouteOptions = { i18n: resolvedConfig.i18n, basePath: resolvedConfig.basePath };

    if (redirects.length > 0) {
      pluginManager.addPlugin(createRedirectsPlugin(redirects, configRouteOptions));
    }

    if (headers.length > 0) {
      pluginManager.addPlugin(createHeadersPlugin(headers, configRouteOptions));
    }

    if (rewrites.length > 0) {
      pluginManager.addPlugin(createRewritesPlugin(rewrites, configRouteOptions));
    }

    // Compression is applied by production adapters. Its hook is a no-op in
    // development, so do not put every dev response through that lifecycle.
    if (resolvedConfig.compress && mode === "production") {
      pluginManager.addPlugin(createCompressionPlugin());
    }

    pluginManager.addPlugins(resolvedConfig.plugins);

    // Only an app whose environment links it to a Farm Infra project gets this plugin.
    // The Vite plugin gives it the route matcher for WebMCP reports once the routes are known.
    const infraAnalytics =
      resolvedConfig.analytics !== false
        ? createFarmInfraAnalyticsPlugin(
            undefined,
            undefined,
            _farmWebMCPReportsEnabled(resolvedConfig.plugins) ? { webmcp: {} } : undefined,
          )
        : null;
    if (infraAnalytics) pluginManager.addPlugin(infraAnalytics);

    // Run config hooks
    await pluginManager.runHookParallel("init");

    let finalConfig: FarmConfig = resolvedConfig;
    finalConfig = await pluginManager.runHookSerial("config", finalConfig);
    finalConfig.renderer = resolveFarmRenderer(finalConfig.renderer);
    const projectRoot = finalConfig.root || process.cwd();
    finalConfig.images = resolveFarmImageProviderForRuntime(finalConfig.images, {
      root: projectRoot,
      dev: true,
    });
    if (finalConfig.docs && (finalConfig.docs === true || finalConfig.docs.enabled !== false)) {
      await loadFarmDocsEngine();
    }
    const rendererVitePlugins = await loadFarmRendererVitePlugins(
      finalConfig.renderer,
      projectRoot,
      { ssr: true },
    );
    const reactRefreshPlugins = isReactRenderer(finalConfig.renderer)
      ? await createFarmReactRefreshPlugins()
      : [];

    const deferredSetup: FarmDeferredDevSetup | undefined = options.deferSetup ? {} : undefined;
    let tailwindVitePlugin: any = undefined;
    const shouldUseProjectPostcss = hasProjectPostcssConfig(projectRoot);
    if (shouldUseProjectPostcss) {
      logger.info("📦 Using project PostCSS/Tailwind configuration");
    } else {
      tailwindVitePlugin = await loadTailwindVitePlugin();
    }

    server = await createViteDevServer(
      mergeFarmViteConfig(
        {
          root: projectRoot,
          css: shouldUseProjectPostcss ? undefined : { postcss: { plugins: [] } },
          plugins: [
            {
              name: "farm:experimental-polyroute-hmr",
              applyToEnvironment: (env) =>
                env.name === "ssr" && hasPolyroutePlugin(env.getTopLevelConfig().plugins),
              hotUpdate({ type, file }) {
                if (type !== "delete" || !isPolyrouteRouteFileName(path.basename(file))) return;
                const mounted = getFarmAppDirectories(finalConfig).some((dir) => {
                  const relative = path.relative(path.join(dir, "api"), file);
                  return !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
                });
                // Discovery removes the endpoint. The runner must not import the deleted entry again.
                if (mounted) return [];
              },
            },
            farmDesktopDevGuardPlugin(finalConfig.basePath),
            createFarmThemeCssPlugin(finalConfig.theme, finalConfig.basePath),
            ...(tailwindVitePlugin ? [tailwindVitePlugin] : []),
            ...(rendererVitePlugins as any[]),
            ...reactRefreshPlugins,
            createDevDependencyStubsPlugin(),
            farmDevServerStylesheetsPlugin(),
            farmI18nClientBridgePlugin(),
            farmServerOnlyEntriesPlugin({
              prebundleServerPackages: true,
              distDir: resolvedConfig.distDir || ".farm",
            }),
            farmNavigationPlugin(finalConfig.renderer),
            farmIslandContainersPlugin(finalConfig),
            farmPlugin(finalConfig, pluginManager, deferredSetup, {
              onConfigChange: options.onConfigChange,
            }),
            farmEnvironmentFunctionsPlugin(finalConfig),
            createBrandingPlugin(),
            createFarmDevLoopbackPlugin(),
            createFarmDevLifecyclePlugin(pluginManager, instrumentation),
          ],
          server: {
            middlewareMode: false,
            port: DEFAULT_FARM_DEV_SERVER_PORT,
            strictPort: true,
          },
          resolve: {
            // Keep framework and application modules on one renderer runtime.
            dedupe: [...(finalConfig.renderer.dedupe || [])],
          },
          optimizeDeps: {
            ...createFarmClientOptimizeDepsConfig(
              createFarmClientOptimizeDepsEntries(projectRoot, getFarmAppDirectories(finalConfig)),
              finalConfig.renderer,
              projectRoot,
            ),
            exclude: [
              "@farm.js/core/server",
              "@farm.js/core/api",
              "@farm.js/core/middleware",
              "@farm.js/core/config",
              "nitro",
              "h3",
              "vite",
              "esbuild",
              "rollup",
              "fsevents",
              "nf3",
              "zod",
              "supports-color",
              "node-fetch",
              "consola",
              "mock-aws-s3",
              "aws-sdk",
              "nock",
              "lightningcss",
              "@tailwindcss/oxide",
            ],
          },
          ssr: {
            noExternal: ["farm"],
          },
          customLogger: {
            info: () => {},
            warn: () => {},
            warnOnce: () => {},
            error: (msg) => logger.error(String(msg)),
            clearScreen: () => {},
            hasErrorLogged: () => false,
            hasWarned: false,
          },
        },
        withHostFlag(withPortFlag(finalConfig.vite, options.port), options.host),
      ),
      (candidate) => {
        pendingViteServer = candidate;
      },
    );

    pendingViteServer = undefined;
    (server as any).__farmPluginManager = pluginManager;
    (server as any).__farmResolvedConfig = resolvedConfig;
    (server as any).__farmInstrumentation = instrumentation;
    const createdServer = server;
    const createdPluginManager = pluginManager;
    const finishSetup = async () => {
      // Update plugin manager with vite server
      createdPluginManager.updateContext({ config: finalConfig, viteServer: createdServer });
      await createdPluginManager.setupPlugins();
      await createdPluginManager.runHookParallel("devServerCreated", createdServer);

      // Run configResolved hooks
      await createdPluginManager.runHookParallel("configResolved", finalConfig);

      // Run buildStart hooks
      await createdPluginManager.runHookParallel("buildStart");
    };

    if (deferredSetup?.setup) {
      // Farm's routes, plans and middleware are still being set up. The plugin hooks that ran after
      // them keep running after them, and a failure is cleaned up and reported as before.
      const startup = deferredSetup.setup.then(finishSetup).catch(async (error: unknown) => {
        await cleanUpFailedCreation(error);
        throw error;
      });
      deferredSetup.ready = startup;
      // Awaited by startDevServer; a request waiting on it gets the failure through Vite.
      startup.catch(() => {});
      (server as any)[FARM_DEFERRED_STARTUP] = startup;
      return server;
    }

    await finishSetup();
    return server;
  } catch (error) {
    await cleanUpFailedCreation(error);
    throw error;
  }

  async function cleanUpFailedCreation(error: unknown) {
    // The caller never receives a server on failure, so creation owns cleanup.
    // Report secondary failures without replacing the original startup error or
    // preventing the remaining resources from being released.
    const attempt = async (operation: string, run: () => unknown) => {
      try {
        await run();
      } catch (cleanupError) {
        console.error(`Failed to ${operation} after a server creation failure:`, cleanupError);
      }
    };
    await attempt("run plugin error hooks", () =>
      pluginManager?.runHookParallel("onError", {
        phase: "createServer",
        error,
      }),
    );
    if (server) {
      // The existing close owner drains Vite, plugins, and instrumentation,
      // even when an individual shutdown step rejects.
      await attempt("close the dev server", server.close.bind(server));
    } else {
      const partialServer = pendingViteServer;
      if (partialServer) {
        await attempt("close the partially created Vite server", () =>
          closeViteDevServer(partialServer, partialServer.close.bind(partialServer)),
        );
      }
      // Construction may fail before the lifecycle wrapper is installed.
      // These owners are idempotent if a late Vite hook fails after installation.
      await attempt("close the plugin runtime", () =>
        pluginManager?.closeRuntime("dev-server-creation-failed"),
      );
      await attempt("shut down instrumentation", () => instrumentation?.shutdown());
    }
    logger.error(`Failed to create server: ${error}`);
  }
}

/** The setup `createServer({ deferSetup: true })` finishes after returning the server. */
const FARM_DEFERRED_STARTUP = Symbol.for("@farm.js/core/deferred-dev-startup");

/** A deferred setup failure createServer has already reported and cleaned up. */
class FarmDeferredStartupError {
  constructor(readonly cause: unknown) {}
}

/**
 * Say, once the server is up, which plugins have table changes migrate would
 * apply. Not awaited, and loaded only when some plugin or integration owns
 * tables, so it costs nothing otherwise and can never delay startup.
 */
/** @internal Exported for tests. True when the notice was started. */
export function noticeSchemaChangesInBackground(
  config: Awaited<ReturnType<typeof resolveConfig>> | null | undefined,
): boolean {
  if (!config) return false;
  const candidates = [
    ...(config.plugins ?? []),
    ...Object.values((config.integrations ?? {}) as Record<string, unknown>),
  ];
  if (!candidates.some((candidate) => readSchemaTables(candidate))) return false;
  void import("../schema-dev-notice")
    .then(({ noticePendingSchemaChanges }) => noticePendingSchemaChanges(config as never))
    .catch(() => {});
  return true;
}

interface PreloadedFarmConfig {
  userConfig: Awaited<ReturnType<typeof loadConfig>>;
  resolvedConfig: Awaited<ReturnType<typeof resolveConfig>>;
}

type FarmDevServerCreateOptions = Omit<
  NonNullable<Parameters<typeof createServer>[1]>,
  "port" | "deferSetup" | "onConfigChange" | "preloadedConfig"
>;

/** Options of `startDevServer`. */
export interface FarmStartDevServerOptions extends FarmDevServerCreateOptions {
  /**
   * Start a new dev server, on the same port, when a Farm config file (`farm.config.*` or a
   * layer's config) changes, so the edit applies. An edit whose config fails to load keeps the
   * running server. The server `startDevServer` returned is closed by a restart: `onRestart`
   * receives each new one.
   */
  restartOnConfigChange?: boolean;
  /** With `restartOnConfigChange`, called with each server a config edit starts. */
  onRestart?: (server: FarmDevServer) => void;
}

type FarmDevServer = Awaited<ReturnType<typeof createServer>>;

/**
 * Start the development server
 */
export async function startDevServer(
  config: FarmConfig | FarmUserConfig = {},
  port?: number,
  options: FarmStartDevServerOptions = {},
): Promise<FarmDevServer> {
  const { restartOnConfigChange, onRestart, ...createOptions } = options;
  if (!restartOnConfigChange) return startDevServerOnce(config, port, createOptions);

  const root = config.root || process.cwd();
  const mode = process.env.NODE_ENV === "production" ? "production" : "development";
  let current: FarmDevServer;
  // The port the server listens on, kept across a failed restart (an ephemeral `0` included).
  let listenPort = port;
  let restarting: Promise<void> | null = null;
  let changedAgain: string | null = null;
  // The text of each config file the running server loaded. A save that keeps it (an editor that
  // writes twice, a watcher that reports one write twice) changes nothing to restart for.
  const loadedSources = new Map<string, string | null>();
  const readSource = (file: string) =>
    fs.promises.readFile(path.resolve(root, file), "utf8").catch(() => null);
  // Edits made while a restart runs start one more restart once it finishes, which reads them.
  const onConfigChange = (file: string) => {
    if (restarting) {
      changedAgain = file;
      return;
    }
    // No server listens between closing one and starting the next: keep the process up meanwhile.
    const keepAlive = setInterval(() => {}, 60_000);
    restarting = (async () => {
      let next: string | null = file;
      while (next) {
        changedAgain = null;
        await restart(next);
        next = changedAgain;
      }
    })()
      .catch((error: unknown) => {
        logger.error(
          `The dev server did not restart after a Farm config change: ${formatRestartError(error)}`,
        );
      })
      .finally(() => {
        clearInterval(keepAlive);
        restarting = null;
      });
  };
  // What the server loaded, so a first save that changes nothing is recognized too.
  const recordConfigSources = async (server: FarmDevServer) => {
    const resolved = (server as { __farmResolvedConfig?: ResolvedFarmConfig }).__farmResolvedConfig;
    const files = [
      ...(await fs.promises.readdir(root).catch(() => [] as string[]))
        .filter((name) => FARM_CONFIG_FILE_NAME.test(name))
        .map((name) => path.join(root, name)),
      ...(resolved?.layers ?? []).flatMap((layer) => (layer.configFile ? [layer.configFile] : [])),
    ];
    const rootSlug = toPosix(path.resolve(resolved?.root ?? root));
    for (const file of files) {
      const key = path.posix.relative(rootSlug, toPosix(path.resolve(file)));
      loadedSources.set(key, await readSource(key));
    }
  };
  const start = async (preloadedConfig?: PreloadedFarmConfig) => {
    const server = await startDevServerOnce(config, listenPort, {
      ...createOptions,
      onConfigChange,
      preloadedConfig,
    });
    const address = server.httpServer?.address();
    if (typeof address === "object" && address) listenPort = address.port;
    await recordConfigSources(server);
    return server;
  };

  const restart = async (file: string): Promise<void> => {
    const source = await readSource(file);
    if (loadedSources.has(file) && loadedSources.get(file) === source) return;
    loadedSources.set(file, source);
    let preloadedConfig: PreloadedFarmConfig;
    try {
      // The running server stays up for a config that does not load, as Vite's does. The new
      // server takes what this loaded, so the config's module and callbacks run once.
      const userConfig = await loadConfig(root, undefined, mode);
      preloadedConfig = {
        userConfig,
        resolvedConfig: userConfig
          ? await resolveConfig(userConfig, mode)
          : await resolveInlineConfig(config, mode),
      };
    } catch (error) {
      logger.error(
        `Farm config changed (${file}) but failed to load, so the dev server keeps the previous config: ${formatRestartError(error)}`,
      );
      return;
    }
    logger.info(`Farm config changed (${file}). Restarting the dev server...`);
    (current as FarmDevServer & { __farmRestarting?: boolean }).__farmRestarting = true;
    await current.close();
    try {
      current = await start(preloadedConfig);
    } catch (error) {
      logger.error(
        `The dev server did not restart after a Farm config change: ${formatRestartError(error)}. Fix the error and save the config again.`,
      );
      await waitForConfigEdit(path.resolve(root, file));
      loadedSources.delete(file);
      return restart(file);
    }
    onRestart?.(current);
  };

  current = await start();
  return current;
}

const FARM_CONFIG_FILE_NAME = /^(?:farm\.)?config\.[cm]?[jt]sx?$/;

function toPosix(file: string): string {
  return file.replace(/\\/g, "/");
}

function formatRestartError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Resolves on the next change to a Farm config file in `file`'s directory, while no dev server
 * watches it. The directory, not the file: an editor may replace the file.
 */
function waitForConfigEdit(file: string): Promise<void> {
  return new Promise((resolve) => {
    const watcher = fs.watch(path.dirname(file), (_event, name) => {
      if (!name || !FARM_CONFIG_FILE_NAME.test(String(name))) return;
      watcher.close();
      resolve();
    });
  });
}

async function startDevServerOnce(
  config: FarmConfig | FarmUserConfig,
  port: number | undefined,
  options: Omit<Parameters<typeof createServer>[1], "port"> = {},
): Promise<FarmDevServer> {
  // Open the port as soon as Vite exists. Farm finishes its setup meanwhile, and requests that
  // arrive first wait for it, so the browser, Vite's dependency optimizer, and the setup overlap.
  const server = await createServer(config, { ...options, port, deferSetup: true });
  const pluginManager = (server as any).__farmPluginManager as PluginManager | undefined;
  const startup = (server as any)[FARM_DEFERRED_STARTUP] as Promise<void> | undefined;
  // A setup failure is reported and cleaned up by createServer, as when it awaited the setup.
  const settleStartup = () =>
    startup?.catch((error: unknown) => {
      throw new FarmDeferredStartupError(error);
    });

  try {
    try {
      await server.listen(port);
    } catch (error) {
      // Let the setup settle before cleaning up. If it failed, that failure came first.
      await settleStartup();
      throw error;
    }
    await settleStartup();
    // Shutdown is owned by the close() installed in createServer, which awaits
    // the plugin runtime and reports failures rather than swallowing them.
    await pluginManager?.startRuntime();
    noticeSchemaChangesInBackground((server as any).__farmResolvedConfig);
  } catch (error) {
    if (error instanceof FarmDeferredStartupError) throw error.cause;
    // Creation failures are reported by createServer above. Failures in listen
    // or runtime.start need their own notification while plugin state is alive.
    try {
      await pluginManager?.runHookParallel("onError", { phase: "startDevServer", error });
    } catch (reportError) {
      console.error(
        "Failed to run plugin error hooks after a dev server start failure:",
        reportError,
      );
    }
    // createServer already opened watchers, instrumentation, and plugin
    // resources. A failure here — an occupied port is the common one — would
    // otherwise leave all of them running with no handle to close them, since
    // the caller never receives the server.
    try {
      await server.close();
    } catch (closeError) {
      logger.error(`Failed to clean up after a failed dev server start: ${closeError}`);
    }
    throw error;
  }

  // Branding is handled by farmBrandingPlugin in vite.ts
  return server;
}
