import { farmLinkedCoreImportsPlugin } from "../package-imports";
import {
  readFarmServerComponentsConfig,
  resolveFarmServerComponentsMode,
} from "../server-components-mode";
import type { Plugin, ViteDevServer } from "vite";
import { resolveFarmPlatform, validateFarmDesktopConfig } from "../desktop/config";
import type { FarmConfig } from "../types";
import { readForProgrammaticRouteCache, type ProgrammaticRouteCache } from "../routes.server";
import {
  farmClientRootPlugin,
  farmI18nClientBridgePlugin,
  farmIslandContainersPlugin,
  farmRendererNeutralEntriesPlugin,
  farmPlugin,
  farmServerOnlyEntriesPlugin,
} from "../vite";
import { logger } from "../utils";
import { readSchemaTables } from "../schema-owner";
import {
  DOCS_CONFIG_FILENAMES,
  isResolvedFarmConfig,
  loadConfig,
  resolveConfig,
  type FarmUserConfig,
  type ResolvedFarmConfig,
} from "../config";
import { setEnv, type EnvParser } from "../env";
import { DEFAULT_FARM_SERVER_GRACEFUL_SHUTDOWN_TIMEOUT } from "../server-http";
import { PluginManager } from "../plugin";
import { createFarmDevLifecyclePlugin, createViteDevServer } from "./dev-lifecycle";
import { farmCloudflareModulesPlugin } from "../cloudflare-modules";
import { farmEnvironmentFunctionsPlugin } from "../environment-vite";
import fs from "fs";
import path from "path";
import { farmDevComponentStylesPlugin } from "./dev-component-styles";
import { farmDevCssModulesPlugin } from "./dev-css-modules";
import { farmDevServerStylesheetsPlugin, getFarmAppGlobalStylesheetFile } from "./dev-styles";
import { getFarmClientEntryDependencies } from "./client-entry-dependencies";
import {
  createFarmClientOptimizeDepsConfig,
  createFarmClientOptimizeDepsEntries,
  mergeFarmViteConfig,
} from "./vite-config";
import { FARM_VERSION } from "../version";
import {
  hasPolyroutePlugin,
  isFarmAPIRouteFileName,
  isPolyrouteRouteDeclarationFileName,
  isPolyrouteRouteFileName,
} from "../api/route-files";
import { farmDevDeletedEntriesPlugin, farmDevSavedFilesPlugin } from "../dev-module";
import { getFarmAppClientEntryFiles } from "../client-plugin-build";
import {
  getFarmAppDirectories,
  getFarmConfigFileDependencies,
  getFarmSourceRoots,
} from "../layers";
import { isProgrammaticRoutesFileName } from "../routes-shared";
import { createCliColors } from "../cli-colors";
import { resolveFarmImageProviderForRuntime } from "../image-runtime";
import type { FarmInstrumentationLifecycle, FarmInstrumentationModule } from "../instrumentation";
import { isReactRenderer, loadFarmRendererVitePlugins, resolveFarmRenderer } from "../renderer";
import { createFarmReactRefreshPlugins } from "../react-refresh";
import { createFarmDevLoopbackPlugin } from "./dev-loopback";
import { watchPathsOutsideRoot } from "./watch-paths";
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

function withPolling(vite: FarmConfig["vite"]): FarmConfig["vite"] {
  // Chokidar can select FSEvents before reading the polling environment variable.
  const watch = vite?.server?.watch;
  const polling = process.env.CHOKIDAR_USEPOLLING?.toLowerCase();
  if ((polling !== "1" && polling !== "true") || watch === null || watch?.usePolling !== undefined)
    return vite;
  return { ...vite, server: { ...vite?.server, watch: { ...watch, usePolling: true } } };
}

function inlineEnvScope(scope: Record<string, unknown> | undefined) {
  return Object.fromEntries(
    Object.entries(scope || {}).map(([key, value]) => [
      key,
      typeof value === "function" ||
      (value &&
        typeof value === "object" &&
        (("parse" in value && typeof value.parse === "function") || "~standard" in value))
        ? (value as EnvParser)
        : () => value,
    ]),
  );
}

