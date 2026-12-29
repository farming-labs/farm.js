import { createBundledEnv } from "../env";
import { warnFarmBundledServerEnv } from "./bundled-env";
import type { ResolvedFarmConfig } from "../config";
import { mayUseFarmNodeAdapter } from "../nitro/node-adapter";
import type { RouteManager } from "../routing/route-manager";
import {
  getDefaultDeployOutputDir,
  getDeployTargetForPreset,
  resolveDeployOutputPath,
} from "../config";
import type { ViteDevServer } from "vite";
import path from "path";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { logger } from "../utils";
import { createFarmApp } from "../app";
import { APIRouteManager } from "../api/route-manager";
import { resolveFarmAPIServerBasePath } from "../api/server-path";
import { getFarmIntegrationPluginServerRuntime } from "../integrations";
import { getFarmAppDirectories } from "../layers";
import { resolveFarmImageProviderForRuntime } from "../image-runtime";
import { hasPolyroutePluginOption } from "../api/route-files";
import { PluginManager } from "../plugin";
import { emitAPIRouteDiscovery, emitPageRouteDiscovery } from "../plugin-route-discovery";
import { warnOnRuntimeEndpointShadows } from "../plugin-runtime-endpoint-shadows";
import { farmCloudflareModulesPlugin } from "../cloudflare-modules";
import { farmEnvironmentFunctionsPlugin } from "../environment-vite";
import { farmFontImportsPlugin, isFarmLayoutModule } from "../font-vite";
import { createFarmSourceAlias, mergeFarmViteConfig } from "../server/vite-config";
import { getFarmRendererComponentExtensions, loadFarmRendererVitePlugins } from "../renderer";
import { loadFarmProductionVite, type FarmProductionViteRuntime } from "./production-vite";
import { withProductionNodeEnv } from "./production-node-env";
import { createFarmProjectModuleSsrEnvironment } from "./project-module-runner";
import { closeFarmDevModuleServer, createLazyFarmDevModuleServer } from "../dev-module";
import { runFarmBuildFailureHook } from "./failure-hooks";
import {
  beginFarmBuildCache,
  checkFarmBuildCacheHit,
  endFarmBuildCache,
  resolveFarmBuildCacheFile,
  writeFarmBuildCacheManifest,
  type FarmBuildCacheSession,
} from "./build-cache";
import {
  resolvePackageClientBoundaryCacheFile,
  usePackageClientBoundaryCacheFile,
  withPackageClientBoundaryCache,
} from "../utils/package-client-boundary-cache";
import {
  persistFarmClientOnlyScanCache,
  resolveFarmClientOnlyScanCacheFile,
  useFarmClientOnlyScanCacheFile,
} from "../islands-react-server-exports";
import { resolveRouteHydrationPlanCacheFile } from "../utils/route-hydration-plan-cache";

interface BuildOptions {
  preset?: string;
  root?: string;
  universal?: boolean; // Use universal build pattern (TanStack Start style)
  /** @internal Production Vite preload started by the CLI. */
  productionVite?: FarmProductionViteRuntime | Promise<FarmProductionViteRuntime>;
  /** @internal Where this package's own build saves the Node adapter that it ships. */
  nodeAdapterTemplateDir?: string;
}

interface BuildTargetBaseline {
  preset: string;
  distDir: string;
  outputDir: string;
  outputWasDerived: boolean;
}

/**
 * Build Farm.js application for production
 */
export async function build(config: ResolvedFarmConfig, options: BuildOptions = {}) {
  return withProductionNodeEnv(() =>
    withPackageClientBoundaryCache(() => buildWithProductionNodeEnv(config, options)),
  );
}

/**
 * Whether a page's source looks prerendered, which takes Nitro. It only decides when Nitro starts
 * to load: the build finds out for certain later, and loads it then if this was wrong.
 */
async function hasLikelyStaticPage(routeManager: RouteManager): Promise<boolean> {
  const sources = await Promise.all(
    [...routeManager.getRoutes().values()].map((route) =>
      routeManager.readRouteSourceForConfig(route.modulePath),
    ),
  );
  return sources.some(
    (source) =>
      source === undefined ||
      /force-static|getStaticPaths|generateStaticParams|revalidate|\bppr\b/.test(source),
  );
}