async function resolveInlineConfig(
  config: FarmConfig | FarmUserConfig,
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
  const { layers, ...userConfig } = config;
  const resolved = await resolveConfig(
    {
      ...userConfig,
      ...(resolvedDocs ? { docs: false } : {}),
      ...(resolvedI18n ? { i18n: false } : {}),
      ...(resolvedAuth ? { auth: false } : {}),
      ...(layers ? { extends: [] } : {}),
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
  if (layers) {
    resolved.extends = config.extends || [];
    resolved.layers = [...layers];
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

const INSTRUMENTATION_CANDIDATE_EXTENSIONS = ["ts", "mts", "js", "mjs"] as const;

/** Every path an instrumentation file can have, found or not. */
function listInstrumentationCandidates(root: string, srcDir: string): string[] {
  return [
    ...new Set(
      INSTRUMENTATION_CANDIDATE_EXTENSIONS.flatMap((ext) => [
        path.resolve(root, srcDir, `instrumentation.${ext}`),
        path.resolve(root, `instrumentation.${ext}`),
      ]),
    ),
  ];
}

interface LoadedDevInstrumentation {
  /** Every path an instrumentation file can have, and the modules the loaded one imports. */
  files: string[];
  module: FarmInstrumentationModule | null;
}

/** Bundles and imports the app's instrumentation file. Its `register()` has not run yet. */
async function loadDevInstrumentation(
  resolvedConfig: ResolvedFarmConfig,
): Promise<LoadedDevInstrumentation> {
  const root = resolvedConfig.root;
  const files = listInstrumentationCandidates(root, resolvedConfig.srcDir || "src");
  if (!files.some((file) => fs.existsSync(file))) return { files, module: null };
  const { importFarmInstrumentation, resolveFarmInstrumentationFile } =
    await import("../instrumentation");
  const loaded = await importFarmInstrumentation(
    resolveFarmInstrumentationFile(root, resolvedConfig.srcDir),
    root,
  );
  return {
    files: [...new Set([...files, ...(loaded?.files ?? [])])],
    module: loaded?.module ?? null,
  };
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
     * @internal A Farm.js config file changed. `startDevServer` passes it when it restarts the
     * server for such an edit; without it, the server logs that a restart is needed.
     */
    onConfigChange?: (file: string) => void;
    /**
     * @internal The config `startDevServer` already loaded and resolved to check a config edit,
     * so its module and callbacks run once per edit.
     */
    preloadedConfig?: PreloadedFarmConfig;
    /**
     * @internal Every file whose edit restarts the server, as `startDevServer` last read them:
     * the config and .env files, the modules a config file imports, and the instrumentation
     * files. An edit to one is reported to `onConfigChange`.
     */
    restartFiles?: () => ReadonlySet<string>;
  } = {},
) {
  let pluginManager: PluginManager | null = null;
  let instrumentation: FarmInstrumentationLifecycle | null = null;
  // Every path an instrumentation file can have, and the modules the loaded one imports.
  let instrumentationFiles: string[] = [];
  let server: ViteDevServer | undefined;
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
      const { inspectFarmServerComponents } = await import("../server-components-status");
      // The CLI's installer reads core through the CLI's own CommonJS copy. An app that misses no
      // package has nothing to install, so it does not load core a second time to learn that.
      if (inspectFarmServerComponents(rscConfig, root).missingPackages.length > 0) {
        await options.ensureServerComponentsPackages?.(rscConfig, root);
      }
      if (farmAppUsesRscPipeline(await resolveFarmRscCheckConfig(rscConfig, root, mode), root)) {
        const rscServer = await createFarmRscDevServer(rscConfig, {
          root,
          port: options.port,
          host: options.host,
          ...(options.restartFiles && options.preloadedConfig
            ? {
                plugins: [
                  farmRscEntryFilesHotUpdatePlugin(
                    getFarmRscEntryFiles(root, options.preloadedConfig.resolvedConfig.srcDir),
                  ),
                ],
              }
            : {}),
        });
        writeFarmRscTypeArtifacts(
          rscServer,
          options.preloadedConfig
            ? Promise.resolve(options.preloadedConfig.resolvedConfig)
            : userConfig
              ? resolveConfig(userConfig, mode)
              : resolveInlineConfig(config, mode),
        );
        if (options.onConfigChange) {
          reportFarmConfigEdits(
            rscServer,
            root,
            options.preloadedConfig?.resolvedConfig.layers ?? [],
            options.onConfigChange,
          );
          reportFarmEnvFileEdits(rscServer, root, mode, options.onConfigChange);
          if (options.restartFiles) {
            reportFarmRestartFileEdits(
              rscServer,
              root,
              options.restartFiles,
              options.onConfigChange,
            );
          }
        }
        return rscServer;
      }
    }

    const resolvedConfig =
      options.preloadedConfig?.resolvedConfig ??
      (userConfig
        ? await resolveConfig(userConfig, mode)
        : await resolveInlineConfig(config, mode));
    const loadedInstrumentation =
      options.preloadedConfig?.instrumentation ?? (await loadDevInstrumentation(resolvedConfig));
    instrumentationFiles = loadedInstrumentation.files;
    if (loadedInstrumentation.module) {
      const { createFarmInstrumentationLifecycle } = await import("../instrumentation");
      instrumentation = createFarmInstrumentationLifecycle(loadedInstrumentation.module, {
        root: resolvedConfig.root,
        mode,
        runtime: "nodejs",
      });
      await instrumentation.start();
    }

    // Initialize plugin manager
    pluginManager = new PluginManager({
      config: resolvedConfig,
      isDev: mode === "development",
      isProd: mode === "production",
    });

    // File and inline config share the same plugin registration path.
    const [redirects, headers, rewrites] = await Promise.all([
      resolvedConfig.redirects(),
      resolvedConfig.headers(),
      resolvedConfig.rewrites(),
    ]);

    const configRouteOptions = { i18n: resolvedConfig.i18n, basePath: resolvedConfig.basePath };
    const needsCompressionPlugin = resolvedConfig.compress && mode === "production";

    if (
      redirects.length > 0 ||
      headers.length > 0 ||
      rewrites.length > 0 ||
      needsCompressionPlugin
    ) {
      const {
        createCompressionPlugin,
        createHeadersPlugin,
        createRedirectsPlugin,
        createRewritesPlugin,
      } = await import("../plugins");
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
      if (needsCompressionPlugin) {
        pluginManager.addPlugin(createCompressionPlugin());
      }
    }

    pluginManager.addPlugins(resolvedConfig.plugins);

    // Only an app whose environment links it to a Farm Infra project gets this plugin.
    // The Vite plugin gives it the route matcher for WebMCP reports once the routes are known.
    if (resolvedConfig.analytics !== false && Boolean(process.env.FARMJS_API_KEY?.trim())) {
      const { _farmWebMCPReportsEnabled, createFarmInfraAnalyticsPlugin } =
        await import("../plugins/infra-analytics");
      const infraAnalytics = createFarmInfraAnalyticsPlugin(
        undefined,
        undefined,
        _farmWebMCPReportsEnabled(resolvedConfig.plugins) ? { webmcp: {} } : undefined,
      );
      if (infraAnalytics) pluginManager.addPlugin(infraAnalytics);
    }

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
      const { loadFarmDocsEngine } = await import("../docs/engine");
      await loadFarmDocsEngine();
    }
    const deferredSetup: FarmDeferredDevSetup | undefined = options.deferSetup ? {} : undefined;
    let reportDiscoveredRoutes: (() => Promise<void>) | undefined;
    const shouldUseProjectPostcss = hasProjectPostcssConfig(projectRoot);
    if (shouldUseProjectPostcss) {
      logger.info("📦 Using project PostCSS/Tailwind configuration");
    }

    const [
      rendererVitePlugins,
      reactRefreshPlugins,
      tailwindVitePlugin,
      { farmDesktopDevGuardPlugin },
      { createFarmThemeCssPlugin },
    ] = await Promise.all([
      loadFarmRendererVitePlugins(finalConfig.renderer, projectRoot, { ssr: true }),
      isReactRenderer(finalConfig.renderer) ? createFarmReactRefreshPlugins() : Promise.resolve([]),
      shouldUseProjectPostcss
        ? Promise.resolve(undefined)
        : import("../build/tailwind").then(({ loadTailwindVitePlugin }) =>
            loadTailwindVitePlugin(),
          ),
      import("../desktop/dev-guard-plugin"),
      import("../theme/vite"),
    ]);

    const programmaticRoutes: ProgrammaticRouteCache = new Map();
    const sourceDir = path.resolve(projectRoot, finalConfig.srcDir || "src") + path.sep;
    const clientEntryDependencies = await getFarmClientEntryDependencies(finalConfig, projectRoot);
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
            farmDevSavedFilesPlugin(),
            farmDevDeletedEntriesPlugin(),
            farmDesktopDevGuardPlugin(finalConfig.basePath),
            createFarmThemeCssPlugin(finalConfig.theme, finalConfig.basePath),
            ...(tailwindVitePlugin ? [tailwindVitePlugin] : []),
            ...(rendererVitePlugins as any[]),
            ...reactRefreshPlugins,
            createDevDependencyStubsPlugin(),
            farmDevServerStylesheetsPlugin(),
            farmDevCssModulesPlugin(),
            farmDevComponentStylesPlugin(),
            farmI18nClientBridgePlugin(),
            farmClientRootPlugin(),
            farmServerOnlyEntriesPlugin({
              prebundleServerPackages: true,
              distDir: resolvedConfig.distDir || ".farm",
              readSource: (file, read) =>
                file.startsWith(sourceDir) && /\.[jt]sx?$/.test(file)
                  ? readForProgrammaticRouteCache(programmaticRoutes, file, read)
                  : read(file),
            }),
            farmRendererNeutralEntriesPlugin(finalConfig.renderer),
            farmLinkedCoreImportsPlugin(finalConfig.experimental?.optimizePackageImports),
            farmIslandContainersPlugin(finalConfig),
            farmPlugin(finalConfig, pluginManager, deferredSetup, {
              programmaticRoutes,
              onConfigChange: options.onConfigChange,
              onRoutesDiscovered(report) {
                reportDiscoveredRoutes = report;
              },
            }),
            farmEnvironmentFunctionsPlugin(finalConfig),
            farmCloudflareModulesPlugin("node", { devRoot: root }),
            createBrandingPlugin(),
            createFarmDevLoopbackPlugin(),
            createFarmDevLifecyclePlugin(pluginManager, instrumentation),
            ...(options.onConfigChange
              ? [farmEnvFileEditsPlugin(root, mode, options.onConfigChange, options.restartFiles)]
              : []),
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
              [
                ...createFarmClientOptimizeDepsEntries(
                  projectRoot,
                  getFarmAppDirectories(finalConfig),
                  finalConfig.renderer.componentExtensions,
                ),
                ...clientEntryDependencies.entries,
              ],
              finalConfig.renderer,
              projectRoot,
              clientEntryDependencies.include,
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
        withHostFlag(withPortFlag(withPolling(finalConfig.vite), options.port), options.host),
      ),
    );

    (server as any).__farmPluginManager = pluginManager;
    (server as any).__farmResolvedConfig = resolvedConfig;
    (server as any).__farmInstrumentation = instrumentation;
    (server as any).__farmInstrumentationFiles = instrumentationFiles;
    const createdServer = server;
    const createdPluginManager = pluginManager;
    const finishSetup = async () => {
      // Update plugin manager with vite server
      createdPluginManager.updateContext({ config: finalConfig, viteServer: createdServer });
      await createdPluginManager.setupPlugins();
      // The router hooks read the state setup() returned, as they do in farm build.
      await reportDiscoveredRoutes?.();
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
      // Vite closed the server it failed to construct before rejecting. Construction may fail
      // before the lifecycle wrapper is installed; these owners are idempotent if it was.
      await attempt("close the plugin runtime", () =>
        pluginManager?.closeRuntime("dev-server-creation-failed"),
      );
      await attempt("shut down instrumentation", () => instrumentation?.shutdown());
    }
    // The caller reports the failure: the CLI, the restart after a config edit, or farm build.
    // Logging it here too printed it twice.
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
  /** Unset for an app with `serverComponents`, whose server loads no instrumentation file. */
  instrumentation?: LoadedDevInstrumentation;
}

/** A config that loaded, with an instrumentation file that did not. */
class FarmDevInstrumentationLoadError {
  constructor(readonly cause: unknown) {}
}

type FarmDevServerCreateOptions = Omit<
  NonNullable<Parameters<typeof createServer>[1]>,
  "port" | "deferSetup" | "onConfigChange" | "preloadedConfig" | "restartFiles"
>;

/** Options of `startDevServer`. */
export interface FarmStartDevServerOptions extends FarmDevServerCreateOptions {
  /**
   * Start a new dev server, on the same port, when a Farm.js config file (`farm.config.*` or a
   * layer's config) changes, so the edit applies. An edit whose config or instrumentation file
   * fails to load keeps the running server. The server `startDevServer` returned is closed by a
   * restart: `onRestart` receives each new one. Closing any server it handed out ends the
   * restarts and closes the one running, so no server starts after that, even for an edit that
   * was loading.
   */
  restartOnConfigChange?: boolean;
  /** With `restartOnConfigChange`, called with each server a config edit starts. */
  onRestart?: (server: FarmDevServer) => void;
}

type FarmDevServer = Awaited<ReturnType<typeof createServer>>;

/** How long a restart waits for the text of a .env file that a save has just emptied. */
const EMPTIED_ENV_FILE_WAIT_MS = 200;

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

  const root = path.resolve(config.root || process.cwd());
  const mode = process.env.NODE_ENV === "production" ? "production" : "development";
  // The .env files the config load reads; an edit to one restarts the server like a config edit.
  const envFileNames = farmEnvFileNames(mode);
  const isEnvFile = (file: string) =>
    path.dirname(file) === root && envFileNames.includes(path.basename(file));
  const isRestartFileName = (name: string) =>
    FARM_CONFIG_FILE_NAME.test(name) || envFileNames.includes(name);
  // The running server; null after a restart closed it and the next one did not start.
  let current: FarmDevServer | null = null;
  let restartPollIntervalMs: number | undefined;
  // The port a caller asked for, kept across a failed restart (an ephemeral `0` included).
  // Without one, each server takes the port its config names, so an edit can move it.
  let listenPort = port;
  // The layer config files the last resolved config named. With the app root's config files,
  // they are every file a config load reads that an edit can change.
  let layerConfigFiles: string[] = [];
  // Every layer's root, where a layer that started without a config can gain one.
  let layerRoots: string[] = [];
  // The docs config file the last resolved config loaded, wherever `docs.configPath` put it.
  let docsConfigFile: string | undefined;
  // The instrumentation files the running server named: every path one can have, and the
  // modules the loaded one imports.
  let instrumentationFiles: readonly string[] = [];
  // The RSC pipeline writes its entries as its server starts, importing src/client.* and linking
  // src/app/globals.css only if each exists then. So one created or deleted needs a new server.
  // An edit is an ordinary module update.
  let rscEntryFiles: readonly string[] = [];
  // The files the last snapshot read. The running server reports an edit to any of them.
  let restartFiles: ReadonlySet<string> = new Set();
  // The config files' text, read before the running server's config was loaded from them.
  let loaded: ConfigSnapshot = new Map();
  // The text of an edit whose config failed to load while a server kept running.
  let rejected: ConfigSnapshot | null = null;
  // Set once the caller closes a server this call handed out: no server starts after that.
  let stopped = false;
  // The server a restart is closing, so its close isn't taken for the caller's.
  const replaced = new WeakSet<FarmDevServer>();
  // A config change not yet handled, and the file it was reported for.
  let dirty = false;
  let changedFile = "farm.config.ts";
  let loop: Promise<void> | null = null;
  // Until the first server is up, a reported change only waits for it: a restart then would
  // start a second server beside the one still starting.
  let started = false;
  // Ends the wait for an edit when the change arrives another way (a server's watcher).
  let wake: (() => void) | null = null;
  // The responses the running server is still sending, and how long a restart waits for them.
  let sending: ReadonlySet<DevServerResponse> = new Set();
  let drainTimeoutMs = DEFAULT_FARM_SERVER_GRACEFUL_SHUTDOWN_TIMEOUT;

  const snapshot = async (): Promise<ConfigSnapshot> => {
    const files = new Set(layerConfigFiles);
    for (const directory of [root, ...layerRoots]) {
      for (const name of await fs.promises.readdir(directory).catch(() => [] as string[])) {
        if (FARM_CONFIG_FILE_NAME.test(name)) files.add(path.join(directory, name));
      }
    }
    // The config load reads a docs config: the first of these names in the root, or the file
    // `docs.configPath` names. One created in the root enables docs.
    for (const name of DOCS_CONFIG_FILENAMES) files.add(path.join(root, name));
    if (docsConfigFile) files.add(docsConfigFile);
    // The modules each config file imported when it last loaded.
    const dependencies = [...files].flatMap((file) => getFarmConfigFileDependencies(file));
    for (const dependency of dependencies) files.add(dependency);
    for (const name of envFileNames) files.add(path.join(root, name));
    for (const file of instrumentationFiles) files.add(file);
    const texts: ConfigSnapshot = new Map();
    for (const file of [...files].sort()) {
      texts.set(file, await fs.promises.readFile(file, "utf8").catch(() => null));
    }
    // Only whether each exists: not its text.
    for (const file of rscEntryFiles) texts.set(file, fs.existsSync(file) ? "exists" : null);
    restartFiles = new Set(texts.keys());
    return texts;
  };

  const noteLayers = (resolved: ResolvedFarmConfig | undefined) => {
    layerConfigFiles = (resolved?.layers ?? []).flatMap((layer) =>
      layer.configFile ? [path.resolve(layer.configFile)] : [],
    );
    layerRoots = (resolved?.layers ?? []).map((layer) => path.resolve(layer.root));
    docsConfigFile = resolved?.docs?.configPath && path.resolve(resolved.docs.configPath);
  };

  // Loads and resolves the config the next server takes. A layer config the load named for the
  // first time is read right after it, so its text is what the load read.
  const load = async (before: ConfigSnapshot): Promise<PreloadedFarmConfig> => {
    const userConfig = await loadConfig(root, undefined, mode);
    const resolvedConfig = userConfig
      ? await resolveConfig(userConfig, mode)
      : await resolveInlineConfig(config, mode);
    noteLayers(resolvedConfig);
    rscEntryFiles =
      resolveFarmServerComponentsMode(readFarmServerComponentsConfig(userConfig ?? config)) ===
      "rsc"
        ? getFarmRscEntryFiles(root, resolvedConfig.srcDir)
        : [];
    for (const [file, text] of await snapshot()) if (!before.has(file)) before.set(file, text);
    // Imported before the running server closes, so one that does not load keeps that server.
    // Its `register()` runs in the new server, after the running one's shutdown.
    const instrumentation = resolveFarmServerComponentsMode(
      readFarmServerComponentsConfig(userConfig ?? config),
    )
      ? undefined
      : await loadDevInstrumentation(resolvedConfig).catch((error: unknown) => {
          throw new FarmDevInstrumentationLoadError(error);
        });
    return { userConfig, resolvedConfig, instrumentation };
  };

  const start = async (preloadedConfig?: PreloadedFarmConfig) => {
    const server = await startDevServerOnce(config, listenPort, {
      ...createOptions,
      onConfigChange,
      preloadedConfig,
      restartFiles: () => restartFiles,
    });
    // Any close but a restart's is the caller's. It ends the restarts, so an edit loading or a
    // restart under way starts no server, and closes the running server, which may be a later
    // one than the caller holds.
    const close = server.close.bind(server);
    server.close = () => {
      if (replaced.delete(server)) return close();
      stopped = true;
      wake?.();
      const running = current;
      current = null;
      return running && running !== server
        ? Promise.all([close(), running.close()]).then(() => undefined)
        : close();
    };
    instrumentationFiles =
      (server as { __farmInstrumentationFiles?: string[] }).__farmInstrumentationFiles ?? [];
    const responses = new Set<DevServerResponse>();
    (server.httpServer as DevHttpServer | null)?.on("request", (_request, response) => {
      responses.add(response);
      response.once("close", () => responses.delete(response));
    });
    sending = responses;
    const watch = server.config.server.watch;
    restartPollIntervalMs = watch?.usePolling ? (watch.interval ?? 100) : undefined;
    const address = server.httpServer?.address();
    if (port !== undefined && typeof address === "object" && address) listenPort = address.port;
    // An app with `serverComponents` runs without Farm's resolved config: keep the loaded one's.
    const resolvedConfig =
      (server as { __farmResolvedConfig?: ResolvedFarmConfig }).__farmResolvedConfig ??
      preloadedConfig?.resolvedConfig;
    noteLayers(resolvedConfig);
    drainTimeoutMs =
      resolvedConfig?.server?.gracefulShutdownTimeout ??
      DEFAULT_FARM_SERVER_GRACEFUL_SHUTDOWN_TIMEOUT;
    return server;
  };

  // Once the new server's watcher is ready, what was read before the load becomes the baseline.
  // An edit saved since then (after the read, before the watcher saw anything) is still pending.
  // A file the new server reads for the first time (a module its instrumentation imports) joins
  // the baseline as it is now, and one it no longer reads (an import the edit removed) leaves it.
  const settle = async (before: ConfigSnapshot): Promise<boolean> => {
    const now = await snapshot();
    // The running server watched the files known when it was created. The modules its
    // instrumentation file imports are known only now, and Vite watches none outside the root.
    if (current) watchPathsOutsideRoot(current, root, restartFiles);
    for (const file of before.keys()) if (!now.has(file)) before.delete(file);
    for (const [file, text] of now) if (!before.has(file)) before.set(file, text);
    loaded = before;
    return !sameConfigSnapshot(now, before);
  };

  // With no server watching, waits for the next edit to a config file. An edit saved before the
  // watch opened ends the wait too, as does a change reported meanwhile. Resolves to false when
  // `timeoutMs` passes without one.
  const waitForEdit = (seen: ConfigSnapshot, timeoutMs?: number) =>
    new Promise<boolean>((resolve) => {
      const watchers: fs.FSWatcher[] = [];
      let poll: ReturnType<typeof setTimeout> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let done = false;
      const finish = (edited = true) => {
        if (done) return;
        done = true;
        wake = null;
        clearTimeout(timer);
        clearTimeout(poll);
        for (const watcher of watchers) watcher.close();
        resolve(edited);
      };
      if (dirty || stopped) return finish();
      wake = finish;
      const roots = new Set([root, ...layerRoots]);
      for (const directory of new Set([
        ...roots,
        ...layerConfigFiles.map((file) => path.dirname(file)),
        ...[...restartFiles].map((file) => path.dirname(file)),
      ])) {
        try {
          const watcher = fs.watch(directory, (_event, name) => {
            if (!name) return;
            const file = path.join(directory, String(name));
            if (restartFiles.has(file) || (roots.has(directory) && isRestartFileName(String(name))))
              finish();
          });
          // A watched directory removed meanwhile closes its watcher; the others keep watching.
          watcher.on("error", () => watcher.close());
          watchers.push(watcher);
        } catch {
          // A layer directory that is gone: the others still report an edit.
        }
      }
      // A failed restart closed Vite's watcher. Keep polling until a fix or a close.
      const check = async () => {
        const now = await snapshot();
        if (done) return;
        if (!sameConfigSnapshot(now, seen)) return finish();
        if (!current && restartPollIntervalMs !== undefined)
          poll = setTimeout(check, restartPollIntervalMs);
      };
      void check();
      if (timeoutMs !== undefined) timer = setTimeout(() => finish(false), timeoutMs);
    }).then((edited) => {
      if (edited) dirty = true;
      return edited;
    });

  // The file a restart names: the last one reported when its text changed, else the first that
  // did. A report can come late, after another file's edit started the restart that applies it.
  const editedFile = (now: ConfigSnapshot) => {
    const edited = [...now.keys(), ...loaded.keys()].filter(
      (file) => (now.get(file) ?? null) !== (loaded.get(file) ?? null),
    );
    if (edited.length === 0 || edited.includes(path.resolve(root, changedFile))) return changedFile;
    return path.relative(root, edited[0]!).split(path.sep).join("/");
  };

  const run = async () => {
    while (dirty && !stopped) {
      dirty = false;
      const before = await snapshot();
      const file = editedFile(before);
      // A save that keeps the text the running server loaded, or one it already rejected, has
      // nothing to apply (an editor that writes twice, a watcher that reports a write twice).
      if (current && sameConfigSnapshot(before, loaded)) {
        // Back to what the server runs: a later save of a rejected text is reported again.
        rejected = null;
        continue;
      }
      if (current && rejected && sameConfigSnapshot(before, rejected)) continue;
      // An editor that saves in place empties the file before it writes it. A watcher can report
      // the emptied file and drop the write as a second change within its throttle, so wait for
      // the write here instead of starting a server with an empty config. A .env file may stay
      // empty, so that wait ends: without it, a config that needs one of the variables would fail
      // to load, and the dropped write would never apply.
      const emptied = [...before.keys()].filter((file) => before.get(file) === "");
      if (emptied.some((file) => !isEnvFile(file))) {
        await waitForEdit(before);
        continue;
      }
      if (
        emptied.some((file) => loaded.get(file) !== "") &&
        (await waitForEdit(before, EMPTIED_ENV_FILE_WAIT_MS))
      ) {
        continue;
      }
      let preloadedConfig: PreloadedFarmConfig;
      try {
        // The running server stays up for a config that does not load, as Vite's does. The new
        // server takes what this loaded, so the config's module and callbacks run once.
        preloadedConfig = await load(before);
      } catch (error) {
        if (stopped) return;
        const instrumentationFailed = error instanceof FarmDevInstrumentationLoadError;
        const reason = formatRestartError(instrumentationFailed ? error.cause : error);
        if (current) {
          rejected = before;
          logger.error(
            instrumentationFailed
              ? `${file} changed, but the instrumentation file failed to load, so the dev server keeps running the previous one: ${reason}`
              : `${file} changed, but the config failed to load, so the dev server keeps the previous config: ${reason}`,
          );
        } else {
          logger.error(
            `${instrumentationFailed ? "The instrumentation file" : "The config"} failed to load after ${file} changed: ${reason}. Fix the error and save the file again.`,
          );
          await waitForEdit(before);
        }
        continue;
      }
      if (stopped) return;
      rejected = null;
      if (current) {
        logger.info(`${file} changed. Restarting the dev server...`);
        const closing = current as FarmDevServer & {
          __farmRestarting?: boolean;
          __farmNextConfig?: ResolvedFarmConfig;
        };
        closing.__farmRestarting = true;
        // A plugin that leaves its work to the next server's copy of itself, as `convex()` does
        // with `convex dev`, checks that the next config still has it.
        closing.__farmNextConfig = preloadedConfig.resolvedConfig;
        current = null;
        await finishDevResponses(closing, sending, drainTimeoutMs);
        try {
          replaced.add(closing);
          await closing.close();
        } catch (error) {
          logger.error(`The dev server did not close cleanly: ${formatRestartError(error)}`);
        }
        if (stopped) return;
      }
      let next: FarmDevServer;
      try {
        next = await start(preloadedConfig);
      } catch (error) {
        if (stopped) return;
        logger.error(
          `The dev server did not restart after ${file} changed: ${formatRestartError(error)}. Fix the error and save the file again.`,
        );
        await waitForEdit(before);
        continue;
      }
      // The caller closed a server while this one started: it serves nothing.
      if (stopped) {
        await next.close();
        return;
      }
      current = next;
      if (await settle(before)) dirty = true;
      if (stopped) return;
      onRestart?.(current);
    }
  };

  function onConfigChange(file: string) {
    if (stopped) return;
    dirty = true;
    changedFile = file;
    wake?.();
    if (loop || !started) return;
    // No server may listen between closing one and starting the next: keep the process up.
    const keepAlive = setInterval(() => {}, 60_000);
    loop = run()
      .catch((error: unknown) => {
        logger.error(
          `The dev server did not restart after a Farm.js config change: ${formatRestartError(error)}`,
        );
      })
      .finally(() => {
        clearInterval(keepAlive);
        loop = null;
      });
  }

  const before = await snapshot();
  // A config that does not load is reported by createServer, which loads it again, as without
  // restarts.
  const preloadedConfig = await load(before).catch(() => undefined);
  const server = await start(preloadedConfig);
  current = server;
  started = true;
  // An edit saved while the first server started applies as soon as it is up.
  if ((await settle(before)) || dirty) onConfigChange(changedFile);
  return server;
}