/** Every build path derived from config, recomputed once plugins have transformed it. */
function createBuildTargetBaseline(config: ResolvedFarmConfig): BuildTargetBaseline {
  const preset = config.preset || "node-server";
  const distDir = config.distDir || ".farm";
  const outputDir = config.deploy.outputDir;
  return {
    preset,
    distDir,
    outputDir,
    outputWasDerived:
      outputDir === getDefaultDeployOutputDir(config.deploy.target, preset, distDir),
  };
}

function resolveBuildTargets(
  config: ResolvedFarmConfig,
  options: BuildOptions,
  baseline: BuildTargetBaseline,
) {
  const root = options.root || config.root || process.cwd();
  const preset = options.preset || config.preset || "node-server";
  const distDir = config.distDir || ".farm";
  const outputWasReplaced = config.deploy.outputDir !== baseline.outputDir;
  const shouldRefreshDerivedOutput =
    baseline.outputWasDerived &&
    !outputWasReplaced &&
    (preset !== baseline.preset || distDir !== baseline.distDir);
  const deployTarget =
    preset === config.deploy.preset ? config.deploy.target : getDeployTargetForPreset(preset);
  const outputDir = shouldRefreshDerivedOutput
    ? getDefaultDeployOutputDir(deployTarget, preset, distDir)
    : config.deploy.outputDir;

  return {
    root,
    preset,
    srcDir: config.srcDir || "src",
    distDir,
    deployTarget,
    outputDir,
    deployOutputDir: resolveDeployOutputPath(root, outputDir),
  };
}

async function buildWithProductionNodeEnv(inputConfig: ResolvedFarmConfig, options: BuildOptions) {
  let config = inputConfig;
  const targetBaseline = createBuildTargetBaseline(config);
  let targets: ReturnType<typeof resolveBuildTargets> | undefined;
  let productionViteResultPromise =
    options.universal === false || !options.productionVite
      ? undefined
      : Promise.allSettled([Promise.resolve(options.productionVite)]);
  let universalBuildModulePromise: Promise<typeof import("../nitro/universal-build")> | undefined;
  let nitroBuilderResultPromise:
    | Promise<PromiseSettledResult<typeof import("nitro/builder")>>
    | undefined;

  const pluginManager = new PluginManager({
    config,
    isDev: false,
    isProd: true,
  });
  pluginManager.addPlugins(config.plugins || []);
  let projectModuleServer: ViteDevServer | undefined;
  let buildCacheSession: FarmBuildCacheSession | undefined;
  let typeArtifacts: Promise<void> | undefined;
  const rendererBuild = new AbortController();
  const preloadNitroBuilder = () => {
    nitroBuilderResultPromise = import("nitro/builder").then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason) => ({ status: "rejected" as const, reason }),
    );
  };

  try {
    await pluginManager.runHookParallel("init");

    // Settle plugin config before deriving the paths and deployment plan used
    // by the production pipeline. Otherwise the build can report the returned
    // config while still writing to the original locations.
    config = await pluginManager.runHookSerial("config", config);
    if (options.universal === false && config.plugins.some((plugin) => plugin.routes)) {
      throw new Error(
        "Plugin API routes require the default universal production build. Remove universal: false.",
      );
    }
    targets = resolveBuildTargets(config, options, targetBaseline);
    config = {
      ...config,
      preset: targets.preset,
      deploy: {
        ...config.deploy,
        target: targets.deployTarget,
        preset: targets.preset,
        outputDir: targets.outputDir,
      },
    };
    config = {
      ...config,
      images: resolveFarmImageProviderForRuntime(config.images, {
        root: targets.root,
        preset: targets.preset,
      })!,
    };
    if (config.docs?.enabled) {
      const { loadFarmDocsEngine } = await import("../docs/engine");
      await loadFarmDocsEngine();
    }
    pluginManager.updateContext({ config });
    const { root, preset, srcDir, distDir, deployOutputDir } = targets;
    const buildCacheContext = {
      config,
      targets,
      universal: options.universal !== false,
    };
    if (await checkFarmBuildCacheHit(buildCacheContext)) {
      logger.info(
        `⚡ Reused the previous build: nothing it read has changed (preset: ${preset}). ` +
          "Set FARM_BUILD_CACHE=0 to build anyway.",
      );
      logger.success(`✅ Build completed successfully! (preset: ${preset})`);
      logger.info(`📁 Output directory: ${deployOutputDir}`);
      return;
    }
    buildCacheSession = beginFarmBuildCache(buildCacheContext);
    const changesNitro =
      pluginManager.hasHook("beforeNitroBuild") || options.nodeAdapterTemplateDir !== undefined;
    if (options.universal !== false) {
      if (!productionViteResultPromise) {
        productionViteResultPromise = Promise.allSettled([loadFarmProductionVite()]);
      }
      if (!mayUseFarmNodeAdapter({ config, preset, root, changesNitro })) preloadNitroBuilder();
      universalBuildModulePromise = import("../nitro/universal-build");
    }
    usePackageClientBoundaryCacheFile(resolvePackageClientBoundaryCacheFile(root, distDir));
    useFarmClientOnlyScanCacheFile(resolveFarmClientOnlyScanCacheFile(root, distDir), false, root);

    logger.info(`🚜 Building Farm.js application with preset: ${preset}...`);

    await pluginManager.setupPlugins();
    await pluginManager.runHookParallel("beforeBundle", {
      root,
      preset,
      universal: options.universal !== false,
      distDir,
      outputDir: deployOutputDir,
    });

    // Step 1: Initialize Farm app to get route managers
    logger.info("🔍 Discovering routes and API endpoints...");
    const productionViteResult = productionViteResultPromise
      ? (await productionViteResultPromise)[0]
      : undefined;
    if (productionViteResult?.status === "rejected") throw productionViteResult.reason;
    const productionVite = productionViteResult?.value;
    const createViteServer = productionVite
      ? productionVite.createServer
      : (await import("vite")).createServer;
    const hasConfiguredPolyroute = await hasPolyroutePluginOption(config.vite?.plugins);
    projectModuleServer =
      options.universal !== false
        ? createLazyFarmDevModuleServer(
            () => createProjectModuleServer(createViteServer, config, root, rendererBuild.signal),
            { root },
          )
        : await createProjectModuleServer(createViteServer, config, root, rendererBuild.signal);
    const farmApp = createFarmApp(config, projectModuleServer);
    // The universal build's later analyses start from what the plan as the app initializes learns.
    if (options.universal !== false) {
      farmApp.getRouteManager().keepBuildSourceSnapshot();
      farmApp.getRouteManager().enableStaticRouteConfigExtraction();
    }
    farmApp
      .getRouteManager()
      .useHydrationPlanCacheFile(resolveRouteHydrationPlanCacheFile(root, distDir));
    await farmApp.initialize();

    const routeManager = farmApp.getRouteManager();
    const serverRenderer = farmApp.getServerRenderer();
    if (
      options.universal !== false &&
      !nitroBuilderResultPromise &&
      (await hasLikelyStaticPage(routeManager))
    ) {
      preloadNitroBuilder();
    }
    const buildSourceSnapshot = routeManager.peekBuildSourceSnapshot();

    typeArtifacts = (async () => {
      const { generateFarmTypeArtifacts } = await import("../type-artifacts");
      const extraDocsRoutes = config.docs?.enabled
        ? (await import("../docs")).getFarmDocsRouteTypeEntries(config.docs)
        : [];
      await generateFarmTypeArtifacts({
        root,
        srcDir,
        layers: config.layers,
        storage: config.storage,
        plugins: config.plugins,
        extraRoutes: [
          ...(config.openapi?.enabled && config.openapi.route ? [config.openapi.route] : []),
          ...extraDocsRoutes,
        ],
        suppressLintOnLink: config.suppressLintOnLink,
        componentExtensions: config.renderer.componentExtensions,
        renderer: config.renderer,
        i18nConfig: config.i18n,
        // Match the routes the API route manager below discovers through this server.
        polyroute: hasConfiguredPolyroute,
        sourceSnapshot: buildSourceSnapshot,
      });
    })().catch((error: unknown) => {
      // Non-fatal; type generation is for DX only. But say so: a silently
      // skipped run leaves src/farm.d.ts describing routes that no longer
      // exist, which reads as the framework having gone stale.
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`Route type generation failed (farm.d.ts may be stale): ${message}`);
    });

    // Type artifacts and API discovery scan independent inputs. Run API discovery before
    // bundling and overlap type-artifact generation with bundling until buildEnd.
    const apiRouteManager = new APIRouteManager(
      getFarmAppDirectories(config),
      projectModuleServer,
      {
        throwOnLoadError: true,
        plugins: config.plugins,
        i18n: farmApp.getI18nRuntime(),
        bodySizeLimit: config.server.bodySizeLimit,
        basePath: resolveFarmAPIServerBasePath(config.api),
        polyroute: hasConfiguredPolyroute,
        sourceSnapshot: buildSourceSnapshot,
      },
    );
    await apiRouteManager.discoverRoutes();
    await emitPageRouteDiscovery(pluginManager, routeManager);
    await emitAPIRouteDiscovery(pluginManager, apiRouteManager);

    warnFarmBundledServerEnv(config.env);

    // Use universal build pattern if enabled
    if (options.universal !== false) {
      const runtimePlugins = (config.plugins ?? []).filter(
        (plugin) => getFarmIntegrationPluginServerRuntime(plugin) !== false,
      );
      warnOnRuntimeEndpointShadows(runtimePlugins, config, routeManager, apiRouteManager);
      const { buildUniversal } = await universalBuildModulePromise!;
      // Default to universal build (new pattern)
      await buildUniversal(config, routeManager, apiRouteManager, serverRenderer, {
        preset,
        root,
        pluginManager,
        productionVite,
        nitroBuilderResult: nitroBuilderResultPromise,
        deferNitroBuilder: nitroBuilderResultPromise === undefined,
        nodeAdapterTemplateDir: options.nodeAdapterTemplateDir,
        rendererBuildLifetime: rendererBuild.signal,
      });
    } else {
      const { build: legacyViteBuild } = await import("vite");
      // Legacy build pattern (for backward compatibility)
      // Step 1: Build client bundle with Vite
      logger.info("📦 Building client bundle...");
      await buildClient(legacyViteBuild, config, root, srcDir, path.join(root, distDir, "client"));

      // Step 2: Build SSR bundle with Vite
      logger.info("📦 Building SSR bundle...");
      await buildSSR(legacyViteBuild, config, root, srcDir, path.join(root, distDir, "server"));

      // Step 3: Build with Nitro
      logger.info(`🚀 Building server with Nitro (preset: ${preset})...`);
      await buildNitro(
        config,
        routeManager,
        apiRouteManager,
        serverRenderer,
        preset,
        root,
        distDir,
        pluginManager,
      );
    }

    await typeArtifacts;
    await pluginManager.runHookParallel("buildEnd");
    await pluginManager.runHookParallel("afterBundle", {
      root,
      preset,
      universal: options.universal !== false,
      distDir,
      outputDir: deployOutputDir,
      success: true,
    });

    if (options.universal !== false && !hasDynamicStaticPathGenerator(routeManager)) {
      await writeFarmBuildCacheManifest(buildCacheContext, buildCacheSession);
    } else {
      try {
        rmSync(resolveFarmBuildCacheFile(root, distDir), { force: true });
      } catch {
        // Ignore cleanup failure.
      }
    }

    // The one completion summary for the whole pipeline: inner stages and the
    // CLI stay quiet so success is reported exactly once, and the line that
    // names the output directory also names the preset that chose it.
    logger.success(`✅ Build completed successfully! (preset: ${preset})`);
    logger.info(`📁 Output directory: ${deployOutputDir}`);
  } catch (error) {
    // Failure hooks can clean up the project as soon as they run.
    await typeArtifacts;
    const { root, preset, distDir, deployOutputDir } =
      targets ?? resolveBuildTargets(config, options, targetBaseline);
    await runFarmBuildFailureHook(() =>
      pluginManager.runHookParallel("onError", {
        phase: "build",
        error,
        meta: {
          root,
          preset,
        },
      }),
    );
    await runFarmBuildFailureHook(() =>
      pluginManager.runHookParallel("afterBundle", {
        root,
        preset,
        universal: options.universal !== false,
        distDir,
        outputDir: deployOutputDir,
        success: false,
      }),
    );
    // The CLI reports the failure once; logging it here too printed it at every layer.
    throw error;
  } finally {
    endFarmBuildCache(buildCacheSession);
    try {
      const persistPromise = persistFarmClientOnlyScanCache().catch(() => {});
      try {
        await closeFarmDevModuleServer(projectModuleServer);
      } finally {
        await persistPromise;
      }
    } finally {
      rendererBuild.abort();
    }
  }
}