type DevServerResponse = {
  getHeader(name: string): unknown;
  once(event: "close", listener: () => void): unknown;
};
type DevHttpServer = {
  on(event: "request", listener: (request: unknown, response: DevServerResponse) => void): unknown;
  close(): unknown;
};

/**
 * Lets the responses a restarting server still sends finish before it closes: they load modules
 * through its module runner, which closing the server stops ("Vite module runner has been closed").
 * The server stops accepting connections first. An event stream does not hold the restart, as the
 * browser's EventSource reconnects to the next server, and none is waited for past `timeoutMs`.
 */
async function finishDevResponses(
  server: FarmDevServer,
  responses: ReadonlySet<DevServerResponse>,
  timeoutMs: number,
): Promise<void> {
  const pending = [...responses].filter(
    (response) => !String(response.getHeader("content-type") ?? "").startsWith("text/event-stream"),
  );
  if (pending.length === 0) return;
  (server.httpServer as DevHttpServer | null)?.close();
  logger.info(
    `Waiting for ${pending.length} request${pending.length === 1 ? "" : "s"} to finish before the dev server restarts...`,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(
      pending.map((response) => new Promise<void>((resolve) => response.once("close", resolve))),
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}

async function closeListeningHttpServer(
  httpServer: FarmDevServer["httpServer"] | undefined,
): Promise<void> {
  if (!httpServer?.listening) return;
  (httpServer as { closeAllConnections?: () => void }).closeAllConnections?.();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
}

/** Each restart file's text (null when it is missing), by absolute path. */
type ConfigSnapshot = Map<string, string | null>;

function sameConfigSnapshot(left: ConfigSnapshot, right: ConfigSnapshot): boolean {
  if (left.size !== right.size) return false;
  for (const [file, text] of left) {
    if (!right.has(file) || right.get(file) !== text) return false;
  }
  return true;
}

const FARM_CONFIG_FILE_NAME = /^(?:farm\.)?config\.[cm]?[jt]sx?$/;

/**
 * Reports an edit to the app's or a layer's config file to `onConfigChange`. Farm's Vite plugin
 * does this for other apps; the RSC pipeline that serves an app with `serverComponents` has none.
 */
function reportFarmConfigEdits(
  server: ViteDevServer,
  root: string,
  layers: ResolvedFarmConfig["layers"],
  onConfigChange: (file: string) => void,
): void {
  const directories = new Set(
    [root, ...layers.map((layer) => layer.root)].map((dir) => path.resolve(dir)),
  );
  // Vite watches the app root; a layer outside it is watched for its config file only.
  const layerConfigFiles = layers.flatMap((layer) =>
    layer.configFile ? [path.resolve(layer.configFile)] : [],
  );
  if (layerConfigFiles.length > 0) server.watcher.add(layerConfigFiles);
  for (const event of ["add", "change", "unlink"] as const) {
    server.watcher.on(event, (file: string) => {
      const resolved = path.resolve(file);
      if (!directories.has(path.dirname(resolved))) return;
      if (!FARM_CONFIG_FILE_NAME.test(path.basename(resolved))) return;
      onConfigChange(path.relative(root, resolved).split(path.sep).join("/"));
    });
  }
}

/** The .env files `loadConfig` reads into `process.env`, in the app root, as Vite names them. */
function farmEnvFileNames(mode: string): string[] {
  return [".env", ".env.local", `.env.${mode}`, `.env.${mode}.local`];
}

/**
 * Reports an edit to a .env file to `onConfigChange`. Server code and the config's `env` parsers
 * see its values only after the config loads again. Vite restarts its own server for the edit,
 * which keeps Farm's config; that restart is skipped, since a new server replaces this one.
 */
function reportFarmEnvFileEdits(
  server: ViteDevServer,
  root: string,
  mode: string,
  onConfigChange: (file: string) => void,
): void {
  const files = new Map(farmEnvFileNames(mode).map((name) => [path.resolve(root, name), name]));
  const { envDir, mode: viteMode } = server.config;
  const viteEnvFiles = new Set(
    envDir === false ? [] : farmEnvFileNames(viteMode).map((name) => path.resolve(envDir, name)),
  );
  // Vite calls the restart once for each event on one of its env files, after this listener: one
  // save can report several (creating a file reports `add` and `change`). Each is skipped, even
  // one that comes after the server closed.
  let skips = 0;
  const restart = server.restart.bind(server);
  server.restart = (forceOptimize?: boolean) => {
    if (skips === 0) return restart(forceOptimize);
    skips -= 1;
    return Promise.resolve();
  };
  for (const event of ["add", "change", "unlink"] as const) {
    server.watcher.on(event, (file: string) => {
      const resolved = path.resolve(file);
      const name = files.get(resolved);
      if (!name) return;
      if (viteEnvFiles.has(resolved)) skips += 1;
      onConfigChange(name);
    });
  }
}

/** The files the RSC pipeline's entries import or link only if each exists as its server starts. */
function getFarmRscEntryFiles(root: string, srcDir: string | undefined): string[] {
  return [
    ...getFarmAppClientEntryFiles(root, srcDir),
    getFarmAppGlobalStylesheetFile(root, srcDir),
  ];
}

/**
 * An RSC entry file created or deleted restarts the dev server, so the server the restart closes
 * sends no hot update for it. Its page reload would reach the server as it stops listening and
 * leave the browser's connection error in the tab. Vite's client loads the page again once the
 * next server answers.
 */
function farmRscEntryFilesHotUpdatePlugin(files: readonly string[]): Plugin {
  return {
    name: "farm:rsc-entry-files-hot-update",
    hotUpdate: {
      // Last, so a plugin that adds modules for the file (the stylesheet's, say) adds none.
      order: "post",
      handler({ type, file }) {
        if (type !== "update" && files.includes(path.resolve(file))) return [];
      },
    },
  };
}

/**
 * Reports an edit to one of `files` to `onConfigChange`: a module a config file imports, or an
 * instrumentation file. Each loads once per server, like the config. A file outside the app
 * root, which Vite does not watch, is added to the watcher.
 */
function reportFarmRestartFileEdits(
  server: ViteDevServer,
  root: string,
  files: () => ReadonlySet<string>,
  onConfigChange: (file: string) => void,
): void {
  watchPathsOutsideRoot(server, root, files());
  for (const event of ["add", "change", "unlink"] as const) {
    server.watcher.on(event, (file: string) => {
      const resolved = path.resolve(file);
      if (!files().has(resolved)) return;
      onConfigChange(path.relative(root, resolved).split(path.sep).join("/"));
    });
  }
}

/**
 * Writes the app's route and API types (`farm.d.ts`, `lib/api.generated.ts`) as the server starts,
 * and again when a file is added to or removed from an app directory, or an API or programmatic
 * routes file changes. Farm's Vite plugin does this for other apps; the RSC pipeline that serves
 * an app with `serverComponents` has none. A failure is reported and the server keeps running.
 */
function writeFarmRscTypeArtifacts(
  server: ViteDevServer,
  config: Promise<ResolvedFarmConfig>,
): void {
  const polyroute = hasPolyroutePlugin(server.config.plugins);
  // One write at a time, so an earlier one never finishes last.
  let writing = Promise.resolve();
  const write = () => {
    writing = writing.then(() =>
      import("../type-artifacts").then(({ writeFarmTypeArtifactsForConfig }) =>
        writeFarmTypeArtifactsForConfig(config, polyroute),
      ),
    );
  };
  write();

  void config.then(
    (farmConfig) => {
      const srcDirs = getFarmSourceRoots(farmConfig).map((source) =>
        path.resolve(source.root, source.srcDir),
      );
      const appDirs = getFarmAppDirectories(farmConfig).map((dir) => path.resolve(dir));
      let scheduled: ReturnType<typeof setTimeout> | undefined;
      for (const event of ["add", "change", "unlink"] as const) {
        server.watcher.on(event, (file: string) => {
          const resolved = path.resolve(file);
          const name = path.basename(resolved);
          const within = (dir: string) => resolved.startsWith(dir + path.sep);
          const routesFile = srcDirs.some(within) && isProgrammaticRoutesFileName(name);
          const apiFile =
            appDirs.some((dir) => within(path.join(dir, "api"))) &&
            (isFarmAPIRouteFileName(name, polyroute) ||
              (polyroute && isPolyrouteRouteDeclarationFileName(name)));
          if (!routesFile && !apiFile && (event === "change" || !appDirs.some(within))) return;
          clearTimeout(scheduled);
          scheduled = setTimeout(write, 100);
        });
      }
    },
    // The first write reports the failure.
    () => {},
  );
}

/** Reports .env and other restart file edits from every server Vite creates, a restarted one too. */
function farmEnvFileEditsPlugin(
  root: string,
  mode: string,
  onConfigChange: (file: string) => void,
  restartFiles?: () => ReadonlySet<string>,
): import("vite").Plugin {
  return {
    name: "farm:env-file-edits",
    configureServer: {
      // Wraps the restart after the dev lifecycle plugin, which comes before this one, wraps it:
      // a skipped restart never reaches the lifecycle, which refuses one for a closed server.
      order: "post",
      handler(server) {
        return () => {
          reportFarmEnvFileEdits(server, root, mode, onConfigChange);
          if (restartFiles) reportFarmRestartFileEdits(server, root, restartFiles, onConfigChange);
        };
      },
    },
  };
}

function formatRestartError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
    if (error instanceof FarmDeferredStartupError) {
      // A setup that failed before `listen` ran was cleaned up first, so the listener opened
      // after that is still up. Release the port: a restart after a config edit reuses it.
      await closeListeningHttpServer(server.httpServer);
      throw error.cause;
    }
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