function hasDynamicStaticPathGenerator(
  routeManager: ReturnType<ReturnType<typeof createFarmApp>["getRouteManager"]>,
): boolean {
  for (const [, entry] of routeManager.getRoutes()) {
    if (
      !entry.pattern.includes(":") &&
      !entry.pattern.includes("*") &&
      !entry.pattern.includes("[")
    ) {
      continue;
    }
    try {
      const source = readFileSync(entry.modulePath, "utf8");
      if (/\b(?:getStaticPaths|generateStaticParams)\b/.test(source)) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

async function createProjectModuleServer(
  createViteServer: FarmProductionViteRuntime["createServer"],
  config: ResolvedFarmConfig,
  root: string,
  buildLifetime: AbortSignal,
): Promise<ViteDevServer> {
  const { farmRendererNeutralEntriesPlugin, farmServerOnlyEntriesPlugin } = await import("../vite");
  const rendererVitePlugins = await loadFarmRendererVitePlugins(config.renderer, root, {
    ssr: true,
    buildLifetime,
  });
  const viteConfig = mergeFarmViteConfig(
    {
      root,
      appType: "custom",
      mode: "production",
      css: {
        postcss: {
          plugins: [],
        },
      },
      plugins: [
        ...(rendererVitePlugins as any[]),
        farmFontImportsPlugin({
          root,
          basePath: config.basePath,
          publicDir: config.publicDir,
          isLayoutModule: (id) => isFarmLayoutModule(id, getFarmAppDirectories(config)),
        }),
        farmEnvironmentFunctionsPlugin({ renderer: config.renderer }),
        farmCloudflareModulesPlugin("node"),
        // Route modules load here at build time (rendering config, prerendering): `server-only`
        // resolves as it does in the server build. Module-entry packages load pre-bundled, as in
        // `farm dev`: unbundled, lucide-react alone is ~1,750 modules through the module runner,
        // which a docs build waited on after its bundles.
        farmServerOnlyEntriesPlugin({
          prebundleServerPackages: true,
          distDir: config.distDir || ".farm",
        }),
        farmRendererNeutralEntriesPlugin(config.renderer),
      ],
      server: {
        middlewareMode: true,
        hmr: false,
      },
      resolve: {
        alias: createFarmSourceAlias(root, config.srcDir),
        dedupe: [...(config.renderer.dedupe || [])],
      },
      optimizeDeps: {
        noDiscovery: true,
      },
      logLevel: "silent",
    },
    config.vite,
  );

  return createViteServer({
    ...viteConfig,
    root,
    // Vite keys its pre-bundled dependencies on the config, mode included, so this server and
    // `farm dev` sharing one cache would each rebuild it after the other ran.
    cacheDir: path.join(
      path.resolve(root, viteConfig.cacheDir ?? path.join("node_modules", ".vite")),
      "farm-build",
    ),
    configFile: false,
    appType: "custom",
    mode: "production",
    esbuild: {
      ...(typeof viteConfig.esbuild === "object" ? viteConfig.esbuild : {}),
      jsxDev: false,
    },
    server: {
      ...viteConfig.server,
      middlewareMode: true,
      hmr: false,
      // This server only loads modules for a single build. HMR alone does not
      // disable filesystem watching, which can race with generated output.
      watch: null,
    },
    optimizeDeps: {
      ...viteConfig.optimizeDeps,
      noDiscovery: true,
    },
    // An app or plugin that brings its own SSR environment keeps it.
    environments: viteConfig.environments?.ssr?.dev?.createEnvironment
      ? viteConfig.environments
      : {
          ...viteConfig.environments,
          ssr: {
            ...viteConfig.environments?.ssr,
            ...(await createFarmProjectModuleSsrEnvironment(viteConfig)),
          },
        },
  });
}

/**
 * Build client bundle
 */
async function buildClient(
  viteBuild: (typeof import("vite"))["build"],
  config: ResolvedFarmConfig,
  root: string,
  srcDir: string,
  outputDir: string,
) {
  const {
    farmI18nClientBridgePlugin,
    farmIslandContainersPlugin,
    farmRendererNeutralEntriesPlugin,
    farmPlugin,
    farmServerOnlyEntriesPlugin,
  } = await import("../vite");
  const { PluginManager } = await import("../plugin");

  const pluginManager = new PluginManager({
    config,
    isDev: false,
    isProd: true,
  });
  pluginManager.addPlugins(config.plugins || []);

  await viteBuild({
    root,
    build: {
      outDir: outputDir,
      emptyOutDir: true,
      rollupOptions: {
        input: resolveLegacyPageEntry(config, root, srcDir),
      },
    },
    plugins: [
      farmI18nClientBridgePlugin(),
      farmServerOnlyEntriesPlugin({ distDir: config.distDir || ".farm" }),
      farmRendererNeutralEntriesPlugin(config.renderer),
      farmIslandContainersPlugin(config),
      farmPlugin(config, pluginManager),
      farmEnvironmentFunctionsPlugin(config),
    ],
    mode: "production",
  });
}

/**
 * Build SSR bundle
 */
async function buildSSR(
  viteBuild: (typeof import("vite"))["build"],
  config: ResolvedFarmConfig,
  root: string,
  srcDir: string,
  outputDir: string,
) {
  const { farmI18nClientBridgePlugin, farmIslandContainersPlugin, farmPlugin } =
    await import("../vite");
  const { PluginManager } = await import("../plugin");

  const pluginManager = new PluginManager({
    config,
    isDev: false,
    isProd: true,
  });
  pluginManager.addPlugins(config.plugins || []);

  const ssrEntry = resolveLegacyPageEntry(config, root, srcDir);

  await viteBuild({
    root,
    build: {
      ssr: true,
      outDir: outputDir,
      emptyOutDir: true,
      rollupOptions: {
        input: ssrEntry,
      },
    },
    define: {
      __FARM_API_BASE_URL__: JSON.stringify(config.api.baseURL),
      __FARM_ENV__: JSON.stringify(createBundledEnv(config.env)),
      __FARM_PUBLIC_ENV__: JSON.stringify(config.env?.public || {}),
    },
    plugins: [
      farmI18nClientBridgePlugin(),
      farmIslandContainersPlugin(config),
      farmPlugin(config, pluginManager),
      farmEnvironmentFunctionsPlugin(config),
    ],
    mode: "production",
  });
}

function resolveLegacyPageEntry(config: ResolvedFarmConfig, root: string, srcDir: string): string {
  const appDir = path.join(root, srcDir, "app");
  for (const extension of getFarmRendererComponentExtensions(config.renderer)) {
    const candidate = path.join(appDir, `page${extension}`);
    if (existsSync(candidate)) return candidate;
  }
  return path.join(appDir, "page.tsx");
}

/**
 * Build with Nitro
 */
async function buildNitro(
  config: ResolvedFarmConfig,
  routeManager: any,
  apiRouteManager: APIRouteManager,
  serverRenderer: any,
  preset: string,
  root: string,
  distDir: string,
  pluginManager?: PluginManager,
) {
  const [{ createNitroConfig }, { createNitro, build: nitroBuild }] = await Promise.all([
    import("../nitro"),
    import("nitro/builder"),
  ]);
  let nitroConfig = await createNitroConfig(
    config,
    routeManager,
    apiRouteManager,
    serverRenderer,
    preset,
  );

  if (pluginManager) {
    nitroConfig = await pluginManager.runHookSerial("beforeNitroBuild", nitroConfig);
  }

  // Directory structure:
  // .farm/
  //   ├── client/          - Client-side build output (Vite)
  //   ├── server/          - SSR build output (Vite)
  //   ├── .nitro/          - Nitro's build directory (temporary, where it does its work)
  //   │   └── server/      - Handlers and source files for Nitro
  //   └── .output/         - Final deployable output (this is what gets deployed)
  //       ├── server/      - Serverless function bundles
  //       ├── public/      - Static assets
  //       └── config.json  - Vercel routing config
  //
  // IMPORTANT: Nitro is configured to output to .farm/.output (NOT .nitro/.output)
  // This is ensured by explicitly setting output.dir in the Nitro config
  //
  // Build flow:
  // 1. Vite builds client → .farm/client
  // 2. Vite builds SSR → .farm/server
  // 3. Copy client assets → .farm/.output/public
  // 4. Copy SSR bundles → .farm/.nitro/server/farm
  // 5. Nitro builds from .farm/.nitro → outputs to .farm/.output (via output.dir config)
  // 6. Deploy from .farm/.output

  // Ensure output directory exists before building
  const outputDir = resolveDeployOutputPath(root, config.deploy.outputDir);
  const serverOutputDir = path.join(outputDir, "server");
  const publicOutputDir = path.join(outputDir, "public");
  const { mkdir, cp } = await import("fs/promises");
  await mkdir(serverOutputDir, { recursive: true });
  await mkdir(publicOutputDir, { recursive: true });

  // Copy client assets to public directory for Nitro to serve
  // This ensures Vercel can serve static files from the public directory
  const clientDir = path.join(root, distDir, "client");
  try {
    // Ensure public directory exists
    await mkdir(publicOutputDir, { recursive: true });

    // Copy all client assets including manifest
    await cp(clientDir, publicOutputDir, { recursive: true });
    logger.info("📦 Copied client assets to public directory");

    // Verify important files are present
    const manifestPath = path.join(publicOutputDir, "farm-client-manifest.json");
    const assetsDir = path.join(publicOutputDir, "assets");
    const manifestExists = await import("fs/promises").then((fs) =>
      fs
        .access(manifestPath)
        .then(() => true)
        .catch(() => false),
    );
    const assetsExist = await import("fs/promises").then((fs) =>
      fs
        .access(assetsDir)
        .then(() => true)
        .catch(() => false),
    );

    if (manifestExists && assetsExist) {
      logger.info("✅ Verified client assets are present");
    } else {
      logger.warn("⚠️  Some client assets may be missing");
    }
  } catch (error) {
    logger.error(`❌ Failed to copy client assets: ${error}`);
    throw error;
  }

  // Copy SSR bundles to Nitro server directory so they're included in the build
  // These go into .farm/.nitro/server/farm (build directory)
  // Nitro will then bundle them and output to .farm/.output/server
  const serverDir = path.join(root, distDir, "server");
  const nitroServerDir = path.join(root, distDir, ".nitro", "server", "farm");
  try {
    await mkdir(nitroServerDir, { recursive: true });
    await cp(serverDir, nitroServerDir, { recursive: true });
    logger.info("📦 Copied SSR bundles to Nitro server directory");
  } catch (error) {
    logger.warn(`Could not copy SSR bundles: ${error}`);
  }

  // Create Nitro instance - this handles preset loading and config preparation
  // The createNitro function loads the preset and normalizes the config
  const nitro = await createNitro(nitroConfig);

  // Populate the runtime registry before building
  // This ensures route managers are available at runtime
  // Note: The registry will be populated again in the build:before hook
  // but we also populate it here to ensure it's available
  // Registry file is in .farm/.nitro/server (build directory)
  // But will be bundled and available in .farm/.output/server (output directory)
  const registryPath = path.join(root, distDir, ".nitro", "server", "farm-registry.ts");
  try {
    const { farmRegistry } = await import(/* @vite-ignore */ registryPath);
    farmRegistry.apiRouteManager = apiRouteManager;
    farmRegistry.routeManager = routeManager;
    farmRegistry.serverRenderer = serverRenderer;
    farmRegistry.env = createBundledEnv(config.env);

    // Store route paths for SSR module loading
    const routePaths: Record<string, string> = {};
    for (const [pattern, entry] of routeManager.getRoutes()) {
      const bundledPath = entry.modulePath
        .replace(/.*\/src\/app\//, "")
        .replace(/\.(tsx?|jsx?)$/, ".js");
      routePaths[pattern] = bundledPath;
    }
    farmRegistry.routePaths = routePaths;

    // Load client manifest
    try {
      const clientManifestPath = path.join(root, distDir, "client", "farm-client-manifest.json");
      const { readFile } = await import("fs/promises");
      const manifestContent = await readFile(clientManifestPath, "utf-8");
      farmRegistry.clientManifest = JSON.parse(manifestContent);
    } catch {
      farmRegistry.clientManifest = {};
    }
  } catch (error) {
    logger.warn(`Could not populate registry: ${error}`);
  }

  // Build Nitro with the prepared instance
  await nitroBuild(nitro);

  if (pluginManager) {
    await pluginManager.runHookParallel("afterNitroBuild", {
      root,
      preset,
      distDir,
      outputDir: resolveDeployOutputPath(root, config.deploy.outputDir),
      serverDir: path.resolve(nitro.options.output.serverDir),
    });
  }
}
