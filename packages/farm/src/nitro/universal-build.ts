import { randomBytes } from "node:crypto";
import { toBakedMarkdownSourcePath } from "../markdown-source-path";
import type { FarmSearchPreserveRoute } from "../client/search-preserve-routes";
import {
  FARM_CLIENT_ROOT_ID,
  FARM_CLIENT_ROOT_NEUTRAL_ID,
  loadFarmClientRoot,
  resolveFarmClientRoot,
} from "../client-root-exports";
import { FARM_NATIVE_TREE_CONTENT_TYPE } from "../mobile/native-tree-type";

/** Replaced with the client CSS by href, for the native tier's tree (apps with a mobile block). */
const FARM_NATIVE_STYLESHEETS_PLACEHOLDER = "__FARM_NATIVE_STYLESHEETS__";

async function readFarmNativeStylesheets(
  clientOutputDir: string,
  clientCssHref: string,
): Promise<Record<string, string>> {
  const fs = await import("node:fs/promises");
  try {
    return {
      [clientCssHref]: await fs.readFile(
        path.join(clientOutputDir, clientCssHref.slice(1)),
        "utf8",
      ),
    };
  } catch {
    return {};
  }
}
import { resolveServerActionsConfig } from "../server-action-security";
import {
  readFarmServerComponentsConfig,
  resolveFarmServerComponentsMode,
} from "../server-components-mode";
import { resolveFarmIslxActionsMode } from "../server-actions-mode";
import { createBundledEnv } from "../env";
import { generateNativeMCPPluginSource } from "./native-mcp-source";
import {
  createFarmNodeAdapterBuilder,
  createFarmNodeAdapterTemplatePlugin,
  findFarmNodeAdapter,
  hasOwnNitroConfiguration,
  signFarmNodeAdapter,
  writeFarmNodeAdapter,
} from "./node-adapter";
import { createNitroStaticRangePlugin } from "./static-range";
import { createNitroScheduleRunnerPlugin } from "./schedule-runner";
import { FARM_MOBILE_SESSION_PLUGIN } from "../mobile/session";
import { FARM_NATIVE_SERVER_FN_PLUGIN } from "../mobile/native-server-fn-names";
import { collectFarmNativeServerFns, findFarmNativeScreenFiles } from "../mobile/native-server-fns";
import { getFarmMarkdownAlternatePath } from "../markdown";
import { _collectFarmStorageModules } from "../storage";
import { FARM_API_CATALOG_PATH, resolveFarmApiCatalogInput } from "../api-catalog";
import {
  FARM_APP_MANIFEST_LEGACY_PATH,
  FARM_APP_MANIFEST_PATH,
  resolveFarmAppManifestInput,
} from "../app-manifest";
import { resolveFarmAppPackages } from "../app-manifest-packages";
import { collectFarmWebMCPTools } from "../app-manifest-webmcp";
import {
  createFarmDefaultMCPServer,
  farmConfigMountsMCP,
  FARM_DEFAULT_MCP_PATH,
} from "../agent-mcp";
import { loadFarmPublicAgentSkillsSync } from "../agent-skills-fs";
import { FARM_VERSION } from "../version";
import { canFarmSkipKeptLayoutRender } from "../islands-kept-layouts";
import type { RedirectConfig, ResolvedFarmConfig, RewriteConfig } from "../config";
import { hasCustomFarmRouteContext, resolveDeployOutputPath } from "../config";
import {
  FARM_CLIENT_BOOT_SRC_PLACEHOLDER,
  FARM_CLIENT_CSS_HREF_PLACEHOLDER,
  FARM_CLIENT_JS_SRC_PLACEHOLDER,
  FARM_CLIENT_STYLESHEET_PLACEHOLDER,
  findFingerprintedClientEntry,
  resolveClientBootSrc,
  resolveClientStylesheetLinkHref,
  resolveHashedClientCssHref,
  resolveHashedClientJsSrc,
} from "./client-css-href";
import {
  createFarmMobileClientManifestPlugin,
  encodeFarmMobileShellClient,
  finalizeFarmMobileClient,
  FARM_MOBILE_CLIENT_ENTRY_NAME,
  FARM_MOBILE_SHELL_CLIENT_PLACEHOLDER,
  hasFarmMobileClientEntry,
  removeFarmMobileClientManifest,
} from "./mobile-client";
import { createPlaceholderReplacer } from "./placeholders";
import type { RouteManager, ApplicationMetadataRouteEntry } from "../routing/route-manager";
import {
  compareRoutePatternSpecificity,
  compareRouteSpecificity,
  getRoutePatternSpecificity,
} from "../routing/specificity";
import {
  getFarmServerTreeLayoutPatterns,
  layoutsCanCoverSamePage,
} from "../routing/layout-selector";
import {
  generateFarmLayoutScopeSource,
  getFarmClientLayoutScope,
  getRouteDirectoryDepth,
  getRouteFolderScope,
  routeBoundaryCoversDirectory,
  stripRouteGroups,
  type FarmClientLayoutScope,
} from "../routing/route-groups";
import type { APIRouteEndpointSource, APIRouteManager } from "../api/route-manager";
import { resolveFarmAPIServerBasePath } from "../api/server-path";
import { applyFarmBasePath, normalizeFarmBasePath } from "../base-path";
import { normalizeFarmTrailingSlashPathname } from "../trailing-slash";
import type { ServerRenderer } from "../server/renderer";
import type { FarmPlugin, PluginManager } from "../plugin";
import {
  generateFarmClientPluginEntryCode,
  type FarmClientPluginEntryCode,
} from "../client-plugin-build";
import { canBootFarmIslandsClient } from "../islands-client-boot";
import { resolveFarmRouteRootStrategy } from "../island-inference";
import {
  generateClientCachePersistenceCode,
  resolveFarmClientCacheAdapterEntry,
  type ClientCachePersistenceEntryCode,
} from "../client-cache-persistence-build";
import type { Rollup, UserConfig as ViteUserConfig } from "vite";
import os from "os";
import path from "path";
import { constants as fsConstants, existsSync, readFileSync, realpathSync, statSync } from "fs";
import { initSync as initModuleLexer, parse as lexModule } from "es-module-lexer";
import {
  readRouteRenderingDirectiveFromFile,
  resolveRouteRenderingConfig,
  type PrerenderRuleSelection,
} from "../ssg";
import {
  FARM_LAYOUT_ELEMENT_CLIENT_SOURCE,
  FARM_SERVER_TREE_LAYOUT_CLIENT_SOURCE,
} from "../document-layout-client";
import {
  createFarmHoistedTagsSource,
  FARM_NAVIGATION_SCRIPT_SOURCE,
} from "../client/navigation-scripts";
import { createFarmLayoutSlotsSource } from "../client/layout-slots";
import {
  createFarmNavigationSlotsSource,
  FARM_SAME_SLOT_PAGE_SOURCE,
} from "../client/navigation-slots";
import {
  FARM_EARLY_NAVIGATION_SOURCE,
  FARM_NAVIGATION_STREAM_READER_SOURCE,
  createFarmRootPageStreamSource,
  FARM_SHARED_NAVIGATION_STREAM_SOURCE,
  createFarmNavigationStreamSource,
} from "../client/navigation-stream-client";
import { FARM_LATE_PAGE_DIGEST } from "../navigation/late-navigation-recovery";
import { FARM_SHELL_MARK } from "../navigation/segment-navigation";
import { FARM_REFRESH_FIELDS_SOURCE } from "../client/refresh-fields";
import { fileURLToPath } from "url";
import { builtinModules, createRequire } from "module";
import { isDeepStrictEqual } from "node:util";
import { logger, toPosixPath, toViteModuleId } from "../utils";
import { exactIdPattern } from "../utils/hook-filters";
import {
  describeSuppressedAsyncHydration,
  enforceFarmIsolatedHydrationRouteBudget,
  getClientModuleHydrationPlan,
  getClientModuleHydrationPlanKey,
  getClientModuleMetadata,
  getFarmClientHydrationPlanOptions,
  createMarkdownPageHydrationPlanner,
  resolveFarmIsolatedClientHydrationMode,
  usesFarmServerTree,
  withFarmSourceSnapshot,
  type ClientModuleHydrationPlan,
  type FarmClientHydrationPlanOptions,
  type IsolatedClientBoundaryReference,
} from "../utils/client-component";
import type { FarmIsolatedClientHydrationMode, RouteModule } from "../types";
import {
  type FarmSourceSnapshotStore,
  readFarmDirectoryEntries,
  readFarmSnapshotSource,
  withFarmSourceSnapshotOf,
} from "../utils/source-snapshot";
import {
  FARM_MARKDOWN_PRECOMPILED_PAGES,
  isFarmMarkdownPageFile,
  parseMarkdownFrontmatter,
  readFarmMarkdownRouteConfig,
} from "../app-markdown";
import { resolveFarmMdxComponentsModulePath, resolveMdxConfig } from "../app-markdown-config";
import type { ProgrammaticRedirectRoute } from "../routes";
import type { Nitro, NitroConfig } from "nitro/types";
import { resolveFarmVercelSkewProtection } from "./vercel-skew-protection";
import { applyFarmCspHashesToHtml, createFarmCspNonce } from "../security";
import { _runWithFarmCspNonce } from "../server/request";
import {
  applyFarmWorkflowVercelCrons,
  prepareFarmWorkflowsForNitro,
  type PreparedFarmWorkflows,
} from "../workflows";
import {
  applyFarmCronVercelCrons,
  createFarmCronCloudflareConfig,
  toFarmCronCloudflareScheduledTasks,
  type FarmCronJob,
  mergeScheduledTasks,
  prepareFarmCronForNitro,
} from "../cron";
import {
  isPrerenderRouteRule,
  nitroRouteRulesBelowBasePath,
  routeRulesToNitroRouteRules,
  setVercelSwrLifetimes,
} from "../route-rules";
import { findFarmConfigFile, getFarmAppDirectories, getFarmConfigSourceFiles } from "../layers";
import { HOISTED_HEAD_ELEMENT } from "../server/full-document";
import { farmCloudflareModulesPlugin } from "../cloudflare-modules";
import { farmEnvironmentFunctionsPlugin } from "../environment-vite";
import type { ProgrammaticClientRoutes } from "../programmatic-routes-client";
import {
  createFarmDocsLastModifiedManifest,
  FARM_DOCS_LAST_MODIFIED_MANIFEST,
  type FarmDocsLastModifiedManifest,
} from "../docs/last-modified";
import {
  generateFarmDocsSearchClientRuntime,
  generateFarmDocsSearchRendererLoader,
  isFarmDocsSearchEnabled,
  resolveFarmDocsSearchClientModule,
} from "../docs/search-client";
import {
  generateFarmDocsAdapterClientRuntime,
  getFarmDocsAdapterConfigModule,
} from "../docs/adapter-client";
import { getFarmDocsAdapterRenderer, getFarmDocsAdapterUIModule } from "../docs/adapter-descriptor";
import { farmDocsClientConfigPlugin } from "../docs/client-config";
import { resolveFarmDocsFontAssets, toFarmDocsPublicFontAssets } from "../docs/fonts";
import { FARM_VIDEO_PLAYER_PATH } from "../metadata";
import { findFarmPublicFavicon, renderFarmFallbackIconLink } from "../public-favicon";
import { FARM_VIDEO_PLAYER_HTML } from "../video-player";
import { compileFarmDocsManifest } from "../docs/compiler";
import {
  discoverFarmDocsPages,
  getFarmDocsMarkdownPath,
  getFarmDocsRoots,
  listFarmDocsBuiltInPrerenderPages,
  resolveFarmDocsContentDir,
} from "../docs/handler";
import {
  assertFarmDocsAdapterServesNoGuardedPages,
  compileFarmDocsAdapterEdgeManifest,
  farmDocsAdapterServesGuardedPages,
  hasFarmDocsRuntimeAdapter,
  listFarmDocsAdapterPages,
  listFarmDocsAdapterRoutes,
  listFarmDocsPagePaths,
  loadFarmDocsAdapterPageDataPath,
} from "../docs/adapter";
import {
  createFarmClientModulePreloadPlugin,
  encodeFarmBuildJSONPlaceholder,
  encodeFarmClientModulePreloads,
  FARM_CLIENT_MODULE_PRELOADS_PLACEHOLDER,
  readFarmClientModulePreloads,
} from "./client-module-preloads";
import { createFarmClientEntryStylesheetPlugin } from "./client-entry-stylesheet";
import { farmComponentStylesPlugin } from "./component-styles";
import { collectFarmEntryStylesheets } from "./entry-stylesheets";
import { FARM_PAGE_LOADING_CLIENT_SOURCE, findFarmPageLoadingModule } from "./page-loading";
import { skipImportAttributesParse } from "./import-attributes";
import {
  createPrerenderCompressionQueue,
  filterPrerenderServerRouteRules,
  isGzipOnlyCompressPublicAssets,
  hasPrerenderedBody,
  prunePrerenderOnlyFarmRouteRules,
} from "./prerender-optimization";
import { createFarmRouter, matchFarmRoute } from "../router";
import {
  FARM_LAZY_SERVER_TREE_ISLAND,
  FARM_CLIENT_STATUS_MODULE,
  generateFarmClientStatusModule,
  generateFarmStatusPageLoaders,
  type FarmClientStatusPage,
} from "./client-status-module";
import {
  createFarmClientRouteTable,
  FARM_CLIENT_ROUTE_TABLE_MODULE,
  FARM_CLIENT_ROUTE_TABLE_PLACEHOLDER,
  generateFarmClientRouteTableModule,
  readFarmClientRouteTable,
  resolveFarmDocsClientRoutes,
  writeFarmClientRouteTable,
} from "./client-route-table";
import {
  createFarmDocsModulePreloadPlugin,
  encodeFarmDocsModulePreloads,
  FARM_DOCS_MODULE_PRELOADS_PLACEHOLDER,
  readFarmDocsModulePreloads,
} from "../docs/module-preloads";
import type { FarmDocsCompiledManifest } from "../docs/precompiled-runtime";
import { serializeFarmDocsManifest } from "./docs-manifest";
import type { FarmDocsResolvedConfig } from "../docs/types";
import {
  createFarmRouteRuntimeManifest,
  validateFarmRouteRuntimeDeployment,
  writeFarmRouteRuntimeManifest,
} from "../route-runtime-manifest";
import type { FarmRouteRuntimeManifest, FarmRouteRuntimeManifestEntry } from "../route-runtime";
import { createFarmVercelRouteRuntimeFunctions } from "./vercel-route-runtime";
import {
  createFarmVercelStaticNotFoundRoutes,
  FARM_STATIC_NOT_FOUND_PATH,
  FARM_STATIC_NOT_FOUND_REFUSAL_TYPE,
  getFarmMatcherSourceAlternative,
  getFarmStaticNotFoundHandlerSources,
  type FarmVercelStaticNotFoundInput,
} from "./vercel-not-found";
import {
  FARM_STATIC_PAGE_REFUSAL_TYPE,
  getFarmStaticPageRefusal,
  resolveFarmStaticPagesMode,
} from "./static-pages";
import {
  buildFarmVercelRoutes,
  createFarmVercelActionRoutes,
  createFarmVercelCanonicalSlashRoutes,
  createFarmVercelBrotliRoutes,
  createFarmVercelMarkdownRoutes,
  FARM_VERCEL_ROUTE_LIMIT,
  type FarmVercelRoute,
} from "./vercel-assets";
import {
  FARM_IMMUTABLE_ASSET_CACHE_CONTROL,
  listFarmClientOutputFiles,
  planFarmImmutableAssets,
} from "./immutable-assets";
import {
  assertServerReadSSRAssetsSupported,
  collectServerOnlySSRAssets,
  createServerReadSSRAssetsPlugin,
} from "./ssr-public-assets";
import {
  AZURE_API_RUNTIME,
  AZURE_PRESET,
  createFarmAzureEntry,
  resolveNitroAzureUtils,
} from "./azure-entry";
import { routeFarmAzureActions } from "./azure-routes";
import {
  installFarmCompileCacheLauncher,
  startFarmCompileCacheWarmer,
  type FarmCompileCacheWarmer,
} from "./compile-cache";
import {
  createFarmActionCallersPlugin,
  createFarmActionPageTest,
  readFarmActionCallers,
} from "./action-pages";
import {
  describeRouteFilesWithoutComponent,
  findRouteFilesWithoutComponent,
} from "./route-components";
import { nameCodeSplittingGroups } from "./code-splitting-groups";
import { writeFarmCloudflareEnvironment } from "../cloudflare-environment";
import { FARM_CLOUDFLARE_PAGES_HANDLER_SOURCE, fitFarmCloudflareOutput } from "./cloudflare-pages";
import {
  createFarmPrerenderedPagesModule,
  FARM_PRERENDERED_PAGES_MODULE_FILE,
  type FarmPrerenderedPage,
  needsFarmPrerenderedPageCopies,
  writeFarmPrerenderedPageCopies,
} from "./prerendered-pages";
import { createFarmCacheRule, NITRO_CACHE_RULE_ID, resolveNitroCacheRule } from "./cache-rule";
import { createFarmNetlifyEntry, resolveNitroNetlifyEntry } from "./netlify-entry";
import { farmConfigDirnamePlugin } from "../build/source-location";
import { farmStripPlatformConfigPlugin } from "../build/strip-platform-config";
import {
  farmBuildRecordPlugin,
  recordFarmBuildOutputDir,
  recordFarmBuildPrerender,
  recordFarmBuildModule,
} from "../build/build-record";
import { farmPackageImportsPlugin, resolveFarmOptimizedPackageImports } from "../package-imports";
import {
  createReactProductionModePlugin,
  createWorkerProcessRequirePlugin,
} from "../build/production-node-env";
import { runFarmBuildFailureHook } from "../build/failure-hooks";
import type { FarmPlatform } from "../platform";
import {
  createFarmBunServerEntry,
  createFarmNodeServerEntry,
  createFarmDesktopEnvPlugin,
  FARM_DESKTOP_ENV_MODULE_FILE,
  FARM_DESKTOP_ENV_MODULE_SOURCE,
} from "./node-server-entry";
import { resolveFarmNotFoundComponentPath } from "../not-found";
import { readFarmI18nCatalogs } from "../i18n/catalog";
import { hasFarmServerRuntimePlugins } from "../plugin-server-runtime";
import type { FarmI18nCatalogs } from "../i18n/types";
import {
  FARM_INTEGRATION_API_BASE_PATH_KEY,
  getFarmIntegrationPluginServerRuntime,
  getIntegrationProviders,
  providerSupportsIslands,
} from "../integrations";
import {
  generateFarmIntegrationProviderClientCode,
  generateFarmIntegrationProviderServerModules,
  isRendererCompiledComponent,
} from "../integration-provider-build";
import {
  hasPolyroutePlugin,
  importsPolyrouteCoreModules,
  isPolyrouteRouteFileName,
  usePolyrouteCoreModuleImports,
} from "../api/route-files";
import { loadFarmProductionVite, type FarmProductionViteRuntime } from "../build/production-vite";
import {
  includesTailwindVitePlugin,
  loadTailwindVitePlugin,
  TAILWIND_CSS_BROWSER_TARGET,
} from "../build/tailwind";
import {
  precompileFarmMarkdownPages,
  type FarmMarkdownPrecompile,
} from "../build/markdown-precompile";
import {
  farmMarkdownPageModulesPlugin,
  farmOmitMarkdownCompilerPlugin,
  groupFarmMarkdownPages,
  needsCompiledFarmMarkdownPages,
} from "../build/markdown-page-modules";
import { resolveFarmImageConfig, type ResolvedFarmImageConfig } from "../image-config";
import { resolveFarmImageServerRuntime, SHARP_INSTALL_HINT } from "../image-runtime";
import { VERCEL_OG_INSTALL_HINT } from "../optional-peer";
import { mergeFarmFontCss } from "../font-vite";
import type { FarmIslandStrategy } from "../island";
import { createFarmSourceAlias, mergeFarmProductionViteConfig } from "../server/vite-config";
import { createFarmThemeCssPlugin } from "../theme/vite";
import {
  createFarmPrivateClientSourcemapsPlugin,
  FARM_CLIENT_SOURCEMAPS_DIR,
  resolveFarmClientSourcemap,
} from "./client-sourcemaps";
import { startFarmClientBrotliAssets, writeFarmClientBrotliAssets } from "./client-brotli-assets";
import { createFarmClientChunksPlugin } from "./client-chunks";
import {
  collectFarmEagerIslands,
  collectFarmIslandRoutes,
  collectFarmPartialIslandRoutes,
} from "./client-route-chunks";
import { resolveFarmInstrumentationFile } from "../instrumentation";
import {
  canSendCompressedResponses,
  getFarmPresetRuntime,
  resolveCloudflareNodeModuleFlags,
  resolveCloudflareProcessEnvFlags,
} from "../deployment";
import { isFarmPreviewDeploymentEnvironment } from "../deployment-environment";
import { resolveFarmInstrumentationRuntime } from "../instrumentation-runtime";
import { _farmWebMCPReportsEnabled, FARM_PRERENDER_ENV } from "../plugins/infra-analytics";
import { listFarmBuiltInRoutePaths } from "../route-label";
import {
  getFarmRendererCapabilities,
  getFarmRendererStreamingCapabilitiesForRuntime,
  isFarmRendererDisabled,
  isReactRenderer,
  loadFarmRendererVitePlugins,
  REACT_RENDERER,
  resolveFarmRendererAppSetup,
} from "../renderer";
import {
  appMiddlewareMayHandlePath,
  configMiddlewareMayHandlePath,
  farmPathGuardCoversPage,
  hasFarmMiddlewareConfig,
} from "../middleware/may-handle";
import { readMiddlewareFileConfig, type StaticMiddlewareConfig } from "../middleware/static-config";
import { CDN_CACHE_CONTROL_HEADERS } from "../middleware/production-runtime";
import {
  createFarmVercelEdgeMiddlewareRoutes,
  farmTargetRunsEdgeMiddleware,
  isFarmEdgeMiddlewareRoute,
  writeFarmVercelEdgeMiddlewareFunction,
} from "./vercel-edge-middleware";
import {
  appendMiddlewareDirectory,
  appendMiddlewareRoutePath,
  compareMiddlewareRouteLocations,
  type MiddlewareRouteLocation,
} from "../middleware/path";
import type { FarmRenderer } from "../renderer";
import { usesFarmRendererIslands } from "../renderer-islands";
import {
  farmPluginMayAffectRuntimePath,
  normalizeFarmPluginRuntimeEndpointPath,
} from "../plugin-runtime-endpoint";
import { isFarmIntegration } from "../integration-middleware-matcher";

export { appMiddlewareMayHandlePath, configMiddlewareMayHandlePath };

// Type alias for OutputBundle
type OutputBundle = Rollup.OutputBundle;
type FarmServerChunkMinifyOptions = {
  /** Keep `Function.prototype.name` and class names stable. */
  keepNames: boolean;
  /** Oxc target; minification never emits newer syntax than this. */
  target: string;
};
type NitroOutputPackage = {
  dependencies?: Record<string, string>;
  [key: string]: unknown;
};
type FarmNitroBuilder = typeof import("nitro/builder");

interface UniversalAPIRoute {
  path: string;
  /** The exports that handle the methods of this path. Empty when only a plugin handles it. */
  sources: APIRouteEndpointSource[];
  methods: string[];
  pluginMethods?: string[];
}

type UniversalPageRoute = {
  pattern: string;
  /** Directory pattern when route groups make it differ from `pattern`. */
  directory?: string;
  modulePath: string;
  source?: string;
  markdownSourcePath?: string;
  /** The page's `search.preserve`, which Farm links honor (see `getSearchPreserveRoutes`). */
  searchPreserve?: FarmSearchPreserveRoute;
  /**
   * The loading file the page renders inside. Not set for React, whose server renderer waits for
   * a page that suspends: other renderers fail there, or send the page without its data.
   */
  loadingModulePath?: string;
  /** A Markdown page that the docs adapter answers. The adapter compiles its pages itself. */
  docsAdapterPage?: boolean;
};
type UniversalBoundaryRoute = {
  pattern: string;
  modulePath: string;
};
/** An error page, or the not-found page: the app's own, or the default one without a module. */
type UniversalStatusPage = { key: string; pattern: string; modulePath?: string };

function collectFarmStatusPages(
  config: ResolvedFarmConfig,
  routeManager: RouteManager,
): UniversalStatusPage[] {
  const notFoundPath = resolveFarmNotFoundComponentPath(
    config,
    getFarmAppDirectories(config),
    routeManager.getRendererNotFoundPath(),
  );
  return [
    ...Array.from(routeManager.getErrors().values(), (entry) => ({
      key: `error:${entry.pattern}`,
      pattern: entry.pattern,
      modulePath: entry.modulePath,
    })),
    {
      key: "not-found",
      pattern: "/",
      ...(notFoundPath ? { modulePath: notFoundPath } : {}),
    },
  ];
}

type UniversalRouteSlot = {
  name: string;
  ownerPattern: string;
  /** The owning layout's pattern when route groups make it differ from `ownerPattern`. */
  ownerDirectory?: string;
  pattern: string;
  modulePath: string;
  containerId: string;
  interception: boolean;
  fallback: boolean;
};
type UniversalConfiguredHeaderRoute = {
  source: string;
  headers: Array<{ key: string; value: string }>;
};
type UniversalOpenAPIReference = ReturnType<
  typeof import("../openapi/manager").renderOpenAPIReferenceParts
> & {
  route: string;
  specRoute: string | null;
};
type UniversalMetadataImageRoute = {
  pattern: string;
  kind: "opengraph" | "twitter";
  fileName: "opengraph-image" | "twitter-image";
  sourceType: "module" | "static";
  modulePath?: string;
  staticInfo?: {
    contentType: string;
    width: number;
    height: number;
    alt?: string;
    hash: string;
    byteLength: number;
  };
  data?: string;
};
// Derived from the route manager so new metadata route kinds cannot drift out of sync.
type UniversalApplicationMetadataRoute = Pick<
  ApplicationMetadataRouteEntry,
  "pattern" | "kind" | "outputName" | "modulePath"
>;
type UniversalMiddlewareRoute = {
  path: string;
  filePath: string;
  /** The file's literal `config` matcher, when the build read it (prerendering). */
  config?: StaticMiddlewareConfig | null | "unknown";
};

function preloadFarmNitroBuilder(): Promise<PromiseSettledResult<FarmNitroBuilder>> {
  return import("nitro/builder").then(
    (value) => ({ status: "fulfilled", value }),
    (reason) => ({ status: "rejected", reason }),
  );
}

// Get __dirname equivalent for ESM
const _filename = typeof import.meta.url !== "undefined" ? fileURLToPath(import.meta.url) : "";
const _dirname = path.dirname(_filename);

/** The installed @farm.js/core package directory, found from this module's own file. */
function findFarmCoreRoot(from: string): string | null {
  let dir = path.dirname(from);
  while (dir !== path.dirname(dir)) {
    const manifest = path.join(dir, "package.json");
    if (existsSync(manifest)) {
      try {
        if (JSON.parse(readFileSync(manifest, "utf8")).name === "@farm.js/core") return dir;
      } catch {}
    }
    dir = path.dirname(dir);
  }
  return null;
}

const farmCoreRoot = _filename ? findFarmCoreRoot(_filename) : null;

function toModulePath(file: string): string {
  const normalized = file.split("\\").join("/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

const FARM_SIDE_EFFECT_SKIP_PACKAGES = new Set([
  "vite",
  "nitro",
  "nitropack",
  "rolldown",
  "esbuild",
  "@vitejs/plugin-react",
  "@tailwindcss/vite",
  "sharp",
  "fsevents",
  "typescript",
  "vitest",
  "tsup",
  "@prisma/client",
]);

function resolveRealpathFast(target: string): string {
  return typeof realpathSync.native === "function"
    ? realpathSync.native(target)
    : realpathSync(target);
}

function extractBarePackageName(specifier: string): string | null {
  if (
    !specifier ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("\0") ||
    specifier.startsWith("node:") ||
    specifier.startsWith("virtual:")
  ) {
    return null;
  }
  if (specifier.startsWith("@")) {
    const firstSlash = specifier.indexOf("/");
    if (firstSlash === -1) return null;
    const secondSlash = specifier.indexOf("/", firstSlash + 1);
    return secondSlash === -1 ? specifier : specifier.slice(0, secondSlash);
  }
  const slash = specifier.indexOf("/");
  return slash === -1 ? specifier : specifier.slice(0, slash);
}

/**
 * Tree-shaking for the server bundle. Farm's packages and their dependencies are treated
 * as free of import side effects, so unused parts of Farm's graph (the docs Markdown
 * pipeline, build-time helpers) stay out of the bundle. The app's own code and
 * dependencies get the bundler default instead: SDKs register state on import (the OpenAI
 * Agents default model provider, LangGraph's AsyncLocalStorage), and dropping that code
 * broke them and crashed Rolldown on LangGraph.
 *
 * `undefined` defers to the package: Rolldown reads its `sideEffects` field, and Rollup
 * keeps the module unless the resolved package marked it side-effect free.
 *
 * Discovery follows only bare imports actually resolved during the SSR build rather than
 * crawling every transitive package in `node_modules` ahead of time.
 */
function createFarmServerModuleSideEffects(root: string) {
  const installed = new Set<string>();
  const linked: string[] = [];
  const seenDirs = new Set<string>();
  const allowedPackageNames = new Set<string>(["@farm.js/core"]);
  const resolvedLookups = new Set<string>();
  const nodeModulesCache = new Map<string, boolean>();
  const resolveCache = new Map<string, string | null>();

  const hasNodeModules = (dir: string): boolean => {
    let exists = nodeModulesCache.get(dir);
    if (exists === undefined) {
      exists = existsSync(path.join(dir, "node_modules"));
      nodeModulesCache.set(dir, exists);
    }
    return exists;
  };

  const findInstalled = (name: string, from: string): string | null => {
    const startKey = `${from}\0${name}`;
    const cached = resolveCache.get(startKey);
    if (cached !== undefined) return cached;

    const trail: string[] = [];
    let dir = from;
    let found: string | null = null;
    while (true) {
      const key = `${dir}\0${name}`;
      if (resolveCache.has(key)) {
        found = resolveCache.get(key)!;
        break;
      }
      trail.push(key);
      if (hasNodeModules(dir)) {
        const candidate = path.join(dir, "node_modules", name);
        if (existsSync(path.join(candidate, "package.json"))) {
          try {
            found = resolveRealpathFast(candidate);
          } catch {
            found = null;
          }
          break;
        }
      }
      const parent = path.dirname(dir);
      if (dir === parent) break;
      dir = parent;
    }
    for (const key of trail) resolveCache.set(key, found);
    return found;
  };

  const registerDir = (dir: string) => {
    if (seenDirs.has(dir)) return;
    seenDirs.add(dir);
    const modulePath = toModulePath(dir);
    if (modulePath.includes("/node_modules/")) installed.add(modulePath);
    else linked.push(`${modulePath}/`);

    let manifest: Record<string, Record<string, string> | undefined>;
    try {
      manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    } catch {
      return;
    }
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const name of Object.keys(manifest[field] ?? {})) {
        if (!FARM_SIDE_EFFECT_SKIP_PACKAGES.has(name)) {
          allowedPackageNames.add(name);
        }
      }
    }
  };

  const resolveAllowedFrom = (pkgName: string, from: string) => {
    const key = `${from}\0${pkgName}`;
    if (resolvedLookups.has(key)) return;
    resolvedLookups.add(key);
    const dir = findInstalled(pkgName, from);
    if (dir) registerDir(dir);
  };

  // Seed with Farm's own packages.
  if (farmCoreRoot) {
    try {
      registerDir(resolveRealpathFast(farmCoreRoot));
    } catch {}
  }
  resolveAllowedFrom("@farm.js/core", root);
  try {
    const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    for (const field of ["dependencies", "devDependencies"]) {
      for (const name of Object.keys(manifest[field] ?? {})) {
        if (name.startsWith("@farm.js/")) {
          allowedPackageNames.add(name);
          resolveAllowedFrom(name, root);
        }
      }
    }
  } catch {}

  const plugin = {
    name: "farm-ssr-side-effect-tracker",
    enforce: "pre" as const,
    resolveId: {
      // Most imports are relative or absolute, and name no package.
      filter: { id: /^[^./]/ },
      handler(source: string, importer?: string) {
        const pkgName = extractBarePackageName(source);
        if (!pkgName || !allowedPackageNames.has(pkgName)) return null;
        const importerDir =
          importer && importer.charCodeAt(0) !== 0 && !importer.startsWith("virtual:")
            ? path.dirname(importer.split("?", 1)[0])
            : root;
        resolveAllowedFrom(pkgName, importerDir);
        if (importerDir !== root) resolveAllowedFrom(pkgName, root);
        return null;
      },
    },
  };

  const moduleSideEffects = (id: string): false | undefined => {
    if (id.charCodeAt(0) === 0) return undefined;
    const queryIndex = id.indexOf("?");
    const file = toModulePath(queryIndex === -1 ? id : id.slice(0, queryIndex));
    const index = file.lastIndexOf("/node_modules/");
    if (index !== -1) {
      const start = index + "/node_modules/".length;
      const segments = file.slice(start).split("/");
      const pkgSegments = segments[0].startsWith("@") ? 2 : 1;
      const pkgName = segments.slice(0, pkgSegments).join("/");
      const packageDir = file.slice(0, start) + pkgName;
      if (installed.has(packageDir)) return false;
      if (!allowedPackageNames.has(pkgName)) return undefined;
      resolveAllowedFrom(pkgName, root);
      if (farmCoreRoot) resolveAllowedFrom(pkgName, farmCoreRoot);
      return installed.has(packageDir) ? false : undefined;
    }

    return linked.some((prefix) => file.startsWith(prefix)) ? false : undefined;
  };

  return { moduleSideEffects, plugin };
}

const NODE_BUILTIN_MODULES = new Set([
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
]);
const NITRO_EXTERNAL_MODULES = new Set([
  "react",
  "react-dom",
  "react-dom/server",
  "@prisma/client",
  "@prisma/client/default",
  "@prisma/client/default.js",
  ".prisma/client",
  ".prisma/client/default",
  "better-sqlite3",
  "fsevents",
  "esbuild",
  "lightningcss",
  "rolldown",
  "rolldown/experimental",
  "rolldown/utils",
  "rollup",
  "vite",
  // Not "nitro": it is Nitro's runtime (defineHandler, definePlugin), which handlers that Nitro
  // modules add import by name. Left external it is missing from a Worker, which has no
  // node_modules, and a Node server loads a second copy of the runtime.
  "nitropack",
  "sharp",
]);
// Node presets trace these into the output's node_modules. A Cloudflare
// module Worker has no node_modules, so it must bundle them instead.
const NITRO_REACT_RUNTIME_MODULES = new Set(["react", "react-dom", "react-dom/server"]);
const FARM_SSR_PACKAGE_IMPORT = "#farm-ssr-entry";
const FARM_SSR_OUTPUT_DIR = "farm-ssr";
// Presets whose server is a Node directory that ships as built, so it can import Farm's prebuilt
// SSR bundle through `#farm-ssr-entry` instead of Nitro bundling the SSR graph a second time.
// Vercel deploys its Node function folder as-is, like a node-server output.
const PREBUILT_SSR_PRESETS = new Set(["node-server", "vercel"]);
const FARM_CLIENT_BUILD_TARGET = ["es2020", "edge88", "firefox78", "chrome87", "safari14"];

// Every `nitro/*` export a server module can import at runtime. The root `nitro` entry is left
// out: an alias on it would also rewrite every `nitro/…` id.
const NITRO_RUNTIME_SPECIFIERS = [
  "nitro/app",
  "nitro/cache",
  "nitro/context",
  "nitro/database",
  "nitro/h3",
  "nitro/meta",
  "nitro/runtime-config",
  "nitro/storage",
  "nitro/task",
];

function resolveNitroRuntimeDependency(root: string, specifier: string): string {
  return createRequire(resolveNitroPackageEntry(root)).resolve(specifier).split(path.sep).join("/");
}

function resolveNitroInternalRuntimeAliases(root: string): Record<string, string> {
  const nitroEntry = resolveNitroPackageEntry(root);
  const runtimeDir = path.dirname(nitroEntry);
  const nitroRequire = createRequire(nitroEntry);
  return {
    ...Object.fromEntries(
      ["app", "error/hooks", "runtime-config", "shutdown", "task"].map((moduleName) => [
        `#nitro/runtime/${moduleName}`,
        path.join(runtimeDir, "internal", `${moduleName}.mjs`).split(path.sep).join("/"),
      ]),
    ),
    // Nitro's runtime entry points. Farm's generated workflow and cron wrappers live under
    // `.farm/` and import them, and so do server modules that integrations add to the build,
    // such as agent-unit's (`nitro/storage`). An app that only depends on @farm.js/core (pnpm)
    // cannot resolve them from there, and an unresolved id ships as a bare import that fails
    // once the output is deployed without Nitro installed beside it.
    ...Object.fromEntries(
      NITRO_RUNTIME_SPECIFIERS.map((specifier) => [
        specifier,
        nitroRequire.resolve(specifier).split(path.sep).join("/"),
      ]),
    ),
  };
}

// Stock Nitro starts fetching as soon as it spawns a worker. Its runner only waits about
// three seconds for a listening address. Let the worker listen before it imports the app,
// then share one bounded startup across concurrent page requests.
function prerenderWorkerEntry(entry: string): string {
  return `
let server;
async function start() {
  let timer;
  try {
    const { default: app } = await Promise.race([
      import(${toVirtualEntryImportSpecifier(entry)}),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("The prerender server took more than 60 seconds to start. Check the app's startup code.")), 60_000);
      }),
    ]);
    return app;
  } catch (error) {
    // The worker's HTTP response only tells Nitro that the request failed with a 500.
    console.error("[Farm.js] Failed to load the prerender server.", error);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
export default {
  async fetch(request) {
    const app = await (server ??= start());
    return app.fetch(request);
  },
  async close() {
    if (server) await (await server).close();
  },
};
`;
}

/**
 * Gives the temporary prerender server the Markdown pages the build compiled, so its renders run
 * them instead of compiling each page. The deployed server is not built with it.
 */
function createPrerenderMarkdownPagesPlugin(pages: Promise<Map<string, string>>): Rollup.Plugin {
  return {
    name: "farm-prerender-markdown-pages",
    async banner(chunk) {
      if (!chunk.isEntry) return "";
      const compiled = await pages;
      if (compiled.size === 0) return "";
      return `globalThis[Symbol.for(${JSON.stringify(
        FARM_MARKDOWN_PRECOMPILED_PAGES.description,
      )})] = new Map(${JSON.stringify([...compiled])});`;
    },
  };
}

/**
 * Rollup fallback resolver for the temporary prerender server. Bare ids that
 * the regular pipeline cannot resolve (Nitro virtual modules import Nitro's
 * runtime dependencies without a real importer) are retried from Nitro's own
 * package location, where pnpm's strict layout can supply them.
 */
export function createPrerenderRuntimeResolverPlugin(
  root: string,
  resolveNitroEntry: (projectRoot: string) => string = resolveNitroPackageEntry,
): Rollup.Plugin {
  let nitroEntry: string | null | undefined;

  return {
    name: "farm-prerender-runtime-resolver",
    async resolveId(id, _importer, options) {
      if (options.custom?.farmPrerenderRuntimeResolve) return null;
      if (
        id.startsWith("\0") ||
        id.startsWith(".") ||
        id.startsWith("#") ||
        id.startsWith("virtual:") ||
        path.isAbsolute(id) ||
        NODE_BUILTIN_MODULES.has(id)
      ) {
        return null;
      }

      if (nitroEntry === undefined) {
        try {
          nitroEntry = resolveNitroEntry(root);
        } catch {
          nitroEntry = null;
        }
      }
      if (!nitroEntry) return null;

      return this.resolve(id, nitroEntry, {
        ...options,
        skipSelf: true,
        custom: { ...options.custom, farmPrerenderRuntimeResolve: true },
      });
    },
  };
}

/**
 * Literal imports for the storage driver modules `config.storage` loads by name.
 * A bundled server has no node_modules to find them in, and under pnpm the app
 * cannot resolve Farm's own unstorage, so each is resolved from Farm's package
 * and imported by path. A module that cannot be resolved is left to the runtime
 * loader, which reports it when storage starts.
 */
function createFarmStorageModuleRegistration(config: ResolvedFarmConfig): string {
  const modules = _collectFarmStorageModules(config.storage);
  if (modules.length === 0) return "";
  const root = config.root || process.cwd();
  const projectRequire = createRequire(path.join(root, "package.json"));
  let runtimeRequire = projectRequire;
  try {
    runtimeRequire = createRequire(projectRequire.resolve("@farm.js/core"));
  } catch {
    // Source-only framework builds resolve drivers from the project.
  }
  const loaders: string[] = [];
  for (const specifier of modules) {
    let resolved: string | undefined;
    for (const require of [runtimeRequire, projectRequire]) {
      try {
        resolved = require.resolve(specifier);
        break;
      } catch {
        // Try the next context.
      }
    }
    if (resolved) {
      loaders.push(
        `  ${JSON.stringify(specifier)}: () => import(${toVirtualEntryImportSpecifier(resolved)}),`,
      );
    }
  }
  return loaders.length > 0 ? `_registerFarmStorageModules({\n${loaders.join("\n")}\n});` : "";
}

function resolveNitroPackageEntry(root: string): string {
  const projectRequire = createRequire(path.join(root, "package.json"));
  let runtimeRequire = projectRequire;
  try {
    runtimeRequire = createRequire(projectRequire.resolve("@farm.js/core"));
  } catch {
    // Source-only framework builds can resolve Nitro directly from the project.
  }
  return runtimeRequire.resolve("nitro");
}

function cloneConfigValue<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value) as T;
  if (value instanceof RegExp) return new RegExp(value.source, value.flags) as T;
  if (value instanceof Date) return new Date(value) as T;

  if (Array.isArray(value)) {
    const clone: unknown[] = [];
    seen.set(value, clone);
    for (const entry of value) clone.push(cloneConfigValue(entry, seen));
    return clone as T;
  }

  const clone: Record<PropertyKey, unknown> = {};
  seen.set(value, clone);
  for (const key of Reflect.ownKeys(value)) {
    clone[key] = cloneConfigValue((value as Record<PropertyKey, unknown>)[key], seen);
  }
  return clone as T;
}

function snapshotSSRRebundleOptions(config: NitroConfig) {
  return cloneConfigValue({
    alias: config.alias,
    commonJS: config.commonJS,
    entry: config.entry,
    exportConditions: config.exportConditions,
    inlineDynamicImports: config.inlineDynamicImports,
    noExternals: config.noExternals,
    node: config.node,
    oxc: config.oxc,
    plugins: config.plugins,
    replace: config.replace,
    rolldownConfig: config.rolldownConfig,
    serverEntry: config.serverEntry,
    sourcemap: config.sourcemap,
    traceDeps: config.traceDeps,
    traceOpts: config.traceOpts,
    typescript: config.typescript,
    unenv: config.unenv,
    virtual: config.virtual,
    wasm: config.wasm,
  });
}

async function canUseRolldownBuilder(): Promise<boolean> {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  const isSupportedNode = major > 22 || (major === 22 && minor >= 12);
  if (!isSupportedNode) {
    return false;
  }

  try {
    await import("rolldown");
    return true;
  } catch {
    // Keep Rollup when Rolldown's native binding cannot load on this platform.
    return false;
  }
}

/**
 * Alias that points React's server entry at a Web-stream build.
 *
 * React splits `react-dom/server` by export condition: the Node build exports
 * renderToPipeableStream, and only the Web builds export renderToReadableStream.
 * React 19 ships `./server.edge` for Workers and edge runtimes. Its
 * `./server.browser` build schedules work through a global MessageChannel,
 * which a Cloudflare Worker only exposes on recent compatibility dates, so it
 * can fail at module load. React 18 has no edge build, and its browser build
 * does not need MessageChannel.
 */
export function createFarmReactWebServerAlias(hasEdgeBuild: boolean) {
  return {
    find: /^react-dom\/server$/,
    replacement: hasEdgeBuild ? "react-dom/server.edge" : "react-dom/server.browser",
  };
}

/** Whether the app's installed React DOM exports the dedicated edge server build. */
export function hasReactDomEdgeServerBuild(root: string): boolean {
  try {
    createRequire(path.join(root, "package.json")).resolve("react-dom/server.edge");
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the SSR graph must resolve React's server entry to the Web-stream
 * build instead of the Node one.
 *
 * Vite resolves the SSR graph with Node conditions, and React applications
 * bundle react-dom rather than externalizing it, so without this an edge
 * preset inlines the Node build. React 18's Node build has no
 * `renderToReadableStream`, so the edge renderer cannot stream at all; React
 * 19's Node build streams only through Node built-in polyfills.
 */
export function shouldAliasReactServerToWebBuild(
  renderer: Pick<FarmRenderer, "name"> | undefined,
  preset: string,
): boolean {
  return isReactRenderer(renderer) && getFarmPresetRuntime(preset) === "edge";
}

function isCloudflareImagePreset(preset: string): boolean {
  return preset === "cloudflare" || preset === "cloudflare-pages" || preset === "cloudflare-module";
}

interface EdgeMetadataImageRuntime {
  /** The @vercel/og export condition that selects its edge build. */
  condition: string;
  /**
   * How the edge build's `./*.wasm?module` imports load: left to Nitro, which
   * imports each file as a precompiled module, or compiled from inlined bytes.
   */
  wasm: "module" | "bytes";
  /** The runtime named in build errors. */
  runtime: string;
}

/**
 * How an edge preset bundles @vercel/og's edge build, or null when the server
 * output loads @vercel/og from node_modules.
 */
function getEdgeMetadataImageRuntime(preset: string): EdgeMetadataImageRuntime | null {
  if (isCloudflareImagePreset(preset)) {
    // workerd refuses `new WebAssembly.Module(bytes)`.
    return { condition: "workerd", wasm: "module", runtime: "Cloudflare Workers" };
  }
  if (preset === "netlify-edge") {
    // Deno compiles wasm from bytes, and neither Nitro's netlify-edge preset
    // nor Netlify's edge bundler loads a `?module` import.
    return { condition: "edge", wasm: "bytes", runtime: "Netlify Edge Functions" };
  }
  return null;
}

/**
 * Whether the server output loads @vercel/og from node_modules. Its Node build
 * reads its wasm and default font from beside its own file, so Node presets
 * cannot inline it into a bundle, whether generated metadata images or app
 * server code imports it.
 */
function shouldUseExternalMetadataImageRuntime(preset: string, usesImageRuntime: boolean): boolean {
  return usesImageRuntime && !getEdgeMetadataImageRuntime(preset);
}

/** @internal Exported for tests. */
export function isNitroRollupExternal(id: string): boolean {
  const normalizedId = id.replace(/\\/g, "/");

  return (
    NODE_BUILTIN_MODULES.has(id) ||
    NITRO_EXTERNAL_MODULES.has(id) ||
    normalizedId.startsWith(".prisma/") ||
    normalizedId.includes("/node_modules/@prisma/client/") ||
    normalizedId.includes("/node_modules/.prisma/client/")
  );
}

const FARM_METADATA_IMAGE_WASM_PREFIX = "\0farm-metadata-image-wasm:";

const FARM_OMITTED_METADATA_IMAGE_RUNTIME_ID = "\0farm-omitted-metadata-image-runtime";

/** Whether the nearest package.json above `file` is @farm.js/core's own. */
function isFarmCoreModule(file: string): boolean {
  let dir = path.dirname(file.split("?", 1)[0]);
  while (dir !== path.dirname(dir)) {
    const manifest = path.join(dir, "package.json");
    if (existsSync(manifest)) {
      try {
        return JSON.parse(readFileSync(manifest, "utf8")).name === "@farm.js/core";
      } catch {
        return false;
      }
    }
    dir = path.dirname(dir);
  }
  return false;
}

/**
 * Core's shared server runtime keeps a lazy `import("@vercel/og")` for JSX
 * metadata images. An app with no generated metadata image route never runs
 * it, but the import alone makes the server output carry @vercel/og (about
 * 6.6 MB). Resolve core's own import to a stub then. App code and
 * `@farm.js/core/og` still resolve the real package.
 */
function createOmittedMetadataImageRuntimePlugin(externalizeOtherImports: boolean): Rollup.Plugin {
  return {
    name: "farm-omitted-metadata-image-runtime",
    resolveId: {
      filter: { id: exactIdPattern(["@vercel/og"]) },
      handler(source, importer) {
        if (source !== "@vercel/og") return null;
        const fromCoreRuntime =
          importer !== undefined &&
          isFarmCoreModule(importer) &&
          !/^og\.[cm]?[jt]sx?$/.test(path.basename(importer.split("?", 1)[0]));
        if (fromCoreRuntime) return FARM_OMITTED_METADATA_IMAGE_RUNTIME_ID;
        // Rollup checks the externals list before this hook, so @vercel/og is
        // left off that list and other importers are kept external here.
        return externalizeOtherImports ? { id: source, external: true } : null;
      },
    },
    load: {
      filter: { id: exactIdPattern([FARM_OMITTED_METADATA_IMAGE_RUNTIME_ID]) },
      handler(id) {
        if (id !== FARM_OMITTED_METADATA_IMAGE_RUNTIME_ID) return null;
        return `
export class ImageResponse {
  constructor() {
    throw new Error("@vercel/og is not in this server build because the app has no generated metadata image route.");
  }
}
`;
      },
    },
  };
}

/** The @vercel/og package.json above `file`, or null when `file` is not inside @vercel/og. */
function readVercelOgManifest(
  file: string,
): { dir: string; manifest: { version?: string; exports?: any } } | null {
  let dir = path.dirname(file.split("?", 1)[0]);
  while (dir !== path.dirname(dir)) {
    const manifestPath = path.join(dir, "package.json");
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      return manifest.name === "@vercel/og" ? { dir, manifest } : null;
    }
    dir = path.dirname(dir);
  }
  return null;
}

/** @vercel/og's export for `condition`, found from the entry Node conditions resolved. */
function resolveVercelOgConditionEntry(resolvedId: string, condition: string): string | null {
  const vercelOg = readVercelOgManifest(resolvedId);
  const entry = vercelOg?.manifest.exports?.["."]?.[condition];
  const file = typeof entry === "string" ? entry : entry?.default;
  return vercelOg && typeof file === "string" ? path.join(vercelOg.dir, file) : null;
}

/**
 * Edge runtimes run @vercel/og's edge build. Vite resolves the SSR graph with
 * Node conditions, which pick the Node build that reads its wasm and font from
 * disk. The edge build imports its wasm as `?module`. On Cloudflare those
 * imports are left to Nitro, whose Cloudflare presets emit each file and
 * import it as a precompiled module; on other edge presets
 * createMetadataImageWasmPlugin inlines them.
 */
function createEdgeMetadataImageRuntimePlugin({
  condition,
  wasm,
}: EdgeMetadataImageRuntime): Rollup.Plugin {
  return {
    name: "farm-edge-metadata-image-runtime",
    async resolveId(source, importer, options) {
      if (source === "@vercel/og") {
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolved || resolved.external) return resolved;
        const edgeEntry = resolveVercelOgConditionEntry(resolved.id, condition);
        return edgeEntry ? { ...resolved, id: edgeEntry } : resolved;
      }
      if (
        wasm !== "module" ||
        !source.endsWith(".wasm?module") ||
        !importer?.replace(/\\/g, "/").includes("/@vercel/og/")
      ) {
        return null;
      }
      const resolvedPath = path.resolve(path.dirname(importer.split("?", 1)[0]), source);
      return { id: toPosixPath(resolvedPath), external: "absolute" };
    },
  };
}

const VERCEL_OG_FONT_FETCH =
  /fetch\(\s*new URL\(\s*(["'`])(\.\/[^"'`]+\.ttf)\1\s*,\s*import\.meta\.url\s*\)\s*\)/g;

/**
 * @vercel/og's edge build fetches its default font from `import.meta.url`,
 * which a deployed edge function cannot fetch, and workerd evaluates modules
 * where it cannot create a Response either. Inline the font's bytes behind the
 * `arrayBuffer()` the build reads from that fetch. A @vercel/og module that
 * loads its font some other way fails the build, because every image request
 * would fail.
 *
 * @internal Exported for tests.
 */
export function createVercelOgFontInlinePlugin(runtime = "Cloudflare Workers"): Rollup.Plugin {
  return {
    name: "farm-vercel-og-font-inline",
    transform(code, id) {
      const file = id.split("?", 1)[0];
      if (!/\.[cm]?js$/.test(file) || !file.replace(/\\/g, "/").includes("/@vercel/og/")) {
        return null;
      }
      const inlined = code.replace(VERCEL_OG_FONT_FETCH, (_match, _quote, request: string) => {
        const encoded = readFileSync(path.resolve(path.dirname(file), request)).toString("base64");
        return `Promise.resolve({ arrayBuffer: () => Uint8Array.from(atob(${JSON.stringify(encoded)}), (character) => character.charCodeAt(0)).buffer })`;
      });
      if (inlined !== code) return { code: inlined, map: null };
      const version = readVercelOgManifest(file)?.manifest.version ?? "(unknown version)";
      this.error(
        `@vercel/og ${version} cannot be bundled for ${runtime}: ${file} does not load its default font with fetch(new URL("./<font>.ttf", import.meta.url)), the pattern Farm inlines because an edge function cannot fetch it. Install a @vercel/og version whose edge build does, such as 1.0.1.`,
      );
    },
  };
}

function createMetadataImageWasmPlugin(): Rollup.Plugin {
  return {
    name: "farm-metadata-image-wasm",
    resolveId(source, importer) {
      if (
        !source.endsWith(".wasm?module") ||
        !importer?.replace(/\\/g, "/").includes("/@vercel/og/")
      ) {
        return null;
      }

      const requestPath = source.slice(0, -"?module".length);
      const resolvedPath = path.isAbsolute(requestPath)
        ? requestPath
        : path.resolve(path.dirname(importer.split("?", 1)[0]), requestPath);
      return `${FARM_METADATA_IMAGE_WASM_PREFIX}${resolvedPath}`;
    },
    load(id) {
      if (!id.startsWith(FARM_METADATA_IMAGE_WASM_PREFIX)) return null;
      const wasmPath = id.slice(FARM_METADATA_IMAGE_WASM_PREFIX.length);
      const encoded = readFileSync(wasmPath).toString("base64");
      return `
const encoded = ${JSON.stringify(encoded)};
const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
export default new WebAssembly.Module(bytes);
`;
    },
  };
}

const DEFAULT_AUTO_IMAGE_CONFIG = resolveFarmImageConfig(undefined);
const FARM_IMAGE_ENTRY_MODULE_PATTERN =
  /(?:^|[\\/])(?:@farm\.js[\\/]core[\\/](?:dist|src)|packages[\\/]farm[\\/](?:dist|src))[\\/]image(?:\.(?:m?js|cjs|tsx?))?$/;
const FARM_CORE_INTERNAL_MODULE_PATTERN =
  /(?:^|[\\/])(?:@farm\.js[\\/]core[\\/](?:dist|src)|packages[\\/]farm[\\/](?:dist|src))[\\/]/;
const FARM_LAZY_IMAGE_SHARP_MODULE_PATTERN =
  /(?:^|[\\/])(?:@farm\.js[\\/]core[\\/](?:dist|src)|packages[\\/]farm[\\/](?:dist|src))[\\/](?:image[\\/]sharp|image-sharp)(?:\.(?:m?js|cjs|tsx?))?$/;
const FARM_IMAGE_ATTRIBUTES_MARKER =
  "Farm Image requires width and height unless src is a static import or fill is enabled";

function hasExplicitFarmImageConfig(images: ResolvedFarmImageConfig): boolean {
  return (
    images.provider === "node" ||
    images.provider === "cloudflare" ||
    !isDeepStrictEqual(images, DEFAULT_AUTO_IMAGE_CONFIG)
  );
}

function bundleUsesFarmImage(
  bundle: OutputBundle | Rollup.RollupOutput | Rollup.RollupOutput[] | null | undefined,
): boolean {
  if (!bundle) return false;
  const entries = Array.isArray(bundle)
    ? bundle.flatMap((entry) => entry.output)
    : "output" in bundle && Array.isArray(bundle.output)
      ? bundle.output
      : Object.values(bundle as OutputBundle);
  for (const output of entries) {
    if (output.type !== "chunk") continue;
    for (const moduleId of Object.keys(output.modules)) {
      const cleanId = moduleId.split("?", 1)[0]!;
      if (FARM_IMAGE_ENTRY_MODULE_PATTERN.test(cleanId)) return true;
    }
    if (typeof output.code === "string" && output.code.includes(FARM_IMAGE_ATTRIBUTES_MARKER)) {
      return true;
    }
  }
  return false;
}

function isFarmLazyImageOnlyChunk(chunk: { modules: Record<string, unknown> }): boolean {
  const moduleIds = Object.keys(chunk.modules);
  if (moduleIds.length === 0) return false;
  let hasLazySharpModule = false;
  for (const id of moduleIds) {
    const cleanId = id.split("?", 1)[0]!;
    if (!FARM_CORE_INTERNAL_MODULE_PATTERN.test(cleanId)) return false;
    if (FARM_LAZY_IMAGE_SHARP_MODULE_PATTERN.test(cleanId)) hasLazySharpModule = true;
  }
  return hasLazySharpModule;
}

function collectSSRExternalPackages(
  ssrBundle: OutputBundle,
  options?: { ignoreLazyImageSharp?: boolean },
): Set<string> {
  const emittedFiles = new Set(
    Object.keys(ssrBundle).map((fileName) => fileName.replace(/^\.\//, "")),
  );
  const externalPackages = new Set<string>();

  for (const [fileName, output] of Object.entries(ssrBundle)) {
    if (output.type !== "chunk") continue;
    const skipLazySharp =
      options?.ignoreLazyImageSharp === true && isFarmLazyImageOnlyChunk(output);

    for (const importId of [...output.imports, ...output.dynamicImports]) {
      if (skipLazySharp && importId === "sharp") continue;
      const normalizedImportId = importId.replace(/\\/g, "/");
      const normalizedId = normalizedImportId.replace(/^\.\//, "");
      const resolvedRelativeId =
        normalizedImportId.startsWith("./") || normalizedImportId.startsWith("../")
          ? path.posix.normalize(path.posix.join(path.posix.dirname(fileName), normalizedImportId))
          : null;
      if (
        emittedFiles.has(normalizedId) ||
        (resolvedRelativeId !== null && emittedFiles.has(resolvedRelativeId)) ||
        NODE_BUILTIN_MODULES.has(importId) ||
        importId.startsWith("node:")
      ) {
        continue;
      }

      if (
        path.isAbsolute(importId) ||
        /^[A-Za-z]:[\\/]/.test(importId) ||
        importId.startsWith("#") ||
        importId.startsWith("\0")
      ) {
        externalPackages.add(importId);
        continue;
      }

      const segments = importId.split("/");
      const packageName = importId.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
      if (packageName) externalPackages.add(packageName);
    }
  }

  return externalPackages;
}

function createExternalSSRBundlePlugin(
  nitroEntryPath: string,
  ssrOutputDir: string,
  ssrEntryFile: string,
  extraImporters: string[] = [],
): Rollup.Plugin {
  const allowedImporters = new Set([
    path.resolve(nitroEntryPath),
    ...extraImporters.map((entry) => path.resolve(entry)),
  ]);
  const resolvedSSREntry = path.resolve(ssrOutputDir, ssrEntryFile);

  return {
    name: "farm-externalize-prebuilt-ssr",
    resolveId(source, importer) {
      if (!importer || !allowedImporters.has(path.resolve(importer))) {
        return null;
      }

      const resolvedImport = path.resolve(path.dirname(importer), source);
      if (resolvedImport !== resolvedSSREntry) return null;

      // A package import remains valid even when Nitro moves its adapter into a
      // nested chunk. A relative external import would be resolved from that
      // adapter chunk and can point at the wrong location.
      return { id: FARM_SSR_PACKAGE_IMPORT, external: true };
    },
  };
}

function hasRollupPlugins(plugins: unknown): boolean {
  if (Array.isArray(plugins)) {
    return plugins.some((plugin) => hasRollupPlugins(plugin));
  }
  return Boolean(plugins);
}

/**
 * Whether `cache` has settings the production server can only get from the
 * bundled config module: the adapter is a live client, and namespace,
 * maxEntries and lease are read from the same object. `cache.client` is
 * browser-only and is compiled into the client entry instead.
 */
export function hasFarmServerCacheConfig(cache: ResolvedFarmConfig["cache"] | undefined): boolean {
  if (!cache || typeof cache !== "object") return false;
  return (
    cache.adapter !== undefined ||
    cache.namespace !== undefined ||
    cache.maxEntries !== undefined ||
    cache.lease !== undefined
  );
}

/** Whether the app configured storage, rather than taking the default empty object. */
export function hasFarmServerStorageConfig(
  storage: ResolvedFarmConfig["storage"] | undefined,
): boolean {
  return !!storage && typeof storage === "object" && Reflect.ownKeys(storage).length > 0;
}

export function hasFarmRuntimeConfigModule(
  config: Pick<ResolvedFarmConfig, "layers">,
  configModulePath: string | null,
): boolean {
  return Boolean(configModulePath || (config.layers || []).some((layer) => layer.configFile));
}

/** Nitro presets whose server runs on Deno. `deno` is Nitro's alias for `deno-server`. */
const DENO_PRESETS = new Set(["deno", "deno-server", "deno-deploy", "netlify-edge"]);

/** @internal Exported for tests. */
export function runsOnDeno(preset: string): boolean {
  return DENO_PRESETS.has(preset);
}

const BARE_NODE_BUILTINS = new Set(
  builtinModules.filter((name) => !name.startsWith("node:") && !name.startsWith("_")),
);

/**
 * Write each external Node builtin as `node:<name>` in the server output. Deno before 2.9 refuses
 * a bare builtin such as `"zlib"`. Nitro keeps every builtin external under the name it was
 * imported by, and Farm.js's own packages import builtins bare because tsup strips `node:` from
 * their published files.
 */
export function prefixNodeBuiltinImports(bundlerConfig: unknown): void {
  const outputs = (bundlerConfig as { output?: unknown } | null)?.output;
  for (const output of Array.isArray(outputs) ? outputs : [outputs]) {
    if (!output || typeof output !== "object") continue;
    const target = output as { paths?: Record<string, string> | ((id: string) => string) };
    const configured = target.paths;
    target.paths = (id) => {
      const mapped = typeof configured === "function" ? configured(id) : (configured?.[id] ?? id);
      return BARE_NODE_BUILTINS.has(mapped) ? `node:${mapped}` : mapped;
    };
  }
}

/**
 * Minify one emitted server chunk with Oxc. Mirrors the esbuild pass this
 * replaced: ES module scope, no legal comments, ASCII-only output, and
 * function/class names preserved unless `keepNames` is false.
 */
export async function minifyFarmServerChunk(
  code: string,
  fileName: string,
  options: FarmServerChunkMinifyOptions,
): Promise<string> {
  const rolldownUtils = await import("rolldown/utils");
  const keepNames = { function: options.keepNames, class: options.keepNames };
  const result = await rolldownUtils.minify(fileName, code, {
    module: true,
    compress: { target: options.target, keepNames },
    mangle: { keepNames },
    codegen: { legalComments: "none", asciiOnly: true },
    sourcemap: false,
  });
  if (result.errors.length > 0) {
    throw new Error(`Failed to minify ${fileName}: ${result.errors[0].message}`);
  }
  return restoreLiteralModuleSpecifiers(result.code, fileName, rolldownUtils);
}

let moduleLexerReady = false;

/** The source ranges of a module's import() arguments, or null when es-module-lexer cannot read it. */
function lexDynamicImportArguments(code: string): Array<{ start: number; end: number }> | null {
  if (!moduleLexerReady) {
    initModuleLexer();
    moduleLexerReady = true;
  }
  try {
    return lexModule(code)[0]
      .filter((entry) => entry.d > -1)
      .map((entry) => ({ start: entry.s, end: entry.e }));
  } catch {
    return null;
  }
}

/**
 * Oxc prints whichever quote is shortest, so `import("./chunk.mjs")` comes out
 * as import(`./chunk.mjs`). The value is the same, but Miniflare/workerd and
 * other static module scanners only follow string-literal specifiers, and
 * esbuild never printed module paths with backticks. Put string literals back
 * for `import()` and `require()` arguments.
 */
export function restoreLiteralModuleSpecifiers(
  code: string,
  fileName: string,
  { parseSync, Visitor }: Pick<typeof import("rolldown/utils"), "parseSync" | "Visitor">,
): string {
  const hasImportTemplate = code.includes("import(`");
  const hasRequireTemplate = code.includes("require(`");
  if (!hasImportTemplate && !hasRequireTemplate) return code;

  const replacements: Array<{ start: number; end: number; text: string }> = [];

  // Fast path: es-module-lexer lists every import() argument without parsing
  // the chunk, which is most of the cost on a large server chunk. A template
  // with no escapes, line breaks or substitutions is its own value. Anything
  // else, code the lexer cannot read, and require() calls, which it does not
  // list, take the AST path. Rolldown's CommonJS interop helper prints as
  // `__require(`, which the AST path leaves alone, so only a `require(` that no
  // identifier character precedes needs it.
  let needsAst = hasRequireTemplate && /(?<![\w$])require\(`/.test(code);
  const dynamicImports = needsAst ? null : lexDynamicImportArguments(code);
  if (!dynamicImports) needsAst = true;
  for (const { start, end } of dynamicImports ?? []) {
    const source = code.slice(start, end);
    if (!source.startsWith("`")) continue;
    const value = source.slice(1, -1);
    if (source.length < 2 || !source.endsWith("`") || /[\\\r\n`]|\$\{/.test(value)) {
      needsAst = true;
      break;
    }
    replacements.push({ start, end, text: toAsciiStringLiteral(value) });
  }
  if (needsAst) {
    replacements.length = 0;
    const parsed = parseSync(fileName, code, { lang: "js", sourceType: "module" });
    if (parsed.errors.length > 0) {
      throw new Error(`Failed to minify ${fileName}: ${parsed.errors[0].message}`);
    }
    const restore = (node: { type: string; start: number; end: number } | undefined) => {
      if (node?.type !== "TemplateLiteral") return;
      const template = node as import("rolldown/utils").ESTree.TemplateLiteral;
      const value = template.quasis[0]?.value.cooked;
      if (template.expressions.length > 0 || typeof value !== "string") return;
      replacements.push({
        start: template.start,
        end: template.end,
        text: toAsciiStringLiteral(value),
      });
    };
    new Visitor({
      ImportExpression(node) {
        restore(node.source);
      },
      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "require" &&
          node.arguments.length === 1
        ) {
          restore(node.arguments[0]);
        }
      },
    }).visit(parsed.program);
  }

  let restored = "";
  let offset = 0;
  for (const { start, end, text } of replacements.sort((a, b) => a.start - b.start)) {
    // Never apply overlapping replacements; one would corrupt the other.
    if (start < offset) continue;
    restored += code.slice(offset, start) + text;
    offset = end;
  }
  return restored + code.slice(offset);
}

/** A double-quoted string literal; the minified chunk is ASCII-only, so this is too. */
function toAsciiStringLiteral(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function createServerChunkMinifyPlugin(options: FarmServerChunkMinifyOptions): Rollup.Plugin {
  return {
    name: "farm-server-chunk-minify",
    async renderChunk(code, chunk) {
      const minified = await minifyFarmServerChunk(code, chunk.fileName, options);
      if (!minified) return null;
      return { code: minified, map: null };
    },
  };
}

function trimSlashes(value: string): string {
  return value.replace(/^\/+|\/+$/g, "");
}

function resolveBuildDocsContentDir(
  docs: FarmDocsResolvedConfig,
  root: string,
  srcDir: string | undefined,
): string | null {
  const configuredContentDir = docs.contentDir || docs.config.contentDir;
  if (typeof configuredContentDir === "string" && configuredContentDir.trim()) {
    const contentDir = path.isAbsolute(configuredContentDir)
      ? configuredContentDir
      : path.join(root, configuredContentDir);
    return existsSync(contentDir) ? contentDir : null;
  }

  const entryDir = docs.config.entry || trimSlashes(docs.entry) || "docs";
  const appDocsDir = path.join(root, srcDir || "src", "app", entryDir);
  if (existsSync(appDocsDir)) return appDocsDir;

  const rootDocsDir = path.join(root, entryDir);
  return existsSync(rootDocsDir) ? rootDocsDir : null;
}

/** Whether the docs adapter answers a page: one below a docs entry, from that docs' content. */
function createDocsAdapterPageCheck(
  docs: ResolvedFarmConfig["docs"],
  root: string,
  srcDir: string | undefined,
): (pattern: string, filePath: string) => boolean {
  if (!hasFarmDocsRuntimeAdapter(docs)) return () => false;
  const docsRoots = getFarmDocsRoots(docs).flatMap((docsRoot) => {
    const contentDir = resolveBuildDocsContentDir(docsRoot, root, srcDir);
    return contentDir ? [{ entry: `/${trimSlashes(docsRoot.entry || "docs")}`, contentDir }] : [];
  });
  return (pattern, filePath) =>
    docsRoots.some(({ entry, contentDir }) => {
      const relativePath = path.relative(contentDir, filePath);
      return (
        (entry === "/" || pattern === entry || pattern.startsWith(`${entry}/`)) &&
        !relativePath.startsWith("..") &&
        !path.isAbsolute(relativePath)
      );
    });
}

/**
 * Where each extra docs root's content sits inside its farm-docs-roots/<index> directory: its
 * path from the app root, so the adapter derives the same page source paths that the compiled
 * page modules are keyed by. Content outside the app root sits at the top of the directory.
 */
export function getFarmDocsBundledRootPaths(
  docs: FarmDocsResolvedConfig,
  root: string,
  srcDir: string | undefined,
): string[] {
  return getFarmDocsRoots(docs)
    .slice(1)
    .map((docsRoot) => {
      const contentDir = resolveBuildDocsContentDir(docsRoot, root, srcDir);
      const relativePath = contentDir ? path.relative(root, contentDir) : "";
      return relativePath === ".." ||
        relativePath.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativePath)
        ? ""
        : relativePath.split(path.sep).join("/");
    });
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

  const projectRequire = createRequire(path.join(root, "package.json"));
  return candidates.some((file) => {
    try {
      projectRequire.resolve(`./${file}`);
      return true;
    } catch {
      return false;
    }
  });
}

function hasFarmPluginRoutes(config: ResolvedFarmConfig): boolean {
  return (config.plugins || []).some((plugin) => Boolean(plugin.routes));
}

function farmServerRuntimePluginsMayHandlePath(
  config: ResolvedFarmConfig,
  pathname: string,
): boolean {
  return (config.plugins || []).some(
    (plugin) =>
      getFarmIntegrationPluginServerRuntime(plugin) !== false &&
      // Mobile session tokens change only bearer requests and cookie-clearing responses, which a
      // prerendered file never answers or sends; its endpoints live under /__farm/.
      plugin.name !== FARM_MOBILE_SESSION_PLUGIN &&
      farmPluginMayAffectRuntimePath(plugin, pathname),
  );
}

function discoverMiddlewareRoutesSync(
  appDir: string | readonly string[],
): UniversalMiddlewareRoute[] {
  const appDirs = Array.isArray(appDir) ? [...appDir] : [appDir as string];
  // Keyed by folder, not URL path: route groups share a URL path, and every
  // group's middleware has to run. A later layer still overrides the same folder.
  const routes = new Map<string, MiddlewareRouteLocation & UniversalMiddlewareRoute>();

  function walk(
    dir: string,
    routePath: string,
    directory: string,
    discovered: Array<MiddlewareRouteLocation & UniversalMiddlewareRoute>,
  ): void {
    const entries = readFarmDirectoryEntries(dir);
    if (!entries) return;

    const middlewareFile = entries.find(
      (entry) => entry.isFile() && /^middleware\.(tsx?|jsx?)$/.test(entry.name),
    );

    if (middlewareFile) {
      discovered.push({
        path: routePath,
        directory,
        filePath: path.join(dir, middlewareFile.name),
      });
    }

    for (const entry of entries) {
      // `_private` folders still route their pages, so their middleware has to guard them.
      if (!entry.isDirectory() || entry.name.startsWith(".")) {
        continue;
      }

      walk(
        path.join(dir, entry.name),
        appendMiddlewareRoutePath(routePath, entry.name),
        appendMiddlewareDirectory(directory, entry.name),
        discovered,
      );
    }
  }

  for (const sourceAppDir of appDirs) {
    const discovered: Array<MiddlewareRouteLocation & UniversalMiddlewareRoute> = [];
    walk(sourceAppDir, "/", "", discovered);
    for (const route of discovered) {
      routes.set(route.directory, route);
    }
  }

  return Array.from(routes.values())
    .sort(compareMiddlewareRouteLocations)
    .map(({ path: routePath, filePath }) => ({ path: routePath, filePath }));
}

export async function discoverMiddlewareRoutes(
  appDir: string | readonly string[],
): Promise<UniversalMiddlewareRoute[]> {
  return discoverMiddlewareRoutesSync(appDir);
}

/**
 * Universal build using TanStack Start pattern
 * - Builds SSR bundle in memory
 * - Uses virtual bundle plugin to expose to Nitro
 * - Creates virtual entry wrapping Web Standard handler
 */
/** External docs adapters must explicitly publish the versioned compiler Farm
 * uses to turn their Node-backed build runtime into an edge-safe snapshot. */
export function assertFarmDocsRuntimeSupported(
  config: Pick<ResolvedFarmConfig, "docs">,
  preset: string,
): void {
  if (
    !config.docs?.enabled ||
    !config.docs.adapter?.server ||
    getFarmPresetRuntime(preset) !== "edge" ||
    Boolean(config.docs.adapter.edgeCompiler)
  ) {
    return;
  }
  throw new Error(
    `The configured docs adapter (${config.docs.adapter.id}) has not declared an edge compiler, ` +
      `but the "${preset}" preset deploys to an edge runtime. Set docs.adapter = false ` +
      "to use Farm's precompiled embedded renderer, choose a Node target, or disable docs for " +
      "this deployment.",
  );
}

export async function buildUniversal(
  config: ResolvedFarmConfig,
  routeManager: RouteManager,
  apiRouteManager: APIRouteManager,
  serverRenderer: ServerRenderer,
  options: {
    preset?: string;
    root?: string;
    pluginManager?: PluginManager;
    routeRuntimeManifest?: FarmRouteRuntimeManifest;
    productionVite?: FarmProductionViteRuntime | Promise<FarmProductionViteRuntime>;
    /** @internal Settled `nitro/builder` preload started by the outer build. */
    nitroBuilderResult?: Promise<PromiseSettledResult<FarmNitroBuilder>>;
    /** @internal Load Nitro only if the shipped Node adapter turns out not to cover the app. */
    deferNitroBuilder?: boolean;
    /** @internal Where this package's own build saves the Node adapter that it ships. */
    nodeAdapterTemplateDir?: string;
    /** @internal Lifetime owned by the outer build, including discovery. */
    rendererBuildLifetime?: AbortSignal;
  } = {},
): Promise<void> {
  const root = options.root || config.root || process.cwd();
  const preset = options.preset || config.preset || "node-server";
  assertFarmDocsRuntimeSupported(config, preset);
  const srcDir = config.srcDir || "src";
  const distDir = config.distDir || ".farm";
  const lifecyclePluginManager = options.pluginManager;
  // Attach all-settled handlers immediately so an earlier discovery failure
  // cannot leave a rejected preload unobserved.
  const productionViteResultPromise = Promise.allSettled([
    Promise.resolve(options.productionVite ?? loadFarmProductionVite()),
  ]);
  // Every universal production build needs Nitro, unless the shipped Node adapter covers the app.
  // Start resolving it while route metadata and the client/SSR bundles are
  // prepared, then consume the settled result at the adapter stage.
  const nitroBuilderResultPromise =
    options.nitroBuilderResult ??
    (options.deferNitroBuilder ? undefined : preloadFarmNitroBuilder());

  logger.info(`🚜 Building Farm.js application (universal) with preset: ${preset}...`);

  // Direct callers own a scope too; the outer build normally supplies one
  // so discovery can share exact compiler results with both bundle graphs.
  const rendererBuild = options.rendererBuildLifetime ? undefined : new AbortController();
  const rendererBuildLifetime = options.rendererBuildLifetime ?? rendererBuild!.signal;
  let markdownPrecompile: FarmMarkdownPrecompile | undefined;

  try {
    // Get page routes first (needed for both client and SSR builds)
    const pageRoutes: UniversalPageRoute[] = [];
    const searchPreserveRoutes = new Map(
      routeManager.getSearchPreserveRoutes().map((route) => [route.pattern, route]),
    );
    const buildSourceSnapshot = routeManager.peekBuildSourceSnapshot();
    const loadings = isReactRenderer(config.renderer)
      ? []
      : [...routeManager.getLoadings().values()];
    const isDocsAdapterPage = createDocsAdapterPageCheck(config.docs, root, srcDir);
    const collectPageRoutes = () => {
      for (const [pattern, entry] of routeManager.getRoutes()) {
        const markdownSourcePath =
          entry.markdownSourcePath ||
          (isFarmMarkdownPageFile(entry.modulePath) ? entry.modulePath : undefined);
        const searchPreserve = searchPreserveRoutes.get(entry.pattern);
        const markdownSource = markdownSourcePath
          ? (readFarmSnapshotSource(markdownSourcePath) ?? readFileSync(markdownSourcePath, "utf8"))
          : undefined;
        // Only when the Markdown file is the route module: a `page.md` beside a `page.tsx` renders
        // the Markdown, but the route config, `"use ssg"` and data hooks still come from `page.tsx`.
        if (markdownSource !== undefined && markdownSourcePath === entry.modulePath) {
          routeManager.seedRouteConfigSource(entry.modulePath, markdownSource);
        }
        const loadingModulePath = findFarmPageLoadingModule(entry.directory || pattern, loadings);
        pageRoutes.push({
          pattern,
          ...(entry.directory ? { directory: entry.directory } : {}),
          modulePath: entry.modulePath,
          ...(searchPreserve ? { searchPreserve } : {}),
          ...(loadingModulePath ? { loadingModulePath } : {}),
          ...(isDocsAdapterPage(entry.pattern, entry.modulePath) ? { docsAdapterPage: true } : {}),
          ...(markdownSourcePath && markdownSource !== undefined
            ? {
                source: markdownSource,
                markdownSourcePath,
              }
            : {}),
        });
      }
    };
    if (buildSourceSnapshot) {
      withFarmSourceSnapshot(collectPageRoutes, buildSourceSnapshot);
    } else {
      collectPageRoutes();
    }
    const routeRuntimeManifestPromise = options.routeRuntimeManifest
      ? Promise.resolve(options.routeRuntimeManifest)
      : createFarmRouteRuntimeManifest({
          config,
          routeManager,
          apiRouteManager,
          root,
        });
    const routeRuntimeManifestResultPromise = Promise.allSettled([routeRuntimeManifestPromise]);
    markdownPrecompile = precompileFarmMarkdownPages(
      collectFarmCompiledMarkdownPages(pageRoutes, preset).map(({ body }) => body),
      farmCoreRoot,
      {
        cacheFile: path.join(root, distDir, "cache", "mdx-precompile.json"),
      },
    );
    const routeSlots: UniversalRouteSlot[] = Array.from(
      routeManager.getRouteSlots().values(),
      (entry) => ({
        name: entry.name,
        ownerPattern: entry.ownerPattern,
        ...(entry.ownerDirectory ? { ownerDirectory: entry.ownerDirectory } : {}),
        pattern: entry.pattern,
        modulePath: entry.modulePath,
        containerId: entry.containerId,
        interception: entry.interception,
        fallback: entry.fallback,
      }),
    );
    logger.info(`📋 Found ${pageRoutes.length} page routes`);

    const fs = await import("fs/promises");
    const layoutRoutes = Array.from(routeManager.getLayouts(), ([pattern, { modulePath }]) => ({
      pattern,
      modulePath,
    }));
    logger.info(`📋 Found ${pageRoutes.length} page routes and ${layoutRoutes.length} layouts`);

    const statusPages = collectFarmStatusPages(config, routeManager);
    const isolatedClientBoundaryModules = routeManager.getIsolatedClientBoundaryModules(root);
    const islandsErrors = routeManager.getIslandsErrors(root);
    if (islandsErrors.length > 0) {
      await routeRuntimeManifestResultPromise;
      throw new Error(
        `[Farm.js] islands mode cannot hydrate these pages without shipping their server code to the browser:\n${islandsErrors.map((error) => `  - ${error}`).join("\n")}`,
      );
    }
    // The route manager planned every page and layout as the app initialized, with the same
    // config; the client and SSR route tables start from those plans instead of planning again.
    const hydrationPlanCache = routeManager.getRouteModuleHydrationPlans();
    // What that plan read, parsed and resolved, for the client plans and the bundles' transforms.
    const sourceSnapshot = routeManager.takeBuildSourceSnapshot();

    const clientOutputDir = path.join(root, distDir, "client");
    const [productionViteResult] = await productionViteResultPromise;
    if (productionViteResult.status === "rejected") {
      // Route evaluation may still be using the project module server. Drain it
      // before the outer build cleanup closes that server.
      await routeRuntimeManifestResultPromise;
      throw productionViteResult.reason;
    }
    const productionVite = productionViteResult.value;
    logger.info("⚡ Building application bundles with Vite Rolldown");
    const mobileClient = shouldBuildFarmMobileClient(config);

    // `renderer: false`: the app has no pages, so there is no browser client to build. Nitro
    // still serves the (empty) client output directory as public assets.
    const rendererDisabled = isFarmRendererDisabled(config.renderer);
    const buildClientBundle = async (config: ResolvedFarmConfig) => {
      if (rendererDisabled) {
        // Start empty, as the client build's emptyOutDir does, so files an earlier build
        // published are not served again.
        await fs.rm(clientOutputDir, { recursive: true, force: true });
        await fs.mkdir(clientOutputDir, { recursive: true });
        return;
      }
      return buildClient(
        productionVite,
        config,
        root,
        srcDir,
        clientOutputDir,
        pageRoutes,
        layoutRoutes,
        routeSlots,
        isolatedClientBoundaryModules,
        hydrationPlanCache,
        rendererBuildLifetime,
        routeManager.getProgrammaticClientRoutes(),
        mobileClient,
        sourceSnapshot,
        statusPages,
      );
    };
    const buildSSRBundle = () =>
      buildSSRInMemory(
        productionVite,
        config,
        root,
        routeManager,
        apiRouteManager,
        serverRenderer,
        preset,
        pageRoutes,
        layoutRoutes,
        routeSlots,
        isolatedClientBoundaryModules,
        hydrationPlanCache,
        rendererBuildLifetime,
        sourceSnapshot,
        markdownPrecompile?.pages,
      );

    // Route metadata and the client/SSR graphs read independent inputs. Drain
    // every task before propagating a deterministic first failure so a rejected
    // sibling cannot keep mutating build output in the background. Renderer
    // compiler plugins with process-global caches can request serial graphs.
    let clientBuildResult: PromiseSettledResult<Awaited<ReturnType<typeof buildClientBundle>>>;
    let ssrBuildResult: PromiseSettledResult<Awaited<ReturnType<typeof buildSSRBundle>>>;
    if (!rendererDisabled && config.renderer.buildConcurrency === "serial") {
      logger.info(`📦 Building client and SSR bundles serially for ${config.renderer.name}...`);
      [clientBuildResult] = await Promise.allSettled([buildClientBundle(config)]);
      [ssrBuildResult] = await Promise.allSettled([buildSSRBundle()]);
    } else {
      logger.info(
        rendererDisabled
          ? "📦 Building the server bundle (renderer: false, no client bundle)..."
          : "📦 Building client and SSR bundles in parallel...",
      );
      const serverBundle = createFarmServerBundlePlugin();
      [clientBuildResult, ssrBuildResult] = await Promise.allSettled([
        buildClientBundle({
          ...config,
          vite: { ...config.vite, plugins: [...(config.vite?.plugins ?? []), serverBundle.plugin] },
        }),
        buildSSRBundle().finally(serverBundle.settle),
      ]);
    }
    const [routeRuntimeManifestResult] = await routeRuntimeManifestResultPromise;
    if (routeRuntimeManifestResult.status === "rejected") {
      throw routeRuntimeManifestResult.reason;
    }
    if (ssrBuildResult.status === "rejected") throw ssrBuildResult.reason;
    if (clientBuildResult.status === "rejected") {
      if (
        productionVite.builder !== "rolldown" ||
        !(clientBuildResult.reason instanceof IncompleteClientBuildOutputError)
      ) {
        throw clientBuildResult.reason;
      }

      // The empty bundles seen so far (2 modules, a zero-byte entry) match the
      // client-only import guard rather than Rolldown: it stubbed the client
      // entry whenever the entry's path contained a blocked package name such
      // as "nf3". A random temp directory name could match, and a retry with
      // a fresh directory then recovered. The guard now matches import names
      // only; one sequential retry stays as a safety net for an invalid result.
      logger.warn("Client bundle was incomplete; retrying after the SSR build...");
      try {
        const retriedClient = await buildClient(
          productionVite,
          config,
          root,
          srcDir,
          clientOutputDir,
          pageRoutes,
          layoutRoutes,
          routeSlots,
          isolatedClientBoundaryModules,
          hydrationPlanCache,
          rendererBuildLifetime,
          routeManager.getProgrammaticClientRoutes(),
          mobileClient,
          sourceSnapshot,
          statusPages,
        );
        clientBuildResult = { status: "fulfilled", value: retriedClient };
      } catch (retryError) {
        if (!(retryError instanceof IncompleteClientBuildOutputError)) throw retryError;

        // A second incomplete pass means the cause is not transient, for
        // example a plugin that resolves the entry to an empty module. Stop
        // rather than ship a missing browser entry.
        throw new IncompleteClientBuildOutputError(
          `${retryError.message.replace(/^Farm client build produced incomplete output: /, "")}. ` +
            "The client bundle was still incomplete after a sequential rebuild; run the build again in a fresh process.",
        );
      }
    }

    // Only the bundles' transforms read it.
    sourceSnapshot?.clear();
    const ssrResult = ssrBuildResult.value;
    const routeRuntimeManifest = routeRuntimeManifestResult.value;
    const usesFarmImage =
      Boolean(clientBuildResult.status === "fulfilled" && clientBuildResult.value?.usesFarmImage) ||
      bundleUsesFarmImage(ssrResult.bundle);

    const runtimeValidation = validateFarmRouteRuntimeDeployment(routeRuntimeManifest, preset);
    for (const warning of runtimeValidation.warnings) {
      logger.warn(warning);
    }

    const { bundle: ssrBundle, entryFile: ssrEntryFile, configuredHeaderRoutes } = ssrResult;
    // The Polyroute upgrade message applies only where Farm asked Polyroute to import its modules.
    assertServerReadSSRAssetsSupported(
      ssrBundle,
      preset,
      root,
      ssrResult.polyroute && importsPolyrouteCoreModules(preset),
    );
    await writeSSRAssetsToClient(ssrBundle, clientOutputDir, ssrResult.polyroute);
    if (!rendererDisabled) {
      await writeFarmVideoPlayerToClient(clientOutputDir);
    }
    if (config.docs.enabled) {
      await copyFarmDocsFontAssetsToClient(root, clientOutputDir);
    }

    // Step 3: Build with Nitro using virtual bundle
    logger.info(`🚀 Building server with Nitro (preset: ${preset})...`);
    // Started beside Nitro's build, so compiling the finished server does not wait for Node to start.
    const compileCacheWarmer = shipsFarmCompileCache(preset, config)
      ? startFarmCompileCacheWarmer()
      : undefined;
    try {
      await buildNitroUniversal(
        config,
        routeManager,
        apiRouteManager,
        serverRenderer,
        preset,
        root,
        distDir,
        ssrBundle,
        ssrEntryFile,
        clientOutputDir,
        routeRuntimeManifest,
        configuredHeaderRoutes,
        nitroBuilderResultPromise,
        lifecyclePluginManager,
        markdownPrecompile?.pages,
        usesFarmImage,
        ssrResult.middlewareRoutes,
        compileCacheWarmer,
        options.nodeAdapterTemplateDir,
      );
    } finally {
      compileCacheWarmer?.stop();
    }

    const runtimeManifestPath = await writeFarmRouteRuntimeManifest(
      path.join(root, distDir),
      routeRuntimeManifest,
    );
    logger.info(`📋 Route runtime manifest: ${path.relative(root, runtimeManifestPath)}`);
    // The completion summary is printed once, by the build orchestrator.
  } catch (error) {
    if (lifecyclePluginManager) {
      await runFarmBuildFailureHook(() =>
        lifecyclePluginManager.runHookParallel("onError", {
          phase: "buildUniversal",
          error,
          meta: {
            root,
            preset,
          },
        }),
      );
    }
    // The CLI reports the failure once; logging it here too printed it at every layer.
    throw error;
  } finally {
    rendererBuild?.abort();
    markdownPrecompile?.dispose();
  }
}

interface FarmMarkdownPageBody {
  body: string;
  source: string;
  filePath: string;
  docsAdapterPage?: boolean;
}

/** About as long as the Markdown compiler, which a server without every page's code carries. */
const MARKDOWN_COMPILER_LENGTH = 512 * 1024;

/**
 * The Markdown pages whose compiled code goes into the server bundle, so that a page's first visit
 * neither loads the compiler nor waits for it. Pages the build will likely prerender are left out,
 * because the server rarely renders them: those whose literal route config makes them static without
 * revalidation, as collectSSGPages reads it. So are the docs adapter's pages, which it answers with
 * code of its own, unless they are shorter than the compiler that only they would add. A server
 * that can't compile a page gets them all.
 */
function collectFarmBundledMarkdownPages(
  pageRoutes: readonly UniversalPageRoute[],
  preset: string,
): FarmMarkdownPageBody[] {
  const pages = collectFarmMarkdownPageBodies(pageRoutes);
  if (needsCompiledFarmMarkdownPages(preset)) return pages;
  const rendered = pages.filter(({ body, source }) => {
    const rendering = resolveRouteRenderingConfig(
      readFarmMarkdownRouteConfig(body) as RouteModule,
      source,
    );
    return !rendering.ssg || rendering.revalidate !== undefined;
  });
  const docsLength = rendered.reduce(
    (length, { body, docsAdapterPage }) => length + (docsAdapterPage ? body.length : 0),
    0,
  );
  const hasCompiler = rendered.length < pages.length || docsLength > MARKDOWN_COMPILER_LENGTH;
  return hasCompiler ? rendered.filter(({ docsAdapterPage }) => !docsAdapterPage) : rendered;
}

/** The Markdown pages the build compiles: every one but the docs adapter's that it leaves out. */
function collectFarmCompiledMarkdownPages(
  pageRoutes: readonly UniversalPageRoute[],
  preset: string,
): FarmMarkdownPageBody[] {
  const bundled = new Set(
    collectFarmBundledMarkdownPages(pageRoutes, preset).map(({ filePath }) => filePath),
  );
  return collectFarmMarkdownPageBodies(pageRoutes).filter(
    ({ docsAdapterPage, filePath }) => !docsAdapterPage || bundled.has(filePath),
  );
}

/** The Markdown pages of the app: the files that are a route's module, without their frontmatter. */
function collectFarmMarkdownPageBodies(
  pageRoutes: readonly UniversalPageRoute[],
): FarmMarkdownPageBody[] {
  return pageRoutes.flatMap(({ source, modulePath, docsAdapterPage }) =>
    source === undefined || !isFarmMarkdownPageFile(modulePath)
      ? []
      : [
          {
            body: parseMarkdownFrontmatter(source).body,
            source,
            filePath: modulePath,
            docsAdapterPage,
          },
        ],
  );
}

/**
 * How the client and the server build name an imported file, such as an image or a font. The
 * server's HTML and the browser's code then use one URL for it, so it downloads once, and the name
 * marks it as immutable (`FARM_IMMUTABLE_ASSET_PATH_SOURCE`).
 */
const FARM_ASSET_FILE_NAMES = "assets/[name]-h[hash][extname]";
const FARM_HASH_CHARACTERS = "hex";

/**
 * Whether this build adds the mobile client (RFC 0004, 7.2): the app has a `mobile` block. Islands
 * mode builds here with Farm's own client router; the RSC pipeline (`@farm.js/plugin/rsc`) adds
 * its own mobile entry. A desktop build is never loaded by a mobile shell.
 */
function shouldBuildFarmMobileClient(config: ResolvedFarmConfig): boolean {
  return Boolean(config.mobileClient) && !config.desktop;
}

/**
 * Nitro's cache route rules (`swr`, `cache`) store a response by URL, and refuse to store one
 * whose `Vary` names a request header the rule does not key on. Farm's own responses vary on:
 * `Accept` where a page negotiates its Markdown alternate, `X-Farm-Shell` where a mobile
 * shell's document loads a different client, and `F-Layouts` where an islands-mode navigation
 * names the layouts it keeps (that render is private, the whole page is shared). The cache keys
 * on those headers too, so it can store those responses and serve each request the variant it
 * asked for.
 */
function varyFarmNitroCacheRules(
  rules: Record<string, any>,
  headerNames: readonly string[],
): Record<string, any> {
  if (headerNames.length === 0) return rules;
  return Object.fromEntries(
    Object.entries(rules).map(([source, rule]) => {
      const cached =
        (rule?.swr !== undefined && rule.swr !== false) ||
        (rule?.cache !== undefined && rule.cache !== false);
      if (!cached || rule.cache === false) return [source, rule];
      const cache = rule.cache && typeof rule.cache === "object" ? rule.cache : {};
      const varies = [
        ...new Set([...(Array.isArray(cache.varies) ? cache.varies : []), ...headerNames]),
      ];
      return [source, { ...rule, cache: { ...cache, varies } }];
    }),
  );
}

/**
 * Publish the SSR assets a rendered page can point the browser at. Assets that only server code
 * reads from its own output directory stay with the server bundle and out of the public output.
 */
async function writeSSRAssetsToClient(
  bundle: OutputBundle,
  outputDir: string,
  polyroute: boolean,
): Promise<void> {
  const fs = await import("fs/promises");
  const serverOnlyAssets = collectServerOnlySSRAssets(bundle, polyroute);
  for (const [fileName, output] of Object.entries(bundle)) {
    if (output.type !== "asset" || serverOnlyAssets.has(fileName)) continue;
    if (fileName === "farm-fonts.css") {
      await mergeBuiltFontCss(outputDir, output.source);
      continue;
    }
    const filePath = path.join(outputDir, fileName);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    // The client build's file wins. The SSR build emits its own `farm-client-manifest.json`, and
    // its own `.vite/manifest.json` when the app sets `build.manifest`, both naming server chunks;
    // an asset with a content hash in its name holds the same bytes in both builds.
    try {
      await fs.writeFile(filePath, output.source, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/**
 * The page X frames for a page's `openGraph.videos` (see `FARM_VIDEO_PLAYER_HTML`). An app's own
 * public file at the same path wins, as it does in development.
 */
async function writeFarmVideoPlayerToClient(outputDir: string): Promise<void> {
  const fs = await import("fs/promises");
  const filePath = path.join(outputDir, FARM_VIDEO_PLAYER_PATH.slice(1));
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  try {
    await fs.writeFile(filePath, FARM_VIDEO_PLAYER_HTML, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

async function copyFarmDocsFontAssetsToClient(root: string, outputDir: string): Promise<void> {
  const fs = await import("fs/promises");
  await Promise.all(
    resolveFarmDocsFontAssets(root).map(async ({ sourcePath, url }) => {
      const targetPath = path.join(outputDir, url.replace(/^\/+/, ""));
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.copyFile(sourcePath, targetPath);
    }),
  );
}

async function mergeBuiltFontCss(
  outputDir: string,
  fontCssSource?: string | Uint8Array,
): Promise<void> {
  const fs = await import("fs/promises");
  const fontCssPath = path.join(outputDir, "farm-fonts.css");
  let fontCss = fontCssSource;
  if (fontCss === undefined) {
    try {
      fontCss = await fs.readFile(fontCssPath);
    } catch {
      return;
    }
  }

  const clientCssPath = path.join(outputDir, "farm-client.css");
  let clientCss = "";
  try {
    clientCss = await fs.readFile(clientCssPath, "utf8");
  } catch {
    // A font-only app may not have produced a stylesheet yet.
  }
  const normalizedFontCss =
    typeof fontCss === "string" ? fontCss : Buffer.from(fontCss).toString("utf8");
  await fs.writeFile(fontCssPath, normalizedFontCss);
  await fs.writeFile(clientCssPath, mergeFarmFontCss(clientCss, normalizedFontCss));
}

/**
 * Whether a client import names `packageName` or one of its subpaths. The client entry and app
 * modules are imported by absolute path, so a substring match let a project directory such as
 * `conf3` or mkdtemp's `.tmp-Wnf3nE` turn the client entry itself into an empty module.
 */
function importsFarmClientBlockedPackage(id: string, packageName: string): boolean {
  return id === packageName || id.startsWith(`${packageName}/`);
}

/**
 * Whether a client import names an API route module (a `route` file under `api/`), which
 * `api.generated.ts` imports for its types. The client entry imports pages by absolute path, so a page such as
 * `app/docs/api/router/page.tsx` holds both `/api/` and `/route` without being one.
 */
function importsFarmApiRouteModule(id: string): boolean {
  const specifier = id.replace(/\\/g, "/").split("?", 1)[0]!;
  return /(?:^|\/)api\/(?:.*\/)?route(?:\.[cm]?[jt]sx?)?$/.test(specifier);
}

class IncompleteClientBuildOutputError extends Error {
  constructor(detail: string) {
    super(`Farm client build produced incomplete output: ${detail}`);
    this.name = "IncompleteClientBuildOutputError";
  }
}

async function validateClientBuildOutput(
  root: string,
  srcDir: string,
  outputDir: string,
): Promise<void> {
  const fs = await import("fs/promises");
  const fingerprinted = await findFingerprintedClientEntry(outputDir);
  const clientEntryPath = path.join(outputDir, fingerprinted ?? "farm-client.js");
  let clientEntrySize = 0;

  try {
    const clientEntry = await fs.stat(clientEntryPath);
    if (clientEntry.isFile()) clientEntrySize = clientEntry.size;
  } catch {
    // Report the missing entry through the shared incomplete-output diagnostic.
  }

  if (clientEntrySize === 0) {
    throw new IncompleteClientBuildOutputError("farm-client.js is missing or empty");
  }

  const clientCssPath = path.join(outputDir, "farm-client.css");
  const globalsCssPath = path.join(root, srcDir, "app", "globals.css");
  let expectsCss = false;
  try {
    const globalsCss = await fs.readFile(globalsCssPath, "utf8");
    expectsCss = globalsCss.replace(/\/\*[\s\S]*?\*\//g, "").trim().length > 0;
  } catch {
    // Vite reports a missing imported stylesheet before output validation.
  }

  try {
    const clientCss = await fs.stat(clientCssPath);
    if (expectsCss && (!clientCss.isFile() || clientCss.size === 0)) {
      throw new IncompleteClientBuildOutputError("farm-client.css is empty");
    }
  } catch (error) {
    if (error instanceof IncompleteClientBuildOutputError) throw error;
    if (expectsCss) {
      throw new IncompleteClientBuildOutputError("farm-client.css is missing");
    }

    // Farm's HTML always references this stable path. Keep intentionally
    // style-free applications from receiving an unnecessary 404.
    await fs.writeFile(clientCssPath, "");
  }
}

/**
 * Tells the plugins of the client build when the server bundle, which is built beside it, has
 * finished or failed. A plugin that takes CSS out of modules (StyleX) needs it: the styles of a
 * component that only renders on the server are in the server's modules alone.
 */
function createFarmServerBundlePlugin() {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { plugin: { name: "farm:server-bundle", api: { settled } }, settle };
}

/**
 * Build client bundle (to disk) with hydration for "use client" components
 */
function getCachedClientModuleHydrationPlan(
  modulePath: string,
  root: string,
  mode: FarmIsolatedClientHydrationMode,
  cache: Map<string, ClientModuleHydrationPlan>,
  options: FarmClientHydrationPlanOptions = {},
): ClientModuleHydrationPlan {
  const key = getClientModuleHydrationPlanKey(modulePath, root, mode, options);
  let plan = cache.get(key);
  if (!plan) {
    plan = getClientModuleHydrationPlan(modulePath, root, mode, options);
    cache.set(key, plan);
  }
  return { ...plan, isolatedBoundaries: [...plan.isolatedBoundaries] };
}

async function buildClient(
  productionVite: FarmProductionViteRuntime,
  config: ResolvedFarmConfig,
  root: string,
  srcDir: string,
  outputDir: string,
  pageRoutes: UniversalPageRoute[],
  layoutRoutes: Array<{ pattern: string; modulePath: string }> = [],
  routeSlots: UniversalRouteSlot[] = [],
  isolatedClientBoundaryModules: ReadonlySet<string> = new Set(),
  hydrationPlanCache: Map<string, ClientModuleHydrationPlan> = new Map(),
  rendererBuildLifetime?: AbortSignal,
  programmaticClientRoutes?: ProgrammaticClientRoutes,
  /**
   * Also build the mobile client into the same output (RFC 0004, 7.2): the app has a `mobile`
   * block, and its documents use the mobile client when a shell asks for them.
   */
  mobile = false,
  /** What the route manager's plan read, parsed and resolved (RouteManager.keepBuildSourceSnapshot). */
  sourceSnapshot?: FarmSourceSnapshotStore,
  statusPages: readonly UniversalStatusPage[] = [],
) {
  // A mobile client from an earlier build must not outlive the `mobile` block.
  if (!mobile) await removeFarmMobileClientManifest(path.dirname(outputDir));
  const viteBuild = productionVite.build;
  const {
    farmIslandContainersPlugin,
    farmRendererNeutralEntriesPlugin,
    farmPlugin,
    farmServerOnlyEntriesPlugin,
  } = await import("../vite");
  const { PluginManager } = await import("../plugin");
  const fs = await import("fs/promises");

  const pluginManager = new PluginManager({
    config,
    isDev: false,
    isProd: true,
  });
  pluginManager.addPlugins(config.plugins || []);

  // Detect which pages should hydrate on the client.
  const clientPages: Array<{
    pattern: string;
    directory?: string;
    modulePath: string;
    relativePath: string;
    pageShouldHydrate: boolean;
    islandStrategy: FarmIslandStrategy;
    hasIsolatedClientBoundaries: boolean;
    isolatedBoundaries: IsolatedClientBoundaryReference[];
    serverTree?: true;
    /** A docs route without a page module, which matches before the app's pages. */
    docs?: true;
  }> = [];
  // The pages with nothing for the client (createFarmClientRouteTable).
  const serverOnlyPatterns: string[] = [];

  const integrationProviders = getIntegrationProviders(config.integrations).filter(
    (provider) => provider.component || provider.type === "clerk",
  );
  const unsupportedIntegrationProvider = integrationProviders.find(
    (provider) => !providerSupportsIslands(provider),
  );
  if (
    config.experimental?.isolatedClientHydration === "enabled" &&
    resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config)) !== "rsc" &&
    unsupportedIntegrationProvider
  ) {
    logger.warn(
      `[Farm.js] Client components hydrate with their route, not as islands, because integration provider "${unsupportedIntegrationProvider.name}" doesn't declare \`islands: true\`.`,
    );
  }
  const isolatedMode = resolveFarmIsolatedClientHydrationMode(
    config.experimental?.isolatedClientHydration,
    {
      serverComponents:
        resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config)) === "rsc",
      hasUnsupportedIntegrationProvider: Boolean(unsupportedIntegrationProvider),
    },
  );
  const planOptions = getFarmClientHydrationPlanOptions(
    config.renderer,
    Boolean(unsupportedIntegrationProvider),
  );
  const pagePlanOptions = {
    ...planOptions,
    serverOwners:
      resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config)) === "islands",
  };
  const layoutPlanOptions = {
    ...planOptions,
    layout: true,
    serverTreeLayouts: pagePlanOptions.serverOwners,
  };

  // Pages are compared by directory so a layout inside a route group applies only
  // to the pages in that group. Docs pages sit in no group.
  const layoutAppliesToRoute = routeBoundaryCoversDirectory;
  const routeDirectory = (route: { pattern: string; directory?: string }) =>
    route.directory ?? route.pattern;
  const islandsMode =
    resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config)) === "islands";

  const adapterOwnsDocsRuntime = hasFarmDocsRuntimeAdapter(config.docs);
  const docsEntries = config.docs?.enabled
    ? getFarmDocsRoots(config.docs).map(
        (docsRoot) => `/${docsRoot.entry || "docs"}`.replace(/\/+/g, "/").replace(/\/$/, "") || "/",
      )
    : [];
  const adapterDocsEntry = docsEntries[0] ?? null;
  const isAdapterDocsRoute = (routePattern: string) =>
    adapterOwnsDocsRuntime &&
    docsEntries.some(
      (docsEntry) =>
        docsEntry === "/" || routePattern === docsEntry || routePattern.startsWith(`${docsEntry}/`),
    );
  const syntheticDocsEntry =
    config.docs?.enabled && !adapterOwnsDocsRuntime ? adapterDocsEntry : null;
  const syntheticDocsPatterns = syntheticDocsEntry
    ? syntheticDocsEntry === "/"
      ? ["/", "/[...slug]"]
      : [syntheticDocsEntry, `${syntheticDocsEntry}/[...slug]`]
    : [];

  // One source snapshot for every plan: routes share most of their import graphs (the layouts, a
  // component library and its barrels, the packages they import), which each route otherwise
  // read, parsed and resolved again. Planning is synchronous, so no file changes while it runs.
  // It starts from what the route manager's plan learned, when the build kept that.
  const plan = <T>(operation: () => T) =>
    sourceSnapshot
      ? withFarmSourceSnapshotOf(sourceSnapshot, operation)
      : withFarmSourceSnapshot(operation);
  // A page or layout the build couldn't inspect may render any island (client-route-chunks.ts).
  let uninspectedRouteFile = false;
  // Islands a dynamic route's page reaches: which of them render differs by URL, so they share no
  // routes for route chunks (client-route-chunks.ts).
  const dynamicPageIslands: IsolatedClientBoundaryReference[] = [];
  const { clientLayouts, clientRouteSlots, serverSlotPlans } = plan(() => {
    const clientLayouts = layoutRoutes.map((layout) => {
      try {
        const metadata = getCachedClientModuleHydrationPlan(
          layout.modulePath,
          root,
          isolatedMode,
          hydrationPlanCache,
          layoutPlanOptions,
        );
        return {
          ...layout,
          shouldHydrate: metadata.shouldHydrate,
          islandStrategy: metadata.islandStrategy,
          legacyShouldHydrate: metadata.legacyShouldHydrate,
          legacyIslandStrategy: metadata.legacyIslandStrategy,
          mode: metadata.mode,
          estimatedIsolatedRootCount: metadata.estimatedIsolatedRootCount,
          hasIsolatedClientBoundaries: metadata.hasIsolatedClientBoundaries,
          isolatedHydrationEligible: metadata.isolatedHydrationEligible,
          isolatedBoundaries: metadata.isolatedBoundaries,
          asyncOwnerIslands: metadata.asyncOwnerIslands,
          suppressedAsyncHydration: metadata.suppressedAsyncHydration,
          fallbackReason: metadata.fallbackReason,
          serverTreeLayout: metadata.serverTreeLayout,
          runsOnServer: metadata.runsOnServer,
        };
      } catch (error) {
        logger.warn(`⚠️  Could not inspect layout file ${layout.modulePath}: ${error}`);
        uninspectedRouteFile = true;
        return {
          ...layout,
          shouldHydrate: false,
          islandStrategy: null,
          legacyShouldHydrate: false,
          legacyIslandStrategy: null,
          mode: isolatedMode,
          estimatedIsolatedRootCount: 0,
          hasIsolatedClientBoundaries: false,
          isolatedHydrationEligible: false,
          isolatedBoundaries: [],
          asyncOwnerIslands: undefined,
          suppressedAsyncHydration: undefined,
          fallbackReason: undefined,
          serverTreeLayout: undefined,
          runsOnServer: undefined,
        };
      }
    });

    const markdownPagePlan = createMarkdownPageHydrationPlanner(
      resolveFarmMdxComponentsModulePath(resolveMdxConfig(config.mdx), root),
      root,
      isolatedMode,
      { ...planOptions, packageReferences: pagePlanOptions.serverOwners },
    );
    const routePlans = pageRoutes.map((route) => ({
      route,
      metadata: isFarmMarkdownPageFile(route.modulePath)
        ? markdownPagePlan()
        : getCachedClientModuleHydrationPlan(
            route.modulePath,
            root,
            isolatedMode,
            hydrationPlanCache,
            pagePlanOptions,
          ),
    }));

    enforceFarmIsolatedHydrationRouteBudget(
      clientLayouts.map((layout) => ({
        pattern: layout.pattern,
        depth: layout.pattern.split("/").filter(Boolean).length,
        metadata: layout,
      })),
      [
        ...routePlans.map(({ route, metadata }) => ({
          pattern: routeDirectory(route),
          depth: getRouteDirectoryDepth(routeDirectory(route)),
          metadata,
        })),
        ...syntheticDocsPatterns.map((pattern) => ({
          pattern,
          depth: pattern.split("/").filter(Boolean).length,
          metadata: {
            mode: isolatedMode,
            shouldHydrate: false,
            islandStrategy: null,
            legacyShouldHydrate: false,
            legacyIslandStrategy: null,
            estimatedIsolatedRootCount: 0,
            hasIsolatedClientBoundaries: false,
            isolatedBoundaries: [] as IsolatedClientBoundaryReference[],
          },
        })),
      ],
      layoutAppliesToRoute,
      { serverOwners: islandsMode },
    );

    for (const layout of clientLayouts) {
      if (!layout.suppressedAsyncHydration) continue;
      const matchesBuiltRoute =
        pageRoutes.some((route) => layoutAppliesToRoute(layout.pattern, routeDirectory(route))) ||
        docsEntries.some((docsEntry) => layoutAppliesToRoute(layout.pattern, docsEntry));
      if (matchesBuiltRoute) {
        logger.warn(
          `⚠️  ${describeSuppressedAsyncHydration(layout.pattern, layout.fallbackReason)}`,
        );
      }
    }

    if (isolatedMode === "analyze") {
      for (const { entry, metadata } of [
        ...clientLayouts.map((layout) => ({ entry: layout, metadata: layout })),
        ...routePlans.map(({ route, metadata }) => ({ entry: route, metadata })),
      ]) {
        if (!("isolatedHydrationEligible" in metadata) || !metadata.isolatedHydrationEligible) {
          continue;
        }
        logger.info(
          `📊 Isolated hydration analysis: ${entry.modulePath} can exclude its server owner and hydrate ${metadata.isolatedBoundaries.length} client ${metadata.isolatedBoundaries.length === 1 ? "boundary" : "boundaries"}.`,
        );
      }
    }

    // A server route slot's client components are islands of the pages its layout wraps.
    const serverSlotPlans = islandsMode
      ? routeSlots.flatMap((slot) => {
          const plan = getCachedClientModuleHydrationPlan(
            slot.modulePath,
            root,
            isolatedMode,
            hydrationPlanCache,
            { ...pagePlanOptions, serverOwners: true },
          );
          return plan.isClientComponent ? [] : [{ slot, plan }];
        })
      : [];

    for (const { route, metadata } of routePlans) {
      // The adapter imports and hydrates its compiled MDX modules itself. Keeping
      // the same files in Farm's generic route table duplicates the docs runtime
      // and can pull server-only Markdown dependencies into the browser bundle.
      if (isAdapterDocsRoute(route.pattern)) {
        serverOnlyPatterns.push(route.pattern);
        continue;
      }

      try {
        const applicableClientLayouts = clientLayouts.filter(
          (layout) =>
            (layout.shouldHydrate || layout.hasIsolatedClientBoundaries) &&
            layoutAppliesToRoute(layout.pattern, routeDirectory(route)),
        );
        if (metadata.suppressedAsyncHydration) {
          logger.warn(
            `⚠️  ${describeSuppressedAsyncHydration(route.pattern, metadata.fallbackReason)}`,
          );
        }
        const slotBoundaries = serverSlotPlans
          .filter(({ slot }) =>
            layoutAppliesToRoute(slot.ownerDirectory ?? slot.ownerPattern, routeDirectory(route)),
          )
          .flatMap(({ plan }) => plan.isolatedBoundaries);
        if (
          metadata.shouldHydrate ||
          metadata.hasIsolatedClientBoundaries ||
          applicableClientLayouts.length > 0 ||
          slotBoundaries.length > 0
        ) {
          const relativePath = route.modulePath.replace(root, "").replace(/^\//, "");
          const islandStrategy = resolveFarmRouteRootStrategy(
            route,
            metadata,
            applicableClientLayouts.length > 0 ? clientLayouts : [],
            root,
            islandsMode,
          );
          if (
            metadata.hasIsolatedClientBoundaries &&
            route.pattern.split("/").some((segment) => segment.startsWith("["))
          ) {
            dynamicPageIslands.push(...metadata.isolatedBoundaries);
          }
          clientPages.push({
            ...route,
            relativePath,
            pageShouldHydrate: metadata.shouldHydrate,
            islandStrategy,
            hasIsolatedClientBoundaries:
              metadata.hasIsolatedClientBoundaries ||
              applicableClientLayouts.some((layout) => layout.hasIsolatedClientBoundaries) ||
              slotBoundaries.length > 0,
            isolatedBoundaries: [
              ...(metadata.hasIsolatedClientBoundaries ? metadata.isolatedBoundaries : []),
              ...slotBoundaries,
              ...applicableClientLayouts
                // A server-tree layout's client components load from its tree.
                .filter((layout) => layout.hasIsolatedClientBoundaries || layout.serverTreeLayout)
                .flatMap((layout) => layout.isolatedBoundaries),
            ],
            // The server renders a server tree only below a hydrating layout.
            ...(usesFarmServerTree(metadata) &&
            applicableClientLayouts.some((layout) => layout.shouldHydrate)
              ? { serverTree: true as const }
              : {}),
          });
          if (process.env.FARM_VERBOSE) {
            logger.info(`📱 Found hydratable route: ${route.pattern} -> ${route.modulePath}`);
          }
        } else {
          serverOnlyPatterns.push(route.pattern);
        }
      } catch (error) {
        logger.warn(`⚠️  Could not inspect route file ${route.modulePath}: ${error}`);
        serverOnlyPatterns.push(route.pattern);
        uninspectedRouteFile = true;
      }
    }

    if (syntheticDocsEntry) {
      const docsEntry = syntheticDocsEntry;
      const applicableClientLayouts = clientLayouts.filter(
        (layout) =>
          (layout.shouldHydrate || layout.hasIsolatedClientBoundaries) &&
          layoutAppliesToRoute(layout.pattern, docsEntry),
      );
      if (applicableClientLayouts.length > 0) {
        const hydrationStrategies = applicableClientLayouts.flatMap((layout) =>
          layout.islandStrategy ? [layout.islandStrategy] : [],
        );
        const islandStrategy = hydrationStrategies.every(
          (strategy) => strategy === hydrationStrategies[0],
        )
          ? (hydrationStrategies[0] ?? "load")
          : "load";
        const docsClientRoutes = syntheticDocsPatterns.map((pattern) => ({
          pattern,
          docs: true as const,
          modulePath: "",
          relativePath: "",
          pageShouldHydrate: false,
          islandStrategy,
          hasIsolatedClientBoundaries: applicableClientLayouts.some(
            (layout) => layout.hasIsolatedClientBoundaries,
          ),
          isolatedBoundaries: applicableClientLayouts
            .filter((layout) => layout.hasIsolatedClientBoundaries || layout.serverTreeLayout)
            .flatMap((layout) => layout.isolatedBoundaries),
        }));

        // Docs requests take precedence over app page routes on the server, so
        // their synthetic layout-only entries must take precedence in the client
        // route table as well.
        clientPages.unshift(...docsClientRoutes);
      }
    }

    const clientRouteSlots = routeSlots.filter((slot) => {
      try {
        const metadata = getClientModuleMetadata(slot.modulePath, root);
        // In islands mode a server slot stays on the server; its client components are islands.
        return metadata.shouldHydrate && (!islandsMode || metadata.isClientComponent);
      } catch (error) {
        logger.warn(`⚠️  Could not inspect route slot ${slot.modulePath}: ${error}`);
        return false;
      }
    });
    return { clientLayouts, clientRouteSlots, serverSlotPlans };
  });

  // The docs runtime answers its own pages before the app's page routes, so the client table
  // keeps one route per URL, the one the server renders (`src/app/docs/page.md` is docs content).
  const docsEntryOwns = (pattern: string) =>
    syntheticDocsEntry === "/" ||
    pattern === syntheticDocsEntry ||
    pattern.startsWith(`${syntheticDocsEntry}/`);
  if (syntheticDocsEntry && clientPages.some((page) => !page.docs && docsEntryOwns(page.pattern))) {
    const docsPagePaths = new Set(
      discoverFarmDocsPages(
        resolveFarmDocsContentDir(config.docs!, { root: config.root, srcDir: config.srcDir }),
        config.docs!,
      ).map((page) => page.href),
    );
    const resolved = resolveFarmDocsClientRoutes(clientPages, docsPagePaths);
    for (const page of resolved.shadowed) {
      logger.warn(
        `⚠️  ${page.pattern} has the URL shape of the docs route ${syntheticDocsPatterns[1]}, whose pages answer first: the page renders only at paths without a docs page, and does not hydrate as a page there.`,
      );
    }
    clientPages.splice(0, clientPages.length, ...resolved.pages);
  }

  logger.info(
    `📱 Total hydratable routes detected: ${clientPages.length} pages, ${clientLayouts.filter((layout) => layout.shouldHydrate || layout.hasIsolatedClientBoundaries).length} layouts, and ${clientRouteSlots.length} slots`,
  );
  // One table for the client's lazy chunk and the server, which names each document's entries.
  const clientRouteTable = createFarmClientRouteTable(clientPages, serverOnlyPatterns);
  // The client and the server match with this table; an ambiguous one would leave every page
  // without its client routes, so it fails the build here instead.
  createFarmRouter(clientRouteTable.map((route) => ({ path: route.pattern, meta: route })));
  await writeFarmClientRouteTable(path.dirname(outputDir), clientRouteTable);
  // Islands mode's web client puts the modules islands share in one chunk per set of routes that
  // load them. A docs adapter renders its pages under the app's layouts without a client route, so
  // the islands of the layouts and slots there have no known routes and count as lazy entries.
  const adapterDocsDirectories = adapterOwnsDocsRuntime
    ? [
        ...docsEntries,
        ...pageRoutes.filter((route) => isAdapterDocsRoute(route.pattern)).map(routeDirectory),
      ]
    : [];
  const adapterDocsIslands = adapterDocsDirectories.flatMap((directory) => [
    ...clientLayouts
      .filter((layout) => layoutAppliesToRoute(layout.pattern, directory))
      .flatMap((layout) => layout.isolatedBoundaries),
    ...serverSlotPlans
      .filter(({ slot }) =>
        layoutAppliesToRoute(slot.ownerDirectory ?? slot.ownerPattern, directory),
      )
      .flatMap(({ plan }) => plan.isolatedBoundaries),
  ]);
  const islandRoutes =
    islandsMode && !uninspectedRouteFile
      ? collectFarmIslandRoutes(clientPages, [...dynamicPageIslands, ...adapterDocsIslands])
      : undefined;
  // Each URL of a dynamic route renders its own share of the islands its page reaches, so those
  // islands have no routes; they still render only on the client routes that reach them.
  const partialIslandRoutes = islandRoutes
    ? collectFarmPartialIslandRoutes(clientPages, dynamicPageIslands, adapterDocsIslands)
    : undefined;

  // The error and not-found pages, which hydrate as pages do (server/status-page.ts): the page,
  // its islands, and the layouts around it.
  const clientStatusPages: FarmClientStatusPage[] = plan(() =>
    statusPages.flatMap((page) => {
      const metadata = page.modulePath
        ? getCachedClientModuleHydrationPlan(
            page.modulePath,
            root,
            isolatedMode,
            hydrationPlanCache,
            pagePlanOptions,
          )
        : undefined;
      const layouts = clientLayouts.filter(
        (layout) =>
          (layout.shouldHydrate || layout.hasIsolatedClientBoundaries) &&
          layoutAppliesToRoute(layout.pattern, page.pattern),
      );
      if (
        !metadata?.shouldHydrate &&
        !metadata?.hasIsolatedClientBoundaries &&
        layouts.length === 0
      ) {
        return [];
      }
      return [
        {
          key: page.key,
          ...(page.key === "not-found" ? {} : { errorPattern: page.pattern }),
          ...(page.modulePath ? { modulePath: page.modulePath } : {}),
          pageShouldHydrate: metadata?.shouldHydrate === true,
          isolatedBoundaries: [
            ...(metadata?.hasIsolatedClientBoundaries ? metadata.isolatedBoundaries : []),
            ...layouts
              .filter((layout) => layout.hasIsolatedClientBoundaries || layout.serverTreeLayout)
              .flatMap((layout) => layout.isolatedBoundaries),
          ],
          serverTree:
            usesFarmServerTree(metadata) && layouts.some((layout) => layout.shouldHydrate),
        },
      ];
    }),
  );

  // Only an async page or layout, or a Markdown page, gives its islands JSX or promises. With
  // `isolatedClientHydration: "enabled"`, an app without one has islands too.
  const islandTrees =
    isolatedMode !== "enabled" ||
    resolveFarmMdxComponentsModulePath(resolveMdxConfig(config.mdx), root) !== undefined ||
    [...hydrationPlanCache.values()].some((metadata) => metadata.asyncOwnerIslands);

  // The web client, then (for an app with a `mobile` block) the mobile client: the same entry
  // and graph with `platform()` as "mobile" and the shell's navigation delegate, written next to
  // the web client. Shared chunks get the same content-hashed name and are written once.
  let clientUsesFarmImage = false;
  // The client entry loads a hydrating page's or layout's module, and with it the stylesheets it
  // imports. A server-only one never reaches the client bundle, so the entry imports its
  // stylesheets instead (in islands mode, every page's and layout's).
  const hydratingPageModules = new Set(
    clientPages.filter((page) => page.pageShouldHydrate).map((page) => page.modulePath),
  );
  // The pages a layout renders in its named slots, and the app's error and not-found pages. Ahead of
  // the pages, whose own rules win over these on every other URL.
  const styledSlotsAndStatusPages = [
    ...routeSlots.map((slot) => ({
      modulePath: slot.modulePath,
      directory: slot.ownerDirectory ?? slot.ownerPattern,
      hydrates: clientRouteSlots.includes(slot),
    })),
    ...statusPages.flatMap(({ key, pattern, modulePath }) =>
      modulePath
        ? {
            modulePath,
            directory: pattern,
            hydrates: clientStatusPages.some((page) => page.key === key && page.pageShouldHydrate),
          }
        : [],
    ),
    // Loading files show before the page's own modules load.
    ...pageRoutes.flatMap((route) =>
      route.loadingModulePath
        ? { modulePath: route.loadingModulePath, directory: routeDirectory(route), hydrates: false }
        : [],
    ),
  ];
  // These server layouts rebuild from their trees, without their modules.
  const treeLayouts = getFarmServerTreeLayoutPatterns(clientLayouts, islandsMode);
  const styledLayouts = clientLayouts.map((layout) => ({
    modulePath: layout.modulePath,
    directory: layout.pattern,
    hydrates: layout.shouldHydrate && !treeLayouts.has(layout.pattern),
  }));
  const serverStylesheets = plan(() =>
    collectFarmEntryStylesheets(
      styledLayouts,
      [
        ...styledSlotsAndStatusPages,
        ...pageRoutes
          .filter((route) => !isAdapterDocsRoute(route.pattern))
          .map((route) => ({
            modulePath: route.modulePath,
            directory: routeDirectory(route),
            hydrates: !islandsMode && hydratingPageModules.has(route.modulePath),
          })),
      ],
      root,
      { reactServer: islandsMode },
    ),
  );
  const buildTarget = async (platform: "web" | "mobile") => {
    // Generate client hydration entry code
    // Keep generated entries under the project so bare imports resolve through the
    // application's node_modules, including isolated production-build fixtures.
    // The path is fixed: the bundler hashes chunk names over content that still names each
    // module's path, so a random directory would give the same source different file names.
    const clientEntryDir = path.join(root, ".farm", "tmp", `client-entry-${platform}`);
    await fs.rm(clientEntryDir, { recursive: true, force: true });
    await fs.mkdir(clientEntryDir, { recursive: true });
    const clientEntryPath = path.join(clientEntryDir, "farm-client-entry.tsx");
    const clientHydrationCode = generateClientHydrationEntry(
      clientPages,
      clientLayouts,
      clientRouteSlots,
      root,
      srcDir,
      adapterOwnsDocsRuntime ? false : isFarmDocsSearchEnabled(config.docs),
      adapterOwnsDocsRuntime ? undefined : resolveFarmDocsSearchClientModule(root),
      config.docs?.enabled
        ? getFarmDocsRoots(config.docs).map((docsRoot) => docsRoot.entry)
        : undefined,
      adapterOwnsDocsRuntime ? getFarmDocsAdapterUIModule(config.docs.adapter) : undefined,
      config.i18n,
      config.plugins,
      config.renderer,
      config.publicRuntimeConfig,
      config.trailingSlash,
      getIntegrationProviders(config.integrations),
      config.basePath,
      generateClientCachePersistenceCode(resolveFarmClientCacheAdapterEntry(root, config.cache)),
      adapterOwnsDocsRuntime ? getFarmDocsAdapterConfigModule(config.docs) : undefined,
      resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config)) === "islands",
      platform,
      serverStylesheets,
      config.theme.enabled,
      clientStatusPages,
      routeSlots.length > 0,
      islandTrees,
    );
    if (clientHydrationCode.includes(`import("./${FARM_CLIENT_STATUS_MODULE}")`)) {
      await fs.writeFile(
        path.join(clientEntryDir, `${FARM_CLIENT_STATUS_MODULE}.tsx`),
        generateFarmClientStatusModule({
          pages: clientStatusPages,
          root,
          renderer: config.renderer,
          rendererImports: generateFarmRendererClientImports(config.renderer, root),
          islandsMode,
          islandTrees,
        }),
      );
    }
    const entryName = platform === "mobile" ? FARM_MOBILE_CLIENT_ENTRY_NAME : "farm-client";

    // Write the client entry to a temporary file
    const clientEntry =
      islandsMode && platform === "web" && clientHydrationCode.includes("/*farm-router-stub*/")
        ? splitFarmClientEntry(clientHydrationCode)
        : { entry: clientHydrationCode, router: undefined, root: undefined };
    await fs.writeFile(clientEntryPath, clientEntry.entry);
    // The route table the entry imports on its first navigation (client-route-table.ts).
    await fs.writeFile(
      path.join(clientEntryDir, `${FARM_CLIENT_ROUTE_TABLE_MODULE}.tsx`),
      generateFarmClientRouteTableModule(clientRouteTable, {
        matcher: islandsMode && platform !== "mobile",
      }),
    );
    if (clientEntry.router !== undefined) {
      await fs.writeFile(path.join(clientEntryDir, "farm-client-router.tsx"), clientEntry.router);
    }
    if (clientEntry.root !== undefined) {
      await fs.writeFile(path.join(clientEntryDir, "farm-client-root.tsx"), clientEntry.root);
    }
    // Islands mode's boot entry. It shares no module with the client entry and runs it from its
    // URL, so the client entry and its chunks come out as they would without it.
    const clientInput: Record<string, string> = { [entryName]: clientEntryPath };
    if (platform === "web" && canBootFarmIslandsClient(config)) {
      const clientBootPath = path.join(clientEntryDir, "farm-client-boot.tsx");
      await fs.writeFile(
        clientBootPath,
        'import { startFarmIslandsBoot } from "@farm.js/core/internal/islands-boot";\n' +
          (clientEntry.router === undefined
            ? "startFarmIslandsBoot(undefined, false);\n"
            : "startFarmIslandsBoot();\n"),
      );
      clientInput[`${entryName}-boot`] = clientBootPath;
    }

    // Tailwind support:
    // - If project has explicit PostCSS config, respect it.
    // - Otherwise enable built-in @tailwindcss/vite (out of the box).
    const hasScopedPostcssConfig = hasProjectPostcssConfig(root);
    let postcssSearchPath: string | undefined;
    let tailwindVitePlugin: any = undefined;
    const rendererVitePlugins = await loadFarmRendererVitePlugins(config.renderer, root, {
      ssr: false,
      buildLifetime: rendererBuildLifetime,
    });
    if (hasScopedPostcssConfig) {
      logger.info("📦 Using project PostCSS/Tailwind configuration");
    } else {
      const postcssConfigPath = path.join(clientEntryDir, "postcss.config.cjs");
      await fs.writeFile(postcssConfigPath, "module.exports = { plugins: [] };\n");
      postcssSearchPath = clientEntryDir;
      tailwindVitePlugin = await loadTailwindVitePlugin({
        builder: productionVite.builder,
        announce: true,
      });
    }

    try {
      const clientViteConfig: ViteUserConfig = {
        root,
        // Vite otherwise falls back to <root>/public, silently dropping every
        // asset in a custom config.publicDir from the production client output.
        // The mobile client adds to the web client's output; public files are copied once.
        publicDir: platform === "mobile" ? false : config.publicDir,
        esbuild: {
          jsxDev: false,
        },
        build: {
          // Preserve Farm's Vite 5 browser baseline when the production builder
          // uses Vite 8, whose default target only covers newer browsers.
          target: FARM_CLIENT_BUILD_TARGET,
          // Tailwind CSS 4 already requires newer browsers than that baseline. An app's own
          // `build.target` or `build.cssTarget` still decides, as Vite derives one from the other.
          ...(config.vite?.build?.target === undefined &&
          config.vite?.build?.cssTarget === undefined &&
          (includesTailwindVitePlugin(tailwindVitePlugin) ||
            includesTailwindVitePlugin(config.vite?.plugins))
            ? { cssTarget: TAILWIND_CSS_BROWSER_TARGET }
            : {}),
          outDir: outputDir,
          emptyOutDir: platform === "web",
          // Never public: see resolveFarmClientSourcemap.
          sourcemap: resolveFarmClientSourcemap(config.vite?.build?.sourcemap),
          assetsInlineLimit: 0,
          // A page gets the CSS of the modules it loads, not every route's: the server links a
          // document's stylesheets from client-module-preloads.json, and Vite's preload helper adds
          // a module's stylesheets before a client navigation runs it. The mobile client reads one
          // stylesheet for its offline shells and native tree, so it keeps one.
          cssCodeSplit: platform !== "mobile",
          rollupOptions: {
            input: clientInput,
            output: {
              entryFileNames: "[name]-h[hash].js",
              chunkFileNames: "chunks/[name]-h[hash].js",
              hashCharacters: FARM_HASH_CHARACTERS,
              // The mobile client's one stylesheet has a predictable name. The web client's are
              // content-hashed, and createFarmClientEntryStylesheetPlugin merges the entry's into
              // farm-client.css, which the server links.
              assetFileNames: (assetInfo) => {
                if (assetInfo.name?.endsWith(".css")) {
                  // farm-client.css keeps its name when a plugin re-emits it with more CSS (StyleX).
                  return platform === "mobile" || assetInfo.name === `${entryName}.css`
                    ? `${entryName}.css`
                    : FARM_ASSET_FILE_NAMES;
                }
                return FARM_ASSET_FILE_NAMES;
              },
            },
            // A browser cannot load a Node builtin: farmServerOnlyEntriesPlugin
            // resolves one to Farm's browser module for it instead.
            external: (id) => {
              // Externalize native modules that can't be bundled for browser
              if (importsFarmClientBlockedPackage(id, "fsevents") || id.endsWith(".node")) {
                return true;
              }
              return false;
            },
          },
        },
        plugins: [
          createFarmThemeCssPlugin(config.theme, config.basePath),
          createFarmPrivateClientSourcemapsPlugin({
            outDir: path.join(
              path.dirname(outputDir),
              platform === "mobile"
                ? `${FARM_CLIENT_SOURCEMAPS_DIR}-mobile`
                : FARM_CLIENT_SOURCEMAPS_DIR,
            ),
          }),
          // The entry's CSS stays one stylesheet when the web client splits CSS by chunk.
          platform === "mobile"
            ? null
            : createFarmClientEntryStylesheetPlugin({
                entryName,
                entryModule: path.resolve(clientEntryPath),
              }),
          // The web client's preload manifests; the mobile client records its files instead.
          platform === "mobile"
            ? createFarmMobileClientManifestPlugin({
                buildDir: path.dirname(outputDir),
                entryName,
              })
            : createFarmClientModulePreloadPlugin({
                root,
                buildDir: path.dirname(outputDir),
                entryName: "farm-client",
                routerModules: [
                  path.join(clientEntryDir, "farm-client-router.tsx"),
                  path.join(clientEntryDir, `${FARM_CLIENT_ROUTE_TABLE_MODULE}.tsx`),
                ],
                rootModules: [path.join(clientEntryDir, "farm-client-root.tsx")],
                // What the islands entry loads with its first render or hydration (RFC 0010).
                ...(islandsMode && isReactRenderer(config.renderer)
                  ? {
                      rendererImports: [
                        "react",
                        "react-dom/client",
                        "@farm.js/core/internal/islands-runtime",
                      ],
                      // What a call's result is handled with, imported on the first (RFC 0013).
                      actionImports: ["@farm.js/core/internal/islands-action-client"],
                      // What a root rebuilds a server tree with, imported with the first (RFC
                      // 0013). A build without server trees has no chunk for it.
                      serverTreeImports: ["@farm.js/core/internal/islands-server-tree"],
                      rendererImporter: clientEntryPath,
                    }
                  : isReactRenderer(config.renderer)
                    ? {
                        // What an island that got JSX rebuilds it with, imported with the first.
                        serverTreeImports: ["@farm.js/core/internal/server-tree"],
                        rendererImporter: clientEntryPath,
                      }
                    : {}),
              }),
          ...(platform === "web" && resolveFarmIslxActionsMode(config) !== null
            ? [
                createFarmActionCallersPlugin({
                  root,
                  buildDir: path.dirname(outputDir),
                  entryDir: path.resolve(clientEntryDir),
                  // An intercepting slot shows its page at a URL whose HTML has the full page, and
                  // a page with a nonce policy lists no chunks.
                  unnamedModules:
                    routeSlots.some((slot) => slot.interception) ||
                    Boolean(config.security.csp && config.security.csp.nonce),
                }),
              ]
            : []),
          ...(adapterOwnsDocsRuntime && platform === "web"
            ? [
                createFarmDocsModulePreloadPlugin({
                  root,
                  buildDir: path.dirname(outputDir),
                  importer: clientEntryPath,
                  entryName: "farm-client",
                  modules: [
                    getFarmDocsAdapterUIModule(config.docs.adapter),
                    getFarmDocsAdapterConfigModule(config.docs),
                  ].filter((specifier): specifier is string => Boolean(specifier)),
                }),
              ]
            : []),
          ...(tailwindVitePlugin ? [tailwindVitePlugin] : []),
          ...(rendererVitePlugins as any[]),
          ...(config.vite.plugins || []),
          // Small shared chunks copied into their readers, and React in one chunk in islands mode,
          // unless the app's config or one of its plugins splits chunks.
          createFarmClientChunksPlugin({
            inlineCommonChunks: platform === "web",
            islandsReact: islandsMode && isReactRenderer(config.renderer),
            ...(platform === "web" && islandsMode && styledLayouts.some((layout) => layout.hydrates)
              ? {
                  entryStylesheets: new Set(
                    [path.join(root, srcDir, "app", "globals.css"), ...serverStylesheets].map(
                      toPosixPath,
                    ),
                  ),
                }
              : {}),
            ...(platform === "web" && islandRoutes
              ? {
                  islandRoutes,
                  eagerIslands: collectFarmEagerIslands(clientPages),
                  partialIslandRoutes,
                  root,
                }
              : {}),
          }),
          farmServerOnlyEntriesPlugin({
            // A desktop app's client is the web target, and its `platform()` says "desktop".
            platform: platform === "web" && config.desktop ? "desktop" : platform,
            distDir: config.distDir || ".farm",
            sourceSnapshot,
          }),
          farmRendererNeutralEntriesPlugin(config.renderer),
          farmDocsClientConfigPlugin(
            adapterOwnsDocsRuntime ? getFarmDocsAdapterConfigModule(config.docs) : undefined,
          ),
          farmComponentStylesPlugin(serverStylesheets),
          // Plugin to redirect @farm.js/core imports to client-only exports
          {
            name: "farm-client-only-imports",
            enforce: "pre" as const,
            resolveId: {
              // Every specifier the handler redirects, as a superset of its checks.
              filter: {
                id: /@farm\.js\/core|\/api\/|fsevents|\.node$|node-pre-gyp|nf3|^(?:nitro|vite|esbuild|rolldown|rollup)(?:\/|$)/,
              },
              handler(id: string) {
                // Redirect @farm.js/core to just export client-safe parts
                // Don't redirect @farm.js/core/client - that's already client-safe
                const clientRoot = resolveFarmClientRoot(id);
                if (clientRoot) return { id: clientRoot, external: false };
                if (id === "@farm.js/core/i18n/server") {
                  return { id: "\0farm-i18n-client-bridge", external: false };
                }
                // Block server-only imports completely
                if (
                  id === "@farm.js/core/server" ||
                  id === "@farm.js/core/api" ||
                  id === "@farm.js/core/middleware" ||
                  id === "@farm.js/core/headers" ||
                  id === "@farm.js/core/config" ||
                  id.includes("@farm.js/core/middleware") ||
                  id.includes("@farm.js/core/query/server")
                ) {
                  return { id: "\0empty-module", external: false };
                }
                // Block API route imports (they come from type-only imports in api.generated.ts)
                if (importsFarmApiRouteModule(id)) {
                  return { id: "\0empty-api-route", external: false };
                }
                // Block problematic node modules
                if (
                  importsFarmClientBlockedPackage(id, "fsevents") ||
                  id.endsWith(".node") ||
                  id === "nitro" ||
                  id === "vite" ||
                  id === "esbuild" ||
                  id === "rolldown" ||
                  id.startsWith("rolldown/") ||
                  id === "rollup" ||
                  id.startsWith("nitro/") ||
                  importsFarmClientBlockedPackage(id, "node-pre-gyp") ||
                  importsFarmClientBlockedPackage(id, "@mapbox/node-pre-gyp") ||
                  importsFarmClientBlockedPackage(id, "nf3")
                ) {
                  return { id: "\0empty-module", external: false };
                }
                return null;
              },
            },
            load: {
              filter: {
                id: exactIdPattern([
                  "\0empty-module",
                  "\0empty-api-route",
                  "\0farm-i18n-client-bridge",
                  FARM_CLIENT_ROOT_ID,
                  FARM_CLIENT_ROOT_NEUTRAL_ID,
                ]),
              },
              handler(id: string) {
                if (id === "\0empty-module") {
                  return "const emptyMiddlewareStore = new Map(); export default {}; export const getMiddlewareContext = () => emptyMiddlewareStore; export const getMiddlewareData = () => emptyMiddlewareStore; export const getMiddlewareValue = () => undefined; export const middleware = () => ({});";
                }
                if (id === "\0empty-api-route") {
                  // Stub for API routes - only used in type context, provide empty exports
                  return "export const GET = () => {}; export const HEAD = () => {}; export const QUERY = () => {}; export const POST = () => {}; export const PUT = () => {}; export const DELETE = () => {}; export const PATCH = () => {}; export const OPTIONS = () => {}; export default {};";
                }
                if (id === "\0farm-i18n-client-bridge") {
                  return 'export { createTranslator, format, getLocale, getLocaleSource, t } from "@farm.js/core/i18n/client";';
                }
                return loadFarmClientRoot(id);
              },
            },
          },
          farmIslandContainersPlugin(config),
          farmPlugin(
            { ...config, isolatedClientBoundaryModules, programmaticClientRoutes, sourceSnapshot },
            pluginManager,
          ),
          farmEnvironmentFunctionsPlugin(config),
          // After Farm's own plugins, which read the imports as the app wrote them.
          farmPackageImportsPlugin({
            root,
            packages: resolveFarmOptimizedPackageImports(
              config.experimental?.optimizePackageImports,
            ),
            bundle: true,
            sourceSnapshot,
          }),
          farmBuildRecordPlugin(),
        ],
        mode: "production",
        css: postcssSearchPath
          ? {
              postcss: postcssSearchPath,
            }
          : undefined,
        // Ensure React is bundled for client
        resolve: {
          alias: createFarmSourceAlias(root, config.srcDir),
          dedupe: [...(config.renderer.dedupe || [])],
        },
        // Optimize dependencies - exclude server-side code from client bundle
        optimizeDeps: {
          exclude: [
            "@farm.js/core/server",
            "@farm.js/core/api",
            "@farm.js/core/middleware",
            "@farm.js/core/headers",
          ],
        },
      };
      // The app's `vite` block applies to production as it does in development, including
      // its client output options (chunking) under the file names Farm owns.
      const clientBuildOutput = await viteBuild(
        mergeFarmProductionViteConfig(clientViteConfig, config.vite, { clientOutput: true }),
      );
      if (bundleUsesFarmImage(clientBuildOutput as Rollup.RollupOutput | Rollup.RollupOutput[])) {
        clientUsesFarmImage = true;
      }
      if (platform === "mobile") {
        // Documents keep the web stylesheet: CSS does not depend on platform().
        await fs.rm(path.join(outputDir, `${entryName}.css`), { force: true });
        if (!(await hasFarmMobileClientEntry(path.dirname(outputDir), outputDir))) {
          throw new IncompleteClientBuildOutputError(
            `${FARM_MOBILE_CLIENT_ENTRY_NAME}.js is missing or empty`,
          );
        }
      } else {
        await mergeBuiltFontCss(outputDir);
        await validateClientBuildOutput(root, srcDir, outputDir);
      }
    } finally {
      // Clean up temporary entry file
      try {
        await fs.rm(clientEntryDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  };
  await buildTarget("web");
  if (mobile) await buildTarget("mobile");
  return { usesFarmImage: clientUsesFarmImage };
}

/**
 * Generate client hydration entry that imports and hydrates client components
 */
export { toBakedMarkdownSourcePath };

export function generateUniversalRouterStateRuntime(
  streamNavigations = false,
  earlyNavigation = streamNavigations,
): string {
  return `
const FARM_PAGE_STATE_KEY = "__farmPageState";
const FARM_HISTORY_INDEX_KEY = "__farmHistoryIndex";
const FARM_HISTORY_KEY = "__farmHistoryKey";
// The page an intercepted entry was opened from; Back and Forward intercept only from it.
const FARM_INTERCEPT_FROM_KEY = "__farmInterceptFrom";
const IDLE_NAVIGATION_STATE = {
  state: "idle",
  pending: false,
  from: null,
  to: null,
  action: null,
  startedAt: null,
};

/*farm-router-start*/
function createNavigationLocation(url) {
  return {
    href: url.href,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
  };
}

function scrollElementStorageKey(scrollKey, key) {
  return "farm-scroll-" + scrollKey + ":" + key;
}

// An interceptFrom of null clears the entry's interception origin; undefined keeps it.
function createHistoryState(path, pageState, currentState, interceptFrom) {
  const base = currentState && typeof currentState === "object" ? { ...currentState } : {};
  const nextState = {
    ...base,
    path,
    [FARM_PAGE_STATE_KEY]: pageState,
  };
  if (interceptFrom === null) delete nextState[FARM_INTERCEPT_FROM_KEY];
  else if (interceptFrom) nextState[FARM_INTERCEPT_FROM_KEY] = interceptFrom;
  return nextState;
}

async function fetchFarmNavigationDocument(url, headers, recover = true, signal) {
  const deploymentId = window.__FARM_DEPLOYMENT_ID__;
  const requestHeaders = createFarmDeploymentRequestHeaders(deploymentId, headers);
  const response = await (${
    earlyNavigation ? "(recover && takeFarmEarlyNavigation(url, requestHeaders, signal)) || " : ""
  }fetch(url, {
    headers: requestHeaders,
    signal,
    redirect: "manual",
  }));
  // Let a document navigation follow redirects, including cross-origin chains
  // and fragment inheritance. Never cache/swap their HTML under the source URL.
  if (response.type === "opaqueredirect" || response.redirected) {
    const error = new Error("Farm navigation requires a document redirect");
    error.name = "FarmNavigationRedirect";
    throw error;
  }
  if (isFarmDeploymentMismatchResponse(response, deploymentId)) {
    const error = createFarmDeploymentMismatchError(response, deploymentId || "unknown");
    window.dispatchEvent(new CustomEvent("farm:deployment-mismatch", { detail: error }));
    if (recover) window.location.assign(url);
    throw error;
  }
  // Only an HTML page can be swapped in. A feed, JSON, file, or other API
  // response belongs to the browser, so it takes the redirect path: a document
  // navigation that is never cached or reported as a failed navigation.
  const contentType = (response.headers.get("Content-Type") || "").toLowerCase();
  if (response.ok && !contentType.includes("text/html")) {
    response.body?.cancel().catch(() => {});
    const error = new Error("Farm navigation requires a document load");
    error.name = "FarmNavigationRedirect";
    throw error;
  }
  return response;
}

${streamNavigations ? `${FARM_NAVIGATION_STREAM_READER_SOURCE}\n\n${FARM_SHARED_NAVIGATION_STREAM_SOURCE}` : ""}
${earlyNavigation ? FARM_EARLY_NAVIGATION_SOURCE : ""}

function clearFarmPrefetchCacheOnDeploymentMismatch(router, error) {
  if (error?.name === "FarmDeploymentMismatchError") {
    router.clearCache();
  }
}

function readHistoryIndex(state) {
  if (!state || typeof state !== "object") return null;
  const value = state[FARM_HISTORY_INDEX_KEY];
  return Number.isSafeInteger(value) ? value : null;
}

function readHistoryKey(state) {
  if (!state || typeof state !== "object") return null;
  const value = state[FARM_HISTORY_KEY];
  return typeof value === "string" && value.length > 0 && value.length <= 64 ? value : null;
}

// The time keeps keys unique across the reloads and documents that share a tab's sessionStorage.
function createHistoryKey() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

// Scroll positions are saved per history entry, so the same URL twice in history keeps two
// positions. An entry Farm did not write has no key and falls back to its path.
function historyScrollKey(state, path) {
  return readHistoryKey(state) || path;
}

// The URL a navigated page names as canonical (search.stripDefaults, search.temporary). A loaded
// document applies it from its bootstrap script, which a navigation never runs, so a navigation
// reads it from the same props and writes that URL to history. The fragment stays the link's.
function resolveFarmCanonicalNavigationURL(html, url) {
  const prefix = "window.__FARM_PROPS__=";
  const separator = ";window.__FARM_INTEGRATION_API_MANIFEST__=";
  const start = typeof html === "string" ? html.indexOf(prefix) : -1;
  if (start === -1 || html.indexOf('"__farmCanonicalPath":', start) === -1) return url;
  for (
    let end = html.indexOf(separator, start + prefix.length);
    end !== -1;
    end = html.indexOf(separator, end + 1)
  ) {
    let canonicalPath;
    try {
      canonicalPath = JSON.parse(html.slice(start + prefix.length, end)).__farmCanonicalPath;
    } catch {
      // The separator was inside a string value; try the next one.
      continue;
    }
    if (typeof canonicalPath !== "string" || !canonicalPath.startsWith("/")) return url;
    const canonical = new URL(canonicalPath, url);
    if (canonical.origin !== url.origin) return url;
    canonical.hash = url.hash;
    return canonical;
  }
  return url;
}

/*farm-router-end*/
`.trim();
}

/**
 * The production client's route table (client-route-table.ts). It loads as its own chunk on the
 * first navigation or prefetch, so the entry every page boots with does not grow with the routes
 * (it keeps a loader per page that hydrates as a whole). A document names the entries its page
 * boots with
 * (`window.__FARM_CLIENT_ROUTES__`), which the server finds for its URL with the same matcher;
 * without them, or for another URL (a rewrite), hydration waits for the table.
 *
 * `table: false` (no client routes) keeps an empty table and never loads one. `streamNavigations`
 * (islands mode) loads the table with the lazy router instead of beside a navigation's page.
 */
export function generateFarmClientRouteTableRuntime(options: {
  table: boolean;
  docs: boolean;
  streamNavigations?: boolean;
  /**
   * Islands mode's web client: the matcher loads with the table (generateFarmClientRouteTableModule)
   * instead of with the entry. Until then the entry matches only the document's own path, whose
   * route, params and layouts the document names (getFarmClientBootRoutes).
   */
  lazyMatcher?: boolean;
  /** Whether the client entry registers any client route slots that use `matchFarmRoute`. */
  routeSlots?: boolean;
}): string {
  // A navigation that waits for the table fetches its page meanwhile, as a prefetch it then
  // reads. A navigation that streams would lose its stream to a prefetch, which reads the whole
  // page; islands mode, where navigations stream, loads the table with the router instead.
  const shared = `const farmPrefetchWhileRouteTableLoads = ${!options.streamNavigations};

// Keep listening until a link the click handler can take needs the table or router.
function onFarmLinkIntent(events, warm) {
  function intent({ target }) {
    if (!target.closest || !getFarmRoutedHref(target.closest("a"))) return;
    for (const type of events) document.removeEventListener(type, intent, true);
    warm();
    return true;
  }
  for (const type of events) document.addEventListener(type, intent, { capture: true, passive: true });
  return intent;
}`;
  if (!options.table) {
    return `${shared}
const clientRoutes = [];
const clientRouteMatcher = createFarmRouter([]);
const clientPageRouteMatcher = clientRouteMatcher;
function loadFarmClientRouteTable() { return null; }
function prefetchFarmClientRouteTable() {}
const farmClientRoutesBoot = null;`;
  }
  const lazy = options.lazyMatcher === true;
  const toClientRoute = `function(route) {
    const load = typeof route.loader === "number" ? farmClientRouteLoaders[route.loader] : undefined;
    return { ...route, navigation: "html-fragment", load: load || null };
  }`;
  return `${shared}
let clientRoutes = [];
${
  lazy
    ? `// The matcher, which loads with the table. Until then the entry matches only the document's own
// path (readFarmClientBootRoute).
let createFarmRouter = null;
let isFarmRouteActive = null;${options.routeSlots !== false ? "\nlet matchFarmRoute = null;" : ""}
let clientRouteMatcher = null;
let clientPageRouteMatcher = null;
let farmClientBootRoute = null;`
    : `let clientRouteMatcher = createFarmRouter([]);
let clientPageRouteMatcher = clientRouteMatcher;`
}
let farmClientRouteTableLoad = null;
let farmClientRouteTableLoaded = false;

function setFarmClientRoutes(routes) {
  clientRoutes = routes.map(${lazy ? "toFarmClientRoute" : toClientRoute});
  clientRouteMatcher = createFarmRouter(clientRoutes.map(function(route) {
    return { path: route.pattern, meta: route };
  }));
  clientPageRouteMatcher = ${
    options.docs
      ? `createFarmRouter(clientRoutes.filter(function(route) {
    return !route.docs;
  }).map(function(route) {
    return { path: route.pattern, meta: route };
  }))`
      : "clientRouteMatcher"
  };
}
${
  lazy
    ? `
function toFarmClientRoute(route) {
  const load = typeof route.loader === "number" ? farmClientRouteLoaders[route.loader] : undefined;
  return { ...route, navigation: "html-fragment", load: load || null };
}

// The document's own route, which it names with its params and layouts, until the table loads. A
// match for another path waits for the table: the router loads it before it matches.
function readFarmClientBootRoute(path) {
  if (farmClientBootRoute && farmClientBootRoute.path === path) return farmClientBootRoute;
  throw new Error("[Farm.js] " + path + " cannot be matched before the client route table loads.");
}
`
    : ""
}
// Null once the whole table is in place, else a promise that settles when it is.
function loadFarmClientRouteTable() {
  if (farmClientRouteTableLoaded) return null;
  return farmClientRouteTableLoad || (farmClientRouteTableLoad = import("./${FARM_CLIENT_ROUTE_TABLE_MODULE}").then(function(module) {
${
  lazy
    ? `    createFarmRouter = module.createFarmRouter;
    isFarmRouteActive = module.isFarmRouteActive;${options.routeSlots !== false ? "\n    matchFarmRoute = module.matchFarmRoute;" : ""}
`
    : ""
}    setFarmClientRoutes(module.default);
    farmClientRouteTableLoaded = true;
  }, function(error) {
    farmClientRouteTableLoad = null;
    throw error;
  }));
}

// A navigation to come (a prefetch, the lazy router) warms the table; that navigation handles a failure.
function prefetchFarmClientRouteTable() {
  const table = loadFarmClientRouteTable();
  if (table) table.catch(function() {});${
    lazy
      ? "\n  // For a prefetch, which needs the matcher to ask for another page.\n  return table;"
      : ""
  }
}

const farmClientRoutesBoot = (function() {
  const boot = window.__FARM_CLIENT_ROUTES__;
  if (boot && Array.isArray(boot.routes) && boot.path === getFarmRoutePathname(window.location.pathname)${
    lazy ? " &&\n      boot.params && Array.isArray(boot.layouts)" : ""
  }) {
${
  lazy
    ? `    clientRoutes = boot.routes.map(toFarmClientRoute);
    farmClientBootRoute = boot;`
    : "    setFarmClientRoutes(boot.routes);"
}
    return null;
  }
  return loadFarmClientRouteTable().catch(function(error) {
    console.warn("[Farm.js] Could not load the client route table; the page was left as the server rendered it.", error);
  });
})();

// A plain <a> has no prefetch, unlike Link: a pointer or focus reaching one warms the table its
// navigation will read.
onFarmLinkIntent(["pointerover", "pointerdown", "focusin", "touchstart"], prefetchFarmClientRouteTable);`;
}

/** The fields of a client layout (`layoutRoutes`) that selectFarmClientLayouts reads. */
export interface FarmClientLayoutMatch extends FarmClientLayoutScope {
  pattern: string;
}

export function getFarmClientLayoutMatch(pattern: string): FarmClientLayoutMatch {
  return { pattern, ...getFarmClientLayoutScope(pattern) };
}

/**
 * Which of the client's layouts apply at a route path, in table order: each whose URL pattern
 * covers the path, and a layout in a route group or a dynamic folder only for the pages inside it
 * (`readDirectory`, read once and only for such a layout). The client entry selects with it, and
 * in islands mode the server too, for the layouts a document names (getFarmClientBootRoutes).
 * `dynamic` when a layout sits in a dynamic folder.
 */
export function generateFarmClientLayoutSelectionSource(options: { dynamic: boolean }): string {
  return `${generateFarmLayoutScopeSource(options)}

function selectFarmClientLayouts(layouts, routePathname, readDirectory) {
  const normalizedPath = routePathname.replace(/\\/$/, '') || '/';
  let directory;
  return layouts.filter(function(layout) {
    // Route groups add no URL segment: match the layout's URL, then keep a layout in a
    // group or a dynamic folder to the pages inside it.
    const urlPattern = layout.urlPattern || layout.pattern;
    if (urlPattern !== '/' && !isFarmRouteActive(urlPattern, normalizedPath, { exact: false })) return false;
    if (!layout.groupScope${options.dynamic ? " && !layout.dynamicScope" : ""}) return true;
    if (directory === undefined) directory = readDirectory();
    return isInFarmLayoutScope(layout, directory);
  });
}`;
}

/**
 * The client entry's route matching: `matchRoute`, and the layouts (`layoutRoutes`) that apply at
 * a path. With `lazyMatcher` (generateFarmClientRouteTableRuntime), both answer for the document's
 * own path from what it names until the table and its matcher load.
 */
export function generateFarmClientRouteMatchSource(options: {
  lazyMatcher?: boolean;
  /** Whether a layout sits in a dynamic folder (generateFarmClientLayoutSelectionSource). */
  dynamicLayouts: boolean;
  /** Whether an error or not-found page runs something in the browser (client/status-page.ts). */
  statusPages?: boolean;
  /** Whether an error page can take the place of one that fails in the browser. */
  errorPages?: boolean;
}): string {
  const select = (list: string) =>
    `selectFarmClientLayouts(${list}, path, function() { return getFarmPageDirectory(pathname); })`;
  return `${generateFarmClientLayoutSelectionSource({ dynamic: options.dynamicLayouts })}
${
  options.lazyMatcher
    ? `
// The document's own layouts, which it names, until the table loads (readFarmClientBootRoute).
function readFarmClientBootLayouts(path) {
  const names = readFarmClientBootRoute(path).layouts;
  return layoutRoutes.filter(function(layout) { return names.includes(layout.pattern); });
}
`
    : ""
}${
    options.statusPages
      ? `
// The error or not-found page on screen, whose document names its route and layouts: its URL
// matches another page, or none. Set with the props of each document the browser shows.
let farmStatusRoute = null;
function setFarmStatusRoute(props, pathname) {
  farmStatusRoute = readFarmStatusRoute(props, getFarmRoutePathname(pathname), farmStatusPageLoaders);
}
setFarmStatusRoute(window.__FARM_PROPS__, window.location.pathname);
`
      : ""
  }
// Get applicable layouts for a pathname (sorted by depth, root first)
function getApplicableLayouts(pathname) {
  const path = getFarmRoutePathname(pathname);
  const applicable = ${
    options.statusPages
      ? `farmStatusRoute && farmStatusRoute.path === path
    ? layoutRoutes.filter(function(layout) { return farmStatusRoute.layouts.includes(layout.pattern); })
    : `
      : ""
  }${
    options.lazyMatcher
      ? `clientRouteMatcher
    ? ${select("layoutRoutes")}
    : readFarmClientBootLayouts(path)`
      : select("layoutRoutes")
  };

  // Sort by depth (root first)
  applicable.sort(function(a, b) {
    const depthA = a.pattern.split('/').filter(Boolean).length;
    const depthB = b.pattern.split('/').filter(Boolean).length;
    return depthA - depthB;
  });

  return applicable;
}
${
  options.errorPages
    ? `
// The error pages that apply at a pathname, for a page that fails in the browser. An error or
// not-found page on screen has none: it is what a failed page shows.
function getApplicableErrorPages(pathname) {
  const path = getFarmRoutePathname(pathname);
  if (farmStatusRoute && farmStatusRoute.path === path) return [];
  return ${
    options.lazyMatcher
      ? `clientRouteMatcher
    ? ${select("farmClientErrorPages")}
    : farmClientErrorPages.filter(function(page) {
      return (readFarmClientBootRoute(path).errors || []).includes(page.pattern);
    })`
      : select("farmClientErrorPages")
  };
}
`
    : ""
}
function hasHydratableLayout(pathname) {
  return getApplicableLayouts(pathname).some(function(layout) {
    return layout.shouldHydrate === true;
  });
}

// Match pathname to client route
function matchRoute(pathname) {
  const path = getFarmRoutePathname(pathname);
${options.statusPages ? "  if (farmStatusRoute && farmStatusRoute.path === path) return farmStatusRoute;\n" : ""}${
    options.lazyMatcher
      ? `  if (!clientRouteMatcher) {
    // Without the document's route either (the table did not load), nothing matches, as with no table.
    if (!farmClientBootRoute) return null;
    const boot = readFarmClientBootRoute(path);
    return clientRoutes.length > 0 && !clientRoutes[0].serverOnly
      ? { route: clientRoutes[0], params: boot.params }
      : null;
  }
`
      : ""
  }  const matched = clientRouteMatcher.match(path);
  return matched && !matched.route.meta.serverOnly
    ? { route: matched.route.meta, params: matched.params }
    : null;
}`;
}

/**
 * The server half of the client route table runtime: `getFarmClientBootRoutes(routePathname)`
 * names the entries a document's page boots with, those the client's `matchRoute` and
 * `getFarmPageDirectory` read for that path, found with the same matcher over the same table.
 * `tableSource` is a JavaScript string expression holding the table as JSON. With the client's
 * `layouts` (islands mode), it names the route's params and the layouts that apply too, selected as
 * the client selects them, so the client entry boots without the matcher (`lazyMatcher`).
 * `getFarmClientStatusBootRoutes(routePathname)` names none for a status document.
 */
export function generateFarmClientBootRoutesServerSource(
  tableSource: string,
  layouts?: readonly FarmClientLayoutMatch[],
  /** The error pages a page that fails in the browser can show, which a document names too. */
  errorPages: readonly FarmClientLayoutMatch[] = [],
): string {
  return `// The client route table (client-route-table.ts), filled in from the client build. The client
// loads it on its first navigation; a document names the entries its page boots with, found
// with the client's own matcher, so its page hydrates without the table.
const farmClientRouteTable = (() => {
  try {
    const table = JSON.parse(${tableSource});
    if (!Array.isArray(table) || table.length === 0) return null;
    const toRoute = function(route) { return { path: route.pattern, meta: route }; };
    const routes = createFarmRouter(table.map(toRoute));
    return {
      routes: routes,
      pages: table.some(function(route) { return route.docs; })
        ? createFarmRouter(table.filter(function(route) { return !route.docs; }).map(toRoute))
        : routes,
    };
  } catch {
    return null;
  }
})();
${
  layouts
    ? `
// The client's layouts (layoutRoutes in the client entry), of which a document names those that
// apply at its path.
const farmClientLayoutTable = ${JSON.stringify(layouts)};${
        errorPages.length > 0
          ? `\n// Its error pages, named the same way.\nconst farmClientErrorPageTable = ${JSON.stringify(errorPages)};`
          : ""
      }
${generateFarmClientLayoutSelectionSource({ dynamic: [...layouts, ...errorPages].some((entry) => entry.dynamicScope) })}

// The layouts that apply at a route path, with the page directory the client's
// getFarmPageDirectory reads from the route matched there.
function getFarmClientBootLayouts(routePathname, matched, page${errorPages.length > 0 ? ", table = farmClientLayoutTable" : ""}) {
  const directory = !matched
    ? null
    : matched.route.meta.docs && !matched.route.meta.directory
      ? page ? page.route.meta.directory || page.route.meta.pattern : null
      : matched.route.meta.directory || matched.route.meta.pattern;
  return selectFarmClientLayouts(${errorPages.length > 0 ? "table" : "farmClientLayoutTable"}, routePathname, function() { return directory; })
    .map(function(layout) { return layout.pattern; });
}
`
    : ""
}
// The entries the client's matchRoute and getFarmPageDirectory read for this route path.
function getFarmClientBootRoutes(routePathname) {
  if (!farmClientRouteTable || typeof routePathname !== "string") return undefined;
  const routes = [];
  const matched = farmClientRouteTable.routes.match(routePathname);
  const page = matched && matched.route.meta.docs ? farmClientRouteTable.pages.match(routePathname) : null;
  if (matched) {
    routes.push(matched.route.meta);
    if (page) routes.push(page.route.meta);
  }
  return { path: routePathname, routes: routes${
    layouts
      ? ", params: matched ? matched.params : {}, layouts: getFarmClientBootLayouts(routePathname, matched, page)"
      : ""
  }${
    layouts && errorPages.length > 0
      ? ", errors: getFarmClientBootLayouts(routePathname, matched, page, farmClientErrorPageTable)"
      : ""
  } };
}

// A status document's: no route matches at its path.
function getFarmClientStatusBootRoutes(routePathname) {
  return { path: routePathname, routes: []${
    layouts ? ", params: {}, layouts: getFarmClientBootLayouts(routePathname, null, null)" : ""
  } };
}`;
}

/**
 * The production client's page directory, which decides route-group layouts. A docs route takes
 * the directory of the app page at its path, as the server's layouts do: the page whose place it
 * took (resolveFarmDocsClientRoutes), else a less specific one.
 */
export function generateClientPageDirectorySource(): string {
  return `function getFarmPageDirectory(pathname) {
  const path = getFarmRoutePathname(pathname);
  let matched = clientRouteMatcher.match(path);
  if (matched && matched.route.meta.docs) {
    if (matched.route.meta.directory) return matched.route.meta.directory;
    matched = clientPageRouteMatcher.match(path);
  }
  return matched ? matched.route.meta.directory || matched.route.meta.pattern : null;
}`;
}

/**
 * Path matcher emitted into the production runtime. Extracted so tests can
 * assert the emitted source decodes segments through the guarded helper;
 * a bare decodeURIComponent here throws URIError on malformed
 * percent-encoding out of route matching in deployed apps (#502).
 */
export function generateRuntimePathMatcherSource(): string {
  return `
function normalizeRuntimePath(pathname) {
  if (!pathname || pathname === "/") return "/";
  return pathname.endsWith("/") ? pathname.replace(/\\/+$/, "") : pathname;
}

function splitRuntimePath(pathname) {
  return normalizeRuntimePath(pathname).split("/").filter(Boolean);
}

function decodeRouteSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    // Request paths are not guaranteed to be validly percent-encoded; a
    // malformed segment must not throw out of route matching.
    return segment;
  }
}

const farmCatchAllParamSegments = Symbol("farm.catch-all-param-segments");

function prepareRuntimePageSegments(segments) {
  const prepared = [];
  for (const segment of segments) {
    // Only fixed-length patterns use this path. Leave all wildcard/catch-all
    // forms (including ambiguous spellings) to the complete backtracking matcher.
    if (
      segment.includes("*") ||
      /^:[^/*+]+\\+[^:*+]*$/.test(segment) ||
      segment.startsWith("[...") ||
      segment.startsWith("[[...")
    ) {
      return null;
    }
    const dynamic = segment.match(/^\\[(.+)\\]$/) || segment.match(/^:([^/]+)$/);
    prepared.push({ literal: segment, param: dynamic ? dynamic[1] : null });
  }
  return prepared;
}

function matchPreparedRuntimePageSegments(prepared, pathnameSegments) {
  if (prepared.length !== pathnameSegments.length) return null;
  const params = {};
  for (let i = 0; i < prepared.length; i++) {
    const segment = prepared[i];
    if (segment.param !== null) params[segment.param] = pathnameSegments[i];
    else if (segment.literal !== pathnameSegments[i]) return null;
  }
  Object.defineProperty(params, farmCatchAllParamSegments, { value: {} });
  return params;
}

function matchRuntimePathPattern(pattern, pathname) {
  const patternSegments = splitRuntimePath(pattern);
  const pathnameSegments = splitRuntimePath(pathname).map(decodeRouteSegment);
  return matchRuntimePathSegments(patternSegments, pathnameSegments);
}

function matchRuntimePathSegments(patternSegments, pathnameSegments) {
  const failedStates = new Set();

  function matchFrom(patternIndex, pathIndex, params, catchAllParamSegments) {
    const stateKey = patternIndex + ":" + pathIndex;
    if (failedStates.has(stateKey)) return null;
    const matched = matchFromUncached(patternIndex, pathIndex, params, catchAllParamSegments);
    if (!matched) failedStates.add(stateKey);
    return matched;
  }

  function matchFromUncached(patternIndex, pathIndex, params, catchAllParamSegments) {
    while (patternIndex < patternSegments.length) {
      const segment = patternSegments[patternIndex];
      const optionalCatchAll = segment.match(/^\\[\\[\\.\\.\\.(.+)\\]\\]$/);
      const catchAll = segment.match(/^\\[\\.\\.\\.(.+)\\]$/);
      const dynamic = segment.match(/^\\[(.+)\\]$/);
      // \`:name+\` is the required form of \`:name*\`: one or more segments.
      const namedPlus = segment.match(/^:([^/*+]+)\\+([^:*+]+)?$/);
      const namedCatchAll = segment.match(/^:([^/]+)\\*([^:*]+)?$/) || namedPlus;
      const namedDynamic = segment.match(/^:([^/]+)$/);
      const starCatchAll = segment.match(/^\\*([^?]+)(\\?)?$/);
      const wildcard = segment === "*";

      if (optionalCatchAll || catchAll || namedCatchAll || starCatchAll || wildcard) {
        const name = wildcard
          ? "wildcard"
          : (optionalCatchAll || catchAll || namedCatchAll || starCatchAll)[1];
        const required = !!(
          catchAll ||
          (starCatchAll && !starCatchAll[2]) ||
          namedPlus
        );

        const suffix = namedCatchAll?.[2];
        const terminal = patternIndex === patternSegments.length - 1;
        if (terminal && !suffix) {
          const remainingSegments = pathnameSegments.slice(pathIndex);
          const remaining = remainingSegments.join("/");
          if (!remaining && required) return null;
          params[name] = remaining;
          catchAllParamSegments[name] = remainingSegments;
          pathIndex = pathnameSegments.length;
          patternIndex += 1;
          continue;
        }

        const maxConsume = pathnameSegments.length - pathIndex;
        const minConsume = terminal ? maxConsume : required ? 1 : 0;
        for (let consume = maxConsume; consume >= minConsume; consume--) {
          // A literal suffix belongs to the final consumed segment, never to the
          // preceding path. Test it before backtracking into the rest of the rule.
          const end = pathIndex + consume;
          if (suffix && (!consume || !pathnameSegments[end - 1].endsWith(suffix))) continue;
          // A required catch-all before a suffix still needs a stem: /files/.json
          // leaves nothing for /files/:p+.json to capture.
          if (suffix && required && consume === 1 && pathnameSegments[pathIndex] === suffix) {
            continue;
          }
          const trialParams = Object.assign({}, params);
          const trialCatchAll = Object.assign({}, catchAllParamSegments);
          // Downstream matching only needs path indexes. Defer constructing the
          // catch-all value until a split actually matches; otherwise a long
          // failing path repeatedly slices, decodes, and joins the same prefix.
          trialParams[name] = "";
          const matched = matchFrom(
            patternIndex + 1,
            end,
            trialParams,
            trialCatchAll,
          );
          if (matched) {
            const consumedSegments = pathnameSegments.slice(pathIndex, end);
            if (suffix) {
              const stem = consumedSegments.pop().slice(0, -suffix.length);
              if (stem) consumedSegments.push(stem);
            }
            matched[name] = consumedSegments.join("/");
            matched[farmCatchAllParamSegments][name] = consumedSegments;
            return matched;
          }
        }
        return null;
      }

      const pathnameSegment = pathnameSegments[pathIndex];
      if (pathnameSegment === undefined) return null;

      if (dynamic || namedDynamic) {
        // Segments were already decoded once at entry; decoding again here
        // turns a literal "%2541BC" request into "ABC" and diverges from dev.
        params[(dynamic || namedDynamic)[1]] = pathnameSegment;
        pathIndex += 1;
        patternIndex += 1;
        continue;
      }

      if (segment !== pathnameSegment) return null;
      pathIndex += 1;
      patternIndex += 1;
    }

    if (pathIndex !== pathnameSegments.length) return null;
    Object.defineProperty(params, farmCatchAllParamSegments, {
      value: catchAllParamSegments,
    });
    return params;
  }

  return matchFrom(0, 0, {}, {});
}
`.trim();
}

export function generateConfiguredRouteMatchersSource(hasI18nRuntime: boolean): string {
  // Redirect and rewrite tables are immutable build output, so their sources are
  // split and prepared once, like preparedHeaderRoutes. Only literal sources
  // use the exact index. Table order still decides the first match.
  // Depends on generateRuntimePathMatcherSource() and
  // generateRedirectInterpolationSource().
  return `
function prepareConfiguredRouteSources(routes) {
  // For small tables, comparing the prepared segments costs less than making
  // a key on every request (benchmarks/configured-routes).
  const exact = routes.length >= 32 ? new Map() : null;
  const patterns = [];
  for (const route of routes) {
    const segments = splitRuntimePath(route.source);
    if (exact && !/[\\[*:]/.test(route.source)) {
      // Compare the source as written against decoded segments. An escaped slash
      // inside a request segment must never become a segment boundary.
      const key = JSON.stringify(segments);
      if (!exact.has(key)) exact.set(key, { route, before: patterns.length });
    } else {
      patterns.push({ route, segments, prepared: prepareRuntimePageSegments(segments) });
    }
  }
  return { exact, patterns };
}

const preparedRedirectRoutes = prepareConfiguredRouteSources(redirectRoutes);
const preparedRewriteRoutes = prepareConfiguredRouteSources(configuredRewriteRoutes);

// A request that misses every redirect then scans the rewrites with the same
// pathname; keyed by that string, the decoded segments are reused, not redone.
let lastConfiguredRoutePathname;
let lastConfiguredRoutePathSegments;

function decodeConfiguredRoutePath(pathname) {
  if (pathname !== lastConfiguredRoutePathname || !lastConfiguredRoutePathSegments) {
    lastConfiguredRoutePathSegments = splitRuntimePath(pathname).map(decodeRouteSegment);
    lastConfiguredRoutePathname = pathname;
  }
  return lastConfiguredRoutePathSegments;
}

function matchConfiguredRouteSources({ exact, patterns }, pathname) {
  if (!exact && patterns.length === 0) return null;
  const pathnameSegments = decodeConfiguredRoutePath(pathname);
  const literal = exact?.size ? exact.get(JSON.stringify(pathnameSegments)) : undefined;
  // A literal wins only once all patterns declared before it have missed.
  const limit = literal ? literal.before : patterns.length;
  for (let i = 0; i < limit; i++) {
    const entry = patterns[i];
    const params = entry.prepared
      ? matchPreparedRuntimePageSegments(entry.prepared, pathnameSegments)
      : matchRuntimePathSegments(entry.segments, pathnameSegments);
    if (params) return { route: entry.route, params };
  }
  return literal ? { route: literal.route, params: {} } : null;
}

function matchRedirectRoute(pathname, locale, search) {
  const match = matchConfiguredRouteSources(preparedRedirectRoutes, pathname);
  if (!match) return null;
  const redirect = match.route;
  const destination = interpolateRedirectDestination(redirect.destination, match.params);
  // Sources match the app-relative path, so an internal destination is app-relative
  // too: send the browser to it inside the basePath, as a localized one already is.
  const localizedDestination =
    ${
      hasI18nRuntime
        ? `locale && destination.startsWith("/") && !destination.startsWith("//")
      ? localizeFarmHref(destination, locale, farmI18nConfig)
      : applyFarmBasePath(destination)`
        : "applyFarmBasePath(destination)"
    };
  return {
    destination: appendFarmRedirectQuery(localizedDestination, search),
    statusCode: redirect.statusCode ?? (redirect.permanent ? 308 : 307),
  };
}

function matchRewriteRoute(pathname, locale) {
  const match = matchConfiguredRouteSources(preparedRewriteRoutes, pathname);
  if (!match) return null;
  const destination = interpolateRedirectDestination(match.route.destination, match.params);
  return ${
    hasI18nRuntime
      ? `locale && destination.startsWith("/") && !destination.startsWith("//")
    ? localizeFarmHref(destination, locale, farmI18nConfig)
    : destination`
      : "destination"
  };
}
`.trim();
}

export function generateRedirectInterpolationSource(): string {
  // Interpolates redirect/rewrite destinations from the params produced by
  // matchRuntimePathPattern. Must stay in parity with the development path in
  // packages/farm/src/plugins/route-pattern.ts: named captures (:name, [name],
  // catch-alls), a positional * for the wildcard param, and numbered captures
  // ($1-based, in pattern order). Depends on farmCatchAllParamSegments from
  // generateRuntimePathMatcherSource(), so emit that source alongside this one.
  return `
function encodeRuntimePathSegment(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    function(character) {
      return "%" + character.charCodeAt(0).toString(16).toUpperCase();
    },
  );
}

function interpolateRedirectDestination(destination, params) {
  const catchAllParamSegments = params[farmCatchAllParamSegments] || {};
  const encodedParams = new Map();
  const orderedCaptures = [];
  for (const [key, value] of Object.entries(params)) {
    const segments = catchAllParamSegments[key];
    const encodedValue = Array.isArray(segments)
      ? segments.map(encodeRuntimePathSegment).join("/")
      : encodeRuntimePathSegment(value);
    encodedParams.set(key, encodedValue);
    orderedCaptures.push(encodedValue);
  }
  // One pass that reads each reference whole, as the development path does: ":id" never
  // consumes the start of ":idx", an unknown ":name" stays as written, and an injected value is
  // never read again. An out-of-range "$n" resolves to "", matching the development path.
  return destination.replace(
    /\\[\\[\\.\\.\\.(\\w+)\\]\\]|\\[\\.\\.\\.(\\w+)\\]|\\[(\\w+)\\]|:([A-Za-z0-9_]+)([*+]?)|\\$(\\d+)|\\*/g,
    function(whole, optionalCatchAll, catchAll, bracket, name, star, group) {
      if (group !== undefined) {
        const captured = orderedCaptures[Number(group) - 1];
        return captured === undefined ? "" : captured;
      }
      const wildcard = encodedParams.has("wildcard") ? encodedParams.get("wildcard") : "*";
      const key = optionalCatchAll || catchAll || bracket || name;
      if (key === undefined) return wildcard;
      if (encodedParams.has(key)) return encodedParams.get(key);
      if (name === undefined) return whole;
      return ":" + name + (star ? wildcard : "");
    },
  );
}
`.trim();
}

export function generateUniversalRouterStateProperties(
  streamNavigations = false,
  islandValues = streamNavigations,
): string {
  return `
${
  streamNavigations
    ? `  // A streamed navigation swaps in the page's shell; its Suspense content follows flush by flush.
  navigationStream: null,
  streamingNavigation: null,
  // The rest of the page about to show: a later navigation's response has a stream of its own.
  takeNavigationStream: function(html) {
    const stream = this.navigationStream;
    this.navigationStream = null;
    if (stream && stream.html !== html) {
      stream.cancel();
      return null;
    }
    return stream;
  },
  followNavigationStream: function(stream, scroll) {
    if (!stream) return;
    this.streamingNavigation = stream;
    void followFarmNavigationStream(
      stream,
      document.getElementById("root") || document.body,
      () => this.streamingNavigation === stream,
      activateNavigationScripts,
      scroll && scroll.loaded,
    );
  },
  // The stream ends itself once nothing in the page waits for it.
  stopNavigationStream: function() {
    this.streamingNavigation = null;
  },
${
  islandValues
    ? `  // The request of a page under layouts that hydrate asks for all of it.
  settleNavigationPage: async function(html) { return html; },
`
    : `  // Under layouts that hydrate, only the root that renders them adds late content to a page. Without
  // that root, the page shows when it is whole.
  settleNavigationPage: async function(html, pathname) {
    const container = document.getElementById("root") || document.body;
    if (!hasHydratableLayout(pathname) || (reactRoot && reactRootContainer === container)) return html;
    return readWholeFarmNavigation(this.takeNavigationStream(html));
  },
  // Sends the request of a navigation that still waits for the route table, unless a prefetch has
  // the page. The navigation takes the response, and shows the page as it streams
  // (takeFarmEarlyNavigation).
  requestPage: function(url) {
    const { cacheKey } = this.prefetchRequest(url);
    if (this.readFreshPrefetch(cacheKey) !== undefined || this.pendingPrefetches.has(cacheKey)) return;
    window.__FARM_EARLY_NAVIGATION__?.controller.abort();
    const controller = new AbortController();
    const headers = createFarmDeploymentRequestHeaders(window.__FARM_DEPLOYMENT_ID__, {
      "Accept": "text/html",
      "F-Stream": "flush",
    });
    const response = fetch(url, { headers, signal: controller.signal, redirect: "manual" });
    // The navigation reports a failure.
    response.catch(function() {});
    window.__FARM_EARLY_NAVIGATION__ = {
      url, response, controller, headers: Object.fromEntries(headers), at: Date.now(),
    };
  },
`
}`
    : `  takeNavigationStream: function() { return null; },
  followNavigationStream: function() {},
  stopNavigationStream: function() {},
`
}  blockers: new Set(),
  unloadBlockers: new Map(),
  navigationListeners: new Set(),
  navigationState: IDLE_NAVIGATION_STATE,
  navigationSequence: 0,
  activeNavigation: null,
  shownNavigation: null,
  pendingPrefetches: new Map(),
  prefetchGeneration: 0,
  scrollElements: new Map(),
  // While Back or Forward loads its page, the entry's page is not the one on screen.
  awaitsTraversedPage: false,
  currentPath: window.location.pathname + window.location.search,
  currentHistoryIndex: null,
  currentHistoryState: null,

  observeForPrefetch: function(element) {
    if (!("IntersectionObserver" in window)) return;
    // The lazy router can still own the installed prefetch method after loading this router.
    this.viewportPrefetch ??= createFarmViewportPrefetch(
      (href) => prefetchFarmLink(window.__FARM_SPA_ROUTER__ || this, href)
    );
    this.viewportPrefetch.observe(element);
  },

  unobserveForPrefetch: function(element) {
    this.viewportPrefetch?.unobserve(element);
  },

  initializeHistory: function() {
    const existingIndex = readHistoryIndex(window.history.state);
    const existingKey = readHistoryKey(window.history.state);
    // A document load renders the page, so a reloaded entry that was opened as an
    // interception is a page now, and Back or Forward to it must not intercept.
    const intercepted = window.history.state?.[FARM_INTERCEPT_FROM_KEY] !== undefined;
    if (existingIndex != null && existingKey != null && !intercepted) {
      this.currentHistoryIndex = existingIndex;
      this.currentHistoryState = window.history.state;
      return;
    }
    try {
      const initialState = {
        ...(window.history.state && typeof window.history.state === "object"
          ? window.history.state
          : {}),
        [FARM_HISTORY_INDEX_KEY]: existingIndex != null ? existingIndex : 0,
        [FARM_HISTORY_KEY]: existingKey || createHistoryKey(),
      };
      delete initialState[FARM_INTERCEPT_FROM_KEY];
      window.history.replaceState(initialState, "", window.location.href);
      this.currentHistoryIndex = initialState[FARM_HISTORY_INDEX_KEY];
      this.currentHistoryState = initialState;
    } catch {
      this.currentHistoryIndex = existingIndex;
      this.currentHistoryState = existingIndex != null ? window.history.state : null;
    }
  },

  getNavigationState: function() {
    return this.navigationState;
  },

  subscribeNavigation: function(listener) {
    this.navigationListeners.add(listener);
    listener(this.navigationState);
    return () => this.navigationListeners.delete(listener);
  },

  addBlocker: function(blocker, shouldBlockUnload) {
    this.blockers.add(blocker);
    this.unloadBlockers.set(blocker, shouldBlockUnload || (() => {
      const result = blocker({ from: this.currentPath, to: this.currentPath, action: "replace" });
      if (result && typeof result.then === "function") {
        result.catch(() => undefined);
        return true;
      }
      return result === true;
    }));
    return () => {
      this.blockers.delete(blocker);
      this.unloadBlockers.delete(blocker);
    };
  },

  shouldBlockNavigation: async function(context) {
    for (const blocker of this.blockers) {
      if (await blocker(context)) return true;
    }
    return false;
  },

  shouldBlockUnload: function() {
    for (const blocker of this.blockers) {
      try {
        if (this.unloadBlockers.get(blocker)?.()) return true;
      } catch {
        return true;
      }
    }
    return false;
  },

  handlePopState: function(event, shown) {
    if (document.documentElement.dataset.farmDocsRuntime === "true") return;
    if (shown) {
      this.currentPath = shown.path;
      this.currentHistoryState = shown.state;
    }
    keepFarmPageScroll(() => window.location.pathname + window.location.search !== this.currentPath);
    return this.navigate(window.location.href, {
      action: "pop",
      scroll: false,
      popState: event.state,
    });
  },

  revertBlockedPopState: function(from) {
    try {
      const previousState = this.currentHistoryState;
      const pageState = previousState && typeof previousState === "object"
        ? previousState[FARM_PAGE_STATE_KEY]
        : undefined;
      const restoredState = createHistoryState(from, pageState, previousState);
      if (this.currentHistoryIndex != null) {
        restoredState[FARM_HISTORY_INDEX_KEY] = this.currentHistoryIndex;
      }
      window.history.pushState(restoredState, "", from);
      this.currentHistoryState = restoredState;
    } catch {}
  },

  // A page goes on loading (its code, its late content) until another page takes its place. Another
  // navigation can be cancelled, or open a modal over it.
  showNavigation: function(navigation) {
    if (this.shownNavigation !== navigation) this.shownNavigation?.controller.abort("superseded");
    this.shownNavigation = navigation;
    this.awaitsTraversedPage = false;
    this.stopNavigationStream();
  },

  abortActiveNavigation: function() {
    if (this.activeNavigation === this.shownNavigation) return;
    this.activeNavigation?.controller.abort("superseded");
  },

  startNavigation: function(from, to, action) {
    this.abortActiveNavigation();
    this.navigationStream?.cancel();
    this.navigationStream = null;
    const navigation = {
      id: ++this.navigationSequence,
      controller: new AbortController(),
      clientNavigation: null,
    };
    this.activeNavigation = navigation;
    this.setNavigationState({
      state: "loading",
      pending: true,
      from,
      to: createNavigationLocation(to),
      action,
      startedAt: Date.now(),
    });
    return navigation;
  },

  isCurrentNavigation: function(navigation, clientNavigation) {
    if (this.shownNavigation === navigation) return !navigation.controller.signal.aborted;
    return this.activeNavigation?.id === navigation.id &&
      !navigation.controller.signal.aborted &&
      !clientNavigation?.signal.aborted;
  },

  // A prefetch made while a navigation swaps the page (an intent timer after the click, the
  // incoming page's links) would ask for it as the outgoing page shows it: its layouts, its React
  // root. It waits for the navigation to settle, and then skips the page it landed on.
  whenNavigationSettles: function() {
    return new Promise((resolve) => {
      const listener = (state) => {
        if (state.state !== "idle") return;
        this.navigationListeners.delete(listener);
        resolve();
      };
      this.navigationListeners.add(listener);
    });
  },

  finishNavigation: function(navigation) {
    if (this.shownNavigation === navigation) this.shownNavigation = null;
    if (this.activeNavigation?.id !== navigation.id) return;
    this.activeNavigation = null;
    this.awaitsTraversedPage = false;
    this.setNavigationState(IDLE_NAVIGATION_STATE);
  },

  cancelActiveNavigation: function() {
    if (!this.activeNavigation) return;
    farmClientRuntime.cancelNavigation(
      this.activeNavigation.clientNavigation || undefined,
      "superseded",
    );
    this.abortActiveNavigation();
    this.activeNavigation = null;
    this.setNavigationState(IDLE_NAVIGATION_STATE);
  },

  clearPrefetchedPath: function(url) {
    const interceptionPrefix = url + "\\nintercept:";
    const partialPrefix = url + "\\npartial:";
    const matches = function(key) {
      return key === url || key.startsWith(interceptionPrefix) || key.startsWith(partialPrefix);
    };
    for (const key of this.prefetchCache.keys()) {
      if (matches(key)) {
        this.prefetchCache.delete(key);
      }
    }
    for (const [key, pending] of this.pendingPrefetches) {
      if (matches(key)) {
        pending.valid = false;
        this.pendingPrefetches.delete(key);
      }
    }
  },

  clearCache: function() {
    this.prefetchGeneration++;
    this.prefetchCache.clear();
    for (const pending of this.pendingPrefetches.values()) pending.valid = false;
    this.pendingPrefetches.clear();
  },

  // Islands mode: a partial response (layouts kept, or only the page's payload) suits the page
  // that asked for it, so the cache keys it by what that page told the server.
  prefetchRequest: function(url, interceptFrom, layoutChain = true) {
    const base = interceptFrom ? url + "\\nintercept:" + interceptFrom : url;
    const partial = layoutChain && this.partialNavigationHeaders ? this.partialNavigationHeaders() : {};
    const identity = Object.keys(partial).length ? JSON.stringify(partial) : "";
    return { cacheKey: identity ? base + "\\npartial:" + identity : base, headers: partial };
  },

  fetchPrefetchedDocument: async function(url, interceptFrom, fresh, recover, signal, cacheResult = true, layoutChain = true) {
    signal?.throwIfAborted();
    const { cacheKey, headers: partialHeaders } = this.prefetchRequest(url, interceptFrom, layoutChain);
    if (fresh) this.clearPrefetchedPath(url);
    const cached = fresh ? undefined : this.readFreshPrefetch(cacheKey);
    if (cached !== undefined) return cached;
    const deploymentId = window.__FARM_DEPLOYMENT_ID__;
    const pending = this.pendingPrefetches.get(cacheKey);
    if (!fresh && pending && pending.deploymentId === deploymentId) {
      const cancellation = createClientCancellation(signal);
      try {
${
  streamNavigations
    ? `        // A navigation shows the page once its shell is there, and reads the rest with the prefetch.
        // From then on it is a streamed page like any other: what drops the prefetch keeps it out
        // of the cache.
        const html = await cancellation.run(() =>
          recover ? Promise.race([pending.promise, pending.shell]) : pending.promise);
        if (pending.valid && deploymentId === window.__FARM_DEPLOYMENT_ID__) {
          if (typeof html !== "function") return html;
          this.navigationStream = html();
          return this.navigationStream.html;
        }`
    : `        const html = await cancellation.run(() => pending.promise);
        if (pending.valid && deploymentId === window.__FARM_DEPLOYMENT_ID__) return html;`
}
      } catch (error) {
        if (signal?.aborted || !recover) throw error;
        if (error?.name === "FarmNavigationRedirect") throw error;
        if (error?.name === "FarmDeploymentMismatchError") {
          window.location.assign(url);
          throw error;
        }
        // A speculative failure must not poison a real navigation: retry it.
      } finally {
        cancellation.dispose();
      }
    }

    const generation = this.prefetchGeneration;
    // Only speculative requests have shared ownership. Ordinary navigations
    // keep their own abort signal and cannot cancel another caller's work.
    const record = recover ? null : { valid: true, deploymentId, promise: null };
    // A navigation streams when the router supports it: the page goes in as soon as its shell
    // arrives, and its Suspense content follows (takeNavigationStream). So does a prefetch, which
    // a navigation can take while it loads. A page
    // whose layouts hydrate, or one rendered in this page's React root, arrives whole (in the
    // default engine, the server knows which pages hydrate as a whole). So does a
    // refresh, which renders every layout again (no layout chain): like a transition, it keeps
    // the page on screen until the new one is ready, so the islands it keeps are all in it.
    const streamShell = ${
      streamNavigations
        ? `layoutChain && !interceptFrom${
            islandValues
              ? ` && !partialHeaders["F-Render"] &&
      !hasHydratableLayout(new URL(url, window.location.href).pathname)`
              : ""
          }`
        : "false"
    };
    const request = async () => {
      ${streamNavigations ? "const link = linkFarmNavigationRequest(signal);\n      " : ""}const response = await fetchFarmNavigationDocument(url, {
        "Accept": "text/html",
        ...(interceptFrom ? { "X-Farm-Intercept-From": interceptFrom } : {}),
        // Islands mode: the server leaves out island values this browser holds (the swap keeps
        // the ones only the page holds, keepFarmIslandValues), and the layouts it shows.
        ...getFarmIslandValueHeaders(${streamNavigations ? 'document.getElementById("root") || document.body' : ""}),
        ...partialHeaders,
        ...(streamShell ? { "F-Stream": "flush" } : {}),
      }, recover, ${streamNavigations ? "link.signal" : "signal"});
      if (!response.ok) throw new Error("Failed to fetch page: " + response.status);
      const store = (html) => {
        if (cacheResult && !signal?.aborted && generation === this.prefetchGeneration &&
            deploymentId === window.__FARM_DEPLOYMENT_ID__ && (!record || record.valid)) {
          this.storePrefetchedHtml(cacheKey, html);
        }
      };
${
  streamNavigations
    ? `      if (streamShell && response.body) {
        const streamed = await readFarmNavigationStream(response.body, response.headers.get("F-Flush"));
        if (!streamed.next) {
          store(streamed.shell);
          return streamed.shell;
        }
        if (record) {
          const open = shareFarmNavigationStream(streamed);
          record.showShell(open);
          const html = await readWholeFarmNavigation(open());
          store(html);
          return html;
        }
        this.navigationStream = {
          html: streamed.shell,
          next: streamed.next,
          cancel: streamed.cancel,
          release: link.release,
          store,
        };
        return streamed.shell;
      }
`
    : ""
}
      const html = await response.text();
      store(html);
      return html;
    };
    if (!record) return request();
${streamNavigations ? "    record.shell = new Promise((resolve) => { record.showShell = resolve; });\n" : ""}    record.promise = request().finally(() => {
      if (this.pendingPrefetches.get(cacheKey) === record) this.pendingPrefetches.delete(cacheKey);
    });
    this.pendingPrefetches.set(cacheKey, record);
    return record.promise;
  },

  // Cached documents go stale the moment a mutation lands, and a long-lived
  // tab prefetching on hover accumulates full HTML forever - so entries have
  // the same 30 second lifetime the development router uses, and the cache
  // keeps at most 25 documents, evicting the oldest first.
  readFreshPrefetch: function(cacheKey) {
    const entry = this.prefetchCache.get(cacheKey);
    if (!entry) return undefined;
    if (Date.now() - entry.at > 30000) {
      this.prefetchCache.delete(cacheKey);
      return undefined;
    }
    return entry.html;
  },
  storePrefetchedHtml: function(cacheKey, html) {
    this.prefetchCache.delete(cacheKey);
    this.prefetchCache.set(cacheKey, { html: html, at: Date.now() });
    while (this.prefetchCache.size > 25) {
      const oldest = this.prefetchCache.keys().next().value;
      if (oldest === undefined) break;
      this.prefetchCache.delete(oldest);
    }
  },

  setNavigationState: function(state) {
    this.navigationState = state;
    for (const listener of this.navigationListeners) listener(state);
  },

  pushState: function(state, href) {
    this.writePageState("push", state, href);
  },

  replaceState: function(state, href) {
    this.writePageState("replace", state, href);
  },

  writePageState: function(action, state, href) {
    const url = new URL(href || window.location.href, window.location.href);
    this.writeHistoryEntry(action, url.pathname + url.search + url.hash, state, url, "page-state");
  },

  writeURLSearch: function(action, href) {
    const url = new URL(href || window.location.href, window.location.href);
    const currentState = window.history.state;
    const pageState = currentState && typeof currentState === "object"
      ? currentState[FARM_PAGE_STATE_KEY]
      : undefined;
    this.writeHistoryEntry(
      action,
      url.pathname + url.search + url.hash,
      pageState,
      url,
      "url-search",
      false,
    );
    this.currentPath = url.pathname + url.search;
  },

  writeHistoryEntry: function(
    action,
    path,
    pageState,
    url,
    changeKind = "url-search",
    notify = true,
    interceptFrom,
  ) {
    if (action === "pop") return;
    const nextState = createHistoryState(path, pageState, window.history.state, interceptFrom);
    const nextIndex = this.currentHistoryIndex == null
      ? null
      : action === "replace"
        ? this.currentHistoryIndex
        : this.currentHistoryIndex + 1;
    if (nextIndex != null) nextState[FARM_HISTORY_INDEX_KEY] = nextIndex;
    // A push is a new entry; createHistoryState copied the current entry's key into it.
    nextState[FARM_HISTORY_KEY] =
      (action === "replace" && readHistoryKey(nextState)) || createHistoryKey();
    if (action === "replace") window.history.replaceState(nextState, "", url);
    else window.history.pushState(nextState, "", url);
    this.currentHistoryIndex = nextIndex;
    this.currentHistoryState = nextState;
    // Announce programmatic history writes without synthesizing popstate,
    // which the router reserves for real back/forward navigation.
    if (notify) {
      window.dispatchEvent(
        new CustomEvent("farm:historychange", { detail: { kind: changeKind } }),
      );
    }
  },

  registerScrollElement: function(key, element) {
    this.scrollElements.set(key, element);
    this.restoreScrollElement(
      historyScrollKey(this.currentHistoryState, window.location.pathname + window.location.search),
      key,
      element,
    );
    return () => {
      if (this.scrollElements.get(key) === element) this.scrollElements.delete(key);
    };
  },

  // Without a key, saves the entry on screen (the unload handler, which may run on a stand-in).
  saveScrollPosition: function(scrollKey) {
    if (scrollKey === undefined) {
      scrollKey = historyScrollKey(
        this.currentHistoryState,
        window.location.pathname + window.location.search,
      );
    }
    try {
      sessionStorage.setItem(
        "farm-scroll-" + scrollKey,
        JSON.stringify({ x: window.scrollX, y: window.scrollY }),
      );
      for (const [key, element] of this.scrollElements) {
        sessionStorage.setItem(
          scrollElementStorageKey(scrollKey, key),
          JSON.stringify({ x: element.scrollLeft, y: element.scrollTop }),
        );
      }
    } catch {}
  },

  // A page that is in the document scrolls at once, before it paints. Its registered elements do
  // so only then: one that its code adds is restored as it registers.
  restoreScrollPosition: function(scrollKey, stage) {
    try {
      const saved = sessionStorage.getItem("farm-scroll-" + scrollKey);
      if (saved) {
        const position = JSON.parse(saved);
        const scroll = () =>
          window.scrollTo({ left: position.x, top: position.y, behavior: "instant" });
        if (stage === "shown") scroll();
        else setTimeout(scroll, 0);
      }
      if (stage === "again") return;
      for (const [key, element] of this.scrollElements) {
        this.restoreScrollElement(scrollKey, key, element, stage);
      }
    } catch {}
  },

  restoreScrollElement: function(scrollKey, key, element, stage) {
    try {
      const saved = sessionStorage.getItem(scrollElementStorageKey(scrollKey, key));
      if (!saved) return;
      const position = JSON.parse(saved);
      const scroll = () => {
        element.scrollLeft = position.x;
        element.scrollTop = position.y;
      };
      if (stage === "shown") scroll();
      else setTimeout(scroll, 0);
    } catch {}
  },

  runViewTransition: async function(enabled, callback) {
    const startViewTransition = document.startViewTransition;
    if (!enabled || typeof startViewTransition !== "function") {
      await callback();
      return;
    }
    const transition = startViewTransition.call(document, () => callback());
    await transition.finished;
  },
`.trim();
}

/**
 * Islands mode's segment navigation on the production server (RFC 0003). A client navigation names
 * the layouts the browser shows, by key: the pattern with its params filled in, so a layout whose
 * params change renders again. The response leaves out the leading layouts the browser keeps.
 */
// Stands in for the router until the first navigation needs it. A page people read and leave
// never loads it. Hovering or focusing a Link starts the load, so a click rarely waits for it.
const FARM_LAZY_ROUTER_STUB = `let farmLoadedRouter = null;
let farmRouterLoading = null;
const farmRouterReady = [];
const farmRouterObserved = new Map();
// The page and history entry this document loaded with, shown until the router first navigates.
const farmDocumentEntry = {
  path: window.location.pathname + window.location.search,
  state: window.history.state,
};

function loadFarmRouter() {
  // The router's first navigation needs the route table: fetch both at once.
  if (farmRouterLoading) return farmRouterLoading;
  prefetchFarmClientRouteTable();
  return farmRouterLoading = import("./farm-client-router").then(module => {
    farmLoadedRouter = module.spaRouter;
    // The router module installs itself as the global; this object stays it, so a reference taken
    // before the router loaded, or a method wrapped on it, keeps working afterwards.
    window.__FARM_SPA_ROUTER__ = spaRouter;
    for (const ready of farmRouterReady.splice(0)) ready(farmLoadedRouter);
    farmRouterViewport?.disconnect();
    for (const [element, trigger] of farmRouterObserved) {
      if (getFarmPrefetchHref(element, trigger)) farmLoadedRouter.observeForPrefetch(element);
    }
    farmRouterObserved.clear();
    return farmLoadedRouter;
  }, error => {
    farmRouterLoading = null;
    throw error;
  });
}

let farmRouterViewport;
function warmFarmRouter() {
  void loadFarmRouter().catch(() => {});
}

function farmRouterCall(name, beforeLoad) {
  return (...args) => {
    if (farmLoadedRouter) return farmLoadedRouter[name](...args);
    if (beforeLoad) return beforeLoad(...args);
    return loadFarmRouter().then(router => router[name](...args));
  };
}

function farmRouterSubscribe(name, loadNow) {
  return farmRouterCall(name, (...args) => {
    let active = true;
    let cleanup;
    farmRouterReady.push(router => {
      if (active) cleanup = router[name](...args);
    });
    if (loadNow) warmFarmRouter();
    return () => {
      active = false;
      if (cleanup) cleanup();
    };
  });
}

const farmRouterStandIn = {
  get currentPath() {
    return farmLoadedRouter ? farmLoadedRouter.currentPath : window.location.pathname + window.location.search;
  },
  // A method read from the loaded router runs with the stand-in as \`this\`, and can set it.
  set currentPath(path) {
    if (farmLoadedRouter) farmLoadedRouter.currentPath = path;
  },
  navigate(href, options) {
    if (farmLoadedRouter) return farmLoadedRouter.navigate(href, options);
    return loadFarmRouter().then(router => router.navigate(href, options), () => {
      if (options && (options.replace || options.action === "replace")) window.location.replace(href);
      else window.location.assign(href);
    });
  },
  refresh: farmRouterCall("refresh"),
  prefetch: farmRouterCall("prefetch"),
  // A watched link loads the router once it nears the viewport, which then prefetches it.
  observeForPrefetch: farmRouterCall("observeForPrefetch", element => {
    if (!("IntersectionObserver" in window)) return;
    farmRouterObserved.set(element, element.hasAttribute("data-farm-link") ? "viewport" : "manual");
    farmRouterViewport ??= new IntersectionObserver(entries => {
      if (entries.some(({ target, isIntersecting }) =>
        isIntersecting && getFarmPrefetchHref(target, farmRouterObserved.get(target))
      )) warmFarmRouter();
    }, { rootMargin: "50px" });
    farmRouterViewport.observe(element);
  }),
  unobserveForPrefetch: farmRouterCall("unobserveForPrefetch", element => {
    farmRouterObserved.delete(element);
    farmRouterViewport?.unobserve(element);
  }),
  pushState: farmRouterCall("pushState"),
  replaceState: farmRouterCall("replaceState"),
  // The router loads after Back or Forward changed the address, which it would take for the page on
  // screen and find nothing to do.
  handlePopState: farmRouterCall("handlePopState", event => {
    keepFarmPageScroll(() =>
      window.location.pathname + window.location.search !== farmDocumentEntry.path);
    return loadFarmRouter().then(
      router => router.handlePopState(event, farmDocumentEntry),
      () => window.location.reload(),
    );
  }),
  getNavigationState: farmRouterCall("getNavigationState", () => IDLE_NAVIGATION_STATE),
  shouldBlockUnload: farmRouterCall("shouldBlockUnload", () => false),
  saveScrollPosition: farmRouterCall("saveScrollPosition", () => {}),
  subscribeNavigation: farmRouterSubscribe("subscribeNavigation", false),
  addBlocker: farmRouterSubscribe("addBlocker", true),
  registerScrollElement: farmRouterSubscribe("registerScrollElement", true),
};
// Members only the router has, such as its fetch helpers, read and write through to it once loaded.
const spaRouter = new Proxy(farmRouterStandIn, {
  get: function(target, key) {
    if (key in target || !farmLoadedRouter) return target[key];
    return farmLoadedRouter[key];
  },
  set: function(target, key, value) {
    if (key in target || !farmLoadedRouter) target[key] = value;
    else farmLoadedRouter[key] = value;
    return true;
  },
  has: function(target, key) {
    return key in target || (farmLoadedRouter !== null && key in farmLoadedRouter);
  },
});
window.__FARM_SPA_ROUTER__ = spaRouter;

// Links in server components have no handlers of their own, so intent is read from the document.
const farmRouterIntent = onFarmLinkIntent(["mouseover", "pointerdown", "focusin"], warmFarmRouter);
// In islands mode the boot script loads this entry on a hover or focus over a link, and that
// event fired before these listeners existed: a link still under the pointer or focused is it.
for (const link of document.querySelectorAll("a[href]:hover, a[href]:focus")) {
  if (farmRouterIntent({ target: link })) break;
}
`;

function bindingPattern(name: string): RegExp {
  // A name after a single dot is a property; after a spread's three dots it is the binding.
  return new RegExp(`(?<![\\w$])(?<![^.]\\.)${name.replace(/\$/g, "\\$")}(?![\\w$])`);
}

function readFarmEntryDeclarations(source: string): Set<string> {
  const names = new Set<string>();
  const pattern = /^(?:async\s+)?function\*?\s+([\w$]+)|^(?:const|let|var|class)\s+([\w$]+)/gm;
  for (const match of source.matchAll(pattern)) names.add((match[1] ?? match[2])!);
  return names;
}

function readFarmEntryImports(
  source: string,
): Array<{ local: string; clause: string; from: string }> {
  const bindings: Array<{ local: string; clause: string; from: string }> = [];
  for (const match of source.matchAll(/^import\s+([^"';]+?)\s+from\s+(["'][^"']+["'])/gm)) {
    const from = match[2]!;
    const named = /\{([^}]*)\}/.exec(match[1]!);
    for (const specifier of named?.[1]?.split(",") ?? []) {
      const [imported, local] = specifier.trim().split(/\s+as\s+/);
      if (imported)
        bindings.push({ local: local ?? imported, clause: `{ ${specifier.trim()} }`, from });
    }
    const outside = match[1]!
      .replace(/\{[^}]*\}/, "")
      .replace(/,/g, " ")
      .trim();
    const namespace = /\*\s+as\s+([\w$]+)/.exec(outside);
    if (namespace) bindings.push({ local: namespace[1]!, clause: `* as ${namespace[1]}`, from });
    else if (outside) bindings.push({ local: outside, clause: outside, from });
  }
  return bindings;
}

// Loads the code that renders a page or layout root when one first hydrates or a navigation
// renders one (RFC 0013). A page of islands only never loads it.
const FARM_LAZY_ROOT_STUB = `let farmRootLoading = null;
function loadFarmRoot() {
  return farmRootLoading || (farmRootLoading = import("./farm-client-root").catch(function(error) {
    farmRootLoading = null;
    throw error;
  }));
}
`;

// What the entry and the router call on the root module they load (loadFarmRoot).
const FARM_ROOT_MODULE_EXPORTS = [
  "createMatchedHydrationRoute",
  "hydrateFarmRoute",
  "renderFarmRoute",
  "farmTreeLayoutsReady",
  "loadRouteComponent",
  "loadFarmClientLayouts",
  "createLayoutPageBoundary",
  "createFarmRouteState",
];

function takeFarmEntryRegions(code: string, kind: string): { rest: string; body: string } {
  const regions: string[] = [];
  const rest = code.replace(
    new RegExp(`/\\*farm-${kind}-start\\*/([\\s\\S]*?)/\\*farm-${kind}-end\\*/\\n?`, "g"),
    (_, body: string) => {
      regions.push(body);
      return "";
    },
  );
  return { rest, body: regions.join("\n") };
}

/**
 * Islands mode: moves code of a generated client entry into modules it loads when something first
 * needs them. Navigation (`farm-router` regions) goes to the router, with a stand-in router left in
 * the entry; what renders a page or layout root (`farm-root` regions) goes to the root module,
 * which the entry and the router load through `loadFarmRoot`.
 * @internal Exported for tests.
 */
export function splitFarmClientEntry(code: string): {
  entry: string;
  router: string;
  root: string | undefined;
} {
  const router = takeFarmEntryRegions(code, "router");
  const root = takeFarmEntryRegions(router.rest, "root");
  const splitsRoot = root.body !== "";
  const eager = splitsRoot
    ? root.rest.replace(
        /\/\*farm-root-stub-start\*\/[\s\S]*?\/\*farm-root-stub-end\*\/\n?/,
        () => FARM_LAZY_ROOT_STUB,
      )
    : root.rest;
  const declared = {
    router: readFarmEntryDeclarations(router.body),
    root: readFarmEntryDeclarations(root.body),
    entry: readFarmEntryDeclarations(eager),
  };
  // An import the entry uses too reaches a module through the entry, so its module stays there.
  const eagerCode = eager.replace(/^import\s[^;]*;/gm, "");
  const usedByEntry = (name: string) => bindingPattern(name).test(eagerCode);
  const eagerImports = readFarmEntryImports(eager);
  const fromEntry = new Set<string>();
  const link = (body: string, own: Set<string>) => {
    const uses = (name: string) => !own.has(name) && bindingPattern(name).test(body);
    const lines: string[] = [];
    const shared: string[] = [];
    for (const binding of eagerImports.filter((candidate) => uses(candidate.local))) {
      if (usedByEntry(binding.local)) shared.push(binding.local);
      else lines.push(`import ${binding.clause} from ${binding.from};`);
    }
    for (const name of declared.entry) if (uses(name)) shared.push(name);
    const names = [...new Set(shared)];
    for (const name of names) fromEntry.add(name);
    if (names.length > 0) lines.push(`import { ${names.join(", ")} } from "./farm-client-entry";`);
    return lines;
  };
  const routerImports = link(router.body, declared.router);
  const rootImports = splitsRoot ? link(root.body, declared.root) : [];
  // The router and the root module each load on their own: a name one uses from the other's code
  // would load both together. The router reaches the root module through \`loadFarmRoot\`.
  const crossing = (body: string, names: Set<string>) =>
    [...names].filter((name) => !declared.entry.has(name) && bindingPattern(name).test(body));
  const crossed = splitsRoot
    ? [...crossing(root.body, declared.router), ...crossing(router.body, declared.root)]
    : [];
  if (crossed.length > 0) {
    throw new Error(
      `The client entry's router and root code use ${crossed.join(", ")} from each other. Keep what both use outside the \`farm-router\` and \`farm-root\` regions.`,
    );
  }
  return {
    entry: `${eager.replace("/*farm-router-stub*/", FARM_LAZY_ROUTER_STUB)}\nexport { ${[...fromEntry].join(", ")} };\n`,
    router: [...routerImports, router.body, "export { spaRouter };", ""].join("\n"),
    root: splitsRoot
      ? [...rootImports, root.body, `export { ${FARM_ROOT_MODULE_EXPORTS.join(", ")} };`, ""].join(
          "\n",
        )
      : undefined,
  };
}

/** @internal Exported for tests. */
export const FARM_SEGMENT_NAVIGATION_SERVER_RUNTIME = `
function getFarmLayoutKey(pattern, params) {
  return pattern.replace(/\\[\\[?\\.\\.\\.([^\\]]+)\\]?\\]|\\[([^\\]]+)\\]/g, function(match, rest, name) {
    const value = params ? params[rest || name] : undefined;
    if (Array.isArray(value)) return value.map(encodeURIComponent).join("/");
    return value === undefined ? "" : encodeURIComponent(String(value));
  });
}

function countFarmKeptLayouts(request, layouts, params) {
  const chain = parseFarmLayoutChainHeader(request.headers.get("f-layouts"));
  if (chain.length === 0) return 0;
  const keys = layouts.map(function(layout) { return getFarmLayoutKey(layout.pattern, params); });
  if (chain[0] === keys[0]) return getSharedLayoutPrefixLength(chain, keys);
  // A root layout that renders the document itself leaves no boundary in the page, so the
  // browser's chain starts at the next layout.
  return keys.length > 1 ? 1 + getSharedLayoutPrefixLength(chain, keys.slice(1)) : 0;
}
`;

// The client of a page of islands starts while the body streams (an async entry) and hydrates them
// as they arrive. In islands mode every client starts early, and any other page waits for the whole
// document. Both client entries (with client components, and the one for server pages only) need it.
const FARM_DOCUMENT_PARSED_RUNTIME = `function farmDocumentParsed() {
  if (document.readyState !== "loading") return Promise.resolve();
  return new Promise(function(resolve) {
    document.addEventListener("DOMContentLoaded", function() { resolve(); }, { once: true });
  });
}

`;

/** The renderer's client under the names a client module uses: React, createRoot, hydrateRoot. */
function generateFarmRendererClientImports(renderer: FarmRenderer, root: string): string {
  if (isReactRenderer(renderer)) {
    return `import React from "react";\nimport { createRoot, hydrateRoot } from "react-dom/client";`;
  }
  const appSetupPath = resolveFarmRendererAppSetup(root, renderer);
  // Named exports only, as the server entry and the development client read them. A copy
  // of the namespace, so feature checks of optional exports don't make Rolldown warn.
  return appSetupPath
    ? `import * as __farmRendererClient from ${JSON.stringify(renderer.client)};\nimport { createRoot, hydrateRoot, configureApp as __farmConfigureApp } from ${JSON.stringify(renderer.client)};\nimport __farmAppSetup from ${JSON.stringify(toPosixPath(appSetupPath))};\nconst React = { ...__farmRendererClient };\n__farmConfigureApp(__farmAppSetup);`
    : `import * as __farmRendererClient from ${JSON.stringify(renderer.client)};\nimport { createRoot, hydrateRoot } from ${JSON.stringify(renderer.client)};\nconst React = { ...__farmRendererClient };`;
}

/** @internal Exported for tests. */
export function generateClientHydrationEntry(
  clientPages: Array<{
    pattern: string;
    directory?: string;
    modulePath: string;
    relativePath: string;
    pageShouldHydrate: boolean;
    islandStrategy: FarmIslandStrategy;
    hasIsolatedClientBoundaries: boolean;
    isolatedBoundaries: IsolatedClientBoundaryReference[];
    serverTree?: true;
    docs?: true;
    loadingModulePath?: string;
  }>,
  layoutRoutes: Array<{
    pattern: string;
    modulePath: string;
    shouldHydrate: boolean;
    islandStrategy: FarmIslandStrategy | null;
    hasIsolatedClientBoundaries: boolean;
    isolatedBoundaries: IsolatedClientBoundaryReference[];
    serverTreeLayout?: true;
    runsOnServer?: true;
  }>,
  clientRouteSlots: UniversalRouteSlot[],
  root: string,
  srcDir: string,
  docsSearchEnabled: boolean,
  docsSearchModuleId: string | undefined,
  docsEntryPath: string | readonly string[] | undefined,
  docsAdapterUI: string | undefined,
  i18nConfig: ResolvedFarmConfig["i18n"] = {
    enabled: false,
    basePath: "/",
    locales: ["en"],
    defaultLocale: "en",
    messages: "",
    routing: "none",
    detection: [],
    fallbackLocale: "en",
    strict: false,
    cookie: {
      name: "farm_locale",
      maxAge: 0,
      path: "/",
      sameSite: "lax",
      secure: false,
    },
    direction: {},
  },
  plugins: readonly FarmPlugin[] = [],
  renderer: FarmRenderer = REACT_RENDERER,
  publicRuntimeConfig: Record<string, unknown> | undefined = undefined,
  trailingSlash = false,
  integrationProviders: ReturnType<typeof getIntegrationProviders> = [],
  basePath = "/",
  clientCachePersistence: ClientCachePersistenceEntryCode = { imports: "", init: "" },
  docsConfigModule?: string,
  islandValues = false,
  /** `"mobile"` for the mobile client a web build adds for an app with a `mobile` block. */
  platform?: FarmPlatform,
  /** Stylesheets the server-only pages and layouts import (collectFarmEntryStylesheets). */
  serverStylesheets: readonly string[] = [],
  /** Whether the app has the `theme` config. */
  theme = false,
  statusPages: readonly FarmClientStatusPage[] = [],
  /** Whether a layout has an `@name` folder, with server or client pages. */
  hasRouteSlots = clientRouteSlots.length > 0,
  /** Whether an island can get JSX or a promise, which cross as a server tree. */
  islandTrees = true,
): string {
  const toImportPath = (targetPath: string) => targetPath.replace(/\\/g, "/");
  const clientPluginEntry: FarmClientPluginEntryCode = generateFarmClientPluginEntryCode(
    plugins,
    root,
    srcDir,
    publicRuntimeConfig,
    platform,
  );
  // Islands mode's web client loads React, React DOM and islx with its first render or hydration
  // (RFC 0010). Its router imports this entry, so a navigation that swaps HTML in does it while they
  // download. Client route slots render with React DOM wherever a navigation shows them, so an app
  // with them keeps it in the entry.
  const lazyRenderer =
    islandValues &&
    platform !== "mobile" &&
    isReactRenderer(renderer) &&
    clientRouteSlots.length === 0;
  const preloadOnNavigation =
    lazyRenderer && (!clientPluginEntry.empty || docsEntryPath !== undefined);
  // Islands mode's web client keeps what renders a page or layout root out of the entry (RFC 0013):
  // `farm-root` regions, which load through `loadFarmRoot` when such a root first hydrates or a
  // navigation renders one. Client layouts' modules move into them too.
  const lazyRoot = islandValues && platform !== "mobile";
  // With it, the route matcher loads with the route table, not the entry: a document names its own
  // route, params and layouts (generateFarmClientRouteTableRuntime).
  const lazyMatcher = lazyRoot && clientPages.length > 0;
  const rendererClientImports = lazyRenderer
    ? `import { holdFarmIslandInteractions, restorePagePosition, watchFarmIslandTriggers } from "@farm.js/core/internal/client-runtime";`
    : `${generateFarmRendererClientImports(renderer, root)}${isReactRenderer(renderer) ? '\nimport { restorePagePosition } from "@farm.js/core/internal/client-runtime";' : ""}`;
  const providerClientCode = generateFarmIntegrationProviderClientCode(
    integrationProviders,
    root,
    renderer.componentExtensions ?? [],
  );

  // Import global CSS (the Tailwind entry) only when the app ships one; an
  // unconditional import of a missing file fails the client build with
  // UNRESOLVED_IMPORT. Output validation already treats a missing globals.css
  // as an intentionally style-free application.
  const globalsCssPath = path.join(root, srcDir, "app", "globals.css");
  // A CSS module's class map has no side effects, so imported and left unused it is tree-shaken
  // with its stylesheet, export or not (an app build keeps no entry exports). The entry keeps
  // each one by storing it.
  const serverStyleModules: string[] = [];
  const cssImport = [
    ...(existsSync(globalsCssPath) ? [globalsCssPath] : []),
    ...serverStylesheets.filter((stylesheet) => stylesheet !== globalsCssPath),
  ]
    .map((stylesheet) => {
      if (!/\.module\.[a-z]+$/.test(stylesheet)) {
        return `import ${JSON.stringify(toImportPath(stylesheet))};`;
      }
      const binding = `__farmServerStyle${serverStyleModules.length}`;
      serverStyleModules.push(binding);
      return `import * as ${binding} from ${JSON.stringify(toImportPath(stylesheet))};`;
    })
    .concat(
      serverStyleModules.length > 0
        ? [`globalThis.__FARM_SERVER_STYLES__ = [${serverStyleModules.join(", ")}];`]
        : [],
    )
    .join("\n");

  // Import layouts for wrapping client components
  const layoutImportStatements: string[] = [];
  // The entry imports only a root layout. A layout below the root loads with the first route under
  // it (\`loadFarmClientLayouts\`), so its module, and everything it imports, stays out of the
  // pages it does not wrap.
  const lazyLayoutImportStatements: string[] = [];
  const layoutRegistrations: string[] = [];
  const layoutComponents: string[] = [];

  // The client renders layouts only on pages where a layout hydrates, and then
  // renders that page's whole layout chain. Any other layout is server-only: its
  // module, and everything it imports, stays out of the public client entry.
  const hydratingLayoutPatterns = layoutRoutes
    .filter((layout) => layout.shouldHydrate)
    .map((layout) => layout.pattern);
  // The server layouts that rebuild from their trees where this client renders them.
  const treeLayoutPatterns = getFarmServerTreeLayoutPatterns(layoutRoutes, islandValues);
  layoutRoutes.forEach((layout, index) => {
    const relativePath = toImportPath(layout.modulePath);
    const treeLayout = treeLayoutPatterns.has(layout.pattern);
    // In islands mode the tree pass already checked every non-hydrating layout
    // against these same patterns.
    const rendersOnClient =
      treeLayout ||
      (!layout.hasIsolatedClientBoundaries &&
        (!islandValues || layout.shouldHydrate) &&
        hydratingLayoutPatterns.some((pattern) =>
          layoutsCanCoverSamePage(layout.pattern, pattern),
        ));
    const scope = getFarmClientLayoutScope(layout.pattern);
    const lazyLayout =
      rendersOnClient && !treeLayout && (scope.urlPattern ?? layout.pattern) !== "/";
    // A server-tree layout renders from its tree; its module stays on the server.
    if (rendersOnClient && !treeLayout) {
      (lazyLayout ? lazyLayoutImportStatements : layoutImportStatements).push(
        `import Layout${index} from "${relativePath}";`,
      );
    }
    const scopeFields = Object.entries(scope)
      .map(([name, value]) => `, ${name}: ${JSON.stringify(value)}`)
      .join("");
    const component =
      rendersOnClient && !lazyLayout
        ? treeLayout
          ? `getFarmTreeLayoutComponent(${JSON.stringify(layout.pattern)})`
          : `Layout${index}`
        : "null";
    const loader = lazyLayout
      ? `, load: function() { return import(${JSON.stringify(relativePath)}).then(function(module) { return module.default; }); }`
      : "";
    layoutComponents.push(component);
    layoutRegistrations.push(
      `  { pattern: ${JSON.stringify(layout.pattern)}${scopeFields}, Component: ${lazyRoot ? "null" : component}${loader}, shouldHydrate: ${JSON.stringify(layout.shouldHydrate)}, islandStrategy: ${JSON.stringify(layout.islandStrategy)}${treeLayout ? ", serverTree: true" : ""} }`,
    );
  });

  const layoutImports = layoutImportStatements.join("\n");
  // Only rendering a root reads a layout's component, so with a lazy root the root's code imports
  // and sets them: an import left in the entry would load the layout's module with it.
  const layoutComponentsRuntime =
    lazyRoot && layoutComponents.some((component) => component !== "null")
      ? `/*farm-root-start*/
${layoutImports}
// The layouts' components, which only a page or layout root renders.
[${layoutComponents.join(", ")}].forEach(function(Component, index) {
  if (Component) layoutRoutes[index].Component = Component;
});
/*farm-root-end*/
`
      : "";
  const hasServerTreeLayouts = treeLayoutPatterns.size > 0;
  const i18nRoutingConfig = {
    locales: i18nConfig.locales,
    defaultLocale: i18nConfig.defaultLocale,
    routing: i18nConfig.routing,
  };
  const otherDocumentChecks = [
    // The root layout wraps every page. Only another layout can render an <html> of its own for some
    // pages, or for some params. A document names the layouts that render it when they are not the
    // root layout alone (nameFarmDocumentLayouts).
    ...(layoutRoutes.some((layout) => layout.pattern !== "/")
      ? [
          `doc.documentElement.getAttribute("data-farm-document-layouts") !==
    document.documentElement.getAttribute("data-farm-document-layouts")`,
        ]
      : []),
    ...(i18nConfig.enabled ? ["isFarmLocaleDocumentChange(doc)"] : []),
  ];
  const sameDocumentClientRuntime =
    otherDocumentChecks.length > 0
      ? `
// A swap keeps this page's <html> and <body>, and its messages. So a page that other layouts
// render, or that is in another language, loads as a document.
function requireFarmSameDocument(doc) {
  if (!(${otherDocumentChecks.join(" ||\n    ")})) return;
  const error = new Error("Farm navigation requires a document load");
  error.name = "FarmNavigationRedirect";
  throw error;
}
function requireFarmSameDocumentHTML(html) {
  const tag = html.match(/<html\\b[^>]*>/i);
  requireFarmSameDocument(new DOMParser().parseFromString(tag ? tag[0] : "", "text/html"));
}
`
      : `
function requireFarmSameDocument() {}
function requireFarmSameDocumentHTML() {}
`;
  // The browser follows a redirect() in the page's locale (client/client-redirect.ts).
  const localizesRedirects = i18nConfig.enabled && isReactRenderer(renderer);
  const i18nClientRuntime = i18nConfig.enabled
    ? `
import { stripFarmLocaleFromPathname } from "@farm.js/core/i18n";
import { _setFarmI18nClientSnapshot } from "@farm.js/core/i18n/client";
import { isFarmLocaleChangeHref${localizesRedirects ? ", localizeActiveFarmRedirect, setFarmRedirectLocalizer" : ""} } from "@farm.js/core/internal/client-runtime";

const farmI18nConfig = ${JSON.stringify(i18nRoutingConfig)};
if (window.__FARM_I18N__) {
  _setFarmI18nClientSnapshot(window.__FARM_I18N__);${localizesRedirects ? "\n  setFarmRedirectLocalizer(localizeActiveFarmRedirect);" : ""}
}

function isFarmLocaleChange(url) {
  return isFarmLocaleChangeHref(url.href);
}

function isFarmLocaleDocumentChange(doc) {
  const currentLocale = window.__FARM_I18N__?.locale || document.documentElement.lang;
  const nextLocale = doc.documentElement?.lang;
  return Boolean(currentLocale && nextLocale && currentLocale !== nextLocale);
}
`
    : `
function isFarmLocaleChange() {
  return false;
}
`;
  const toRoutePathname = (pathname: string) =>
    i18nConfig.enabled
      ? `stripFarmLocaleFromPathname(stripFarmBasePath(${pathname}), farmI18nConfig)`
      : `stripFarmBasePath(${pathname})`;
  const docsEntryPaths =
    typeof docsEntryPath === "string" ? [docsEntryPath] : (docsEntryPath ?? []);
  const docsNavigationRuntime =
    docsEntryPaths.length > 1
      ? `
const farmDocsEntryPaths = ${JSON.stringify(docsEntryPaths)};
function isFarmDocsPath(pathname) {
  const routePathname = getFarmRoutePathname(pathname);
  const normalizedPath = routePathname.length > 1 ? routePathname.replace(/\\/+$/, "") : routePathname;
  return farmDocsEntryPaths.some(
    (entryPath) => normalizedPath === entryPath || normalizedPath.startsWith(entryPath + "/"),
  );
}
`
      : docsEntryPaths[0]
        ? `
const farmDocsEntryPath = ${JSON.stringify(docsEntryPaths[0])};
function isFarmDocsPath(pathname) {
  const routePathname = getFarmRoutePathname(pathname);
  const normalizedPath = routePathname.length > 1 ? routePathname.replace(/\\/+$/, "") : routePathname;
  return normalizedPath === farmDocsEntryPath || normalizedPath.startsWith(farmDocsEntryPath + "/");
}
`
        : `
function isFarmDocsPath() {
  return false;
}
`;
  const docsAdapterRuntime = generateFarmDocsAdapterClientRuntime(
    docsAdapterUI,
    docsConfigModule,
    // Config resolution keeps an adapter to its UI's renderer, so this is the UI's renderer too.
    isReactRenderer(renderer) ? undefined : renderer.client,
  );

  if (
    clientPages.length === 0 &&
    clientRouteSlots.length === 0 &&
    !providerClientCode.hasProviders
  ) {
    // No client pages - just basic runtime with CSS and SPA navigation. It has no renderer, so docs
    // search loads one.
    return `
// Farm.js Client Runtime (no client components)
${cssImport}
${[layoutImports, ...lazyLayoutImportStatements].join("\n")}
import { createFarmViewportPrefetch } from "@farm.js/core/internal/viewport-prefetch";
import { createClientCancellation, createClientPluginManager, createPluginlessClientRuntime, getFarmIslandValueHeaders, keepFarmPageScroll, scrollToFarmHash, installChunkErrorRecovery, installFarmLinkPrefetch, loadFarmTraversedPage, getFarmPrefetchHref, prefetchFarmLink, isFarmBlockedNavigationURL, isFarmCurrentPage, isFarmExternalNavigationURL, getFarmRoutedHref, readFarmLinkNavigateOptions, rememberFarmLinkLocale, reconcileFarmDocumentHead, runFarmNavigationDelegates, setFarmBasePath, setFarmTrailingSlashPreference, stripFarmBasePath, toFarmPageNavigationURL } from "@farm.js/core/internal/client-runtime";
import { createFarmDeploymentMismatchError, createFarmDeploymentRequestHeaders, isFarmDeploymentMismatchResponse } from "@farm.js/core/deployment";
${clientPluginEntry.imports}
${clientCachePersistence.imports}
${i18nClientRuntime}
function getFarmRoutePathname(pathname) {
  return ${toRoutePathname("pathname")};
}
${sameDocumentClientRuntime}
${docsNavigationRuntime}
${docsAdapterRuntime}
${docsSearchEnabled && docsSearchModuleId ? generateFarmDocsSearchRendererLoader(isReactRenderer(renderer) ? undefined : renderer.client) : ""}
${generateFarmDocsSearchClientRuntime(docsSearchEnabled, docsSearchModuleId, undefined, "loadFarmDocsSearchRenderer")}

setFarmBasePath(${JSON.stringify(basePath)});
setFarmTrailingSlashPreference(${JSON.stringify(trailingSlash)});
installChunkErrorRecovery();
loadFarmTraversedPage();
${clientCachePersistence.init}
mountFarmDocsSearch();

${generateUniversalRouterStateRuntime(false, islandValues && platform !== "mobile")}

${FARM_NAVIGATION_SCRIPT_SOURCE}${createFarmHoistedTagsSource(isReactRenderer(renderer))}

// SPA Router for server-rendered pages (HTML swap)
const spaRouter = {
${generateUniversalRouterStateProperties()}
  prefetchCache: new Map(),
  
  navigate: async function(href, options = {}) {
    // Back and Forward ask for the URL their history entry already shows.
    const requested = new URL(href, window.location.href);
    const url = options.action === "pop" ? requested : toFarmPageNavigationURL(requested);
    if (isFarmBlockedNavigationURL(url)) return;
    if (isFarmExternalNavigationURL(url, window.location.origin)) {
      this.cancelActiveNavigation();
      if (options.replace || options.action === "replace") window.location.replace(href);
      else window.location.href = href;
      return;
    }
    // Another locale's page loads as a document, so the page and its catalog change together.
    if (
      isFarmDocsPath(url.pathname) ||
      (!options.refresh && options.action !== "pop" && isFarmLocaleChange(url))
    ) {
      this.cancelActiveNavigation();
      if (options.replace || options.action === "replace") window.location.replace(href);
      else window.location.href = href;
      return;
    }

    const action = options.action || (options.replace ? "replace" : "push");
    const to = url.pathname + url.search;
    if (!options.refresh && action !== "pop" && to === this.currentPath) {
      this.cancelActiveNavigation();
      // Back or Forward moved the address already, and its page has not arrived.
      const elsewhere = window.location.pathname + window.location.search !== to;
      const moves = elsewhere || url.hash !== window.location.hash;
      if (moves) {
        const pageState = options.state === undefined && !elsewhere
          ? window.history.state?.[FARM_PAGE_STATE_KEY]
          : options.state;
        this.writeHistoryEntry(action, to, pageState, url, "url-search", true, elsewhere ? null : undefined);
        this.awaitsTraversedPage = false;
      }
      // The hash getter is empty for a trailing "#", which still scrolls to the top.
      if (options.scroll !== false && (moves || url.href.includes("#"))) scrollToFarmHash(url.hash);
      return;
    }
    if (action === "pop" && to === this.currentPath) {
      this.cancelActiveNavigation();
      this.currentHistoryIndex = readHistoryIndex(options.popState);
      this.currentHistoryState = options.popState;
      this.awaitsTraversedPage = false;
      return;
    }

    const from = this.currentPath;
    if (await this.shouldBlockNavigation({ from, to, action })) {
      if (action === "pop") this.revertBlockedPopState(from);
      return;
    }
    // A refresh re-renders the page on screen; only a move to another page is offered.
    if (
      action !== "pop" &&
      !(options.refresh && to === from) &&
      (await runFarmNavigationDelegates({ url: url.href, from, to, action }))
    ) {
      this.cancelActiveNavigation();
      return;
    }
    // The entry still on screen: on Back/Forward the URL and history.state already name the destination.
    const fromScrollKey = historyScrollKey(this.currentHistoryState, from);
    if (action === "pop") {
      this.currentHistoryIndex = readHistoryIndex(options.popState);
      this.currentHistoryState = options.popState;
    }

    if (!this.awaitsTraversedPage) this.saveScrollPosition(fromScrollKey);
    if (action === "pop") this.awaitsTraversedPage = true;
    const navigation = this.startNavigation(from, url, action);
    let clientNavigation;
    try {
      clientNavigation = await farmClientRuntime.beginNavigation({
        from: action === "pop" ? null : window.location.href,
        to: url,
        action,
        refresh: options.refresh === true,
        viewTransition: options.viewTransition,
      });
      navigation.clientNavigation = clientNavigation;
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      const html = await this.fetchPage(
        url.pathname + url.search,
        options.refresh === true,
        true,
        navigation.controller.signal,
      );
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      await farmClientRuntime.markNavigationLoaded(clientNavigation, html);
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      await addFarmHoistedTags(html);
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      await this.runViewTransition(options.viewTransition, async () => {
        if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
        if (action !== "pop" && !this.awaitsTraversedPage) this.saveScrollPosition(fromScrollKey);
        if (!this.swapContent(html)) {
          throw new Error("Farm could not swap the target document");
        }
        const historyUrl = resolveFarmCanonicalNavigationURL(html, url);
        this.writeHistoryEntry(
          action,
          historyUrl.pathname + historyUrl.search,
          options.state,
          historyUrl,
        );
        this.currentPath = historyUrl.pathname + historyUrl.search;
        if (options.scroll !== false) {
          scrollToFarmHash(url.hash, true);
        } else {
          this.restoreScrollPosition(historyScrollKey(this.currentHistoryState, to));
        }
      });
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      await farmClientRuntime.resolveNavigation(clientNavigation);
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      void farmClientRuntime.scheduleNavigationRendered(clientNavigation);
      this.finishNavigation(navigation);
    } catch (error) {
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      if (error?.name === "FarmNavigationRedirect") {
        this.cancelActiveNavigation();
        if (error.target) openFarmDocument(error.target, action === "push");
        else if (action === "pop") window.location.reload();
        else openFarmDocument(requested.href, action === "push");
        return;
      }
      if (clientNavigation) {
        await farmClientRuntime.failNavigation(clientNavigation, error);
      }
      this.finishNavigation(navigation);
      if (error?.name === "FarmDeploymentMismatchError") return;
      console.error("[Farm.js] Navigation error:", error);
      // Assigning the URL the entry already shows loads nothing when it has a hash.
      if (action === "pop" || (!options.refresh && window.location.href === url.href)) {
        window.location.reload();
      } else window.location.href = href;
    }
  },

  // What changed on this page may show on others, so the pages fetched ahead go too.
  refresh: function(options = {}) {
    this.clearCache();
    return this.navigate(window.location.href, {
      ...options,
      action: "replace",
      replace: true,
      refresh: true,
      scroll: options.scroll === undefined ? false : options.scroll,
    });
  },
  
  fetchPage: async function(url, fresh = false, recover = true, signal) {
    return this.fetchPrefetchedDocument(url, undefined, fresh, recover, signal, !recover);
  },
  
  swapContent: function(html) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    requireFarmSameDocument(doc);
    if (doc.getElementById("nd-docs-layout")) return false;
    const lateRedirect = takeFarmLateNavigation(doc);
    if (typeof lateRedirect === "string") leaveFarmNavigation(lateRedirect);
    ${
      statusPages.length > 0
        ? `// An error or not-found page that runs in the browser loads as a document, with its client.
    if (html.includes('"__farmStatus":')) {
      const error = new Error("Farm navigation requires a document load");
      error.name = "FarmNavigationRedirect";
      throw error;
    }`
        : ""
    }
    
    ${
      isReactRenderer(renderer)
        ? ""
        : "for (const node of readFarmRenderedHead(doc.head)) node.remove();\n    "
    }reconcileFarmDocumentHead(doc);${
      islandValues
        ? `
    // What the page before this one still streams is not for this one (late-navigation-recovery.ts).
    window.__FARM_PAGE_LEFT__ = true;`
        : ""
    }
    
    // Swap root content: the parsed nodes themselves, not markup the page parses again.
    const newRoot = doc.getElementById("root");
    const currentRoot = document.getElementById("root");
    if (!newRoot || !currentRoot) return this.swapDocument(doc);
    ${
      statusPages.length > 0
        ? `if (farmStatusPage) void farmStatusPage.then(function(dispose) { if (dispose) dispose(); });
    farmStatusPage = null;
    `
        : ""
    }${isReactRenderer(renderer) ? "" : "void showFarmRenderedHead();\n    "}adoptFarmParsedNodes(newRoot);
    currentRoot.replaceChildren(...newRoot.childNodes);
    // The page's own scripts don't run again: its layouts, whose scripts did, are replaced with it.
    for (const script of Array.from(currentRoot.querySelectorAll("script"))) {
      if (isFarmRendererScript(script)) script.replaceWith(createFarmNavigationScript(script));
    }
    return true;
  },

  swapDocument: function(doc) {
    if (!doc.documentElement || !doc.body) return false;

    Array.from(document.documentElement.attributes).forEach(function(attr) {
      if (!doc.documentElement.hasAttribute(attr.name)) {
        document.documentElement.removeAttribute(attr.name);
      }
    });
    Array.from(doc.documentElement.attributes).forEach(function(attr) {
      document.documentElement.setAttribute(attr.name, attr.value);
    });

    document.head.innerHTML = doc.head ? doc.head.innerHTML : "";
    adoptFarmParsedNodes(doc.body);
    document.body.replaceChildren(...doc.body.childNodes);
    delete window.__farmDocsRuntime;
    delete window.__farmDocsPageActionsRuntime;

    setTimeout(function() {
      Array.from(document.querySelectorAll("script")).forEach(function(script) {
        script.replaceWith(createFarmNavigationScript(script));
      });
    }, 0);

    return true;
  },
  prefetch: function(href) {
    const requested = new URL(href, window.location.href);
    const url = toFarmPageNavigationURL(requested);
    if (isFarmExternalNavigationURL(url, window.location.origin)) return;
    if (isFarmDocsPath(url.pathname)) return;
    if (isFarmLocaleChange(url)) return;
    if (this.activeNavigation) {
      return this.whenNavigationSettles().then(() => {
        if (!isFarmCurrentPage(url, window.location)) {
          return this.prefetch(href);
        }
      });
    }
    if (url.href.includes("#") && isFarmCurrentPage(url, window.location)) return;
    
    const pathname = url.pathname + url.search;
    if (this.readFreshPrefetch(pathname) !== undefined) return;
    
    return this.fetchPage(pathname, false, false)
      .catch(function(error) {
        clearFarmPrefetchCacheOnDeploymentMismatch(spaRouter, error);
      });
  },

};

const farmClientRuntime = ${
      clientPluginEntry.empty
        ? "createPluginlessClientRuntime()"
        : `createClientPluginManager(
  ${clientPluginEntry.registrations},
  {
    router: spaRouter,
    isDev: false,
    isProd: true,
    deploymentId: window.__FARM_DEPLOYMENT_ID__,
  },
)`
    };
window.__FARM_CLIENT_RUNTIME__ = farmClientRuntime;
void farmClientRuntime.start();

// Expose router globally
spaRouter.initializeHistory();
window.__FARM_SPA_ROUTER__ = spaRouter;

${islandValues ? `${FARM_DOCUMENT_PARSED_RUNTIME}void farmDocumentParsed().then(hydrateFarmDocsAdapterRuntime);` : "void hydrateFarmDocsAdapterRuntime();"}
${
  statusPages.length > 0
    ? `
// An error or not-found page that runs in the browser brings the renderer (client-status-module.ts).
let farmStatusPage = null;
function hydrateFarmStatusDocument() {
  const props = window.__FARM_PROPS__;
  if (!props || !props.__farmStatus) return;
  farmStatusPage = import("./${FARM_CLIENT_STATUS_MODULE}").then(function(module) {
    return module.hydrateFarmStatusPage(farmClientRuntime, props);
  }).catch(function(error) {
    console.error("[Farm.js] Hydration error:", error);
  });
}
${islandValues ? "void farmDocumentParsed().then(hydrateFarmStatusDocument);" : "hydrateFarmStatusDocument();"}
`
    : ""
}
window.addEventListener("beforeunload", function(event) {
  if (spaRouter.shouldBlockUnload()) {
    event.preventDefault();
    event.returnValue = "";
  }
  spaRouter.saveScrollPosition();
});

// Handle popstate (back/forward)
window.addEventListener("popstate", function(event) {
  void spaRouter.handlePopState(event);
});

// Intercept link clicks
document.addEventListener("click", function(e) {
  const target = e.target;
  const anchor = target.closest && target.closest("a");
  const href = getFarmRoutedHref(anchor);
  if (!href) return;
  if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
  if (e.button !== 0) return;
  if (e.defaultPrevented) return;
  
  e.preventDefault();
  rememberFarmLinkLocale(anchor);
  spaRouter.navigate(href, readFarmLinkNavigateOptions(anchor));
});

// Link anchors on a page that does not hydrate prefetch through the router as Link would.
installFarmLinkPrefetch();
`.trim();
  }

  // Generate imports for client components
  const imports: string[] = [];
  // The route table itself is its own module (generateFarmClientRouteTableModule); the entry
  // keeps the page modules a route loads, which only the bundler can name, in the order of the
  // table's `loader` indexes (createFarmClientRouteTable).
  const routeLoaders: string[] = [];
  const routeSlotEntries: string[] = [];
  const isolatedBoundaryModules = new Map<string, string>();

  clientPages.forEach((page) => {
    for (const boundary of page.isolatedBoundaries) {
      isolatedBoundaryModules.set(
        toViteModuleId(boundary.modulePath, root),
        toImportPath(boundary.modulePath),
      );
    }
    if (page.pageShouldHydrate) {
      const pageImport = `import(${JSON.stringify(toImportPath(page.modulePath))})`;
      routeLoaders.push(
        page.loadingModulePath
          ? `  () => Promise.all([${pageImport}, import(${JSON.stringify(toImportPath(page.loadingModulePath))})]).then(withFarmPageLoading),`
          : `  () => ${pageImport}.then((module) => module.default),`,
      );
    }
  });
  const hasPageLoadings = clientPages.some(
    (page) => page.pageShouldHydrate && page.loadingModulePath,
  );
  const pageElementSource = hasPageLoadings
    ? "createFarmPageElement(Component, props, pathname)"
    : "React.createElement(Component, props)";
  for (const page of statusPages) {
    for (const boundary of page.isolatedBoundaries) {
      isolatedBoundaryModules.set(
        toViteModuleId(boundary.modulePath, root),
        toImportPath(boundary.modulePath),
      );
    }
  }
  // React removes a page that fails. The other renderers leave its DOM as it was.
  const pageBoundaries = isReactRenderer(renderer);
  // The error pages that can take its place.
  const errorPages = pageBoundaries
    ? statusPages.flatMap((page) =>
        page.errorPattern !== undefined && page.pageShouldHydrate && page.modulePath
          ? [{ key: page.key, ...getFarmClientLayoutMatch(page.errorPattern) }]
          : [],
      )
    : [];
  // A server layout around a client one rebuilds from its tree with the same runtime, also in an
  // app without islands.
  const isolatedHydrationEnabled = isolatedBoundaryModules.size > 0 || hasServerTreeLayouts;
  // Whether a document can start this client before its body ends (farmEarlyClientScripts).
  const startsEarly = islandValues || (isolatedHydrationEnabled && isReactRenderer(renderer));
  // Whether a navigation shows its page as soon as the shell arrives (followFarmNavigationStream).
  const streamsNavigations = islandValues || isReactRenderer(renderer);
  // The lazy renderer holds interactions until it loads (loadFarmRenderer). Without it, the entry
  // holds them until it has scheduled the islands.
  const holdsInteractions = islandValues && isolatedHydrationEnabled && !lazyRenderer;
  // A renderer that declares `islands` (RFC 0012) starts its islands with islx's runtime through its
  // own client module, under the same names as React's runtime.
  const rendererIslands =
    isolatedHydrationEnabled &&
    !islandValues &&
    !isReactRenderer(renderer) &&
    getFarmRendererCapabilities(renderer).islands;
  // Only an app with a server-tree page ships the code that rebuilds one.
  const serverTreeEnabled =
    isolatedHydrationEnabled &&
    (clientPages.some((page) => page.serverTree) || statusPages.some((page) => page.serverTree));
  // Whether a page shows before its late content under layouts that hydrate (followFarmRootPage).
  /** What renders a page that its layouts hold as HTML. */
  const serverPage = isolatedHydrationEnabled ? "FarmServerPage" : '"div"';
  const rootPagesStream =
    streamsNavigations && !islandValues && layoutRoutes.some((layout) => layout.shouldHydrate);
  const hydrateFarmRouteCall = isReactRenderer(renderer)
    ? `return hydrateRoot(container, route.element${rootPagesStream ? ", farmHydrationOptions" : ""});`
    : "return route.layouts.length > 0 ? hydrateRoot(container, route.element, route) : hydrateRoot(container, route.element);";
  const serverTreeImports = islandValues
    ? []
    : [
        ...(serverTreeEnabled ? ["createFarmServerTreeElement"] : []),
        ...(hasServerTreeLayouts ? ["createFarmServerTreeLayout"] : []),
      ];
  // Where the entry holds that code anyway, islands that got JSX use it from there.
  if (serverTreeImports.length > 0) serverTreeImports.push("createFarmServerTreeIsland");
  // Islands mode runs on islx (internal/islands-runtime), under the same names.
  // The lazy renderer's loader (RFC 0010). It comes before the islands runtime, which waits on it.
  const islandsRuntimeExports = [
    "createFarmIsolatedHydrationRuntime",
    "createFarmServerPageBoundary",
    "wrapFarmIsolatedClientGraph",
    ...(serverTreeEnabled ? ["createFarmServerTreeElement"] : []),
    ...(hasServerTreeLayouts ? ["createFarmServerTreeLayout"] : []),
  ].join(", ");
  const lazyRendererRuntime = lazyRenderer
    ? `// React, React DOM${isolatedHydrationEnabled ? " and islx" : ""} load with the first render or hydration (RFC 0010).
let React;
let createRoot;
let hydrateRoot;
let farmRendererLoading = null;
let farmRendererLoaded = false;${
        isolatedHydrationEnabled
          ? `
// The boot stops holding interactions once this entry runs. Until islx loads, islands that have not
// hydrated hold them here, for their schedulers to replay, and a server component's form waits for
// islx to post it without a page load.
const releaseFarmIslandInteractions = holdFarmIslandInteractions("f-island", loadFarmRenderer);`
          : ""
      }
function loadFarmRenderer() {
  return farmRendererLoading || (farmRendererLoading = Promise.all([
    import("react"),
    import("react-dom/client"),${
      isolatedHydrationEnabled
        ? `
    // Named here, so the build keeps only these of islx's exports.
    import("@farm.js/core/internal/islands-runtime").then(function({ ${islandsRuntimeExports} }) {
      return { ${islandsRuntimeExports} };
    }),`
        : ""
    }
  ]).then(function(modules) {
    React = modules[0].default;
    createRoot = modules[1].createRoot;
    hydrateRoot = modules[1].hydrateRoot;${isolatedHydrationEnabled ? "\n    startFarmIslandsRuntime(modules[2]);\n    releaseFarmIslandInteractions();\n    runFarmIslandsWaiting();" : ""}
    farmRendererLoaded = true;
  }, function(error) {${
    isolatedHydrationEnabled
      ? `
    // Without islx a held click would never replay: the page acts natively again.
    releaseFarmIslandInteractions();`
      : ""
  }
    // A chunk that failed to load can load on a later call.
    farmRendererLoading = null;
    throw error;
  }));
}
`
    : "";
  const isolatedHydrationImport = lazyRenderer
    ? ""
    : rendererIslands
      ? 'import { createFarmRendererIslandRuntime } from "@farm.js/core/internal/renderer-islands";'
      : isolatedHydrationEnabled
        ? `${islandValues ? `import { createFarmIsolatedHydrationRuntime, createFarmServerPageBoundary, wrapFarmIsolatedClientGraph, createFarmServerTreeElement${hasServerTreeLayouts ? ", createFarmServerTreeLayout" : ""} } from "@farm.js/core/internal/islands-runtime";` : 'import { createFarmIsolatedHydrationRuntime, createFarmServerPageBoundary, wrapFarmIsolatedClientGraph } from "@farm.js/core/internal/isolated-boundary";'}${serverTreeImports.length > 0 ? `\nimport { ${serverTreeImports.join(", ")} } from "@farm.js/core/internal/server-tree";` : ""}`
        : "";
  const isolatedHydrationRuntime = isolatedHydrationEnabled
    ? `const farmIsolatedBoundaryLoaders = {
${Array.from(isolatedBoundaryModules.entries())
  .map(
    ([reference, modulePath]) =>
      `  ${JSON.stringify(reference)}: () => import(${JSON.stringify(modulePath)}),`,
  )
  .join("\n")}
};
async function loadFarmIsolatedBoundary(reference) {
  const loader = farmIsolatedBoundaryLoaders[reference];
  if (!loader) throw new Error("isolated client boundary loader was not found: " + reference);
  return loader();
}
${
  lazyRenderer
    ? `let farmIslandsRuntime = null;
let FarmServerPage;
let wrapFarmIsolatedClientGraph;${serverTreeEnabled ? "\nlet createFarmServerTreeElement;" : ""}${hasServerTreeLayouts ? "\nlet createFarmServerTreeLayout;" : ""}
function startFarmIslandsRuntime(islands) {
  wrapFarmIsolatedClientGraph = islands.wrapFarmIsolatedClientGraph;${serverTreeEnabled ? "\n  createFarmServerTreeElement = islands.createFarmServerTreeElement;" : ""}${hasServerTreeLayouts ? "\n  createFarmServerTreeLayout = islands.createFarmServerTreeLayout;" : ""}
  farmIslandsRuntime = islands.createFarmIsolatedHydrationRuntime({
    ReactRuntime: React,
    hydrateRoot,
    load: loadFarmIsolatedBoundary,
    schedule: scheduleFarmIslandHydration,
    wrap: wrapWithIntegrationProviders,
  });
  // A hydrating layout keeps a non-hydrating page as server HTML; this wrapper runs its islands.
  FarmServerPage = islands.createFarmServerPageBoundary(React, farmIslandsRuntime);
}
// islx loads with the first island that is due, as the boot decides on a first load: at once for
// one that hydrates at load, else on its trigger. A page or navigation of islands that wait loads
// none of it. Until it loads, calls wait here in the order they were made and run with it.
const farmIslandsWaiting = [];
function runFarmIslandsWaiting() {
  for (const entry of farmIslandsWaiting.splice(0)) {
    if (entry.stop) entry.stop();
    entry.run(farmIslandsRuntime);
  }
}
const farmIsolatedHydrationRuntime = {
  hydrate: function(scope, signal) {
    if (farmIslandsRuntime) return farmIslandsRuntime.hydrate(scope, signal);
    const stop = farmRendererLoading
      ? null
      : watchFarmIslandTriggers(scope, "f-island", function() { void loadFarmRenderer(); });
    if (!stop) return loadFarmRenderer().then(function() { return farmIslandsRuntime.hydrate(scope, signal); });
    farmIslandsWaiting.push({
      scope: scope,
      stop: stop,
      run: function(runtime) {
        if (!signal || !signal.aborted) void runtime.hydrate(scope, signal);
      },
    });
    return Promise.resolve();
  },
  dispose: function(scope) {
    if (farmIslandsRuntime) return farmIslandsRuntime.dispose(scope);
    // Nothing has hydrated yet: what removed DOM waits for goes with it.
    for (let index = farmIslandsWaiting.length - 1; index >= 0; index--) {
      const entry = farmIslandsWaiting[index];
      if (!scope.contains(entry.scope)) continue;
      farmIslandsWaiting.splice(index, 1);
      if (entry.stop) entry.stop();
    }
    if (farmRendererLoading) farmRendererLoading.then(function() { farmIslandsRuntime.dispose(scope); }, function() {});
  },
  // Only a hydrated island has state to carry over.
  carryOver: function(from, to) {
    if (farmIslandsRuntime) farmIslandsRuntime.carryOver(from, to);
  },
};`
    : rendererIslands
      ? `const farmIsolatedHydrationRuntime = createFarmRendererIslandRuntime({
  renderer: React,
  load: loadFarmIsolatedBoundary,
  schedule: scheduleFarmIslandHydration,
});

// A hydrating layout keeps a page that doesn't hydrate as server HTML in a plain element. The
// renderer's root never renders the page's islands, so the runtime starts them after each render.
const FarmServerPage = "div";`
      : `const farmIsolatedHydrationRuntime = createFarmIsolatedHydrationRuntime({
  ReactRuntime: React,
  hydrateRoot,
  load: loadFarmIsolatedBoundary,
  schedule: scheduleFarmIslandHydration,
  wrap: wrapWithIntegrationProviders,${
    islandValues || !islandTrees
      ? ""
      : `\n  loadTree: ${serverTreeImports.length > 0 ? "async () => createFarmServerTreeIsland" : FARM_LAZY_SERVER_TREE_ISLAND},`
  }
});

// A hydrating layout keeps a non-hydrating page as server HTML; this wrapper runs its islands.
const FarmServerPage = createFarmServerPageBoundary(React, farmIsolatedHydrationRuntime);`
}

function disposeFarmIsolatedClientBoundaries(scope) {
  farmIsolatedHydrationRuntime.dispose(scope);
}

async function hydrateFarmIsolatedClientBoundaries(scope = document, signal) {
  await farmIsolatedHydrationRuntime.hydrate(scope, signal);
}
${
  rendererIslands
    ? `
// After a hydrating layout renders another page: release the islands whose markup it replaced,
// and start the new page's.
async function hydrateFarmLayoutPageIslands(container) {
  farmIsolatedHydrationRuntime.prune();
  await hydrateFarmIsolatedClientBoundaries(container);
}
`
    : ""
}${
        serverTreeEnabled
          ? `
/*farm-root-start*/
// A server-tree page (an async page below a hydrating layout) rebuilds in the layout's root.
async function createFarmServerTreePageElement(source, pathname${rootPagesStream ? ", rest" : ""}) {
  try {
    return await createFarmServerTreeElement(React, source, {
      load: loadFarmIsolatedBoundary,
      ServerHtml: FarmServerPage,${rootPagesStream ? "\n      rest: rest," : ""}
      // No key: the next page of the same layout updates this one in place, as React Server
      // Components do, instead of unmounting it and building every node again.
    });
  } catch (error) {${rootPagesStream ? "\n    // The whole page comes next, which reports it.\n    if (rest) return null;" : ""}
    console.warn("[Farm.js] Could not rebuild the server tree of " + pathname + "; its server HTML was kept.", error);
    return null;
  }
}
/*farm-root-end*/`
          : "\n/*farm-root-start*/\nasync function createFarmServerTreePageElement() { return null; }\n/*farm-root-end*/"
      }`
    : `/*farm-root-start*/
async function createFarmServerTreePageElement() { return null; }
/*farm-root-end*/`;
  const routeClientGraphRuntime =
    isolatedHydrationEnabled && !rendererIslands
      ? `function wrapFarmRouteClientGraph(element) {
  return wrapFarmIsolatedClientGraph(React, element);
}`
      : `function wrapFarmRouteClientGraph(element) { return element; }`;
  const hasClientRouteSlots = clientRouteSlots.length > 0;
  // A layout the browser renders receives its slots there, too.
  const hasLayoutSlots = hasRouteSlots && layoutRoutes.some((layout) => layout.shouldHydrate);
  clientRouteSlots.forEach((slot, index) => {
    const importPath = toImportPath(slot.modulePath);
    imports.push(`import RouteSlot${index} from "${importPath}";`);
    routeSlotEntries.push(`  {
    name: ${JSON.stringify(slot.name)},
    ownerPattern: ${JSON.stringify(slot.ownerPattern)},
    pattern: ${JSON.stringify(slot.pattern)},
    containerId: ${JSON.stringify(slot.containerId)},
    interception: ${JSON.stringify(slot.interception)},
    fallback: ${JSON.stringify(slot.fallback)},
    Component: RouteSlot${index},
  }`);
  });

  // Full SPA client with hydration for client components
  return `
// Farm.js Client Runtime - SPA with Hydration
${cssImport}
${lazyRoot ? "" : layoutImports}
${rendererClientImports}${
    holdsInteractions || (streamsNavigations && !islandValues && isolatedHydrationEnabled)
      ? `\nimport { holdFarmIslandInteractions } from "@farm.js/core/internal/client-runtime";`
      : ""
  }
${isolatedHydrationImport}
${providerClientCode.imports}
import { createFarmViewportPrefetch } from "@farm.js/core/internal/viewport-prefetch";
import { createClientCancellation, createClientPluginManager, createFarmNavigationScroll, createPluginlessClientRuntime, getFarmIslandValueHeaders, farmContentShown, holdFarmLateClicks, keepFarmPageScroll, scrollToFarmHash, keepFarmIslandValues, installChunkErrorRecovery, installFarmLinkPrefetch, loadFarmTraversedPage, getFarmPrefetchHref, prefetchFarmLink, isFarmBlockedNavigationURL, isFarmCurrentPage, isFarmExternalNavigationURL, getFarmRoutedHref, readFarmLinkNavigateOptions, rememberFarmLinkLocale, rememberFarmRenderedPage, reconcileFarmDocumentHead, runFarmNavigationDelegates, scheduleFarmIslandHydration, createFarmSearchParams, searchParamsToObject, setFarmBasePath, setFarmTrailingSlashPreference, stripFarmBasePath, toFarmPageNavigationURL } from "@farm.js/core/internal/client-runtime";${statusPages.length > 0 ? '\nimport { createFarmStatusPageProps, readFarmStatusRoute } from "@farm.js/core/internal/client-runtime";' : ""}${pageBoundaries ? `\nimport { createFarmPageBoundaryWrapper${islandValues ? ", hasFarmPageFailed" : ""} } from "@farm.js/core/internal/client-runtime";` : ""}${hasClientRouteSlots ? '\nimport { replayFarmQueuedInteraction, saveFarmDocumentHead } from "@farm.js/core/internal/client-runtime";' : ""}${theme ? '\nimport { _hydrateFarmTheme, readFarmDocumentTheme } from "@farm.js/core/internal/client-runtime";' : ""}
import { createFarmDeploymentMismatchError, createFarmDeploymentRequestHeaders, isFarmDeploymentMismatchResponse } from "@farm.js/core/deployment";
${lazyMatcher ? "" : `import { createFarmRouter, isFarmRouteActive${hasClientRouteSlots ? ", matchFarmRoute" : ""} } from "@farm.js/core/router";`}
${clientPluginEntry.imports}
${clientCachePersistence.imports}
${i18nClientRuntime}
// A rewrite shows a page at another URL than its own. Each document's props name the path its page
// rendered at, which finds the page's route while the address bar keeps the requested URL.
let farmRewrittenPage = null;
function setFarmRewrittenPage(props, { pathname, search }) {
  const path = props && !props.__farmCanonicalPath && props.path;
  farmRewrittenPage = typeof path === "string" && path !== pathname ? { pathname, path } : null;
  rememberFarmRenderedPage(props, pathname + search);
}
setFarmRewrittenPage(window.__FARM_PROPS__, window.location);

function getFarmRoutePathname(pathname) {
  const path = farmRewrittenPage && farmRewrittenPage.pathname === pathname ? farmRewrittenPage.path : pathname;
  return ${toRoutePathname("path")};
}
${sameDocumentClientRuntime}
${docsNavigationRuntime}
${docsAdapterRuntime}

${imports.join("\n")}
${generateFarmDocsSearchClientRuntime(docsSearchEnabled, docsSearchModuleId, undefined, lazyRenderer ? "loadFarmRenderer" : undefined)}

${providerClientCode.runtime}

setFarmBasePath(${JSON.stringify(basePath)});
setFarmTrailingSlashPreference(${JSON.stringify(trailingSlash)});
installChunkErrorRecovery();
const farmLoadsAnotherPage = loadFarmTraversedPage();
${clientCachePersistence.init}

${hasPageLoadings ? `${FARM_PAGE_LOADING_CLIENT_SOURCE}\n\n` : ""}// The page modules that hydrate, by their route's \`loader\` index
const farmClientRouteLoaders = [
${routeLoaders.join("\n")}
];
${
  statusPages.length > 0
    ? `// The error and not-found pages that hydrate
const farmStatusPageLoaders = {
${generateFarmStatusPageLoaders(statusPages)}
};
`
    : ""
}${
    errorPages.length > 0
      ? `// Those of them that show in the place of a page that fails in the browser
const farmClientErrorPages = [
${errorPages
  .map(
    ({ key, ...match }) =>
      `  { ...${JSON.stringify(match)}, load: farmStatusPageLoaders[${JSON.stringify(key)}] },`,
  )
  .join("\n")}
];
`
      : ""
  }${generateFarmClientRouteTableRuntime({
    table: clientPages.length > 0,
    docs: clientPages.some((page) => page.docs),
    streamNavigations: islandValues,
    lazyMatcher,
    routeSlots: hasClientRouteSlots,
  })}
${generateClientPageDirectorySource()}

${lazyRendererRuntime}${isolatedHydrationRuntime}
${routeClientGraphRuntime}

${
  hasClientRouteSlots
    ? `const clientRouteSlots = [
${routeSlotEntries.join(",\n")}
];`
    : ""
}

// Layout routes for wrapping client components
const layoutRoutes = [
${layoutRegistrations.join(",\n")}
];

${generateFarmClientRouteMatchSource({
  lazyMatcher,
  dynamicLayouts:
    layoutRoutes.some((layout) => getFarmClientLayoutScope(layout.pattern).dynamicScope) ||
    errorPages.some((page) => page.dynamicScope),
  statusPages: statusPages.length > 0,
  errorPages: errorPages.length > 0,
})}

${layoutComponentsRuntime}/*farm-root-start*/
${FARM_LAYOUT_ELEMENT_CLIENT_SOURCE}
// Wrap a page element with applicable layouts
${
  hasLayoutSlots
    ? createFarmLayoutSlotsSource({
        clientSlots: hasClientRouteSlots
          ? {
              key: "routeSlotKey",
              render: `const registration = findClientRouteSlot(slot);
  if (registration) renderClientRouteSlot(slot, registration, mode);`,
            }
          : undefined,
        carriesIslands: islandValues && isolatedHydrationEnabled,
        isolatedHydration: isolatedHydrationEnabled,
      })
    : ""
}function wrapWithLayouts(pageElement, pathname, params${hasLayoutSlots ? ", layoutSlots" : ""}) {
  const layouts = getApplicableLayouts(pathname);
  let wrapped = pageElement;${
    pageBoundaries
      ? "\n  const wrapWithBoundaries = createFarmPageBoundaries(pathname, params, true);"
      : ""
  }
  
  // Wrap from innermost to outermost (reverse order since layouts are root-first)
  for (let i = layouts.length - 1; i >= 0; i--) {
    const layout = layouts[i];
    if (layout.Component) {${pageBoundaries ? "\n      wrapped = wrapWithBoundaries(wrapped, layout.pattern);" : ""}
      wrapped = createFarmLayoutElement(layout.Component, layout.pattern, wrapped, params${hasLayoutSlots ? ", getFarmLayoutSlotProps(layoutSlots, layout.pattern)" : ""});
    }
  }
  
  return ${pageBoundaries ? "wrapWithBoundaries(wrapped)" : "wrapped"};
}
${
  pageBoundaries
    ? `
// What puts the page's error boundaries around it (client/error-page-boundary.ts). Below a layout
// the browser renders, an error page takes the page's boundary element too.
function createFarmPageBoundaries(pathname, params, inLayouts) {
  return createFarmPageBoundaryWrapper(React, {${
    errorPages.length > 0 ? "\n    errorPages: getApplicableErrorPages(pathname)," : ""
  }
    path: pathname,
    params: params || {},
    wrap: function(page) {
      return inLayouts ? createLayoutPageBoundary({ pageShouldHydrate: true }, page) : page;
    },
  });
}
`
    : ""
}
function createLayoutPageBoundary(route, pageElement, serverHtml${rootPagesStream ? ", rest" : ""}) {
  const props = {
    id: "__farm_page__",
    // Same attributes as the server's page boundary, or React reports a mismatch.
    "data-farm-segment": "page",
    "data-farm-client": route.pageShouldHydrate ? "true" : "false",
    "data-farm-layout-client": "true",
    "data-farm-island": "page",
    "data-farm-island-strategy": route.islandStrategy || "load",
    style: { display: "contents" },
  };
  if (typeof serverHtml === "string") {
    props.suppressHydrationWarning = true;
    props.dangerouslySetInnerHTML = { __html: serverHtml };${
      rootPagesStream
        ? `\n    if (rest?.document) return React.createElement(FarmDocumentPage, { ...props, rest: rest, as: ${serverPage} });
    if (rest) return React.createElement(FarmArrivingPage, { ...props, key: rest.id, rest: rest, as: ${serverPage} });`
        : ""
    }
    return React.createElement(${serverPage}, props);
  }
  return React.createElement("div", props, pageElement);
}
let farmLastRouteState = null;
${
  hasServerTreeLayouts && isolatedHydrationEnabled
    ? `${FARM_SERVER_TREE_LAYOUT_CLIENT_SOURCE}
function farmTreeLayoutsOf(pathname) {
  return getApplicableLayouts(pathname).filter(function(layout) {
    return layout.serverTree === true;
  });
}

function farmTreeLayoutsReady(pathname, params) {
  return farmTreeLayoutsBuilt(farmTreeLayoutsOf(pathname), params);
}

// A hot update to a layout tree's client module renders the route again.
function rerenderFarmTreeLayouts() {
  const route = farmLastRouteState;
  if (!reactRoot || !route) return;
  renderFarmRoute(
    reactRoot,
    createFarmRouteState(route.page, route.pathname, route.params, route.includeLayouts${hasLayoutSlots ? ", route.layoutSlots" : ""}),
  );
}

function prepareFarmTreeLayouts(pathname, params, source, rest) {
  return buildFarmTreeLayouts(
    farmTreeLayoutsOf(pathname),
    params,
    source || document.getElementById("root") || document,
    { load: loadFarmIsolatedBoundary, onUpdate: rerenderFarmTreeLayouts, rest: rest },
  );
}`
    : `function farmTreeLayoutsReady() { return true; }
function farmTreeLayoutsWait() { return false; }
async function prepareFarmTreeLayouts() { return true; }`
}
/*farm-root-end*/

/*farm-root-start*/
// Loads the layouts below the root that wrap a pathname and have not loaded yet. Their modules are
// split from the entry, so a page downloads only the layouts it renders.
function loadFarmClientLayouts(pathname) {
  const pending = [];
  for (const layout of getApplicableLayouts(pathname)) {
    if (layout.Component || !layout.load) continue;
    pending.push(layout.loading || (layout.loading = layout.load().then(function(Component) {
      layout.Component = Component;
    }, function(error) {
      layout.loading = null;
      throw error;
    })));
  }
  return pending.length > 0 ? Promise.all(pending) : null;
}

async function loadRouteComponent(route) {
  if (!route.load) return null;${
    lazyRenderer
      ? `
  // A page component renders with React DOM, which loads beside it (RFC 0010).
  const renderer = loadFarmRenderer();
  if (!route.Component) route.Component = await route.load();
  await renderer;
  return route.Component;`
      : `
  if (route.Component) return route.Component;
  route.Component = await route.load();
  return route.Component;`
  }
}

// The props the server rendered this document with, as the page receives them:
// middleware data arrives as a plain object and is a Map again here.
function reviveServerPageProps(serverProps) {
  if (!serverProps || typeof serverProps !== "object") return {};
  const middleware = serverProps.middleware;
  return middleware && middleware.data && !(middleware.data instanceof Map)
    ? { ...serverProps, middleware: { ...middleware, data: new Map(Object.entries(middleware.data)) } }
    : serverProps;
}

async function createMatchedHydrationRoute(matched, pathname, searchParams, navigationPage, serverProps, layoutSource, hydrationContainer${rootPagesStream ? ", rest" : ""}${hasLayoutSlots ? ", routeSlots = window.__FARM_ROUTE_SLOTS__" : ""}) {
  const hydrateLayouts = hasHydratableLayout(pathname);
  // The layouts load while the page does.
  const layoutsLoading = hydrateLayouts ? loadFarmClientLayouts(pathname) : null;
  // A route that keeps its server HTML returns before awaiting them; its failure is not unhandled.
  if (layoutsLoading) layoutsLoading.catch(function() {});
  const params = matched.params;
  let pageElement = null;${
    lazyRenderer
      ? `
  // Only a route that renders a page or its layouts needs React DOM; one of islands hydrates them.
  if (hydrateLayouts || matched.route.pageShouldHydrate) await loadFarmRenderer();`
      : ""
  }
  // Layouts rendered as server trees rebuild from the HTML that carries them.
  if (hydrateLayouts && !(await prepareFarmTreeLayouts(pathname, params, layoutSource${rootPagesStream ? ", rest" : ""}))) return null;

  if (matched.route.pageShouldHydrate) {
    const Component = await loadRouteComponent(matched.route);
    if (!Component) return null;
    // A programmatic page whose guard and data run only on the server renders
    // from the props the server resolved for this document. Without them (a
    // rejected guard, deferred data) its server-rendered HTML is kept.
    if (Component.__farmServerProps === true) {
      if (!serverProps || serverProps.__farmRoutePropsResolved !== true) return null;
      const props = {
        ...reviveServerPageProps(serverProps),
        searchParams: createFarmSearchParams(serverProps.search ?? searchParams),
      };
      pageElement = ${pageElementSource};
    } else if (typeof Component === "function" && Component.constructor && Component.constructor.name === "AsyncFunction") {
      console.warn(
        "[Farm.js] Skipping hydration for " + pathname +
        ": async server components cannot run in the browser. Server-rendered HTML is preserved."
      );
      return null;
    } else {
      // Keep what the server rendered with, such as middleware data, so the
      // first render matches the HTML. A navigation passes the fetched document's props.
      const props = {
        ...${statusPages.length > 0 ? "createFarmStatusPageProps(reviveServerPageProps(serverProps))" : "reviveServerPageProps(serverProps)"},
        params: params,
        searchParams: createFarmSearchParams(searchParams),
      };
      pageElement = ${pageElementSource};
    }
  } else if (hydrateLayouts) {
    // A navigation passes the page element of the document it fetched, read as it is rather
    // than serialized and parsed again; hydration reads the page in this document.
    const serverPage = document.getElementById("__farm_page__");
    const pageSource = navigationPage === undefined ? serverPage : navigationPage;
    const serverTree = pageSource ? await createFarmServerTreePageElement(pageSource, pathname${rootPagesStream ? ", rest" : ""}) : null;${
      rootPagesStream
        ? `
    if (rest && !serverTree) {
      // A page without a tree is HTML, which gets the rest of it on screen. One whose tree cannot wait
      // for content comes whole.
      if (!pageSource || pageSource.querySelector('script[type="f/tree"]')) return null;
      rest.source = pageSource;
    }`
        : ""
    }
    // A payload-only page (islands mode) has no HTML to fall back to: fetch the whole document.
    if (
      !serverTree &&
      pageSource &&
      pageSource !== serverPage &&
      pageSource.querySelector('script[type="f/tree"][partial]')
    ) {
      return null;
    }
    pageElement = serverTree
      ? // The tree names no component, so its page is the key: another page starts with its own state.
        createLayoutPageBoundary(
          matched.route,
          React.createElement(React.Fragment, { key: matched.route.pattern }, serverTree),
        )
      : createLayoutPageBoundary(matched.route, null, pageSource ? pageSource.innerHTML : ""${rootPagesStream ? ", rest" : ""});
  }

  if (!pageElement) return null;
  if (layoutsLoading) await layoutsLoading;
  if (!hydrateLayouts) {
    ${pageBoundaries && islandValues ? "// A page that failed starts over from its HTML.\n    if (hydrationContainer && hasFarmPageFailed()) return null;\n    " : ""}${isReactRenderer(renderer) ? "if (hydrationContainer) pageElement = restorePagePosition(React, hydrationContainer, pageElement);" : ""}
    return createFarmRouteState(pageElement, pathname, params, false);
  }
  if (matched.route.pageShouldHydrate) {
    pageElement = createLayoutPageBoundary(matched.route, pageElement);
  }
  ${
    hasLayoutSlots
      ? `const layoutSlots = createFarmLayoutSlots(layoutSource || document, routeSlots, farmLastRouteState?.layoutSlots);
  `
      : ""
  }return createFarmRouteState(pageElement, pathname, params, true${hasLayoutSlots ? ", layoutSlots" : ""});
}

function createFarmRouteState(page, pathname, params, includeLayouts${hasLayoutSlots ? ", layoutSlots" : ""}) {
  const layouts = includeLayouts ? getApplicableLayouts(pathname).filter(function(layout) {
    return Boolean(layout.Component);
  }) : [];
  const wrap = function(element) {
    return wrapFarmRouteClientGraph(wrapWithIntegrationProviders(element));
  };
  return {
    element: wrap(includeLayouts ? wrapWithLayouts(page, pathname, params${hasLayoutSlots ? ", layoutSlots" : ""}) : ${pageBoundaries ? "createFarmPageBoundaries(pathname, params, false)(page)" : "page"}),
    ${
      hasLayoutSlots && !isReactRenderer(renderer)
        ? `// For a root that renders the layouts itself.
    layouts: layouts.map(function(layout) {
      return { ...layout, slots: getFarmLayoutSlotProps(layoutSlots, layout.pattern) };
    }),`
        : "layouts,"
    }
    page,
    params,
    pathname,
    includeLayouts,
    wrap,${hasLayoutSlots ? "\n    layoutSlots," : ""}
  };
}

${
  rootPagesStream
    ? `// The route on screen with the not-found page of a late notFound() in its page's place, as a document
// shows it (late-navigation-recovery.ts), which brings the tag for robots itself.
function showFarmLateNotFound(state, route, page, ofDocument = false) {
  if (!ofDocument) {
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex";
    document.head.appendChild(robots);
  }
  return createFarmRouteState(
    createLayoutPageBoundary(route, null, page.innerHTML),
    state.pathname,
    state.params,
    true,${hasLayoutSlots ? "\n    state.layoutSlots," : ""}
  );
}

`
    : ""
}${
    rootPagesStream
      ? `// Late content with this digest is no failure (late-navigation-recovery.ts).
const farmHydrationOptions = {
  onRecoverableError(error) {
    if (error?.digest === "${FARM_LATE_PAGE_DIGEST}") return;
    (globalThis.reportError || console.error)(error);
  },
};
`
      : ""
  }function hydrateFarmRoute(container, route) {
  farmLastRouteState = route;${hasLayoutSlots ? "\n  updateFarmLayoutSlots(route.layoutSlots);" : ""}
  ${
    getFarmRendererCapabilities(renderer).hydrationFallback
      ? `try {
    ${hydrateFarmRouteCall}
  } catch (error) {
    // The renderer opted in with capabilities.hydrationFallback, as development always does. The
    // page still works, but the server's DOM, focus, and typed input are gone, so say so.
    console.error("[Farm.js] Hydration error; rendering the page on the client instead:", error);
    const root = createRoot(container);
    renderFarmRoute(root, route);
    return root;
  }`
      : hydrateFarmRouteCall
  }
}

function renderFarmRoute(root, route) {
  farmLastRouteState = route;${hasLayoutSlots ? "\n  updateFarmLayoutSlots(route.layoutSlots);" : ""}
  if (route.layouts.length > 0 && typeof root.renderRoute === "function") root.renderRoute(route);
  else root.render(route.element);
}
/*farm-root-end*/

${
  hasClientRouteSlots
    ? `/*farm-router-start*/
function matchesRoutePrefix(pathname, pattern) {
  return pattern === "/" ||
    isFarmRouteActive(pattern, getFarmRoutePathname(pathname), { exact: false });
}

function matchInterceptedRouteSlot(pathname, from) {
  for (const slot of clientRouteSlots) {
    if (!slot.interception || !matchesRoutePrefix(from, slot.ownerPattern)) continue;
    const params = matchFarmRoute(slot.pattern, getFarmRoutePathname(pathname));
    if (params !== null) return { slot: slot, params: params };
  }
  return null;
}

/*farm-router-end*/
function routeSlotKey(slot) {
  return slot.ownerPattern + ":" + slot.name;
}

function findClientRouteSlot(slot) {
  return clientRouteSlots.find(function(candidate) {
    return candidate.name === slot.name &&
      candidate.ownerPattern === slot.ownerPattern &&
      candidate.pattern === slot.pattern &&
      candidate.interception === slot.interception &&
      candidate.fallback === slot.fallback;
  });
}
`
    : `/*farm-router-start*/
const activeRouteInterception = null;
const matchInterceptedRouteSlot = () => null;
const findClientRouteSlot = () => undefined;
const renderRouteInterception = () => false;
const clearRouteInterception = () => false;
/*farm-router-end*/`
}

/**
 * The page props a fetched document embeds in its bootstrap script, which a
 * client navigation does not execute. The JSON ends at the first statement
 * boundary where it parses, so the separator inside a string cannot cut it.
 */
/*farm-router-start*/
function readPagePropsPayload(doc) {
  const prefix = "window.__FARM_PROPS__=";
  const separator = ";window.__FARM_INTEGRATION_API_MANIFEST__=";
  for (const script of doc.querySelectorAll("script:not([src])")) {
    const source = script.textContent || "";
    if (!source.startsWith(prefix)) continue;
    for (
      let end = source.indexOf(separator, prefix.length);
      end !== -1;
      end = source.indexOf(separator, end + 1)
    ) {
      try {
        return JSON.parse(source.slice(prefix.length, end));
      } catch {
        // The separator was inside a string value; try the next one.
      }
    }
  }
  return undefined;
}

function readRouteSlotPayload(doc) {
  const script = doc.getElementById("__farm_route_slots_data__");
  if (!script?.textContent) return [];
  try {
    const parsed = JSON.parse(script.textContent);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * The settled defer() values a fetched document writes after its body, which a client
 * navigation does not execute either. Undefined when the document has none.
 */
function readDeferredDataPayload(doc) {
  const prefix = "window.__FARM_DEFERRED_DATA__=";
  for (const script of doc.querySelectorAll("script:not([src])")) {
    const source = (script.textContent || "").trim();
    if (!source.startsWith(prefix)) continue;
    try {
      return JSON.parse(source.slice(prefix.length).replace(/;$/, ""));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/*farm-router-end*/
// defer() values arrive as references, settled by the snapshot the server writes once the
// document has rendered, and revived as promises the way development revives them. The page
// and its slots share one id space. The server writes references only with a snapshot, so a
// document without one has nothing to revive and never loads the reviver.
async function reviveFarmDeferredPayload(page, slots, settlements) {
  if (!settlements) return { page: page, slots: slots };
  const { reviveDeferredData } = await import("@farm.js/core/deferred");
  return reviveDeferredData({ page: page, slots: slots }, settlements);
}

/*farm-router-start*/
function readFarmDocumentPayload(doc) {
  return reviveFarmDeferredPayload(
    readPagePropsPayload(doc),
    readRouteSlotPayload(doc),
    readDeferredDataPayload(doc),
  );
}

/*farm-router-end*/
${hasRouteSlots ? FARM_SAME_SLOT_PAGE_SOURCE : ""}${
    hasClientRouteSlots
      ? `const routeSlotRoots = new Map();
const routeSlotContainers = new Map();

function hasRouteSlotRoot(container) {
  return Array.from(routeSlotRoots.keys()).some(function(key) {
    return routeSlotContainers.get(key) === container;
  });
}

function unmountRouteSlot(key) {
  try { routeSlotRoots.get(key).unmount(); } catch {}
  routeSlotRoots.delete(key);
}

/*farm-router-start*/
let activeRouteInterception = null;

function resetRouteSlotRoots() {
  for (const root of routeSlotRoots.values()) {
    try { root.unmount(); } catch {}
  }
  routeSlotRoots.clear();
  activeRouteInterception = null;
}

// Before a navigation swaps: unmounts the slots that show another page next. The others keep
// their root.
function releaseRouteSlotRoots(nextSlots) {
  const find = function(slots, key) {
    return (slots || []).find(function(slot) { return routeSlotKey(slot) === key; });
  };
  for (const key of Array.from(routeSlotRoots.keys())) {
    if (!isSameFarmSlotPage(find(window.__FARM_ROUTE_SLOTS__, key), find(nextSlots, key))) unmountRouteSlot(key);
  }
  activeRouteInterception = null;
}

// After it: unmounts the slots that left the page with their layout.
function dropDetachedRouteSlotRoots() {
  for (const key of Array.from(routeSlotRoots.keys())) {
    if (!routeSlotContainers.get(key).isConnected) unmountRouteSlot(key);
  }
}

/*farm-router-end*/
function renderClientRouteSlot(slot, registration, mode) {
  const container = document.getElementById(slot.containerId);
  if (!container || !registration?.Component) return false;
  const key = routeSlotKey(slot);
  const existingRoot = routeSlotRoots.get(key);
  const props = slot.props && typeof slot.props === "object" ? { ...slot.props } : {};
  props.searchParams = createFarmSearchParams(props.searchParams ?? {});
  const element = wrapFarmRouteClientGraph(
    wrapWithIntegrationProviders(React.createElement(registration.Component, props)),
  );

  if (mode === "hydrate") {
    // The slot stayed on screen through a navigation: it takes its new props.
    if (existingRoot) {
      existingRoot.render(element);
      return true;
    }
    const root = hydrateRoot(container, element);
    routeSlotRoots.set(key, root);
    routeSlotContainers.set(key, container);
    return true;
  }

  if (existingRoot) {
    try { existingRoot.unmount(); } catch {}
    routeSlotRoots.delete(key);
  } else {
    container.replaceChildren();
  }
  const root = createRoot(container);
  root.render(element);
  routeSlotRoots.set(key, root);
  routeSlotContainers.set(key, container);
  return true;
}

// The document's pre-hydration hold keeps clicks and submits until what they target hydrates, as in
// development. A hydrated route slot stops holding its own and replays what it held, as the page's
// scheduler does for the page.
function replayPreHydrationClicks(container) {
  container.dataset.farmIslandHydrated = "true";
  const queue = Array.isArray(window.__FARM_PREHYDRATION_CLICK_QUEUE__)
    ? window.__FARM_PREHYDRATION_CLICK_QUEUE__
    : [];
  const held = queue.filter(function(item) {
    return item && item.target instanceof Element && container.contains(item.target);
  });
  if (held.length === 0) return;
  queue.splice(0, queue.length, ...queue.filter(function(item) { return held.indexOf(item) === -1; }));
  for (const item of held) {
    setTimeout(function() {
      if (item.target.isConnected) replayFarmQueuedInteraction(item.target, item.kind);
    }, 0);
  }
}

function hydrateInitialRouteSlots() {
  const slots = Array.isArray(window.__FARM_ROUTE_SLOTS__)
    ? window.__FARM_ROUTE_SLOTS__
    : [];
  for (const slot of slots) {
    const registration = findClientRouteSlot(slot);
    if (!registration) continue;
    try {
      if (renderClientRouteSlot(slot, registration, "hydrate")) {
        replayPreHydrationClicks(document.getElementById(slot.containerId));
      }
    } catch (error) {
      console.warn("[Farm.js] Could not hydrate route slot:", slot.name, error);
    }
  }
}

/*farm-router-start*/
function renderRouteInterception(slot, registration, from, nextDocument) {
  const container = document.getElementById(slot.containerId);
  if (!container || !registration?.Component) return false;
  const key = routeSlotKey(slot);
  const previousSlot = (window.__FARM_ROUTE_SLOTS__ || []).find(function(candidate) {
    return routeSlotKey(candidate) === key;
  }) || null;
  const previousHtml = container.innerHTML;

  const restoreHead = saveFarmDocumentHead();
  reconcileFarmDocumentHead(nextDocument);
  if (!renderClientRouteSlot(slot, registration, "render")) return false;
  activeRouteInterception = {
    from: from,
    key: key,
    slot: slot,
    previousSlot: previousSlot,
    previousHtml: previousHtml,
    restoreHead: restoreHead,
  };
  return true;
}

function clearRouteInterception(destination) {
  if (!activeRouteInterception) return false;
  const active = activeRouteInterception;
  activeRouteInterception = null;
  active.restoreHead();
  const root = routeSlotRoots.get(active.key);
  if (root) {
    try { root.unmount(); } catch {}
    routeSlotRoots.delete(active.key);
  }
  const container = document.getElementById(active.slot.containerId);
  if (container) {
    container.innerHTML = active.previousHtml;
    if (active.previousSlot) {
      const registration = findClientRouteSlot(active.previousSlot);
      if (registration) {
        try {
          renderClientRouteSlot(active.previousSlot, registration, "hydrate");
        } catch {}
      }
    }
  }
  return destination === active.from;
}

/*farm-router-end*/`
      : ""
  }
// State
let reactRoot = null;
let reactRootContainer = null;${
    islandValues
      ? `
// The page a page root shows, for a refresh to render again in it.
let farmPageRootKey = null;
function getFarmPageRootKey(matched, pathname) {
  return JSON.stringify([matched.route.pattern, pathname]);
}`
      : ""
  }
let isHydrated = false;
let pendingPageHydrationController = null;

function setFarmReactRoot(root, container${islandValues ? ", pageKey = null" : ""}) {
  reactRoot = root;
  reactRootContainer = container;${islandValues ? "\n  farmPageRootKey = pageKey;" : ""}
}

function setFarmHydrated() {
  isHydrated = true;
}

// The document's head script holds clicks and submits until the page hydrates. Once the first
// hydration settles it holds nothing more, as in development: each root that hydrated replayed
// what it held, and a navigation's page renders in a React root that takes its own clicks.
function markFarmHydrated() {
  if (window.__FARM_HYDRATED__ !== false) return;
  window.__FARM_HYDRATED__ = true;
  document.documentElement.dataset.farmHydrated = "true";
}

${generateUniversalRouterStateRuntime(streamsNavigations)}

function cancelPendingPageHydration() {
  pendingPageHydrationController?.abort();
  pendingPageHydrationController = null;
}

function resetReactRoot() {
  cancelPendingPageHydration();
  if (!reactRoot) return;
  reactRoot.unmount();
  reactRoot = null;
  reactRootContainer = null;
  isHydrated = false;
}

${startsEarly || rootPagesStream ? FARM_DOCUMENT_PARSED_RUNTIME : ""}${
    startsEarly
      ? `// A deferred reference in the payload, settled by the snapshot that follows the body.
function hasFarmDeferredReference(value) {
  if (!value || typeof value !== "object") return false;
  if (typeof value.$farmDeferred === "string") return true;
  return Object.values(value).some(hasFarmDeferredReference);
}

`
      : ""
  }// The route with the not-found page in its page's place: server HTML, which doesn't hydrate.
function withoutFarmPage(matched) {
  return { ...matched, route: { ...matched.route, pageShouldHydrate: false, hasIsolatedClientBoundaries: true } };
}

// Hydrate client components
async function hydrate() {
  await window.__FARM_PPR_REFRESH_PROMISE__;
  // A PPR refresh that is still retrying must not replace DOM once hydration starts.
  window.__FARM_PPR_HYDRATING__ = true;
  await farmClientRuntime.start();

  // The route table, when the document named no entries for this URL.
  await farmClientRoutesBoot;
  const pathname = window.location.pathname;
  let matched = matchRoute(pathname);
  ${
    startsEarly || rootPagesStream
      ? `${
          rootPagesStream
            ? `// The layouts of a page that the server renders hydrate while it streams (createFarmDocumentRest).
  if (matched && !matched.route.pageShouldHydrate && hasHydratableLayout(pathname)) {
    await farmShellParsed();
  } else `
            : ""
        }if (
    !matched ||
    !matched.route.hasIsolatedClientBoundaries ||
    matched.route.pageShouldHydrate ||
    hasHydratableLayout(pathname)${startsEarly ? " ||\n    hasFarmDeferredReference(window.__FARM_ROUTE_SLOTS__)" : ""}
  ) {
    await farmDocumentParsed();${islandValues ? "\n    await farmContentShown();" : ""}
  }
  if (window.__FARM_PAGE_LEFT__) {
    // A link opened another page before this one ended, and that navigation hydrated it. The
    // islands of a layout it kept still waited here.
    ${
      isolatedHydrationEnabled
        ? "if (!hasHydratableLayout(window.location.pathname)) await hydrateFarmIsolatedClientBoundaries(document);\n    "
        : ""
    }return;
  }`
      : ""
  }
  // The snapshot follows the body: this entry runs after it, or waited for it above.
  const initialPayload = await reviveFarmDeferredPayload(
    window.__FARM_PROPS__,
    window.__FARM_ROUTE_SLOTS__,
    window.__FARM_DEFERRED_DATA__,
  );
  window.__FARM_PROPS__ = initialPayload.page;
  window.__FARM_ROUTE_SLOTS__ = initialPayload.slots;
${
  lazyRenderer
    ? `  // React DOM and islx load with what first renders or hydrates, not here (RFC 0010): a root
  // that waits for its trigger, or a navigation that swaps its page in, does not wait for them.
`
    : ""
}
  if (await hydrateFarmDocsAdapterRuntime()) {
    return;
  }

  ${hasClientRouteSlots ? "hydrateInitialRouteSlots();" : ""}

  if (!matched) {
    return;
  }

  // A late notFound() put the not-found page in this page's place (late-navigation-recovery.ts).
  // The page stays server HTML, so only the layouts and islands around it hydrate.
  const lateNotFound = document.documentElement.dataset.farmLateNotFound === "true";
  if (lateNotFound) matched = withoutFarmPage(matched);

  ${
    isolatedHydrationEnabled
      ? `if (
    matched.route.hasIsolatedClientBoundaries &&
    !matched.route.pageShouldHydrate &&
    !hasHydratableLayout(pathname)
  ) {
    // Not cancelled by a navigation: an island it removes is disposed with its DOM, and one in a
    // layout it keeps still waits for its trigger, with any click it already holds.
    const hydrationSession = await farmClientRuntime.beginHydration({
      container: document.getElementById("root") || document.body,
      mode: "hydrate",
    });
    // Each island reports and recovers its own failure, so this resolves once they are live.
    await hydrateFarmIsolatedClientBoundaries(document);
    await farmClientRuntime.completeHydration(hydrationSession);
    return;
  }`
      : `if (lateNotFound && !hasHydratableLayout(pathname)) return;`
  }
  
  const rootContainer = document.getElementById("root");
  const container = hasHydratableLayout(pathname)
    ? rootContainer
    : document.getElementById("__farm_page__") || rootContainer;
  if (!container) {
    console.error("[Farm.js] No root element found");
    return;
  }
  
  const pageHydration = scheduleFarmRouteHydration(matched, pathname, container, window.__FARM_PROPS__);
  ${
    isolatedHydrationEnabled
      ? `// Not cancelled with the page: a navigation disposes the islands it removes, and one in a
  // layout it keeps still waits for its trigger, as on a page of islands only.
  const isolatedHydration =
    ${rendererIslands ? "" : "!hasHydratableLayout(pathname) &&\n    "}document.querySelector('f-island[src]')
      ? hydrateFarmIsolatedClientBoundaries(document)
      : Promise.resolve();
  await Promise.all([pageHydration, isolatedHydration]);`
      : "await pageHydration;"
  }
}

// Hydrates the route's page or layout root in \`container\` when its strategy is due: at once, or
// on its idle, visible or interaction trigger (RFC 0003, section 11). The first load schedules it,
// and so does a navigation that swaps a page into a root that never hydrated (RFC 0011): nothing
// in that root ran, so it waits for the next page's trigger as a first load of that page would.
function scheduleFarmRouteHydration(
  matched,
  pathname,
  container,
  serverProps,
  search = window.location.search,
) {
  container.dataset.farmIsland = "page";
  container.dataset.farmIslandStrategy = matched.route.islandStrategy || "load";

  const hydrationController = new AbortController();
  pendingPageHydrationController = hydrationController;
  return scheduleFarmIslandHydration({
    container,
    strategy: matched.route.islandStrategy,
    signal: hydrationController.signal,
    hydrate: async function() {
      if (hydrationController.signal.aborted || !container.isConnected) return;
      // The address names another page once a modal is open over this one, or while Back loads.
      const shownSearch = window.location.pathname === pathname ? window.location.search : search;
      const searchParams = searchParamsToObject(new URLSearchParams(shownSearch));
      const shouldHydrate = !isHydrated && Boolean(container.innerHTML.trim());
      // The code that renders the root loads when its strategy is due (RFC 0013).
      const farmRoot = await loadFarmRoot();
      if (hydrationController.signal.aborted || !container.isConnected) return;${
        rootPagesStream
          ? `
      let rest = shouldHydrate && document.readyState === "loading" && !matched.route.pageShouldHydrate
        ? createFarmDocumentRest()
        : undefined;`
          : ""
      }
      ${rootPagesStream ? "let" : "const"} routeState = await farmRoot.createMatchedHydrationRoute(
        matched,
        pathname,
        searchParams,
        undefined,
        serverProps,
        undefined,
        shouldHydrate ? container : undefined,${rootPagesStream ? "\n        rest," : ""}
      );${
        rootPagesStream
          ? `
      // A tree that cannot wait for content, or a page that called notFound() by now.
      if (rest && (!routeState || document.documentElement.dataset.farmLateNotFound === "true")) {
        await farmDocumentParsed();
        if (hydrationController.signal.aborted || !container.isConnected) return;
        if (document.documentElement.dataset.farmLateNotFound === "true") matched = withoutFarmPage(matched);
        rest = undefined;
        routeState = await farmRoot.createMatchedHydrationRoute(
          matched,
          pathname,
          searchParams,
          undefined,
          serverProps,
          undefined,
          container,
        );
      }`
          : ""
      }
      if (!routeState) return;
      const hydrationSession = await farmClientRuntime.beginHydration({
        container,
        mode: shouldHydrate ? "hydrate" : "render",
      });

      try {
        // A navigation replaced this route before it hydrated. Like a superseded
        // navigation, that is not a failure, so error hooks never see it.
        if (hydrationController.signal.aborted || !container.isConnected) return;
        if (shouldHydrate) {
          reactRoot = farmRoot.hydrateFarmRoute(container, routeState);
          reactRootContainer = container;${
            islandValues
              ? "\n          farmPageRootKey = getFarmPageRootKey(matched, pathname);"
              : ""
          }${
            rootPagesStream
              ? `
          // Late notFound(): see late-navigation-recovery.ts.
          if (rest) window.__FARM_SHOW_LATE_PAGE__ = function(content) {
            const page = document.createElement("div");
            page.append(content);
            farmRoot.renderFarmRoute(reactRoot, showFarmLateNotFound(routeState, matched.route, page, true));
          };`
              : ""
          }
          isHydrated = true;
        } else {
          if (!reactRoot) {
            reactRoot = createRoot(container);
            reactRootContainer = container;
          }
          farmRoot.renderFarmRoute(reactRoot, routeState);
        }
        await farmClientRuntime.completeHydration(hydrationSession);
      } catch (error) {
        await farmClientRuntime.failHydration(hydrationSession, error);
        console.error("[Farm.js] Hydration error:", error);
      }
    },
  }).finally(function() {
    if (pendingPageHydrationController === hydrationController) {
      pendingPageHydrationController = null;
    }
  });
}

// The code that renders a page or layout root, which islands mode's web build loads on demand
// (RFC 0013) and every other client has here.
/*farm-root-stub-start*/
function loadFarmRoot() {
  return Promise.resolve({ ${FARM_ROOT_MODULE_EXPORTS.join(", ")} });
}
/*farm-root-stub-end*/

/*farm-router-start*/
${
  preloadOnNavigation
    ? `// Only a plain document with an immediate entry saved the renderer URLs. Fetch them
// once, leaving each island's own module and hydration to its trigger.
let farmRendererEntry = document.querySelector('script[type="module"][src][data-farm-renderer]');
function preloadFarmNavigationRenderer() {
  for (const file of farmRendererEntry.dataset.farmRenderer.split(" ")) {
    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.href = new URL(file, farmRendererEntry.src).href;
    link.fetchPriority = "low";
    document.head.append(link);
  }
  delete farmRendererEntry.dataset.farmRenderer;
  farmRendererEntry = null;
}
`
    : `const farmRendererEntry = null;
function preloadFarmNavigationRenderer() {}
`
}
// A layout boundary is the same layout when its key matches. The key has the layout's params in it,
// so a layout whose params change renders again. Without a key, the pattern names it.
function getLayoutIdentity(boundary) {
  return boundary.getAttribute("data-farm-layout-key") || boundary.getAttribute("data-farm-layout-pattern");
}

function findLayoutBoundary(root, pattern) {
  const boundaries = root?.querySelectorAll?.('[data-farm-layout-boundary="true"]') || [];
  for (const boundary of boundaries) {
    if (getLayoutIdentity(boundary) === pattern) return boundary;
  }
  return null;
}

function getLayoutPatterns(root) {
  return Array.from(root?.querySelectorAll?.('[data-farm-layout-boundary="true"]') || [])
    .map(getLayoutIdentity)
    .filter(Boolean);
}

${
  islandValues
    ? `// A segment response leaves out the layouts the browser said it shows. It fits this page only if
// the page still shows each of them, at the same depth.
function fitsSegmentResponse(currentRoot, nextRoot) {
  const nextBoundaries = Array.from(nextRoot.querySelectorAll('[data-farm-layout-boundary="true"]'));
  const lastKept = nextBoundaries.map(function(boundary) {
    return boundary.getAttribute("data-farm-layout-kept") === "true";
  }).lastIndexOf(true);
  if (lastKept === -1) return true;
  const current = getLayoutPatterns(currentRoot);
  for (let index = 0; index <= lastKept; index++) {
    if (current[index] !== getLayoutIdentity(nextBoundaries[index])) return false;
  }
  return true;
}`
    : ""
}

${FARM_NAVIGATION_SCRIPT_SOURCE}${createFarmHoistedTagsSource(isReactRenderer(renderer))}

function activateNavigationScripts(root) {
  for (const script of Array.from(root?.querySelectorAll?.("script") || [])) {
    script.replaceWith(createFarmNavigationScript(script));
  }
}

${streamsNavigations ? createFarmNavigationStreamSource(isolatedHydrationEnabled) : ""}${rootPagesStream ? `\n\n${createFarmRootPageStreamSource(isolatedHydrationEnabled)}` : ""}

// Suspense content streams, so a fresh response holds its fallback where the live DOM holds the
// result. Compare without it.
function removeSuspenseContent(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  const comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  let depth = 0;
  let start = null;
  for (const comment of comments) {
    if (comment.data === "$" || comment.data === "$?" || comment.data === "$!") {
      if (depth++ === 0) start = comment;
    } else if (comment.data === "/$" && depth > 0 && --depth === 0) {
      const range = document.createRange();
      range.setStartAfter(start);
      range.setEndBefore(comment);
      range.deleteContents();
      start.data = "$";
    }
  }
}

// A layout's own server output, without what it wraps and without its islands' DOM, which live
// always differs from fresh HTML. It keeps each island's props, so new props count as a change.
function getLayoutShell(root, patterns, index) {
  const shell = findLayoutBoundary(root, patterns[index])?.cloneNode(true);
  if (!shell) return null;
  const inner = index + 1 < patterns.length
    ? findLayoutBoundary(shell, patterns[index + 1])
    : shell.querySelector("#__farm_page__");
  inner?.replaceChildren();${
    hasRouteSlots
      ? `
  // A slot changes on its own.
  shell.querySelectorAll("[data-farm-route-slot]").forEach(function(slot) { slot.replaceChildren(); });`
      : ""
  }
  return readServerMarkup(shell);
}

function readServerMarkup(shell) {
  removeSuspenseContent(shell);
  shell.querySelectorAll("script").forEach(function(script) {
    if (script.type !== "f/props") return script.remove();
    Array.from(script.attributes).forEach(function(attribute) {
      if (attribute.name !== "type") script.removeAttribute(attribute.name);
    });
  });
  shell.querySelectorAll("f-island").forEach(function(island) {
    island.replaceChildren();
    Array.from(island.attributes).forEach(function(attribute) {
      island.removeAttribute(attribute.name);
    });
  });
  return shell.innerHTML;
}

${islandValues ? FARM_REFRESH_FIELDS_SOURCE : ""}${
    hasRouteSlots
      ? createFarmNavigationSlotsSource({
          carriesIslands: islandValues && isolatedHydrationEnabled,
          isolatedHydration: isolatedHydrationEnabled,
          activateScripts: "activateNavigationScripts",
        })
      : ""
  }function replaceSharedLayoutBoundary(currentRoot, nextRoot, refresh = false${hasRouteSlots ? ", nextRouteSlots = []" : ""}${islandValues ? ", livePage = null" : ""}) {
  const currentPatterns = getLayoutPatterns(currentRoot);
  const nextPatterns = getLayoutPatterns(nextRoot);
  let sharedCount = 0;
  while (
    sharedCount < currentPatterns.length &&
    sharedCount < nextPatterns.length &&
    currentPatterns[sharedCount] === nextPatterns[sharedCount] &&
    // A refresh renders every layout again: start at the first one whose output changed.
    (!refresh ||
      getLayoutShell(currentRoot, currentPatterns, sharedCount) ===
        getLayoutShell(nextRoot, nextPatterns, sharedCount))
  ) sharedCount++;

  const nextTreeRoot = nextPatterns.length
    ? findLayoutBoundary(nextRoot, nextPatterns[0])
    : nextRoot.querySelector("#__farm_page__");
  const findTarget = function(root, patterns) {
    return sharedCount < patterns.length
      ? findLayoutBoundary(root, patterns[sharedCount])
      : root.querySelector("#__farm_page__");
  };
  ${hasRouteSlots ? "let" : "const"} currentTarget = findTarget(currentRoot, currentPatterns);
  ${hasRouteSlots ? "let" : "const"} nextTarget = findTarget(nextRoot, nextPatterns);

  if (!currentTarget || !nextTarget) return false;${
    hasRouteSlots
      ? `
  let currentSlots = listFarmRouteSlots(currentRoot, currentTarget);
  let nextSlots = listFarmRouteSlots(nextRoot, nextTarget);
  while (!hasSameFarmRouteSlots(currentSlots, nextSlots)) {
    if (sharedCount-- === 0) return false;
    currentTarget = findTarget(currentRoot, currentPatterns);
    nextTarget = findTarget(nextRoot, nextPatterns);
    currentSlots = listFarmRouteSlots(currentRoot, currentTarget);
    nextSlots = listFarmRouteSlots(nextRoot, nextTarget);
  }
  const changedSlots = listFarmChangedSlots(currentSlots, nextSlots, function(slot) {
    return ${hasClientRouteSlots ? "hasRouteSlotRoot(slot)" : "false"};
  }, readServerMarkup);`
      : ""
  }${
    islandValues
      ? `
  if (livePage && currentTarget === livePage) {${
    hasRouteSlots
      ? `
    adoptFarmParsedNodes(nextRoot);
    swapFarmRouteSlots(changedSlots, nextRouteSlots, refresh);`
      : ""
  }
    // No layout changed, and the page renders again in the root it has: nothing moves.
    nextRoot.replaceChildren();
    return livePage;
  }
  // The page's new HTML gives its place in the new layout to the page on screen.
  const pagePlace = livePage ? nextTarget.querySelector("#__farm_page__") : null;
  if (pagePlace) pagePlace.replaceChildren();
  // A refresh renders the same layouts again: their fields keep what was typed, and the focus.
  const fields = refresh ? captureFarmServerFields(currentTarget) : null;`
      : ""
  }
  ${
    isolatedHydrationEnabled
      ? `${
          islandValues
            ? `// A refresh keeps the islands still on the page, with their state and new props.
  if (refresh) farmIsolatedHydrationRuntime.carryOver(currentTarget, nextTarget);
  `
            : ""
        }disposeFarmIsolatedClientBoundaries(currentTarget);`
      : ""
  }
  // After the comparison: a noscript turned to text serializes escaped in the parsed document.
  adoptFarmParsedNodes(nextRoot);
  ${hasRouteSlots ? "swapFarmRouteSlots(changedSlots, nextRouteSlots, refresh);\n  " : ""}currentTarget.replaceWith(nextTarget);${
    islandValues
      ? `
  if (pagePlace) {
    // Its scripts ran when it loaded.
    activateNavigationScripts(nextTarget);
    pagePlace.replaceWith(livePage);
  }
  if (fields) restoreFarmServerFields(fields, nextTarget);
  if (!pagePlace) `
      : "\n  "
  }activateNavigationScripts(nextTarget);
  if (nextTreeRoot && nextTreeRoot !== nextTarget) nextTreeRoot.remove();
  dropFarmKeptLayouts(nextRoot);

  if (nextRoot.childNodes.length) {
    const support = document.createElement("div");
    support.hidden = true;
    support.dataset.farmFragmentSupport = "true";
    while (nextRoot.firstChild) {
      const node = nextRoot.firstChild;
      // React's staged Suspense content stays in the root, where a later flush of a streamed
      // navigation reveals it; React removes it then.
      if (isFarmLateContent(node)) {
        currentRoot.appendChild(node);
        activateNavigationScripts(node);
      } else {
        support.appendChild(node);
      }
    }
    document.body.appendChild(support);
    activateNavigationScripts(support);
    setTimeout(function() { support.remove(); }, 0);
  }
  return nextTarget;
}

// SPA Router
const spaRouter = {
${generateUniversalRouterStateProperties(streamsNavigations, islandValues)}
  prefetchCache: new Map(),
${
  (startsEarly || rootPagesStream) && !islandValues
    ? `  // Links open documents until the one on screen has arrived. The next page then shows as it
  // streams, where a client navigation waits for all of it, and this one stops.
  documentNavigationWhileLoading: true,
`
    : ""
}${
    islandValues
      ? `  // Islands mode: navigations name the layouts on screen, and say when this page renders the
  // next one in its own React root; the server leaves out what the browser keeps or rebuilds.
  partialNavigationHeaders: function() {
    const root = document.getElementById("root") || document.body;
    const layouts = ${hasRouteSlots ? "root.querySelector('[data-farm-route-slot]') ? [] : " : ""}getLayoutPatterns(root);${hasRouteSlots ? "\n    // A layout with a slot arrives whole, for the slot's next page." : ""}
    // Only a root React owns rebuilds the next page from its tree. One that has not hydrated
    // swaps the next page's HTML in and keeps waiting (swapContent), without React DOM.
    const rendersTree = Boolean(reactRoot) && reactRootContainer === root;
    return {
      ...(layouts.length ? { "F-Layouts": JSON.stringify(layouts) } : {}),
      ...(rendersTree ? { "F-Render": "tree" } : {}),
    };
  },
`
      : ""
  }
  navigate: async function(href, options = {}) {
    // Back and Forward ask for the URL their history entry already shows.
    const requested = new URL(href, window.location.href);
    const url = options.action === "pop" ? requested : toFarmPageNavigationURL(requested);
    if (isFarmBlockedNavigationURL(url)) return;
    if (isFarmExternalNavigationURL(url, window.location.origin)) {
      this.cancelActiveNavigation();
      if (options.replace || options.action === "replace") window.location.replace(href);
      else window.location.href = href;
      return;
    }
    // Another locale's page loads as a document, so the page and its catalog change together.
    if (
      isFarmDocsPath(url.pathname) ||
      (!options.refresh && options.action !== "pop" && isFarmLocaleChange(url))
    ) {
      this.cancelActiveNavigation();
      if (options.replace || options.action === "replace") window.location.replace(href);
      else window.location.href = href;
      return;
    }

    const action = options.action || (options.replace ? "replace" : "push");
    const to = url.pathname + url.search;
    if (!options.refresh && action !== "pop" && to === this.currentPath) {
      this.cancelActiveNavigation();
      // Back or Forward moved the address already, and its page has not arrived.
      const elsewhere = window.location.pathname + window.location.search !== to;
      const moves = elsewhere || url.hash !== window.location.hash;
      if (moves) {
        const pageState = options.state === undefined && !elsewhere
          ? window.history.state?.[FARM_PAGE_STATE_KEY]
          : options.state;
        this.writeHistoryEntry(action, to, pageState, url, "url-search", true, elsewhere ? null : undefined);
        this.awaitsTraversedPage = false;
      }
      // The hash getter is empty for a trailing "#", which still scrolls to the top.
      if (options.scroll !== false && (moves || url.href.includes("#"))) scrollToFarmHash(url.hash);
      return;
    }
    if (action === "pop" && to === this.currentPath) {
      this.cancelActiveNavigation();
      this.currentHistoryIndex = readHistoryIndex(options.popState);
      this.currentHistoryState = options.popState;
      this.awaitsTraversedPage = false;
      return;
    }
    
    if (
      this.documentNavigationWhileLoading &&
      !options.refresh &&
      action !== "pop" &&
      document.readyState === "loading"
    ) {
      this.cancelActiveNavigation();
      if (action === "push") window.location.assign(requested.href);
      else window.location.replace(requested.href);
      return;
    }

    // The first navigation that matches a route waits for the client route table; a prefetch
    // usually loaded it already (generateFarmClientRouteTableRuntime). Without it (a deployment
    // that removed it, a network error), a document navigation is the safe fallback.
    const routeTable = loadFarmClientRouteTable();
    if (routeTable) {
      if (farmPrefetchWhileRouteTableLoads && !options.refresh) {
        if (this.requestPage) this.requestPage(to);
        else this.prefetch(url.href);
      }
      try {
        await routeTable;
      } catch (error) {
        console.warn("[Farm.js] Could not load the client route table; navigating to " + href + " in full.", error);
        if (action === "push") window.location.assign(requested.href);
        else window.location.replace(requested.href);
        return;
      }
    }
    const pathname = url.pathname;
    const matched = matchRoute(pathname);
    // A root that hydrates on load renders with code that loads beside its page (RFC 0013).
    if (
      matched &&
      (matched.route.pageShouldHydrate || hasHydratableLayout(pathname)) &&
      (matched.route.islandStrategy || "load") === "load"
    ) {
      void loadFarmRoot().catch(function() {});
    }
    const from = this.currentPath;
    if (await this.shouldBlockNavigation({ from, to, action })) {
      if (action === "pop") this.revertBlockedPopState(from);
      return;
    }
    // A refresh re-renders the page on screen; only a move to another page is offered.
    if (
      action !== "pop" &&
      !(options.refresh && to === from) &&
      (await runFarmNavigationDelegates({ url: url.href, from, to, action }))
    ) {
      this.cancelActiveNavigation();
      return;
    }
    // The entry still on screen: on Back/Forward the URL and history.state already name the destination.
    const fromScrollKey = historyScrollKey(this.currentHistoryState, from);
    if (action === "pop") {
      this.currentHistoryIndex = readHistoryIndex(options.popState);
      this.currentHistoryState = options.popState;
    }

    if (!this.awaitsTraversedPage) this.saveScrollPosition(fromScrollKey);
    if (action === "pop") this.awaitsTraversedPage = true;
    const navigation = this.startNavigation(from, url, action);
    // A refresh keeps the islands still on the page (islands mode).
    navigation.refresh = options.refresh === true;
    let clientNavigation;

    try {
      clientNavigation = await farmClientRuntime.beginNavigation({
        from: action === "pop" ? null : window.location.href,
        to: url,
        action,
        route: matched
          ? { pattern: matched.route.pattern, params: matched.params }
          : undefined,
        refresh: options.refresh === true,
        viewTransition: options.viewTransition,
      });
      navigation.clientNavigation = clientNavigation;
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      // Start with the destination request, after blockers and navigation hooks have run.
      if (matched && farmRendererEntry && (matched.route.hasIsolatedClientBoundaries ||
          matched.route.pageShouldHydrate || hasHydratableLayout(pathname))) {
        preloadFarmNavigationRenderer();
      }

      // A refresh leaves an open modal on screen until what replaces it renders.
      if (activeRouteInterception && !options.refresh) {
        const below = activeRouteInterception.from;
        const closed = clearRouteInterception(to);
        // The page below is the one on screen now, also when this navigation is cancelled.
        this.currentPath = below;
        if (closed) {
          // A link or router.replace() to the page below. Back moved the address already.
          this.writeHistoryEntry(action, to, options.state, url, "url-search", true, null);
          if (options.scroll !== false && url.href.includes("#")) scrollToFarmHash(url.hash);
          await farmClientRuntime.markNavigationLoaded(clientNavigation, {
            routeSlots: "restored",
          });
          if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
          await farmClientRuntime.resolveNavigation(clientNavigation);
          if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
          void farmClientRuntime.scheduleNavigationRendered(clientNavigation);
          this.finishNavigation(navigation);
          return;
        }
      }

      const scroll = createFarmNavigationScroll((stage) => {
        if (options.scroll === false) {
          this.restoreScrollPosition(historyScrollKey(this.currentHistoryState, to), stage);
          return;
        }
        // A link to a section of this page, clicked while it loaded, moved the address there.
        const shown = window.location.pathname + window.location.search === this.currentPath;
        scrollToFarmHash(shown ? window.location.hash : url.hash, true);
      });

      // Back and Forward restore an interception only for an entry that was opened as one,
      // from the page it was opened from, not from whatever page is on screen. A refresh renders
      // the entry on screen the same way: a modal stays one, and a page stays a page.
      const restoredFrom = options.refresh ? this.currentHistoryState : options.popState;
      // A link in a modal opens the next one over the same page.
      const interceptFrom = action !== "pop" && !options.refresh
        ? this.currentPath
        : typeof restoredFrom?.[FARM_INTERCEPT_FROM_KEY] === "string"
          ? restoredFrom[FARM_INTERCEPT_FROM_KEY]
          : null;
      const intercepted = interceptFrom
        ? matchInterceptedRouteSlot(pathname, interceptFrom)
        : null;
      if (intercepted) {
        // Back or Forward from another page: the one the modal was opened from comes with it.
        const showsBelow = action === "pop" && interceptFrom !== this.currentPath;
        const signal = navigation.controller.signal;
        const [html, below] = await Promise.all([
          this.fetchPage(to, interceptFrom, options.refresh === true, true, signal),
          showsBelow ? this.fetchPage(interceptFrom, undefined, false, true, signal, false) : null,
        ]);
        if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
        const doc = new DOMParser().parseFromString(html, "text/html");
        const slotPayload = (await readFarmDocumentPayload(doc)).slots;
        if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
        const selectedSlot = slotPayload.find(function(slot) {
          return slot.interception &&
            slot.name === intercepted.slot.name &&
            slot.ownerPattern === intercepted.slot.ownerPattern;
        });

        // The server ranks the slots that match: mount the one it rendered props for, which is not
        // always the first the client table lists (photo/[id] before photo/new). A slot this
        // client doesn't know renders the page instead.
        const registration = selectedSlot ? findClientRouteSlot(selectedSlot) : undefined;
        if (selectedSlot && registration) {
          await farmClientRuntime.markNavigationLoaded(clientNavigation, {
            route: selectedSlot.pattern,
            params: selectedSlot.props?.params ?? intercepted.params,
          });
          if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
          if (activeRouteInterception) clearRouteInterception(to);
          if (showsBelow) {
            requireFarmSameDocumentHTML(below);
            const page = await addFarmHoistedTags(below, true);
            if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
            cancelPendingPageHydration();
            this.showNavigation(navigation);
            this.currentPath = interceptFrom;
            const swapped = await this.swapContent(
              page,
              interceptFrom,
              navigation,
              clientNavigation,
              scroll,
            );
            if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
            if (!swapped || swapped === "segment-mismatch") {
              throw new Error("Farm could not swap the page below the modal");
            }
            scroll.loaded();
          }
          if (renderRouteInterception(selectedSlot, registration, interceptFrom, doc)) {
            if (action !== "pop" && !this.awaitsTraversedPage) this.saveScrollPosition(fromScrollKey);
            this.writeHistoryEntry(action, to, options.state, url, "url-search", true, interceptFrom);
            this.currentPath = to;
            await farmClientRuntime.resolveNavigation(clientNavigation);
            if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
            void farmClientRuntime.scheduleNavigationRendered(clientNavigation);
            this.finishNavigation(navigation);
            return;
          }
        }
      }
      if (activeRouteInterception) clearRouteInterception(to);

      // The code that renders a page loads with the navigation to one (RFC 0013).
      const farmRoot =
        !options.refresh && matched?.route.navigation === "client-render" ? await loadFarmRoot() : null;
      if (farmRoot && farmRoot.farmTreeLayoutsReady(pathname, matched.params)) {
        // Navigation itself signals intent, so destination routes load eagerly even
        // when their initial document hydration strategy is deferred.
        const [Component] = await Promise.all([
          farmRoot.loadRouteComponent(matched.route),
          hasHydratableLayout(pathname) ? farmRoot.loadFarmClientLayouts(pathname) : null,
        ]);
        if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
        const params = matched.params;
        const searchParams = searchParamsToObject(url.searchParams);
        const props = { params: params, searchParams: createFarmSearchParams(searchParams) };
        let pageElement = React.createElement(Component, props);
        if (hasHydratableLayout(pathname)) {
          pageElement = farmRoot.createLayoutPageBoundary(matched.route, pageElement);
        }
        const routeState = farmRoot.createFarmRouteState(
          pageElement,
          pathname,
          params,
          hasHydratableLayout(pathname),
        );

        await farmClientRuntime.markNavigationLoaded(clientNavigation, {
          route: matched.route.pattern,
          params,
        });
        if (!this.isCurrentNavigation(navigation, clientNavigation)) return;

        await this.runViewTransition(options.viewTransition, async () => {
          if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
          if (action !== "pop" && !this.awaitsTraversedPage) this.saveScrollPosition(fromScrollKey);
          cancelPendingPageHydration();
          this.showNavigation(navigation);
          this.writeHistoryEntry(
            action,
            url.pathname + url.search,
            options.state,
            url,
            "url-search",
            true,
            null,
          );

          const container = document.getElementById("root");
          if (container) {
            if (reactRoot && reactRootContainer !== container) resetReactRoot();
            if (!reactRoot) {
              setFarmReactRoot(createRoot(container), container);
            }
            farmRoot.renderFarmRoute(reactRoot, routeState);
          }
          this.currentPath = to;
        });
      } else {
        // A refresh renders every layout again; other navigations keep the ones on screen.
        let html = await this.fetchPage(
          url.pathname + url.search,
          undefined,
          options.refresh === true,
          true,
          navigation.controller.signal,
          options.refresh !== true,
        );
        if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
        await farmClientRuntime.markNavigationLoaded(clientNavigation, html);
        if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
        if (this.navigationStream?.html === html) {
          html = await this.settleNavigationPage(html, url.pathname);
          if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
        }
        // Only a page whose late content still streams shows without it, and without its stylesheets.
        html = await addFarmHoistedTags(html, this.navigationStream?.html !== html);
        if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
        await this.runViewTransition(options.viewTransition, async () => {
          if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
          // The history entry comes first, as on the client-render path: swapContent shows the
          // page and its title, then waits for its islands, and a Back pressed meanwhile must
          // leave the page on screen, not the one before it. Its islands also hydrate at their URL.
          // A page that loads as a document adds its own.
          requireFarmSameDocumentHTML(html);
          const historyUrl = resolveFarmCanonicalNavigationURL(html, url);
          if (action !== "pop" && !this.awaitsTraversedPage) this.saveScrollPosition(fromScrollKey);
          // Nothing of the page this one replaces may start now.
          cancelPendingPageHydration();
          this.showNavigation(navigation);
          const stream = this.takeNavigationStream(html);
          this.writeHistoryEntry(
            action,
            historyUrl.pathname + historyUrl.search,
            options.state,
            historyUrl,
            "url-search",
            true,
            null,
          );
          this.currentPath = historyUrl.pathname + historyUrl.search;
          let swapped = await this.swapContent(
            html,
            url.pathname + url.search,
            navigation,
            clientNavigation,
            scroll,
            stream,
          );
          // Once its page shows, the stream goes on by itself (followNavigationStream).
          if (stream && !stream.followed) stream.cancel();
          if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
          if (swapped === "segment-mismatch") {
            // The page changed since this segment was requested (a prefetch, a later
            // navigation): fetch the whole document instead.
            const documentHtml = await this.fetchPage(
              url.pathname + url.search,
              undefined,
              true,
              true,
              navigation.controller.signal,
              false,
            );
            if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
            swapped = await this.swapContent(
              documentHtml,
              url.pathname + url.search,
              navigation,
              clientNavigation,
              scroll,
            );
            if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
          }
          if (!swapped || swapped === "segment-mismatch") {
            throw new Error("Farm could not swap the target document");
          }
        });
      }

      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      scroll.loaded();
      await farmClientRuntime.resolveNavigation(clientNavigation);
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      void farmClientRuntime.scheduleNavigationRendered(clientNavigation);
      this.finishNavigation(navigation);
    } catch (error) {
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      // The page of a later navigation takes the place of the one that failed.
      if (this.activeNavigation && this.activeNavigation !== navigation) return;
      if (error?.name === "FarmNavigationRedirect") {
        this.cancelActiveNavigation();
        // This navigation has its history entry by now.
        if (error.target) openFarmDocument(error.target, false);
        else if (action === "pop") window.location.reload();
        else openFarmDocument(requested.href, action === "push");
        return;
      }
      if (clientNavigation) {
        await farmClientRuntime.failNavigation(clientNavigation, error);
      }
      this.finishNavigation(navigation);
      if (error?.name === "FarmDeploymentMismatchError") return;
      console.error("[Farm.js] Navigation error:", error);
      // Assigning the URL the entry already shows loads nothing when it has a hash.
      if (action === "pop" || (!options.refresh && window.location.href === url.href)) {
        window.location.reload();
      } else window.location.href = href;
    }
  },

  // What changed on this page may show on others, so the pages fetched ahead go too.
  refresh: function(options = {}) {
    this.clearCache();
    return this.navigate(window.location.href, {
      ...options,
      action: "replace",
      replace: true,
      refresh: true,
      scroll: options.scroll === undefined ? false : options.scroll,
    });
  },
  
  fetchPage: async function(url, interceptFrom, fresh = false, recover = true, signal, layoutChain = true) {
    return this.fetchPrefetchedDocument(url, interceptFrom, fresh, recover, signal, true, layoutChain);
  },
  
  swapContent: async function(html, targetPath, navigation, clientNavigation, scroll, stream) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    requireFarmSameDocument(doc);
    if (doc.getElementById("nd-docs-layout")) return false;
    const lateNavigation = takeFarmLateNavigation(doc);
    if (typeof lateNavigation === "string") leaveFarmNavigation(lateNavigation);
    // As a document, a page that called notFound() doesn't hydrate.
    if (lateNavigation && matchRoute(new URL(targetPath || window.location.href, window.location.origin).pathname)?.route.pageShouldHydrate) {
      leaveFarmNavigation(window.location.href);
    }
    const isNavigationCurrent = () =>
      this.isCurrentNavigation(navigation, clientNavigation);
    const nextPayload = await readFarmDocumentPayload(doc);
    if (!isNavigationCurrent()) return false;
    const nextRouteSlots = nextPayload.slots;
    const nextPageProps = nextPayload.page;
    
    ${
      isReactRenderer(renderer)
        ? ""
        : "for (const node of readFarmRenderedHead(doc.head)) node.remove();\n    "
    }reconcileFarmDocumentHead(doc);
    
    // A full-document app owns <html>/<body> directly and therefore has no
    // synthetic #root container. Treat each body as the navigation root so
    // shared layout boundaries can still be reconciled without replacing the
    // whole document (and remounting every isolated client boundary).
    const newRoot = doc.getElementById("root") || doc.body;
    const currentRoot = document.getElementById("root") || document.body;
    ${
      islandValues
        ? `const isSegment = Boolean(newRoot?.querySelector('[data-farm-layout-kept="true"]'));
    // A segment needs this page's kept layouts in place, outside a React-owned root.
    if (
      isSegment &&
      (!currentRoot || reactRootContainer === currentRoot || !fitsSegmentResponse(currentRoot, newRoot))
    ) {
      return "segment-mismatch";
    }`
        : ""
    }
    if (!newRoot || !currentRoot) {
      if (!isNavigationCurrent()) return false;
      return this.swapDocument(doc);
    }
    const lateContent = nameFarmLateContent(newRoot);
    if (stream) stream.lateContent = lateContent;
    // The content that has arrived goes into its place before the page shows. React's script would
    // move it later, when the swap has already looked for the islands in it.
    const isRevealed = revealFarmStreamedContent(newRoot);
    ${
      isReactRenderer(renderer)
        ? ""
        : `// Content the renderer streamed after the page moves into it before it shows. Its own script
    // moves it later, which could be after the page hydrates, and never in a layout that stays.
    React.revealStreamedContent?.(newRoot);
    `
    }const targetUrl = new URL(targetPath || window.location.href, window.location.origin);
    const newPathname = targetUrl.pathname;
    setFarmRewrittenPage(nextPageProps, targetUrl);
    ${statusPages.length > 0 ? "setFarmStatusRoute(nextPageProps, newPathname);\n    " : ""}const matched = matchRoute(newPathname);
    const hydrateLayouts = hasHydratableLayout(newPathname);
    // A server form or a late island can be absent from the route table.
    if (farmRendererEntry && newRoot.querySelector('f-island, form, script[type="f/tree"], template[id^="B:"]')) {
      preloadFarmNavigationRenderer();
    }
    const nextPage = newRoot.querySelector("#__farm_page__");
    ${
      islandValues
        ? `// A refresh renders the page on screen again. A client page takes its new props in the root it
    // has, as an island does, so its state stays, and so does the result of the action it called.
    let livePage =
      navigation?.refresh === true &&
      matched?.route.pageShouldHydrate &&
      !hydrateLayouts &&
      nextPage &&
      reactRoot &&
      reactRootContainer.id === "__farm_page__" &&
      reactRootContainer.isConnected &&
      farmPageRootKey === getFarmPageRootKey(matched, newPathname)
        ? reactRootContainer
        : null;
    `
        : ""
    }// A root that hydrates on load, or one React already renders, renders with code that loads
    // with the navigation to it (RFC 0013). One that waits for its trigger loads it then.
    const farmRoot =
      matched &&
      (hydrateLayouts || matched.route.pageShouldHydrate) &&
      ((matched.route.islandStrategy || "load") === "load" ||${islandValues ? "\n        livePage ||" : ""}
        (hydrateLayouts && reactRoot && reactRootContainer === currentRoot))
        ? await loadFarmRoot()
        : null;
    if (!isNavigationCurrent()) return false;

    // If React already owns the shared layout, update that root. React keeps
    // matching layout component instances and their state mounted. It takes the page's HTML
    // without the scripts after it, so all of its streamed content is in place.
    if (
      matched && hydrateLayouts && reactRoot && reactRootContainer === currentRoot && farmRoot &&
      isRevealed
    ) {
      const searchParams = searchParamsToObject(targetUrl.searchParams);${
        rootPagesStream
          ? `
      const streams = () => this.streamingNavigation === stream;
      const rest = stream
        ? createFarmPageRest(lateContent, () => { if (streams()) scroll?.loaded(); })
        : undefined;`
          : ""
      }
      const routeState = await farmRoot.createMatchedHydrationRoute(
        matched,
        newPathname,
        searchParams,
        nextPage,
        nextPageProps,
        newRoot,${
          rootPagesStream
            ? "\n        undefined,\n        rest,"
            : hasLayoutSlots
              ? "\n        undefined,"
              : ""
        }${hasLayoutSlots ? "\n        nextRouteSlots," : ""}
      );
      if (!isNavigationCurrent()) return false;
      if (routeState) {
        farmRoot.renderFarmRoute(reactRoot, routeState);${
          rootPagesStream
            ? `
        if (stream) {
          this.streamingNavigation = stream;
          void followFarmRootPage(stream, newRoot, rest, streams, farmTreeLayoutsWait, (target) => {
            openFarmDocument(target, false);
          }, (page) => {
            farmRoot.renderFarmRoute(reactRoot, showFarmLateNotFound(routeState, matched.route, page));
          });
        }`
            : ""
        }
        ${
          isReactRenderer(renderer)
            ? ""
            : 'await showFarmRenderedHead(matched.route.pageShouldHydrate ? "page" : "html");\n        '
        }window.__FARM_ROUTE_SLOTS__ = nextRouteSlots;
        setFarmHydrated();${rendererIslands ? "\n        await hydrateFarmLayoutPageIslands(currentRoot);" : ""}
        return true;
      }
    }
${
  rootPagesStream
    ? `    // Without a tree that can wait for it, the page shows once its late content is there.
    if (stream && hydrateLayouts) {
      const page = await addFarmHoistedTags(await readWholeFarmNavigation(stream), true);
      if (!isNavigationCurrent()) return false;
      return this.swapContent(page, targetPath, navigation, clientNavigation, scroll);
    }
`
    : ""
}
    ${
      islandValues
        ? `// A payload-only page renders only in a React root that rebuilds it.
    if (nextPage?.querySelector('script[type="f/tree"][partial]')) return "segment-mismatch";`
        : ""
    }
    ${
      islandValues
        ? `const livePageState = livePage
      ? await farmRoot.createMatchedHydrationRoute(
          matched,
          newPathname,
          searchParamsToObject(targetUrl.searchParams),
          undefined,
          nextPageProps,
          undefined,
          livePage,
        )
      : null;
    if (!isNavigationCurrent()) return false;
    // A page that failed, or that the server resolved no props for, shows its HTML instead.
    if (!livePageState) livePage = null;
    const keepValues = keepFarmIslandValues(currentRoot);`
        : ""
    }
    // A refresh updates a root layout that renders <html> in place (document-shell.ts).
    const documentShell =
      navigation?.refresh === true && window.__FARM_SHELL__ && !hydrateLayouts && reactRootContainer !== currentRoot
        ? await import("@farm.js/core/internal/document-shell")
        : null;
    if (!isNavigationCurrent()) return false;
    const rootWasReactOwned = reactRootContainer === currentRoot;
    ${islandValues ? "if (!livePage) resetReactRoot();" : "resetReactRoot();"}
    ${hasClientRouteSlots ? "releaseRouteSlotRoots(nextRouteSlots);" : ""}
    ${isReactRenderer(renderer) ? "" : "void showFarmRenderedHead();\n    "}// A route whose layouts hydrate renders them for its own root (inline client components,
    // islands mode's layout trees), so the HTML of shared layouts is replaced too.
    const shellChanged = documentShell?.updateFarmDocumentShell(newRoot, {
      reveal: revealFarmStreamedContent,
      adopt: adoptFarmParsedNodes,
      activate: activateNavigationScripts,${
        isolatedHydrationEnabled
          ? `${islandValues ? "\n      carryOver: farmIsolatedHydrationRuntime.carryOver," : ""}
      dispose: disposeFarmIsolatedClientBoundaries,`
          : ""
      }
    });
    const replacedSharedBoundary = rootWasReactOwned || hydrateLayouts
      ? null
      : replaceSharedLayoutBoundary(currentRoot, newRoot, navigation?.refresh === true${hasRouteSlots ? ", nextRouteSlots" : ""}${islandValues ? ", livePage" : ""});
    let isolatedHydrationScope = (!shellChanged && replacedSharedBoundary) || currentRoot;
    ${islandValues ? 'if (!replacedSharedBoundary && isSegment) return "segment-mismatch";' : ""}
    if (!replacedSharedBoundary) {
      ${
        islandValues
          ? `if (livePage) {
        resetReactRoot();
        livePage = null;
      }
      `
          : ""
      }${isolatedHydrationEnabled ? "disposeFarmIsolatedClientBoundaries(currentRoot);" : ""}
      // The parsed nodes themselves, not markup the page parses again.
      adoptFarmParsedNodes(newRoot);
      currentRoot.replaceChildren(...newRoot.childNodes);
      activateNavigationScripts(currentRoot);
      if (!hydrateLayouts) window.__FARM_SHELL__?.capture();
      isolatedHydrationScope = currentRoot;
    }
    ${islandValues ? "keepValues();" : ""}${theme ? "\n    _hydrateFarmTheme(readFarmDocumentTheme(doc));" : ""}
    window.__FARM_ROUTE_SLOTS__ = nextRouteSlots;
    ${hasClientRouteSlots ? "dropDetachedRouteSlotRoots();\n    hydrateInitialRouteSlots();" : ""}
    scroll?.shown();
    ${streamsNavigations ? "this.followNavigationStream(stream, scroll);" : ""}

    // Check if the new HTML contains an interactive route boundary.
    if (matched) {
      const pageContainer =
        hydrateLayouts ? currentRoot : document.getElementById("__farm_page__") || currentRoot;
      ${
        islandValues
          ? `if (livePage) {
        // In a transition, so data the page still waits for keeps what it showed.
        React.startTransition(function() { farmRoot.renderFarmRoute(reactRoot, livePageState); });
      } else `
          : ""
      }if (
        (hydrateLayouts || matched.route.pageShouldHydrate) &&
        (matched.route.islandStrategy || "load") !== "load"
      ) {
        // A root that waits for its trigger waits after a navigation too, as on a first load:
        // the page is server HTML and its tree until then, and React DOM loads when it hydrates.
        scheduleFarmRouteHydration(
          matched,
          newPathname,
          pageContainer,
          nextPageProps,
          targetUrl.search,
        ).catch(function(error) {
          console.error("[Farm.js] Hydration error:", error);
        });
      } else if (farmRoot) {
        // The server's HTML shows before the page's code has loaded. As on a first load, clicks and
        // submits made meanwhile wait for the root, instead of doing nothing or posting natively.
        await scheduleFarmIslandHydration({
          container: pageContainer,
          signal: navigation?.controller.signal,
          hydrate: async function() {
            const routeState = await farmRoot.createMatchedHydrationRoute(
              matched,
              newPathname,
              searchParamsToObject(targetUrl.searchParams),
              undefined,
              nextPageProps,
              undefined,
              pageContainer,
            );
            if (!routeState || !isNavigationCurrent()) return;
            setFarmReactRoot(farmRoot.hydrateFarmRoute(pageContainer, routeState), pageContainer${islandValues ? ", getFarmPageRootKey(matched, newPathname)" : ""});
            setFarmHydrated();
          },
        });
        if (!isNavigationCurrent()) return false;
      }
      ${
        isolatedHydrationEnabled
          ? lazyRenderer
            ? `// Not cancelled with the navigation: the swap disposes the islands it removes, and one in a
      // layout it keeps still hydrates.
      if (matched.route.hasIsolatedClientBoundaries && !hydrateLayouts) {
        if (farmRendererLoaded) {
          await hydrateFarmIsolatedClientBoundaries(isolatedHydrationScope);
          if (!isNavigationCurrent()) return false;
        } else {
          // React DOM and islx are still on their way (RFC 0010): the page shows now, and its
          // islands hydrate once they arrive. A navigation that removes them first disposes them.
          hydrateFarmIsolatedClientBoundaries(isolatedHydrationScope).catch(function(error) {
            console.error("[Farm.js] Hydrating the page's islands failed:", error);
          });
        }
      }`
            : `// Not cancelled with the navigation, as above.
      if (matched.route.hasIsolatedClientBoundaries${rendererIslands ? "" : " && !hydrateLayouts"}) {
        await hydrateFarmIsolatedClientBoundaries(isolatedHydrationScope);
        if (!isNavigationCurrent()) return false;
      }`
          : ""
      }
    }
    return true;
  },

  swapDocument: function(doc) {
    if (!doc.documentElement || !doc.body) return false;

    resetReactRoot();
    ${hasClientRouteSlots ? "resetRouteSlotRoots();" : ""}
    ${isolatedHydrationEnabled ? "disposeFarmIsolatedClientBoundaries(document);" : ""}

    Array.from(document.documentElement.attributes).forEach(function(attr) {
      if (!doc.documentElement.hasAttribute(attr.name)) {
        document.documentElement.removeAttribute(attr.name);
      }
    });
    Array.from(doc.documentElement.attributes).forEach(function(attr) {
      document.documentElement.setAttribute(attr.name, attr.value);
    });

    document.head.innerHTML = doc.head ? doc.head.innerHTML : "";
    adoptFarmParsedNodes(doc.body);
    document.body.replaceChildren(...doc.body.childNodes);
    delete window.__farmDocsRuntime;
    delete window.__farmDocsPageActionsRuntime;

    setTimeout(function() {
      Array.from(document.querySelectorAll("script")).forEach(function(script) {
        script.replaceWith(createFarmNavigationScript(script));
      });
    }, 0);

    return true;
  },
  prefetch: function(href) {
    const requested = new URL(href, window.location.href);
    const url = toFarmPageNavigationURL(requested);
    if (isFarmExternalNavigationURL(url, window.location.origin)) return;
    if (isFarmDocsPath(url.pathname)) return;
    if (isFarmLocaleChange(url)) return;
    if (this.activeNavigation) {
      return this.whenNavigationSettles().then(() => {
        if (!isFarmCurrentPage(url, window.location)) {
          return this.prefetch(href);
        }
      });
    }
    if (url.href.includes("#") && isFarmCurrentPage(url, window.location)) return;
    const routes = prefetchFarmClientRouteTable();
    if (routes) return routes.then(() => this.prefetch(href), function() {});
    
    // A prefetch warms an ordinary future navigation, which reads the bare
    // URL key. Carrying the intercept identity here both missed every real
    // navigation (double fetch per prefetched link) and sent
    // X-Farm-Intercept-From, which bypasses the shared cache server-side.
    const pathname = url.pathname + url.search;
    if (this.readFreshPrefetch(this.prefetchRequest(pathname).cacheKey) !== undefined) return;
    
    return this.fetchPage(pathname, undefined, false, false)
      .catch(function(error) {
        clearFarmPrefetchCacheOnDeploymentMismatch(spaRouter, error);
      });
  },
  
};

/*farm-router-end*/
/*farm-router-stub*/
const farmClientRuntime = ${
    clientPluginEntry.empty
      ? "createPluginlessClientRuntime()"
      : `createClientPluginManager(
  ${clientPluginEntry.registrations},
  {
    router: spaRouter,
    isDev: false,
    isProd: true,
    deploymentId: window.__FARM_DEPLOYMENT_ID__,
  },
)`
  };
window.__FARM_CLIENT_RUNTIME__ = farmClientRuntime;
void farmClientRuntime.start();

// Expose router globally
/*farm-router-start*/
spaRouter.initializeHistory();
window.__FARM_SPA_ROUTER__ = spaRouter;
// Link anchors on a page that does not hydrate prefetch through the router as Link would. In
// islands mode this runs once the router loads, so a page still loads it only when it needs it.
installFarmLinkPrefetch();
/*farm-router-end*/

window.addEventListener("beforeunload", function(event) {
  if (spaRouter.shouldBlockUnload()) {
    event.preventDefault();
    event.returnValue = "";
  }
  spaRouter.saveScrollPosition();
});

// Handle popstate (back/forward)
window.addEventListener("popstate", function(event) {
  void spaRouter.handlePopState(event);
});

// Intercept link clicks
document.addEventListener("click", function(e) {
  const target = e.target;
  const anchor = target.closest && target.closest("a");
  const href = getFarmRoutedHref(anchor);
  if (!href) return;
  if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
  if (e.button !== 0) return;
  if (e.defaultPrevented) return;
  
  e.preventDefault();
  rememberFarmLinkLocale(anchor);
  spaRouter.navigate(href, readFarmLinkNavigateOptions(anchor));
});

// Initial hydration
if (isFarmDocsSearchPage()) {
  mountFarmDocsSearch();
}
${
  holdsInteractions
    ? `// The boot stops holding interactions once this entry runs, so islands hold them here until their
// schedulers do.
if (!farmLoadsAnotherPage) void hydrate().finally(holdFarmIslandInteractions("f-island")).finally(markFarmHydrated);`
    : "if (!farmLoadsAnotherPage) void hydrate().finally(markFarmHydrated);"
}
`.trim();
}

/**
 * Build SSR bundle in memory (write: false)
 * Creates a virtual entry that bundles all API routes and page routes
 * Managers are created at runtime from the bundled code
 */
async function buildSSRInMemory(
  productionVite: FarmProductionViteRuntime,
  config: ResolvedFarmConfig,
  root: string,
  routeManager: RouteManager,
  apiRouteManager: APIRouteManager,
  serverRenderer: ServerRenderer,
  preset: string,
  collectedPageRoutes: readonly UniversalPageRoute[],
  collectedLayoutRoutes: ReadonlyArray<{ pattern: string; modulePath: string }>,
  collectedRouteSlots: readonly UniversalRouteSlot[],
  isolatedClientBoundaryModules: ReadonlySet<string>,
  hydrationPlanCache: Map<string, ClientModuleHydrationPlan>,
  rendererBuildLifetime: AbortSignal,
  sourceSnapshot?: FarmSourceSnapshotStore,
  markdownPrecompiledPages?: Promise<Map<string, string>>,
): Promise<{
  bundle: OutputBundle;
  entryFile: string;
  polyroute: boolean;
  configuredHeaderRoutes: UniversalConfiguredHeaderRoute[];
  middlewareRoutes: UniversalMiddlewareRoute[];
}> {
  const viteBuild = productionVite.build;
  const {
    farmIslandContainersPlugin,
    farmRendererNeutralEntriesPlugin,
    farmPlugin,
    farmServerOnlyEntriesPlugin,
  } = await import("../vite");
  const { PluginManager } = await import("../plugin");
  const fs = await import("fs/promises");

  const pluginManager = new PluginManager({
    config,
    isDev: false,
    isProd: true,
  });
  pluginManager.addPlugins(config.plugins || []);
  const hasScopedPostcssConfig = hasProjectPostcssConfig(root);
  let postcssConfigDir: string | undefined;
  let tailwindVitePlugin: any = undefined;
  const rendererVitePlugins = await loadFarmRendererVitePlugins(config.renderer, root, {
    ssr: true,
    buildLifetime: rendererBuildLifetime,
  });
  if (!hasScopedPostcssConfig) {
    postcssConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), "farm-postcss-"));
    await fs.writeFile(
      path.join(postcssConfigDir, "postcss.config.cjs"),
      "module.exports = { plugins: [] };\n",
    );
    tailwindVitePlugin = await loadTailwindVitePlugin({
      builder: productionVite.builder,
      label: "for SSR",
    });
  }

  let polyroute = false;
  let ssrBundle: OutputBundle;
  let ssrEntryFile: string;

  // Reuse the route and layout manifests already collected for the parallel
  // client build instead of rescanning the same project tree.
  const pageRoutes = collectedPageRoutes.map((route) => ({ ...route }));
  const bundledMarkdownPages = collectFarmBundledMarkdownPages(pageRoutes, preset);
  const layoutRoutes = collectedLayoutRoutes.map((route) => ({ ...route }));
  const routeSlots = collectedRouteSlots.map((slot) => ({ ...slot }));

  const metadataImageRoutes: UniversalMetadataImageRoute[] = [];
  for (const entry of routeManager.getMetadataImages().values()) {
    if (entry.sourceType === "static") {
      if (!entry.staticInfo) {
        throw new Error(`Static metadata image ${entry.modulePath} is missing file info`);
      }
      metadataImageRoutes.push({
        pattern: entry.pattern,
        kind: entry.kind,
        fileName: entry.fileName,
        sourceType: "static",
        staticInfo: entry.staticInfo,
        data: (await fs.readFile(entry.modulePath)).toString("base64"),
      });
      continue;
    }

    metadataImageRoutes.push({
      pattern: entry.pattern,
      kind: entry.kind,
      fileName: entry.fileName,
      sourceType: "module",
      modulePath: entry.modulePath,
    });
  }
  assertMetadataImageRuntimeInstalled(root, metadataImageRoutes);

  const applicationMetadataRoutes: UniversalApplicationMetadataRoute[] = Array.from(
    routeManager.getMetadataRoutes().values(),
    (entry) => ({
      pattern: entry.pattern,
      kind: entry.kind,
      outputName: entry.outputName,
      modulePath: entry.modulePath,
    }),
  );

  // Generate API route manifest
  const apiRoutes: UniversalAPIRoute[] = [];
  for (const [routePath, route] of apiRouteManager.getRoutes()) {
    apiRoutes.push({
      path: routePath,
      sources: apiRouteManager.getEndpointSources(routePath),
      methods: route.methods,
      pluginMethods: route.pluginMethods,
    });
  }
  const [configuredRedirects, configuredRewrites, configuredHeaderRoutes] = await Promise.all([
    config.redirects(),
    config.rewrites(),
    config.headers(),
  ]);
  const redirectRoutes: ProgrammaticRedirectRoute[] = [
    ...routeManager.getRedirects(),
    ...configuredRedirects.map((redirect: RedirectConfig) => ({
      source: redirect.source,
      destination: redirect.destination,
      permanent: redirect.permanent,
      statusCode: redirect.statusCode,
    })),
  ];
  const errorRoutes: UniversalBoundaryRoute[] = Array.from(
    routeManager.getErrors().values(),
    (entry) => ({
      pattern: entry.pattern,
      modulePath: entry.modulePath,
    }),
  );
  // Production pages render without loading files; only a server that renders page shells
  // (farm build --mobile with mobile.shells) bundles them.
  const mobileShellLoadingRoutes: UniversalBoundaryRoute[] = config.mobileShells
    ? Array.from(routeManager.getLoadings().values(), (entry) => ({
        pattern: entry.pattern,
        modulePath: entry.modulePath,
      }))
    : [];
  const i18nCatalogs = config.i18n.enabled
    ? (await readFarmI18nCatalogs(config.i18n)).catalogs
    : {};

  const appDirs = getFarmAppDirectories(config);
  let openAPIReference: UniversalOpenAPIReference | null = null;
  if (config.openapi.enabled && config.openapi.route) {
    const { OpenAPIManager, renderOpenAPIReferenceParts } = await import("../openapi/manager");
    const openAPIManager = new OpenAPIManager(appDirs, config.openapi, {
      mode: "production",
      apiBaseURL: config.api.baseURL,
      routes: () => apiRouteManager.getRoutes().values(),
      loadModule: (filePath) => apiRouteManager.loadModule(filePath),
    });
    const spec = await openAPIManager.generateSpec();
    if (!spec) {
      throw new Error("Failed to generate the OpenAPI specification for the production build.");
    }
    openAPIReference = {
      route: config.openapi.route,
      specRoute: config.openapi.specRoute || null,
      ...renderOpenAPIReferenceParts(spec, config.openapi),
    };
  }
  // Each file's literal `config`: on a target that runs `runtime: "edge"` middleware in front of
  // static files the server learns which files those are, so the build's own prerender
  // requests skip them; and a root file's `matcher` names the pages it guards, which public
  // listings (sitemap.xml, llms.txt, MCP) then leave out.
  const discoveredMiddlewareRoutes = sourceSnapshot
    ? withFarmSourceSnapshotOf(sourceSnapshot, () => discoverMiddlewareRoutesSync(appDirs))
    : discoverMiddlewareRoutesSync(appDirs);
  const middlewareRoutes = await Promise.all(
    discoveredMiddlewareRoutes.map(async (route) => ({
      ...route,
      config: await readMiddlewareFileConfig(route.filePath),
    })),
  );
  const instrumentationPath = resolveFarmInstrumentationFile(root, config.srcDir || "src");

  // Check for custom not-found page
  const notFoundPath = resolveFarmNotFoundComponentPath(
    config,
    appDirs,
    routeManager.getRendererNotFoundPath(),
  );
  if (notFoundPath) logger.info(`📋 Found custom 404 page: ${notFoundPath}`);

  // Sort layouts by depth (root first)
  layoutRoutes.sort((a, b) => {
    const depthA = a.pattern.split("/").filter(Boolean).length;
    const depthB = b.pattern.split("/").filter(Boolean).length;
    return depthA - depthB;
  });

  logger.info(
    `📋 Found ${pageRoutes.length} page routes, ${layoutRoutes.length} layouts, ${apiRoutes.length} API routes, ${applicationMetadataRoutes.length} metadata routes, and ${middlewareRoutes.length} middleware files`,
  );

  const configuredIntegrationValues = Object.values(config.integrations || {});
  const hasAnyConfiguredIntegrations = configuredIntegrationValues.some(
    (integration) => typeof integration === "object" && integration !== null,
  );
  const hasServerRuntimeIntegrations = configuredIntegrationValues.some(
    (integration) =>
      typeof integration === "object" &&
      integration !== null &&
      (!("serverRuntime" in integration) || integration.serverRuntime !== false),
  );
  const hasIntegrationProviders = getIntegrationProviders(config.integrations).some(
    (provider) => provider.component || provider.type === "clerk",
  );
  const hasObservabilityHandler =
    !!config.observability &&
    typeof config.observability === "object" &&
    "onEvent" in config.observability;
  const hasMdxComponentConfig = Boolean(config.mdx?.components);
  const hasMiddlewareConfig = hasFarmMiddlewareConfig(config.middleware);
  const hasRouteContextConfig = hasCustomFarmRouteContext(config);
  const hasServerRuntimePlugins = hasFarmServerRuntimePlugins(config.plugins);
  const hasPluginRoutes = hasFarmPluginRoutes(config);
  const hasServerCacheConfig = hasFarmServerCacheConfig(config.cache);
  const configModulePath =
    hasServerRuntimeIntegrations ||
    hasObservabilityHandler ||
    hasMdxComponentConfig ||
    hasMiddlewareConfig ||
    hasRouteContextConfig ||
    hasServerRuntimePlugins ||
    hasPluginRoutes ||
    hasServerCacheConfig ||
    hasFarmServerStorageConfig(config.storage) ||
    hasIntegrationProviders
      ? (findFarmConfigFile(root) ?? null)
      : null;
  const hasRuntimeConfigModule = hasFarmRuntimeConfigModule(config, configModulePath);
  const hasRuntimeIntegrationConfig = hasRuntimeConfigModule && hasAnyConfiguredIntegrations;
  const hasConfiguredRuntimePlugins = Boolean(
    hasRuntimeConfigModule && (config.plugins || []).length > 0,
  );
  if (hasFarmDocsRuntimeAdapter(config.docs)) {
    const adapterGuardedPaths = new Set(getFarmDocsGuardedPaths(config, middlewareRoutes));
    assertFarmDocsAdapterServesNoGuardedPages(
      config.docs,
      { root, srcDir: config.srcDir },
      (pathname) => adapterGuardedPaths.has(pathname),
      getFarmPresetRuntime(preset) === "edge" ? "edge" : "node",
    );
  }
  // Precompiled docs pages are served again on every request, so in nonce mode
  // Farm's scripts in them carry a build-time marker each response swaps for
  // its own nonce, instead of a nonce that a later response would strip.
  const farmDocsCspNonceMarker = createFarmCspNonce(config.security);
  const farmDocsPrecompiledManifest =
    config.docs?.enabled && getFarmPresetRuntime(preset) === "edge"
      ? await _runWithFarmCspNonce(farmDocsCspNonceMarker, async () =>
          config.docs!.adapter?.server
            ? await compileFarmDocsAdapterEdgeManifest(config.docs!, {
                root,
                srcDir: config.srcDir,
                publicDir: config.publicDir,
                clientEntry: FARM_CLIENT_JS_SRC_PLACEHOLDER,
                fontStylesheetHref: "/farm-fonts.css",
                globalStylesheetHref: FARM_CLIENT_CSS_HREF_PLACEHOLDER,
              })
            : await (async () => {
                const guardedPaths = new Set(getFarmDocsGuardedPaths(config, middlewareRoutes));
                return compileFarmDocsManifest(config.docs!, {
                  root,
                  srcDir: config.srcDir,
                  clientEntry: FARM_CLIENT_JS_SRC_PLACEHOLDER,
                  fontAssets: toFarmDocsPublicFontAssets(resolveFarmDocsFontAssets(root)),
                  fontStylesheetHref: "/farm-fonts.css",
                  globalStylesheetHref: FARM_CLIENT_CSS_HREF_PLACEHOLDER,
                  isPathGuarded: (pathname) => guardedPaths.has(pathname),
                  basePath: config.basePath,
                });
              })(),
        )
      : null;
  if (farmDocsPrecompiledManifest && farmDocsCspNonceMarker) {
    farmDocsPrecompiledManifest.cspNonceMarker = farmDocsCspNonceMarker;
  }
  const farmDocsAnalyticsPages = await listFarmDocsAnalyticsPages(config, root, preset);

  // Generate virtual entry code that imports and bundles all routes
  // This ensures all route handlers are captured in the bundle closure
  const virtualEntryCode = generateVirtualEntryCode(
    apiRoutes,
    pageRoutes,
    layoutRoutes,
    routeSlots,
    errorRoutes,
    metadataImageRoutes,
    applicationMetadataRoutes,
    middlewareRoutes,
    redirectRoutes,
    configuredRewrites,
    configuredHeaderRoutes,
    openAPIReference,
    notFoundPath,
    instrumentationPath,
    config,
    farmDocsPrecompiledManifest,
    configModulePath,
    hasServerRuntimeIntegrations,
    hasRuntimeIntegrationConfig,
    hasConfiguredRuntimePlugins,
    hasServerRuntimePlugins,
    preset,
    i18nCatalogs,
    isolatedClientBoundaryModules,
    hydrationPlanCache,
    mobileShellLoadingRoutes,
    farmDocsAnalyticsPages,
    sourceSnapshot,
  );

  // Find a temporary file path for the virtual entry
  // We'll use a plugin to intercept this
  const virtualEntryId = "\0virtual:farm-ssr-entry";
  // Any server module may import @vercel/og, which is only known once this
  // graph is built. Keep it external on Node presets regardless: an unused
  // external costs nothing, and Nitro copies the package only when the bundle
  // imports it.
  const useExternalMetadataImageRuntime = shouldUseExternalMetadataImageRuntime(preset, true);
  const edgeMetadataImageRuntime = getEdgeMetadataImageRuntime(preset);
  const omitCoreMetadataImageRuntime = !metadataImageRoutes.some(
    (image) => image.sourceType === "module",
  );
  const externalMetadataImageRuntime =
    useExternalMetadataImageRuntime && !omitCoreMetadataImageRuntime ? ["@vercel/og"] : [];
  const rendererOptionalExternals = isReactRenderer(config.renderer)
    ? []
    : [
        "react",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "react-dom",
        "react-dom/client",
        "react-dom/server",
      ];

  const ssrSideEffects = createFarmServerModuleSideEffects(root);
  const serverPackages = resolveFarmOptimizedPackageImports(
    config.experimental?.optimizePackageImports,
  );
  // A route importing only createRoute otherwise loads the schema, database and docs
  // modules before tree shaking. The browser has its own entry for core imports.
  if (config.experimental?.optimizePackageImports !== false) serverPackages.add("@farm.js/core");

  try {
    const serverViteConfig: ViteUserConfig = {
      root,
      build: {
        target: "esnext",
        ssr: true,
        write: false, // ⭐ Keep in memory
        ssrEmitAssets: true,
        assetsInlineLimit: 0,
        minify: false, // Skip minification for SSR (faster build, Nitro will minify)
        sourcemap: false, // Skip sourcemaps for faster SSR build
        rollupOptions: {
          input: virtualEntryId,
          // Externalize native modules and Node.js built-ins
          external: [
            "fsevents",
            "sharp",
            // Loads its .node addon through `bindings`, which finds the binary from its own
            // file path (`__filename`). Inlined into the ESM server bundle, it crashed at
            // startup; kept external, Nitro copies the package into the output.
            "better-sqlite3",
            ...rendererOptionalExternals,
            ...externalMetadataImageRuntime,
            "@prisma/client",
            "@prisma/client/default",
            "@prisma/client/default.js",
            ".prisma/client",
            ".prisma/client/default",
            /^\.prisma\//,
            /\.node$/,
            /^node:/,
          ],
          treeshake: {
            moduleSideEffects: ssrSideEffects.moduleSideEffects,
          },
          output: {
            assetFileNames: FARM_ASSET_FILE_NAMES,
            hashCharacters: FARM_HASH_CHARACTERS,
          },
        },
      },
      // Use esbuild for faster transforms
      esbuild: {
        target: "node18",
        // Adapters can render provider scripts by serializing function source.
        // keepNames injects helper calls into those functions; after Nitro
        // minifies the server chunk the helper is no longer in script scope.
        keepNames: !(config.docs?.enabled && config.docs.adapter?.server),
        jsxDev: false,
      },
      // SSR configuration to externalize problematic modules
      ssr: {
        // Externalize native modules and build tools that can't be bundled
        // These have native binaries that won't work in serverless environments
        external: [
          "fsevents",
          "sharp",
          ...rendererOptionalExternals,
          ...externalMetadataImageRuntime,
          "esbuild",
          "lightningcss",
          "rolldown",
          "rolldown/experimental",
          "rolldown/utils",
          "rollup",
          "@rollup/rollup-darwin-arm64",
          "@rollup/rollup-darwin-x64",
          "@rollup/rollup-linux-x64-gnu",
          "@rollup/rollup-linux-x64-musl",
          "@rollup/rollup-linux-arm64-gnu",
          "@rollup/rollup-linux-arm64-musl",
          "@rollup/rollup-win32-x64-msvc",
          "@rollup/rollup-win32-arm64-msvc",
          "@rollup/rollup-win32-ia32-msvc",
          "vite",
          "nitro",
          "nitropack",
          "@prisma/client",
          "@prisma/client/default",
          "@prisma/client/default.js",
          ".prisma/client",
          ".prisma/client/default",
        ],
        // Node deployments must bundle application dependencies with Farm's
        // React runtime. Leaving a React component package external can make it
        // resolve a second React instance at runtime and break hooks during SSR.
        // Native and build-only packages above remain explicitly external.
        noExternal:
          preset === "cloudflare-module"
            ? [
                // Every Farm.js package, so they share this build's core. The Worker's bundler
                // would give the others a second copy, with the build tools core loads.
                /^@farm\.js\//,
                "better-call",
                ...(metadataImageRoutes.some((image) => image.sourceType === "module")
                  ? ["@vercel/og"]
                  : []),
              ]
            : true,
      },
      define: {
        __FARM_API_BASE_URL__: JSON.stringify(config.api.baseURL),
        __FARM_ENV__: JSON.stringify(createBundledEnv(config.env)),
        __FARM_PUBLIC_ENV__: JSON.stringify(config.env?.public || {}),
      },
      plugins: [
        ssrSideEffects.plugin,
        farmBuildRecordPlugin(),
        createFarmThemeCssPlugin(config.theme, config.basePath),
        ...(tailwindVitePlugin ? [tailwindVitePlugin] : []),
        ...(rendererVitePlugins as any[]),
        ...(config.vite.plugins || []),
        // On an edge preset any server module may import @vercel/og.
        ...((
          edgeMetadataImageRuntime
            ? edgeMetadataImageRuntime.wasm === "bytes"
            : !useExternalMetadataImageRuntime &&
              metadataImageRoutes.some((image) => image.sourceType === "module")
        )
          ? [{ ...createMetadataImageWasmPlugin(), enforce: "pre" as const }]
          : []),
        ...(omitCoreMetadataImageRuntime
          ? [
              {
                ...createOmittedMetadataImageRuntimePlugin(useExternalMetadataImageRuntime),
                enforce: "pre" as const,
              },
            ]
          : []),
        // After the stub above, which must take core's own import first.
        ...(edgeMetadataImageRuntime
          ? [
              {
                ...createEdgeMetadataImageRuntimePlugin(edgeMetadataImageRuntime),
                enforce: "pre" as const,
              },
              createVercelOgFontInlinePlugin(edgeMetadataImageRuntime.runtime),
            ]
          : []),
        // A Worker's React stays external for its own bundler. A CommonJS file bundled here would
        // `require()` it while the Worker runs, where no module has that name.
        ...(preset === "cloudflare-module" && isReactRenderer(config.renderer)
          ? [productionVite.esmExternalRequirePlugin({ external: [/^react(?:-dom)?(?:\/|$)/] })]
          : []),
        { ...createReactProductionModePlugin(), enforce: "pre" as const },
        ...(preset.startsWith("cloudflare")
          ? [{ ...createWorkerProcessRequirePlugin(), enforce: "pre" as const }]
          : []),
        farmServerOnlyEntriesPlugin({ distDir: config.distDir || ".farm", sourceSnapshot }),
        farmRendererNeutralEntriesPlugin(config.renderer),
        farmIslandContainersPlugin({ ...config, isolatedClientBoundaryModules }),
        farmPlugin(
          {
            ...config,
            isolatedClientBoundaryModules,
            sourceSnapshot,
          },
          pluginManager,
        ),
        farmEnvironmentFunctionsPlugin({ ...config, sourceSnapshot }),
        ...(preset.startsWith("cloudflare") ? [farmCloudflareModulesPlugin("worker")] : []),
        farmPackageImportsPlugin({
          root,
          packages: serverPackages,
          bundle: true,
          sourceSnapshot,
        }),
        ...(hasRuntimeConfigModule
          ? [
              farmStripPlatformConfigPlugin(
                [
                  configModulePath,
                  ...(config.layers || []).map((layer) => layer.configFile),
                ].filter((file): file is string => Boolean(file)),
              ),
              farmConfigDirnamePlugin(getFarmConfigSourceFiles(root, config.layers)),
            ]
          : []),
        ...(bundledMarkdownPages.length > 0
          ? [
              farmMarkdownPageModulesPlugin({
                pages: groupFarmMarkdownPages(bundledMarkdownPages),
                precompiled: markdownPrecompiledPages,
                ...(needsCompiledFarmMarkdownPages(preset)
                  ? {}
                  : { onCompileError: (message: string) => logger.warn(message) }),
              }),
            ]
          : []),
        ...(farmCoreRoot &&
        bundledMarkdownPages.length > 0 &&
        bundledMarkdownPages.length === collectFarmMarkdownPageBodies(pageRoutes).length
          ? [farmOmitMarkdownCompilerPlugin(farmCoreRoot)]
          : []),
        {
          name: "farm-virtual-ssr-entry",
          resolveId: {
            filter: { id: exactIdPattern([virtualEntryId, "\0virtual:farm-ssr-entry"]) },
            handler(id) {
              if (id === virtualEntryId || id === "\0virtual:farm-ssr-entry") {
                return virtualEntryId;
              }
              return null;
            },
          },
          load: {
            filter: { id: exactIdPattern([virtualEntryId]) },
            handler(id) {
              if (id === virtualEntryId) {
                return virtualEntryCode;
              }
              return null;
            },
          },
        },
        {
          name: "capture-ssr-bundle",
          configResolved(config) {
            polyroute = hasPolyroutePlugin(config.plugins);
            // Cloudflare Workers can't read the core module files Polyroute writes beside the
            // server bundle, and workerd refuses to compile WebAssembly from bytes. Nitro's
            // Cloudflare presets load the `.wasm?module` imports Polyroute writes instead.
            if (polyroute && importsPolyrouteCoreModules(preset)) {
              usePolyrouteCoreModuleImports(config.plugins, preset);
            }
          },
          enforce: "post",
          generateBundle: {
            // Retain assets emitted by user plugins, including post-generateBundle hooks.
            order: "post",
            handler(_options, bundle) {
              ssrBundle = bundle;

              // Find entry file
              for (const [fileName, file] of Object.entries(bundle)) {
                if (file.type === "chunk" && file.isEntry) {
                  ssrEntryFile = fileName;
                  break;
                }
              }

              if (!ssrEntryFile) {
                throw new Error("No entry point found in SSR bundle");
              }

              const missing = findRouteFilesWithoutComponent(
                [...pageRoutes, ...layoutRoutes, ...routeSlots].map((route) => route.modulePath),
                (id) => this.getModuleInfo(id),
              );
              if (missing.length > 0) {
                logger.warn(describeRouteFilesWithoutComponent(missing, root));
              }
            },
          },
        },
      ],
      mode: "production",
      css: postcssConfigDir
        ? {
            postcss: postcssConfigDir,
          }
        : undefined,
      resolve: {
        alias: [
          ...(shouldAliasReactServerToWebBuild(config.renderer, preset)
            ? [createFarmReactWebServerAlias(hasReactDomEdgeServerBuild(root))]
            : []),
          ...Object.entries(createFarmSourceAlias(root, config.srcDir)).map(
            ([find, replacement]) => ({ find, replacement }),
          ),
        ],
        // Route modules and the renderer adapter must share one runtime instance.
        dedupe: [...(config.renderer.dedupe || [])],
      },
    };
    await viteBuild(mergeFarmProductionViteConfig(serverViteConfig, config.vite));
  } finally {
    if (postcssConfigDir) {
      try {
        await fs.rm(postcssConfigDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  return {
    polyroute,
    bundle: ssrBundle!,
    entryFile: ssrEntryFile!,
    configuredHeaderRoutes,
    middlewareRoutes,
  };
}

/** The app's package name and version, which name the default MCP server. */
function readFarmAppPackageIdentity(root: string): { name?: unknown; version?: unknown } {
  try {
    return JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  } catch {
    return {};
  }
}

/** When each static page's file last changed, for the generated sitemap's lastmod. */
function readFarmPageLastModified(pageRoutes: UniversalPageRoute[]): Record<string, string> {
  const lastModified: Record<string, string> = {};
  for (const route of pageRoutes) {
    if (route.pattern.includes("[")) continue;
    try {
      lastModified[route.pattern] = statSync(
        route.markdownSourcePath ?? route.modulePath,
      ).mtime.toISOString();
    } catch {
      // A page without a readable file is listed without a lastmod.
    }
  }
  return lastModified;
}

/**
 * Docs page URLs, and their `.md` URLs, that a path-specific guard covers (non-root
 * middleware.ts, a config or integration middleware matcher naming the path), decided
 * at build time like the page listings. The docs API, llms.txt, llms-full.txt, and the
 * sitemaps answer anyone, so they leave these pages out; the pages themselves still
 * answer after their guard. Guards that cover every path hide nothing, as for the page
 * listings.
 *
 * @internal
 */
export function getFarmDocsGuardedPaths(
  config: ResolvedFarmConfig,
  middlewareRoutes: readonly { path: string }[],
): string[] {
  if (!config.docs?.enabled) return [];
  const options = { root: config.root, srcDir: config.srcDir };
  const guards = {
    config: { middleware: config.middleware, integrations: config.integrations },
    middlewareRoutes,
  };
  return getFarmDocsRoots(config.docs)
    .flatMap((docsRoot) =>
      discoverFarmDocsPages(resolveFarmDocsContentDir(docsRoot, options), docsRoot),
    )
    .flatMap((page) => [page.href, getFarmDocsMarkdownPath(page.href)])
    .filter((pathname) => farmPathGuardCoversPage(guards, pathname));
}

/**
 * Root paths the docs engine answers that the app serves itself, so the
 * production server leaves them to the app: /llms.txt and /llms-full.txt
 * (agent.llmsTxt, llms.ts, llms-full.ts), /sitemap.xml (agent.sitemap, sitemap.ts), and
 * /robots.txt (agent.crawlers, robots.ts). A public file needs no entry, since
 * the platform serves it before any route.
 */
export function getFarmAppOwnedDocsEnginePaths(
  agent:
    | (Pick<ResolvedFarmConfig["agent"], "llmsTxt"> &
        Partial<Pick<ResolvedFarmConfig["agent"], "crawlers" | "sitemap">>)
    | undefined,
  applicationMetadataRoutes: ReadonlyArray<
    Pick<UniversalApplicationMetadataRoute, "kind" | "pattern">
  >,
): string[] {
  const llmsTxt = agent?.llmsTxt;
  const ownedByFile = (kind: UniversalApplicationMetadataRoute["kind"]) =>
    applicationMetadataRoutes.some(
      (metadata) => metadata.kind === kind && metadata.pattern === "/",
    );
  return [
    ...(llmsTxt?.enabled || ownedByFile("llms") ? ["/llms.txt"] : []),
    ...((llmsTxt?.enabled && llmsTxt.full) || ownedByFile("llms-full") ? ["/llms-full.txt"] : []),
    ...(agent?.sitemap?.enabled || ownedByFile("sitemap") ? ["/sitemap.xml"] : []),
    ...(agent?.crawlers?.enabled || ownedByFile("robots") ? ["/robots.txt"] : []),
  ];
}

/**
 * The docs adapter's handler factory in the generated server, and the runtime config it is
 * called with: one object for a single docs root, an array with the main root first for
 * several. Both read `farmDocsResolvedConfig`, and the config module when there is one.
 *
 * @internal
 */
export function generateFarmDocsAdapterHandlerArguments(
  docs: Pick<FarmDocsResolvedConfig, "roots"> | undefined,
  docsConfigModulePath: string | undefined,
  favicon?: string,
): { factory: string; config: string } {
  const runtimeConfig = (root: string) => `{${
    favicon
      ? `
  favicon: ${JSON.stringify(favicon)},`
      : ""
  }
  ${
    docsConfigModulePath
      ? `...getFarmDocsConfigModuleRuntimeConfig(farmDocsConfigModule.default || farmDocsConfigModule, ${root}.entry, ${root}.configOverrides),`
      : `...${root}.config,`
  }
  entry: ${root}.config?.entry || String(${root}.entry || "/docs").replace(/^\\/+|\\/+$/g, "") || "docs",
  docsPath: ${root}.entry,
  contentDir: ${root}.contentDir || ${root}.config?.contentDir,
}`;
  if (docs?.roots?.length) {
    // The adapter takes a page's source path relative to its root's rootDir and looks its
    // compiled module up by it. A bundled extra root carries its own rootDir, so the handler
    // options leave rootDir out; the adapter would prefer theirs over every config's.
    return {
      factory: "createFarmDocsAdapterMultiRuntimeHandler",
      config: `[farmDocsResolvedConfig, ...farmDocsResolvedConfig.roots].map((farmDocsRoot) => ({
  ...${runtimeConfig("farmDocsRoot")},
  rootDir: farmDocsRoot.rootDir || farmDocsRuntimeRoot,
}))`,
    };
  }
  return {
    factory: "createFarmDocsAdapterRuntimeHandler",
    config: runtimeConfig("farmDocsResolvedConfig"),
  };
}

/**
 * Generate virtual entry code that bundles all routes
 * This creates managers at runtime from bundled code
 */
export function generateFarmDocsRuntimeConfigExpression(
  docs: ResolvedFarmConfig["docs"],
  precompiled = false,
  bundledRootPaths: readonly string[] = [],
): string {
  if (!docs.enabled) return "null";

  const serializableDocs = docs.roots?.length
    ? {
        ...docs,
        // React elements and functions do not survive JSON; see runtimeConfig below.
        roots: docs.roots.map((docsRoot) => ({ ...docsRoot, runtimeConfig: undefined })),
      }
    : docs;
  const baseConfig = {
    ...serializableDocs,
    contentDir: undefined,
    ...(precompiled ? { configPath: undefined } : {}),
    config: undefined,
    // React elements and functions do not survive JSON. The server bundle imports the
    // config module for those instead (see farmDocsConfigModule).
    runtimeConfig: undefined,
  };
  const nestedConfig = {
    ...docs.config,
    contentDir: undefined,
  };

  if (precompiled) {
    return JSON.stringify({
      ...baseConfig,
      config: nestedConfig,
    });
  }

  const expression = `farmDocsBundledContentDir
  ? {
      ...${JSON.stringify(baseConfig)},
      contentDir: farmDocsBundledContentDir,
      config: {
        ...${JSON.stringify(nestedConfig)},
        contentDir: farmDocsBundledContentDir,
      },
    }
  : ${JSON.stringify({ ...serializableDocs, runtimeConfig: undefined })}`;
  if (!docs.roots?.length) return expression;

  // Each extra root's content is bundled under farm-docs-roots/<index>, beside the main
  // root's, when the deployment carries the content with it. It keeps its path from the app
  // root there (see getFarmDocsBundledRootPaths), and that directory is the root's rootDir.
  return `((farmDocs, farmDocsBundledRootPaths) => ({
  ...farmDocs,
  roots: farmDocs.roots.map((farmDocsRoot, index) => {
    const rootDir = farmDocsBundledRootsDir
      ? farmDocsJoin(farmDocsBundledRootsDir, String(index))
      : null;
    const contentDir = rootDir && farmDocsJoin(rootDir, farmDocsBundledRootPaths[index] || "");
    return contentDir && farmDocsExistsSync(contentDir)
      ? { ...farmDocsRoot, rootDir, contentDir, config: { ...farmDocsRoot.config, contentDir } }
      : farmDocsRoot;
  }),
}))(${expression}, ${JSON.stringify(bundledRootPaths)})`;
}

/**
 * Quote a filesystem path for use as an import specifier in generated code.
 * Windows paths contain backslashes, which JavaScript string literals treat
 * as escape sequences (e.g. `\f` in `E:\farm`), producing specifiers the
 * bundler cannot resolve. Normalize to forward slashes and JSON-quote.
 */
export function toVirtualEntryImportSpecifier(modulePath: string): string {
  return JSON.stringify(modulePath.replace(/\\/g, "/"));
}

/**
 * Runtime source that remounts the native `auth` integration in a built server.
 *
 * `resolveConfig` turns a top-level `auth` config into `integrations.auth`, but
 * the generated production entry never calls `resolveConfig`: it rebuilds its
 * integration map by re-evaluating the raw user config module, where auth only
 * exists as `auth: true`. Without this the auth routes are absent from every
 * production build and each one 404s while dev serves them.
 *
 * The import is literal so the bundler traces `@farm.js/auth` into the server
 * output, and both pieces are empty when auth is disabled so nothing is pulled
 * in for apps that do not use it.
 */
export function generateNativeAuthIntegrationSource(auth: ResolvedFarmConfig["auth"] | undefined): {
  importSource: string;
  registerSource: string;
} {
  if (auth?.enabled !== true) {
    return { importSource: "", registerSource: "" };
  }

  return {
    importSource: `import { createFarmAuthIntegration as __farmCreateAuthIntegration } from "@farm.js/auth/internal";`,
    // resolveConfig rejects configuring both `auth` and `integrations.auth`,
    // so this never overwrites a user-supplied integration.
    registerSource: `configuredIntegrations.auth = __farmCreateAuthIntegration(${JSON.stringify(auth)}, {
  root: process.cwd(),
  mode: "production",
});`,
  };
}

/**
 * Runtime source for the production entry's integration request dispatch.
 *
 * `matchLocalIntegrationRequest` stays route-only: it answers "does this URL
 * belong to an emitted integration route", which is what configured-rewrite
 * precedence needs. Request dispatch deliberately does not go through it.
 * Integration middleware is not route scoped (it is how `protectedRoutes`
 * guards and provider session refresh are mounted), so gating dispatch on a
 * route match let anonymous requests reach protected pages. Every request is
 * dispatched instead, exactly like the dev server runs the same middleware.
 */
export function generateIntegrationRequestRuntimeSource(options: {
  hasServerRuntimeIntegrations: boolean;
}): string {
  return `
function matchLocalIntegrationRequest(request) {
  ${
    options.hasServerRuntimeIntegrations
      ? `return matchIntegrationRoute(serverRuntimeIntegrations, {
    pathname: new URL(request.url).pathname,
    method: request.method,
  });`
      : "return null;"
  }
}

async function handleIntegrationRequest(request, ranMiddleware, clientAddress, reportRuntimeError) {
  ${
    options.hasServerRuntimeIntegrations
      ? `try {
    return await dispatchIntegrationRequests(
      serverRuntimeIntegrations,
      {
        config: integrationRuntimeConfig,
        isDev: false,
        isProd: true,
      },
      request,
      { ranMiddleware, clientAddress },
    );
  } catch (error) {
    // Integration middleware on any other request keeps failing that request.
    if (!matchLocalIntegrationRequest(request)) throw error;
    // A throwing integration route answers 500, as an API route does: a plugin's
    // runtime.error observes the throw, and runtime.after still sees this 500.
    console.error("[Integration Error] " + new URL(request.url).pathname + ":", error);
    await reportRuntimeError?.(error);
    return {
      response: new Response(JSON.stringify({ error: "Internal Server Error" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
      setCookies: [],
    };
  }`
      : `return { response: null, setCookies: [] };`
  }
}

// Merge Set-Cookie values forwarded by a passthrough integration middleware
// into the deferred header bag that every downstream response already applies.
function withFarmIntegrationSetCookies(headers, cookies) {
  if (!cookies || cookies.length === 0) return headers;
  const merged = new Headers(headers || undefined);
  for (const cookie of cookies) {
    merged.append("set-cookie", cookie);
  }
  return merged;
}
`;
}

export function generateConfiguredResponseHeadersRuntimeSource(): string {
  return `
// Configured patterns are immutable build output. Reuse the page matcher's
// fixed-segment preparation, retaining the complete matcher for catch-alls.
const preparedHeaderRoutes = configuredHeaderRoutes.map(function(route) {
  const segments = splitRuntimePath(route.source);
  return { headers: route.headers, segments, prepared: prepareRuntimePageSegments(segments) };
});

function getConfiguredSetCookieHeaders(headers) {
  const getSetCookie = headers.getSetCookie;
  if (typeof getSetCookie === "function") return getSetCookie.call(headers);
  const value = headers.get("set-cookie");
  return value ? [value] : [];
}

// Owned responses (core's owned-response.ts, RFC 0002) are edited in place.
function farmEditableHeaders(response) {
  return (globalThis[Symbol.for("farm.ownedResponses")] ??= new WeakSet()).has(response)
    ? response.headers
    : new Headers(response.headers);
}

function farmResponseWithHeaders(response, headers) {
  if (!headers || headers === response.headers) return response;
  const output = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
  (globalThis[Symbol.for("farm.ownedResponses")] ??= new WeakSet()).add(output);
  return output;
}

function applyConfiguredResponseHeaders(response, pathname) {
  if (preparedHeaderRoutes.length === 0) return response;
  const pathnameSegments = splitRuntimePath(pathname).map(decodeRouteSegment);
  let headers;
  for (const headerRoute of preparedHeaderRoutes) {
    const matched = headerRoute.prepared
      ? matchPreparedRuntimePageSegments(headerRoute.prepared, pathnameSegments)
      : matchRuntimePathSegments(headerRoute.segments, pathnameSegments);
    if (!matched) continue;
    for (const header of headerRoute.headers) {
      const currentHeaders = headers || response.headers;
      const normalizedKey = header.key.toLowerCase();
      if (normalizedKey === "set-cookie") {
        if (getConfiguredSetCookieHeaders(currentHeaders).includes(header.value)) continue;
        if (!headers) headers = farmEditableHeaders(response);
        headers.append("Set-Cookie", header.value);
      } else {
        const currentValue = currentHeaders.get(header.key);
        if (currentValue === header.value) continue;
        if (!headers) headers = farmEditableHeaders(response);
        if (normalizedKey === "link") {
          appendFarmLinkHeader(headers, header.value);
        } else {
          headers.set(header.key, header.value);
        }
      }
    }
  }

  return farmResponseWithHeaders(response, headers);
}
`.trim();
}

export function generatePreloadResponseRuntimeSource(): string {
  return `
// Farm builds buffered HTML responses from strings it already holds. Remember
// that string per body stream so later steps can use it instead of draining and
// re-encoding the body: the preload budget scans it, and compression compresses
// it in one call. Header-only rebuilds (middleware and configured headers) pass
// the same stream through and keep the entry; anything that changes the body
// (plugins, clone/tee) creates a new stream and falls back to reading it, so a
// changed body is never paired with a stale string.
const farmOwnedResponses = (globalThis[Symbol.for("farm.ownedResponses")] ??= new WeakSet());
const farmBufferedHtml = new WeakMap();

// A Response Farm creates for this request. Later header steps edit it in place
// instead of copying it; responses from app code are never owned. Same registry
// as core's owned-response.ts (RFC 0002).
function farmOwnedResponse(body, init) {
  const response = new Response(body, init);
  farmOwnedResponses.add(response);
  return response;
}

// node-server registers srvx's FastResponse here (RFC 0002). A buffered page
// built with it keeps its HTML as a string until something reads the body, and
// srvx writes that string in one call, as it does the bytes of a compressed
// answer built with it. Other runtimes keep the Web Response.
let FarmNodePageResponse;
function useFarmNodePageResponse(ResponseClass) {
  FarmNodePageResponse = ResponseClass;
}

// HTML of buffered pages built as FarmNodePageResponse, keyed by the response:
// its body always comes from this string, and looking it up never creates the
// Web body the way reading response.body would.
const farmLazyBufferedHtml = new WeakMap();

// Complete HTML documents proved preload-free at creation time when no Link
// header was configured, letting applyFarmPreloadBudget skip header parsing.
const farmNoPreloadResponses = new WeakSet();

// Only the response built from a stored shell can reuse its preload scan and
// compressed bytes. Replacing the body creates a new response.
const farmResponseShells = new WeakMap();

function hasFarmContentType(headers) {
  if (!headers) return false;
  if (typeof headers.has === "function") return headers.has("content-type");
  for (const key in headers) if (key.toLowerCase() === "content-type") return true;
  return false;
}

// A complete HTML document Farm built for this request. Same contract as
// farmOwnedResponse followed by rememberFarmBufferedHtml.
function farmOwnedHtmlResponse(html, init) {
  if (
    !FarmNodePageResponse ||
    typeof html !== "string" ||
    html.charCodeAt(0) === 0xfeff ||
    !hasFarmContentType(init?.headers)
  ) {
    return rememberFarmBufferedHtml(farmOwnedResponse(html, init), html);
  }
  const response = new FarmNodePageResponse(html, init);
  farmOwnedResponses.add(response);
  farmLazyBufferedHtml.set(response, html);
  return response;
}

function isFarmOwnedResponseForPreload(response) {
  return farmOwnedResponses.has(response);
}

// Header-only rebuild: in place for an owned response, otherwise a copy Farm owns.
function farmPreloadHeadersResponse(response, edit) {
  if (isFarmOwnedResponseForPreload(response)) {
    edit(response.headers);
    return response;
  }
  const headers = new Headers(response.headers);
  edit(headers);
  return farmOwnedResponse(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function rememberFarmBufferedHtml(response, html) {
  if (farmLazyBufferedHtml.has(response)) return response;
  // Response.text() strips a leading BOM, so a BOM document keeps reading its
  // body to preserve that behavior.
  if (typeof html === "string" && html.charCodeAt(0) !== 0xfeff && response.body) {
    farmBufferedHtml.set(response.body, html);
  }
  return response;
}

function getFarmOwnedBufferedHtml(response) {
  const lazyHtml = farmLazyBufferedHtml.get(response);
  if (lazyHtml !== undefined) return lazyHtml;
  const body = response.body;
  if (!body || response.bodyUsed || body.locked) return undefined;
  return farmBufferedHtml.get(body);
}

// The nonce policy for a page. One that Farm holds as text is filtered as text and stays a
// buffered page; a body that streams goes through the filter chunk by chunk.
function applyFarmPageCspNonce(response, security, nonce) {
  const html = response.headers.get("content-type")?.toLowerCase().includes("text/html")
    ? getFarmOwnedBufferedHtml(response)
    : undefined;
  if (html === undefined) return applyFarmCspNonceToResponse(response, security, nonce);
  const policy = getFarmSecurityHeader(security, nonce);
  const edit = (headers) => {
    headers.set(policy.key, policy.value);
    headers.delete("content-length");
  };
  const filtered = filterFarmCspNonces(html, nonce);
  if (filtered === html) return farmPreloadHeadersResponse(response, edit);
  if (!farmLazyBufferedHtml.has(response)) response.body?.cancel().catch(() => {});
  const headers = new Headers(response.headers);
  edit(headers);
  return farmOwnedHtmlResponse(filtered, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function getFarmBufferedPreloadMarker(html) {
  // Prove eligibility while Farm still owns the complete document string.
  // Candidate-bearing or unknown bodies must retain the full parser path.
  // Response.text() strips a leading UTF-8 BOM; retain that legacy behavior.
  return typeof html === "string" && html.charCodeAt(0) !== 0xfeff && !hasFarmHtmlPreloadToken(html) ? "none" : "1";
}

async function applyFarmPreloadBudget(response, pathname, request) {
  if (farmNoPreloadResponses.has(response)) return response;
  let headers = response.headers;
  const linkHeader = headers.get("Link") || "";
  const isHtml = headers.get("Content-Type")?.toLowerCase().includes("text/html");
  const isStreaming = headers.get("x-farm-preload-streaming") === "1";
  const bufferedMarker = headers.get("x-farm-preload-buffered");
  const hasNoHtmlPreloads = bufferedMarker === "none";
  const isBuffered = bufferedMarker === "1" || hasNoHtmlPreloads;
  if (!isHtml) {
    if (!isStreaming && !isBuffered) return response;
    return farmPreloadHeadersResponse(response, (editable) => {
      editable.delete("x-farm-preload-streaming");
      editable.delete("x-farm-preload-buffered");
    });
  }

  const isLazyPage = farmLazyBufferedHtml.has(response);
  if (isStreaming || !isBuffered || (!isLazyPage && response.body === null)) {
    const managed = manageFarmLinkHeaderPreloads(linkHeader, farmPreloadConfig);
    reportFarmPreloadWarnings(managed.warnings, managed.warnings.length > 0
      ? "route " + (pathname ?? getFarmRoutePathname(new URL(request.url).pathname))
      : undefined);
    // Unknown streams retain their body and ownership when no headers change.
    // Empty Link values and even unrecognized internal markers still need cleanup.
    if (!headers.has("x-farm-preload-streaming") &&
        !headers.has("x-farm-preload-buffered") &&
        (managed.value || null) === headers.get("Link")) return response;
    return farmPreloadHeadersResponse(response, (editable) => {
      editable.delete("x-farm-preload-streaming");
      editable.delete("x-farm-preload-buffered");
      if (managed.value) editable.set("Link", managed.value);
      else editable.delete("Link");
    });
  }

  // Keep the document/header budget semantics (including unchanged Link
  // formatting), but do not consume and re-encode a proven preload-free body.
  const ownedHtml = hasNoHtmlPreloads ? undefined : getFarmOwnedBufferedHtml(response);
  const html = hasNoHtmlPreloads ? "" : (ownedHtml ?? await response.text());
  const managed = manageFarmDocumentPreloads(html, linkHeader, farmPreloadConfig,
    ownedHtml === undefined ? undefined : farmResponseShells.get(response));
  // A remembered document the budget left unchanged keeps its unread body.
  const reusesBody = hasNoHtmlPreloads || (ownedHtml !== undefined && managed.html === html);
  if (ownedHtml !== undefined && !reusesBody && !isLazyPage) {
    response.body?.cancel().catch(() => {});
  }
  reportFarmPreloadWarnings(managed.warnings, managed.warnings.length > 0
    ? "route " + (pathname ?? getFarmRoutePathname(new URL(request.url).pathname))
    : undefined);
  const applyBudgetHeaders = (editable) => {
    editable.delete("x-farm-preload-streaming");
    editable.delete("x-farm-preload-buffered");
    if (managed.linkHeader) editable.set("Link", managed.linkHeader);
    else editable.delete("Link");
    if (managed.html !== html) editable.delete("Content-Length");
  };
  if (reusesBody) return farmPreloadHeadersResponse(response, applyBudgetHeaders);
  const rebuiltHeaders = new Headers(headers);
  applyBudgetHeaders(rebuiltHeaders);
  // A rebuilt document is still a complete string Farm holds.
  return farmOwnedHtmlResponse(managed.html, {
    status: response.status,
    statusText: response.statusText,
    headers: rebuiltHeaders,
  });
}
`.trim();
}

/** Import the renderer's app setup module in the server entry and pass it to the renderer. */
function generateFarmRendererAppSetupServerCode(config: ResolvedFarmConfig): string {
  const appSetupPath = resolveFarmRendererAppSetup(config.root || process.cwd(), config.renderer);
  if (!appSetupPath) return "";
  return `
import __farmAppSetup from ${JSON.stringify(toPosixPath(appSetupPath))};
if (typeof ReactDOMServer.configureApp !== "function") {
  throw new Error(${JSON.stringify(`Renderer \`${config.renderer.name}\` does not support \`appSetup\`: its server module must export configureApp().`)});
}
ReactDOMServer.configureApp(__farmAppSetup);`;
}

function generateVirtualEntryCode(
  apiRoutes: UniversalAPIRoute[],
  pageRoutes: UniversalPageRoute[],
  layoutRoutes: Array<{ pattern: string; modulePath: string }>,
  routeSlots: UniversalRouteSlot[],
  errorRoutes: UniversalBoundaryRoute[],
  metadataImageRoutes: UniversalMetadataImageRoute[],
  applicationMetadataRoutes: UniversalApplicationMetadataRoute[],
  middlewareRoutes: UniversalMiddlewareRoute[],
  redirectRoutes: ProgrammaticRedirectRoute[],
  configuredRewriteRoutes: RewriteConfig[],
  configuredHeaderRoutes: UniversalConfiguredHeaderRoute[],
  openAPIReference: UniversalOpenAPIReference | null,
  notFoundPath: string | null,
  instrumentationPath: string | null,
  config: ResolvedFarmConfig,
  farmDocsPrecompiledManifest: FarmDocsCompiledManifest | null,
  configModulePath: string | null,
  hasServerRuntimeIntegrations: boolean,
  hasRuntimeIntegrationConfig: boolean,
  hasConfiguredRuntimePlugins: boolean,
  hasServerRuntimePlugins: boolean,
  preset: string,
  i18nCatalogs: FarmI18nCatalogs,
  isolatedClientBoundaryModules: ReadonlySet<string>,
  hydrationPlanCache: Map<string, ClientModuleHydrationPlan>,
  mobileShellLoadingRoutes: UniversalBoundaryRoute[] = [],
  farmDocsAnalyticsPages: readonly string[] = [],
  sourceSnapshot?: FarmSourceSnapshotStore,
): string {
  // `renderer: false`: no pages, so every miss answers JSON rather than a rendered page.
  const farmRendererDisabled = isFarmRendererDisabled(config.renderer);
  // experimental.staticNotFound: the build renders the not-found page once for Vercel to serve.
  const farmStaticNotFoundBuild =
    preset === "vercel" && config.experimental?.staticNotFound === true && !farmRendererDisabled;
  // Farm answers every request on Vercel, so it is Farm that turns an isr route rule into the
  // Cache-Control Vercel's CDN stores a page by.
  const appliesIsrRules =
    preset === "vercel" && Object.values(config.routeRules || {}).some((rule) => rule?.isr);
  // experimental.staticPages, or a route rule that prerenders pages: the build prerenders pages
  // that set no rendering mode, and the server tells it which renders read request state. With
  // neither, the server carries none of it.
  const farmStaticPagesBuild =
    !farmRendererDisabled &&
    (resolveFarmStaticPagesMode(config.experimental?.staticPages) !== "off" ||
      Object.values(config.routeRules).some(isPrerenderRouteRule));
  // Pages whose search.preserve Farm links honor; none leaves the runtime and documents unchanged.
  const searchPreserveRoutes = pageRoutes.flatMap((route) =>
    route.searchPreserve ? [route.searchPreserve] : [],
  );
  const searchPreserveRoutesSource =
    searchPreserveRoutes.length > 0 ? JSON.stringify(searchPreserveRoutes) : "";
  // Islands mode runs `"use server"` actions posted to a page (RFC 0003).
  const farmIslandsMode =
    resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config)) === "islands";
  // A renderer other than React with server actions on runs them the same way, without islands.
  const farmRendererActions = resolveFarmIslxActionsMode(config) === "renderer";
  const farmClientBoot = canBootFarmIslandsClient(config);
  const farmMobileClient = shouldBuildFarmMobileClient(config);
  // farm build --mobile with mobile.shells: this server renders page shells for its token.
  const farmMobileShells = farmMobileClient && config.mobileShells ? config.mobileShells : null;
  // Node and Bun both implement node:zlib's streaming compressors; edge runtimes have no zlib.
  const hasCompressionRuntime =
    config.compress &&
    resolveFarmInstrumentationRuntime(preset) !== "edge" &&
    canSendCompressedResponses(preset);
  // agent.crawlers serves /robots.txt unless a root robots.ts owns it.
  const servesAgentRobotsTxt =
    Boolean(config.agent?.crawlers?.enabled) &&
    !applicationMetadataRoutes.some(
      (metadata) => metadata.kind === "robots" && metadata.pattern === "/",
    );
  // agent.sitemap serves /sitemap.xml unless a root sitemap.ts owns it.
  const servesAgentSitemap =
    Boolean(config.agent?.sitemap?.enabled) &&
    !applicationMetadataRoutes.some(
      (metadata) => metadata.kind === "sitemap" && metadata.pattern === "/",
    );
  // agent.mcp serves the default read-only MCP server at /mcp unless the app mounts
  // @farm.js/mcp or has an API route at /api/mcp. A page route that answers /mcp, and an
  // MCP server published or registered at runtime, are checked when a request asks.
  const servesDefaultMCP =
    config.agent?.mcp === true &&
    !farmConfigMountsMCP(config) &&
    !apiRoutes.some((route) => route.path === "/api/mcp");
  // agent.aiCatalog lists the MCP servers @farm.js/mcp mounts and those registered with
  // registerFarmMCPServer, which a docs runtime or app code does when the server starts,
  // so the build cannot tell whether any will be. With none, it answers nothing.
  const servesAiCatalog = config.agent?.aiCatalog !== false;
  const hasApplicationMetadataRoutes = applicationMetadataRoutes.length > 0;
  const hasAppLlmsRoute = applicationMetadataRoutes.some(
    (metadata) => metadata.kind === "llms" || metadata.kind === "llms-full",
  );
  const hasLlmsTxtRuntime = Boolean(config.agent?.llmsTxt?.enabled) || hasAppLlmsRoute;
  const hasAgentListedPages = servesAgentSitemap || servesDefaultMCP || hasLlmsTxtRuntime;
  const hasMetadataRouteResponse =
    hasApplicationMetadataRoutes ||
    servesAgentRobotsTxt ||
    servesAgentSitemap ||
    Boolean(config.agent?.llmsTxt?.enabled);
  const hasAgentManifest = config.agent?.manifest !== false;
  const hasAgentApiCatalog = Boolean(config.agent?.apiCatalog);
  const hasThemeRuntime = Boolean(config.theme && config.theme.enabled !== false);
  const hasI18nRuntime = Boolean(config.i18n?.enabled);
  const hasInstrumentation = Boolean(instrumentationPath);
  const needsFolderScopeCheck = [
    ...errorRoutes,
    ...(farmMobileShells ? mobileShellLoadingRoutes : []),
  ].some((route) => getRouteFolderScope(route.pattern) !== null);
  const hasPluginRuntime = hasRuntimeIntegrationConfig || hasServerRuntimePlugins;
  // Decided when the server starts, from its environment; see createFarmInfraAnalyticsPlugin.
  const hasInfraAnalyticsRuntime =
    config.analytics !== false && resolveFarmInstrumentationRuntime(preset) === "nodejs";
  // The app's pages report the WebMCP tool calls they run; see FARM_WEBMCP_REPORT_PATH.
  const reportsWebMCPCalls = hasInfraAnalyticsRuntime && _farmWebMCPReportsEnabled(config.plugins);
  const hasPrecompiledDocs = Boolean(farmDocsPrecompiledManifest);
  const adapterOwnsDocsRuntime = hasFarmDocsRuntimeAdapter(config.docs);
  if (config.docs?.enabled && config.docs.roots?.length && !adapterOwnsDocsRuntime) {
    throw new Error(
      "Several docs roots need a docs adapter; Farm's built-in docs renderer serves a single " +
        "docs root.",
    );
  }
  // The adapter renders icons, MDX components, and callbacks from the docs config, which
  // JSON cannot carry, so the server bundle imports the config module itself.
  const docsConfigModulePath =
    adapterOwnsDocsRuntime &&
    !hasPrecompiledDocs &&
    config.docs.configPath &&
    !config.docs.configPath.endsWith(".json")
      ? config.docs.configPath
      : undefined;
  // Found at build time: a deployed server may not have the app's public directory.
  const docsPublicFavicon =
    config.docs?.enabled && !hasPrecompiledDocs
      ? findFarmPublicFavicon(config.root || process.cwd(), { publicDir: config.publicDir })
      : undefined;
  const adapterHandler = generateFarmDocsAdapterHandlerArguments(
    config.docs,
    docsConfigModulePath,
    adapterOwnsDocsRuntime ? docsPublicFavicon : undefined,
  );
  const rendererStreamingCapabilities = getFarmRendererStreamingCapabilitiesForRuntime(
    config.renderer,
    getFarmPresetRuntime(preset),
  );
  // React renders a page that does not suspend in one synchronous pass with
  // renderToString; see renderFarmElementSync.
  const hasReactSyncRender = isReactRenderer(config.renderer);
  const hasGeneratedMetadataImages = metadataImageRoutes.some(
    (image) => image.sourceType === "module",
  );
  // `runtime: "edge"` middleware files, when this target runs them in front of static files.
  const edgeMiddlewareFilePaths = farmTargetRunsEdgeMiddleware(preset)
    ? middlewareRoutes.filter(isFarmEdgeMiddlewareRoute).map((route) => route.filePath)
    : [];
  const hasMiddlewareRuntime =
    middlewareRoutes.length > 0 || hasFarmMiddlewareConfig(config.middleware);
  const farmDocsFontAssets = config.docs?.enabled
    ? toFarmDocsPublicFontAssets(resolveFarmDocsFontAssets(config.root))
    : [];
  const integrationProviders = getIntegrationProviders(config.integrations);
  const renderedIntegrationProviders = integrationProviders.filter(
    (provider) => provider.component || provider.type === "clerk",
  );
  if (
    renderedIntegrationProviders.length > 0 &&
    !getFarmRendererCapabilities(config.renderer).functionComponents
  ) {
    throw new Error(
      `Integration provider components are not supported by the "${config.renderer.name}" renderer.`,
    );
  }
  const providerServerModules = generateFarmIntegrationProviderServerModules(
    renderedIntegrationProviders,
    config.root,
    config.renderer.componentExtensions ?? [],
  );
  const resolvedIntegrationProviderFallback = Object.fromEntries(
    Object.entries(config.integrations).flatMap(([name, integration]) => {
      const configuredProviders = (integration as { providers?: unknown } | null)?.providers;
      const providers = Array.isArray(configuredProviders) ? configuredProviders : [];
      if (providers.some((provider) => typeof provider?.component === "function")) {
        throw new Error(
          `Integration provider components in production must use an importable component reference, for example component: { module: "@/components/provider" }.`,
        );
      }
      return providers.length > 0 ? [[name, { providers }]] : [];
    }),
  );
  const unsupportedIntegrationProvider = renderedIntegrationProviders.find(
    (provider) => !providerSupportsIslands(provider),
  );
  const isolatedHydrationMode = resolveFarmIsolatedClientHydrationMode(
    config.experimental?.isolatedClientHydration,
    {
      serverComponents:
        resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config)) === "rsc",
      hasUnsupportedIntegrationProvider: Boolean(unsupportedIntegrationProvider),
    },
  );
  const hydrationPlanOptions = getFarmClientHydrationPlanOptions(
    config.renderer,
    Boolean(unsupportedIntegrationProvider),
  );
  const pageHydrationPlanOptions = {
    ...hydrationPlanOptions,
    serverOwners:
      resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config)) === "islands",
  };
  // One source snapshot for every plan and analysis in the virtual SSR entry, starting from
  // what the route manager's plan already read, parsed, and resolved.
  const runWithEntrySnapshot = <T>(operation: () => T) =>
    sourceSnapshot
      ? withFarmSourceSnapshotOf(sourceSnapshot, operation)
      : withFarmSourceSnapshot(operation);
  const {
    layoutHydrationPlans,
    pageHydrationPlans,
    orderedPageRoutes,
    pageRootStrategies,
    layoutSkipKeptRender,
    slotHydrates,
    statusPagePlans,
  } = runWithEntrySnapshot(() => {
    const layoutHydrationPlans = layoutRoutes.map((layout) => ({
      ...layout,
      hydration: getCachedClientModuleHydrationPlan(
        layout.modulePath,
        config.root,
        isolatedHydrationMode,
        hydrationPlanCache,
        {
          ...hydrationPlanOptions,
          layout: true,
          serverTreeLayouts: pageHydrationPlanOptions.serverOwners,
        },
      ),
    }));
    const markdownPagePlan = createMarkdownPageHydrationPlanner(
      resolveFarmMdxComponentsModulePath(resolveMdxConfig(config.mdx), config.root),
      config.root,
      isolatedHydrationMode,
      { ...hydrationPlanOptions, packageReferences: pageHydrationPlanOptions.serverOwners },
    );
    const pageHydrationPlans = new Map(
      pageRoutes.map((route) => [
        route.modulePath,
        isFarmMarkdownPageFile(route.modulePath)
          ? markdownPagePlan()
          : getCachedClientModuleHydrationPlan(
              route.modulePath,
              config.root,
              isolatedHydrationMode,
              hydrationPlanCache,
              pageHydrationPlanOptions,
            ),
      ]),
    );
    // Order with the shared route-specificity contract, not a local score. An
    // additive per-segment score is not equivalent to the segment-wise comparison
    // the route manager and the generated client matcher use, so the two ranked
    // some patterns differently and the same build could serve one page on first
    // load and another after a client navigation.
    const orderedPageRoutes = pageRoutes
      .map((route, index) => ({ route, index }))
      .sort((left, right) => {
        const order = compareRoutePatternSpecificity(left.route.pattern, right.route.pattern);
        return order || left.index - right.index;
      })
      .map(({ route }) => route);
    // A hydrating layout's root includes its server ancestors, so keep the entire
    // chain when any layout can contribute to a page's strategy.
    const layoutHydrationEntries = layoutHydrationPlans.some(
      ({ hydration }) => hydration.shouldHydrate || hydration.hasIsolatedClientBoundaries,
    )
      ? layoutHydrationPlans.map((layout) => ({ ...layout, ...layout.hydration }))
      : [];
    const pageRootStrategies = new Map<string, string>();
    for (const route of orderedPageRoutes) {
      if (isFarmMarkdownPageFile(route.modulePath)) continue;
      const clientMetadata = pageHydrationPlans.get(route.modulePath)!;
      const rootStrategy = resolveFarmRouteRootStrategy(
        route,
        clientMetadata,
        layoutHydrationEntries,
        config.root,
        pageHydrationPlanOptions.serverOwners,
      );
      if (rootStrategy !== "load") {
        pageRootStrategies.set(route.modulePath, rootStrategy);
      }
    }
    const layoutSkipKeptRender = new Set<string>();
    if (farmIslandsMode) {
      for (const layout of layoutHydrationPlans) {
        if (canFarmSkipKeptLayoutRender(layout.modulePath, config.root)) {
          layoutSkipKeptRender.add(layout.modulePath);
        }
      }
    }
    const slotHydrates = routeSlots.map(
      (slot) =>
        !farmIslandsMode || getClientModuleMetadata(slot.modulePath, config.root).isClientComponent,
    );
    const statusPagePlans = new Map(
      [
        ...errorRoutes.map((route) => route.modulePath),
        ...(notFoundPath ? [notFoundPath] : []),
      ].map((modulePath) => [
        modulePath,
        getCachedClientModuleHydrationPlan(
          modulePath,
          config.root,
          isolatedHydrationMode,
          hydrationPlanCache,
          pageHydrationPlanOptions,
        ),
      ]),
    );
    return {
      statusPagePlans,
      layoutHydrationPlans,
      pageHydrationPlans,
      orderedPageRoutes,
      pageRootStrategies,
      layoutSkipKeptRender,
      slotHydrates,
    };
  });

  enforceFarmIsolatedHydrationRouteBudget(
    layoutHydrationPlans.map((layout) => ({
      pattern: layout.pattern,
      depth: layout.pattern.split("/").filter(Boolean).length,
      metadata: layout.hydration,
    })),
    pageRoutes.map((route) => ({
      // Compared by directory so a grouped layout applies only inside its group.
      pattern: route.directory ?? route.pattern,
      depth: getRouteDirectoryDepth(route.directory ?? route.pattern),
      metadata: pageHydrationPlans.get(route.modulePath)!,
    })),
    routeBoundaryCoversDirectory,
    { serverOwners: pageHydrationPlanOptions.serverOwners },
  );
  const providerServerImports = [
    providerServerModules.hasClerkProvider
      ? `import { ClerkProvider as FarmClerkProvider } from "@clerk/react";`
      : "",
    providerServerModules.imports,
  ]
    .filter(Boolean)
    .join("\n");

  // Generate imports for all API routes
  const apiImports: string[] = [];
  const apiRegistrations: string[] = [];
  const nativeAPIRoutes: string[] = [];

  const apiModuleNames = new Map<string, string>();
  const getAPIModuleName = (filePath: string) => {
    let name = apiModuleNames.get(filePath);
    if (!name) {
      name = `apiModule${apiModuleNames.size}`;
      apiModuleNames.set(filePath, name);
      apiImports.push(`import * as ${name} from ${toVirtualEntryImportSpecifier(filePath)};`);
    }
    return name;
  };

  for (const route of apiRoutes) {
    // Only a plugin handles this path.
    if (route.sources.length === 0) continue;
    for (const filePath of new Set(route.sources.map((source) => source.filePath))) {
      if (!isPolyrouteRouteFileName(path.basename(filePath))) continue;
      nativeAPIRoutes.push(`[${JSON.stringify(route.path)}, ${getAPIModuleName(filePath)}]`);
    }
    // Layers and routes files can each add methods to a path, under any export name.
    const endpoints = route.sources.map(
      ({ method, filePath, exportName }) =>
        `${method}: ${getAPIModuleName(filePath)}[${JSON.stringify(exportName)}]`,
    );
    apiRegistrations.push(`
  {
    path: ${JSON.stringify(route.path)},
    methods: ${JSON.stringify(route.sources.map((source) => source.method))},
    endpoints: { ${endpoints.join(", ")} },
  }`);
  }

  // Generate imports for all page routes
  const pageImports: string[] = [];
  const pageRegistrations: string[] = [];
  // The client of the default engine starts early on a page of islands (`startsEarly` in
  // generateClientHydrationEntry), which its route names. In islands mode it always does.
  const startsPagesEarly =
    !farmIslandsMode && isReactRenderer(config.renderer) && isolatedClientBoundaryModules.size > 0;
  const renderPageIslandsField = (route: UniversalPageRoute): string =>
    startsPagesEarly && pageHydrationPlans.get(route.modulePath)?.hasIsolatedClientBoundaries
      ? "\n    islands: true,"
      : "";
  const hasMarkdownPages = pageRoutes.some((route) => route.source !== undefined);
  const bundledMarkdownPages = groupFarmMarkdownPages(
    collectFarmBundledMarkdownPages(pageRoutes, preset),
  );

  // The loading files pages render inside (UniversalPageRoute.loadingModulePath).
  const pageLoadingNames = new Map<string, string>();
  const renderPageLoadingField = (route: UniversalPageRoute): string => {
    if (!route.loadingModulePath) return "";
    let name = pageLoadingNames.get(route.loadingModulePath);
    if (!name) {
      name = `pageLoading${pageLoadingNames.size}`;
      pageLoadingNames.set(route.loadingModulePath, name);
      pageImports.push(
        `import * as ${name} from ${toVirtualEntryImportSpecifier(route.loadingModulePath)};`,
      );
    }
    return `\n    loading: ${name},`;
  };

  runWithEntrySnapshot(() => {
    orderedPageRoutes.forEach((route, index) => {
      const varName = `pageRoute${index}`;
      if (isFarmMarkdownPageFile(route.modulePath)) {
        const compiledPage = bundledMarkdownPages.find(
          parseMarkdownFrontmatter(route.source ?? "").body,
        );
        // The module reads its literal route config exports; whether its source reads the request
        // is decided here, as for any page.
        const renderingDirective = readRouteRenderingDirectiveFromFile(
          route.modulePath,
          route.source,
        );
        // Islands mode: below a hydrating layout, the MDX components' islands join its islx tree,
        // as dev renders them and the client route table expects; as roots of their own they lost
        // its context. Without server components they stay isolated islands, each torn down to its
        // server HTML when a navigation leaves the page, which the docs blog relies on.
        const markdownServerTree =
          pageHydrationPlanOptions.serverOwners &&
          usesFarmServerTree(pageHydrationPlans.get(route.modulePath));
        pageRegistrations.push(`
  {
    pattern: ${JSON.stringify(route.pattern)},${
      route.directory ? `\n    directory: ${JSON.stringify(route.directory)},` : ""
    }${renderingDirective ? `\n    rendering: ${JSON.stringify(renderingDirective)},` : ""}${
      markdownServerTree ? "\n    serverTree: true," : ""
    }${renderPageLoadingField(route)}${renderPageIslandsField(route)}
    module: createFarmMarkdownRouteModule({
      source: ${JSON.stringify(route.source ?? "")},
      filePath: ${JSON.stringify(toBakedMarkdownSourcePath(config.root, route.modulePath))},
      components: farmMdxComponents,
      config: farmMdxConfig,${isReactRenderer(config.renderer) ? "" : "\n      renderer: React,"}${
        compiledPage
          ? `\n      compiled: async () => ({ default: (await import(${JSON.stringify(compiledPage.id)})).${compiledPage.exportName} }),`
          : ""
      }
    }),
    markdownSource: {
      filePath: ${JSON.stringify(
        toBakedMarkdownSourcePath(config.root, route.markdownSourcePath ?? route.modulePath),
      )},
    },
  }`);
        return;
      }

      pageImports.push(
        `import * as ${varName} from ${toVirtualEntryImportSpecifier(route.modulePath)};`,
      );
      const clientMetadata = pageHydrationPlans.get(route.modulePath)!;
      // Directives are parsed from source at build time; the runtime only sees
      // module exports, so the parsed form must ride the registration for
      // \"use ssg; 60\" routes to keep their ISR cache headers in production.
      const renderingDirective = readRouteRenderingDirectiveFromFile(route.modulePath);
      const rootStrategy = pageRootStrategies.get(route.modulePath);
      pageRegistrations.push(`
  {
    pattern: ${JSON.stringify(route.pattern)},${
      route.directory ? `\n    directory: ${JSON.stringify(route.directory)},` : ""
    }
    module: ${varName},${renderPageLoadingField(route)}${renderPageIslandsField(route)}
    shouldHydrate: ${JSON.stringify(clientMetadata.shouldHydrate)},${
      clientMetadata.shouldHydrate
        ? `\n    clientModule: ${JSON.stringify(
            route.loadingModulePath
              ? [route.modulePath, route.loadingModulePath].map((modulePath) =>
                  toViteModuleId(modulePath, config.root),
                )
              : toViteModuleId(route.modulePath, config.root),
          )},`
        : ""
    }
    islandStrategy: ${JSON.stringify(clientMetadata.islandStrategy)},${
      usesFarmServerTree(clientMetadata) ? "\n    serverTree: true," : ""
    }${rootStrategy ? `\n    rootStrategy: ${JSON.stringify(rootStrategy)},` : ""}${renderingDirective ? `\n    rendering: ${JSON.stringify(renderingDirective)},` : ""}
    ${
      route.source !== undefined
        ? `markdownSource: {
      source: ${JSON.stringify(route.source)},
      filePath: ${JSON.stringify(toBakedMarkdownSourcePath(config.root, route.markdownSourcePath))},
    },`
        : ""
    }
  }`);
    });
  });

  // Generate imports for all layouts
  const layoutImports: string[] = [];
  const layoutRegistrations: string[] = [];

  const treeLayoutPatterns = getFarmServerTreeLayoutPatterns(
    layoutHydrationPlans.map((layout) => ({
      pattern: layout.pattern,
      shouldHydrate: layout.hydration.shouldHydrate,
      serverTreeLayout: layout.hydration.serverTreeLayout,
      runsOnServer: layout.hydration.runsOnServer,
    })),
    farmIslandsMode,
  );
  // A layout tree also needs the runtime that writes it in an app without islands.
  const hasIsolatedClientGraphRuntime =
    isReactRenderer(config.renderer) &&
    (isolatedClientBoundaryModules.size > 0 || treeLayoutPatterns.size > 0);
  // A renderer that declares `islands` marks client trees with its own hooks, as in development.
  const hasRendererIslandsGraph =
    isolatedClientBoundaryModules.size > 0 && usesFarmRendererIslands(config);
  const rendererServerImports = isReactRenderer(config.renderer)
    ? `import * as React from "react";\nimport * as ReactDOMServer from "react-dom/server";\nimport { markPagePosition, markLayoutPosition } from "@farm.js/core/internal/production-runtime";${
        hasIsolatedClientGraphRuntime
          ? farmIslandsMode
            ? '\nimport { isolateFarmServerPageGraph, wrapFarmIsolatedClientGraph, renderFarmServerTreePage, renderFarmServerTreeLayout, withFarmIslandsRender } from "@farm.js/core/internal/islands-runtime";'
            : '\nimport { isolateFarmServerPageGraph, wrapFarmIsolatedClientGraph, renderFarmServerTreePage, renderFarmServerTreeLayout as renderFarmServerTreeLayoutIn } from "@farm.js/core/internal/isolated-boundary";'
          : ""
      }`
    : // The renderer contract is the server module's named exports, which the development
      // server reads too; a renderer needs no default export. The entry feature-checks optional
      // exports (streaming, `capabilities`, `generateHydrationScript`) on a copy of the
      // namespace, because Rolldown warns about each such read off the namespace itself.
      `import * as __farmRendererServer from ${JSON.stringify(config.renderer.server)};\nconst ReactDOMServer = { ...__farmRendererServer };\nconst React = ReactDOMServer;${generateFarmRendererAppSetupServerCode(config)}`;
  const routeClientGraphServerRuntime = hasIsolatedClientGraphRuntime
    ? `function wrapFarmRouteClientGraph(element) {
  return wrapFarmIsolatedClientGraph(React, element);
}

// A hydrating layout keeps a page that does not hydrate as server HTML, so the page's client
// components render as their own islands instead of joining the layout's React tree.
function isolateFarmRouteServerPage(element) {
  return isolateFarmServerPageGraph(React, element);
}

${
  farmIslandsMode
    ? `// One islands render (renderFarmElement): its own record of the values it wrote.
function farmIslandsRender(element) {
  return withFarmIslandsRender(element);
}

`
    : ""
}// An async page below a hydrating layout renders as a serialized tree the browser rebuilds in
// the layout's React root, so its client components read the layout's context.
function renderFarmRouteServerTree(element, extra) {
  return renderFarmServerTreePage(React, element, {
    isolate: isolateFarmRouteServerPage,${farmIslandsMode ? "\n    values: true," : ""}
    ...extra,
  });
}${
        farmIslandsMode
          ? ""
          : `

// A layout that cannot run in the browser, which rebuilds it from its tree around the page.
function renderFarmServerTreeLayout(Layout, props, outlets, pattern) {
  return renderFarmServerTreeLayoutIn(React, Layout, props, outlets, pattern, {
    isolate: isolateFarmRouteServerPage,
  });
}`
      }`
    : hasRendererIslandsGraph
      ? `function wrapFarmRouteClientGraph(element) {
  return typeof ReactDOMServer.wrapClientGraph === "function" ? ReactDOMServer.wrapClientGraph(element) : element;
}

function isolateFarmRouteServerPage(element) {
  return typeof ReactDOMServer.isolateServerPageGraph === "function" ? ReactDOMServer.isolateServerPageGraph(element) : element;
}

function renderFarmRouteServerTree(element, extra) { return element; }

function renderFarmServerTreeLayout(Layout, props, outlets) {
  return React.createElement(Layout, { ...props, ...outlets });
}`
      : `function wrapFarmRouteClientGraph(element) { return element; }

function isolateFarmRouteServerPage(element) { return element; }

function renderFarmRouteServerTree(element, extra) { return element; }

function renderFarmServerTreeLayout(Layout, props, outlets) {
  return React.createElement(Layout, { ...props, ...outlets });
}`;
  layoutHydrationPlans.forEach((layout, index) => {
    const varName = `layoutRoute${index}`;
    const clientMetadata = layout.hydration;
    layoutImports.push(
      `import * as ${varName} from ${toVirtualEntryImportSpecifier(layout.modulePath)};`,
    );
    layoutRegistrations.push(`
  {
    pattern: ${JSON.stringify(layout.pattern)},
    module: ${varName},
    clientModule: ${JSON.stringify(toViteModuleId(layout.modulePath, config.root))},
    shouldHydrate: ${JSON.stringify(clientMetadata.shouldHydrate)},
    islandStrategy: ${JSON.stringify(clientMetadata.islandStrategy)},${
      treeLayoutPatterns.has(layout.pattern) ? "\n    serverTree: true," : ""
    }${layoutSkipKeptRender.has(layout.modulePath) ? "\n    skipKeptRender: true," : ""}${
      // A layout whose client components hydrate as islands of their own (islands mode,
      // isolatedClientHydration, or an async layout): it wraps a docs page as an app page.
      clientMetadata.hasIsolatedClientBoundaries ? "\n    islands: true," : ""
    }
  }`);
  });

  // Prepare shared slot owners at build time. Root owners already have a
  // constant-time check. Do not emit caching for empty or unique-owner manifests.
  const slotOwnerCounts = new Map(routeSlots.map((slot) => [slot.ownerPattern, 0]));
  for (const slot of routeSlots) {
    slotOwnerCounts.set(slot.ownerPattern, (slotOwnerCounts.get(slot.ownerPattern) ?? 0) + 1);
  }
  const sharedSlotOwners = new Set(
    [...slotOwnerCounts]
      .filter(([owner, count]) => owner !== "/" && count > 1)
      .map(([owner]) => owner),
  );

  const routeSlotImports: string[] = [];
  const routeSlotRegistrations: string[] = [];
  routeSlots.forEach((slot, index) => {
    const varName = `routeSlot${index}`;
    routeSlotImports.push(
      `import * as ${varName} from ${toVirtualEntryImportSpecifier(slot.modulePath)};`,
    );
    routeSlotRegistrations.push(`
  {
    name: ${JSON.stringify(slot.name)},
    ownerPattern: ${JSON.stringify(slot.ownerPattern)},${
      slot.ownerDirectory ? `\n    ownerDirectory: ${JSON.stringify(slot.ownerDirectory)},` : ""
    }
    pattern: ${JSON.stringify(slot.pattern)},
    containerId: ${JSON.stringify(slot.containerId)},
    interception: ${JSON.stringify(slot.interception)},
    fallback: ${JSON.stringify(slot.fallback)},
    hydrates: ${slotHydrates[index]},
    module: ${varName},
  }`);
  });

  // Generate imports for route-level error boundaries.
  // What the browser runs of an error or not-found page (server/status-page.ts).
  const renderStatusPagePlan = (key: string, modulePath: string | null | undefined): string => {
    const metadata = modulePath ? statusPagePlans.get(modulePath) : undefined;
    return JSON.stringify({
      key,
      ...(metadata?.shouldHydrate
        ? {
            shouldHydrate: true,
            islandStrategy: metadata.islandStrategy,
            clientModule: toViteModuleId(modulePath!, config.root),
          }
        : {}),
      ...(metadata?.hasIsolatedClientBoundaries ? { islands: true } : {}),
      ...(usesFarmServerTree(metadata) ? { serverTree: true } : {}),
    });
  };
  const statusPagesRunInBrowser =
    [...statusPagePlans.values()].some(
      (metadata) => metadata.shouldHydrate || metadata.hasIsolatedClientBoundaries,
    ) ||
    layoutHydrationPlans.some(
      ({ hydration }) => hydration.shouldHydrate || hydration.hasIsolatedClientBoundaries,
    );
  const errorImports: string[] = [];
  const errorRegistrations: string[] = [];

  const renderScopeFields = (pattern: string): string => {
    const scope = getRouteFolderScope(pattern);
    return scope
      ? `\n    scope: ${JSON.stringify(scope)},\n    directoryDepth: ${getRouteDirectoryDepth(pattern)},`
      : "";
  };
  errorRoutes.forEach((errorRoute, index) => {
    const varName = `errorRoute${index}`;
    errorImports.push(
      `import * as ${varName} from ${toVirtualEntryImportSpecifier(errorRoute.modulePath)};`,
    );
    // The runtime matches the URL; a boundary inside a route group or a dynamic folder also
    // needs the page to sit in it. A group's beats its parent at the same URL.
    errorRegistrations.push(`
  {
    pattern: ${JSON.stringify(stripRouteGroups(errorRoute.pattern))},${renderScopeFields(errorRoute.pattern)}
    module: ${varName},
    status: ${renderStatusPagePlan(`error:${errorRoute.pattern}`, errorRoute.modulePath)},
  }`);
  });

  // Loading files, for page shells only (see mobileShellLoadingRoutes).
  const loadingImports: string[] = [];
  const loadingRegistrations: string[] = [];
  if (farmMobileShells) {
    mobileShellLoadingRoutes.forEach((loadingRoute, index) => {
      const varName = `loadingRoute${index}`;
      loadingImports.push(
        `import * as ${varName} from ${toVirtualEntryImportSpecifier(loadingRoute.modulePath)};`,
      );
      loadingRegistrations.push(`
  {
    pattern: ${JSON.stringify(stripRouteGroups(loadingRoute.pattern))},${renderScopeFields(loadingRoute.pattern)}
    module: ${varName},
  }`);
    });
  }

  const metadataImageImports: string[] = [];
  const metadataImageRegistrations: string[] = [];

  metadataImageRoutes.forEach((image, index) => {
    if (image.sourceType === "module" && image.modulePath) {
      const varName = `metadataImageRoute${index}`;
      metadataImageImports.push(
        `import * as ${varName} from ${toVirtualEntryImportSpecifier(image.modulePath)};`,
      );
      // An `opengraph-image.vue` default-exports a component, not a function to call.
      const component =
        !isReactRenderer(config.renderer) &&
        isRendererCompiledComponent(image.modulePath, config.renderer?.componentExtensions ?? []);
      metadataImageRegistrations.push(`
  {
    pattern: ${JSON.stringify(image.pattern)},
    kind: ${JSON.stringify(image.kind)},
    fileName: ${JSON.stringify(image.fileName)},
    sourceType: "module",${component ? "\n    component: true," : ""}
    module: ${varName},
  }`);
      return;
    }

    metadataImageRegistrations.push(`  ${JSON.stringify(image)}`);
  });

  const applicationMetadataImports: string[] = [];
  const applicationMetadataRegistrations: string[] = [];
  applicationMetadataRoutes.forEach((metadata, index) => {
    const varName = `applicationMetadataRoute${index}`;
    applicationMetadataImports.push(
      `import * as ${varName} from ${toVirtualEntryImportSpecifier(metadata.modulePath)};`,
    );
    applicationMetadataRegistrations.push(`
  {
    pattern: ${JSON.stringify(metadata.pattern)},
    kind: ${JSON.stringify(metadata.kind)},
    outputName: ${JSON.stringify(metadata.outputName)},
    module: ${varName},
  }`);
  });

  // Generate imports for all app middleware files
  const middlewareImports: string[] = [];
  const middlewareRegistrations: string[] = [];

  middlewareRoutes.forEach((middlewareRoute, index) => {
    const varName = `fileMiddleware${index}`;
    middlewareImports.push(
      `import * as ${varName} from ${toVirtualEntryImportSpecifier(middlewareRoute.filePath)};`,
    );
    middlewareRegistrations.push(`
  {
    path: ${JSON.stringify(middlewareRoute.path)},
    filePath: ${JSON.stringify(middlewareRoute.filePath)},
    module: ${varName},
  }`);
  });

  // Generate import for custom not-found page if exists
  const notFoundImport = notFoundPath
    ? `import * as CustomNotFound from ${toVirtualEntryImportSpecifier(notFoundPath)};`
    : "";
  const apiRouteHelpersImport =
    apiRoutes.length > 0
      ? `import { mergePluginAPIRoutes, getAllowedAPIRouteMethods, invokeAPIRouteEndpoint, createStaticAPIRouteMatcherAtBasePath, resolveAPIRouteEndpoint } from "@farm.js/core/api/runtime";`
      : "";
  const productionRuntimeImport = `import {
  _getRequestCookieReadCount,
  _getRequestReadCount,
  _runWithAfterRequest,
  _resolveCurrentCspNonce,
  _runWithCurrentRequest,
  _runWithFarmCspNonce,
  _runWithAPIRequestRuntime,
  _runWithMiddlewareContext,
  _runWithMiddlewareData,
  addMetadataImageReference,
  addMetadataMarkdownAlternate,
  appendFarmRedirectQuery,
  applyFarmBasePath,
  applyFarmCspNonceToResponse,
  createFarmCspNonce,
  filterFarmCspNonces,
  getFarmSecurityHeader,
  createBootClickHoldScript,
  createPreHydrationClickQueueScript,
  stampFarmCspNonce,
  isDeferred,
  prepareDeferredData,
  snapshotDeferredData,
  applyFarmPreviewRobotsTag,
  appendFarmLinkHeader,
  applyProductionMiddlewareHeaders,
  configureFarmCache,
  configureFarmObservability,
  cloneFarmRequestWithContext,
  createDefaultErrorMarkup,
  createDefaultNotFoundElement,
  DEFAULT_NOT_FOUND_STYLE_TAG,
  createFarmLayoutSelector,
  createFarmLayoutBoundary,${farmIslandsMode ? "" : "\n  getFarmDynamicLayoutKey,"}${
    statusPagesRunInBrowser
      ? "\n  createFarmStatusRoute,\n  createFarmStatusTree,\n  serializeFarmStatusError,"
      : ""
  }${
    config.docs?.enabled
      ? "\n  createFarmDocsLayoutTree,\n  farmDocsLayoutsWrapPage,\n  placeFarmDocsLayoutRoot,\n  registerFarmMCPServer,\n  _listFarmRegisteredMCPServerTools,\n  _observeFarmRegisteredMCPResponse,\n  _readFarmRegisteredMCPCalls,"
      : ""
  }${needsFolderScopeCheck ? "\n  isInFarmRouteFolderScope," : ""}
  routeBoundaryCoversDirectory,
  createFarmCacheKey,${hasMetadataRouteResponse ? "\n  createFarmMetadataRouteResponse," : ""}${
    servesAgentRobotsTxt ? "\n  createFarmAgentRobots," : ""
  }${servesAgentSitemap ? "\n  createFarmDefaultSitemap," : ""}${
    servesDefaultMCP
      ? "\n  collectFarmDefaultMCPPages,\n  resolveFarmDefaultMCPServer,\n  handleFarmDefaultMCPRequest,"
      : ""
  }${servesAiCatalog ? "\n  createFarmAiCatalogResponse," : ""}${
    Boolean(config.agent?.llmsTxt?.enabled) && servesAiCatalog ? "\n  listFarmMCPLlmsTxtLinks," : ""
  }${hasAgentApiCatalog ? "\n  createFarmApiCatalogResponse," : ""}${
    hasAgentManifest ? "\n  createFarmAppManifestResponse," : ""
  }${hasAgentManifest ? "\n  farmPathGuardCoversEndpoint," : ""}${
    hasAgentListedPages ||
    Boolean(config.docs?.enabled && farmDocsAdapterServesGuardedPages(config.docs))
      ? "\n  farmPathGuardCoversPage,"
      : ""
  }${
    hasLlmsTxtRuntime
      ? "\n  collectFarmLlmsTxtPages,\n  createFarmDefaultLlmsTxt,\n  readFarmLlmsMarkdownFrom,\n  renderFarmLlmsFullTxt,\n  resolveFarmAgentOrigin,\n  createFarmLlmsFullRenderer,"
      : ""
  }${
    hasLlmsTxtRuntime || servesDefaultMCP ? "\n  createFarmLlmsMarkdownReader," : ""
  }${hasAgentListedPages ? "\n  isFarmPageNoIndex," : ""}${
    hasThemeRuntime
      ? "\n  _setDefaultFarmThemeConfig,\n  applyFarmThemeDocument,\n  createFarmThemeDocumentParts,\n  getTheme as getFarmTheme,"
      : ""
  }${
    hasI18nRuntime
      ? "\n  createFarmLocaleCookie,\n  _farmPathDetectsLocale,\n  getFarmLocaleVaryHeaders,\n  localizeFarmHref,\n  localizeFarmRedirectUrl,\n  renderFarmLocaleAlternateLinks,\n  stripFarmLocaleFromPathname,"
      : ""
  }${
    hasInstrumentation
      ? "\n  createFarmInstrumentationLifecycle,\n  resolveFarmInstrumentationRuntime,"
      : ""
  }
  createFarmProductionLifecycle,
  createFarmNodeRequestAbortSignal,
  createProductionMiddlewareRunner,
  _hasPrivateFarmRequestHeaders,
  _withFarmGuardedResponseCache,
  _farmPluginsKeepResponsesPrivate,
  normalizeFarmUserPlugins,
  emitFarmEvent,
  getFarmDataCache,
  getFarmRedirectError,
  getDefaultErrorStatusText,
  isFarmNotFoundError,
  isFarmRedirectError,
  hasFarmHtmlPreloadToken,
  manageFarmDocumentPreloads,
  mergeRouteRenderingDirectiveConfig,
  resolveRouteSharedCacheControl,
  manageFarmLinkHeaderPreloads,
  mergeMetadata,
  mergeModuleViewport,
  pendingFarmDocumentPrefix,
  ensureFarmDocumentMeta,
  markFarmRenderedHead,
  FARM_DOCUMENT_SHELL_SCRIPT,
  renderViewportHead,
  matchesFarmIfNoneMatch,
  normalizeRevalidatePath,
  reportFarmPreloadWarnings,
  renderMetadataHead,
  resolveFarmNotFoundMetadata,
  resolveFarmRouteContext,
  resolveFarmTrailingSlashRedirect,
  resolveDefaultErrorStatus,
  resolveFarmSecurityConfig,
  resolveFarmPreviewDeployment,
  resolveFarmWebRequestOrigin,
  _withFarmTrustedProxyOrigin,
  fetchFarmExternalRewrite,
  runWithFarmRequestSpan,
  hasActiveFarmEvents,
  createFarmSearchParams,
  searchParamsToObject,
  setFarmBasePath,
  setFarmTrailingSlashPreference,
  stripFarmBasePath,
  withFarmRouteContext,
  createLateNotFoundRecovery,
  FARM_NOT_FOUND_LOCATION_SCRIPT,
  readFarmNotFoundPathname,
  createLateRedirectRecovery,
  _withFarmDeploymentCookie,
  _withFarmResponseHeaders,
  createFarmDeploymentMismatchResponse,
  FARM_DEPLOYMENT_ID_HEADER,
  getFarmDeploymentMismatch,
  withoutFarmDeploymentCookie,${config.mobileClient ? "\n  createFarmNativeTreeResponse," : ""}${
    config.trailingSlash && (config.md?.enabled || hasMarkdownPages)
      ? "\n  toFarmTrailingSlashPageRequest,"
      : ""
  }${
    hasInfraAnalyticsRuntime
      ? "\n  resolveFarmDocsEngineRouteLabel,\n  resolveFarmDocsRouteLabel,\n  resolveFarmMarkdownRouteLabel,\n  resolveFarmMCPRouteLabel,\n  setFarmRouteLabel,"
      : ""
  }${
    hasFarmServerStorageConfig(config.storage)
      ? "\n  _registerFarmStorageModules,\n  disposeFarmStorage,\n  initFarmStorage,"
      : ""
  }${searchPreserveRoutesSource ? "\n  _setFarmSearchPreserveRoutes," : ""}${
    farmStaticPagesBuild ? "\n  _countRequestQueryReads,\n  _getRequestQueryReadCount," : ""
  }
} from "@farm.js/core/internal/production-runtime";${
    farmMobileClient
      ? `\nimport { _applyFarmMobileShellClient } from "@farm.js/core/internal/production-runtime";\n// The mobile client documents load when a mobile shell asks for them (RFC 0004, 7.2), filled in\n// once the client build has finished (see buildNitroUniversal). A shell's document stays out of\n// shared caches, which the adapter learns as it does for a guarded response.\nconst farmMobileShellClient = JSON.parse("${FARM_MOBILE_SHELL_CLIENT_PLACEHOLDER}");\nfunction applyFarmMobileShellResponse(request, response, context) {\n  return _applyFarmMobileShellClient(request, response, farmMobileShellClient, () =>\n    context?.onGuardedResponse?.()\n  );\n}`
      : `\n// No mobile block: no mobile client, and documents ignore X-Farm-Shell.\nfunction applyFarmMobileShellResponse(request, response) {\n  return response;\n}`
  }${
    farmMobileShells
      ? `
import {
  _checkFarmMobileShellRoute,
  _isFarmMobileShellRenderRequest,
} from "@farm.js/core/internal/production-runtime";
// farm build --mobile with mobile.shells (RFC 0004, 7.2): this server renders a page shell, the
// route's layouts around its loading file, for requests that carry this build's token. A web
// build has no token and none of this.
const farmMobileShellToken = ${JSON.stringify(farmMobileShells.token)};
const loadingRoutes = [${loadingRegistrations.join(",")}
];

/**
 * A request for a page shell: the loading component it renders in place of the page, or a
 * Response saying why the route has none. Null for every other request.
 */
function resolveFarmMobileShellRender(request, route, routePathname) {
  if (!_isFarmMobileShellRenderRequest(request, farmMobileShellToken)) return null;
  const loading = getMatchingErrorBoundaries(routePathname, loadingRoutes)[0];
  const reason = _checkFarmMobileShellRoute({
    requested: request.headers.get("x-farm-shell-route"),
    route: route.pattern,
    layouts: getApplicableLayouts(routePathname, route.directory || route.pattern).map(
      (layout) => layout.pattern,
    ),
    loading: loading && loading.route.module.default ? loading.route.pattern : null,
  });
  if (reason) {
    return farmOwnedResponse(reason, {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
        "X-Farm-Shell-Render": "none",
      },
    });
  }
  return loading.route.module.default;
}`
      : ""
  }${
    farmIslandsMode
      ? `\nimport { getFarmFormState as farmFormState, getSharedLayoutPrefixLength, handleFarmFormActionRequest, ignoreFarmHeldValues, installFarmIslandValues, parseFarmLayoutChainHeader, renderFarmFormStateScript as farmFormStateScript } from "@farm.js/core/internal/production-runtime";\nimport { installFarmIslandsServer } from "@farm.js/core/internal/islands-server";\ninstallFarmIslandsServer();\nconst farmFormActionsConfig = ${JSON.stringify(resolveServerActionsConfig(config.serverActions))};\ninstallFarmIslandValues();\n${islandsActionKeyCode("@farm.js/core/internal/islx-server")}\n${FARM_SEGMENT_NAVIGATION_SERVER_RUNTIME}`
      : `${
          farmRendererActions
            ? `\nimport { handleFarmFormActionRequest } from "@farm.js/core/internal/production-runtime";\nconst farmFormActionsConfig = ${JSON.stringify(resolveServerActionsConfig(config.serverActions))};\n${islandsActionKeyCode("@farm.js/core/internal/islx-actions-server")}`
            : ""
        }\nfunction farmFormState() { return undefined; }\nfunction farmFormStateScript() { return ""; }`
  }`;
  const productionSiteTelemetryImport = config.telemetry
    ? `import { createFarmProductionSiteReporter } from "@farm.js/core/internal/product-telemetry-runtime";`
    : "";
  const metadataImageRuntimeImport = hasGeneratedMetadataImages
    ? `import { createFarmMetadataImageResponse, resolveFarmMetadataImageValue } from "@farm.js/core/internal/metadata-image-runtime";`
    : "";
  const pluginRuntimeImport = hasPluginRuntime
    ? `import { PluginManager } from "@farm.js/core/plugin";`
    : "";
  // A server with a plugin runtime gets the plugin (it also correlates MCP tool calls).
  // Without one, a direct recorder avoids importing the plugin runtime.
  const infraAnalyticsImport = hasInfraAnalyticsRuntime
    ? `import { ${hasPluginRuntime ? "createFarmInfraAnalyticsPlugin" : "createFarmInfraAnalyticsRecorder"} } from "@farm.js/core/internal/infra-analytics-runtime";`
    : "";
  const compressionRuntimeImport = hasCompressionRuntime
    ? `import { compressFarmResponse${hasPluginRuntime ? ", createCompressionPlugin" : ""} } from "@farm.js/core/internal/compression-runtime";`
    : "";
  const i18nServerImport = config.i18n.enabled
    ? `import { _runWithFarmI18nRequest, _setDefaultFarmI18nRuntime, createFarmI18nRuntime, getFarmI18nClientSnapshot } from "@farm.js/core/i18n/server";`
    : "";
  const docsHandlerImport = config.docs?.enabled
    ? hasPrecompiledDocs
      ? `import { createFarmDocsPrecompiledRuntime } from "@farm.js/core/internal/docs-precompiled-runtime";
const isFarmDocsAPIRequest = (requestOrPathname) => {
  const pathname = typeof requestOrPathname === "string"
    ? requestOrPathname
    : new URL(requestOrPathname.url).pathname;
  const apiPath = ${JSON.stringify(farmDocsPrecompiledManifest?.apiPath || "/api/docs")};
  return pathname === apiPath || pathname.startsWith(apiPath + "/");
};`
      : adapterOwnsDocsRuntime
        ? `import { ${docsConfigModulePath ? "getFarmDocsConfigModuleRuntimeConfig, " : ""}isFarmDocsAPIRequest } from "@farm.js/core/docs";
import { ${
            config.docs.roots?.length
              ? "createFarmDocsMultiRuntimeHandler as createFarmDocsAdapterMultiRuntimeHandler"
              : "createFarmDocsRuntimeHandler as createFarmDocsAdapterRuntimeHandler"
          } } from ${JSON.stringify(config.docs.adapter!.server)};
// The UI module and its theme are only needed to render a docs page, so they load on the
// first one instead of on every server boot. A failed import is retried on the next page.
let farmDocsAdapterUIPromise;
const loadFarmDocsAdapterUI = () =>
  (farmDocsAdapterUIPromise ??= import(${JSON.stringify(getFarmDocsAdapterUIModule(config.docs.adapter))}).catch((error) => {
    farmDocsAdapterUIPromise = undefined;
    throw error;
  }));${
    docsConfigModulePath
      ? `\nimport * as farmDocsConfigModule from ${toVirtualEntryImportSpecifier(docsConfigModulePath)};`
      : ""
  }`
        : `import { createFarmDocsAPIHandler, createFarmDocsHandler, isFarmDocsAPIRequest } from "@farm.js/core/docs";`
    : "";
  const docsFontImport =
    config.docs?.enabled && !hasPrecompiledDocs
      ? `import { resolveFarmLayoutFonts } from "@farm.js/core/font";`
      : "";
  const docsRuntimeImport =
    config.docs?.enabled && !hasPrecompiledDocs
      ? `import { existsSync as farmDocsExistsSync } from "node:fs";
import { dirname as farmDocsDirname, join as farmDocsJoin } from "node:path";
import { fileURLToPath as farmDocsFileURLToPath } from "node:url";`
      : "";
  const markdownHandlerImport = config.md?.enabled
    ? `import { applyMarkdownNegotiationHeaders, createMarkdownMirrorResponse, getFarmMarkdownAlternatePath } from "@farm.js/core/markdown";`
    : "";
  const appMarkdownImport = hasMarkdownPages
    ? `import { FARM_MARKDOWN_ANONYMOUS_CLIENT_ADDRESS, createFarmMarkdownRouteModule, createFarmMarkdownSourceResponse, isFarmMarkdownPublicSourceResponse } from "@farm.js/core/internal/app-markdown-runtime";`
    : "const createFarmMarkdownSourceResponse = null;\nconst isFarmMarkdownPublicSourceResponse = null;";
  // Always available: agents can request Markdown on any route, so the
  // Markdown error body is not gated on the app having Markdown page files.
  // Use the response-only module so TSX apps do not bundle the MDX compiler.
  const markdownErrorImport = `import { FARM_MARKDOWN_CONTENT_TYPE, FARM_MARKDOWN_PAGE_CHECK_HEADER, _isFarmMarkdownPageCheck, createFarmMarkdownErrorBody, farmRequestWantsMarkdown } from "@farm.js/core/markdown";`;
  const mdxComponentsPath =
    typeof config.mdx?.components === "string"
      ? path.isAbsolute(config.mdx.components)
        ? config.mdx.components
        : path.join(config.root, config.mdx.components)
      : null;
  const mdxComponentsImport = mdxComponentsPath
    ? `import * as FarmMdxComponentsModule from ${toVirtualEntryImportSpecifier(mdxComponentsPath)};`
    : "";
  const layerConfigPaths = (config.layers || [])
    .map((layer) => layer.configFile)
    .filter((configFile): configFile is string => Boolean(configFile))
    .filter((configFile) => configFile !== configModulePath);
  const layerConfigImports = layerConfigPaths
    .map(
      (configFile, index) =>
        `import * as FarmLayerConfigModule${index} from ${toVirtualEntryImportSpecifier(configFile)};`,
    )
    .join("\n");
  const layerConfigValues = layerConfigPaths.map(
    (_configFile, index) =>
      `(FarmLayerConfigModule${index}.default || FarmLayerConfigModule${index})`,
  );
  const integrationRuntimeExports = Array.from(
    new Set([
      ...(hasServerRuntimeIntegrations
        ? [
            "dispatchIntegrationRequests",
            "integrationMiddlewareMayHandlePath",
            "matchIntegrationRoute",
          ]
        : []),
      ...(hasRuntimeIntegrationConfig
        ? ["getRegisteredIntegrationAPIManifest", "resolveIntegrationPlugins"]
        : []),
    ]),
  );
  const integrationRuntimeImport = integrationRuntimeExports.length
    ? `import { ${integrationRuntimeExports.join(", ")} } from "@farm.js/core/integrations";`
    : "";
  const instrumentationImport = instrumentationPath
    ? `import * as FarmInstrumentationModule from ${toVirtualEntryImportSpecifier(instrumentationPath)};`
    : "";
  const nativeAuth = generateNativeAuthIntegrationSource(config.auth);
  const nativeMCP = generateNativeMCPPluginSource(config.mcp);
  // Mobile session tokens: only for an app whose config had a `mobile` block (config.ts adds
  // the plugin then). The block itself is stripped from the server bundle.
  const mobileSession = (config.plugins || []).some(
    (plugin) => plugin?.name === FARM_MOBILE_SESSION_PLUGIN,
  );
  // Server functions the native screens import, which their HTTP endpoint may run. The list is
  // static, so the server bundle holds exactly these modules.
  const nativeServerFns = (config.plugins || []).some(
    (plugin) => plugin?.name === FARM_NATIVE_SERVER_FN_PLUGIN,
  )
    ? collectFarmNativeServerFns({
        root: config.root,
        srcDir: config.srcDir,
        entries: findFarmNativeScreenFiles(getFarmAppDirectories(config)),
      })
    : undefined;
  const integrationImports = `
${configModulePath ? `import * as FarmUserConfigModule from ${toVirtualEntryImportSpecifier(configModulePath)};` : ""}
${layerConfigImports}
${integrationRuntimeImport}
${nativeAuth.importSource}
${nativeMCP.importSource}
${mobileSession ? `import { createFarmMobileSessionPlugin as __farmCreateMobileSessionPlugin } from "@farm.js/core/internal/production-runtime";` : ""}
${nativeServerFns ? `import { createFarmNativeServerFnPlugin as __farmCreateNativeServerFnPlugin } from "@farm.js/core/internal/production-runtime";` : ""}
${(nativeServerFns ?? []).map((module, index) => `import * as __farmNativeServerFns${index} from ${toVirtualEntryImportSpecifier(module.file)};`).join("\n")}
${
  nativeServerFns
    ? `const __farmNativeServerFnRegistry = Object.assign(Object.create(null), {
${nativeServerFns.flatMap((module, index) => module.exports.map((entry) => `  ${JSON.stringify(entry.id)}: __farmNativeServerFns${index}[${JSON.stringify(entry.name)}],`)).join("\n")}
});`
    : ""
}
`;
  const imageRuntime = resolveFarmImageServerRuntime(config.images, preset);
  const imageRuntimeImport =
    imageRuntime === "cloudflare"
      ? `import { _withFarmImageSourceClientAddress, createCloudflareImageTransformer, createFarmImageHandler } from "@farm.js/core/image/server";`
      : "";
  const imageNodeRuntimeImport = "";
  const apiHandlerCode =
    apiRoutes.length > 0
      ? `
const matchBuiltAPIRoute = createStaticAPIRouteMatcherAtBasePath(apiRoutes, farmLocalAPIBasePath);

async function handleAPIRequest(
  request,
  reportRuntimeError,
  pathname = new URL(request.url).pathname,
  match = matchBuiltAPIRoute(pathname),
) {
  const method = request.method.toUpperCase();
  if (!match) {
    return null;
  }

  const { route, params } = match;
  // A handler can subscribe while it runs, so keep the start time and check again at completion.
  const startedAt = Date.now();
  if (hasActiveFarmEvents()) {
    emitFarmEvent({ type: "route.matched", pathname, route: route.path });
    emitFarmEvent({
      type: "api.request.start",
      pathname,
      route: route.path,
      method,
    });
  }
  const endpoint = resolveAPIRouteEndpoint(route, method);
  if (!endpoint) {
    const response = new Response(
      JSON.stringify({ error: "Method Not Allowed" }),
      {
        status: 405,
        headers: {
          "Allow": getAllowedAPIRouteMethods(route).join(", "),
          "Content-Type": "application/json",
        },
      }
    );
    if (hasActiveFarmEvents()) {
      emitFarmEvent({
        type: "api.request.complete",
        pathname,
        route: route.path,
        method,
        status: response.status,
        durationMs: Date.now() - startedAt,
      });
    }
    return response;
  }

  try {
    const response = await invokeAPIRouteEndpoint(
      endpoint,
      request,
      params,
      farmServerConfig.bodySizeLimit,
    );
    if (hasActiveFarmEvents()) {
      emitFarmEvent({
        type: "api.request.complete",
        pathname,
        route: route.path,
        method,
        status: response.status,
        durationMs: Date.now() - startedAt,
      });
    }
    return response;
  } catch (error) {
    if (hasActiveFarmEvents()) {
      emitFarmEvent({
        type: "api.error",
        pathname,
        route: route.path,
        method,
        durationMs: Date.now() - startedAt,
        error,
      });
    }
    console.error(\`[API Error] \${pathname}:\`, error);
    // A plugin's runtime.error observes the throw; runtime.after still sees this 500.
    await reportRuntimeError?.(error);
    return new Response(
      JSON.stringify({ error: "Internal Server Error" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
`
      : `
function matchBuiltAPIRoute(_pathname) {
  return null;
}

async function handleAPIRequest(request) {
  return null;
}
`;

  return `
// Farm.js SSR Entry - Generated at build time
// All routes are bundled here, managers are created at runtime

${apiImports.join("\n")}
${pageImports.join("\n")}
${layoutImports.join("\n")}
${routeSlotImports.join("\n")}
${errorImports.join("\n")}${loadingImports.length > 0 ? `\n${loadingImports.join("\n")}` : ""}
${metadataImageImports.join("\n")}
${applicationMetadataImports.join("\n")}
${middlewareImports.join("\n")}
${notFoundImport}
${apiRouteHelpersImport}
${productionRuntimeImport}
${productionSiteTelemetryImport}
${metadataImageRuntimeImport}
${pluginRuntimeImport}
${infraAnalyticsImport}
${compressionRuntimeImport}
${i18nServerImport}
${docsHandlerImport}
${docsFontImport}
${docsRuntimeImport}
${markdownHandlerImport}
${appMarkdownImport}
${markdownErrorImport}
${mdxComponentsImport}
${integrationImports}
${providerServerImports}
${instrumentationImport}
${imageRuntimeImport}
${imageNodeRuntimeImport}
import { farmFontPreloadHeader } from "virtual:farm-font-runtime";
import { createFarmRouter, isFarmRouteActive } from "@farm.js/core/router";
${rendererServerImports}

${routeClientGraphServerRuntime}

const farmRendererStreamingCapabilities = ${JSON.stringify(rendererStreamingCapabilities)};
const farmRendererName = ${JSON.stringify(config.renderer.name)};
const farmFallbackIconLink = ${JSON.stringify(renderFarmFallbackIconLink(config))};
const farmReactSyncRender = ${JSON.stringify(hasReactSyncRender)};
const farmRendererRuntime = ${JSON.stringify(getFarmPresetRuntime(preset))};
const farmRendererRuntimeStreamingCapabilities = ReactDOMServer.capabilities &&
  ReactDOMServer.capabilities.streaming;
if (farmRendererRuntimeStreamingCapabilities &&
    ((farmRendererStreamingCapabilities.node && !farmRendererRuntimeStreamingCapabilities.node) ||
     (farmRendererStreamingCapabilities.web && !farmRendererRuntimeStreamingCapabilities.web))) {
  throw new Error(
    "Renderer " + farmRendererName +
    " server module streaming capabilities do not satisfy the descriptor for the " +
    farmRendererRuntime + " runtime."
  );
}
if (farmRendererStreamingCapabilities.node &&
    typeof ReactDOMServer.renderToPipeableStream !== "function") {
  throw new Error(
    "Renderer " + farmRendererName + " advertises Node streaming for the " +
    farmRendererRuntime + " runtime but its server module does not export " +
    "renderToPipeableStream()."
  );
}
if (farmRendererStreamingCapabilities.web &&
    typeof ReactDOMServer.renderToReadableStream !== "function") {
  throw new Error(
    "Renderer " + farmRendererName + " advertises Web streaming for the " +
    farmRendererRuntime + " runtime but its server module does not export " +
    "renderToReadableStream()."
  );
}

const farmPreloadConfig = ${JSON.stringify(config.performance.preload)};
const farmProductionSiteTelemetry = ${
    config.telemetry
      ? `createFarmProductionSiteReporter({
  renderer: ${JSON.stringify(config.renderer.name)},
  deployTarget: ${JSON.stringify(config.deploy.target || "custom")},
})`
      : "null"
  };

// Custom 404 page component (if provided)
const hasCustomNotFound = ${notFoundPath ? "true" : "false"};
const CustomNotFoundComponent = ${notFoundPath ? "CustomNotFound.default || CustomNotFound" : "null"};
const CustomNotFoundModule = ${notFoundPath ? "CustomNotFound" : "null"};
const farmUserConfig = ${
    configModulePath ? "(FarmUserConfigModule.default || FarmUserConfigModule)" : "null"
  };
const farmRuntimeConfigs = [${[...layerConfigValues, "farmUserConfig"].join(", ")}].filter(Boolean);
const farmResolvedRuntimeConfig = Object.assign({}, ...farmRuntimeConfigs);

function createFarmDefaultNotFoundElement() {
  return createDefaultNotFoundElement(
    React,
    applyFarmBasePath("/", farmResolvedRuntimeConfig.basePath),
  );
}

// What the head needs for the not-found page: an app's own brings its styles itself.
const farmNotFoundStyleTag = hasCustomNotFound && CustomNotFoundComponent ? "" : DEFAULT_NOT_FOUND_STYLE_TAG;

/** The app's not-found page, or Farm's, without layouts. */
function createFarmNotFoundElement(pathname) {
  return hasCustomNotFound && CustomNotFoundComponent
    ? React.createElement(CustomNotFoundComponent, { pathname: pathname })
    : createFarmDefaultNotFoundElement();
}

// An error or not-found page inside its layouts. When something in it runs in the browser, it
// renders with the boundaries of an app page and \`route\` names it for the client.
async function renderFarmStatusPage(element, plan, layouts, params) {
  const route = ${
    statusPagesRunInBrowser
      ? `createFarmStatusRoute(plan, layouts);
  if (route) {
    const tree = await createFarmStatusTree({
      createElement: React.createElement,
      wrapClientGraph: wrapFarmRouteClientGraph,
      wrapIslandProviders: wrapFarmIslandIntegrationProviders,
      isolateServerPage: isolateFarmRouteServerPage,
      renderServerTree: renderFarmRouteServerTree,${
        isReactRenderer(config.renderer)
          ? `
      markPage: function(boundary) { return markPagePosition(React, boundary); },
      markLayout: function(element) { return markLayoutPosition(React, element); },`
          : ""
      }
    }, {
      element,
      plan,
      route,
      params,
      layouts: layouts.map((layout) => ({
        pattern: layout.pattern,
        Component: layout.module.default,
        shouldHydrate: layout.shouldHydrate,
        islandStrategy: layout.islandStrategy,
        serverTree: layout.serverTree,
      })),
      renderServerTreeLayout: renderFarmServerTreeLayout,
      layoutKey: function(pattern) { return ${
        farmIslandsMode
          ? "getFarmLayoutKey(pattern, params)"
          : "getFarmDynamicLayoutKey(pattern, params)"
      }; },
    });
    const hydratesRoot = layouts.some((layout) => layout.shouldHydrate === true);
    return {
      element: wrapWithFarmIntegrationProviders(tree),
      route,
      clientModules: hydratesRoot
        ? [...layouts.map((layout) => layout.clientModule), plan.clientModule]
        : plan.clientModule,
      hydratesRoot: hydratesRoot || route.page,
    };
  }`
      : "null;"
  }
  for (let i = layouts.length - 1; i >= 0; i--) {
    const LayoutComponent = layouts[i].module.default;
    if (LayoutComponent) element = React.createElement(LayoutComponent, { children: element, params });
  }
  return { element: wrapWithFarmIntegrationProviders(element), route: null };
}

function renderFarmStatusHead(html, page) {
  return renderFarmClientStylesheet(html, page && page.clientModules) +
    renderFarmClientModulePreloads(html, page && page.clientModules, undefined, page && page.hydratesRoot)${
      statusPagesRunInBrowser
        ? ` +
    // The clicks and submits made before it hydrates are held, as on an app page.
    (page && page.route
      ? stampFarmCspNonce(createPreHydrationClickQueueScript(${
        farmIslandsMode ? 'page.hydratesRoot ? "document" : "islands"' : '"document"'
      }))
      : "")`
        : ""
    };
}${
    farmStaticNotFoundBuild
      ? `

// The build's own request for the not-found page it writes for Vercel. Nitro's prerender worker
// sets the variable, so no visitor's request is mistaken for it.
function isFarmStaticNotFoundPrerender(pathname) {
  return (
    typeof process !== "undefined" &&
    process.env?.${FARM_PRERENDER_ENV} === "1" &&
    pathname === ${JSON.stringify(applyFarmBasePath(FARM_STATIC_NOT_FOUND_PATH, config.basePath))}
  );
}

function createFarmStaticNotFoundRefusal(reason) {
  return new Response(reason, {
    status: 404,
    headers: { "Content-Type": ${JSON.stringify(FARM_STATIC_NOT_FOUND_REFUSAL_TYPE)} },
  });
}`
      : ""
  }${
    farmStaticPagesBuild
      ? `

// experimental.staticPages: set while the build prerenders, never for a visitor. Read once: Nitro's
// prerender worker sets the variable before it loads the server.
const farmStaticPagesPrerendering =
  typeof process !== "undefined" && process.env?.${FARM_PRERENDER_ENV} === "1";
// Hooks such as useSearchParams() read the query from the request's URL: count those reads too.
if (farmStaticPagesPrerendering) _countRequestQueryReads();

// A candidate's file answers every query string, so its render must not read one. Calls onRead
// when code reads, enumerates or awaits the query; JSON serialization's toJSON lookup is no read.
function watchFarmStaticPageQuery(value, onRead) {
  return new Proxy(value, {
    get(target, key) {
      if (typeof key === "string" && key !== "toJSON") onRead();
      const result = Reflect.get(target, key, target);
      return typeof result === "function" ? result.bind(target) : result;
    },
    has(target, key) {
      onRead();
      return Reflect.has(target, key);
    },
    ownKeys(target) {
      onRead();
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, key) {
      onRead();
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
}`
      : ""
  }
${nativeMCP.registerSource}
// Config middleware from layers is appended in layer order ahead of the
// project's, the same merge development applies (mergeFarmLayerConfig).
// Object.assign above would keep only the last config's middleware.
const farmMiddlewareConfig = farmRuntimeConfigs.reduce((merged, runtimeConfig) => {
  const value = runtimeConfig?.middleware;
  if (value === undefined) return merged;
  if (merged === undefined) return value;
  const toList = (entry) => (entry == null ? [] : Array.isArray(entry) ? entry : [entry]);
  return [...toList(merged), ...toList(value)];
}, undefined);
setFarmBasePath(${JSON.stringify(config.basePath)});
setFarmTrailingSlashPreference(${JSON.stringify(config.trailingSlash)});
const hasConfiguredRouteContext = typeof farmResolvedRuntimeConfig.context === "function";
const configuredIntegrations = ${JSON.stringify(resolvedIntegrationProviderFallback)};
for (const runtimeConfig of farmRuntimeConfigs) {
  for (const [name, integration] of Object.entries(runtimeConfig.integrations || {})) {
    const fallback = configuredIntegrations[name];
    configuredIntegrations[name] =
      fallback?.providers &&
      integration &&
      typeof integration === "object" &&
      integration.providers === undefined
        ? { ...integration, providers: fallback.providers }
        : integration;
  }
}
${nativeAuth.registerSource}
${providerServerModules.helpers}
const farmIntegrationProviderModuleComponents = new Map([
${providerServerModules.entries}
]);

function wrapWithFarmIntegrationProviders(element) {
  const providers = Object.values(configuredIntegrations).flatMap(function(integration) {
    return Array.isArray(integration?.providers) ? integration.providers : [];
  });
  let wrapped = element;
  for (let index = providers.length - 1; index >= 0; index--) {
    const provider = providers[index];
    let Component = null;
    if (typeof provider.component === "function") {
      Component = provider.component;
    } else if (provider.component?.module) {
      const componentKey = provider.component.module + "\\0" + (provider.component.export || "default");
      Component = farmIntegrationProviderModuleComponents.get(componentKey);
    } else if (provider.type === "clerk") {
      Component = ${providerServerModules.hasClerkProvider ? "FarmClerkProvider" : "null"};
    }
    if (!Component) {
      if (!provider.component && provider.type !== "clerk") continue;
      throw new Error("Integration provider " + provider.name + " did not export its configured component.");
    }
    wrapped = React.createElement(Component, provider.props || {}, wrapped);
  }
  return wrapped;
}
// The browser hydrates a page island or a route slot as its own root, inside the integration
// providers, so the server renders them inside it too. React lines an island up with its tree
// position instead, and its providers render no markup.
function wrapFarmIslandIntegrationProviders(element) {
  return ${isReactRenderer(config.renderer) ? "element" : "wrapWithFarmIntegrationProviders(element)"};
}
const serverRuntimeIntegrations = Object.fromEntries(
  Object.entries(configuredIntegrations).filter(([, integration]) =>
    integration && typeof integration === "object" && integration.serverRuntime !== false
  ),
);
const integrationRuntimeConfig = Object.assign({}, ...farmRuntimeConfigs, {
  integrations: configuredIntegrations,
  ${JSON.stringify(FARM_INTEGRATION_API_BASE_PATH_KEY)}: ${JSON.stringify(resolveFarmAPIServerBasePath(config.api))},
});
const farmInfraAnalytics = ${
    hasInfraAnalyticsRuntime
      ? `${hasPluginRuntime ? "createFarmInfraAnalyticsPlugin" : "createFarmInfraAnalyticsRecorder"}(${
          reportsWebMCPCalls ? "{ webmcp: { route: farmWebMCPCallRoute } }" : ""
        })`
      : "null"
  };${
    reportsWebMCPCalls
      ? `
// A WebMCP tool call a page reports goes under that page's route, matched and labeled as a
// request for the page is.
function farmWebMCPCallRoute(pathname) {
  return labelFarmRequestOptions(
    getFarmPluginRequestOptions(new Request(new URL(pathname, "http://farm.invalid"))),
  ).route;
}`
      : ""
  }
${
  hasCompressionRuntime && hasPluginRuntime
    ? `// The route payloads of requests a Nitro cache rule answers. The rule stores the response and
// refuses one that varies on an encoding it never saw, so compression leaves it as it is.
const farmRuleCachedRoutes = new WeakSet();
`
    : ""
}const configuredPlugins = [
  ${hasCompressionRuntime && hasPluginRuntime ? "createCompressionPlugin({ leavesAsIs: ({ route }) => farmRuleCachedRoutes.has(route) })," : ""}
  ${hasRuntimeIntegrationConfig ? "...resolveIntegrationPlugins(serverRuntimeIntegrations)," : ""}
  ${nativeMCP.pluginSource}
  ${
    mobileSession
      ? `__farmCreateMobileSessionPlugin({
    basePath: ${JSON.stringify(config.basePath)},
    integrations: () => serverRuntimeIntegrations,
  }),`
      : ""
  }
  ${
    nativeServerFns
      ? `__farmCreateNativeServerFnPlugin({ resolve: (id) => __farmNativeServerFnRegistry[id] }),`
      : ""
  }
  ${
    hasConfiguredRuntimePlugins
      ? `// As in dev: false, null and undefined entries are skipped and nested arrays flattened. The
  // build already warned about Vite plugins, which are skipped here too.
  ...farmRuntimeConfigs.flatMap((runtimeConfig) =>
    Array.isArray(runtimeConfig.plugins)
      ? normalizeFarmUserPlugins(runtimeConfig.plugins, { warn() {} })
      : [],
  ),`
      : ""
  }
  ${hasInfraAnalyticsRuntime && hasPluginRuntime ? "...(farmInfraAnalytics ? [farmInfraAnalytics] : [])," : ""}
];
const farmPluginRuntime = ${
    hasPluginRuntime
      ? `configuredPlugins.length > 0
  ? (() => {
      const manager = new PluginManager({
        config: { ...(farmUserConfig || {}), basePath: ${JSON.stringify(config.basePath)} },
        isDev: false,
        isProd: true,
      });
      manager.addPlugins(configuredPlugins);
      return manager;
    })()
  : null`
      : "null"
  };
// A plugin's runtime.before runs for every request and may be a guard, like middleware.
const farmPluginRuntimeKeepsResponsesPrivate = farmPluginRuntime
  ? _farmPluginsKeepResponsesPrivate(configuredPlugins)
  : false;
const hasFarmPluginHTMLTransforms = configuredPlugins.some(
  (plugin) => plugin.render?.html || plugin.afterRender || plugin.transformHTML,
);
let farmImageEnabled = ${imageRuntime === "node" ? "true" : "false"};
let farmImageHandlerPromise = null;
let applyFarmImageSourceClientAddress = null;
export function disableFarmImageHandler() {
  farmImageEnabled = false;
}
const farmImageHandler = ${
    imageRuntime === "none"
      ? "null"
      : imageRuntime === "cloudflare"
        ? `createFarmImageHandler(${JSON.stringify(config.images)}, {
  transform: createCloudflareImageTransformer(),
  onError(error) { console.error("[Farm Image]", error); },
})`
        : `(request, options) => {
  if (!farmImageEnabled) return null;
  if (!farmImageHandlerPromise) {
    farmImageHandlerPromise = Promise.all([
      import("@farm.js/core/image/server"),
      import("@farm.js/core/image/sharp"),
    ]).then(([serverMod, sharpMod]) => {
      applyFarmImageSourceClientAddress = serverMod._withFarmImageSourceClientAddress;
      return serverMod.createFarmImageHandler(${JSON.stringify(config.images)}, {
        transform: sharpMod.createSharpImageTransformer(),
        fetchRemote: sharpMod.createNodeImageFetcher(${JSON.stringify(config.images)}),
        validateRemoteUrl: sharpMod.createNodeImageUrlValidator(${JSON.stringify(config.images)}),
        onError(error) { console.error("[Farm Image]", error); },
      });
    });
  }
  return farmImageHandlerPromise.then((handler) => handler(request, options));
}`
  };
const farmMarkdownConfig = ${JSON.stringify(config.md)};${
    config.md?.enabled || hasMarkdownPages
      ? config.trailingSlash
        ? `
// A Markdown mirror, and a page.md source's page check, read the page at the URL it answers at
// ('/about/'), so the trailing-slash 308 never answers in its place.
const toFarmMarkdownPageRequest = (request) => toFarmTrailingSlashPageRequest(request, true);`
        : `
const toFarmMarkdownPageRequest = (request) => request;`
      : ""
  }
const farmLlmsTxtConfig = ${JSON.stringify(config.agent?.llmsTxt ?? { enabled: false, include: [], exclude: [] })};
${
  config.agent?.llmsTxt?.enabled
    ? "const farmLlmsFullRenderer = createFarmLlmsFullRenderer({ revalidate: farmLlmsTxtConfig.revalidate });\n"
    : ""
}${servesAgentRobotsTxt ? `const farmAgentCrawlers = ${JSON.stringify(config.agent.crawlers)};` : ""}
const farmMdxConfig = ${JSON.stringify({
    ...config.mdx,
    components: typeof config.mdx?.components === "string" ? config.mdx.components : undefined,
  })};
const configuredFarmMdxComponents = farmUserConfig?.mdx?.components;
${
  config.agent?.noindexPreviews
    ? `// agent.noindexPreviews: the runtime environment decides, falling back to the
// environment this was built in, since Netlify exposes its deploy context only
// to the build.
const farmNoindexPreview = resolveFarmPreviewDeployment(
  globalThis.process?.env,
  ${JSON.stringify(isFarmPreviewDeploymentEnvironment(process.env))},
);`
    : ""
}
const farmMdxComponents = ${
    mdxComponentsPath
      ? `(FarmMdxComponentsModule.components || Reflect.get(FarmMdxComponentsModule, "default") || {})`
      : `(configuredFarmMdxComponents && typeof configuredFarmMdxComponents === "object" ? configuredFarmMdxComponents : {})`
  };
const farmObservabilityConfig = farmUserConfig?.observability ?? ${JSON.stringify(
    config.observability ?? false,
  )};
configureFarmObservability(farmObservabilityConfig);
configureFarmCache(farmResolvedRuntimeConfig.cache);
${createFarmStorageModuleRegistration(config)}
const farmI18nConfig = ${JSON.stringify(config.i18n)};
const farmServerConfig = ${JSON.stringify(config.server)};
const farmThemeConfig = ${JSON.stringify(config.theme)};
const farmSecurityConfig = resolveFarmSecurityConfig(${JSON.stringify(config.security)});
${hasThemeRuntime ? "_setDefaultFarmThemeConfig(farmThemeConfig);" : ""}
${
  hasInstrumentation
    ? `const farmInstrumentationLifecycle = createFarmInstrumentationLifecycle(
  FarmInstrumentationModule,
  {
    root:
      typeof globalThis.process?.cwd === "function" ? globalThis.process.cwd() : ".",
    mode: "production",
    runtime: resolveFarmInstrumentationRuntime(${JSON.stringify(preset)}),
  },
);`
    : ""
}
export const farmProductionLifecycle = createFarmProductionLifecycle({
  server: farmServerConfig,
  start: async () => {
    ${hasInstrumentation ? "await farmInstrumentationLifecycle.start();" : ""}
    try {${
      hasFarmServerStorageConfig(config.storage)
        ? `
      // The configured drivers and mounts, as the development server applies them.
      await initFarmStorage(farmResolvedRuntimeConfig.storage);`
        : ""
    }
      await farmPluginRuntime?.startRuntime();
    } catch (error) {${
      hasFarmServerStorageConfig(config.storage) ? "\n      await disposeFarmStorage();" : ""
    }
      ${hasInstrumentation ? "await farmInstrumentationLifecycle.shutdown();" : ""}
      throw error;
    }
  },
  close: async (reason) => {
    try {
      await farmPluginRuntime?.closeRuntime(reason);${
        hasInfraAnalyticsRuntime && !hasPluginRuntime
          ? "\n      await farmInfraAnalytics?.close();"
          : ""
      }
    } finally {${hasFarmServerStorageConfig(config.storage) ? "\n      await disposeFarmStorage();" : ""}
      ${hasInstrumentation ? "await farmInstrumentationLifecycle.shutdown();" : ""}
    }
  },
});
const farmI18nRuntime = ${
    config.i18n.enabled
      ? `createFarmI18nRuntime(farmI18nConfig, ${JSON.stringify(i18nCatalogs)})`
      : "null"
  };
${config.i18n.enabled ? "_setDefaultFarmI18nRuntime(farmI18nRuntime);" : ""}
const farmDocsBundledContentDir = ${
    config.docs?.enabled && !hasPrecompiledDocs
      ? `(() => {
  try {
    const currentDir = farmDocsDirname(farmDocsFileURLToPath(import.meta.url));
    const candidates = [
      farmDocsJoin(currentDir, "farm-docs-content"),
      farmDocsJoin(currentDir, "..", "farm-docs-content"),
      farmDocsJoin(currentDir, "..", "..", "farm-docs-content"),
    ];
    return candidates.find((candidate) => farmDocsExistsSync(candidate)) || null;
  } catch {
    return null;
  }
})()`
      : "null"
  };${
    config.docs?.enabled && !hasPrecompiledDocs && config.docs.roots?.length
      ? `
const farmDocsBundledRootsDir = (() => {
  try {
    const currentDir = farmDocsDirname(farmDocsFileURLToPath(import.meta.url));
    const candidates = [
      farmDocsJoin(currentDir, "farm-docs-roots"),
      farmDocsJoin(currentDir, "..", "farm-docs-roots"),
      farmDocsJoin(currentDir, "..", "..", "farm-docs-roots"),
    ];
    return candidates.find((candidate) => farmDocsExistsSync(candidate)) || null;
  } catch {
    return null;
  }
})();`
      : ""
  }
const farmDocsResolvedConfig = ${generateFarmDocsRuntimeConfigExpression(
    config.docs,
    hasPrecompiledDocs,
    config.docs?.enabled && config.docs.roots?.length
      ? getFarmDocsBundledRootPaths(config.docs, config.root, config.srcDir)
      : [],
  )};
const farmDocsRuntimeRoot = ${hasPrecompiledDocs ? '"."' : `farmDocsBundledContentDir || ${JSON.stringify(config.root)}`};
// Docs pages a path-specific guard covers, decided at build time. The docs API and the
// root llms/sitemap files answer anyone, so they leave these pages out.
const farmDocsGuardedPaths = ${JSON.stringify(
    hasPrecompiledDocs ? [] : getFarmDocsGuardedPaths(config, middlewareRoutes),
  )};
const farmDocsGuardedPathSet = new Set(farmDocsGuardedPaths);
const isFarmDocsPathGuarded = (pathname) => farmDocsGuardedPathSet.has(pathname);
globalThis.__FARM_DOCS_RUNTIME_CONFIG__ = {
  root: farmDocsRuntimeRoot,
  srcDir: ${JSON.stringify(config.srcDir)},
  docs: farmDocsResolvedConfig,
  guardedPaths: farmDocsGuardedPaths,
  basePath: ${JSON.stringify(config.basePath)},
};
const farmDocsPrecompiledRuntime = ${
    hasPrecompiledDocs
      ? `createFarmDocsPrecompiledRuntime(${serializeFarmDocsManifest(farmDocsPrecompiledManifest)})`
      : "null"
  };
// Filled in from the client build once it has finished (see buildNitroUniversal).
const farmDocsModulePreloads = (() => {
  try {
    return JSON.parse("${FARM_DOCS_MODULE_PRELOADS_PLACEHOLDER}");
  } catch {
    return null;
  }
})();
// Paths the adapter matches against a page's source path the way the browser
// finds the page's module.
const farmDocsModulePreloadPaths = farmDocsModulePreloads
  ? {
      runtime: farmDocsModulePreloads.runtime.map((index) => "/" + farmDocsModulePreloads.files[index]),
      pages: Object.fromEntries(
        Object.entries(farmDocsModulePreloads.pages).map(([sourcePath, indexes]) => [
          sourcePath,
          indexes.map((index) => "/" + farmDocsModulePreloads.files[index]),
        ]),
      ),
    }
  : undefined;
${
  adapterOwnsDocsRuntime && !hasPrecompiledDocs
    ? `// The renderer contract's server exports, for a docs UI that builds its pages with them.
const farmDocsAppRenderer = ${
        isReactRenderer(config.renderer)
          ? '{ name: "react", createElement: React.createElement, Fragment: React.Fragment, renderToString: ReactDOMServer.renderToString }'
          : "__farmRendererServer"
      };
`
    : ""
}const farmDocsHandler = ${
    config.docs?.enabled
      ? hasPrecompiledDocs
        ? "farmDocsPrecompiledRuntime.handleDocsRequest"
        : adapterOwnsDocsRuntime
          ? `${adapterHandler.factory}(${adapterHandler.config}, {${
              config.docs.roots?.length
                ? ""
                : `
  rootDir: farmDocsRuntimeRoot,`
            }
  // A production build's content cannot change, so the adapter reads its
  // navigation once instead of scanning the content directory per request.
  immutableContent: true,
  // List the chunks a page needs, so the browser fetches them alongside the
  // client entry instead of discovering them one import at a time.
  modulePreloads: farmDocsModulePreloadPaths,
  clientEntry: "/__farm_client_js_src__",
  // Font CSS is merged into the client stylesheet; farm-fonts.css only exists when the
  // app has fonts, so linking it separately 404'd for apps without them.
  stylesheets: ["/__farm_client_css_href__"],
  resolveLayoutFonts: (pathname) =>
    resolveFarmLayoutFonts(
      getApplicableLayouts(getFarmRoutePathname(pathname)).map((layout) => layout.module),
    ),
  loadUIModule: loadFarmDocsAdapterUI,
  // The app's renderer, for a UI that builds its pages with it.
  loadRenderer: async () => farmDocsAppRenderer,${
    getFarmDocsAdapterRenderer(config.docs.adapter!) === "react"
      ? `
  loadReactModule: loadFarmDocsAdapterUI,`
      : ""
  }
  // Lists the docs MCP endpoint in /.well-known/ai-catalog.json for the server's lifetime.
  registerMCPServer: registerFarmMCPServer,
  // A page built with this keeps its HTML string, so the preload budget and the response
  // writer use it instead of reading and re-encoding the body. Older adapters ignore it.
  createHtmlResponse: farmOwnedHtmlResponse,${
    farmDocsAdapterServesGuardedPages(config.docs)
      ? `
  // The adapter keeps pages a path guard covers off search, llms.txt, the sitemap and MCP. It
  // asks about any path its own content lists, so the guards decide here, not a page list.
  isPathGuarded: (pathname) =>
    farmPathGuardCoversPage(
      {
        config: { middleware: farmMiddlewareConfig, integrations: serverRuntimeIntegrations },
        middlewareRoutes: fileMiddlewareModules,
      },
      pathname,
    ),`
      : ""
  }
})`
          : `createFarmDocsHandler(farmDocsResolvedConfig, {
  root: farmDocsRuntimeRoot,
  srcDir: ${JSON.stringify(config.srcDir)},
  clientEntry: "/__farm_client_js_src__",
  fontAssets: ${JSON.stringify(farmDocsFontAssets)},
  resolveLayoutFonts: (pathname) =>
    resolveFarmLayoutFonts(
      getApplicableLayouts(getFarmRoutePathname(pathname)).map((layout) => layout.module),
    ),
  fontStylesheetHref: "/farm-fonts.css",
  // The client stylesheet carries globals.css under a content-hashed name.
  globalStylesheetHref: ${JSON.stringify(FARM_CLIENT_CSS_HREF_PLACEHOLDER)},
  isPathGuarded: isFarmDocsPathGuarded,
  basePath: ${JSON.stringify(config.basePath)},
  cachePageList: true,
  publicFavicon: ${JSON.stringify(docsPublicFavicon ?? null)},
})`
      : "null"
  };
const farmDocsAPIHandler = ${
    config.docs?.enabled
      ? hasPrecompiledDocs
        ? "farmDocsPrecompiledRuntime.handleAPIRequest"
        : adapterOwnsDocsRuntime
          ? "null"
          : `createFarmDocsAPIHandler({ rootDir: farmDocsRuntimeRoot, srcDir: ${JSON.stringify(config.srcDir)}, docs: farmDocsResolvedConfig, isPathGuarded: isFarmDocsPathGuarded, basePath: ${JSON.stringify(config.basePath)} })`
      : "null"
  };

// A long-running server calls this before it listens, so a Polyroute route's first request
// doesn't wait for its WebAssembly to compile and its instance to start. Polyroute releases
// without \`prepare()\` skip it. Polyroute doesn't keep a failed start, so a route that
// fails here tries again on its first request, as it did before this step existed.
export async function farmPrepareNativeRoutes() {${
    nativeAPIRoutes.length > 0
      ? `
  await Promise.all(
    [${nativeAPIRoutes.join(", ")}].map(async ([routePath, routeModule]) => {
      try {
        await routeModule.default?.prepare?.();
      } catch (error) {
        console.error(\`[Farm] Couldn't prepare route \${routePath} before listening; its first request will try again:\`, error);
      }
    }),
  );
`
      : ""
  }}

// API routes bundled at build time
const apiRoutes = ${apiRoutes.length > 0 ? "mergePluginAPIRoutes(" : ""}[${apiRegistrations.join(",")}
]${
    apiRoutes.length > 0
      ? `, configuredPlugins, ${JSON.stringify(apiRoutes.map(({ path, methods }) => ({ path, methods })))}, { bodySizeLimit: ${JSON.stringify(config.server.bodySizeLimit)}, dispatch: dispatchFarmPluginAPIRequest })`
      : ""
  };
// A plugin calling an app endpoint (an MCP tool, say) goes through the whole
// pipeline, so the endpoint's middleware and integration guards run for it.
function dispatchFarmPluginAPIRequest(request) {
  const url = new URL(request.url);
  url.pathname = applyFarmBasePath(url.pathname);
  return fetchFarmInnerRequest(url.href === request.url ? request : new Request(url, request._request || request));
}
// A request the app makes to itself (a Markdown page check, a plugin's endpoint call) enters
// through this module's outer \`fetch\`, as a direct request does: plugin runtime hooks run and
// it gets its own request context, so \`cookies()\` and \`headers()\` are its own, never the
// caller's. It asks for an identity body: the caller reads it, and the outer response is
// compressed once.
function fetchFarmInnerRequest(request, context) {
  if (!request.headers.has("accept-encoding")) return fetch(request, context);
  const headers = new Headers(request.headers);
  headers.delete("accept-encoding");
  return fetch(new Request(request._request || request, { headers }), context);
}${
    config.md?.enabled || hasMarkdownPages || config.mobileClient
      ? `
// Reads the HTML file of a prerendered page; the server entry of a build with such pages sets it.
let farmReadPrerenderedPage = null;
export function farmUsePrerenderedPages(read) {
  farmReadPrerenderedPage = read;
}
// The page Markdown or a native screen is made from. Visitors get a prerendered page's file, and
// rendering the page again can fail here: it may read files that only the build machine has. The
// file goes to every visitor, so no guard is skipped.
async function getFarmPrerenderedPage(pathname) {
  const html = await farmReadPrerenderedPage?.(pathname);
  if (html == null) return null;
  const response = new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  return configuredHeaderRoutes.length > 0
    ? applyConfiguredResponseHeaders(response, getFarmRoutePathname(pathname))
    : response;
}`
      : ""
  }${
    config.md?.enabled || hasMarkdownPages
      ? `
// A page.md or page.mdx is asked for its Markdown first, which the file does not hold.
async function fetchFarmMarkdownPage(targetRequest, context) {
  const request = toFarmMarkdownPageRequest(targetRequest);
  const { pathname } = new URL(request.url);
  const page = farmRequestWantsMarkdown(pathname, request.headers.get("accept"))
    ? null
    : await getFarmPrerenderedPage(pathname);
  return page ?? fetchFarmInnerRequest(request, context);
}`
      : ""
  }
const farmLocalAPIBasePath = ${JSON.stringify(resolveFarmAPIServerBasePath(config.api))};
// Deployment skew protection (see the deployment docs): documents embed this ID, page responses
// name it, and a page request from a browser holding another deployment's page is refused.
const farmDeploymentId = ${JSON.stringify(config.deploymentId)};${
    searchPreserveRoutesSource
      ? `
// Pages with search.preserve: Farm links render the same href here and in the browser.
const farmSearchPreserveRoutes = ${searchPreserveRoutesSource};
_setFarmSearchPreserveRoutes(farmSearchPreserveRoutes);`
      : ""
  }
const farmDeploymentCookiePath = ${JSON.stringify(config.basePath || "/")};
// Reports a failure Farm answers itself (an API or integration route's 500) to the plugin
// runtime request.
const farmRuntimeErrorSlot = Symbol("farm.runtime.error.slot");
const farmOpenAPIReference = ${JSON.stringify(openAPIReference)};

function getFarmOpenAPISpecBytes() {
  return farmOpenAPIReference.bytes ??= decodeFarmBase64(farmOpenAPIReference.encodedSpec);
}

function getFarmOpenAPIReferenceHTML() {
  const ref = farmOpenAPIReference;
  return ref.html ??= ref.prefix + ref.encodedSpec + ref.suffix;
}

${
  config.agent?.apiCatalog
    ? `const farmApiCatalogInput = ${JSON.stringify(resolveFarmApiCatalogInput(config))};\n`
    : ""
}${
    config.agent?.manifest !== false
      ? `const farmAppManifestInput = ${JSON.stringify(
          resolveFarmAppManifestInput(config, {
            build: config.deploymentId,
            packages: resolveFarmAppPackages(config.root),
            webmcpTools: config.plugins.some(({ name }) => name === "farm:webmcp")
              ? collectFarmWebMCPTools(config.root, config.srcDir)
              : [],
          }),
        )};\n${servesDefaultMCP ? "farmAppManifestInput.defaultMCP = getFarmDefaultMCPServer;\n" : ""}// A guard written for an MCP server's path keeps its tools out of the public view.
farmAppManifestInput.guardCoversPath = (path) =>
  farmPathGuardCoversEndpoint(
    {
      config: { middleware: farmMiddlewareConfig, integrations: serverRuntimeIntegrations },
      middlewareRoutes: fileMiddlewareModules,
    },
    path,
    farmLocalAPIBasePath,
  );\n${
    config.docs?.enabled
      ? `// A docs runtime's MCP server lists its tools when asked over MCP, in process. A build
// can't change them, so they are read once.
if (farmDocsHandler) {
  farmAppManifestInput.registeredMCP = (request) =>
    _listFarmRegisteredMCPServerTools(farmDocsHandler, request, {
      basePath: ${JSON.stringify(config.basePath)},
      guardCoversPath: farmAppManifestInput.guardCoversPath,
      cache: true,
    });
}\n`
      : ""
  }`
      : ""
  }
function isFarmLocalAPIPathname(pathname) {
  return farmLocalAPIBasePath !== "/" &&
    (pathname === farmLocalAPIBasePath ||
      pathname.startsWith(farmLocalAPIBasePath + "/"));
}

// Page routes bundled at build time
const pageRoutes = [${pageRegistrations.join(",")}
];
const exactPageRoutes = new Map();
const pageRoutesByFirstSegment = new Map();
const fallbackPageRoutes = [];
let patternPageRouteCount = 0;
for (const route of pageRoutes) {
  if (/[\\[\\]*:]/.test(route.pattern)) {
    const segments = splitRuntimePath(route.pattern);
    const prepared = prepareRuntimePageSegments(segments);
    const entry = { route, segments: prepared ? null : segments, prepared, order: patternPageRouteCount++ };
    // Only the prepared matcher proves a literal. It compares the pattern as written.
    const first = prepared?.[0];
    if (first?.param === null) {
      const bucket = pageRoutesByFirstSegment.get(first.literal);
      if (bucket) bucket.push(entry);
      else pageRoutesByFirstSegment.set(first.literal, [entry]);
    } else {
      fallbackPageRoutes.push(entry);
    }
  } else {
    const exactPath = normalizeRuntimePath(route.pattern);
    if (!exactPageRoutes.has(exactPath)) exactPageRoutes.set(exactPath, route);
  }
}
// A static page's folder names arrive escaped (app/café answers /caf%C3%A9), so an escaped
// request is compared with them as development compares them: segment by segment, both decoded.
// Keyed on the first such request, so other requests never decode the table.
let decodedExactPageRoutes = null;
function matchDecodedExactPageRoute(pathnameSegments) {
  if (decodedExactPageRoutes === null) {
    decodedExactPageRoutes = new Map();
    for (const [exactPath, route] of exactPageRoutes) {
      const key = JSON.stringify(splitRuntimePath(exactPath).map(decodeRouteSegment));
      if (!decodedExactPageRoutes.has(key)) decodedExactPageRoutes.set(key, route);
    }
  }
  return decodedExactPageRoutes.get(JSON.stringify(pathnameSegments));
}

// Layout routes bundled at build time (sorted by depth, root first)
const layoutRoutes = [${layoutRegistrations.join(",")}
];
const selectApplicableLayouts = createFarmLayoutSelector(layoutRoutes, getMatchedPageDirectory);

const routeSlots = [${routeSlotRegistrations.join(",")}
];
// The slot manifest is immutable. Share the page matcher's preparation without
// changing descriptors, owner-prefix checks, grouping, or candidate precedence.
const preparedRouteSlots = new Map();
for (const entry of routeSlots) {
  if (entry.fallback) continue;
  const segments = splitRuntimePath(entry.pattern);
  preparedRouteSlots.set(entry, {
    segments: segments,
    prepared: prepareRuntimePageSegments(segments),
    specificity: routeSlotSpecificity(entry),
  });
}
${sharedSlotOwners.size > 0 ? `const sharedRouteSlotOwners = new Set(${JSON.stringify([...sharedSlotOwners])});` : ""}

// Route-level error boundaries bundled at build time.
const errorRoutes = [${errorRegistrations.join(",")}
];

// Metadata image routes bundled at build time
const metadataImageRoutes = [${metadataImageRegistrations.join(",")}
];

// sitemap.ts, robots.ts, and manifest.ts routes bundled at build time
const applicationMetadataRoutes = [${applicationMetadataRegistrations.join(",")}
];

// Redirect routes bundled at build time
const redirectRoutes = ${JSON.stringify(redirectRoutes, null, 2)};

// Legacy rewrites() entries resolved at build time for standalone parity.
const configuredRewriteRoutes = ${JSON.stringify(configuredRewriteRoutes, null, 2)};

// Legacy headers() entries resolved at build time for standalone parity.
const configuredHeaderRoutes = ${JSON.stringify(configuredHeaderRoutes, null, 2)};

function getFarmI18nSnapshot() {
  return ${config.i18n.enabled ? "getFarmI18nClientSnapshot()" : "undefined"};
}

// The locale step strips farmI18nConfig.basePath itself. Stripping it first as
// well removed it twice, so /console/console/secret served /secret while
// middleware and integration guards, which strip it once, saw /console/secret.
${
  hasI18nRuntime
    ? `function getFarmRoutePathname(pathname) {
  return farmI18nRuntime
    ? stripFarmLocaleFromPathname(pathname, farmI18nConfig)
    : stripFarmBasePath(pathname);
}
`
    : `function getFarmRoutePathname(pathname) {
  return stripFarmBasePath(pathname);
}`
}

// The page an interception opens from, as a route pathname. The browser sends its URL, base path
// and locale included, and route slots match route pathnames, as development does.
function getFarmInterceptFromRoute(request) {
  const from = request.headers.get("x-farm-intercept-from");
  if (typeof from !== "string" || !from.startsWith("/")) return null;
  return getFarmRoutePathname(new URL(from, "http://farm.local").pathname);
}

function serializeFarmInlineValue(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\\\u003c")
    .replace(/\\u2028/g, "\\\\u2028")
    .replace(/\\u2029/g, "\\\\u2029");
}

const farmBootRoutesJsonCache = new Map();
let farmCachedSerializedDeploymentId;
const farmStaticIntegrationManifestJson = ${hasRuntimeIntegrationConfig ? "null" : '"{}"'};
let farmCachedRawHydrationScript;

function serializePlainEmptyOrValue(value, emptyFallback) {
  if (!value) return emptyFallback;
  if (Array.isArray(value)) return value.length === 0 ? "[]" : serializeFarmInlineValue(value);
  if (typeof value === "object") {
    for (const _ in value) return serializeFarmInlineValue(value);
    return "{}";
  }
  return serializeFarmInlineValue(value);
}

// \`statusDocument\`: the not-found or error page, which renders without the route's layout
// boundaries and page segment. It names no route for its URL, so the client hydrates none over it
// (development writes no hydration flags for it either); its links still navigate.
function renderFarmClientBootstrapScript(canonicalPath, selectedRouteSlots, pageProps, routePathname, statusDocument) {
  const integrationManifestJson = farmStaticIntegrationManifestJson ??
    serializeFarmInlineValue(${hasRuntimeIntegrationConfig ? "getRegisteredIntegrationAPIManifest()" : "{}"});
  const serializedRouteSlots = serializePlainEmptyOrValue(selectedRouteSlots, "[]");
  const serializedPageProps = serializePlainEmptyOrValue(pageProps, "{}");
  const serializedDeploymentId =
    farmCachedSerializedDeploymentId ?? (farmCachedSerializedDeploymentId = serializeFarmInlineValue(farmDeploymentId));
  let source = 'window.__FARM_PROPS__=' + serializedPageProps +
    ';window.__FARM_INTEGRATION_API_MANIFEST__=' +
    integrationManifestJson +
    ';window.__FARM_ROUTE_SLOTS__=' + serializedRouteSlots +
    ';window.__FARM_DEPLOYMENT_ID__=' + serializedDeploymentId + ';'${
      searchPreserveRoutesSource
        ? ` +
    'window[Symbol.for("farm.searchPreserveRoutes")]=' + serializeFarmInlineValue(farmSearchPreserveRoutes) + ';'`
        : ""
    };
  // The client boots at the canonical path when the script below moves it there.
  const bootCacheKey = statusDocument
    ? (typeof routePathname === "string" ? "s:" + routePathname : "")
    : "p:" + (
        typeof canonicalPath === "string" && canonicalPath.startsWith("/")
          ? getFarmRoutePathname(canonicalPath.split(/[?#]/)[0])
          : routePathname
      );
  let serializedBootRoutes = bootCacheKey ? farmBootRoutesJsonCache.get(bootCacheKey) : undefined;
  if (serializedBootRoutes === undefined) {
    const bootRoutes = statusDocument
      ? typeof routePathname === "string" ? getFarmClientStatusBootRoutes(routePathname) : undefined
      : getFarmClientBootRoutes(
          typeof canonicalPath === "string" && canonicalPath.startsWith("/")
            ? getFarmRoutePathname(canonicalPath.split(/[?#]/)[0])
            : routePathname
        );
    serializedBootRoutes = bootRoutes ? 'window.__FARM_CLIENT_ROUTES__=' + serializeFarmInlineValue(bootRoutes) + ';' : "";
    if (bootCacheKey && farmBootRoutesJsonCache.size < 512) {
      farmBootRoutesJsonCache.set(bootCacheKey, serializedBootRoutes);
    }
  }
  if (serializedBootRoutes) source += serializedBootRoutes;
  if (typeof canonicalPath === "string" && canonicalPath.startsWith("/")) {
    const serializedPath = serializeFarmInlineValue(canonicalPath);
    source += 'if(location.pathname+location.search!==' + serializedPath + '){' +
      'history.replaceState(Object.assign({},history.state||{},{path:' + serializedPath + '}),"",' +
      serializedPath + ');}';
  }
  return '<script id="__farm_route_slots_data__" type="application/json">' +
    serializedRouteSlots +
    '</script>' + stampFarmCspNonce('<script>' + source + '</script>') + farmFormStateScript();
}

// The settled defer() values the bootstrap script's props refer to, as development writes them.
// It runs once the document has rendered: React has awaited every value a component read.
function renderFarmDeferredDataScript(records) {
  if (!records || records.length === 0) return "";
  return stampFarmCspNonce(
    '<script>window.__FARM_DEFERRED_DATA__=' +
      serializeFarmInlineValue(snapshotDeferredData(records)) +
      ';</script>'
  );
}

function renderFarmRendererHydrationScript() {
  if (typeof ReactDOMServer.generateHydrationScript !== "function") return "";
  if (farmCachedRawHydrationScript === undefined) {
    farmCachedRawHydrationScript = ReactDOMServer.generateHydrationScript();
  }
  return stampFarmCspNonce(farmCachedRawHydrationScript);
}

function renderFarmClientEntryScript(early, deferRenderer) {
  // An early entry runs as soon as it loads, while the body still streams.
  return stampFarmCspNonce('<script type="module"' + (early ? ' async' : '') +
    ' src="/__farm_client_js_src__"' + (deferRenderer ? farmDeferredRendererAttribute : "") + '></script>');
}

// Islands mode: a whole document in which nothing hydrates at load (no island with \`load\`, and no
// page, layout or route slot hydrating as a root) starts with the boot entry, which loads the
// client runtime on an island's own trigger, a link or a form (RFC 0003, section 10).
const FARM_CLIENT_BOOT = ${JSON.stringify(farmClientBoot)};
const FARM_ISLAND_OPENING_TAG = /<f-island\\b[^>]*>/g;
const FARM_DEFERRED_ISLAND_STRATEGY = /\\sstrategy="(?:interaction|visible|idle)"/;

function farmDocumentBootsClient(markup, hydratesAtLoad, routeSlots) {
  if (!FARM_CLIENT_BOOT || hydratesAtLoad || typeof markup !== "string") return false;
  if (routeSlots && routeSlots.length > 0) return false;
  // A Suspense boundary the server gave up on, which the browser renders.
  if (markup.includes("<!--$!-->") || markup.includes("<!--$?-->")) return false;
  for (const match of markup.matchAll(FARM_ISLAND_OPENING_TAG)) {
    if (!FARM_DEFERRED_ISLAND_STRATEGY.test(match[0])) return false;
  }
  return true;
}

// The boot entry runs the client entry from the URL on its script, with the files listed for what
// started it. A root that waits (the element a hydrating layout or client page hydrates) is named
// with its strategy, for the boot to watch.
function renderFarmClientBootScript(root, rootStrategy, markup, pageModule, navigation) {
  return stampFarmCspNonce('<script type="module" src="${
    farmClientBoot ? FARM_CLIENT_BOOT_SRC_PLACEHOLDER : ""
  }" data-farm-runtime="/__farm_client_js_src__"' +
    renderFarmClientBootPreloads(markup, pageModule, root, rootStrategy, navigation) +
    (root ? ' data-farm-root="' + root + '" data-farm-root-strategy="' + rootStrategy + '"' : '') +
    '></script>');
}

// Renderer options for the response being rendered: its CSP nonce, which the
// renderer puts on the inline scripts it emits.
function getFarmRendererRenderOptions() {
  const nonce = _resolveCurrentCspNonce();
  return nonce ? { nonce } : undefined;
}

function escapeFarmHtmlAttribute(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// A streamed navigation's flush marker token: 128 random bits, hex.
function createFarmFlushToken() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let token = "";
  for (const byte of bytes) token += byte.toString(16).padStart(2, "0");
  return token;
}

// Runs the layouts that the browser keeps. Null when one fails: the navigation then renders them
// whole. Content below Suspense can take longer than the layouts themselves. A redirect() or
// notFound() in it comes late on any page, so \`late\` has what that content ends with.
async function farmKeptLayoutsRender(ReactDOMServer, layouts, keptCount, params) {
  // RFC 0007: the build proved these layouts cannot throw or read the request, so rendering them
  // again would only produce markup the browser already shows.
  let skip = true;
  for (let index = 0; index < keptCount; index++) {
    if (layouts[index].skipKeptRender !== true) skip = false;
  }
  const kept = { pending: false, late: Promise.resolve(null) };
  if (skip) return kept;
  let element = null;
  for (let index = keptCount - 1; index >= 0; index--) {
    const Layout = layouts[index].module.default;
    if (Layout) element = React.createElement(Layout, { children: element, params });
  }
  try {
    // The markup is thrown away, so client components render as plain components, as in a root
    // that hydrates whole: their props are not encoded for a browser that never receives them.
    // Server components, guards included, run as usual.
    const rendered = await renderFarmElement(
      ReactDOMServer,
      wrapWithFarmIntegrationProviders(wrapFarmRouteClientGraph(element)),
    );
    if (rendered.streamErrors.length > 0) return null;
    if (rendered.stream) {
      kept.pending = true;
      const finish = async function() {
        try {
          const reader = rendered.stream.getReader();
          while (!(await reader.read()).done);
        } catch {}
        kept.pending = false;
        return rendered.streamErrors.find(function(error) {
          return isFarmRedirectError(error) || isFarmNotFoundError(error);
        }) || null;
      };
      kept.late = finish();
    }
    return kept;
  } catch {
    return null;
  }
}

// Keeps the response of a page open until the layouts that the browser keeps are done. A late
// redirect() or notFound() in one then ends the page as its own would.
function awaitFarmKeptLayouts(rendered, kept, flushToken) {
  const encoder = new TextEncoder();
  const reader = rendered.stream && rendered.stream.getReader();
  let html = rendered.html;
  const stream = new ReadableStream({
    async pull(controller) {
      if (html !== undefined) {
        controller.enqueue(encoder.encode(html + "<!--farm-flush:" + flushToken + "-->"));
        html = undefined;
        return;
      }
      const result = reader ? await reader.read() : { done: true };
      if (!result.done) {
        controller.enqueue(result.value);
        return;
      }
      const error = await kept.late;
      if (error) rendered.streamErrors.push(error);
      controller.close();
    },
    cancel(reason) {
      return reader && reader.cancel(reason);
    },
  });
  return { stream, shellHtml: rendered.shellHtml, streamErrors: rendered.streamErrors };
}

async function renderFarmElement(ReactDOMServer, element, routeKey, flushToken = "") {
  // Written after each React flush in a streamed navigation (flushToken): the browser swaps in
  // the shell, then adds each Suspense boundary as soon as the flush that completed it ends.
  // The token is random per response and reaches the browser in the F-Flush header, so page
  // content cannot forge a boundary. "shell" marks the end of a document's shell, and no other flush.
  let flushMarkers = Boolean(flushToken);
  const FARM_FLUSH_MARKER = flushToken === "shell"
    ? "${FARM_SHELL_MARK}"
    : flushMarkers ? "<!--farm-flush:" + flushToken + "-->" : "";
  const marked = function() {
    if (flushToken === "shell") flushMarkers = false;
  };
  // Islands mode: each render writes its islands' values itself, so a request that renders twice
  // (notFound(), or a synchronous attempt that suspends and streams) still sends them.
  if (typeof farmIslandsRender === "function") element = farmIslandsRender(element);
  const streamErrors = [];
  // A browser that leaves the page cancels the stream: React's abort errors are not failures.
  let cancelled = false;
  const syncHtml = renderFarmElementSync(ReactDOMServer, element, routeKey);
  if (syncHtml !== undefined) return { html: syncHtml, shellHtml: syncHtml, streamErrors };
  let encoder;
  const normalizeChunk = function(chunk) {
    if (typeof chunk === "string") return (encoder ||= new TextEncoder()).encode(chunk);
    if (chunk instanceof Uint8Array) return chunk;
    return new Uint8Array(chunk);
  };
  const decodeChunks = function(chunks) {
    const decoder = new TextDecoder();
    let html = "";
    for (const chunk of chunks) {
      html += decoder.decode(chunk, { stream: true });
    }
    return html + decoder.decode();
  };
  const throwStreamError = function() {
    if (streamErrors.length > 0) throw streamErrors[0];
  };
  // redirect()/notFound() reported while React rendered the shell (a
  // synchronous page under a loading boundary) still decide the response:
  // nothing has been sent, so stop instead of streaming an empty boundary.
  const takeNavigationError = function() {
    return streamErrors.find(function(error) {
      return isFarmRedirectError(error) || isFarmNotFoundError(error);
    });
  };

  if (farmRendererStreamingCapabilities.web &&
      typeof ReactDOMServer.renderToReadableStream === "function") {
    const stream = await ReactDOMServer.renderToReadableStream(element, {
      nonce: _resolveCurrentCspNonce(),
      formState: farmFormState(),
      onError(error) {
        // redirect()/notFound() are control flow, not render failures: the
        // request handler must still receive them to map the response status,
        // but they should not produce a misleading SSR failure log.
        streamErrors.push(error);
        if (isFarmRedirectError(error) || isFarmNotFoundError(error)) return "${FARM_LATE_PAGE_DIGEST}";
        if (cancelled) return;
        console.error("[Farm SSR stream]", error);
      },
    });
    const reader = stream.getReader();
    const firstResult = await reader.read();
    if (firstResult.done) {
      throwStreamError();
      return { html: "", shellHtml: "", streamErrors };
    }

    const firstChunk = normalizeChunk(firstResult.value);
    let allReady = false;
    const allReadyPromise = stream.allReady;
    if (allReadyPromise && typeof allReadyPromise.then === "function") {
      Promise.resolve(allReadyPromise).then(
        function() {
          allReady = true;
        },
        function() {},
      );
      // React resolves allReady in the same turn for a synchronous tree. A
      // suspended tree remains pending, so its already-produced shell can be
      // returned without rendering the element a second time.
      await Promise.resolve();
    }

    if (allReady) {
      const chunks = [firstChunk];
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        chunks.push(normalizeChunk(result.value));
      }
      throwStreamError();
      const html = decodeChunks(chunks);
      rememberFarmSyncRender(routeKey, html);
      return { html, shellHtml: html, streamErrors };
    }

    const earlyNavigationError = takeNavigationError();
    if (earlyNavigationError) {
      reader.cancel(earlyNavigationError).catch(function() {});
      throw earlyNavigationError;
    }

    let replayFirstChunk = true;
    let pendingRead = null;
    // A flush is the chunks React has queued when a task boundary passes.
    const drainFlush = async function(controller, waitForFirst) {
      for (let first = waitForFirst; ; first = false) {
        const read = pendingRead || (pendingRead = reader.read());
        const result = first
          ? await read
          : await Promise.race([read, new Promise(function(resolve) { setTimeout(resolve, 0); })]);
        if (!result) break;
        pendingRead = null;
        if (result.done) {
          controller.close();
          return;
        }
        controller.enqueue(normalizeChunk(result.value));
      }
      controller.enqueue(normalizeChunk(FARM_FLUSH_MARKER));
      marked();
    };
    const replayStream = new ReadableStream({
      pull(controller) {
        if (replayFirstChunk) {
          replayFirstChunk = false;
          controller.enqueue(firstChunk);
          if (flushMarkers) return drainFlush(controller, false);
          return;
        }
        if (flushMarkers) return drainFlush(controller, true);
        const read = pendingRead || reader.read();
        pendingRead = null;
        return read.then(
          function(result) {
            if (result.done) controller.close();
            else controller.enqueue(normalizeChunk(result.value));
          },
          function(error) {
            controller.error(error);
          },
        );
      },
      cancel(reason) {
        cancelled = true;
        return reader.cancel(reason);
      },
    });
    return resolveFarmStreamedShell(replayStream, firstChunk, streamErrors);
  }

  if (farmRendererStreamingCapabilities.node &&
      typeof ReactDOMServer.renderToPipeableStream === "function") {
    let pipeableStream;
    let stream;
    let streamController;
    let streamClosed = false;
    let streamStarted = false;
    let allReady = false;
    let decisionState = "pending";
    let settleDecision;
    let rejectDecision;
    let settleComplete;
    let rejectComplete;
    const chunks = [];
    let unflushed = false;
    const decision = new Promise(function(resolve, reject) {
      settleDecision = resolve;
      rejectDecision = reject;
    });
    const complete = new Promise(function(resolve, reject) {
      settleComplete = resolve;
      rejectComplete = reject;
    });
    const fail = function(error) {
      if (!streamClosed) {
        streamClosed = true;
        if (decisionState === "stream") streamController.error(error);
      }
      if (decisionState === "complete") rejectComplete(error);
      else if (decisionState === "pending") rejectDecision(error);
    };
    const destination = {
      write(chunk) {
        if (streamClosed) return false;
        const normalized = normalizeChunk(chunk);
        if (streamStarted) streamController.enqueue(normalized);
        else chunks.push(normalized);
        unflushed = true;
        return true;
      },
      // React calls this after each flush.
      flush() {
        if (!flushMarkers || !streamStarted || streamClosed || !unflushed) return;
        unflushed = false;
        streamController.enqueue(normalizeChunk(FARM_FLUSH_MARKER));
        marked();
      },
      end() {
        if (streamClosed) return;
        streamClosed = true;
        if (streamStarted) streamController.close();
        settleComplete();
      },
      on() {
        return destination;
      },
      destroy(error) {
        fail(error || new Error("React server render stream was destroyed"));
      },
    };
    pipeableStream = ReactDOMServer.renderToPipeableStream(element, {
      nonce: _resolveCurrentCspNonce(),
      formState: farmFormState(),
      onShellReady() {
        try {
          pipeableStream.pipe(destination);
          queueMicrotask(function() {
            decisionState = allReady ? "complete" : "stream";
            // A synchronous render returns buffered HTML. Only allocate the
            // bridge when streaming, before exposing that decision to callers.
            if (decisionState === "stream") {
              stream = new ReadableStream({
                start(controller) {
                  streamController = controller;
                },
                cancel(reason) {
                  // React writes its abort instructions: the stream no longer takes them.
                  cancelled = true;
                  streamClosed = true;
                  if (pipeableStream && typeof pipeableStream.abort === "function") {
                    pipeableStream.abort(reason);
                  }
                },
              });
            }
            settleDecision(decisionState);
          });
        } catch (error) {
          fail(error);
        }
      },
      onAllReady() {
        allReady = true;
      },
      onShellError: fail,
      onError(error) {
        // Same control-flow guard as the readable-stream path above.
        streamErrors.push(error);
        if (isFarmRedirectError(error) || isFarmNotFoundError(error)) return "${FARM_LATE_PAGE_DIGEST}";
        if (cancelled) return;
        console.error("[Farm SSR stream]", error);
      },
    });

    if ((await decision) === "complete") {
      await complete;
      throwStreamError();
      const html = decodeChunks(chunks);
      rememberFarmSyncRender(routeKey, html);
      return { html, shellHtml: html, streamErrors };
    }

    const earlyNavigationError = takeNavigationError();
    if (earlyNavigationError) {
      if (typeof pipeableStream.abort === "function") pipeableStream.abort(earlyNavigationError);
      throw earlyNavigationError;
    }

    streamStarted = true;
    for (const chunk of chunks) streamController.enqueue(chunk);
    // What React wrote while its shell was ready is the shell; Suspense content follows.
    if (flushMarkers && unflushed) {
      unflushed = false;
      streamController.enqueue(normalizeChunk(FARM_FLUSH_MARKER));
      marked();
    }
    if (streamClosed) streamController.close();
    return resolveFarmStreamedShell(stream, chunks[0], streamErrors);
  }

  if (ReactDOMServer.renderToStringWithHead) {
    const rendered = await ReactDOMServer.renderToStringWithHead(
      element,
      getFarmRendererRenderOptions(),
    );
    return {
      html: rendered.html,
      head: markFarmRenderedHead(rendered.head || ""),
      shellHtml: rendered.html,
      streamErrors,
    };
  }
  const html = await ReactDOMServer.renderToString(element, getFarmRendererRenderOptions());
  return { html, head: "", shellHtml: html, streamErrors };
}

// React can fill several chunks with preloads before the layout's <html>. Read only until
// the shell is identifiable, then replay the original bytes, including split UTF-8 characters.
async function resolveFarmStreamedShell(stream, firstChunk, streamErrors) {
  // A root Suspense boundary can be ready without writing anything until its child resolves.
  if (!firstChunk) return { stream, shellHtml: "", streamErrors };
  const decoder = new TextDecoder();
  let shellHtml = decoder.decode(firstChunk, { stream: true });
  let pending = pendingFarmDocumentPrefix(shellHtml);
  if (pending === null) return { stream, shellHtml, streamErrors };

  const reader = stream.getReader();
  const prefix = [];
  try {
    // The stream still starts with firstChunk.
    prefix.push((await reader.read()).value);
    while (pending !== null) {
      const result = await reader.read();
      if (result.done) {
        shellHtml += decoder.decode();
        break;
      }
      prefix.push(result.value);
      const text = decoder.decode(result.value, { stream: true });
      shellHtml += text;
      pending = pendingFarmDocumentPrefix(pending + text);
    }
  } finally {
    reader.releaseLock();
  }
  const replay = stream.pipeThrough(new TransformStream({
    start(controller) {
      for (const chunk of prefix) controller.enqueue(chunk);
    },
  }));
  return { stream: replay, shellHtml, streamErrors };
}

// The not-found and error documents go out whole, with their status, so they never stream.
// renderToString renders a tree that does not suspend in one synchronous pass, but throws "A
// component suspended while responding to synchronous input" when a lazy component or a use()
// read suspends outside a Suspense boundary, and leaves a boundary that suspends inside one to
// the client (<!--$!-->). Such a document renders with the streaming renderer instead, which
// sends nothing until every boundary is done, so the output is the resolved markup without
// fallbacks or reveal scripts. A document that suspended once keeps that renderer for the rest
// of this server process, as a page route that suspends keeps streaming. As for pages, a
// response with a CSP nonce or a posted form state renders with the stream, which takes them.
// Renderers other than React wait for their own async content in renderToString.
const farmSuspendingDocuments = new Set();

async function renderFarmCompleteDocument(ReactDOMServer, element, documentKey) {
  if (!farmReactSyncRender || !canRenderFarmElementWhenAllReady(ReactDOMServer)) {
    return await ReactDOMServer.renderToString(element, getFarmRendererRenderOptions());
  }
  if (!farmSuspendingDocuments.has(documentKey) &&
      !_resolveCurrentCspNonce() &&
      farmFormState() === undefined) {
    let html;
    try {
      html = ReactDOMServer.renderToString(element, getFarmRendererRenderOptions());
    } catch {
      // A real render error fails the streaming render the same way.
    }
    if (typeof html === "string" && !html.includes("<!--$!-->")) return html;
    farmSuspendingDocuments.add(documentKey);
  }
  return await renderFarmElementWhenAllReady(ReactDOMServer, element);
}

function canRenderFarmElementWhenAllReady(ReactDOMServer) {
  return (farmRendererStreamingCapabilities.web &&
      typeof ReactDOMServer.renderToReadableStream === "function") ||
    (farmRendererStreamingCapabilities.node &&
      typeof ReactDOMServer.renderToPipeableStream === "function");
}

// With an errors array, collects every error, including the boundaries' that the client renders.
async function renderFarmElementWhenAllReady(ReactDOMServer, element, errors) {
  const onError = function(error) {
    errors?.push(error);
    // After the shell, a failed boundary is rendered by the client, as on a page.
    if (isFarmRedirectError(error) || isFarmNotFoundError(error)) return;
    console.error("[Farm SSR stream]", error);
  };
  // Completed boundaries larger than this would stream behind their fallback: keep them inline.
  const progressiveChunkSize = Number.MAX_SAFE_INTEGER;
  if (farmRendererStreamingCapabilities.web &&
      typeof ReactDOMServer.renderToReadableStream === "function") {
    const stream = await ReactDOMServer.renderToReadableStream(element, {
      nonce: _resolveCurrentCspNonce(),
      formState: farmFormState(),
      progressiveChunkSize,
      onError,
    });
    await stream.allReady;
    return await new Response(stream).text();
  }
  return await new Promise(function(resolve, reject) {
    const chunks = [];
    const decoder = new TextDecoder();
    const destination = {
      write(chunk) {
        chunks.push(typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }));
        return true;
      },
      flush() {},
      end() {
        chunks.push(decoder.decode());
        resolve(chunks.join(""));
      },
      on() {
        return destination;
      },
      destroy(error) {
        reject(error || new Error("React server render stream was destroyed"));
      },
    };
    const pipeableStream = ReactDOMServer.renderToPipeableStream(element, {
      nonce: _resolveCurrentCspNonce(),
      formState: farmFormState(),
      progressiveChunkSize,
      onAllReady() {
        try {
          pipeableStream.pipe(destination);
        } catch (error) {
          reject(error);
        }
      },
      onShellError: reject,
      onError,
    });
  });
}

// Most pages render without suspending. React's renderToString renders them in
// one synchronous pass with string output, about half the CPU of the streaming
// renderer, and the same markup, except that React 19's streaming renderer adds
// a doctype before an <html> root. A route uses it only after a streaming render
// of that route finished without suspending (remembering whether that render
// started with a doctype), so a page that suspends keeps streaming and renders
// once. If such a route suspends later (a Suspense boundary left to the
// client, marked <!--$!-->, or a throw), or needs a script of React's with a
// nonce, that request renders again through the streaming path and the route
// streams for the rest of this server process.
const farmSyncRenderRoutes = new Map();
const farmStreamingRenderRoutes = new Set();
const FARM_STREAMED_DOCTYPE = "<!DOCTYPE html>";
// A script as React writes its own ones: no attribute, or only the id it gives the first one.
const FARM_REACT_INLINE_SCRIPT = /<script(?: id="[^"]*")?>/;

function rememberFarmSyncRender(routeKey, streamedHtml) {
  if (!farmReactSyncRender || routeKey === undefined) return;
  if (!farmStreamingRenderRoutes.has(routeKey)) {
    farmSyncRenderRoutes.set(routeKey, streamedHtml.startsWith(FARM_STREAMED_DOCTYPE));
  }
}

function renderFarmElementSync(ReactDOMServer, element, routeKey) {
  if (!farmReactSyncRender) return undefined;
  // renderToString takes no form state: the page a useActionState form posted to streams.
  if (farmFormState() !== undefined) return undefined;
  const addsDoctype = routeKey === undefined ? undefined : farmSyncRenderRoutes.get(routeKey);
  if (addsDoctype === undefined) return undefined;
  if (typeof ReactDOMServer.renderToString !== "function") return undefined;
  let html;
  try {
    html = ReactDOMServer.renderToString(element, getFarmRendererRenderOptions());
  } catch {
    html = undefined;
  }
  if (
    typeof html !== "string" ||
    html.includes("<!--$!-->") ||
    // renderToString takes no nonce, so the scripts React adds itself (the form replay script of a
    // form with a function action) have none here, and a nonce policy would block them. The stream
    // gives them the nonce.
    (_resolveCurrentCspNonce() && FARM_REACT_INLINE_SCRIPT.test(html))
  ) {
    farmSyncRenderRoutes.delete(routeKey);
    farmStreamingRenderRoutes.add(routeKey);
    return undefined;
  }
  return addsDoctype && html.startsWith("<html") ? FARM_STREAMED_DOCTYPE + html : html;
}

// \`transformBody\` (createFarmStreamedModulePreloads) sees the content as text and may hold some back.
function createFarmDocumentStream(contentStream, prefix, suffix, onComplete, transformBody) {
  const encoder = new TextEncoder();
  const decoder = transformBody ? new TextDecoder() : null;
  const reader = contentStream.getReader();
  // The suffix renders after the handler returned, outside its async scope.
  const cspNonce = _resolveCurrentCspNonce();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(prefix));
    },
    async pull(controller) {
      try {
        for (;;) {
          const result = await reader.read();
          if (result.done) {
            const rest = decoder ? transformBody(decoder.decode(), true) : "";
            const tail = typeof suffix === "function"
              ? await _runWithFarmCspNonce(cspNonce, suffix)
              : suffix;
            controller.enqueue(encoder.encode(rest + tail));
            if (onComplete) onComplete();
            controller.close();
            return;
          }
          if (!decoder) {
            controller.enqueue(result.value);
            return;
          }
          const text = transformBody(decoder.decode(result.value, { stream: true }), false);
          if (text) {
            controller.enqueue(encoder.encode(text));
            return;
          }
        }
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

// Streams a layout's own <html> document. React's output is held until the opening <body>, so
// Farm's head assets go into the document's head (openDocument); the body then streams through.
// The closing </body></html> React writes with its shell is held back: Suspense content React
// streams later belongs inside the body, before Farm's footer (closeDocument) and the closing tags.
function createFarmFullDocumentStream(contentStream, openDocument, closeDocument, onComplete, transformBody) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = contentStream.getReader();
  // The footer renders after the handler returned, outside its async scope.
  const cspNonce = _resolveCurrentCspNonce();
  let opening = "";
  let opened = false;
  let rootOpened = false;
  let closing = false;
  return new ReadableStream({
    async pull(controller) {
      try {
        for (;;) {
          const result = await reader.read();
          let text = result.done ? decoder.decode() : decoder.decode(result.value, { stream: true });
          if (!opened) {
            opening += text;
            if (!result.done && !/<body\\b[^>]*>/i.test(opening)) continue;
            opened = true;
            text = opening;
            opening = "";
            const closeAt = text.search(/<\\/body>/i);
            const head = closeAt >= 0 ? text.slice(0, closeAt) : text;
            const rest = closeAt >= 0 ? text.slice(closeAt) : "";
            // ensureFarmDocumentRoot opens #root unless the layout's body already does.
            rootOpened = !/<body\\b[^>]*>\\s*<div\\b[^>]*\\sid=["']root["']/i.test(head);
            text = openDocument(head) + rest;
          } else if (transformBody) {
            // Content React streams after its </body>, such as resolved Suspense boundaries, too.
            text = transformBody(text, result.done);
          }
          if (!closing) {
            const closeAt = text.search(/<\\/body>/i);
            if (closeAt >= 0) {
              closing = true;
              // Drop the closing tags and Farm's wrapper divs around the document; keep what React
              // wrote after them.
              text = text.slice(0, closeAt) +
                text.slice(closeAt).replace(/^<\\/body>\\s*(?:<\\/html>)?(?:\\s*<\\/div>)*/i, "");
            }
          }
          if (result.done) {
            const footer = await _runWithFarmCspNonce(cspNonce, function() {
              return closeDocument(rootOpened);
            });
            controller.enqueue(encoder.encode(text + footer + "</body>\\n</html>"));
            if (onComplete) onComplete();
            controller.close();
            return;
          }
          if (text) {
            controller.enqueue(encoder.encode(text));
            return;
          }
        }
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

function stripFarmDocumentWrappers(markup) {
  return peelFarmDocumentPrefix(markup).inner;
}

// Farm's display:contents wrappers, and the head elements React 19 hoists in front of them
// (charset, viewport, preloads, titles, async scripts, precedence styles) when the layout's
// <html> is not the render root. The hoistable pattern is shared with the dev renderer.
function peelFarmDocumentPrefix(markup) {
  let inner = markup.replace(/^\\s+/, "");
  let hoisted = "";
  const layoutPatterns = [];
  const wrapper = /^<div\\b[^>]*style=["']display\\s*:\\s*contents;?\\s*["'][^>]*>/i;
  const hoistable = /${HOISTED_HEAD_ELEMENT.source}/i;
  while (inner.length > 0) {
    if (
      inner.startsWith("<html") ||
      inner.startsWith("<!DOCTYPE") ||
      inner.startsWith("<!doctype")
    ) {
      break;
    }
    const match = wrapper.exec(inner) || hoistable.exec(inner);
    if (!match) break;
    if (!/^<div/i.test(match[0])) hoisted += match[0];
    else {
      const pattern = /\\sdata-farm-layout-pattern="([^"]*)"/i.exec(match[0]);
      if (pattern) layoutPatterns.push(pattern[1]);
    }
    inner = inner.slice(match[0].length).replace(/^\\s+/, "");
  }
  return { inner: inner, hoisted: hoisted, layoutPatterns: layoutPatterns };
}

// The attribute that names the layouts around an app's <html>, by pattern with the params in it.
// The root layout alone needs none: it wraps every page.
function nameFarmDocumentLayouts(markup, layoutKeyOf, params) {
  const patterns = peelFarmDocumentPrefix(markup).layoutPatterns;
  if (patterns.every(function(pattern) { return pattern === "/"; })) return "";
  const keys = patterns.map(function(pattern) { return layoutKeyOf(pattern, params) || pattern; });
  return " data-farm-document-layouts='" +
    JSON.stringify(keys).replace(/&/g, "&amp;").replace(/'/g, "&#39;") + "'";
}

function restoreFarmHoistedHead(document, hoisted) {
  if (!hoisted) return document;
  if (/<head[\\s>]/i.test(document)) {
    return document.replace(/<head\\b[^>]*>/i, function(open) { return open + hoisted; });
  }
  return document.replace(/<html\\b[^>]*>/i, function(open) {
    return open + "<head>" + hoisted + "</head>";
  });
}

function opensFarmFullDocument(markup) {
  const inner = stripFarmDocumentWrappers(markup);
  return /^<!doctype/i.test(inner) || /^<html[\\s>]/i.test(inner);
}

// The head elements a component renders (<meta>, <title>, preloads), which React writes ahead of
// a render whose root is not <html>, split off for the document's head. A full document keeps
// them: its own head takes them. Matches the dev renderer's takeFarmHoistedHead.
function takeFarmHoistedHead(markup) {
  if (opensFarmFullDocument(markup)) return { head: "", body: markup };
  const hoistable = /${HOISTED_HEAD_ELEMENT.source}/i;
  let head = "";
  let body = markup;
  let match;
  while ((match = hoistable.exec(body.replace(/^\\s+/, "")))) {
    head += match[0];
    body = body.replace(/^\\s+/, "").slice(match[0].length);
  }
  return { head: head, body: body };
}

// A rendered page with the head elements React wrote first moved to its head field, for Farm's shell to
// put in the document's head. Drop just the hoisted bytes from the start of the stream.
function takeFarmRenderedHead(rendered) {
  if (rendered.head) return rendered;
  if (rendered.html !== undefined) {
    const split = takeFarmHoistedHead(rendered.html);
    if (!split.head) return rendered;
    return Object.assign({}, rendered, { html: split.body, shellHtml: split.body, head: split.head });
  }
  const shell = rendered.shellHtml || "";
  const split = takeFarmHoistedHead(shell);
  if (!split.head) return rendered;
  let left = new TextEncoder().encode(shell.slice(0, shell.length - split.body.length)).byteLength;
  const stream = rendered.stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      if (left > 0) {
        const dropped = Math.min(left, chunk.byteLength);
        left -= dropped;
        chunk = chunk.subarray(dropped);
        if (chunk.byteLength === 0) return;
      }
      controller.enqueue(chunk);
    },
  }));
  return Object.assign({}, rendered, { stream: stream, shellHtml: split.body, head: split.head });
}

function extractFarmFullDocument(markup) {
  const peeled = peelFarmDocumentPrefix(markup);
  const inner = peeled.inner;
  if (!/^<!doctype/i.test(inner) && !/^<html[\\s>]/i.test(inner)) return null;
  const hoisted = peeled.hoisted;
  const start = markup.length - inner.length;
  let closeIndex = markup.endsWith("</html>") ? markup.length - 7 : -1;
  if (closeIndex === -1) {
    const lower = markup.toLowerCase();
    closeIndex = lower.lastIndexOf("</html>");
    if (lower.length !== markup.length) {
      closeIndex = -1;
      const closing = /<\\/html>/gi;
      let match;
      while ((match = closing.exec(markup))) closeIndex = match.index;
    }
  }
  if (start < 0 || closeIndex < 0) return null;
  const closeEnd = closeIndex + "</html>".length;
  let document = markup.slice(start, closeEnd);
  // Farm's segment wrappers sit outside an app-authored <html>. When React
  // streams a suspended descendant, it closes those wrappers after </html>
  // and then emits the reveal payload. Keep that payload inside <body> instead
  // of discarding it with the wrapper suffix.
  const streamedTail = markup
    .slice(closeEnd)
    .replace(/^(?:\\s*<\\/div>)+/i, "")
    .trim();
  if (streamedTail) {
    document = document.replace(/<\\/body>/i, function() {
      return streamedTail + "</body>";
    });
  }
  return restoreFarmHoistedHead(document, hoisted);
}

function ensureFarmDocumentHead(markup) {
  const headOpenIdx = markup.indexOf("<head");
  if (headOpenIdx !== -1) {
    const ch = markup.charCodeAt(headOpenIdx + 5);
    if (ch === 62 || ch === 32 || ch === 9 || ch === 10 || ch === 13) return markup;
  }
  if (/<head[\\s>]/i.test(markup)) return markup;
  return markup.replace(/<html([^>]*)>/i, function(_match, attributes) {
    return "<html" + attributes + "><head></head>";
  });
}

function ensureFarmDocumentRoot(markup) {
  // Only a #root that opens the body is the container; page content can have id="root" too.
  let bodyTagEnd = -1;
  const bodyIdx = markup.indexOf("<body");
  if (bodyIdx !== -1) {
    const ch = markup.charCodeAt(bodyIdx + 5);
    if (ch === 62 || ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      bodyTagEnd = markup.indexOf(">", bodyIdx + 5);
    }
  }
  if (bodyTagEnd === -1) {
    const bodyMatch = /<body\\b[^>]*>/i.exec(markup);
    if (bodyMatch) bodyTagEnd = bodyMatch.index + bodyMatch[0].length - 1;
  }
  if (bodyTagEnd !== -1) {
    const preview = markup.slice(bodyTagEnd + 1, bodyTagEnd + 256);
    if (/^\\s*<div\\b[^>]*\\sid=["']root["']/i.test(preview)) return markup;
    const isInBodyRoot =
      /^\\s*<div\\b/.test(preview) &&
      preview.indexOf(">") === -1 &&
      /<body\\b[^>]*>\\s*<div\\b[^>]*\\sid=["']root["']/i.test(markup);
    if (isInBodyRoot) return markup;
    const bodyCloseIdx = markup.lastIndexOf("</body>");
    if (bodyCloseIdx > bodyTagEnd) {
      return (
        markup.slice(0, bodyTagEnd + 1) +
        '<div id="root">' +
        markup.slice(bodyTagEnd + 1, bodyCloseIdx) +
        "</div>" +
        markup.slice(bodyCloseIdx)
      );
    }
  }
  if (/<body\\b[^>]*>\\s*<div\\b[^>]*\\sid=["']root["']/i.test(markup)) return markup;
  return markup
    .replace(/<body\\b([^>]*)>/i, function(_match, attributes) {
      return "<body" + attributes + '><div id="root">';
    })
    .replace(/<\\/body>/i, function() { return "</div></body>"; });
}

function hasFarmDocumentIcon(markup) {
  const headEnd = markup.indexOf("</head>");
  const scope = headEnd !== -1 ? markup.slice(0, headEnd) : markup;
  if (scope.indexOf("icon") === -1 && scope.indexOf("ICON") === -1 && !/icon/i.test(scope)) {
    return false;
  }
  return /<link\\b[^>]*\\brel=["']?(?:shortcut )?icon\\b/i.test(scope);
}

function addFarmFallbackIcon(markup, hasFavicon) {
  if (hasFavicon || hasFarmDocumentIcon(markup)) return markup;
  const headEnd = markup.indexOf("</head>");
  if (headEnd !== -1) {
    return markup.slice(0, headEnd) + '  ' + farmFallbackIconLink + '\\n' + markup.slice(headEnd);
  }
  return markup.replace(/<\\/head>/i, function() { return '  ' + farmFallbackIconLink + '\\n</head>'; });
}

function createFarmErrorDocument(html, title, routePathname, page, pageProps) {
  const escapedTitle = escapeFarmHtmlAttribute(title || "Application Error");
  const fullDocument = extractFarmFullDocument(html);
  const hasFullDocument = fullDocument !== null;

  if (!hasFullDocument) {
    return '<!DOCTYPE html>\\n<html lang="en">\\n<head>\\n' +
      '  <meta charset="utf-8">\\n' +
      '  <meta name="viewport" content="width=device-width, initial-scale=1">\\n' +
      '  ' + farmFallbackIconLink + '\\n' +
      '  <title>' + escapedTitle + '</title>\\n' +
      '  ' + renderFarmStatusHead(html, page) + '\\n' +
      renderFarmRendererHydrationScript() + '\\n' +
      '</head>\\n<body>\\n' +
      '  <div id="root">' + html + '</div>\\n' +
      '  ' + renderFarmClientBootstrapScript(undefined, undefined, pageProps, routePathname, true) + '\\n' +
      '  ' + renderFarmClientEntryScript() + '\\n' +
      '</body>\\n</html>';
  }

  let fullHtml = ensureFarmDocumentRoot(ensureFarmDocumentHead(fullDocument));
  fullHtml = fullHtml
    .replace(/<head([^>]*)>/i, function(match, attrs) { return '<head' + attrs + '>\\n  ' + renderFarmStatusHead(fullDocument, page); })
    // Function replacements: dynamic markup may contain $-sequences ($&, $', $$)
    // that a string replacement would expand, corrupting the document.
    .replace(/<\\/head>/i, function() { return renderFarmRendererHydrationScript() + '\\n</head>'; })
    .replace(/<head([^>]*)>([\\s\\S]*?)<\\/head>/i, function(match, attrs, headContent) {
      return headContent.includes("<title")
        ? match
        : '<head' + attrs + '>' + headContent + '\\n  <title>' + escapedTitle + '</title>\\n</head>';
    })
    .replace(
      /<\\/body>/i,
      function() {
        return '  ' + renderFarmClientBootstrapScript(undefined, undefined, pageProps, routePathname, true) + '\\n' +
          '  ' + renderFarmClientEntryScript() + '\\n</body>';
      },
    );
  // The charset and viewport a layout's own document leaves out, as on a page and the
  // not-found page: without the viewport the error page lays out at desktop width on phones.
  fullHtml = ensureFarmDocumentMeta(fullHtml, renderViewportHead(undefined));
  return fullHtml.trim().startsWith("<!DOCTYPE")
    ? fullHtml
    : "<!DOCTYPE html>\\n" + fullHtml;
}

// The client stylesheet a document links, filled in from the client build once it has finished
// (see buildNitroUniversal): null for an app without CSS, whose empty stylesheet would still hold
// the first paint for a round trip. Parsed at runtime, so the bundler cannot fold the stand-in.
const farmClientStylesheetHref = (() => {
  try {
    return JSON.parse("${FARM_CLIENT_STYLESHEET_PLACEHOLDER}");
  } catch {
    return "${FARM_CLIENT_CSS_HREF_PLACEHOLDER}";
  }
})();

// The document's stylesheets: the entry's, then, when the build splits CSS by chunk, those of the
// modules its hydrating page (a module id, or the ids of its layouts and page) and its markup load. Islands with a deferred strategy count: their HTML shows before
// their module loads. Linked in the HTML, so it is styled before any script runs; a client
// navigation gets a module's stylesheets from Vite's preload helper, which skips those linked here.
function renderFarmClientStylesheet(markup, pageModule) {
  const tags = farmClientStylesheetHref
    ? '<link rel="stylesheet" href="' + farmClientStylesheetHref + '">'
    : "";
  const styles = farmClientModulePreloads && farmClientModulePreloads.styles;
  if (!styles) return tags;
  const listed = new Set();
  const indexes = [];
  const add = (list) => {
    for (const index of list || []) {
      if (listed.has(index)) continue;
      listed.add(index);
      indexes.push(index);
    }
  };
  const addModule = (moduleId) => {
    if (moduleId && Object.prototype.hasOwnProperty.call(styles, moduleId)) add(styles[moduleId]);
  };
  for (const moduleId of [].concat(pageModule || [])) addModule(moduleId);
  if (typeof markup === "string") {
    for (const match of markup.matchAll(FARM_CLIENT_MODULE_REFERENCE_PATTERN)) {
      addModule(match[1] || match[3]);
    }
  }
  return tags + indexes.map((index) =>
    '<link rel="stylesheet" href="/' + escapeFarmHtmlAttribute(farmClientModulePreloads.files[index]) + '">'
  ).join("");
}

// The client modules a page needs before it hydrates, filled in from the client
// build once it has finished (see buildNitroUniversal).
const farmClientModulePreloads = (() => {
  try {
    return JSON.parse("${FARM_CLIENT_MODULE_PRELOADS_PLACEHOLDER}");
  } catch {
    return null;
  }
})();
${generateFarmClientBootRoutesServerSource(
  `"${FARM_CLIENT_ROUTE_TABLE_PLACEHOLDER}"`,
  farmIslandsMode
    ? layoutRoutes.map((layout) => getFarmClientLayoutMatch(layout.pattern))
    : undefined,
  isReactRenderer(config.renderer)
    ? errorRoutes
        .filter((route) => statusPagePlans.get(route.modulePath)?.shouldHydrate)
        .map((route) => getFarmClientLayoutMatch(route.pattern))
    : [],
)}

// A tag depends only on its file index in this build. Cache it on first use, never by request URL.
const farmClientModulePreloadTags = [];
const farmClientEntryPreloadTags = farmClientModulePreloads
  ? farmClientModulePreloads.entry.map(renderFarmClientModulePreload).join("")
  : "";

// The client modules a document's markup loads: its islands' boundaries and the
// client references of its server tree. An island with a deferred strategy loads its
// module on its own trigger, so it is not preloaded.
const FARM_CLIENT_MODULE_REFERENCE_PATTERN = /<f-island src="([^"]+)"([^>]*)>|"r":"(\\/[^"]+)"/g;
// A server action reference in a document's markup: an action in an island's or a client
// component's props (islx's \`{"$":"a",...}\`), or a server form posting one (its \`$F_REF_\` field).
const FARM_ACTION_REFERENCE_PATTERN = /"\\$":"a"|name="\\$F_REF_/;
// A server tree in a document's markup: the payload a page or layout root rebuilds from, or the
// props of an island that got JSX.
const FARM_SERVER_TREE_PATTERN = /<script type="f\\/(?:tree"|props" for="[^"]*" tree)/;
// Keep the renderer for deferred or noncanonical boundaries, forms, unfinished Suspense
// content and docs widgets, even when none of them contribute a module to the manifest.
const FARM_POSSIBLE_HYDRATION = /<f-island\\b|<form\\b|<!--\\$[!?]-->|data-farm-docs-search-root|__FARM_DOCS_ADAPTER__/i;

// What the entry runs before its own code (Rolldown's runtime, and the chunk holding the entry's
// code when the entry chunk is a stub) loads at the entry script's priority. The other preloads
// are low, so they don't hold back the first paint's CSS and fonts.
function renderFarmClientModulePreload(index) {
  const entryCode = farmClientModulePreloads.entryCode;
  return farmClientModulePreloadTags[index] ??= '\\n  <link rel="modulepreload" href="/' +
    escapeFarmHtmlAttribute(farmClientModulePreloads.files[index]) +
    (entryCode && entryCode.includes(index) ? '">' : '" fetchpriority="low">');
}

// The manifest indexes of the modules a document's hydrating page (a module id, or the ids of its
// layouts and page) and its markup load, leaving out those already listed.
function collectFarmClientDocumentModules(markup, pageModule, listed) {
  const modules = farmClientModulePreloads.modules;
  const indexes = [];
  const visited = new Set();
  const add = (moduleId) => {
    if (!moduleId || !Object.prototype.hasOwnProperty.call(modules, moduleId)) return;
    const imports = modules[moduleId];
    if (visited.has(imports)) return;
    visited.add(imports);
    for (const index of imports) {
      if (listed.has(index)) continue;
      listed.add(index);
      indexes.push(index);
    }
  };
  if (Array.isArray(pageModule)) {
    for (let i = 0; i < pageModule.length; i++) add(pageModule[i]);
  } else if (pageModule) {
    add(pageModule);
  }
  if (typeof markup === "string") {
    for (const match of markup.matchAll(FARM_CLIENT_MODULE_REFERENCE_PATTERN)) {
      if (match[1] && FARM_DEFERRED_ISLAND_STRATEGY.test(match[2])) continue;
      add(match[1] || match[3]);
    }
  }
  return indexes;
}

// The manifest indexes of islands mode's action client, which handles a call's result (RFC 0013),
// for a document whose markup holds an action reference, leaving out those already listed. Its
// islands import it on their first call otherwise.
function collectFarmClientActionModules(markup, listed) {
  const actions = farmClientModulePreloads.actions;
  if (!actions || typeof markup !== "string" || !FARM_ACTION_REFERENCE_PATTERN.test(markup)) return [];
  return actions.filter((index) => !listed.has(index) && listed.add(index));
}

// The manifest indexes of islands mode's server trees (RFC 0013), for a document whose markup holds
// one, leaving out those already listed. The islands runtime imports them with the first otherwise.
function collectFarmClientServerTreeModules(markup, listed) {
  const trees = farmClientModulePreloads.serverTrees;
  if (!trees || typeof markup !== "string" || !FARM_SERVER_TREE_PATTERN.test(markup)) return [];
  return trees.filter((index) => !listed.has(index) && listed.add(index));
}

// The manifest already excludes the entry's static imports from each group. Cache the
// remaining indexes with their tags so page and island imports can skip exactly those files.
function farmPreloadBase(indexes) {
  return { indexes, tags: farmClientEntryPreloadTags + indexes.map(renderFarmClientModulePreload).join("") };
}
const farmEntryBase = farmPreloadBase([]);
const farmRendererBase = farmPreloadBase(farmClientModulePreloads?.renderer || []);
// A hydrating root loads the renderer too (RFCs 0010 and 0013). Their chunks can overlap.
const farmRootBase = farmClientModulePreloads?.root
  ? farmPreloadBase([...new Set(farmRendererBase.indexes.concat(farmClientModulePreloads.root))])
  : farmRendererBase;

// The entry can start for a client plugin alone. Save the renderer URLs for the first
// navigation that needs them, without fetching or running either module on a plain page.
const farmDeferredRendererAttribute = farmRendererBase.indexes.length && !(farmSecurityConfig.csp && farmSecurityConfig.csp.nonce)
  ? renderFarmPreloadAttribute("data-farm-renderer", farmRendererBase.indexes)
  : "";

function hasFarmClientPageModules(pageModule) {
  return Array.isArray(pageModule) ? pageModule.length > 0 : Boolean(pageModule);
}

function canDeferFarmRenderer(markup, pageModule, navigation, hydratesRoot) {
  return Boolean(farmDeferredRendererAttribute) && !navigation && !hydratesRoot &&
    !hasFarmClientPageModules(pageModule) &&
    typeof markup === "string" && !FARM_POSSIBLE_HYDRATION.test(markup) &&
    !markup.includes('"r":"/') && !FARM_ACTION_REFERENCE_PATTERN.test(markup) &&
    !FARM_SERVER_TREE_PATTERN.test(markup);
}

// \`listed\`, when given, collects the manifest indexes the document now lists, for the preloads of a
// streamed body (createFarmStreamedModulePreloads).
function renderFarmClientModulePreloads(markup, pageModule, navigation, hydratesRoot, deferRenderer, listed) {
  // A nonce policy blocks parser-inserted links without the nonce, and the
  // response filter manages nonces on script elements only, so CSP nonce mode
  // keeps the documents it had.
  if (!farmClientModulePreloads || (farmSecurityConfig.csp && farmSecurityConfig.csp.nonce)) return "";
  if (deferRenderer) return farmClientEntryPreloadTags;
  const hasPageModules = hasFarmClientPageModules(pageModule);
  const hasModuleRefs = typeof markup === "string" && /<f-island src="|"r":"\\//.test(markup);
  const hasMarkupRefs = hasModuleRefs ||
    (typeof markup === "string" &&
      ((farmClientModulePreloads.actions && FARM_ACTION_REFERENCE_PATTERN.test(markup)) ||
       (farmClientModulePreloads.serverTrees && FARM_SERVER_TREE_PATTERN.test(markup))));
  // A navigation omits both groups, so the page still needs any imports it shares with them.
  const base = navigation ? farmEntryBase : hydratesRoot ? farmRootBase : farmRendererBase;
  if (listed) for (const index of base.indexes) listed.add(index);
  if (!hasPageModules && !hasMarkupRefs) return base.tags;
  listed ??= new Set(base.indexes);
  const extraIndexes = collectFarmClientDocumentModules(hasModuleRefs ? markup : null, pageModule, listed);
  const actionIndexes = collectFarmClientActionModules(markup, listed);
  const treeIndexes = collectFarmClientServerTreeModules(markup, listed);
  if (extraIndexes.length === 0 && actionIndexes.length === 0 && treeIndexes.length === 0) {
    return base.tags;
  }
  let extra = "";
  for (let i = 0; i < extraIndexes.length; i++) extra += renderFarmClientModulePreload(extraIndexes[i]);
  for (let i = 0; i < actionIndexes.length; i++) extra += renderFarmClientModulePreload(actionIndexes[i]);
  for (let i = 0; i < treeIndexes.length; i++) extra += renderFarmClientModulePreload(treeIndexes[i]);
  return base.tags + extra;
}

// A streamed document's head goes out before its body, so its preloads leave out the islands,
// server trees and action references the body renders. This writes their chunks' links into the
// body once per document: \`listed\` holds what the document already lists. A link inside markup
// the client hydrates (an island's children, a slot's tree, a page that hydrates) is a node the
// renderer never rendered, and React only passes over extra links among a root's own children. So
// the links wait for the stream to come back to that level: the next streamed segment
// (\`<div hidden id="S:\`) or instruction script, which React writes after the shell, or the end.
// Text that ends inside a tag or a script waits for the rest, so a link never lands inside one;
// \`done\` writes what is left.
const FARM_STREAMED_REFERENCE_PATTERN = /<f-island\\b[^>]*>|<script\\b[^>]*>[\\s\\S]*?<\\/script>|<input\\b[^>]*>|<div hidden id="S:/gi;
const FARM_STREAMED_TOP_LEVEL_PATTERN = /^(?:<div hidden id="S:|<script>(?:\\$R|requestAnimationFrame\\())/;
function createFarmStreamedModulePreloads(listed) {
  let held = "";
  let pending = "";
  return function(text, done) {
    text = held + text;
    held = "";
    if (!done) {
      let end = text.length;
      const tag = text.lastIndexOf("<");
      if (tag > text.lastIndexOf(">")) end = tag;
      const script = text.lastIndexOf("<script", end - 1);
      if (script !== -1 && text.indexOf("</script>", script) === -1) end = script;
      held = text.slice(end);
      text = text.slice(0, end);
    }
    let out = "";
    let from = 0;
    for (const match of text.matchAll(FARM_STREAMED_REFERENCE_PATTERN)) {
      const element = match[0];
      if (pending && FARM_STREAMED_TOP_LEVEL_PATTERN.test(element)) {
        out += text.slice(from, match.index) + pending;
        pending = "";
        from = match.index;
        continue;
      }
      const indexes = collectFarmClientDocumentModules(element, null, listed).concat(
        collectFarmClientActionModules(element, listed),
        collectFarmClientServerTreeModules(element, listed),
      );
      for (let i = 0; i < indexes.length; i++) pending += renderFarmClientModulePreload(indexes[i]);
    }
    out += text.slice(from);
    if (done && pending) {
      const body = out.lastIndexOf("</body>");
      out = body === -1 ? out + pending : out.slice(0, body) + pending + out.slice(body);
      pending = "";
    }
    return out;
  };
}

function renderFarmPreloadAttribute(name, indexes) {
  if (indexes.length === 0) return "";
  return " " + name + '="' + escapeFarmHtmlAttribute(
    indexes.map(function(index) { return farmClientModulePreloads.files[index]; }).join(" ")
  ) + '"';
}

// What a boot document's runtime fetches as it starts, for the boot to request with it rather
// than each a round trip after the file that imports it: the entry's static imports, the router
// and route table a link's intent loads, the renderer the entry renders and hydrates with (RFC
// 0010), and the modules the root hydrates with. A root that
// waits for its time hydrates once the runtime runs, so its modules come with the entry's; one
// that waits for a click hydrates on an interaction in it, and the boot fetches them then. The
// boot adds the links itself with the script's nonce, so CSP nonce mode keeps them.
function renderFarmClientBootPreloads(markup, pageModule, root, rootStrategy, navigation) {
  if (!farmClientModulePreloads) return "";
  const entry = farmClientModulePreloads.entry;
  // The root hydrates with the code that hydrates roots (RFC 0013) and its page's modules.
  const rootModules = root
    ? (farmClientModulePreloads.root || []).concat(
        collectFarmClientDocumentModules(
          markup,
          pageModule,
          new Set(entry.concat(farmClientModulePreloads.root || [])),
        ),
      )
    : [];
  const waitsForClick = rootStrategy === "interaction";
  // A call needs a hydrated island, so the action client comes with the renderer, as do the server
  // trees a root rebuilds.
  const listed = new Set(entry.concat(rootModules));
  const renderer = navigation
    ? []
    : (farmClientModulePreloads.renderer || []).concat(
        collectFarmClientActionModules(markup, listed),
        collectFarmClientServerTreeModules(markup, listed),
      );
  return renderFarmPreloadAttribute("data-farm-preload", waitsForClick ? entry : entry.concat(rootModules)) +
    renderFarmPreloadAttribute("data-farm-preload-router", farmClientModulePreloads.router || []) +
    renderFarmPreloadAttribute("data-farm-preload-renderer", renderer) +
    (waitsForClick ? renderFarmPreloadAttribute("data-farm-preload-root", rootModules) : "");
}

function appendFarmVaryHeader(headers, value) {
  const existing = headers.get("Vary");
  const values = new Set(
    (existing ? existing.split(",") : []).map(function(entry) { return entry.trim(); }).filter(Boolean)
  );
  values.add(value);
  headers.set("Vary", Array.from(values).join(", "));
}

${
  hasI18nRuntime
    ? `// The origin hreflang alternates resolve against when the route sets no
// metadataBase. Forwarded authority counts only under server.trustProxy, the
// same rule the development server applies.
function resolveFarmI18nAlternateOrigin(request) {
  return resolveFarmWebRequestOrigin(request, {
    trustProxy: farmServerConfig.trustProxy === true,
  });
}

function renderFarmI18nAlternateLinks(requestPath, snapshot, request, metadata) {
  if (!snapshot || snapshot.routing === "none") return "";
  const url = new URL(requestPath, "http://farm.local");
  const routePathname = stripFarmLocaleFromPathname(url.pathname, snapshot);
  return renderFarmLocaleAlternateLinks(routePathname, snapshot, {
    metadataBase: metadata ? metadata.metadataBase : undefined,
    origin: request ? resolveFarmI18nAlternateOrigin(request) : undefined,
    languages: metadata && metadata.alternates ? metadata.alternates.languages : undefined,
  });
}

function applyFarmI18nDocument(html, requestPath, snapshot, request, metadata) {
  if (!snapshot) return html;
  const locale = escapeFarmHtmlAttribute(snapshot.locale);
  const direction = escapeFarmHtmlAttribute(snapshot.direction);
  let nextHtml = html.replace(/<html([^>]*)>/i, function(_match, attributes) {
    const cleaned = attributes.replace(
      /\\s+(?:lang|dir)=(?:"[^"]*"|'[^']*'|[^\\s>]+)/gi,
      ""
    );
    return '<html' + cleaned + ' lang="' + locale + '" dir="' + direction + '">';
  });
  const runtimeMarkup =
    renderFarmI18nAlternateLinks(requestPath, snapshot, request, metadata) +
    stampFarmCspNonce('<script>window.__FARM_I18N__ = ' + serializeFarmInlineValue(snapshot) + ';</script>');
  nextHtml = nextHtml.replace(/<head([^>]*)>/i, function(_match, attributes) {
    // Function replacement: runtimeMarkup may contain $-sequences ($&, $', $$).
    return '<head' + attributes + '>' + runtimeMarkup;
  });
  return nextHtml;
}

function appendFarmVary(headers, value) {
  return appendFarmVaryHeader(headers, value);
}

function applyFarmI18nResponse(response, resolution) {
  if (!farmI18nRuntime || !resolution) return response;
  const headers = new Headers(response.headers);
  if (resolution.persist) {
    headers.append("Set-Cookie", createFarmLocaleCookie(resolution.locale, farmI18nConfig));
  }
  const varyHeaders = getFarmLocaleVaryHeaders(farmI18nConfig, resolution);
  for (const header of varyHeaders) appendFarmVaryHeader(headers, header);
  if (varyHeaders.length > 0) {
    headers.set("Cache-Control", "private, no-store");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}`
    : `function applyFarmI18nDocument(html) {
  return html;
}

function applyFarmI18nResponse(response) {
  return response;
}`
}

// Credentials or a visitor's cookie; the deployment cookie, and a lone valid locale cookie when
// the URL names the locale, keep shared caching. The RSC server decides with the same helper.
function hasPrivateFarmRequestHeaders(request, farmLocaleResolution) {
  return _hasPrivateFarmRequestHeaders(
    request,
    farmI18nRuntime && farmLocaleResolution?.source === "url"
      ? { name: farmI18nConfig.cookie.name, locales: farmI18nConfig.locales }
      : undefined,
  );
}

// A docs response a guard let this visitor read is theirs, as for pages: one for a
// request with credentials, or with middleware request data, never fills a shared cache.
// Middleware headers cannot do this, since they never replace a response's own.
function withFarmDocsRequestCache(response, request, farmLocaleResolution, middlewareData, middlewareContext) {
  if (
    !hasPrivateFarmRequestHeaders(request, farmLocaleResolution) &&
    !middlewareData?.size &&
    !middlewareContext?.size
  ) {
    return response;
  }
  return farmPreloadHeadersResponse(response, (headers) => {
    headers.set("Cache-Control", "private, no-store");
  });
}

${generateRuntimePathMatcherSource()}

// The boundary files for a page path, nearest first. Page shells pass their loading files.
function getMatchingErrorBoundaries(pathname, boundaries = errorRoutes) {
  const pathSegments = splitRuntimePath(pathname);
  const matches = [];
  let directory;

  for (const errorRoute of boundaries) {
    const patternDepth = splitRuntimePath(errorRoute.pattern).length;
    if (patternDepth > pathSegments.length) continue;
    const candidatePath = patternDepth === 0
      ? "/"
      : "/" + pathSegments.slice(0, patternDepth).join("/");
    const params = matchRuntimePathPattern(errorRoute.pattern, candidatePath);
    if (params === null) continue;
    if (errorRoute.scope) {
      if (directory === undefined) directory = getMatchedPageDirectory(pathname);
      if (!isInFarmRouteFolderScope(directory, errorRoute.scope)) continue;
    }

    const directoryDepth = errorRoute.directoryDepth ?? patternDepth;
    matches.push({ route: errorRoute, params, depth: patternDepth, directoryDepth });
  }

  return matches.sort((a, b) => b.depth - a.depth || b.directoryDepth - a.directoryDepth);
}

function getMatchingMetadataImage(pathname, kind) {
  const pathSegments = splitRuntimePath(pathname);
  let bestMatch = null;

  for (const image of metadataImageRoutes) {
    if (image.kind !== kind) continue;
    const patternDepth = splitRuntimePath(image.pattern).length;
    if (patternDepth > pathSegments.length) continue;

    const pagePath = patternDepth === 0
      ? "/"
      : "/" + pathSegments.slice(0, patternDepth).join("/");
    const params = matchRuntimePathPattern(image.pattern, pagePath);
    if (params === null) continue;

    if (!bestMatch || patternDepth > bestMatch.depth) {
      bestMatch = { image, params, pagePath, depth: patternDepth };
    }
  }

  return bestMatch;
}

function matchMetadataImageRequest(pathname) {
  const normalizedPath = normalizeRuntimePath(pathname);
  let kind;
  let fileName;

  if (normalizedPath === "/opengraph-image" || normalizedPath.endsWith("/opengraph-image")) {
    kind = "opengraph";
    fileName = "opengraph-image";
  } else if (normalizedPath === "/twitter-image" || normalizedPath.endsWith("/twitter-image")) {
    kind = "twitter";
    fileName = "twitter-image";
  } else {
    return null;
  }

  const pagePath = normalizedPath.slice(0, -fileName.length - 1) || "/";
  for (const image of metadataImageRoutes) {
    if (image.kind !== kind) continue;
    const params = matchRuntimePathPattern(image.pattern, pagePath);
    if (params !== null) return { image, params, pagePath };
  }

  return null;
}

function createMetadataImageReference(match, locale) {
  const image = match.image;
  const metadata = image.sourceType === "static" ? image.staticInfo : image.module;
  const basePath = match.pagePath === "/" ? "" : match.pagePath;
  const version = image.sourceType === "static" ? "?v=" + image.staticInfo.hash : "";
  const href = basePath + "/" + image.fileName + version;
  const localizedHref = ${
    hasI18nRuntime ? "locale ? localizeFarmHref(href, locale, farmI18nConfig) : href" : "href"
  };

  return {
    kind: image.kind,
    href: applyFarmBasePath(localizedHref),
    width: metadata?.width ?? metadata?.size?.width,
    height: metadata?.height ?? metadata?.size?.height,
    alt: metadata?.alt,
    contentType: metadata?.contentType,
  };
}

function decodeFarmBase64(data) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function handleMetadataImageRequest(request, match) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const image = match.image;
  if (image.sourceType === "static") {
    const etag = '"' + image.staticInfo.hash + '"';
    const isVersioned = url.searchParams.get("v") === image.staticInfo.hash;
    const headers = new Headers({
      "Content-Type": image.staticInfo.contentType,
      "Content-Length": String(image.staticInfo.byteLength),
      "Cache-Control": isVersioned
        ? "public, max-age=31536000, immutable"
        : "public, max-age=0, must-revalidate",
      "ETag": etag,
      "X-Content-Type-Options": "nosniff",
    });

    if (matchesFarmIfNoneMatch(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }

    if (!image.bytes) image.bytes = decodeFarmBase64(image.data);
    return new Response(method === "HEAD" ? null : image.bytes, { status: 200, headers });
  }

  try {
    const imageModule = image.module;
    if (!imageModule?.default) {
      throw new Error("Metadata image module does not export a default component or handler");
    }

    const searchParams = searchParamsToObject(url.searchParams);
    const props = {
      params: match.params,
      searchParams: createFarmSearchParams(searchParams),
      path: match.pagePath,
    };

    ${
      hasGeneratedMetadataImages
        ? `const value = await resolveFarmMetadataImageValue(imageModule, props${
            isReactRenderer(config.renderer)
              ? ""
              : ", {\n      renderer: ReactDOMServer,\n      component: image.component === true,\n    }"
          });
    return createFarmMetadataImageResponse(value, imageModule, {
      method,
      ifNoneMatch: request.headers.get("if-none-match"),${
        isReactRenderer(config.renderer) ? "" : "\n      renderer: ReactDOMServer,"
      }
    });`
        : 'throw new Error("Generated metadata image runtime is unavailable");'
    }
  } catch (error) {
    console.error("Metadata image render failed:", error);
    return new Response("Internal Server Error", {
      status: 500,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

function matchApplicationMetadataRouteRequest(pathname) {
  const normalizedPath = normalizeRuntimePath(pathname);
  for (const metadata of applicationMetadataRoutes) {
    const suffix = "/" + metadata.outputName;
    if (normalizedPath !== suffix && !normalizedPath.endsWith(suffix)) continue;
    const routePath = normalizedPath.slice(0, -suffix.length) || "/";
    const params = matchRuntimePathPattern(metadata.pattern, routePath);
    if (params !== null) return { metadata, params, routePath };
  }
  return null;
}

function getMatchingApplicationMetadataRoute(pathname, kind) {
  const normalizedPath = normalizeRuntimePath(pathname);
  const pathSegments = splitRuntimePath(normalizedPath);
  let bestMatch = null;

  for (const metadata of applicationMetadataRoutes) {
    if (metadata.kind !== kind) continue;
    const patternDepth = splitRuntimePath(metadata.pattern).length;
    if (patternDepth > pathSegments.length) continue;
    const routePath = patternDepth === 0
      ? "/"
      : "/" + pathSegments.slice(0, patternDepth).join("/");
    const params = matchRuntimePathPattern(metadata.pattern, routePath);
    if (params === null) continue;
    if (!bestMatch || patternDepth > bestMatch.depth) {
      bestMatch = { metadata, params, routePath, depth: patternDepth };
    }
  }

  return bestMatch;
}

function createApplicationMetadataHref(match, locale) {
  const basePath = match.routePath === "/" ? "" : match.routePath;
  const href = basePath + "/" + match.metadata.outputName;
  const localizedHref = ${
    hasI18nRuntime ? "locale ? localizeFarmHref(href, locale, farmI18nConfig) : href" : "href"
  };
  return applyFarmBasePath(localizedHref);
}

${
  servesAgentRobotsTxt
    ? `// robots.txt from agent.crawlers, built the same way as in development.
function createFarmAgentRobotsResponse(request) {
  const rootLayout = layoutRoutes.find((layout) => layout.pattern === "/");
  return createFarmMetadataRouteResponse(
    "robots",
    createFarmAgentRobots({
      crawlers: farmAgentCrawlers,
      sitemapPath: ${
        servesAgentSitemap ||
        applicationMetadataRoutes.some(
          (metadata) => metadata.kind === "sitemap" && metadata.pattern === "/",
        )
          ? JSON.stringify("/sitemap.xml")
          : "undefined"
      },
      metadataBase: rootLayout && rootLayout.module && rootLayout.module.metadata
        ? rootLayout.module.metadata.metadataBase
        : undefined,
      basePath: ${JSON.stringify(config.basePath)},
    }),
    {},
    { method: request.method },
  );
}
`
    : ""
}
// Static pages a path-specific guard covers (non-root middleware.ts, a config or
// integration middleware matcher naming the path), decided at build time.
// sitemap.xml, llms.txt and the default MCP server never list them, nor a page behind
// a route guard, nor one that renders noindex through its own robots or, without one,
// its nearest layout's.
${
  hasAgentListedPages
    ? `const farmAgentGuardedPages = new Set(${JSON.stringify(
        pageRoutes
          .map((route) => route.pattern)
          .filter(
            (pattern) =>
              !pattern.includes("[") &&
              farmPathGuardCoversPage(
                {
                  config: { middleware: config.middleware, integrations: config.integrations },
                  middlewareRoutes,
                },
                pattern,
              ),
          ),
      )});
function getFarmAgentListedPageRoutes() {
  return pageRoutes.filter(
    (route) =>
      !route.pattern.includes("[") &&
      !farmAgentGuardedPages.has(route.pattern) &&
      !(route.module && route.module.__farmRouteGuard) &&
      !isFarmPageNoIndex(
        route.module && route.module.metadata,
        getApplicableLayouts(route.pattern, route.directory || route.pattern).map(
          (layout) => layout.module && layout.module.metadata,
        ),
      ),
  );
}`
    : ""
}
${
  servesAgentSitemap
    ? `// sitemap.xml from agent.sitemap, built the same way as in development. Each page's
// lastmod is its file's modification time, read at build time.
const farmAgentSitemapConfig = ${JSON.stringify(config.agent.sitemap)};
const farmAgentSitemapLastModified = ${JSON.stringify(readFarmPageLastModified(pageRoutes))};
function createFarmAgentSitemapResponse(request) {
  const rootLayout = layoutRoutes.find((layout) => layout.pattern === "/");
  return createFarmMetadataRouteResponse(
    "sitemap",
    createFarmDefaultSitemap(
      getFarmAgentListedPageRoutes().map((route) => ({
        pattern: route.pattern,
        module: route.module,
        lastModified: farmAgentSitemapLastModified[route.pattern],
      })),
      {
        origin: new URL(request.url).origin,
        config: farmAgentSitemapConfig,
        metadataBase: rootLayout && rootLayout.module && rootLayout.module.metadata
          ? rootLayout.module.metadata.metadataBase
          : undefined,
        basePath: ${JSON.stringify(config.basePath)},${config.trailingSlash ? "\n        trailingSlash: true," : ""}${config.i18n.enabled ? "\n        i18n: farmI18nConfig," : ""}
      },
    ),
    {},
    { method: request.method },
  );
}
`
    : ""
}
${
  servesDefaultMCP
    ? (() => {
        const defaultMCPSkills = loadFarmPublicAgentSkillsSync(config.root);
        return `// agent.mcp: the default read-only MCP server at /mcp, as in development. It steps
// aside for a page route that answers /mcp and for any MCP server published or
// registered at runtime, such as the docs engine's.
const farmDefaultMCPServer = ${JSON.stringify(
          createFarmDefaultMCPServer(readFarmAppPackageIdentity(config.root), FARM_VERSION),
        )};${
          defaultMCPSkills.length > 0
            ? `\nconst farmDefaultMCPSkills = ${JSON.stringify(defaultMCPSkills)};`
            : ""
        }
let farmDefaultMCPRouteFree;
function getFarmDefaultMCPServer() {
  if (farmDefaultMCPRouteFree === undefined) {
    farmDefaultMCPRouteFree = !matchPageRoute(${JSON.stringify(FARM_DEFAULT_MCP_PATH)});
  }
  return farmDefaultMCPRouteFree ? resolveFarmDefaultMCPServer(farmDefaultMCPServer) : undefined;
}
async function handleFarmDefaultMCP(request) {
  const origin = new URL(request.url).origin;
  // Pages are linked on metadataBase, as sitemap.xml and llms.txt link them.
  const metadataBase = getFarmRootMetadataBase();
  return handleFarmDefaultMCPRequest(request, {
    server: getFarmDefaultMCPServer(),
    basePath: ${JSON.stringify(config.basePath)},
    i18n: farmI18nConfig,
    metadataBase,
    // Each page at the URL it answers at, as in development and as the sitemap lists it.
    listPages: () =>
      collectFarmDefaultMCPPages(
        getFarmAgentListedPageRoutes().map((route) => ({ pattern: route.pattern, module: route.module })),
        {
          origin,
          metadataBase,
          basePath: ${JSON.stringify(config.basePath)},
          markdown: farmMarkdownConfig,${config.trailingSlash ? "\n          trailingSlash: true," : ""}
          i18n: farmI18nConfig,
        },
      ),${defaultMCPSkills.length > 0 ? "\n    listSkills: () => farmDefaultMCPSkills," : ""}
    // A fresh request through this handler, so the caller's cookies never shape a page. It
    // reads the public URL, base path included, as llms-full.txt does: this handler sees
    // public paths, and with i18n a mirror path without the base path answers with a redirect.
    readMarkdown: farmDefaultMCPReadMarkdown,
  });
}
// \`fetch\` is this module's outer request entry: plugin runtime hooks run and the page
// gets its own request context, as for a direct request.
const farmDefaultMCPReadMarkdown = createFarmLlmsMarkdownReader((page) => fetch(page));
`;
      })()
    : ""
}
${
  hasLlmsTxtRuntime
    ? `// The origin llms.txt, llms-full.txt and list_pages link to: the root layout's metadataBase,
// else the request's origin, as for the sitemap and in development.
function getFarmAgentOrigin(request) {
  return resolveFarmAgentOrigin(getFarmRootMetadataBase(), new URL(request.url).origin);
}
function getFarmRootMetadataBase() {
  const rootLayout = layoutRoutes.find((layout) => layout.pattern === "/");
  return rootLayout && rootLayout.module && rootLayout.module.metadata
    ? rootLayout.module.metadata.metadataBase
    : undefined;
}

// Static pages and root metadata for llms.txt, built the same way as in development.
function createFarmLlmsTxtContext(request, full) {
  const origin = getFarmAgentOrigin(request);
  const pages = collectFarmLlmsTxtPages(
    getFarmAgentListedPageRoutes().map((route) => ({ pattern: route.pattern, metadata: route.module && route.module.metadata })),
    {
      origin,
      markdown: farmMarkdownConfig,
      include: farmLlmsTxtConfig.include,
      exclude: farmLlmsTxtConfig.exclude,${config.trailingSlash ? "\n      trailingSlash: true," : ""}${config.i18n.enabled ? "\n      i18n: farmI18nConfig," : ""}
    },
  );
  const rootLayout = layoutRoutes.find((layout) => layout.pattern === "/");
  return {
    pages,
    defaults: createFarmDefaultLlmsTxt({
      origin,
      pages,
      config: farmLlmsTxtConfig,
      rootMetadata: rootLayout && rootLayout.module && rootLayout.module.metadata,
      ${
        servesAiCatalog
          ? `mcp: listFarmMCPLlmsTxtLinks(origin, {
        basePath: ${JSON.stringify(config.basePath)},
        apiServerBasePath: farmLocalAPIBasePath,${servesDefaultMCP ? "\n        defaultMCP: getFarmDefaultMCPServer," : ""}
      }),`
          : ""
      }
    }),
    // llms-full.txt reads each page's .md mirror through this module's outer
    // request entry, so plugin runtime hooks run and each read has a fresh request
    // context: the caller's cookies never shape its content. HEAD discards the
    // body, so it reads nothing.
    ...(full
      ? {
          markdown: request.method.toUpperCase() === "HEAD"
            ? async () => null
            : readFarmLlmsMarkdownFrom(
                new URL(request.url).origin,
                origin,
                createFarmLlmsMarkdownReader((page) => fetch(page)),
              ),
        }
      : {}),
  };
}
`
    : ""
}
${
  hasApplicationMetadataRoutes
    ? `async function handleApplicationMetadataRouteRequest(request, match) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  try {
    const routeModule = match.metadata.module;
    if (routeModule?.default === undefined) {
      throw new Error("Metadata route module does not export a default value or handler");
    }
    const isLlmsFull = match.metadata.kind === "llms-full";
    const llmsContext = match.metadata.kind === "llms" || isLlmsFull
      ? createFarmLlmsTxtContext(request, isLlmsFull)
      : {};
    const value = typeof routeModule.default === "function"
      ? await routeModule.default({
          request,
          params: match.params,
          searchParams: url.searchParams,
          path: match.routePath,
          ...llmsContext,
        })
      : routeModule.default;
    const body = isLlmsFull && !(value instanceof Response)
      ? await renderFarmLlmsFullTxt(value, { origin: getFarmAgentOrigin(request), readMarkdown: llmsContext.markdown })
      : value;
    return createFarmMetadataRouteResponse(match.metadata.kind, body, routeModule, { method, request });
  } catch (error) {
    console.error("Metadata route render failed:", error);
    return new Response("Internal Server Error", {
      status: 500,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}`
    : ""
}

${generateRedirectInterpolationSource()}

${generateConfiguredRouteMatchersSource(hasI18nRuntime)}

// The URL the browser asked for, for a request a configured rewrite replaced.
const farmRequestedUrls = new WeakMap();

function createRewrittenRequest(request, destination) {
  const sourceUrl = new URL(request.url);
  const destinationUrl = new URL(destination, sourceUrl);
  if (!destinationUrl.search && sourceUrl.search) {
    destinationUrl.search = sourceUrl.search;
  }
  const rewritten = new Request(destinationUrl, request._request || request);
  farmRequestedUrls.set(rewritten, farmRequestedUrls.get(request) || request.url);
  return rewritten;
}

${generateConfiguredResponseHeadersRuntimeSource()}

// App middleware files bundled at build time (sorted by depth, root first)
const fileMiddlewareModules = [${middlewareRegistrations.join(",")}
];
${
  edgeMiddlewareFilePaths.length > 0
    ? `
// \`runtime: "edge"\` middleware runs as Vercel routing middleware in front of the pages the build
// prerendered for it, so the build's own requests for those pages skip it. A page any other
// middleware guards is never prerendered. Read once: Nitro's prerender worker sets the variable.
const farmEdgeMiddlewareFiles = new Set(${JSON.stringify(edgeMiddlewareFilePaths)});
const farmPrerendering =
  typeof process !== "undefined" && process.env?.${FARM_PRERENDER_ENV} === "1";
`
    : ""
}
const farmMiddlewareRunner = ${
    hasMiddlewareRuntime
      ? `createProductionMiddlewareRunner({
  config: farmMiddlewareConfig,
  modules: ${edgeMiddlewareFilePaths.length > 0 ? "farmPrerendering ? fileMiddlewareModules.filter((entry) => !farmEdgeMiddlewareFiles.has(entry.filePath)) : fileMiddlewareModules" : "fileMiddlewareModules"},
  i18n: farmI18nConfig,
  server: farmServerConfig,
  apiBasePath: farmLocalAPIBasePath,
})`
      : "null"
  };

${apiHandlerCode}

${generateIntegrationRequestRuntimeSource({ hasServerRuntimeIntegrations })}

/**
 * Match URL to page route pattern
 */
function matchPageRoute(pathname) {
  const exactRoute = exactPageRoutes.get(normalizeRuntimePath(pathname));
  if (exactRoute) return { route: exactRoute, params: {} };

  const escaped = pathname.includes("%");
  if (!escaped && patternPageRouteCount === 0) return null;
  // The page manifest is immutable. Reuse its pattern parts and decode this
  // request once, while each match retains its own params and backtracking state.
  const pathnameSegments = splitRuntimePath(pathname).map(decodeRouteSegment);
  if (escaped) {
    const decodedRoute = matchDecodedExactPageRoute(pathnameSegments);
    if (decodedRoute) return { route: decodedRoute, params: {} };
    if (patternPageRouteCount === 0) return null;
  }
  // Merge the two ordered lists in place of allocating a candidate list per request.
  const indexed = pageRoutesByFirstSegment.get(pathnameSegments[0]);
  const count = indexed ? indexed.length : 0;
  let i = 0, j = 0;
  while (i < count || j < fallbackPageRoutes.length) {
    const { route, segments, prepared } = i < count &&
      (j === fallbackPageRoutes.length || indexed[i].order < fallbackPageRoutes[j].order)
      ? indexed[i++] : fallbackPageRoutes[j++];
    const params = prepared
      ? matchPreparedRuntimePageSegments(prepared, pathnameSegments)
      : matchRuntimePathSegments(segments, pathnameSegments);
    if (params !== null) return { route, params };
  }
  return null;
}

function matchesRoutePrefix(pathname, pattern) {
  return pattern === "/" ||
    isFarmRouteActive(pattern, normalizeRuntimePath(pathname), { exact: false });
}

function routeSlotSpecificity(slot) {
  return slot.pattern.split("/").reduce(function(score, segment) {
    if (!segment) return score;
    // Optional catch-alls rank below their parent path (mirrors routeSpecificity).
    if (segment.startsWith("[[...")) return score - 1;
    if (segment.startsWith("[...")) return score + 2;
    if (segment.startsWith("[")) return score + 3;
    return score + 10;
  }, 0);
}

function matchRouteSlots(pathname, interceptFrom) {
  const groups = new Map();${
    sharedSlotOwners.size > 0
      ? `
  // Incoming-owner results belong only to this request. Interception checks
  // still use their own background pathname and the complete prefix matcher.
  const ownerMatches = new Map();
  function matchesSlotOwner(pattern) {
    if (!sharedRouteSlotOwners.has(pattern)) return matchesRoutePrefix(pathname, pattern);
    let matched = ownerMatches.get(pattern);
    if (matched === undefined) {
      matched = matchesRoutePrefix(pathname, pattern);
      ownerMatches.set(pattern, matched);
    }
    return matched;
  }`
      : ""
  }
  const normalizedFrom =
    typeof interceptFrom === "string" && interceptFrom.startsWith("/")
      ? new URL(interceptFrom, "http://farm.local").pathname
      : null;
  for (const slot of routeSlots) {
    if (
      !${sharedSlotOwners.size > 0 ? "matchesSlotOwner(slot.ownerPattern)" : "matchesRoutePrefix(pathname, slot.ownerPattern)"} &&
      !(slot.interception && normalizedFrom && matchesRoutePrefix(normalizedFrom, slot.ownerPattern))
    ) {
      continue;
    }
    const key = slot.ownerPattern + ":" + slot.name;
    const entries = groups.get(key) || [];
    entries.push(slot);
    groups.set(key, entries);
  }

  const matches = [];
  // Leave empty, fallback-only and ineligible requests unparsed.
  let pathnameSegments;

  for (const entries of groups.values()) {
    const candidates = entries
      .filter(function(entry) { return !entry.fallback; })
      .filter(function(entry) {
        return !entry.interception ||
          (normalizedFrom && matchesRoutePrefix(normalizedFrom, entry.ownerPattern));
      })
      .map(function(entry) {
        const slot = preparedRouteSlots.get(entry);
        if (!pathnameSegments) pathnameSegments = splitRuntimePath(pathname).map(decodeRouteSegment);
        return {
          entry: entry,
          specificity: slot.specificity,
          params: slot.prepared
            ? matchPreparedRuntimePageSegments(slot.prepared, pathnameSegments)
            : matchRuntimePathSegments(slot.segments, pathnameSegments),
        };
      })
      .filter(function(candidate) { return candidate.params !== null; })
      .sort(function(left, right) {
        if (left.entry.interception !== right.entry.interception) {
          return left.entry.interception ? -1 : 1;
        }
        return right.specificity - left.specificity;
      });

    if (candidates[0]) {
      matches.push({ ...candidates[0].entry, params: candidates[0].params });
      continue;
    }

    const fallback = entries.find(function(entry) { return entry.fallback; });
    if (fallback) matches.push({ ...fallback, params: {} });
  }

  return matches.sort(function(left, right) {
    const ownerDepth =
      left.ownerPattern.split("/").filter(Boolean).length -
      right.ownerPattern.split("/").filter(Boolean).length;
    return ownerDepth || left.name.localeCompare(right.name);
  });
}

function hasLocalNonAPIRoute(request, pathname, routePathname) {
  if (
    farmOpenAPIReference &&
    normalizeRuntimePath(stripFarmBasePath(pathname)) === normalizeRuntimePath(farmOpenAPIReference.route)
  ) {
    return true;
  }
  if (matchLocalIntegrationRequest(request)) {
    return true;
  }
  if (
    matchPageRoute(routePathname) ||
    matchMetadataImageRequest(routePathname) ||
    matchApplicationMetadataRouteRequest(routePathname)
  ) {
    return true;
  }
  if (${imageRuntime === "none" ? "false" : `pathname === ${JSON.stringify(config.images.path)}`}) {
    return true;
  }
  ${
    config.docs?.enabled
      ? `const docsPath = normalizeRuntimePath(farmDocsResolvedConfig?.entry || "/docs");
  // The docs answer below the basePath; their API stays at /api/docs, as API routes do.
  const docsRoutePathname = stripFarmBasePath(pathname);
  if (
    isFarmDocsAPIRequest(pathname) ||
    docsPath === "/" ||
    docsRoutePathname === docsPath ||
    docsRoutePathname.startsWith(docsPath + "/")
  ) {
    return true;
  }`
      : ""
  }
  return false;
}

function getFarmPluginRequestOptions(request, url = new URL(request.url)) {
  const pathname = url.pathname;
  const routePathname = getFarmRoutePathname(pathname);
  const route = { pathname };
  if (
    farmOpenAPIReference &&
    normalizeRuntimePath(stripFarmBasePath(pathname)) === normalizeRuntimePath(farmOpenAPIReference.route)
  ) {
    return {
      kind: "docs",
      route: { ...route, pattern: normalizeRuntimePath(farmOpenAPIReference.route) },
    };
  }
  const isDocsAPIRequest = ${config.docs?.enabled ? "isFarmDocsAPIRequest(pathname)" : "false"};
  const integrationMatch = ${
    hasServerRuntimeIntegrations
      ? `matchIntegrationRoute(serverRuntimeIntegrations, {
    pathname,
    method: request.method,
  })`
      : "null"
  };

  if (integrationMatch) {
    return {
      kind: "integration",
      route: {
        ...route,
        pattern: integrationMatch.route.path,
        params: integrationMatch.params,
      },
    };
  }

  const docsPath = normalizeRuntimePath(farmDocsResolvedConfig?.entry || "/docs");
  if (
    isDocsAPIRequest ||
    (farmDocsHandler && (pathname === docsPath || pathname.startsWith(docsPath + "/")))
  ) {
    return { kind: "docs", route: { ...route, pattern: docsPath } };
  }

  const apiMatch = ${apiRoutes.length > 0 ? "matchBuiltAPIRoute(pathname)" : "null"};
  if (apiMatch) {
    return {
      kind: "api",
      route: { ...route, pattern: apiMatch.route.path, params: apiMatch.params },
    };
  }

  const metadataImageMatch = matchMetadataImageRequest(routePathname);
  if (metadataImageMatch) {
    return {
      kind: "asset",
      route: {
        ...route,
        pattern: metadataImageMatch.image.pattern,
        params: metadataImageMatch.params,
      },
    };
  }

  const applicationMetadataMatch = matchApplicationMetadataRouteRequest(routePathname);
  if (applicationMetadataMatch) {
    return {
      kind: "asset",
      route: {
        ...route,
        pattern: applicationMetadataMatch.metadata.pattern,
        params: applicationMetadataMatch.params,
      },
    };
  }

  const pageMatch = matchPageRoute(routePathname);
  if (pageMatch) {
    return {
      kind: "page",
      route: {
        ...route,
        pattern: pageMatch.route.pattern,
        params: pageMatch.params,
      },
    };
  }

  if (isFarmLocalAPIPathname(pathname)) {
    return { kind: "api", route };
  }

  if (request.method === "GET" || request.method === "HEAD") {
    return { kind: "page", route };
  }

  return { kind: "request", route };
}
${
  hasInfraAnalyticsRuntime
    ? `
// Farm Infra analytics reports a request by a route template, never its path. Built-in
// endpoints, Markdown mirrors, and docs pages have no app route pattern, so they are
// labeled here; route.pattern keeps meaning the matched app route for plugins.
const farmBuiltInRoutePaths = new Set(${JSON.stringify(
        listFarmBuiltInRoutePaths({
          agent: {
            ...config.agent,
            aiCatalog: servesAiCatalog,
            mcp: servesDefaultMCP,
            sitemap: { enabled: servesAgentSitemap },
            crawlers: { enabled: servesAgentRobotsTxt },
          },
          openapi: openAPIReference,
        }),
      )});
${
  config.docs?.enabled
    ? `const farmDocsRouteLabelInput = {
  path: normalizeRuntimePath(farmDocsResolvedConfig?.entry || "/docs"),
  apiPath: ${JSON.stringify(farmDocsPrecompiledManifest?.apiPath || "/api/docs")},${
    config.docs.roots?.length
      ? "\n  roots: farmDocsResolvedConfig.roots.map((farmDocsRoot) => farmDocsRoot.entry),"
      : ""
  }${
    farmDocsAnalyticsPages.length
      ? `\n  pages: new Set(${JSON.stringify(farmDocsAnalyticsPages)}),`
      : ""
  }
};
`
    : ""
}// The request's route payload, for a handler that learns what answered while it handles.
const farmRouteLabelSlot = Symbol("farm.route.label.slot");
function labelFarmRequestOptions(options) {
  if (options.kind === "asset" || options.kind === "api" || options.kind === "integration") {
    return options;
  }
  const pathname = options.route.pathname;
  const routePathname = getFarmRoutePathname(pathname);
  const mcpLabel = resolveFarmMCPRouteLabel(routePathname, farmLocalAPIBasePath);
  if (mcpLabel) {
    setFarmRouteLabel(options.route, mcpLabel);
    return options;
  }
  ${
    config.docs?.enabled
      ? `if (options.kind === "docs") {
    setFarmRouteLabel(options.route, resolveFarmDocsRouteLabel(routePathname, farmDocsRouteLabelInput));
    return options;
  }`
      : ""
  }
  ${
    config.md?.enabled || hasMarkdownPages
      ? `const markdownLabel = resolveFarmMarkdownRouteLabel(
    routePathname,
    (page) => matchPageRoute(page)?.route.pattern,
  );
  if (markdownLabel) {
    setFarmRouteLabel(options.route, markdownLabel);
    return options;
  }`
      : ""
  }
  if (options.route.pattern) return options;
  const builtInPath = normalizeRuntimePath(routePathname);
  if (farmBuiltInRoutePaths.has(builtInPath)) {
    setFarmRouteLabel(options.route, builtInPath);
  } else if (${imageRuntime === "none" ? "false" : `pathname === ${JSON.stringify(config.images.path)}`}) {
    setFarmRouteLabel(options.route, ${JSON.stringify(config.images.path)});
  }
  return options;
}
`
    : ""
}
/** The directory of the page a pathname selects, or null; groups and dynamic folders confine layouts to theirs. */
function getMatchedPageDirectory(pathname) {
  const match = matchPageRoute(pathname);
  return match ? match.route.directory || match.route.pattern : null;
}

/**
 * Get applicable layouts for a page path (from root to most specific). Pass the
 * selected page's directory when it is known, or null when no page applies.
 */
function getApplicableLayouts(pathname, directory) {
  const applicable = selectApplicableLayouts(pathname, directory);
  // buildSSRInMemory already emits these immutable descriptors in stable depth
  // order. Filtering preserves that order, including equal-depth ties.
  return applicable;
}

${
  config.docs?.enabled
    ? `async function wrapFarmDocsResponseWithLayouts(request, response) {
  if (request.method === "HEAD") return response;
  if (response.headers.get("x-farm-docs-adapter")) return response;

  const pathname = getFarmRoutePathname(new URL(request.url).pathname);
  const applicableLayouts = getApplicableLayouts(pathname);
  // Layouts with client components wrap the docs page: one that hydrates, or one whose client
  // components are islands of their own, as on an app page.
  if (!farmDocsLayoutsWrapPage(applicableLayouts)) return response;
  const shouldHydrateLayout = applicableLayouts.some((layout) => layout.shouldHydrate === true);

  const source = await response.text();
  const bodyMatch = source.match(/<body([^>]*)>([\\s\\S]*?)<\\/body>/i);
  if (!bodyMatch) {
    return new Response(source, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  const matchedRoute = matchPageRoute(pathname);
  const params = matchedRoute?.params || {};
  // The docs page takes the place of an app page: the same page and layout boundaries, which the
  // browser draws around the docs HTML (createLayoutPageBoundary). Islands mode: a layout around a
  // client provider renders as a server tree, which the browser rebuilds with the docs page at its
  // outlet. The development server renders the same tree (docs-layout-tree.ts).
  const wrappedElement = await createFarmDocsLayoutTree(React, {
    pageHtml: bodyMatch[2],
    layouts: applicableLayouts.map((layout) => ({
      pattern: layout.pattern,
      Component: layout.module.default,
      shouldHydrate: layout.shouldHydrate,
      islandStrategy: layout.islandStrategy,
      serverTree: layout.serverTree,
    })),
    params,
    renderServerTreeLayout: renderFarmServerTreeLayout,
    layoutKey: ${
      farmIslandsMode
        ? "function(pattern) { return getFarmLayoutKey(pattern, params); }"
        : "function(pattern) { return getFarmDynamicLayoutKey(pattern, params); }"
    },
  });

  // Only a layout that hydrates renders as one client root; otherwise its client components
  // render as islands, as on an app page.
  const rootElement = wrapWithFarmIntegrationProviders(wrappedElement);
  const renderedRoot = await renderFarmElement(
    ReactDOMServer,
    React.createElement(
      "div",
      { id: "root" },
      shouldHydrateLayout ? wrapFarmRouteClientGraph(rootElement) : rootElement,
    ),
  );
  let rootMarkup = renderedRoot.html;
  if (rootMarkup === undefined) {
    rootMarkup = await new Response(renderedRoot.stream).text();
    if (renderedRoot.streamErrors.length > 0) throw renderedRoot.streamErrors[0];
  }
  // A root layout that renders the document gives #root its body; the docs runtime keeps its own.
  rootMarkup = placeFarmDocsLayoutRoot(rootMarkup);
  let html = source.replace(
    bodyMatch[0],
    // Function replacement: rendered markup may contain $-sequences ($&, $', $$).
    function() { return "<body" + bodyMatch[1] + ">" + rootMarkup + "</body>"; },
  );
  if (farmClientStylesheetHref && !html.includes('href="' + farmClientStylesheetHref + '"')) {
    const clientStylesheet = '  ' + renderFarmClientStylesheet() + '\\n';
    const firstStyleIndex = html.search(/<style(?:\\s|>)/i);
    html =
      firstStyleIndex >= 0
        ? html.slice(0, firstStyleIndex) + clientStylesheet + html.slice(firstStyleIndex)
        : html.replace(/<[/]head>/i, clientStylesheet + "</head>");
  }
  if (renderedRoot.head) {
    // Renderer-emitted head markup (e.g. <svelte:head>). First <title> wins,
    // so the prebuilt shell's fallback title yields when the renderer
    // supplies one; explicit titles are left in place.
    if (/<title[\\s>]/i.test(renderedRoot.head)) {
      html = html.replace(/<title>Farm\\.js App<[/]title>/i, "");
    }
    html = html.replace(/<[/]head>/i, function() { return renderedRoot.head + "\\n</head>"; });
  }
  if (!html.includes('id="__farm_route_slots_data__"')) {
    html = html.replace(/<[/]body>/i, function() { return renderFarmClientBootstrapScript(undefined, undefined, undefined, pathname) + "\\n</body>"; });
  }
  if (!html.includes('src="/__farm_client_js_src__"')) {
    html = html.replace(
      /<[/]body>/i,
      function() { return '  ' + renderFarmClientEntryScript() + '\\n</body>'; },
    );
  }
  if (!html.includes('window._$HY')) {
    html = html.replace(/<[/]head>/i, function() { return renderFarmRendererHydrationScript() + "\\n</head>"; });
  }
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("etag");
  return new Response(html, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}`
    : ""
}

// Shells keep their own LRU so query-string variants never evict app cache entries.
const pprShellCache = getFarmDataCache().pprShellCache;
const experimentalPPREnabled = ${JSON.stringify(config.experimental?.ppr === true)};

function resolveRouteRenderingView(route) {
  // The same merge development uses: baked directive config under the
  // module's explicit exports. Routes registered without either stay dynamic.
  return mergeRouteRenderingDirectiveConfig(route && route.rendering, route && route.module, {
    experimentalPPR: experimentalPPREnabled,
  });
}

function resolvePPRConfig(route) {
  if (!experimentalPPREnabled || !route || !route.module) {
    return { enabled: false };
  }

  const view = resolveRouteRenderingView(route);
  return { enabled: view.ppr, revalidate: view.revalidate };
}

function getPPRShellBypassReason(request, middlewareData, middlewareContext) {
  // A shared shell would carry one response's nonce to every visitor, where
  // the nonce filter strips it and Farm's scripts stop running.
  if (farmSecurityConfig.csp && farmSecurityConfig.csp.nonce) return "csp-nonce";
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return "method";
  if (request.headers.get("authorization")) return "authorization";
  if (request.headers.get("x-farm-intercept-from")) return "route-interception";
  if (request.headers.get("x-farm-ppr-refresh")) return "refresh";
  if (hasConfiguredRouteContext) return "route-context";
  if (middlewareData?.size) return "middleware-data";
  if (middlewareContext?.size) return "middleware-context";
  return undefined;
}

// origin is set when the shell carries hreflang alternates (i18n prefix
// routing), so one host never serves a shell holding another host's URLs.
// A shell embeds its deployment's ID and client assets, and a shared cache
// adapter outlives a deployment, so each deployment keys its own shells.
function getPPRShellCacheKey(url, locale, origin) {
  const key = [
    "ppr",
    locale || "",
    normalizeRevalidatePath(url.pathname),
    url.search,
    farmDeploymentId,
  ];
  return createFarmCacheKey(origin ? key.concat(origin) : key);
}

function getPPRHeaders(status, config) {
  const headers = {
    "X-Farm-PPR": status,
  };

  if (status === "bypass") {
    headers["Cache-Control"] = "private, no-store";
  }
  // A shareable shell answers with the route's shared policy (getRouteSharedCacheControl), the
  // documented "public, s-maxage=<revalidate>, stale-while-revalidate=300", on a miss and a hit.
  return headers;
}

// defer() values reach the browser as references its snapshot settles; other promises do not.
function hasFarmUnserializableRouteData(data) {
  const isPromise = (value) =>
    Boolean(value) && typeof value.then === "function" && !isDeferred(value);
  if (isPromise(data)) return true;
  return Boolean(data) && typeof data === "object" && Object.values(data).some(isPromise);
}

// Core's policy for the route, shared with the RSC server so both send the same Cache-Control.
function getRouteSharedCacheControl(route, pprCanCache) {
  if (!route || !route.module) {
    return null;
  }

  return resolveRouteSharedCacheControl(resolveRouteRenderingView(route), pprCanCache);
}

// { html, cookieIndependent }: cookieIndependent marks a shell whose render read no cookies.
async function getCachedPPRShell(cacheKey) {
  const entry = await pprShellCache.getEntryAsync(cacheKey);
  return entry ? entry.value : null;
}

/**
 * Main request handler - created at runtime with bundled routes
 */
async function handleFarmRequest(request, adapterContext, requestUrl = new URL(request.url)) {
  const response = await ${
    config.i18n.enabled
      ? `_runWithFarmI18nRequest(
    farmI18nRuntime,
    request,
    async function(farmLocaleResolution) {
      if (
        farmLocaleResolution.redirect &&
        (request.method === "GET" || request.method === "HEAD")
      ) {
        return applyFarmI18nResponse(
          new Response(null, {
            status: 307,
            headers: { Location: farmLocaleResolution.redirect },
          }),
          farmLocaleResolution
        );
      }
      const response = await handleFarmRequestInContext(
        request,
        farmLocaleResolution,
        false,
        Date.now(),
        adapterContext,
        requestUrl,
      );
      return applyFarmI18nResponse(response, farmLocaleResolution);
    },
    { redirect: !isFarmLocalAPIPathname(requestUrl.pathname) }
  )`
      : "handleFarmRequestInContext(request, null, false, Date.now(), adapterContext, requestUrl)"
  };
  ${
    config.md?.enabled && pageRoutes.length > 0
      ? `// The Link header advertises the original public URL, even after a rewrite.
  return applyMarkdownNegotiationHeaders(response, {
    config: farmMarkdownConfig,
    pathname: requestUrl.pathname,
    routePathname: getFarmRoutePathname,
    routeExists: (pathname) => Boolean(matchPageRoute(getFarmRoutePathname(pathname))),
  });`
      : "return response;"
  }
}

// Middleware that let a request through may have been a guard: an IP allowlist, an API key
// header, a VPN header. A CDN keys its copy by URL and never runs the guard on a hit, so
// whatever such a request answers stays out of shared caches. Only middleware declaring
// cache: "public" (and plugins declaring runtime.cache: "public") leave the policy alone.
async function handleFarmRequestInContext(
  request,
  farmLocaleResolution,
  configuredRewriteApplied = false,
  requestStartTime = Date.now(),
  adapterContext,
  requestUrl = new URL(request.url),
) {
  // met: a guard ran, whether it answered or let the request through.
  // deploymentPage: a page route answered, so the response names this deployment.
  const farmCacheGuard = { guarded: farmPluginRuntimeKeepsResponsesPrivate, deploymentPage: false };
  let response = await resolveFarmRequestInContext(
    farmCacheGuard,
    request,
    farmLocaleResolution,
    configuredRewriteApplied,
    requestStartTime,
    adapterContext,
    requestUrl,
  );
  if (farmCacheGuard.deploymentPage && !farmCacheGuard.deploymentHeaderWritten) {
    response = _withFarmResponseHeaders(response, (headers) =>
      headers.set(FARM_DEPLOYMENT_ID_HEADER, farmDeploymentId)
    );
  }
  if (farmCacheGuard.met) adapterContext?.onGuardMet?.();
  if (!farmCacheGuard.guarded) return response;
  // Tells the Nitro entry, which keeps this policy over a swr rule's public one.
  adapterContext?.onGuardedResponse?.();
  return _withFarmGuardedResponseCache(response);
}

${
  config.mobileClient
    ? `
// The client CSS this build emitted, by href (FARM_NATIVE_STYLESHEETS). Parsed on the first
// native-tier request, not on every request: browser pages and APIs never read it.
let farmNativeStylesheets;
function getFarmNativeStylesheets() {
  return (farmNativeStylesheets ??= JSON.parse(${JSON.stringify(FARM_NATIVE_STYLESHEETS_PLACEHOLDER)}));
}
`
    : ""
}
async function resolveFarmRequestInContext(
  farmCacheGuard,
  request,
  farmLocaleResolution,
  configuredRewriteApplied,
  requestStartTime,
  adapterContext,
  requestUrl,
) {
  let url = requestUrl;
  let pathname = url.pathname;
  let routePathname = getFarmRoutePathname(pathname);
  // Before middleware: a ctx.rewrite() replaces the request below.
  const farmRequestedUrl = farmRequestedUrls.get(request) || request.url;

  // Redirects have precedence over local routes. Configured rewrites use
  // after-files semantics so emitted page, API, integration, docs, image, and
  // metadata routes keep their normal method/status handling. Internal rewrite
  // targets re-enter this handler so middleware and request-local state observe
  // the rewritten URL; external destinations are proxied transparently.
  let apiMatch;
  if (!configuredRewriteApplied) {
    const redirectMatch = matchRedirectRoute(
      routePathname,
      farmLocaleResolution?.locale,
      url.search,
    );
    if (redirectMatch) {
      return farmOwnedResponse("Redirecting to " + redirectMatch.destination, {
        status: redirectMatch.statusCode,
        headers: { Location: redirectMatch.destination },
      });
    }

    if (configuredRewriteRoutes.length > 0) {
      apiMatch = matchBuiltAPIRoute(pathname);
      const rewriteDestination = apiMatch || hasLocalNonAPIRoute(request, pathname, routePathname)
        ? null
        : matchRewriteRoute(routePathname, farmLocaleResolution?.locale);
      if (rewriteDestination) {
        let rewrittenRequest = createRewrittenRequest(request, rewriteDestination);
        if (new URL(rewrittenRequest.url).origin !== url.origin) {
          return fetchFarmExternalRewrite(rewrittenRequest);
        }
        if (farmPluginRuntime) {
          // Plugin guards ran on the requested URL. Re-run only runtime.before
          // so they also see the destination, like middleware does on re-entry.
          const guarded = await farmPluginRuntime.runRuntimeBeforeForRewrite(
            request,
            rewrittenRequest,
            {
              ...getFarmPluginRequestOptions(rewrittenRequest),
              waitUntil: typeof adapterContext?.waitUntil === "function"
                ? adapterContext.waitUntil.bind(adapterContext)
                : undefined,
            },
          );
          if (guarded instanceof Response) return guarded;
          rewrittenRequest = guarded;
        }
        return _runWithCurrentRequest(rewrittenRequest, () =>
          handleFarmRequestInContext(
            rewrittenRequest,
            farmLocaleResolution,
            true,
            requestStartTime,
            adapterContext,
          )
        );
      }
    }
  }

  if (farmImageHandler && pathname === ${JSON.stringify(config.images.path)}) {
    const imageResponse = await farmImageHandler(request, {
      trustedLocalOrigin: adapterContext?.trustedLocalOrigin,
    });
    if (imageResponse) {
      return imageResponse;
    }
  }

  ${
    hasServerRuntimeIntegrations
      ? `
  const farmIntegrationRanMiddleware = new Set();
  const integrationDispatch = await handleIntegrationRequest(
    cloneFarmRequestWithContext(request),
    farmIntegrationRanMiddleware,
    adapterContext?.clientAddress,
    adapterContext?.[farmRuntimeErrorSlot],
  );
  if (farmIntegrationRanMiddleware.size > 0) farmCacheGuard.met = true;
  if (integrationDispatch.response) {
    return integrationDispatch.response;
  }
  // A middleware that refreshed a session and let the request continue handed
  // its rotated Set-Cookie values back here. They belong on whatever response
  // the page or API handler produces, so they ride the same deferred-header
  // channel the file middleware runner already uses.
  let farmIntegrationSetCookies = integrationDispatch.setCookies;
  `
      : ""
  }

  ${
    hasMiddlewareRuntime
      ? `
  const requestBeforeMiddleware = request;
  let middlewareResult;
  try {
    middlewareResult = await farmMiddlewareRunner(request, {
      clientAddress: adapterContext?.clientAddress,
    });
  } catch (error) {
    // The runner emitted middleware.error. The request is answered below like any
    // failed request; a plugin's runtime.error observes the throw, as for an API route.
    console.error("Middleware error:", error);
    await adapterContext?.[farmRuntimeErrorSlot]?.(error);
    middlewareResult = {
      request,
      response: null,
      data: new Map(),
      context: new Map(),
      headers: new Headers(),
      guarded: true,
      failed: true,
      error,
    };
  }
  if (middlewareResult.guarded) farmCacheGuard.met = true;
  if (middlewareResult.response) {
    return middlewareResult.response;
  }
  if (middlewareResult.guarded) farmCacheGuard.guarded = true;
  request = middlewareResult.request;${
    hasServerRuntimeIntegrations
      ? `
  // A ctx.rewrite() target is guarded as a direct request for it is: integration
  // guards (protectedRoutes) and routes see the rewritten URL, as in dev. Guards
  // that already ran for the original URL are skipped, so each runs once.
  if (request.url !== url.href) {
    const rewrittenDispatch = await handleIntegrationRequest(
      cloneFarmRequestWithContext(request),
      farmIntegrationRanMiddleware,
      adapterContext?.clientAddress,
      adapterContext?.[farmRuntimeErrorSlot],
    );
    farmIntegrationSetCookies = [...farmIntegrationSetCookies, ...rewrittenDispatch.setCookies];
    if (farmIntegrationRanMiddleware.size > 0) farmCacheGuard.met = true;
    if (rewrittenDispatch.response) {
      return applyProductionMiddlewareHeaders(
        rewrittenDispatch.response,
        withFarmIntegrationSetCookies(middlewareResult.headers, integrationDispatch.setCookies),
      );
    }
  }`
      : ""
  }
${
  hasServerRuntimeIntegrations
    ? `
  // An integration guard (protectedRoutes) that let the request through.
  if (farmIntegrationRanMiddleware.size > 0) farmCacheGuard.guarded = true;`
    : ""
}
  const middlewareData = middlewareResult.data;
  const middlewareContext = middlewareResult.context;
  // Middleware that set no header (or did not run) leaves the response as it is without middleware.
  const ownMiddlewareHeaders = middlewareResult.headers.keys().next().done
    ? undefined
    : middlewareResult.headers;
  const middlewareHeaders = ${
    hasServerRuntimeIntegrations
      ? "withFarmIntegrationSetCookies(ownMiddlewareHeaders, farmIntegrationSetCookies)"
      : "ownMiddlewareHeaders"
  };
  // A Request's url is already serialized, so an unchanged href means middleware
  // kept the URL and the pre-middleware parse still describes it.
  if (request.url !== url.href) {
    url = new URL(request.url);
    if (url.pathname !== pathname) apiMatch = undefined;
    pathname = url.pathname;
    routePathname = getFarmRoutePathname(pathname);
  }

  // Middleware may replace the Request when it rewrites a URL. Re-enter the
  // request store so pages, layouts, and route context observe that rewritten
  // request instead of the original outer-handler value.
  const runResolvedRequest = async () => {
    if (middlewareResult.notFound) return renderFarmNotFoundResponse();
    if (middlewareResult.failed) {${
      farmRendererDisabled
        ? `
      return renderFarmErrorJSONResponse();`
        : `
      if (isFarmLocalAPIPathname(pathname)) return renderFarmErrorJSONResponse();
      // No page was selected, so only the root error boundary and layouts apply.
      const errorResponse = await renderFarmErrorResponse(middlewareResult.error, "/", {}, null);${
        config.md?.enabled
          ? `
      // An agent asking for Markdown reads the error document as Markdown, as it
      // does when a page throws. The helper answers null when Markdown is off.
      const markdownErrorResponse = await createMarkdownMirrorResponse({
        request,
        requestUrl: url,
        config: farmMarkdownConfig,
        routePathname: getFarmRoutePathname,
        routeExists: (targetPathname) =>
          Boolean(matchPageRoute(getFarmRoutePathname(targetPathname))),
        renderPage: async () => errorResponse,
        apiServerBasePath: farmLocalAPIBasePath,
      });
      if (markdownErrorResponse) return markdownErrorResponse;`
          : ""
      }
      return errorResponse;`
    }
    }
  `
      : `
${
  hasServerRuntimeIntegrations
    ? `
  // An integration guard (protectedRoutes) that let the request through.
  if (farmIntegrationRanMiddleware.size > 0) farmCacheGuard.guarded = true;`
    : ""
}
  const middlewareData = undefined;
  const middlewareContext = undefined;
  const middlewareHeaders = ${
    hasServerRuntimeIntegrations
      ? "withFarmIntegrationSetCookies(undefined, farmIntegrationSetCookies)"
      : "undefined"
  };
  `
  }
  if (adapterContext?.notFoundPage) return renderFarmNotFoundResponse();

  ${
    servesAiCatalog
      ? `
  // agent.aiCatalog: the AI catalog of MCP servers and each server's card. Cards
  // live below the MCP endpoint, so this answers before the docs runtime and the
  // API routes, as in dev.
  const farmAiCatalogResponse = createFarmAiCatalogResponse(
    request,
    {
      basePath: ${JSON.stringify(config.basePath)},
      apiServerBasePath: farmLocalAPIBasePath,${servesDefaultMCP ? "\n      defaultMCP: getFarmDefaultMCPServer," : ""}
    },
    url,
  );
  if (farmAiCatalogResponse) {
    return applyProductionMiddlewareHeaders(farmAiCatalogResponse, middlewareHeaders);
  }
  `
      : ""
  }

  ${
    config.docs?.enabled
      ? `
  // Docs responses are served after app middleware so route guards and
  // middleware headers apply to the docs engine like any other page content.
  // An app's own llms.txt, llms-full.txt, sitemap.xml, and robots.txt take
  // those paths from the docs engine.
  if (farmDocsHandler${(() => {
    const owned = getFarmAppOwnedDocsEnginePaths(config.agent, applicationMetadataRoutes);
    return owned.length
      ? ` && !${JSON.stringify(owned)}.includes(normalizeRuntimePath(routePathname))`
      : "";
  })()}) {
    const farmDocsRequest = cloneFarmRequestWithContext(request);
    // Tool calls to a docs runtime's MCP server emit mcp.tool.complete, as @farm.js/mcp's do.
    const farmRegisteredMCPCalls = await _readFarmRegisteredMCPCalls(
      farmDocsRequest,
      ${JSON.stringify(config.basePath)},
    );
    const docsResponse = await farmDocsHandler(farmDocsRequest);
    if (docsResponse) {${
      hasInfraAnalyticsRuntime
        ? `
      const farmAnalyticsRoute = adapterContext?.[farmRouteLabelSlot];
      if (farmAnalyticsRoute) {
        setFarmRouteLabel(
          farmAnalyticsRoute,
          resolveFarmDocsEngineRouteLabel(routePathname, farmDocsRouteLabelInput),
        );
      }`
        : ""
    }
      if (!docsResponse.headers.get("content-type")?.toLowerCase().includes("text/html")) {
        return applyProductionMiddlewareHeaders(
          withFarmDocsRequestCache(
            _observeFarmRegisteredMCPResponse(
              docsResponse,
              farmRegisteredMCPCalls,
              typeof adapterContext?.waitUntil === "function"
                ? adapterContext.waitUntil.bind(adapterContext)
                : undefined,
            ),
            request,
            farmLocaleResolution,
            middlewareData,
            middlewareContext,
          ),
          middlewareHeaders,
        );
      }
      // A docs page is a page document: it names this deployment, and a navigation from
      // another deployment's page is refused, as for an app page.
      const farmDocsDeploymentMismatch = getFarmDeploymentMismatch(request, farmDeploymentId);
      if (farmDocsDeploymentMismatch) {
        await docsResponse.body?.cancel();
        return createFarmDeploymentMismatchResponse(farmDocsDeploymentMismatch);
      }
      farmCacheGuard.deploymentPage = true;
      const wrappedDocsResponse = withFarmDocsRequestCache(
        await wrapFarmDocsResponseWithLayouts(request, docsResponse),
        request,
        farmLocaleResolution,
        middlewareData,
        middlewareContext,
      );
      // In place for a page the adapter built with createHtmlResponse, so its HTML string stays.
      const bufferedDocsResponse = farmPreloadHeadersResponse(wrappedDocsResponse, (headers) => {
        headers.set("x-farm-preload-buffered", "1");
        // The docs engine answers this URL with Markdown for an Accept that asks for it, so a
        // shared cache keys the page on Accept. An adapter's page does not always say so, and
        // only a page that is also an app route gets it from Markdown negotiation.
        appendFarmVaryHeader(headers, "Accept");
      });
      return applyProductionMiddlewareHeaders(bufferedDocsResponse, middlewareHeaders);
    }
  }
  `
      : ""
  }

  ${
    hasMarkdownPages || config.md?.enabled
      ? `
  const farmMayWantMarkdown =
    (request.method === "GET" || request.method === "HEAD") &&
    farmRequestWantsMarkdown(pathname, request.headers.get("accept"));
  `
      : ""
  }

  ${
    hasMarkdownPages
      ? `
  // The raw markdown source of a page route is the page's content in another
  // representation; it is only served for a page an anonymous visitor may open,
  // which renderPage asks the app with the page's own path.
  if (farmMayWantMarkdown && farmMdxConfig?.markdownRoutes !== false) {
    const markdownSourceResponse = await createFarmMarkdownSourceResponse?.({
      request: cloneFarmRequestWithContext(request),
      config: farmMdxConfig,
      routePathname: getFarmRoutePathname,
      resolveSource: (targetPathname) => {
        const match = matchPageRoute(getFarmRoutePathname(targetPathname));
        const markdownSource = match?.route?.markdownSource;
        if (!markdownSource) return null;
        return markdownSource.source !== undefined
          ? markdownSource
          : {
              source: match.route.module.source,
              filePath: markdownSource.filePath,
            };
      },
      clientAddress: adapterContext?.clientAddress,
      // An anonymous visitor's request: guards never see the caller's address.
      renderPage: (targetRequest) =>
        fetchFarmMarkdownPage(targetRequest, {
          ...adapterContext,
          clientAddress: FARM_MARKDOWN_ANONYMOUS_CLIENT_ADDRESS,
        }),
    });
    if (markdownSourceResponse) {
      return isFarmMarkdownPublicSourceResponse(markdownSourceResponse)
        ? markdownSourceResponse
        : applyProductionMiddlewareHeaders(markdownSourceResponse, middlewareHeaders);
    }
  }
  `
      : ""
  }

  ${
    config.mobileClient
      ? `
  // The mobile app's native-tier screens: the page, rendered as for a browser, read into a
  // tree of native views.
  // A POST is a form a native-tier screen submitted (native-tree.ts).
  if (
    (request.method === "GET" || request.method === "HEAD" || request.method === "POST") &&
    request.headers.get("accept")?.includes(${JSON.stringify(FARM_NATIVE_TREE_CONTENT_TYPE)})
  ) {
    const treeResponse = await createFarmNativeTreeResponse({
      request,
      renderPage: async (targetRequest) =>
        (targetRequest.method === "GET" && (await getFarmPrerenderedPage(pathname))) ||
        fetchFarmInnerRequest(targetRequest, adapterContext),
      // The client CSS this build emitted, embedded once it settled (FARM_NATIVE_STYLESHEETS).
      loadStylesheet: (href) => getFarmNativeStylesheets()[href],
      // Behind a TLS-terminating proxy, links and form actions use the forwarded origin.
      origin: resolveFarmWebRequestOrigin(request, {
        trustProxy: farmServerConfig.trustProxy === true,
      }),
    });
    return applyProductionMiddlewareHeaders(treeResponse, middlewareHeaders);
  }
  `
      : ""
  }

  ${
    config.md?.enabled
      ? `
  if (farmMayWantMarkdown && farmMarkdownConfig?.enabled) {
    const markdownResponse = await createMarkdownMirrorResponse({
      // The mirror helper only reads metadata and creates its own GET request.
      // Cloning here needlessly tees bodies even when negotiation rejects them.
      request,
      // Middleware and configured rewrites have already resolved this URL.
      requestUrl: url,
      config: farmMarkdownConfig,
      routePathname: getFarmRoutePathname,
      routeExists: (targetPathname) =>
        Boolean(matchPageRoute(getFarmRoutePathname(targetPathname))),
      renderPage: (targetRequest) => fetchFarmMarkdownPage(targetRequest, adapterContext),
      apiServerBasePath: farmLocalAPIBasePath,
    });
    if (markdownResponse) {
      return applyProductionMiddlewareHeaders(markdownResponse, middlewareHeaders);
    }
  }
  `
      : ""
  }

  ${
    apiRoutes.length > 0
      ? `
  // The rewrite check can supply a match or a miss (null) for the final pathname.
  if (apiMatch === undefined) apiMatch = matchBuiltAPIRoute(pathname);
  if (apiMatch) {
    const callAPIRoute = () => handleAPIRequest(
      cloneFarmRequestWithContext(request),
      adapterContext?.[farmRuntimeErrorSlot],
      pathname,
      apiMatch,
    );
    // The route reads what middleware set, as a page does.
    const apiResponse = middlewareData?.size || middlewareContext?.size
      ? await _runWithMiddlewareData(middlewareData, () =>
          _runWithMiddlewareContext(middlewareContext, callAPIRoute),
        )
      : await callAPIRoute();
    if (apiResponse) {
      return applyProductionMiddlewareHeaders(apiResponse, middlewareHeaders);
    }
  }
  `
      : ""
  }

  if (
    farmOpenAPIReference &&
    farmOpenAPIReference.specRoute &&
    normalizeRuntimePath(stripFarmBasePath(pathname)) === normalizeRuntimePath(farmOpenAPIReference.specRoute)
  ) {
    const method = request.method.toUpperCase();
    const specResponse = method === "GET" || method === "HEAD"
      ? farmOwnedResponse(method === "HEAD" ? null : getFarmOpenAPISpecBytes(), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=0, must-revalidate",
            "X-Content-Type-Options": "nosniff",
          },
        })
      : farmOwnedResponse("Method Not Allowed", {
          status: 405,
          headers: {
            "Allow": "GET, HEAD",
            "Content-Type": "text/plain; charset=utf-8",
          },
        });
    return applyProductionMiddlewareHeaders(specResponse, middlewareHeaders);
  }

  if (
    farmOpenAPIReference &&
    normalizeRuntimePath(stripFarmBasePath(pathname)) === normalizeRuntimePath(farmOpenAPIReference.route)
  ) {
    const method = request.method.toUpperCase();
    const response = method === "GET" || method === "HEAD"
      ? farmOwnedResponse(method === "HEAD" ? null : stampFarmCspNonce(getFarmOpenAPIReferenceHTML()), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "public, max-age=0, must-revalidate",
            "X-Content-Type-Options": "nosniff",
          },
        })
      : farmOwnedResponse("Method Not Allowed", {
          status: 405,
          headers: {
            "Allow": "GET, HEAD",
            "Content-Type": "text/plain; charset=utf-8",
          },
        });
    return applyProductionMiddlewareHeaders(response, middlewareHeaders);
  }

  ${
    metadataImageRoutes.length > 0
      ? `
  const metadataImageMatch = matchMetadataImageRequest(routePathname);
  if (metadataImageMatch) {
    const response = await handleMetadataImageRequest(
      cloneFarmRequestWithContext(request),
      metadataImageMatch
    );
    return applyProductionMiddlewareHeaders(response, middlewareHeaders);
  }
  `
      : ""
  }

  ${
    applicationMetadataRoutes.length > 0
      ? `
  const applicationMetadataMatch = matchApplicationMetadataRouteRequest(routePathname);
  if (applicationMetadataMatch) {
    const response = await handleApplicationMetadataRouteRequest(
      cloneFarmRequestWithContext(request),
      applicationMetadataMatch
    );
    return applyProductionMiddlewareHeaders(response, middlewareHeaders);
  }
  `
      : ""
  }
  ${
    config.agent?.manifest !== false
      ? `
  // agent.manifest: /.well-known/farmjs.json (and 0.1.34's /.well-known/farmjs), the app's
  // public manifest, the same document for every request.
  if (
    [${JSON.stringify(FARM_APP_MANIFEST_PATH)}, ${JSON.stringify(FARM_APP_MANIFEST_LEGACY_PATH)}].includes(
      normalizeRuntimePath(routePathname),
    )
  ) {
    return applyProductionMiddlewareHeaders(
      await createFarmAppManifestResponse(request, farmAppManifestInput),
      middlewareHeaders,
    );
  }
  `
      : ""
  }
  ${
    config.agent?.apiCatalog
      ? `
  // agent.apiCatalog: list the OpenAPI and MCP surfaces at the RFC 9727 path.
  if (normalizeRuntimePath(routePathname) === ${JSON.stringify(FARM_API_CATALOG_PATH)}) {
    return applyProductionMiddlewareHeaders(
      createFarmApiCatalogResponse(request.method, farmApiCatalogInput, request),
      middlewareHeaders,
    );
  }
  `
      : ""
  }
  ${
    servesAgentRobotsTxt
      ? `
  // agent.crawlers with no robots.ts: serve the generated file.
  if (normalizeRuntimePath(routePathname) === "/robots.txt") {
    return applyProductionMiddlewareHeaders(
      createFarmAgentRobotsResponse(request),
      middlewareHeaders,
    );
  }
  `
      : ""
  }
  ${
    servesAgentSitemap
      ? `
  // agent.sitemap with no sitemap.ts: serve the generated file.
  if (normalizeRuntimePath(routePathname) === "/sitemap.xml") {
    return applyProductionMiddlewareHeaders(
      createFarmAgentSitemapResponse(request),
      middlewareHeaders,
    );
  }
  `
      : ""
  }
  ${
    config.agent?.llmsTxt?.enabled
      ? `
  // agent.llmsTxt with no llms.ts or llms-full.ts: serve the generated files.
  const farmGeneratedLlmsKind = normalizeRuntimePath(routePathname) === "/llms.txt"
    ? "llms"
    : ${config.agent?.llmsTxt?.full ? `normalizeRuntimePath(routePathname) === "/llms-full.txt" ? "llms-full" : ` : ""}null;
  if (farmGeneratedLlmsKind) {
    const llmsContext = createFarmLlmsTxtContext(request, farmGeneratedLlmsKind === "llms-full");
    // Renders are shared per origin the request reached, which is where pages are read.
    const llmsOrigin = new URL(request.url).origin;
    // A page that times out is left out, the shared render is not reused, and
    // the partial response is not cacheable.
    let llmsComplete = true;
    const renderLlmsFull = (shared) =>
      renderFarmLlmsFullTxt(llmsContext.defaults, {
        origin: getFarmAgentOrigin(request),
        readMarkdown: llmsContext.markdown,
        onIncomplete: () => {
          llmsComplete = false;
          if (shared) shared.incomplete();
        },
      });
    // HEAD reads no pages, so it neither waits for nor fills the shared render.
    const llmsBody = farmGeneratedLlmsKind !== "llms-full"
      ? llmsContext.defaults
      : request.method.toUpperCase() === "HEAD"
        ? await renderLlmsFull()
        : await farmLlmsFullRenderer(llmsOrigin, renderLlmsFull, (complete) => {
            llmsComplete = complete;
          });
    const llmsResponse = createFarmMetadataRouteResponse(
      farmGeneratedLlmsKind,
      llmsBody,
      { revalidate: llmsComplete ? farmLlmsTxtConfig.revalidate : 0 },
      { method: request.method, request },
    );
    if (!llmsComplete) llmsResponse.headers.set("cache-control", "no-store");
    return applyProductionMiddlewareHeaders(llmsResponse, middlewareHeaders);
  }
  `
      : ""
  }

  ${
    config.docs?.enabled
      ? `if (farmDocsAPIHandler && isFarmDocsAPIRequest(pathname)) {
    const docsAPIResponse = await farmDocsAPIHandler(cloneFarmRequestWithContext(request));
    if (docsAPIResponse) {
      return applyProductionMiddlewareHeaders(
        withFarmDocsRequestCache(docsAPIResponse, request, farmLocaleResolution, middlewareData, middlewareContext),
        middlewareHeaders,
      );
    }
  }`
      : ""
  }

  // Preserve the explicit JSON 404 for misses below the configured local API path.
  if (isFarmLocalAPIPathname(pathname)) {
    return applyProductionMiddlewareHeaders(farmOwnedResponse(
      JSON.stringify({ error: "API route not found", pathname }),
      { status: 404, headers: { "Content-Type": "application/json" } }
    ), middlewareHeaders);
  }

  // Handle page routes (SSR)
  if (hasActiveFarmEvents()) emitFarmEvent({ type: "render.start", route: pathname, pathname });
  const matchedRoute = matchPageRoute(routePathname);
  if (matchedRoute${farmIslandsMode || farmRendererActions ? ` || request.method === "POST"` : ""}) {
    // A browser holding another deployment's page names it: a navigation fetch in its header, a
    // form or server action post in the deployment cookie. Refuse it before an action runs, and
    // before a document would refresh that cookie to this deployment.
    const farmDeploymentMismatch = getFarmDeploymentMismatch(request, farmDeploymentId);
    if (farmDeploymentMismatch) return createFarmDeploymentMismatchResponse(farmDeploymentMismatch);
    farmCacheGuard.deploymentPage = true;
  }
  ${
    farmIslandsMode || farmRendererActions
      ? `// A form or client component posting a server action to this page, which may be the not-found
  // page: it answers a URL of no route.
  if (request.method === "POST") {
    const actionResponse = await _runWithMiddlewareData(middlewareData || {}, () =>
      _runWithMiddlewareContext(middlewareContext || {}, () =>
        handleFarmFormActionRequest(request, farmFormActionsConfig, farmRequestedUrl, {
          trustProxy: farmServerConfig.trustProxy === true,${
            hasI18nRuntime
              ? "\n          localizeRedirect: (url) => localizeFarmRedirectUrl(url, farmLocaleResolution?.locale, farmI18nConfig),"
              : ""
          }
        })
      )
    );
    if (actionResponse) return applyProductionMiddlewareHeaders(actionResponse, middlewareHeaders);
  }`
      : ""
  }
  if (matchedRoute) {${
    farmMobileShells
      ? `
    // A page shell request renders the route's loading file in place of its page, with no params,
    // data, slots, or page metadata; a route without a shell answers why.
    const farmShellLoading = resolveFarmMobileShellRender(request, matchedRoute.route, routePathname);
    if (farmShellLoading instanceof Response) return farmShellLoading;`
      : ""
  }
    const trailingSlashLocation = ${farmMobileShells ? "farmShellLoading ? null : " : ""}resolveFarmTrailingSlashRedirect(
      url,
      ${JSON.stringify(config.trailingSlash)}
    );
    // A rewrite keeps the URL the visitor asked for, so its destination answers at either spelling.
    if (trailingSlashLocation && new URL(farmRequestedUrl).pathname === pathname) {
      return applyProductionMiddlewareHeaders(
        farmOwnedResponse(null, {
          status: 308,
          headers: { Location: trailingSlashLocation },
        }),
        middlewareHeaders
      );
    }
    const { route, params } = ${
      farmMobileShells
        ? `farmShellLoading
      ? {
          route: {
            ...matchedRoute.route,
            module: { default: farmShellLoading, viewport: matchedRoute.route.module.viewport },
            shouldHydrate: false,
            serverTree: false,
            rendering: undefined,
            markdownSource: undefined,
          },
          params: {},
        }
      : matchedRoute`
        : "matchedRoute"
    };
    if (hasActiveFarmEvents()) emitFarmEvent({ type: "route.matched", pathname, route: route.pattern, params });
    // A shell started before the page reads its data: revalidatePath() during the render
    // leaves the stored shell stale (see FarmDataCache.startWriteAsync).
    let pprShellWrite = null;

    try {
      ${
        farmIslandsMode
          ? `// Islands mode: the layouts the navigating browser keeps, decided before the shell cache
      // so a PPR route caches each segment under its own key. A static page, a layout that
      // hydrates as a root, or a route slot always renders whole.
      const farmSegmentLayouts = getApplicableLayouts(
        routePathname,
        route.directory || route.pattern,
      );
      const farmKeptLayoutCount =
        resolveRouteRenderingView(route).ssg ||
        farmSegmentLayouts.some((layout) => layout.shouldHydrate === true) ||
        matchRouteSlots(routePathname, getFarmInterceptFromRoute(request)).length > 0
          ? 0
          : countFarmKeptLayouts(request, farmSegmentLayouts, params);
      // The root layout always renders, so keeping one layout keeps nothing.
      let farmKeptLayouts = farmKeptLayoutCount > 1 ? farmKeptLayoutCount : 0;`
          : `let farmKeptLayouts = 0;`
      }
      ${
        farmMobileShells
          ? "const pprConfig = farmShellLoading ? { enabled: false } : resolvePPRConfig(route);"
          : "const pprConfig = resolvePPRConfig(route);"
      }
      const pprBypassReason = pprConfig.enabled
        ? getPPRShellBypassReason(request, middlewareData, middlewareContext)
        : undefined;
      let pprCanCache = pprConfig.enabled && !pprBypassReason;
      let pprCacheKey = pprCanCache
        ? getPPRShellCacheKey(
            url,
            farmLocaleResolution?.locale,
            farmLocaleResolution && farmI18nConfig.routing !== "none"
              ? resolveFarmI18nAlternateOrigin(request)
              : ""
          ) + (farmKeptLayouts ? ":segment:" + farmKeptLayouts : "")
        : null;
      if (pprConfig.enabled && pprBypassReason) {
        if (hasActiveFarmEvents()) {
          emitFarmEvent({ type: "ppr.shell.bypass", route: pathname, reason: pprBypassReason });
          emitFarmEvent({ type: "cache.bypass", route: pathname, reason: pprBypassReason });
          if (pprBypassReason === "refresh") {
            emitFarmEvent({ type: "ppr.refresh.start", route: pathname });
          }
        }
      }
      const cachedPPRShellEntry = pprCacheKey ? await getCachedPPRShell(pprCacheKey) : null;
      const pprVisitorCookies = Boolean(withoutFarmDeploymentCookie(request.headers.get("cookie")));
      if (cachedPPRShellEntry && pprVisitorCookies && !cachedPPRShellEntry.cookieIndependent) {
        // The shell's render read cookies (the theme, an auth helper), so it is what a visitor
        // without them sees: this visitor's page renders on its own and is not stored.
        pprCanCache = false;
        pprCacheKey = null;
        if (hasActiveFarmEvents()) {
          emitFarmEvent({ type: "ppr.shell.bypass", route: pathname, reason: "cookie" });
          emitFarmEvent({ type: "cache.bypass", route: pathname, reason: "cookie" });
        }
      }
      if (pprCacheKey) {
        const cachedPPRShell = cachedPPRShellEntry?.html;
        if (cachedPPRShell) {
          if (hasActiveFarmEvents()) {
            emitFarmEvent({ type: "ppr.shell.hit", route: pathname, key: pprCacheKey });
            emitFarmEvent({
              type: "render.complete",
              route: pathname,
              pathname,
              status: 200,
              durationMs: Date.now() - requestStartTime,
            });
          }
          const response = rememberFarmBufferedHtml(applyProductionMiddlewareHeaders(farmOwnedHtmlResponse(cachedPPRShell, {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "x-farm-preload-buffered": "1",
              ...(farmFontPreloadHeader ? { "Link": farmFontPreloadHeader } : {}),
              ...getPPRHeaders("hit", pprConfig),
              // The policy the miss that stored this shell was sent with.
              ...(getRouteSharedCacheControl(route, true)
                ? { "Cache-Control": getRouteSharedCacheControl(route, true) }
                : {}),
              // A stored shell read no request state, so a visitor's cookies cannot change it, but
              // the response to a request with credentials stays out of shared caches.
              ...(hasPrivateFarmRequestHeaders(request, farmLocaleResolution)
                ? { "Cache-Control": "private, no-store" }
                : {}),
              // A segment is one navigation's answer, never a CDN entry: some CDNs ignore Vary.
              ...(farmKeptLayouts
                ? { "Cache-Control": "private, no-store", "Vary": "F-Layouts" }
                : {}),
            },
          }), middlewareHeaders), cachedPPRShell);
          farmResponseShells.set(response, cachedPPRShellEntry);
          return response;
        }
        if (hasActiveFarmEvents()) emitFarmEvent({ type: "ppr.shell.miss", route: pathname, key: pprCacheKey });
        if (request.method.toUpperCase() !== "HEAD") {
          pprShellWrite = await pprShellCache.startWriteAsync({
            // revalidatePath() takes the route path ("/pricing"), as the docs show, while the
            // shell answers the public one ("/console/fr/pricing"): either clears it.
            paths: [...new Set([pathname, getFarmRoutePathname(pathname)])],
            tags: ["ppr"],
            revalidate: pprConfig.revalidate ?? false,
          });
        }
      }

      // Reads from here on belong to the page render, not to middleware.
      const requestReadsBeforeRender = _getRequestReadCount();
      const requestCookieReadsBeforeRender = _getRequestCookieReadCount();
      // A swr or cache route rule stores this page by URL for every visitor. Nitro hands Farm the
      // request without its cookies, Authorization, or any header the rule does not key on, so a
      // render that reads nothing of the request is that shared page, whatever its route config.
      const farmRouteRuleCached =
        Boolean(adapterContext?.routeRuleCache) &&
        (request.method === "GET" || request.method === "HEAD");${
          appliesIsrRules
            ? `
      // An isr route rule is the page's revalidate, in seconds, when it sets no mode of its own.
      // The rule may cover pages its author did not think of, so a render that read this
      // visitor's cookies, by any helper, stays theirs.
      const farmRouteRuleCacheControl =
        adapterContext?.routeRuleIsr > 0 && resolveRouteRenderingView(route).dynamic !== "force-dynamic"
          ? "public, s-maxage=" + adapterContext.routeRuleIsr + ", stale-while-revalidate=300"
          : null;`
            : ""
        }

      // Get the page component and metadata
      let PageComponent = route.module.default;
      let pageStatus = 200;
      const pageMetadata = route.module.metadata || {};
      
      // Get applicable layouts for this page
      const applicableLayouts = getApplicableLayouts(
        routePathname,
        route.directory || route.pattern,
      );
      const shouldHydrateLayout = applicableLayouts.some(
        (layout) => layout.shouldHydrate === true,
      );
      // The client modules the document hydrates with, for its module preloads: its page and, when
      // a layout hydrates, the layouts the client loads for it (those below the root, which the
      // entry leaves out; the others have no entry in the manifest's modules).
      const farmRouteClientModules = shouldHydrateLayout
        ? applicableLayouts.map((layout) => layout.clientModule).concat(route.clientModule)
        : route.clientModule;
      const hydrationStrategies = [
        ...(route.shouldHydrate && route.islandStrategy ? [route.islandStrategy] : []),
        ...applicableLayouts.flatMap((layout) =>
          layout.shouldHydrate && layout.islandStrategy ? [layout.islandStrategy] : [],
        ),
      ];
      // A root that waits carries its resolved strategy, inferred ones included.
      const hydrationIslandStrategy = route.rootStrategy || (hydrationStrategies.every(
        (strategy) => strategy === hydrationStrategies[0],
      )
        ? (hydrationStrategies[0] || "load")
        : "load");
      const selectedRouteSlots = ${farmMobileShells ? "farmShellLoading ? [] : " : ""}matchRouteSlots(
        routePathname,
        getFarmInterceptFromRoute(request),
      );
      
      if (PageComponent) {
        // Parse search params - make it a resolved Promise for async components
        const searchParamsObj = searchParamsToObject(url.searchParams);${
          farmStaticPagesBuild
            ? `
        // experimental.staticPages: the query the page, its metadata and its slots get, watched
        // while the build renders a candidate, and the reads of hooks that take it from the
        // request's URL. Farm.js's own copies for the browser read the unwatched values
        // (farmQueryValue).
        let farmStaticPageReadQuery = false;
        const farmQueryReadsBeforeRender = _getRequestQueryReadCount();
        const farmWatchedQueries = new WeakMap();
        const farmQueryProp =
          farmStaticPagesPrerendering && !resolveRouteRenderingView(route).ssg
            ? (value) => {
                const watched = watchFarmStaticPageQuery(value, () => {
                  farmStaticPageReadQuery = true;
                });
                farmWatchedQueries.set(watched, value);
                return watched;
              }
            : (value) => value;
        const farmQueryValue = (value) => farmWatchedQueries.get(value) ?? value;`
            : `
        const farmQueryProp = (value) => value;
        const farmQueryValue = (value) => value;`
        }
        
        // Render the page component
        const routeContext = hasConfiguredRouteContext
          ? await resolveFarmRouteContext(farmResolvedRuntimeConfig, {
              request,
              params,
              search: searchParamsObj,
              path: pathname,
            })
          : undefined;
        const rawPageProps = withFarmRouteContext(
          {
            params,
            searchParams: farmQueryProp(createFarmSearchParams(searchParamsObj)),
            path: pathname,
            ...(middlewareData?.size ? { middleware: { data: middlewareData } } : {}),
          },
          routeContext,
        );
        // Generated programmatic route modules consume app context from the
        // public context prop while source-created modules read the symbol
        // carrier above. Expose it only while resolving server route data.
        if (route.module.__farmResolveRouteProps && routeContext !== undefined) {
          Object.defineProperty(rawPageProps, "context", {
            value: routeContext,
            enumerable: true,
            configurable: true,
          });
        }
        let pageProps;
        // A rejected guard or loader renders the route's notFound/error
        // component, and the route's generateMetadata must not run for it:
        // it would describe the resource the caller was refused.
        let routeStateRejected = false;
        try {
          // Resolve top-level route state before starting the HTTP stream so
          // redirects, notFound(), and failures keep their real status. Route
          // data may still contain explicit defer() values for nested Suspense.
          pageProps = route.module.__farmResolveRouteProps
            ? await route.module.__farmResolveRouteProps(rawPageProps)
            : (() => {
              const routeSchemas = route.module.__farmRouteParsesProps
                ? {}
                : route.module.__farmRouteSchemas || {};
              const parsedParams = routeSchemas.params?.parse
                ? routeSchemas.params.parse(params)
                : params;
              const parsedSearch = routeSchemas.search?.parse
                ? routeSchemas.search.parse(farmQueryProp(searchParamsObj))
                : searchParamsObj;
              return {
                ...rawPageProps,
                params: parsedParams,
                search: farmQueryProp(parsedSearch),
                searchParams: farmQueryProp(createFarmSearchParams(parsedSearch)),
              };
            })();
          if (
            route.module.__farmResolveRouteProps &&
            routeContext !== undefined &&
            pageProps.context === routeContext
          ) {
            const { context: _routeContext, ...renderPageProps } = pageProps;
            pageProps = renderPageProps;
          }
        } catch (routeStateError) {
          if (isFarmRedirectError(routeStateError)) throw routeStateError;

          routeStateRejected = true;
          const routeComponents = route.module.__farmRouteComponents;
          const routeStateProps = {
            ...rawPageProps,
            search: searchParamsObj,
            searchParams: createFarmSearchParams(searchParamsObj),
            error: routeStateError,
          };
          if (isFarmNotFoundError(routeStateError) && routeComponents?.notFound) {
            pageStatus = 404;
            PageComponent = routeComponents.notFound;
            pageProps = routeStateProps;
          } else if (routeComponents?.error) {
            pageStatus = 500;
            PageComponent = routeComponents.error;
            pageProps = routeStateProps;
          } else {
            throw routeStateError;
          }
        }

        const renderedRouteSlots = await Promise.all(
          selectedRouteSlots.map(async function(slot) {
            const slotContext = hasConfiguredRouteContext
              ? await resolveFarmRouteContext(farmResolvedRuntimeConfig, {
                  request,
                  params: slot.params,
                  search: searchParamsObj,
                  path: pathname,
                })
              : undefined;
            const rawSlotProps = withFarmRouteContext(
              {
                params: slot.params,
                searchParams: farmQueryProp(createFarmSearchParams(searchParamsObj)),
                path: pathname,
                ...(middlewareData?.size ? { middleware: { data: middlewareData } } : {}),
              },
              slotContext,
            );
            if (slot.module.__farmResolveRouteProps && slotContext !== undefined) {
              Object.defineProperty(rawSlotProps, "context", {
                value: slotContext,
                enumerable: true,
                configurable: true,
              });
            }

            const slotSchemas = slot.module.__farmRouteParsesProps
              ? {}
              : slot.module.__farmRouteSchemas || {};
            let slotProps = slot.module.__farmResolveRouteProps
              ? await slot.module.__farmResolveRouteProps(rawSlotProps)
              : {
                  ...rawSlotProps,
                  params: slotSchemas.params?.parse
                    ? slotSchemas.params.parse(slot.params)
                    : slot.params,
                  search: farmQueryProp(
                    slotSchemas.search?.parse
                      ? slotSchemas.search.parse(farmQueryProp(searchParamsObj))
                      : searchParamsObj,
                  ),
                  searchParams: farmQueryProp(
                    createFarmSearchParams(
                      slotSchemas.search?.parse
                        ? slotSchemas.search.parse(farmQueryProp(searchParamsObj))
                        : searchParamsObj,
                    ),
                  ),
                };
            if (
              slot.module.__farmResolveRouteProps &&
              slotContext !== undefined &&
              slotProps.context === slotContext
            ) {
              const { context: _slotContext, ...renderSlotProps } = slotProps;
              slotProps = renderSlotProps;
            }

            return { ...slot, props: slotProps };
          }),
        );
        const clientMiddleware = middlewareData?.size
          ? { data: Object.fromEntries(middlewareData) }
          : undefined;
        const clientPageProps = {
          params: pageProps.params,
          search: farmQueryValue(pageProps.search) ?? searchParamsObj,
          searchParams: farmQueryValue(pageProps.search) ?? searchParamsObj,
          ...("data" in pageProps ? { data: pageProps.data } : {}),
          ...(pageProps.__farmCanonicalPath
            ? { __farmCanonicalPath: pageProps.__farmCanonicalPath }
            : {}),
          // A promise that is not a defer() value does not survive JSON, so
          // the browser cannot render a page from these props.
          ...(pageProps.__farmRoutePropsResolved && !hasFarmUnserializableRouteData(pageProps.data)
            ? { __farmRoutePropsResolved: true }
            : {}),
          path: pathname,
          ...(clientMiddleware ? { middleware: clientMiddleware } : {}),
        };
        const routeSlotPayload = renderedRouteSlots.map(function(slot) {
          return {
            name: slot.name,
            ownerPattern: slot.ownerPattern,
            ...(slot.ownerDirectory ? { ownerDirectory: slot.ownerDirectory } : {}),
            pattern: slot.pattern,
            containerId: slot.containerId,
            interception: slot.interception,
            fallback: slot.fallback,
            props: {
              params: slot.props.params,
              search: farmQueryValue(slot.props.search) || searchParamsObj,
              searchParams: farmQueryValue(slot.props.search) || searchParamsObj,
              ...("data" in slot.props ? { data: slot.props.data } : {}),
              path: pathname,
              ...(clientMiddleware ? { middleware: clientMiddleware } : {}),
            },
          };
        });
        // defer() values go to the browser as references (one id space for the page and its
        // slots), settled by renderFarmDeferredDataScript once the document has rendered.
        const farmDeferredData = prepareDeferredData({
          page: clientPageProps,
          slots: routeSlotPayload,
        });
        // A page without defer() values sends its props as they are: references, and escaped
        // look-alikes, only ever come with a snapshot, so the browser has nothing to revive.
        if (farmDeferredData.records.length === 0) {
          farmDeferredData.data = { page: clientPageProps, slots: routeSlotPayload };
        }
        
        ${
          farmIslandsMode
            ? `// Islands mode: a route a shared cache may store (a PPR shell, a static page) renders
        // whole for every request, so a cache hit stays a hit. Other routes leave out what the
        // navigating browser keeps: the layouts it shows and the values it holds.
        const farmSharedCacheableRoute =
          farmRouteRuleCached ||
          Boolean(getRouteSharedCacheControl(route, pprCanCache)${appliesIsrRules ? " || farmRouteRuleCacheControl" : ""});
        if (farmSharedCacheableRoute) ignoreFarmHeldValues();
        const farmLayoutKeyOf = getFarmLayoutKey;
        // A navigation the browser renders in its layout's React root rebuilds a server-tree page
        // from its payload, so the page's rendered HTML would go unused.
        const farmPayloadOnlyNavigation =
          !farmSharedCacheableRoute &&
          shouldHydrateLayout &&
          route.serverTree === true &&
          !route.shouldHydrate &&
          request.headers.get("f-render") === "tree";
        // A navigation the browser streams marks where each React flush ends, so the browser
        // shows the page before its Suspense content arrives (FARM_FLUSH_MARKER). The marker
        // carries a random token sent in the F-Flush header: page content cannot forge one.
        // A page with defer() data arrives whole: the browser revives its props from the
        // snapshot after the body, which a shell swapped in first would not have yet.
        const farmFlushToken =
          request.headers.get("f-stream") === "flush" && farmDeferredData.records.length === 0
            ? createFarmFlushToken()
            : "";`
            : `const farmLayoutKeyOf = getFarmDynamicLayoutKey;
        const farmPayloadOnlyNavigation = false;
        // ${
          isReactRenderer(config.renderer)
            ? `As in islands mode. A page with route slots or defer() data, or one that hydrates as a
        // whole, arrives whole. Any other request gets a document. The layouts that hydrate in it do so
        // where its shell ends, which a mark tells the client ("shell"), so that slow content holds up
        // nothing else. Islands that the page has without a tree hydrate at the end.
        const farmFlushToken =
          farmDeferredData.records.length > 0 || routeSlotPayload.length > 0 || route.shouldHydrate
            ? ""
            : request.headers.get("f-stream") === "flush"
              ? createFarmFlushToken()
              : shouldHydrateLayout && !pprCacheKey && !getFarmI18nSnapshot()${startsPagesEarly ? " &&\n                (route.serverTree === true || !route.islands)" : ""}
                ? "shell"
                : "";`
            : `Only React's stream can be split.
        const farmFlushToken = "";`
        }`
        }
        const renderPageElement = async () => {
${
  farmIslandsMode
    ? `            // The browser chooses which layouts it says it keeps, so a kept layout still runs: a
            // guard in it decides this request. Only its markup is left out. A layout that fails
            // here renders whole, so notFound() and redirect() answer as on any other request.
            let farmKeptRender = null;
            if (farmKeptLayouts > 0) {
              farmKeptRender = await farmKeptLayoutsRender(
                ReactDOMServer, applicableLayouts, farmKeptLayouts, params
              );
              // Only a navigation that streams can show the page before these layouts are done.
              const waits = !farmFlushToken || farmSharedCacheableRoute || pprCacheKey || getFarmI18nSnapshot();
              if (!farmKeptRender || (waits && (await farmKeptRender.late))) {
                farmKeptRender = null;
                farmKeptLayouts = 0;
                pprCanCache = false;
              }
            }
`
    : ""
}
            // First, render the page content
            let pageElement;

            // Only genuinely async components are executed directly; source
            // sniffing is unsound because any sync component whose source
            // contains "async" (e.g. an async event handler) would be called
            // outside React, breaking hooks and re-running side effects.
            // Errors, including redirect/notFound controls, propagate to the
            // outer request handler exactly like sync render errors.
            if (typeof PageComponent === "function" && PageComponent.constructor.name === "AsyncFunction") {
              const result = await PageComponent(pageProps);
              // Anything else (text, a number, null) renders as the renderer renders a child,
              // as in development.
              pageElement = React.isValidElement(result)
                ? result
                : React.createElement(React.Fragment, null, result);
            } else {
              // Sync component - create element directly
              pageElement = React.createElement(PageComponent, pageProps);
            }${
              pageRoutes.some((page) => page.loadingModulePath)
                ? `

            // As in development, and as the browser builds a page that hydrates.
            if (route.loading?.default) {
              pageElement = React.createElement(
                React.Suspense,
                { fallback: React.createElement(route.loading.default, pageProps) },
                pageElement,
              );
            }`
                : ""
            }

            if (route.shouldHydrate && !shouldHydrateLayout) {
              pageElement = wrapFarmRouteClientGraph(wrapFarmIslandIntegrationProviders(pageElement));
            } else if (shouldHydrateLayout && !route.shouldHydrate) {
              pageElement = route.serverTree
                ? await renderFarmRouteServerTree(
                    pageElement,
                    farmPayloadOnlyNavigation ? { payloadOnly: true } : undefined,
                  )
                : isolateFarmRouteServerPage(pageElement);
            }

            pageElement = React.createElement(
              "div",
              {
                id: "__farm_page__",
                "data-farm-segment": "page",
                "data-farm-client": route.shouldHydrate ? "true" : "false",
                ...(shouldHydrateLayout
                  ? { "data-farm-layout-client": "true" }
                  : {}),
                "data-farm-island": "page",
                "data-farm-island-strategy": hydrationIslandStrategy,
                style: { display: "contents" },
              },
              pageElement,
            );

            ${isReactRenderer(config.renderer) ? "if (route.shouldHydrate && !shouldHydrateLayout) pageElement = markPagePosition(React, pageElement);" : ""}
            // Wrap with layouts (from innermost to outermost)
            // Layouts are sorted by depth (root first), so we process in reverse
            let wrappedElement = pageElement;
            for (let i = applicableLayouts.length - 1; i >= 0; i--) {
              const layout = applicableLayouts[i];
              const LayoutComponent = layout.module.default;
              // Islands mode: a layout the browser keeps sends only its boundary, so the client
              // knows where the rest goes. The root layout always renders: it may own the document.
              if (LayoutComponent && i > 0 && i < farmKeptLayouts) {
                wrappedElement = React.createElement(
                  "div",
                  {
                    "data-farm-layout-boundary": "true",
                    "data-farm-layout-pattern": layout.pattern,
                    "data-farm-layout-key": farmLayoutKeyOf(layout.pattern, params),
                    "data-farm-layout-kept": "true",
                    style: { display: "contents" },
                  },
                  wrappedElement,
                );
                continue;
              }
              if (LayoutComponent) {
                const slotProps = {};
                for (const slot of renderedRouteSlots) {
                  if ((slot.ownerDirectory || slot.ownerPattern) !== layout.pattern) continue;
                  slotProps[slot.name] = React.createElement(
                    "div",
                    {
                      id: slot.containerId,
                      "data-farm-route-slot": slot.name,
                      "data-farm-slot-owner": slot.ownerPattern,
                    },
                    slot.hydrates
                      ? wrapFarmRouteClientGraph(
                          wrapFarmIslandIntegrationProviders(
                            React.createElement(slot.module.default, slot.props),
                          ),
                        )
                      : shouldHydrateLayout
                        ? isolateFarmRouteServerPage(React.createElement(slot.module.default, slot.props))
                        : React.createElement(slot.module.default, slot.props),
                  );
                }
                // A layout that the browser rebuilds around the page from its server tree. Its
                // module stays on the server.
                wrappedElement = layout.serverTree && shouldHydrateLayout
                  ? await renderFarmServerTreeLayout(
                      LayoutComponent,
                      { params },
                      { children: wrappedElement, ...slotProps },
                      layout.pattern,
                    )
                  : React.createElement(LayoutComponent, {
                      children: wrappedElement,
                      params,
                      ...slotProps,
                    });
                // A layout chain that hydrates renders whole anyway: it has no key.
                wrappedElement = createFarmLayoutBoundary(
                  React,
                  layout.pattern,
                  shouldHydrateLayout ? undefined : farmLayoutKeyOf(layout.pattern, params),
                  wrappedElement,
                );
              }
            }

          if (shouldHydrateLayout) {
            wrappedElement = wrapFarmRouteClientGraph(wrappedElement);
          }

          ${isReactRenderer(config.renderer) ? "if (route.shouldHydrate && !shouldHydrateLayout) wrappedElement = markLayoutPosition(React, wrappedElement);" : ""}
          wrappedElement = wrapWithFarmIntegrationProviders(wrappedElement);${
            farmStaticPagesBuild
              ? `
          // experimental.staticPages: the build judges a candidate by every read of its render, so
          // the render waits for its Suspense boundaries instead of returning at the shell. A
          // boundary that fails keeps the page on the server rather than in the file.
          if (
            farmStaticPagesPrerendering &&
            !resolveRouteRenderingView(route).ssg &&
            canRenderFarmElementWhenAllReady(ReactDOMServer)
          ) {
            const renderErrors = [];
            const html = await renderFarmElementWhenAllReady(
              ReactDOMServer,
              typeof farmIslandsRender === "function"
                ? farmIslandsRender(wrappedElement)
                : wrappedElement,
              renderErrors,
            );
            if (renderErrors.length > 0) throw renderErrors[0];
            return { html, shellHtml: html, streamErrors: [] };
          }`
              : ""
          }
          ${
            farmIslandsMode
              ? `const rendered = await renderFarmElement(ReactDOMServer, wrappedElement, route.pattern, farmFlushToken);
          return farmKeptRender && (farmKeptRender.pending || (await farmKeptRender.late))
            ? awaitFarmKeptLayouts(rendered, farmKeptRender, farmFlushToken)
            : rendered;`
              : `return renderFarmElement(ReactDOMServer, wrappedElement, route.pattern, farmFlushToken);`
          }
        };
        // The head elements a component rendered go to the document's head (takeFarmRenderedHead).
        const renderedPage = takeFarmRenderedHead(${
          hasMiddlewareRuntime
            ? `await _runWithMiddlewareData(middlewareData, () =>
          _runWithMiddlewareContext(middlewareContext, renderPageElement)
        )`
            : "await renderPageElement()"
        });

        // A completed document is not a reusable PPR shell: it already contains
        // the request's resolved Suspense content. Until the production runtime
        // can persist and resume the partial shell itself, buffer streamed PPR
        // responses for late status errors but do not cache their dynamic HTML.
        let shouldCachePPRShell = Boolean(pprCacheKey && !renderedPage.stream);
        if (!shouldCachePPRShell && pprCacheKey) {
          pprCanCache = false;
          if (hasActiveFarmEvents()) {
            emitFarmEvent({
              type: "ppr.shell.bypass",
              route: pathname,
              reason: "suspense-stream",
            });
            emitFarmEvent({ type: "cache.bypass", route: pathname, reason: "suspense-stream" });
          }
        }
        
        // Collect static and generated metadata from layouts and page.
        // Later entries override earlier entries, matching the development renderer.
        const canCacheStaticRouteMetadata =
          !routeStateRejected &&
          applicableLayouts.length <= 8 &&
          typeof route.module.generateMetadata !== "function" &&
          typeof route.module.generateViewport !== "function" &&
          applicableLayouts.every(
            (layout) =>
              typeof layout.module.generateMetadata !== "function" &&
              typeof layout.module.generateViewport !== "function",
          );
        let mergedMetadata =
          canCacheStaticRouteMetadata && route.__farmStaticMergedMetadata;
        let renderedMetadata =
          canCacheStaticRouteMetadata &&
          route.pattern === pathname &&
          !farmLocaleResolution?.locale &&
          route.__farmStaticRenderedMetadata;
        if (!renderedMetadata) {
          if (!mergedMetadata) {
            mergedMetadata = {};
            for (const layout of applicableLayouts) {
              mergedMetadata = mergeMetadata(mergedMetadata, layout.module.metadata);
              if (typeof layout.module.generateMetadata === "function") {
                mergedMetadata = mergeMetadata(
                  mergedMetadata,
                  await layout.module.generateMetadata({ params: pageProps.params }),
                );
              }
              mergedMetadata = await mergeModuleViewport(mergedMetadata, layout.module, {
                params: pageProps.params,
              });
            }
            mergedMetadata = mergeMetadata(mergedMetadata, pageMetadata);
            if (!routeStateRejected && typeof route.module.generateMetadata === "function") {
              mergedMetadata = mergeMetadata(
                mergedMetadata,
                await route.module.generateMetadata(pageProps),
              );
            }
            mergedMetadata = await mergeModuleViewport(
              mergedMetadata,
              routeStateRejected ? { viewport: route.module.viewport } : route.module,
              pageProps,
            );
            if (canCacheStaticRouteMetadata) {
              route.__farmStaticMergedMetadata = mergedMetadata;
            }
          }

          let hasDynamicHeadEntries = false;
          if (!mergedMetadata.manifest) {
            const manifestMatch = getMatchingApplicationMetadataRoute(routePathname, "manifest");
            if (manifestMatch) {
              hasDynamicHeadEntries = true;
              mergedMetadata = {
                ...mergedMetadata,
                manifest: createApplicationMetadataHref(
                  manifestMatch,
                  farmLocaleResolution?.locale,
                ),
              };
            }
          }

          for (const kind of ["opengraph", "twitter"]) {
            const imageMatch = getMatchingMetadataImage(routePathname, kind);
            if (imageMatch) {
              if (!hasDynamicHeadEntries) mergedMetadata = { ...mergedMetadata };
              hasDynamicHeadEntries = true;
              mergedMetadata = addMetadataImageReference(
                mergedMetadata,
                createMetadataImageReference(imageMatch, farmLocaleResolution?.locale),
              );
            }
          }
          ${
            config.md?.enabled
              ? `
          if (!hasDynamicHeadEntries) mergedMetadata = { ...mergedMetadata };
          mergedMetadata = addMetadataMarkdownAlternate(
            mergedMetadata,
            getFarmMarkdownAlternatePath(farmMarkdownConfig, pathname, { routePathname: getFarmRoutePathname }),
          );`
              : ""
          }
          renderedMetadata = renderMetadataHead(mergedMetadata, { pathname, jsonLd: ${JSON.stringify(config.agent?.jsonLd ?? false)} });
          if (
            canCacheStaticRouteMetadata &&
            !hasDynamicHeadEntries &&
            !mergedMetadata.metadataBase &&
            route.pattern === pathname &&
            !farmLocaleResolution?.locale
          ) {
            route.__farmStaticRenderedMetadata = renderedMetadata;
          }
        }

        // headers(), cookies(), or getCurrentRequest() read during the render,
        // in the page, a layout, metadata, or anything they import, makes this
        // HTML one visitor's: never a shared PPR shell or CDN response.
        const renderReadRequest = _getRequestReadCount() !== requestReadsBeforeRender;
        if (renderReadRequest && shouldCachePPRShell) {
          shouldCachePPRShell = false;
          pprCanCache = false;
          if (hasActiveFarmEvents()) {
            emitFarmEvent({ type: "ppr.shell.bypass", route: pathname, reason: "request-read" });
            emitFarmEvent({ type: "cache.bypass", route: pathname, reason: "request-read" });
          }
        }
        // An auth helper or integration client read this visitor's cookies: the shell a later
        // visitor gets must come from one without them.
        const renderReadCookies = () =>
          _getRequestCookieReadCount() !== requestCookieReadsBeforeRender;
        if (shouldCachePPRShell && pprVisitorCookies && renderReadCookies()) {
          shouldCachePPRShell = false;
          pprCanCache = false;
          if (hasActiveFarmEvents()) {
            emitFarmEvent({ type: "ppr.shell.bypass", route: pathname, reason: "cookie" });
            emitFarmEvent({ type: "cache.bypass", route: pathname, reason: "cookie" });
          }
        }

        const title = renderedMetadata.title;
        const metaTags = renderedMetadata.tags;
        const hasFavicon = renderedMetadata.hasFavicon;
        const viewportTags = renderedMetadata.viewport;

        const hasPrivateRequestHeaders = hasPrivateFarmRequestHeaders(
          request,
          farmLocaleResolution,
        );
        const hasRequestScopedRender = Boolean(
          pageStatus >= 400 ||${farmIslandsMode ? "\n          farmKeptLayouts > 0 ||\n          farmPayloadOnlyNavigation ||" : ""}
          renderReadRequest ||
          request.headers.get("x-farm-intercept-from") ||
          hasPrivateRequestHeaders ||
          hasConfiguredRouteContext ||
          middlewareData?.size ||
          middlewareContext?.size
        );${
          farmStaticPagesBuild
            ? `
        // experimental.staticPages: the build prerenders a page that sets no rendering mode (any
        // prerendered page without static config is one) and writes it only if this render read
        // nothing of the request. Otherwise it answers why, in a type only the build reads.
        if (farmStaticPagesPrerendering && !resolveRouteRenderingView(route).ssg) {
          const farmStaticPageRefusal = pageStatus >= 400
            ? "it answered " + pageStatus
            : renderReadRequest
              ? "the render read the request's headers or cookies"
              : farmStaticPageReadQuery ||
                  _getRequestQueryReadCount() !== farmQueryReadsBeforeRender
                ? "the render read the query string, which a file ignores"
              : renderReadCookies()
                ? "the render read cookies through a helper, such as an auth or api client"
                : middlewareData?.size || middlewareContext?.size
                  ? "middleware passed it data"
                  : hasConfiguredRouteContext
                    ? "the app defines a route context"
                    : "";
          if (farmStaticPageRefusal) {
            return new Response(farmStaticPageRefusal, {
              headers: { "Content-Type": ${JSON.stringify(FARM_STATIC_PAGE_REFUSAL_TYPE)} },
            });
          }
        }`
            : ""
        }
        if (farmRouteRuleCached && (renderedPage.stream || hasRequestScopedRender)) {
          // The route rule's cache refuses a private page: say why it renders on every request.
          emitFarmEvent({
            type: "cache.bypass",
            route: pathname,
            reason: pageStatus >= 400
              ? "error-status"
              : renderReadRequest
                ? "request-read"
                : middlewareData?.size || middlewareContext?.size
                  ? "middleware-data"
                  : hasConfiguredRouteContext
                    ? "route-context"
                    : renderedPage.stream
                      ? "suspense-stream"
                      : "request-scoped",
          });
        }
        const sharedCacheControl = getRouteSharedCacheControl(route, pprCanCache);
        const responseHeaders = {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": sharedCacheControl,
          ...(farmFontPreloadHeader ? { "Link": farmFontPreloadHeader } : {}),
          ...(pprConfig.enabled ? getPPRHeaders(pprCanCache ? "miss" : "bypass", pprConfig) : {}),
        };
        // An error status or a request-scoped render is never shareable, even when
        // the PPR shell headers would otherwise grant a shared max-age.
        if (
          renderedPage.stream ||
          hasRequestScopedRender ||
          (!sharedCacheControl && !farmRouteRuleCached)
        ) {
          responseHeaders["Cache-Control"] = "private, no-store";
        } else if (responseHeaders["Cache-Control"] == null) {
          // A page with no policy of its own under a swr or cache route rule: the rule's cache
          // stores it and sends the rule's Cache-Control.
          delete responseHeaders["Cache-Control"];
        }
        const farmI18nSnapshot = getFarmI18nSnapshot();${
          appliesIsrRules
            ? `
        if (
          farmRouteRuleCacheControl &&
          !sharedCacheControl &&
          !farmRouteRuleCached &&
          !renderedPage.stream &&
          !hasRequestScopedRender &&
          !renderReadCookies()
        ) {
          responseHeaders["Cache-Control"] = farmRouteRuleCacheControl;
        }`
            : ""
        }${
          farmIslandsMode
            ? `
        // Islands mode: a navigation that names the values it holds, or the layouts it shows,
        // gets HTML without them.
        responseHeaders["Vary"] = farmSharedCacheableRoute
          ? "F-Layouts"
          : "F-Values, F-Layouts, F-Render, F-Stream";`
            : ""
        }
        let html = renderedPage.html;
        
        // Check if the layout already rendered a full HTML document
        const initialHtml = html !== undefined ? html : renderedPage.shellHtml || "";
        const hasFullDocument = opensFarmFullDocument(initialHtml);
        const farmDocumentLayouts = hasFullDocument
          ? nameFarmDocumentLayouts(initialHtml, farmLayoutKeyOf, params)
          : "";

        const rendererHead = renderedPage.head || "";
        const rendererHasTitle = /<title[\\s>]/i.test(rendererHead);
        // First <title> wins: the fallback framework title yields to a
        // renderer-emitted one; explicit metadata titles still come first.
        const suppressDefaultTitle =
          !renderedMetadata.hasExplicitTitle && rendererHasTitle;
        // Set once the whole document is rendered: whether it starts with the boot entry, which
        // preloads nothing.
        let farmBootsClient = false;
        // A document something hydrates over holds the clicks and submits made before it hydrates,
        // for the client entry to replay, as development does. One that starts with the boot entry
        // holds its own.
        const farmHydratesRoot = route.shouldHydrate || shouldHydrateLayout;
        const farmHoldsInteractions =
          farmHydratesRoot || renderedRouteSlots.some(function(slot) { return slot.hydrates; });${
            startsPagesEarly
              ? `
        const farmShowsIslands =
          route.islands || applicableLayouts.some((layout) => layout.islands);`
              : ""
          }
        // A client navigation swaps this document in without running its scripts. A route a
        // shared cache stores renders the same for every request.
        const farmNavigationRequest = ${
          farmIslandsMode
            ? `!farmSharedCacheableRoute &&
          (request.headers.has("f-stream") || request.headers.has("f-render"))`
            : "false"
        };
        // A streamed layout can supply its entire head before the first island arrives.
        const farmDeferRenderer = ${
          farmIslandsMode && !farmClientBoot
            ? `!renderedPage.stream && pageStatus === 200 &&
          !pprConfig.enabled && !farmKeptLayouts && routeSlotPayload.length === 0 &&
          canDeferFarmRenderer(html, farmRouteClientModules, farmNavigationRequest, farmHydratesRoot)`
            : "false"
        };
        const renderFarmPreHydrationHoldScript = function() {
          ${
            farmIslandsMode
              ? `// The boot entry holds them once it runs.
          if (farmBootsClient) {
            return farmNavigationRequest || !(farmHydratesRoot || html.includes("<f-island "))
              ? ""
              : stampFarmCspNonce(createBootClickHoldScript(
                  farmHydratesRoot ? (shouldHydrateLayout ? "root" : "__farm_page__") : ""
                )) + '\\n';
          }`
              : ""
          }
          // An island can be painted before the entry runs, even with both renderer files
          // preloaded. A stream can still add one after the head has gone out.
          const holdIslands = ${
            farmIslandsMode
              ? `!farmNavigationRequest && !farmDeferRenderer &&
            (renderedPage.stream || html?.includes("<f-island "))`
              : startsPagesEarly
                ? `farmShowsIslands && (renderedPage.stream || html?.includes("<f-island "))`
                : "false"
          };
          if (!farmHoldsInteractions && !holdIslands) return "";
          return stampFarmCspNonce(createPreHydrationClickQueueScript(
            farmHoldsInteractions ? "document" : "islands"
          )) + '\\n';
        };
        // A layout's own <html> document with Farm's head assets merged in and the #root the client
        // hydrates opening its body: the whole document, or a streamed one's opening.
        // \`listed\` collects what the head preloads, for a streamed body's preloads.
        const composeFarmFullDocument = function(markup, listed) {
          // A refresh updates such a layout from a copy of its markup, unless the browser renders it.
          const farmDocumentShellScript = shouldHydrateLayout || farmNavigationRequest
            ? ""
            : stampFarmCspNonce(FARM_DOCUMENT_SHELL_SCRIPT) + "\\n";
          let headTarget = ensureFarmDocumentHead(markup);
          if (farmDocumentLayouts) {
            headTarget = headTarget.replace(/<html\\b/i, function(open) { return open + farmDocumentLayouts; });
          }
          const closeHeadIdx = headTarget.indexOf("</head>");
          if (closeHeadIdx !== -1) {
            let headPart = addFarmFallbackIcon(headTarget.slice(0, closeHeadIdx + 7), hasFavicon);
            const tailPart = ensureFarmDocumentRoot(headTarget.slice(closeHeadIdx + 7));
            const headInject = renderFarmClientStylesheet(markup, farmRouteClientModules) +
              (farmBootsClient ? "" : renderFarmClientModulePreloads(markup, farmRouteClientModules, farmNavigationRequest, farmHydratesRoot, farmDeferRenderer, listed));
            const headCloseAssets = renderFarmRendererHydrationScript() + "\\n" + renderFarmPreHydrationHoldScript() + farmDocumentShellScript;
            headPart = headPart
              .replace(/<head([^>]*)>([\\s\\S]*?)<\\/head>/i, (match, attrs, headContent) => {
                const hasAuthoritativeTitle = renderedMetadata.hasExplicitTitle || rendererHasTitle;
                const strippedContent = "\\n  " + headInject + headContent + headCloseAssets;
                let nextHeadContent = hasAuthoritativeTitle
                  ? strippedContent.replace(/<title\\b[^>]*>[\\s\\S]*?<\\/title>\\s*/gi, "")
                  : strippedContent;
                if (renderedMetadata.hasExplicitTitle) {
                  nextHeadContent += "\\n  <title>" + title + "</title>";
                }
                if (metaTags) nextHeadContent += metaTags;
                const effectiveRendererHead = renderedMetadata.hasExplicitTitle
                  ? rendererHead.replace(/<title\\b[^>]*>[\\s\\S]*?<\\/title>\\s*/gi, "")
                  : rendererHead;
                if (effectiveRendererHead) nextHeadContent += "\\n  " + effectiveRendererHead;
                return "<head" + attrs + ">" + nextHeadContent + (nextHeadContent === strippedContent ? "" : "\\n") + "</head>";
              });
            headPart = ensureFarmDocumentMeta(headPart, viewportTags);
            if (!headPart.trimStart().startsWith("<!DOCTYPE") && !/^\\s*<!doctype/i.test(headPart)) {
              headPart = "<!DOCTYPE html>\\n" + headPart;
            }
            return headPart + tailPart;
          }
          let composed = addFarmFallbackIcon(
            ensureFarmDocumentRoot(headTarget),
            hasFavicon,
          );
          composed = composed
            .replace(/<head([^>]*)>/i, function(match, attrs) { return '<head' + attrs + '>\\n  ' + renderFarmClientStylesheet(composed, farmRouteClientModules) + (farmBootsClient ? "" : renderFarmClientModulePreloads(composed, farmRouteClientModules, farmNavigationRequest, farmHydratesRoot, farmDeferRenderer, listed)); })
            .replace(/<\\/head>/i, () => renderFarmRendererHydrationScript() + '\\n' + renderFarmPreHydrationHoldScript() + farmDocumentShellScript + '</head>')
            .replace(/<head([^>]*)>([\\s\\S]*?)<\\/head>/i, (match, attrs, headContent) => {
              const hasAuthoritativeTitle = renderedMetadata.hasExplicitTitle || rendererHasTitle;
              let nextHeadContent = hasAuthoritativeTitle
                ? headContent.replace(/<title\\b[^>]*>[\\s\\S]*?<\\/title>\\s*/gi, "")
                : headContent;
              if (renderedMetadata.hasExplicitTitle) {
                nextHeadContent += "\\n  <title>" + title + "</title>";
              }
              if (metaTags) nextHeadContent += metaTags;
              const effectiveRendererHead = renderedMetadata.hasExplicitTitle
                ? rendererHead.replace(/<title\\b[^>]*>[\\s\\S]*?<\\/title>\\s*/gi, "")
                : rendererHead;
              if (effectiveRendererHead) nextHeadContent += "\\n  " + effectiveRendererHead;
              return nextHeadContent === headContent
                ? match
                : "<head" + attrs + ">" + nextHeadContent + "\\n</head>";
            });
          composed = ensureFarmDocumentMeta(composed, viewportTags);
          if (!composed.trim().startsWith('<!DOCTYPE')) {
            composed = '<!DOCTYPE html>\\n' + composed;
          }
          return composed;
        };

        // Stream a suspended body as soon as React's shell is ready, a layout's own <html> document
        // included. Localized documents and cacheable PPR shells still use the buffered path
        // because they require whole-document transformation, and so does the anonymous check
        // behind a page's Markdown source: there, a redirect() under a loading boundary must still
        // decide the status.
        if (
          pageStatus === 200 &&
          renderedPage.stream &&
          !farmI18nSnapshot &&
          !pprCacheKey &&
          !_isFarmMarkdownPageCheck(request.headers.get(FARM_MARKDOWN_PAGE_CHECK_HEADER))
        ) {
          const farmThemeDocument = ${
            hasThemeRuntime
              ? `createFarmThemeDocumentParts(
            farmThemeConfig,
            farmResolvedRuntimeConfig.basePath,
            getFarmTheme(request)
          )`
              : '{ attributes: "", head: "" }'
          };
          // The page's client data and entry. A page of islands starts the client while the body
          // streams (an async entry right after <body>), so islands that arrive early hydrate
          // before slow Suspense content resolves, and so does every page in islands mode. A page
          // that hydrates as one root has them at the end.
          const farmClientScripts = function(early) {
            return '  ' + renderFarmClientBootstrapScript(
              pageProps.__farmCanonicalPath,
              farmDeferredData.data.slots,
              farmDeferredData.data.page,
              routePathname
            ) + '\\n' +
              '  ' + renderFarmClientEntryScript(early) + '\\n';
          };
          // Written as the stream ends, when the values the page read have settled.
          const farmDeferredDataScript = function() {
            const script = renderFarmDeferredDataScript(farmDeferredData.records);
            return script ? '  ' + script + '\\n' : '';
          };
          const farmEarlyClientScripts = ${
            farmIslandsMode
              ? "farmClientScripts(true)"
              : isReactRenderer(config.renderer)
                ? `farmFlushToken${
                    startsPagesEarly
                      ? " ||\n            (farmShowsIslands && !farmHydratesRoot && routeSlotPayload.length === 0)"
                      : ""
                  }
            ? farmClientScripts(true)
            : ""`
                : '""'
          };
          // The head goes out before the body: the body's islands, server trees and action
          // references get their preloads as they stream, leaving out what the head lists.
          const farmHeadPreloads = new Set();
          const farmBodyPreloads = ${
            farmIslandsMode
              ? `farmClientModulePreloads && !farmNavigationRequest &&
            !(farmSecurityConfig.csp && farmSecurityConfig.csp.nonce)
            ? createFarmStreamedModulePreloads(farmHeadPreloads)
            : undefined`
              : "undefined"
          };
          const streamPrefix = '<!DOCTYPE html>\\n<html lang="en">\\n<head>\\n' +
            farmThemeDocument.head + '\\n' +
            '  <meta charset="utf-8">\\n' +
            '  ' + viewportTags + '\\n' +
            (hasFavicon ? '' : '  ' + farmFallbackIconLink + '\\n') +
            (suppressDefaultTitle ? '' : '  <title>' + title + '</title>') + metaTags + '\\n' +
            '  ' + renderFarmClientStylesheet(null, farmRouteClientModules) + '\\n' +
            // After the app's stylesheet, so one that the page brings wins over it.
            (rendererHead ? '  ' + rendererHead + '\\n' : '') +
            '  <link rel="modulepreload" href="/__farm_client_js_src__">' + renderFarmClientModulePreloads(null, farmRouteClientModules, false, farmHydratesRoot, false, farmHeadPreloads) + '\\n' +
            renderFarmRendererHydrationScript() + '\\n' +
            renderFarmPreHydrationHoldScript() +
            '</head>\\n<body>\\n' + farmEarlyClientScripts + '  <div id="root">';
          const streamClientScripts = farmEarlyClientScripts ? '' : farmClientScripts();
          const streamSuffix = function() {
            return '</div>\\n' + farmDeferredDataScript() + streamClientScripts + '</body>\\n</html>';
          };
          const themedStreamPrefix = streamPrefix.replace(
            '<html lang="en">',
            () => '<html lang="en"' + farmThemeDocument.attributes + '>'
          );
          const lateNavigationRecovery = async function() {
              // A redirect()/notFound() after the 200 shell went out can only
              // be recovered in the document.
              const lateNavigationError = renderedPage.streamErrors.find(function(error) {
                return isFarmRedirectError(error) || isFarmNotFoundError(error);
              });
              if (!lateNavigationError) return "";
              if (isFarmRedirectError(lateNavigationError)) {
                return createLateRedirectRecovery(
                  getFarmRedirectError(lateNavigationError).url
                );
              }
              try {
                return createLateNotFoundRecovery(
                  farmNotFoundStyleTag + await renderFarmCompleteDocument(
                    ReactDOMServer,
                    wrapWithFarmIntegrationProviders(createFarmNotFoundElement(pathname)),
                    "not-found-recovery"
                  )
                );
              } catch (error) {
                // The layouts are already in the shell; a not-found page that
                // needs their context cannot render alone, so use Farm's.
                console.warn("not-found page could not render outside its layout, using Farm's:", error);
                return createLateNotFoundRecovery(
                  DEFAULT_NOT_FOUND_STYLE_TAG + await ReactDOMServer.renderToString(
                    createFarmDefaultNotFoundElement(),
                    getFarmRendererRenderOptions()
                  )
                );
              }
            };
          const onStreamComplete = function() {
              if (pprBypassReason === "refresh") {
                emitFarmEvent({
                  type: "ppr.refresh.complete",
                  route: pathname,
                  durationMs: Date.now() - requestStartTime,
                });
              }
              emitFarmEvent({
                type: "render.complete",
                route: pathname,
                pathname,
                status: pageStatus,
                durationMs: Date.now() - requestStartTime,
              });
            };
          const streamedDocument = hasFullDocument
            ? createFarmFullDocumentStream(
                renderedPage.stream,
                function(opening) {
                  // Farm's wrappers and the head elements React hoisted ahead of the layout's <html>.
                  const peeled = peelFarmDocumentPrefix(opening);
                  const start = opening.search(/<!doctype|<html[\\s>]/i);
                  return ${
                    hasThemeRuntime
                      ? `applyFarmThemeDocument(
                    composeFarmFullDocument(
                      restoreFarmHoistedHead(opening.slice(Math.max(start, 0)), peeled.hoisted),
                      farmHeadPreloads
                    // The client entry arrives last: fetch it while the body streams.
                    ).replace(/<\\/head>/i, function() {
                      return '  <link rel="modulepreload" href="/__farm_client_js_src__">\\n</head>';
                    }).replace(/<body\\b[^>]*>/i, function(open) {
                      return open + (farmEarlyClientScripts ? '\\n' + farmEarlyClientScripts : '');
                    }),
                    farmThemeConfig,
                    farmResolvedRuntimeConfig.basePath,
                    getFarmTheme(request)
                  )`
                      : `composeFarmFullDocument(
                    restoreFarmHoistedHead(opening.slice(Math.max(start, 0)), peeled.hoisted),
                    farmHeadPreloads
                  // The client entry arrives last: fetch it while the body streams.
                  ).replace(/<\\/head>/i, function() {
                    return '  <link rel="modulepreload" href="/__farm_client_js_src__">\\n</head>';
                  }).replace(/<body\\b[^>]*>/i, function(open) {
                    return open + (farmEarlyClientScripts ? '\\n' + farmEarlyClientScripts : '');
                  })`
                  };
                },
                async function(rootOpened) {
                  return (await lateNavigationRecovery()) +
                    (rootOpened ? '</div>\\n' : '') +
                    farmDeferredDataScript() +
                    (farmEarlyClientScripts ? '' : farmClientScripts());
                },
                onStreamComplete,
                farmBodyPreloads
              )
            : createFarmDocumentStream(
                renderedPage.stream,
                themedStreamPrefix,
                async function() {
                  return (await lateNavigationRecovery()) + streamSuffix();
                },
                onStreamComplete,
                farmBodyPreloads
              );
          return applyProductionMiddlewareHeaders(farmOwnedResponse(streamedDocument, {
            status: pageStatus,
            headers: {
              ...responseHeaders,
              "x-farm-preload-streaming": "1",
              ...(farmFlushToken && farmFlushToken !== "shell" ? { "F-Flush": farmFlushToken } : {}),
            },
          }), middlewareHeaders);
        }

        if (html === undefined) {
          html = await new Response(renderedPage.stream).text();
          if (renderedPage.streamErrors.length > 0) {
            throw renderedPage.streamErrors[0];
          }
        }
        // A route that hydrates as one root starts with the boot entry only when that root waits.
        farmBootsClient = farmDocumentBootsClient(
          html,
          (farmHydratesRoot && !route.rootStrategy) || Boolean(pprCacheKey),
          routeSlotPayload
        );
        const farmEntryScript = farmBootsClient
          ? renderFarmClientBootScript(
              farmHydratesRoot ? (shouldHydrateLayout ? "root" : "__farm_page__") : "",
              route.rootStrategy,
              html,
              farmRouteClientModules,
              farmNavigationRequest
            )
          : renderFarmClientEntryScript(false, farmDeferRenderer);

        let fullHtml;
        if (hasFullDocument) {
          // Layout provides full HTML structure - inject CSS and client script
          fullHtml = composeFarmFullDocument(extractFarmFullDocument(html) || html);
          const bodyInjection = '  ' + renderFarmClientBootstrapScript(
            pageProps.__farmCanonicalPath,
            farmDeferredData.data.slots,
            farmDeferredData.data.page,
            routePathname
          ) + renderFarmDeferredDataScript(farmDeferredData.records) + '\\n' +
            '  ' + farmEntryScript + '\\n';
          const bodyCloseIdx = fullHtml.lastIndexOf("</body>");
          fullHtml = bodyCloseIdx !== -1
            ? fullHtml.slice(0, bodyCloseIdx) + bodyInjection + fullHtml.slice(bodyCloseIdx)
            : fullHtml.replace(
                /<\\/body>/i,
                () => bodyInjection + '</body>'
            );
        } else {
          // No layout with full document - wrap in HTML structure
          fullHtml = \`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  \${viewportTags}
  \${hasFavicon ? "" : farmFallbackIconLink}
  \${suppressDefaultTitle ? "" : "<title>" + title + "</title>"}\${metaTags}
  \${renderFarmClientStylesheet(html, farmRouteClientModules)}\${rendererHead ? "\\n  " + rendererHead : ""}\${farmBootsClient ? "" : renderFarmClientModulePreloads(html, farmRouteClientModules, farmNavigationRequest, farmHydratesRoot, farmDeferRenderer)}
  \${renderFarmRendererHydrationScript()}
\${renderFarmPreHydrationHoldScript()}</head>
<body>
  <div id="root">\${html}</div>
  \${renderFarmClientBootstrapScript(pageProps.__farmCanonicalPath, farmDeferredData.data.slots, farmDeferredData.data.page, routePathname)}\${renderFarmDeferredDataScript(farmDeferredData.records)}
  \${farmEntryScript}
</body>
</html>\`;
        }
        fullHtml = applyFarmI18nDocument(
          fullHtml,
          pathname,
          farmI18nSnapshot,
          request,
          mergedMetadata
        );
        if (farmThemeConfig && farmThemeConfig.enabled !== false) {
          fullHtml = applyFarmThemeDocument(
            fullHtml,
            farmThemeConfig,
            farmResolvedRuntimeConfig.basePath,
            getFarmTheme(request)
          );
        }

        if (
          pageStatus === 200 &&
          shouldCachePPRShell &&
          pprCacheKey &&
          request.method.toUpperCase() !== "HEAD"
        ) {
          // The theme document above reads the theme cookie too. A render that read cookies
          // stores what a visitor without them sees, and only from such a visitor.
          const shellReadCookies = renderReadCookies();
          if (shellReadCookies && pprVisitorCookies) {
            if (hasActiveFarmEvents()) {
              emitFarmEvent({ type: "ppr.shell.bypass", route: pathname, reason: "cookie" });
              emitFarmEvent({ type: "cache.bypass", route: pathname, reason: "cookie" });
            }
          } else {
            const storedShell = await pprShellWrite?.commit(pprCacheKey, {
              html: fullHtml,
              ...(shellReadCookies ? {} : { cookieIndependent: true }),
            });
            if (storedShell && hasActiveFarmEvents()) {
              emitFarmEvent({
                type: "ppr.shell.cached",
                route: pathname,
                key: pprCacheKey,
                revalidate: pprConfig.revalidate,
              });
            }
          }
        }

        if (pprBypassReason === "refresh" && hasActiveFarmEvents()) {
          emitFarmEvent({
            type: "ppr.refresh.complete",
            route: pathname,
            durationMs: Date.now() - requestStartTime,
          });
        }

        if (hasActiveFarmEvents()) {
          emitFarmEvent({
            type: "render.complete",
            route: pathname,
            pathname,
            status: pageStatus,
            durationMs: Date.now() - requestStartTime,
          });
        }

        const preloadMarker = getFarmBufferedPreloadMarker(fullHtml);
        const canSkipPreloadHeader =
          preloadMarker === "none" &&
          !farmFontPreloadHeader &&
          !middlewareHeaders &&
          configuredHeaderRoutes.length === 0 &&
          !farmPluginRuntime;
        const pageResponseHeaders = canSkipPreloadHeader
          ? {
              ...responseHeaders,
              ...(farmCacheGuard.deploymentPage ? { [FARM_DEPLOYMENT_ID_HEADER]: farmDeploymentId } : {}),
            }
          : {
              ...responseHeaders,
              "x-farm-preload-buffered": preloadMarker,
              ...(farmCacheGuard.deploymentPage ? { [FARM_DEPLOYMENT_ID_HEADER]: farmDeploymentId } : {}),
            };
        if (farmCacheGuard.deploymentPage) farmCacheGuard.deploymentHeaderWritten = true;
        const pageResponse = farmOwnedHtmlResponse(
          fullHtml,
          {
            status: pageStatus,
            headers: pageResponseHeaders,
          }
        );
        if (canSkipPreloadHeader) farmNoPreloadResponses.add(pageResponse);
        return rememberFarmBufferedHtml(applyProductionMiddlewareHeaders(pageResponse, middlewareHeaders), fullHtml);
      }
    } catch (error) {
      // A Response the page, a layout, or generateMetadata throws answers the request as it is
      // (a 3xx redirect, a 401 with its WWW-Authenticate), as development sends it.
      if (error instanceof Response) {
        emitFarmEvent({
          type: "render.complete",
          route: pathname,
          pathname,
          status: error.status,
          durationMs: Date.now() - requestStartTime,
        });
        return applyProductionMiddlewareHeaders(error, middlewareHeaders);
      }

      if (isFarmRedirectError(error)) {
        const redirect = getFarmRedirectError(error);
        const redirectUrl =
          ${
            hasI18nRuntime
              ? "localizeFarmRedirectUrl(redirect.url, farmLocaleResolution?.locale, farmI18nConfig)"
              : "redirect.url"
          };
        emitFarmEvent({
          type: "route.redirect",
          from: pathname,
          to: redirectUrl,
          status: redirect.status,
        });
        emitFarmEvent({
          type: "render.complete",
          route: pathname,
          pathname,
          status: redirect.status,
          durationMs: Date.now() - requestStartTime,
        });
        return applyProductionMiddlewareHeaders(farmOwnedResponse(null, {
          status: redirect.status,
          headers: {
            Location: redirectUrl,
          },
        }), middlewareHeaders);
      }

      if (isFarmNotFoundError(error)) {
        return renderFarmNotFoundResponse();
      }

      emitFarmEvent({ type: "render.error", route: pathname, error });
      console.error("SSR Error:", error);
      return renderFarmErrorResponse(error, routePathname, params);
    } finally {
      pprShellWrite?.release();
    }
  }

${
  servesDefaultMCP
    ? `
  // agent.mcp: no app route answered /mcp, so the default read-only server may.
  if (
    normalizeRuntimePath(routePathname) === ${JSON.stringify(FARM_DEFAULT_MCP_PATH)} &&
    getFarmDefaultMCPServer()
  ) {
    return applyProductionMiddlewareHeaders(
      await handleFarmDefaultMCP(request),
      middlewareHeaders,
    );
  }
`
    : ""
}
  // 404 fallback - render proper HTML page
  return renderFarmNotFoundResponse();

  // Hoisted: a page that throws and a middleware failure answer with the same error
  // document. The error boundary and layouts are those of errorRoutePathname.
  async function renderFarmErrorResponse(error, errorRoutePathname, params, errorDirectory) {
    const errorStatus = resolveDefaultErrorStatus(error);
    const errorStatusText = getDefaultErrorStatusText(errorStatus);

    // A boundary fails when one of its layouts is what threw, or by itself: the next one above
    // renders then.
    for (const errorBoundaryMatch of getMatchingErrorBoundaries(errorRoutePathname)) {
      if (!errorBoundaryMatch.route.module?.default) continue;
      try {
        const searchParamsObj = searchParamsToObject(url.searchParams);
        const ErrorComponent = errorBoundaryMatch.route.module.default;
        const errorElement = React.createElement(ErrorComponent, {
          error,
          reset: function() {},
          params,
          search: searchParamsObj,
          searchParams: createFarmSearchParams(searchParamsObj),
          path: pathname,
          ...(middlewareData?.size ? { middleware: { data: middlewareData } } : {}),
        });

        // The boundary renders inside its own segment's layouts and those above it, never inside a
        // deeper layout: a layout below the boundary that throws would throw again inside it.
        const applicableLayouts = getApplicableLayouts(errorRoutePathname, errorDirectory).filter(
          function(layout) {
            return routeBoundaryCoversDirectory(layout.pattern, errorBoundaryMatch.route.pattern);
          }
        );
        const statusPage = await renderFarmStatusPage(
          errorElement,
          errorBoundaryMatch.route.status,
          applicableLayouts,
          params,
        );

        const renderErrorElement = () =>
          renderFarmCompleteDocument(
            ReactDOMServer,
            // Islands mode: the error document writes its islands' values, as a page does.
            typeof farmIslandsRender === "function"
              ? farmIslandsRender(statusPage.element)
              : statusPage.element,
            "error:" + errorBoundaryMatch.route.pattern
          );
        const errorHtml = ${
          hasMiddlewareRuntime
            ? `await _runWithMiddlewareData(middlewareData, () =>
          _runWithMiddlewareContext(middlewareContext, renderErrorElement)
        )`
            : "await renderErrorElement()"
        };
        const errorBaseDocument = applyFarmI18nDocument(
          createFarmErrorDocument(errorHtml, "Application Error", routePathname, statusPage, ${
            statusPagesRunInBrowser
              ? `statusPage.route && {
            __farmStatus: statusPage.route,
            params,
            search: searchParamsObj,
            searchParams: searchParamsObj,
            path: pathname,
            ...(statusPage.route.page ? { error: serializeFarmStatusError(error, errorHtml) } : {}),
            ...(statusPage.route.page && middlewareData?.size
              ? { middleware: { data: Object.fromEntries(middlewareData) } }
              : {}),
          }`
              : "undefined"
          }),
          pathname,
          getFarmI18nSnapshot(),
          request
        );
        const errorDocument = ${
          hasThemeRuntime
            ? `applyFarmThemeDocument(
          errorBaseDocument,
          farmThemeConfig,
          farmResolvedRuntimeConfig.basePath,
          getFarmTheme(request)
        )`
            : "errorBaseDocument"
        };
        emitFarmEvent({
          type: "render.complete",
          route: pathname,
          pathname,
          status: errorStatus,
          durationMs: Date.now() - requestStartTime,
        });
        return rememberFarmBufferedHtml(applyProductionMiddlewareHeaders(farmOwnedHtmlResponse(errorDocument, {
          status: errorStatus,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "private, no-store",
            "x-farm-preload-buffered": getFarmBufferedPreloadMarker(errorDocument),
          },
        }), middlewareHeaders), errorDocument);
      } catch (boundaryError) {
        console.error("Route error boundary failed:", boundaryError);
      }
    }

    const fallbackHtml = stampFarmCspNonce(createDefaultErrorMarkup({
      statusCode: errorStatus,
      statusText: errorStatusText,
      requestPath: pathname,
      method: request.method,
      development: false,
      mode: "production",
    }));
    const fallbackBaseDocument = applyFarmI18nDocument(
      createFarmErrorDocument(
        fallbackHtml,
        errorStatus + " - " + errorStatusText,
        routePathname
      ),
      pathname,
      getFarmI18nSnapshot(),
      request
    );
    const fallbackDocument = ${
      hasThemeRuntime
        ? `applyFarmThemeDocument(
      fallbackBaseDocument,
      farmThemeConfig,
      farmResolvedRuntimeConfig.basePath,
      getFarmTheme(request)
    )`
        : "fallbackBaseDocument"
    };
    return rememberFarmBufferedHtml(applyProductionMiddlewareHeaders(farmOwnedHtmlResponse(
      fallbackDocument,
      {
        status: errorStatus,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store",
          "x-farm-preload-buffered": getFarmBufferedPreloadMarker(fallbackDocument),
        },
      }
    ), middlewareHeaders), fallbackDocument);
  }
${
  hasMiddlewareRuntime
    ? `
  // A request no page answers fails with the JSON a throwing API route answers.
  function renderFarmErrorJSONResponse() {
    return applyProductionMiddlewareHeaders(farmOwnedResponse(
      JSON.stringify({ error: "Internal Server Error" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    ), middlewareHeaders);
  }
`
    : ""
}
  // Hoisted: page and middleware notFound() answer with the same page.
  async function renderFarmNotFoundResponse() {
  emitFarmEvent({ type: "route.notFound", pathname });
${
  farmRendererDisabled
    ? `
  // renderer: false has no pages to render, so a miss answers like an API miss.
  emitFarmEvent({
    type: "render.complete",
    route: pathname,
    pathname,
    status: 404,
    durationMs: Date.now() - requestStartTime,
  });
  return applyProductionMiddlewareHeaders(farmOwnedResponse(
    JSON.stringify({ error: "Not found", pathname }),
    { status: 404, headers: { "Content-Type": "application/json" } }
  ), middlewareHeaders);
`
    : ""
}
  // The not-found page is a page document: it names this deployment, and a navigation from
  // another deployment's page is refused, as for an app page.
  const farmNotFoundDeploymentMismatch = getFarmDeploymentMismatch(request, farmDeploymentId);
  if (farmNotFoundDeploymentMismatch) {
    return createFarmDeploymentMismatchResponse(farmNotFoundDeploymentMismatch);
  }
  farmCacheGuard.deploymentPage = true;
  // Agents that navigate in Markdown (a \`.md\` URL or \`Accept: text/markdown\`)
  // get a Markdown error body instead of the HTML not-found shell.
  if (farmRequestWantsMarkdown(pathname, request.headers.get("accept"))) {
    emitFarmEvent({
      type: "render.complete",
      route: pathname,
      pathname,
      status: 404,
      durationMs: Date.now() - requestStartTime,
    });
    return applyProductionMiddlewareHeaders(farmOwnedResponse(
      createFarmMarkdownErrorBody(404, pathname, applyFarmBasePath("/", farmResolvedRuntimeConfig.basePath)),
      {
        status: 404,
        headers: {
          "Content-Type": FARM_MARKDOWN_CONTENT_TYPE,
          "X-Farm-Markdown-Error": "404",
          "Cache-Control": "no-store",
        },
      }
    ), middlewareHeaders);
  }

  try {${
    farmStaticNotFoundBuild
      ? `
    const farmNotFoundRequestReads = _getRequestReadCount() + _getRequestCookieReadCount();`
      : ""
  }
    // No page matched, so a layout inside a route group cannot apply.
    const applicableLayouts = getApplicableLayouts("/", null);
    const statusPage = await renderFarmStatusPage(
      createFarmNotFoundElement(pathname),
      ${renderStatusPagePlan("not-found", notFoundPath)},
      applicableLayouts,
      {},
    );
    const notFoundProps = statusPage.route
      ? { __farmStatus: statusPage.route, params: {}, path: pathname, pathname }
      : undefined;
    
    const html = await renderFarmCompleteDocument(
      ReactDOMServer,
      // Islands mode: the document writes its islands' values, as a page does.
      typeof farmIslandsRender === "function"
        ? farmIslandsRender(statusPage.element)
        : statusPage.element,
      "not-found",
    );
    // The layouts' and the not-found page's metadata, as the development renderer uses it.
    const notFoundMetadata = renderMetadataHead(
      await resolveFarmNotFoundMetadata(
        applicableLayouts.map((layout) => layout.module),
        hasCustomNotFound ? CustomNotFoundModule : null,
      ),
      { pathname },
    );
    notFoundMetadata.tags += farmNotFoundStyleTag;
    if (adapterContext?.notFoundPage${farmStaticNotFoundBuild ? " || isFarmStaticNotFoundPrerender(pathname)" : ""}) {
      notFoundMetadata.tags += stampFarmCspNonce(FARM_NOT_FOUND_LOCATION_SCRIPT);
    }${
      farmStaticNotFoundBuild
        ? `
    // experimental.staticNotFound: Vercel serves this render to every missing URL. A render that
    // read cookies or headers, here or through an auth helper, belongs to one visitor.
    if (
      isFarmStaticNotFoundPrerender(pathname) &&
      _getRequestReadCount() + _getRequestCookieReadCount() !== farmNotFoundRequestReads
    ) {
      return createFarmStaticNotFoundRefusal("the not-found page reads cookies or headers");
    }`
        : ""
    }

    // Check if layout provides full HTML document
    const fullDocument = extractFarmFullDocument(html);
    const hasFullDocument = fullDocument !== null;
    
    let fullHtml;
    if (hasFullDocument) {
      fullHtml = addFarmFallbackIcon(
        ensureFarmDocumentRoot(ensureFarmDocumentHead(fullDocument)),
        notFoundMetadata.hasFavicon,
      )
        // The not-found title replaces any title the layout rendered, as metadata does on pages.
        .replace(/<head([^>]*)>([\\s\\S]*?)<\\/head>/i, (match, attrs, headContent) =>
          "<head" + attrs + ">" +
          headContent.replace(/<title\\b[^>]*>[\\s\\S]*?<\\/title>\\s*/gi, "") +
          "\\n  <title>" + notFoundMetadata.title + "</title>" + notFoundMetadata.tags + "\\n</head>")
        .replace(/<head([^>]*)>/i, function(match, attrs) { return '<head' + attrs + '>\\n  ' + renderFarmStatusHead(fullDocument, statusPage); })
        .replace(/<\\/head>/i, () => renderFarmRendererHydrationScript() + '\\n</head>')
        .replace(
          /<\\/body>/i,
          () => '  ' + renderFarmClientBootstrapScript(undefined, undefined, notFoundProps, routePathname, true) + '\\n' +
            '  ' + renderFarmClientEntryScript() + '\\n</body>',
        );
      fullHtml = ensureFarmDocumentMeta(fullHtml, notFoundMetadata.viewport);
      if (!fullHtml.trim().startsWith('<!DOCTYPE')) {
        fullHtml = '<!DOCTYPE html>\\n' + fullHtml;
      }
    } else {
      fullHtml = \`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  \${notFoundMetadata.viewport}
  \${notFoundMetadata.hasFavicon ? "" : farmFallbackIconLink}
  \${renderFarmStatusHead(html, statusPage)}
  <title>\${notFoundMetadata.title}</title>\${notFoundMetadata.tags}
  \${renderFarmRendererHydrationScript()}
</head>
<body>
  <div id="root">\${html}</div>
  \${renderFarmClientBootstrapScript(undefined, undefined, notFoundProps, routePathname, true)}
  \${renderFarmClientEntryScript()}
</body>
</html>\`;
    }
    fullHtml = applyFarmI18nDocument(fullHtml, pathname, getFarmI18nSnapshot(), request);
    ${
      hasThemeRuntime
        ? `fullHtml = applyFarmThemeDocument(
      fullHtml,
      farmThemeConfig,
      farmResolvedRuntimeConfig.basePath,
      getFarmTheme(request)
    );`
        : ""
    }
    
    emitFarmEvent({
      type: "render.complete",
      route: pathname,
      pathname,
      status: 404,
      durationMs: Date.now() - requestStartTime,
    });

    return rememberFarmBufferedHtml(applyProductionMiddlewareHeaders(farmOwnedHtmlResponse(fullHtml, {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "x-farm-preload-buffered": getFarmBufferedPreloadMarker(fullHtml),
      }
    }), middlewareHeaders), fullHtml);
  } catch (error) {
    console.error("404 render error:", error);${
      farmStaticNotFoundBuild
        ? `
    // The fallback names this request's path, which a file served at every URL can't.
    if (isFarmStaticNotFoundPrerender(pathname)) {
      return createFarmStaticNotFoundRefusal("the not-found page failed to render");
    }`
        : ""
    }
    const fallbackRawDocument = \`<!DOCTYPE html><html><head><title>404</title></head><body><h1>404 - Page Not Found</h1><p>The page \${pathname} doesn't exist.</p><a href="\${escapeFarmHtmlAttribute(applyFarmBasePath("/", farmResolvedRuntimeConfig.basePath))}">Go Home</a></body></html>\`;
    const fallbackDocument = ${
      hasThemeRuntime
        ? `applyFarmThemeDocument(
      fallbackRawDocument,
      farmThemeConfig,
      farmResolvedRuntimeConfig.basePath,
      getFarmTheme(request)
    )`
        : "fallbackRawDocument"
    };
    return rememberFarmBufferedHtml(applyProductionMiddlewareHeaders(farmOwnedHtmlResponse(
      fallbackDocument,
      {
        status: 404,
        headers: { "Content-Type": "text/html", "x-farm-preload-buffered": getFarmBufferedPreloadMarker(fallbackDocument) },
      }
    ), middlewareHeaders), fallbackDocument);
  }
  }
  ${
    hasMiddlewareRuntime
      ? `
  };
  return request === requestBeforeMiddleware
    ? runResolvedRequest()
    : _runWithCurrentRequest(request, runResolvedRequest);
  `
      : ""
  }
}

async function handleFarmPluginRequest(request, runtimeOptions, adapterContext) {
  if (!farmPluginRuntime || runtimeOptions.kind !== "page") {
    return handleFarmRequest(request, adapterContext);
  }

  const pathname = runtimeOptions.route?.pathname || new URL(request.url).pathname;
  const routePattern = runtimeOptions.route?.pattern || null;
  const params = runtimeOptions.route?.params || {};
  const layouts = getApplicableLayouts(getFarmRoutePathname(pathname));

  await farmPluginRuntime.runHookParallel("beforeRouteMatch", {
    pathname,
    method: request.method,
  });
  await farmPluginRuntime.runHookParallel("afterRouteMatch", {
    pathname,
    matched: Boolean(routePattern),
    routePattern,
    params,
    layoutPatterns: layouts.map((layout) => layout.pattern),
  });

  const renderPayload = {
    pathname,
    method: request.method,
    routePattern,
    params,
  };
  await farmPluginRuntime.runHookParallel("beforeRender", renderPayload);

  const response = await handleFarmRequest(request, adapterContext);
  if (
    !hasFarmPluginHTMLTransforms ||
    !response.headers.get("content-type")?.toLowerCase().includes("text/html")
  ) {
    return response;
  }

  let html = await response.text();
  html = await farmPluginRuntime.runHookSerial("transformHTML", html);
  html = await farmPluginRuntime.runHookSerial("afterRender", html, renderPayload);

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("x-farm-preload-streaming");
  headers.set("x-farm-preload-buffered", getFarmBufferedPreloadMarker(html));
  return farmOwnedHtmlResponse(html, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

${generatePreloadResponseRuntimeSource()}
${
  hasPluginRuntime
    ? `
// The 500 a request answers when a plugin runtime hook throws, as in farm dev: the generic JSON
// body on an API path or with renderer: false, plain text for a page.
function createFarmRuntimeHookErrorResponse(request, error) {
  console.error("Plugin runtime error:", error);${
    farmRendererDisabled
      ? ""
      : `
  if (!isFarmLocalAPIPathname(new URL(request.url).pathname)) {
    return farmOwnedResponse("Internal Server Error", {
      status: 500,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }`
  }
  return farmOwnedResponse(JSON.stringify({ error: "Internal Server Error" }), {
    status: 500,
    headers: { "Content-Type": "application/json" },
  });
}
`
    : ""
}
${
  hasFarmNitroCacheRouteRule(config.routeRules)
    ? `
// Whether the answer for this path depends on who asks: something that may be a guard runs for it,
// or their cookie or Accept-Language decides its locale. The Nitro entry asks before a swr or
// cache route rule answers, which gives every visitor the same. getRequest returns the request
// and its client address, for the function matchers that read them.
export function farmPathNeedsVisitor(pathname, getRequest) {
  return farmPluginRuntimeKeepsResponsesPrivate${
    config.i18n.enabled
      ? `
    || _farmPathDetectsLocale(pathname, farmI18nConfig)`
      : ""
  }${
    hasMiddlewareRuntime
      ? `
    || farmMiddlewareRunner.meetsGuard(pathname, ${
      config.server.trustProxy
        ? `() => {
      const { request, clientAddress } = getRequest();
      return { request: _withFarmTrustedProxyOrigin(request), clientAddress };
    }`
        : "getRequest"
    })`
      : ""
  }${
    hasServerRuntimeIntegrations
      ? `
    || integrationMiddlewareMayHandlePath(
      serverRuntimeIntegrations,
      pathname,
      undefined,
      integrationRuntimeConfig,
    )`
      : ""
  };
}
`
    : ""
}// Export as Web Standard fetch API
export async function fetch(request, context) {${
    imageRuntime === "none"
      ? ""
      : imageRuntime === "cloudflare"
        ? `
  // The image optimizer's fetch of a local source is not a loopback visitor.
  context = _withFarmImageSourceClientAddress(request, context);`
        : `
  // The image optimizer's fetch of a local source is not a loopback visitor.
  if (applyFarmImageSourceClientAddress) context = applyFarmImageSourceClientAddress(request, context);`
  }
  ${config.agent?.noindexPreviews ? "const response = await" : "return"} _runWithAPIRequestRuntime({
    basePath: farmLocalAPIBasePath,
    dispatch: async (localRequest) =>
      (await handleAPIRequest(localRequest)) ?? Response.json({ error: "Not Found" }, { status: 404 }),
  }, () => handleFarmFetch(request, context));${
    config.agent?.noindexPreviews
      ? `
  // Keep every response of a preview deployment out of search indexes.
  return farmNoindexPreview ? applyFarmPreviewRobotsTag(response) : response;`
      : ""
  }
}

async function handleFarmFetch(request, context) {${
    config.server.trustProxy
      ? `
  // server.trustProxy: middleware, pages, and API routes read the URL the visitor requested,
  // at the origin the trusted proxy forwards, as in development.
  request = _withFarmTrustedProxyOrigin(request);`
      : ""
  }
  // Parse after proxy handling. Plugin replacements and rewrites get their own URL.
  const requestUrl = new URL(request.url);
  // A notFound() in the browser asks for the page's 404 document (navigation/not-found-request.ts).
  const farmNotFoundPathname = readFarmNotFoundPathname(requestUrl.pathname);
  if (farmNotFoundPathname !== null) {
    requestUrl.pathname = farmNotFoundPathname;
    request = new Request(requestUrl, request);
    context = { ...context, notFoundPage: true };
  }
  const healthResponse = await farmProductionLifecycle.handleHealthRequest(request, requestUrl);
  if (healthResponse) return healthResponse;

  const productionSiteAttestation = farmProductionSiteTelemetry?.handleAttestation(request);
  if (productionSiteAttestation) return productionSiteAttestation;

  farmProductionSiteTelemetry?.report(
    requestUrl,
    typeof context?.waitUntil === "function" ? context.waitUntil.bind(context) : undefined,
  );

  // headers() config applies after middleware let the request through, so it learns
  // whether the response was guarded and can't make that response shareable again. A plugin
  // runtime hook that throws answers a new 500 out here, which learns it the same way.
  let farmGuardedResponse = false;
  if (configuredHeaderRoutes.length > 0 || farmPluginRuntime) {
    const adapterContext = context;
    context = {
      ...adapterContext,
      onGuardedResponse() {
        farmGuardedResponse = true;
        adapterContext?.onGuardedResponse?.();
      },
    };
  }

  return farmProductionLifecycle.runRequest(
    () =>
      runWithFarmRequestSpan(request, async () => {
        const runtimeOptions = farmPluginRuntime ? getFarmPluginRequestOptions(request, requestUrl) : null;${
          hasCompressionRuntime && hasPluginRuntime
            ? `
        if (runtimeOptions && context?.routeRuleCache) farmRuleCachedRoutes.add(runtimeOptions.route);`
            : ""
        }${
          hasInfraAnalyticsRuntime
            ? `
        const farmAnalyticsOptions = farmInfraAnalytics
          ? labelFarmRequestOptions(runtimeOptions || getFarmPluginRequestOptions(request, requestUrl))
          : null;
        // The docs engine labels what it answered on this payload; see farmRouteLabelSlot.
        if (farmAnalyticsOptions) context = { ...context, [farmRouteLabelSlot]: farmAnalyticsOptions.route };`
            : ""
        }
        // Created before rendering so only scripts Farm, the renderer, or the
        // app (through getCspNonce()) give it carry the response nonce.
        const cspNonce = createFarmCspNonce(farmSecurityConfig);
        const prepareResponse = async (runtimeRequest, responsePromise) => {
          const response = await responsePromise;
          // Headers need the path eagerly; preload reporting needs it only for
          // actual warnings. Keep the current plugin request, not a render URL.
          const routePathname = configuredHeaderRoutes.length > 0
            ? getFarmRoutePathname(new URL(runtimeRequest.url).pathname)
            : undefined;
          const configured = configuredHeaderRoutes.length > 0
            ? applyConfiguredResponseHeaders(response, routePathname)
            : response;
          // Configured headers may edit the response in place, so check it either way.
          const guarded = farmGuardedResponse ? _withFarmGuardedResponseCache(configured) : configured;
          const mobileApplied = applyFarmMobileShellResponse(runtimeRequest, guarded, context);
          const cookieApplied = _withFarmDeploymentCookie(
            runtimeRequest,
            mobileApplied,
            farmDeploymentId,
            farmDeploymentCookiePath,
          );
          const nonceApplied = cspNonce
            ? applyFarmPageCspNonce(cookieApplied, farmSecurityConfig, cspNonce)
            : cookieApplied;
          return applyFarmPreloadBudget(nonceApplied, routePathname, runtimeRequest);
        };
        const runRequest = () => farmPluginRuntime
          ? farmPluginRuntime.runRuntimeRequest(
              request,
              (runtimeRequest, runtimeScope) =>
                _runWithCurrentRequest(runtimeRequest, () =>
                  prepareResponse(
                    runtimeRequest,
                    handleFarmPluginRequest(runtimeRequest, runtimeOptions, {
                      ...context,
                      [farmRuntimeErrorSlot]: runtimeScope.reportError,
                    }),
                  )
                ),
              {
                ...runtimeOptions,
                waitUntil: typeof context?.waitUntil === "function"
                  ? context.waitUntil.bind(context)
                  : undefined,
              },
            ).catch((error) =>
              // A runtime hook threw, or something it wraps: runtime.error and onError observed
              // it, and the remaining runtime.after hooks were skipped. Answer the 500 farm dev
              // answers, with the headers() config, instead of Nitro's own error response.
              prepareResponse(request, createFarmRuntimeHookErrorResponse(request, error))
            )
          : ${
            hasInfraAnalyticsRuntime && !hasPluginRuntime
              ? `farmAnalyticsOptions
            ? farmInfraAnalytics.record(
                request,
                farmAnalyticsOptions,
                typeof context?.waitUntil === "function" ? context.waitUntil.bind(context) : undefined,
                () => prepareResponse(request, handleFarmRequest(request, context, requestUrl)),
              )
            : `
              : ""
          }prepareResponse(request, handleFarmRequest(request, context, requestUrl));

        const response = await _runWithCurrentRequest(request, () =>
          cspNonce
            ? _runWithFarmCspNonce(cspNonce, () => _runWithAfterRequest(request, runRequest, context))
            : _runWithAfterRequest(request, runRequest, context),
        );
        // A Nitro cache rule stores the response and strips its Content-Encoding, so a
        // response it caches is sent as it is, with no Vary on an encoding it never saw.
        return ${hasCompressionRuntime && !hasPluginRuntime ? "context?.routeRuleCache ? response : compressFarmResponse(request, response, getFarmOwnedBufferedHtml(response), farmLazyBufferedHtml.has(response), farmResponseShells.get(response), FarmNodePageResponse)" : "response"};
      }),
    {
      request,
      onResponseFinished: typeof context?.onResponseFinished === "function"
        ? context.onResponseFinished
        : undefined,
    },
  );
}
export { createFarmNodeRequestAbortSignal, getFarmOwnedBufferedHtml, useFarmNodePageResponse };
export default { fetch, lifecycle: farmProductionLifecycle };
  `.trim();
}

/**
 * Build with Nitro using virtual bundle
 * Routes are now bundled in the SSR entry, so we just need to wrap the handler
 */
function matchesConfiguredRoute(source: string, pathname: string): boolean {
  const sourceSegments = source.split("/").filter(Boolean);
  const pathnameSegments = pathname.split("/").filter(Boolean);
  let pathnameIndex = 0;

  for (const sourceSegment of sourceSegments) {
    if (sourceSegment === "*" || /^:[^/]+\*$/.test(sourceSegment)) return true;

    const pathnameSegment = pathnameSegments[pathnameIndex];
    if (/^:[^/]+\?$/.test(sourceSegment)) {
      if (pathnameSegment !== undefined) pathnameIndex++;
      continue;
    }
    if (pathnameSegment === undefined) return false;
    if (!sourceSegment.startsWith(":") && sourceSegment !== pathnameSegment) return false;
    pathnameIndex++;
  }

  return pathnameIndex === pathnameSegments.length;
}

const PRERENDERED_FILE_CACHE_CONTROL = "public, max-age=0, must-revalidate";

function getPrerenderRouteHeaders(
  pathname: string,
  configuredHeaderRoutes: UniversalConfiguredHeaderRoute[],
  cacheControl: string = PRERENDERED_FILE_CACHE_CONTROL,
): Record<string, string> {
  const headers: Record<string, string> = { "cache-control": cacheControl };
  const spellings = getPageUrlSpellings(pathname);
  for (const route of configuredHeaderRoutes) {
    if (!spellings.some((spelling) => matchesConfiguredRoute(route.source, spelling))) continue;
    for (const header of route.headers) headers[header.key.toLowerCase()] = header.value;
  }
  return headers;
}

function escapeRoutePattern(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.*]/g, "\\$&");
}

/** Compile one middleware `matcher` pattern once, for every pathname the build tests against it. */
function createMiddlewarePatternMatcher(pattern: string | RegExp): (pathname: string) => boolean {
  if (pattern instanceof RegExp) {
    return (pathname) => {
      pattern.lastIndex = 0;
      return pattern.test(pathname);
    };
  }

  if (pattern === "*" || pattern === "/(.*)") return () => true;
  if (pattern.endsWith("(.*)")) {
    const prefix = pattern.slice(0, -4);
    return (pathname) => pathname === prefix || pathname.startsWith(`${prefix}/`);
  }

  const segments = pattern.split("/").filter(Boolean);
  if (segments.length === 0) return (pathname) => pathname === "/";
  const expression = segments
    .map((segment) => {
      if (segment === "**") return "(?:/.*)?";
      if (segment === "*") return "/[^/]+";
      if (
        /^:[^/]+\*$/.test(segment) ||
        /^\[\.\.\..+\]$/.test(segment) ||
        /^\[\[\.\.\..+\]\]$/.test(segment)
      ) {
        return "(?:/.*)?";
      }
      if (/^:[^/]+\+$/.test(segment)) return "/.+";
      if (/^:[^/]+\?$/.test(segment)) return "(?:/[^/]+)?";
      if (segment.startsWith(":") || /^\[.+\]$/.test(segment)) return "/[^/]+";
      return `/${escapeRoutePattern(segment).replace(/\\\*/g, "[^/]*")}`;
    })
    .join("");
  const regex = new RegExp(`^${expression}/?$`);
  return (pathname) => regex.test(pathname);
}

/**
 * Rank a `routeRules` glob (`/blog/**`). This is config-pattern syntax, not file
 * route syntax, and is deliberately separate from the file-route ordering in
 * `compareRoutePatternSpecificity`.
 */
function routePatternSpecificity(pattern: string): number {
  return pattern
    .split("/")
    .filter(Boolean)
    .reduce((score, segment) => {
      if (segment === "**" || segment.startsWith("[[...")) return score + 1;
      if (segment === "*" || segment.startsWith("[...") || /:\w+\*$/.test(segment)) {
        return score + 10;
      }
      if (/^\[.+\]$/.test(segment) || segment.startsWith(":")) return score + 50;
      return score + 100;
    }, 0);
}

const compiledRouteRulesCache = new WeakMap<
  ResolvedFarmConfig["routeRules"],
  Array<{
    matches: (pathname: string) => boolean;
    rule: ResolvedFarmConfig["routeRules"][string];
  }>
>();

const compiledSourceMatchersCache = new WeakMap<
  readonly string[],
  Array<(pathname: string) => boolean>
>();

function getCompiledSourceMatchers(
  sources: readonly string[],
): Array<(pathname: string) => boolean> {
  let compiled = compiledSourceMatchersCache.get(sources);
  if (!compiled) {
    compiled = sources.map((source) => createMiddlewarePatternMatcher(source));
    compiledSourceMatchersCache.set(sources, compiled);
  }
  return compiled;
}

function getEffectiveRouteRule(config: ResolvedFarmConfig, pathname: string) {
  let compiled = compiledRouteRulesCache.get(config.routeRules);
  if (!compiled) {
    compiled = Object.entries(config.routeRules)
      .sort(([left], [right]) => routePatternSpecificity(left) - routePatternSpecificity(right))
      .map(([pattern, rule]) => ({
        matches: createMiddlewarePatternMatcher(pattern),
        rule,
      }));
    compiledRouteRulesCache.set(config.routeRules, compiled);
  }
  const resolved: Record<string, unknown> = {};
  for (const entry of compiled) {
    if (entry.matches(pathname)) {
      Object.assign(resolved, entry.rule);
    }
  }
  return resolved;
}

/** The pages route rules prerender, or null when no rule does. */
function selectPrerenderRouteRules(config: ResolvedFarmConfig): PrerenderRuleSelection | null {
  const rules = Object.entries(config.routeRules).filter(([, rule]) => isPrerenderRouteRule(rule));
  if (rules.length === 0) return null;
  return {
    includes: (pathname) => isPrerenderRouteRule(getEffectiveRouteRule(config, pathname)),
    paths: rules.map(([source]) => source).filter((source) => !/[*:]/.test(source)),
  };
}

interface ManifestPageMatcher {
  entry: FarmRouteRuntimeManifestEntry;
  matches: (pathname: string) => boolean;
}

const manifestPageMatchers = new WeakMap<
  readonly FarmRouteRuntimeManifestEntry[],
  {
    staticPages: Map<string, FarmRouteRuntimeManifestEntry>;
    dynamicPages: ManifestPageMatcher[];
  }
>();

function isExactStaticPagePattern(pattern: string): boolean {
  return !pattern.includes(":") && !pattern.includes("*") && !pattern.includes("[");
}

/** @internal The runtime manifest's page entry that answers `pathname`: the most specific one. */
export function getManifestPageEntry(
  manifest: FarmRouteRuntimeManifest,
  pathname: string,
): FarmRouteRuntimeManifestEntry | undefined {
  // The build asks once per prerendered page, so static routes index in a Map for O(1) lookup
  // and dynamic patterns compile and sort once per manifest.
  let indexed = manifestPageMatchers.get(manifest.routes);
  if (!indexed) {
    const staticPages = new Map<string, FarmRouteRuntimeManifestEntry>();
    const dynamicPages: Array<{
      entry: FarmRouteRuntimeManifestEntry;
      matches: (pathname: string) => boolean;
      specificity: ReturnType<typeof getRoutePatternSpecificity>;
    }> = [];
    for (const entry of manifest.routes) {
      if (entry.kind !== "page") continue;
      if (isExactStaticPagePattern(entry.pattern)) {
        const normalized = entry.pattern.replace(/\/+$/, "") || "/";
        if (!staticPages.has(normalized)) staticPages.set(normalized, entry);
      } else {
        dynamicPages.push({
          entry,
          matches: createMiddlewarePatternMatcher(entry.pattern),
          specificity: getRoutePatternSpecificity(entry.pattern),
        });
      }
    }
    dynamicPages.sort((left, right) =>
      compareRouteSpecificity(left.specificity, right.specificity),
    );
    indexed = {
      staticPages,
      dynamicPages: dynamicPages.map(({ entry, matches }) => ({ entry, matches })),
    };
    manifestPageMatchers.set(manifest.routes, indexed);
  }
  const normalizedPath = pathname.replace(/\/+$/, "") || "/";
  const exact = indexed.staticPages.get(normalizedPath);
  if (exact) return exact;
  return indexed.dynamicPages.find((page) => page.matches(pathname))?.entry;
}

/**
 * A page edge middleware guards is a static file each visitor reaches only through the guard, so
 * no shared cache (a browser's back-forward cache aside) may keep a copy for the next visitor.
 */
function withFarmEdgeGuardedPrerenderHeaders(
  headers: Record<string, string>,
  edgeGuarded: boolean,
): Record<string, string> {
  if (!edgeGuarded) return headers;
  const cacheHeaders = new Set(["cache-control", ...CDN_CACHE_CONTROL_HEADERS]);
  return {
    ...Object.fromEntries(
      Object.entries(headers).filter(([name]) => !cacheHeaders.has(name.toLowerCase())),
    ),
    "cache-control": "private, no-store",
  };
}

// The servers that send prerendered files themselves. Each finds a page's file by its decoded URL.
const SELF_HOSTED_PRESETS = new Set(["node-server", "bun", "deno-server"]);

/** A page's URL as browsers request it: a folder's name (`app/café`) may hold unescaped letters. */
function encodePageUrl(pathname: string): string {
  return pathname.replace(/[^\x21-\x7e]+/g, encodeURI);
}

/** A prerendered page's URL as requested and decoded: configuration may name it either way. */
function getPageUrlSpellings(pathname: string): string[] {
  const url = encodePageUrl(pathname);
  return [...new Set([pathname, url, decodeURI(url)])];
}

/**
 * Whether prerendering would render or write the page at a different URL than visitors request,
 * or not at all. A param can hold a character that only survives in a URL escaped: `#` (`%23`),
 * `?` (`%3F`), `/` (`%2F`) and `%` (`%25`). Nitro's prerenderer does not keep those escapes: it
 * renders the page for another URL or writes its file where it answers another URL, and drops
 * some of them. Such a page is rendered on request instead, where its URL is kept as sent. An
 * escape `decodeURI` keeps (`+` as `%2B`) still prerenders.
 *
 * A page whose URL holds a letter outside ASCII or a space prerenders for a self-hosted server.
 * Hosts and CDNs differ in how they match such a file and its rules: elsewhere the page is
 * rendered on request, as is one whose name some file system can't hold.
 */
function prerenderWouldChangePageUrl(pathname: string, preset: string): boolean {
  if (/%(?:23|25|2F|3F)/i.test(pathname)) return true;
  try {
    const url = encodePageUrl(pathname);
    const decoded = decodeURI(url);
    if (decoded === url) return false;
    return (
      !SELF_HOSTED_PRESETS.has(preset) ||
      encodeURI(decoded) !== url ||
      // Of the escaped ASCII characters, Windows allows only a space, and not at either end.
      /%(?!20|[89A-F])|%20(?:\/|$)|\/%20/i.test(url) ||
      decoded.split("/").some((segment) => Buffer.byteLength(segment) > 255)
    );
  } catch {
    return true;
  }
}

// Code-point order, so the build log reads the same whatever the machine's locale.
const comparePathnames = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * experimental.staticPages: what the build did with the pages that set no rendering mode.
 * "enabled" logged each page it kept on the server as it went; "analyze" lists every verdict here.
 */
function reportFarmStaticPages(
  mode: "analyze" | "enabled",
  candidates: readonly string[],
  verdicts: ReadonlyMap<string, string | null>,
  bypasses: ReadonlyArray<{ pathname: string; reason: string }>,
): void {
  const written = candidates.filter((pathname) => verdicts.get(pathname) === null);
  if (mode === "enabled") {
    if (written.length > 0) {
      logger.info(
        `📄 Prerendered ${written.length} page(s) that read no request state (experimental.staticPages)`,
      );
    }
    return;
  }
  const kept = [
    ...bypasses,
    ...candidates.flatMap((pathname) => {
      const reason = verdicts.get(pathname);
      return reason ? [{ pathname, reason }] : [];
    }),
  ].sort((a, b) => comparePathnames(a.pathname, b.pathname));
  written.sort(comparePathnames);
  const lines = [
    `experimental.staticPages ("analyze") wrote no files. With "enabled":`,
    `  ${written.length} page(s) would be written as files${written.length ? ":" : ""}`,
    ...written.map((pathname) => `    ${pathname}`),
    `  ${kept.length} page(s) would stay server-handled${kept.length ? ":" : ""}`,
    ...kept.map(({ pathname, reason }) => `    ${pathname} (${reason})`),
  ];
  logger.info(lines.join("\n"));
}

function getPhysicalPrerenderBypassReason(
  options: PhysicalPrerenderPage & { preset: string },
): string | undefined {
  if (prerenderWouldChangePageUrl(options.pathname, options.preset)) {
    return "an escaped character in its URL";
  }
  for (const pathname of getPageUrlSpellings(options.pathname)) {
    const reason = getPhysicalPrerenderPageBypassReason({ ...options, pathname });
    if (reason) return reason;
  }
}

interface PhysicalPrerenderPage {
  config: ResolvedFarmConfig;
  middlewareRoutes: readonly UniversalMiddlewareRoute[];
  routeRuntimeManifest: FarmRouteRuntimeManifest;
  redirectSources: readonly string[];
  rewriteSources: readonly string[];
  pathname: string;
  /**
   * experimental.staticPages: the page sets no rendering mode, which the runtime manifest records
   * as dynamic, and its build-time render decides instead.
   */
  renderingDecidedByBuild?: boolean;
}

function getPhysicalPrerenderPageBypassReason(options: PhysicalPrerenderPage): string | undefined {
  const {
    config,
    middlewareRoutes,
    routeRuntimeManifest,
    redirectSources,
    rewriteSources,
    pathname,
    renderingDecidedByBuild,
  } = options;
  if (config.i18n.enabled) return "request-sensitive i18n";
  if (getCompiledSourceMatchers(redirectSources).some((matches) => matches(pathname))) {
    return "redirect";
  }
  if (getCompiledSourceMatchers(rewriteSources).some((matches) => matches(pathname))) {
    return "rewrite";
  }
  if (appMiddlewareMayHandlePath(middlewareRoutes, pathname)) return "app middleware";
  if (configMiddlewareMayHandlePath(config.middleware, pathname)) return "configured middleware";
  if (hasCustomFarmRouteContext(config)) return "request context";
  if (farmServerRuntimePluginsMayHandlePath(config, pathname)) return "server runtime plugin";

  const manifestEntry = getManifestPageEntry(routeRuntimeManifest, pathname);
  if (manifestEntry?.rendering === "dynamic" && !renderingDecidedByBuild) {
    return "dynamic runtime manifest";
  }
  if (
    manifestEntry &&
    (manifestEntry.runtime !== "auto" ||
      Boolean(manifestEntry.regions?.length) ||
      manifestEntry.maxDuration !== undefined)
  ) {
    return "route runtime controls";
  }

  const routeRule = getEffectiveRouteRule(config, pathname);
  if (routeRule.prerender === false || routeRule.render === "dynamic" || routeRule.ssr === true) {
    return "dynamic route rule";
  }
  if (
    (routeRule.swr !== undefined && routeRule.swr !== false) ||
    (routeRule.isr !== undefined && routeRule.isr !== false)
  ) {
    return "runtime cache route rule";
  }

  return undefined;
}

type FarmStaticNotFoundPlan = { input: FarmVercelStaticNotFoundInput } | { reason: string };

function normalizeStaticNotFoundPath(pathname: string): string {
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  return normalized.replace(/\/+$/, "") || "/";
}

// A path no app route uses: anything that meets it may answer any path.
const FARM_STATIC_NOT_FOUND_PROBE = "/__farm-static-not-found-probe__/0";

/**
 * experimental.staticNotFound: every path Farm's server could answer on Vercel, so the route
 * table sends those to it and serves the built not-found page to the rest, or why the build
 * can't list them. Each check errs toward the server: a path left off the list would turn a
 * working URL into a 404, where an extra one only costs a function invocation. Paths a Nitro
 * module or plugin adds as handlers are checked after Nitro is set up
 * (`getFarmStaticNotFoundHandlerSources`).
 */
async function resolveFarmStaticNotFoundPlan(options: {
  config: ResolvedFarmConfig;
  root: string;
  preset: string;
  routeManager: RouteManager;
  /** The paths of the API routes the server matches, file and `routes.ts` ones alike. */
  apiRoutePaths: Iterable<string>;
  routeRuntimeManifest: FarmRouteRuntimeManifest;
  middlewareRoutes: readonly UniversalMiddlewareRoute[];
  redirectSources: readonly string[];
  rewriteSources: readonly string[];
}): Promise<FarmStaticNotFoundPlan | null> {
  const { config, routeManager } = options;
  if (config.experimental?.staticNotFound !== true) return null;
  if (options.preset !== "vercel") {
    return { reason: `it applies to the vercel target, not "${options.preset}"` };
  }
  if (isFarmRendererDisabled(config.renderer)) {
    return { reason: "the app sets `renderer: false`, so a missing URL gets a JSON 404" };
  }
  if (config.i18n.enabled) return { reason: "i18n may redirect any path to a locale" };

  const routePatterns = new Set<string>();
  // Farm's own endpoints, the default MCP server, AI catalog and agent files, the docs API
  // (always below /api), and API routes in both their spellings.
  const prefixPatterns = new Set<string>([
    "/api",
    resolveFarmAPIServerBasePath(config.api),
    "/_farm",
    "/__farm",
    "/.well-known",
    "/mcp",
  ]);
  const paths = new Set<string>([
    "/robots.txt",
    "/sitemap.xml",
    "/llms.txt",
    "/llms-full.txt",
    config.images.path,
  ]);
  const matcherSources = new Set<string>();
  const addMatcherSource = (source: string, owner: string): string | null => {
    if (getFarmMatcherSourceAlternative(source) === null) {
      return `${owner} \`${source}\` may match any path`;
    }
    matcherSources.add(source);
    return null;
  };
  const addMatchers = (matcher: unknown, owner: string): string | null => {
    const matchers = matcher === undefined ? [] : Array.isArray(matcher) ? matcher : [matcher];
    if (matchers.length === 0) return `${owner} has no \`matcher\`, so it runs for every path`;
    for (const entry of matchers) {
      if (typeof entry !== "string") {
        return `${owner} has a function or regular-expression \`matcher\``;
      }
      const refusal = addMatcherSource(entry, `${owner}'s matcher`);
      if (refusal) return refusal;
    }
    return null;
  };

  for (const entry of options.routeRuntimeManifest.routes) {
    // API routes are below the API prefixes; a route rule answers no path of its own.
    if (entry.kind !== "page" && entry.kind !== "metadata") continue;
    if (/^\/\[\[?\.\.\./.test(entry.pattern)) {
      return { reason: `the page \`${entry.pattern}\` answers every path` };
    }
    routePatterns.add(entry.pattern);
  }
  for (const image of routeManager.getMetadataImages().values()) {
    routePatterns.add(`${image.pattern === "/" ? "" : image.pattern}/${image.fileName}`);
  }
  // File API routes are below the API prefixes, but routes.ts may give one any path.
  const apiPrefixes = [...prefixPatterns].map(normalizeStaticNotFoundPath);
  for (const routePath of options.apiRoutePaths) {
    const pathname = normalizeStaticNotFoundPath(routePath);
    if (apiPrefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
      continue;
    }
    if (/^\/\[\[?\.\.\./.test(pathname)) {
      return { reason: `the API route \`${routePath}\` answers every path` };
    }
    routePatterns.add(pathname);
  }

  for (const plugin of config.plugins || []) {
    if (getFarmIntegrationPluginServerRuntime(plugin) === false) continue;
    // Its endpoints live under /__farm/.
    if (plugin.name === FARM_MOBILE_SESSION_PLUGIN) continue;
    if (farmPluginMayAffectRuntimePath(plugin, FARM_STATIC_NOT_FOUND_PROBE)) {
      return { reason: `the server plugin "${plugin.name}" may answer any path` };
    }
    for (const endpoint of plugin.runtime?.endpoints ?? []) {
      paths.add(
        normalizeFarmPluginRuntimeEndpointPath(
          endpoint.path,
          `Farm plugin "${plugin.name}" runtime endpoint`,
        ),
      );
    }
  }

  if (hasFarmMiddlewareConfig(config.middleware)) {
    const entries = (
      Array.isArray(config.middleware) ? config.middleware : [config.middleware]
    ) as Array<{ matcher?: unknown }>;
    for (const entry of entries) {
      const refusal = addMatchers(entry.matcher, "middleware in the config");
      if (refusal) return { reason: refusal };
    }
  }
  for (const route of options.middlewareRoutes) {
    if (normalizeStaticNotFoundPath(route.path) !== "/") {
      prefixPatterns.add(route.path);
      continue;
    }
    const fileConfig = route.config ?? (await readMiddlewareFileConfig(route.filePath));
    if (!fileConfig || fileConfig === "unknown") {
      return {
        reason:
          "middleware.ts at the app root has no literal `config.matcher`, so it runs for every path",
      };
    }
    const refusal = addMatchers(fileConfig.matcher, "middleware.ts at the app root");
    if (refusal) return { reason: refusal };
  }

  for (const [key, integration] of Object.entries(config.integrations || {})) {
    if (!isFarmIntegration(integration)) continue;
    for (const entry of integration.middleware ?? []) {
      const refusal = addMatchers(entry.matcher, `the "${key}" integration's middleware`);
      if (refusal) return { reason: refusal };
    }
    for (const route of integration.routes ?? []) {
      const refusal = addMatcherSource(route.path, `the "${key}" integration's route`);
      if (refusal) return { reason: refusal };
    }
  }

  for (const source of options.redirectSources) {
    const refusal = addMatcherSource(source, "the redirect source");
    if (refusal) return { reason: refusal };
  }
  for (const source of options.rewriteSources) {
    const refusal = addMatcherSource(source, "the rewrite source");
    if (refusal) return { reason: refusal };
  }

  if (config.docs?.enabled) {
    for (const docsRoot of getFarmDocsRoots(config.docs)) {
      const entry = normalizeStaticNotFoundPath(docsRoot.entry);
      if (entry === "/") return { reason: "the docs entry is `/`, so docs answer every path" };
      prefixPatterns.add(entry);
    }
    // Farm's own docs runtime answers only below its entry, below /api/docs, and the agent
    // files already listed. An adapter's runtime lists what it answers.
    if (hasFarmDocsRuntimeAdapter(config.docs)) {
      const adapterRoutes = await listFarmDocsAdapterRoutes(config.docs, {
        root: options.root,
        srcDir: config.srcDir,
      });
      if (!adapterRoutes) {
        return {
          reason: `the docs adapter ${JSON.stringify(config.docs.adapter.id)} does not list the paths it answers; upgrade it`,
        };
      }
      for (const pathname of adapterRoutes.paths) paths.add(pathname);
      for (const prefix of adapterRoutes.prefixes) {
        if (normalizeStaticNotFoundPath(prefix) === "/") {
          return {
            reason: `the docs adapter ${JSON.stringify(config.docs.adapter.id)} answers every path`,
          };
        }
        prefixPatterns.add(prefix);
      }
    }
  }

  if (config.server.health.enabled) {
    paths.add(config.server.health.livenessPath);
    paths.add(config.server.health.readinessPath);
  }
  if (config.openapi.enabled) {
    if (config.openapi.route) paths.add(config.openapi.route);
    if (config.openapi.specRoute) paths.add(config.openapi.specRoute);
  }
  if (config.workflows.route) prefixPatterns.add(config.workflows.route);

  // A single file can't give each URL its own path.
  const notFoundPath = resolveFarmNotFoundComponentPath(
    config,
    getFarmAppDirectories(config),
    routeManager.getRendererNotFoundPath(),
  );
  if (notFoundPath && /\bpathname\b/.test(readFileSync(notFoundPath, "utf8"))) {
    return {
      reason: `the not-found page (${path.relative(options.root, notFoundPath)}) reads \`pathname\`, which a file served at every URL cannot give each one`,
    };
  }

  return {
    input: {
      basePath: config.basePath,
      routePatterns: [...routePatterns],
      prefixPatterns: [...prefixPatterns],
      paths: [...paths],
      matcherSources: [...matcherSources],
      serverActions: resolveFarmIslxActionsMode(config) !== null,
    },
  };
}

/**
 * The docs pages `docs.prerender` asks the build to write as static files on a Node or serverless
 * target: the pages a docs adapter lists, or every page of Farm's built-in renderer whose HTML does
 * not depend on the request. Anything else keeps rendering them on request.
 */
async function getFarmDocsPrerenderPages(
  config: ResolvedFarmConfig,
  root: string,
  preset: string,
): Promise<string[]> {
  if (!config.docs?.enabled || !config.docs.prerender) return [];
  if (getFarmPresetRuntime(preset) === "edge") {
    logger.info(
      `↪ Keeping docs pages in the edge docs snapshot: docs.prerender writes static files on Node and serverless targets, not "${preset}".`,
    );
    return [];
  }
  if (!hasFarmDocsRuntimeAdapter(config.docs)) {
    // The built-in renderer lists its pages from the same discovery it answers them with.
    const { pages, originDependent } = listFarmDocsBuiltInPrerenderPages(config.docs, {
      root,
      srcDir: config.srcDir,
    });
    if (originDependent.length > 0) {
      logger.info(
        `↪ Keeping ${originDependent.length} docs page(s) rendering on request: their social image metadata is an absolute URL built from the request's origin. Set docs.socialImage.baseUrl to prerender them.`,
      );
    }
    return pages;
  }
  const pages = await listFarmDocsAdapterPages(config.docs, { root, srcDir: config.srcDir });
  if (!pages) {
    logger.warn(
      `The docs adapter ${JSON.stringify(config.docs.adapter.id)} does not list its pages for prerendering; upgrade it to prerender docs pages. They render on request until then.`,
    );
    return [];
  }
  return pages;
}

/**
 * The docs pages Farm Infra analytics reports by their own path, listed from the renderer that
 * serves them. Empty when the server cannot report analytics (`analytics: false`, or not a Node
 * runtime). An adapter whose list fails leaves its pages on the docs catch-all rather than
 * failing the build.
 */
async function listFarmDocsAnalyticsPages(
  config: ResolvedFarmConfig,
  root: string,
  preset: string,
): Promise<string[]> {
  if (
    !config.docs?.enabled ||
    config.analytics === false ||
    resolveFarmInstrumentationRuntime(preset) !== "nodejs"
  ) {
    return [];
  }
  try {
    return await listFarmDocsPagePaths(config.docs, {
      root,
      srcDir: config.srcDir,
      adapter: hasFarmDocsRuntimeAdapter(config.docs),
    });
  } catch (error) {
    logger.warn(
      `Farm Infra analytics reports docs pages by the docs route, not each page's path: listing them failed (${error instanceof Error ? error.message : String(error)}).`,
    );
    return [];
  }
}

/**
 * Whether a route rule makes Nitro write cache headers over Farm's response: a `swr` or raw
 * `cache` rule caches through Nitro, and a `headers` rule sets its headers after Farm answered.
 */
function hasFarmNitroRuntimeRouteRule(routeRules: ResolvedFarmConfig["routeRules"]): boolean {
  for (const rule of Object.values(routeRules || {})) {
    if (!rule || typeof rule !== "object") continue;
    for (const [key, value] of Object.entries(rule)) {
      if (key === "render") continue;
      if (key === "prerender" && value === false) continue;
      if (value !== undefined && value !== false) return true;
    }
  }
  return false;
}

function hasFarmNitroCacheRouteRule(routeRules: ResolvedFarmConfig["routeRules"]): boolean {
  return Object.values(routeRules || {}).some((rule) => {
    const swr = rule?.swr;
    const cache = (rule as { cache?: unknown } | undefined)?.cache;
    const headers = (rule as { headers?: unknown } | undefined)?.headers;
    return (
      (swr !== undefined && swr !== false) ||
      (cache !== undefined && cache !== false) ||
      (!!headers && typeof headers === "object" && Object.keys(headers).length > 0)
    );
  });
}

/** The lowercased header names any of the app's routeRules sets, which keep applying over Farm's. */
function getFarmRouteRuleHeaderNames(routeRules: ResolvedFarmConfig["routeRules"]): string[] {
  const names = new Set<string>();
  for (const rule of Object.values(routeRules || {})) {
    const headers = (rule as { headers?: unknown } | undefined)?.headers;
    if (!headers || typeof headers !== "object") continue;
    for (const name of Object.keys(headers)) names.add(name.toLowerCase());
  }
  return [...names].sort();
}

/**
 * Whether the server starts from V8's code cache. Only for a plain Node server: a desktop entry
 * exports `start()` rather than listening on import, and a serverless or edge runtime gets a fresh
 * filesystem per cold start, so a cache written at runtime would never be read back.
 */
function shipsFarmCompileCache(preset: string, config: ResolvedFarmConfig): boolean {
  return preset === "node-server" && !config.desktop;
}

/**
 * Whether the output carries the docs content, which the server reads for pages it renders on
 * request, search, `llms.txt`, and the sitemap. An edge server has no files, so its bundle has the
 * docs precompiled.
 */
function shipsFarmDocsContent(preset: string): boolean {
  return getFarmPresetRuntime(preset) !== "edge";
}

async function buildNitroUniversal(
  config: ResolvedFarmConfig,
  routeManager: RouteManager,
  apiRouteManager: APIRouteManager,
  serverRenderer: ServerRenderer,
  preset: string,
  root: string,
  distDir: string,
  ssrBundle: OutputBundle,
  ssrEntryFile: string,
  clientOutputDir: string,
  routeRuntimeManifest: FarmRouteRuntimeManifest,
  configuredHeaderRoutes: UniversalConfiguredHeaderRoute[],
  nitroBuilderResultPromise: Promise<PromiseSettledResult<FarmNitroBuilder>> | undefined,
  pluginManager?: PluginManager,
  markdownPrecompiledPages?: Promise<Map<string, string>>,
  usesFarmImage = false,
  preloadedMiddlewareRoutes?: readonly UniversalMiddlewareRoute[],
  compileCacheWarmer?: FarmCompileCacheWarmer,
  nodeAdapterTemplateDir?: string,
) {
  // Nitro is only needed while producing the deployment artifact. Keeping the
  // import lazy prevents this build-only dependency from leaking into an
  // application's standalone server bundle through @farm.js/core's root entry.
  const fs = await import("fs/promises");

  const isVercel = preset === "vercel";
  const isCloudflareWorker = preset === "cloudflare-module";
  const outputDir = resolveDeployOutputPath(root, config.deploy.outputDir);
  const runtimeServerOutputDir = isVercel
    ? path.join(outputDir, "functions", "__nitro.func")
    : path.join(outputDir, "server");
  const ssrOutputDir = path.join(root, distDir, "ssr");
  const imageRuntime = resolveFarmImageServerRuntime(config.images, preset);
  const needsSharpRuntime =
    imageRuntime === "node" &&
    (hasExplicitFarmImageConfig(config.images) || usesFarmImage || bundleUsesFarmImage(ssrBundle));
  const hasGeneratedMetadataImages = Array.from(routeManager.getMetadataImages().values()).some(
    (image) => image.sourceType === "module",
  );
  const ssrExternalPackages = collectSSRExternalPackages(ssrBundle, {
    ignoreLazyImageSharp: imageRuntime === "node" && !needsSharpRuntime,
  });
  const useExternalMetadataImageRuntime = shouldUseExternalMetadataImageRuntime(
    preset,
    hasGeneratedMetadataImages || ssrExternalPackages.has("@vercel/og"),
  );
  const nitroRollupExternal = (id: string) =>
    (useExternalMetadataImageRuntime && id === "@vercel/og") ||
    (isNitroRollupExternal(id) && !(isCloudflareWorker && NITRO_REACT_RUNTIME_MODULES.has(id)));
  const copiedRuntimePackages = new Set([
    ...(needsSharpRuntime ? ["sharp"] : []),
    ...(useExternalMetadataImageRuntime ? ["@vercel/og"] : []),
  ]);
  // Nitro normally rebundles the Vite SSR graph so its bare dependencies are
  // deployable. Skip that duplicate pass only when Farm already knows how to
  // package every remaining external; otherwise retain Nitro's proven path.
  const ssrExternalsArePackaged = [...ssrExternalPackages].every((packageName) =>
    copiedRuntimePackages.has(packageName),
  );
  const isPrebuiltSSRCandidate = PREBUILT_SSR_PRESETS.has(preset) && ssrExternalsArePackaged;

  logger.info(`📦 Nitro output directory: ${outputDir}`);
  logger.info(`📦 SSR entry file: ${ssrEntryFile}`);
  logger.info(`📦 Preset: ${preset}`);

  const staticPagesMode = isFarmRendererDisabled(config.renderer)
    ? "off"
    : resolveFarmStaticPagesMode(config.experimental?.staticPages);
  // A route rule that prerenders a page gets it the same check, whatever the mode is.
  const prerenderRules = isFarmRendererDisabled(config.renderer)
    ? null
    : selectPrerenderRouteRules(config);
  const ssgCollectionPromise = routeManager.collectSSGPages({
    staticCandidates: staticPagesMode === "off" ? (prerenderRules ?? false) : true,
  });
  const middlewareRoutesPromise = preloadedMiddlewareRoutes
    ? Promise.resolve(preloadedMiddlewareRoutes)
    : discoverMiddlewareRoutes(getFarmAppDirectories(config));
  // Resolved config callbacks close over already-loaded arrays, so this does
  // not re-run user discovery or fetch mutable external configuration.
  const configuredResponseRoutesPromise = Promise.all([config.redirects(), config.rewrites()]);
  const docsPrerenderPagesPromise = getFarmDocsPrerenderPages(config, root, preset);
  const farmWorkflows = await prepareFarmWorkflowsForNitro(config);
  const farmCron = await prepareFarmCronForNitro(config);
  const [
    { ssg: ssgPages, staticCandidates: staticPageCandidates = [] },
    middlewareRoutes,
    [configuredRedirects, configuredRewrites],
    docsPrerenderPages,
  ] = await Promise.all([
    ssgCollectionPromise,
    middlewareRoutesPromise,
    configuredResponseRoutesPromise,
    docsPrerenderPagesPromise,
  ]);
  const redirectSources = [
    ...routeManager.getRedirects().map((route) => route.source),
    ...configuredRedirects.map((route: RedirectConfig) => route.source),
  ];
  const rewriteSources = configuredRewrites.map((route: RewriteConfig) => route.source);
  const prerenderRoutes: string[] = [];
  const prerenderRouteSet = new Set<string>();
  const skippedPrerenderRoutes: Array<{ pathname: string; reason: string }> = [];
  // Each middleware file's own literal `config.matcher`: a page none of them can match still
  // prerenders.
  const middlewareRoutesWithConfig = preloadedMiddlewareRoutes
    ? preloadedMiddlewareRoutes
    : ssgPages.length > 0 || docsPrerenderPages.length > 0 || staticPageCandidates.length > 0
      ? await Promise.all(
          middlewareRoutes.map(async (route) => ({
            ...route,
            config: await readMiddlewareFileConfig(route.filePath),
          })),
        )
      : middlewareRoutes;
  // On Vercel, `runtime: "edge"` middleware runs as routing middleware in front of static files,
  // so a page only such middleware guards still prerenders; the guard decides before the CDN
  // serves it. Every other target serves static files before any middleware and keeps the page
  // server-handled.
  const edgeMiddlewareRoutes = farmTargetRunsEdgeMiddleware(preset)
    ? middlewareRoutesWithConfig.filter(isFarmEdgeMiddlewareRoute)
    : [];
  const serverMiddlewareRoutes =
    edgeMiddlewareRoutes.length > 0
      ? middlewareRoutesWithConfig.filter((route) => !isFarmEdgeMiddlewareRoute(route))
      : middlewareRoutesWithConfig;
  const edgeGuardedPrerenderRoutes: string[] = [];
  const addPrerenderRoute = (pathname: string) => {
    prerenderRoutes.push(pathname);
    prerenderRouteSet.add(pathname);
    if (appMiddlewareMayHandlePath(edgeMiddlewareRoutes, pathname)) {
      edgeGuardedPrerenderRoutes.push(pathname);
    }
  };
  for (const page of ssgPages) {
    // Revalidated pages keep their runtime/CDN stale-while-revalidate
    // behavior. Emitting them as public files would prevent the server from
    // ever regenerating them.
    if (page.revalidate !== undefined) continue;
    if (prerenderRouteSet.has(page.urlPath)) continue;

    const reason = getPhysicalPrerenderBypassReason({
      preset,
      config,
      middlewareRoutes: serverMiddlewareRoutes,
      routeRuntimeManifest,
      redirectSources,
      rewriteSources,
      pathname: page.urlPath,
    });
    if (reason) {
      skippedPrerenderRoutes.push({ pathname: page.urlPath, reason });
      continue;
    }
    addPrerenderRoute(page.urlPath);
  }
  // The docs runtime answers its paths before any page route, so a page route's rendering
  // (a docs `page.mdx` is a dynamic page route) does not decide them.
  const docsRouteRuntimeManifest: FarmRouteRuntimeManifest = {
    ...routeRuntimeManifest,
    routes: routeRuntimeManifest.routes.filter((entry) => entry.kind !== "page"),
  };
  const getDocsPrerenderBypassReason = (pathname: string) =>
    getPhysicalPrerenderBypassReason({
      preset,
      config,
      middlewareRoutes: serverMiddlewareRoutes,
      routeRuntimeManifest: docsRouteRuntimeManifest,
      redirectSources,
      rewriteSources,
      pathname,
    });
  // Files that aren't pages, so the check that keeps a non-HTML page on the server skips them.
  const docsFileRoutes = new Set<string>();
  // Something that runs on request (middleware, a redirect or rewrite) may answer the file's own
  // URL; then the server does.
  const addDocsFileRoute = (pathname: string) => {
    if (prerenderRouteSet.has(pathname) || getDocsPrerenderBypassReason(pathname)) return;
    addPrerenderRoute(pathname);
    docsFileRoutes.add(pathname);
  };
  // An adapter answers at the origin root alone: below a basePath the app's page routes render the
  // docs pages, which have no such files.
  const servesDocsFiles = !normalizeFarmBasePath(config.basePath);
  const docsPageDataPath =
    docsPrerenderPages.length > 0 && config.docs && servesDocsFiles
      ? await loadFarmDocsAdapterPageDataPath(config.docs, { root })
      : null;
  const prerenderedDocsPages: string[] = [];
  for (const pathname of docsPrerenderPages) {
    if (prerenderRouteSet.has(pathname)) continue;
    const reason = getDocsPrerenderBypassReason(pathname);
    if (reason) {
      skippedPrerenderRoutes.push({ pathname, reason });
      continue;
    }
    addPrerenderRoute(pathname);
    prerenderedDocsPages.push(pathname);
    // The page's HTML already carries this data.
    const dataPath = docsPageDataPath?.(pathname);
    if (dataPath) addDocsFileRoute(dataPath);
  }
  // A page paints only once its stylesheet is there, so a CDN that has the page needs this too.
  const docsStylesheets = new Set<string>();
  if (prerenderedDocsPages.length > 0 && config.docs && servesDocsFiles) {
    const adapterRoutes = await listFarmDocsAdapterRoutes(config.docs, {
      root,
      srcDir: config.srcDir,
    });
    for (const pathname of adapterRoutes?.paths ?? []) {
      if (!pathname.endsWith(".css")) continue;
      addDocsFileRoute(pathname);
      if (docsFileRoutes.has(pathname)) docsStylesheets.add(pathname);
    }
  }
  for (const skipped of skippedPrerenderRoutes) {
    logger.info(`↪ Keeping SSG route ${skipped.pathname} server-handled (${skipped.reason})`);
  }
  // experimental.staticPages: pages that set no rendering mode join the prerender list when no
  // middleware, redirect, rewrite or runtime control applies to their path. Their build-time
  // render then decides (see the prerender:generate hook). Any middleware counts, edge
  // middleware included: the page asked for nothing, so the build doesn't guess.
  const staticPageCandidatePaths: string[] = [];
  const staticPageBypasses: Array<{ pathname: string; reason: string }> = [];
  // Whether the verdict on a candidate counts. "analyze" only reports it, but a route rule asked.
  const appliesStaticPageVerdict = (pathname: string) =>
    staticPagesMode === "enabled" || prerenderRules?.includes(pathname) === true;
  // A file can't open as an intercepting slot: the server answers X-Farm-Intercept-From.
  const interceptionPatterns = Array.from(routeManager.getRouteSlots().values())
    .filter((slot) => slot.interception)
    .map((slot) => slot.pattern);
  for (const page of staticPageCandidates) {
    if (prerenderRouteSet.has(page.urlPath)) continue;
    const reason = interceptionPatterns.some(
      (pattern) => matchFarmRoute(pattern, page.urlPath) !== null,
    )
      ? "an intercepting route opens it"
      : getPhysicalPrerenderBypassReason({
          preset,
          config,
          middlewareRoutes: middlewareRoutesWithConfig,
          routeRuntimeManifest,
          redirectSources,
          rewriteSources,
          pathname: page.urlPath,
          renderingDecidedByBuild: true,
        });
    if (reason) {
      staticPageBypasses.push({ pathname: page.urlPath, reason });
      continue;
    }
    addPrerenderRoute(page.urlPath);
    staticPageCandidatePaths.push(page.urlPath);
  }
  for (const { pathname, reason } of staticPageBypasses) {
    if (!appliesStaticPageVerdict(pathname)) continue;
    logger.info(`↪ Keeping ${pathname} server-handled (${reason})`);
  }
  const prerenderRulePages = (prerenderRules?.paths ?? []).filter(
    (pathname) => getManifestPageEntry(routeRuntimeManifest, pathname) !== undefined,
  );
  for (const pathname of prerenderRulePages) {
    if (
      prerenderRouteSet.has(pathname) ||
      [...skippedPrerenderRoutes, ...staticPageBypasses].some((page) => page.pathname === pathname)
    ) {
      continue;
    }
    logger.info(
      `↪ Keeping ${pathname} server-handled (a route rule prerenders it, but the page reads the ` +
        `request or sets its own rendering mode)`,
    );
  }
  const staticNotFoundPlan = await resolveFarmStaticNotFoundPlan({
    config,
    root,
    preset,
    routeManager,
    apiRoutePaths: apiRouteManager.getRoutes().keys(),
    routeRuntimeManifest,
    middlewareRoutes,
    redirectSources,
    rewriteSources,
  });
  if (staticNotFoundPlan && "reason" in staticNotFoundPlan) {
    logger.info(
      `↪ Keeping missing URLs server-handled: experimental.staticNotFound is off because ${staticNotFoundPlan.reason}`,
    );
  }
  // The build's request for the not-found page Vercel serves to missing URLs.
  const staticNotFoundPrerenderPath =
    staticNotFoundPlan && "input" in staticNotFoundPlan
      ? applyFarmBasePath(FARM_STATIC_NOT_FOUND_PATH, config.basePath)
      : null;
  if (farmWorkflows.workflows.length > 0) {
    logger.info(`⏱️  Found ${farmWorkflows.workflows.length} Farm workflow task(s)`);
  }
  if (farmCron.jobs.length > 0 && farmCron.provider === "farmjs") {
    logger.info(
      `\u23f1\ufe0f  ${farmCron.jobs.length} Farm cron job(s) for Infra; run farm cron sync after deployment`,
    );
  } else if (farmCron.jobs.length > 0) {
    logger.info(`⏱️  Configured ${farmCron.jobs.length} Farm cron route(s)`);
  }
  if (preset === "cloudflare-pages" && farmCron.jobs.length > 0 && farmCron.provider === "host") {
    logger.warn(
      "Cloudflare Pages does not install Cron Triggers. Use the cloudflare-module preset or an external scheduler with .farm/cron-manifest.json.",
    );
  }

  const portableScheduledTasks = mergeScheduledTasks(
    farmWorkflows.scheduledTasks,
    farmCron.scheduledTasks,
  );
  // Cloudflare sends the trigger's own schedule as controller.cron, written in its day-of-week
  // numbering (see toFarmCronCloudflareSchedule), so the tasks are keyed the same way.
  const scheduledTasks = preset.startsWith("cloudflare")
    ? toFarmCronCloudflareScheduledTasks(portableScheduledTasks)
    : portableScheduledTasks;
  const cloudflareCronConfig =
    farmCron.provider === "host" ? createFarmCronCloudflareConfig(farmCron.jobs) : undefined;

  // The client build has fully settled by now (fonts merged, output
  // validated), so the stylesheet href baked into server code can carry the
  // content hash of the bytes browsers will actually receive. Substituting in
  // memory, before any consumer, covers the disk write below as well as the
  // prebuilt-SSR copies and prerendering that reuse this bundle directly.
  const [
    clientCssHref,
    clientJsSrc,
    clientBootSrc,
    docsModulePreloads,
    clientModulePreloads,
    clientRouteTable,
  ] = await Promise.all([
    resolveHashedClientCssHref(clientOutputDir),
    resolveHashedClientJsSrc(clientOutputDir),
    resolveClientBootSrc(clientOutputDir),
    readFarmDocsModulePreloads(path.join(root, distDir)),
    readFarmClientModulePreloads(path.join(root, distDir)),
    readFarmClientRouteTable(path.join(root, distDir)),
  ]);
  let nativeStylesheets: Record<string, string> | undefined;
  const encodedDocsModulePreloads = encodeFarmDocsModulePreloads(docsModulePreloads);
  const encodedClientModulePreloads = encodeFarmClientModulePreloads(clientModulePreloads);
  const encodedClientRouteTable = encodeFarmBuildJSONPlaceholder(clientRouteTable);
  const encodedClientStylesheet = encodeFarmBuildJSONPlaceholder(
    await resolveClientStylesheetLinkHref(clientOutputDir, clientCssHref),
  );
  const encodedMobileShellClient = shouldBuildFarmMobileClient(config)
    ? encodeFarmMobileShellClient(
        await finalizeFarmMobileClient({
          buildDir: path.join(root, distDir),
          clientOutputDir,
          webEntry: clientJsSrc,
          webBoot: clientBootSrc,
          stylesheet: clientCssHref,
          webFiles: clientModulePreloads?.files ?? [],
        }),
      )
    : null;
  const fillPlaceholders = createPlaceholderReplacer({
    [FARM_DOCS_MODULE_PRELOADS_PLACEHOLDER]: () => encodedDocsModulePreloads,
    [FARM_CLIENT_MODULE_PRELOADS_PLACEHOLDER]: () => encodedClientModulePreloads,
    [FARM_CLIENT_ROUTE_TABLE_PLACEHOLDER]: () => encodedClientRouteTable,
    [FARM_CLIENT_STYLESHEET_PLACEHOLDER]: () => encodedClientStylesheet,
    [FARM_CLIENT_CSS_HREF_PLACEHOLDER]: () => clientCssHref,
    [FARM_CLIENT_JS_SRC_PLACEHOLDER]: () => clientJsSrc,
    [FARM_CLIENT_BOOT_SRC_PLACEHOLDER]: () => {
      // Server code that can send the boot entry needs the file the client build emits with it.
      if (!clientBootSrc) {
        throw new IncompleteClientBuildOutputError("farm-client-boot is missing");
      }
      return clientBootSrc;
    },
    ...(encodedMobileShellClient
      ? { [FARM_MOBILE_SHELL_CLIENT_PLACEHOLDER]: () => encodedMobileShellClient }
      : {}),
  });
  for (const output of Object.values(ssrBundle)) {
    if (output.type !== "chunk") continue;
    // `code` is a getter that can copy the whole chunk out of Rolldown, so read it once.
    const { code } = output;
    const filled = fillPlaceholders(code);
    if (filled !== code) output.code = filled;
    if (
      config.mobileClient &&
      output.code.includes(JSON.stringify(FARM_NATIVE_STYLESHEETS_PLACEHOLDER))
    ) {
      nativeStylesheets ??= await readFarmNativeStylesheets(clientOutputDir, clientCssHref);
      output.code = output.code
        .split(JSON.stringify(FARM_NATIVE_STYLESHEETS_PLACEHOLDER))
        .join(JSON.stringify(JSON.stringify(nativeStylesheets)));
    }
  }

  // Write SSR bundle to disk
  await fs.mkdir(ssrOutputDir, { recursive: true });

  await Promise.all(
    Object.entries(ssrBundle).map(async ([fileName, output]) => {
      const filePath = path.join(ssrOutputDir, fileName);
      // Ensure parent directory exists for nested chunks and emitted assets.
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, output.type === "chunk" ? output.code : output.source);
    }),
  );

  // Create the Nitro event handler adapter. Nitro accepts plain event handler
  // functions, so keep this entry dependency-free for standalone output.
  const nitroEntryPath = path.join(ssrOutputDir, "nitro-entry.mjs");
  // node-server already bundles srvx for its server entry, and srvx writes a
  // FastResponse string body directly (RFC 0002). Other presets keep the Web
  // Response and no extra import.
  const nodeAdapterModule =
    preset === "node-server" ? resolveNitroRuntimeDependency(root, "srvx/node") : null;
  const hasNitroCacheRouteRules = hasFarmNitroCacheRouteRule(config.routeRules);
  const hasPrerenderedPages = prerenderRoutes.length > 0;
  const usesNitroResponseHook = hasNitroCacheRouteRules || hasPrerenderedPages;
  const readsPrerenderedPages =
    hasPrerenderedPages && (config.md?.enabled === true || Boolean(config.mobileClient));

  const directRuntimePath = path.join(ssrOutputDir, "farm-direct-runtime.mjs");
  const directRuntimeCode = `
// Farm.js Shared Direct SSR Runtime
// Keeps SSR adapter helpers decoupled from Nitro's H3 runtime so direct Node requests
// do not load Nitro's router or hooks on cold start.

import handler, { farmPrepareNativeRoutes, farmProductionLifecycle, createFarmNodeRequestAbortSignal${hasNitroCacheRouteRules ? ", farmPathNeedsVisitor" : ""}${readsPrerenderedPages ? ", farmUsePrerenderedPages" : ""}${imageRuntime === "node" && !needsSharpRuntime ? ", disableFarmImageHandler" : ""}${nodeAdapterModule ? ", getFarmOwnedBufferedHtml, useFarmNodePageResponse" : ""} } from './${ssrEntryFile}'${
    imageRuntime === "node" && !needsSharpRuntime ? "\ndisableFarmImageHandler()" : ""
  }${
    nodeAdapterModule
      ? `
import { FastResponse } from ${JSON.stringify(nodeAdapterModule)}

useFarmNodePageResponse(FastResponse)`
      : ""
  }

export {
  createFarmNodeRequestAbortSignal,
  farmPrepareNativeRoutes,
  farmProductionLifecycle,${hasNitroCacheRouteRules ? "\n  farmPathNeedsVisitor," : ""}${readsPrerenderedPages ? "\n  farmUsePrerenderedPages," : ""}
  handler,
}

export function createResponseFinishedHook(event) {
  return createNodeResponseFinishedHook(event.node?.res)
}

function createNodeResponseFinishedHook(nodeResponse) {
  if (!nodeResponse || typeof nodeResponse.once !== 'function') return undefined

  return (callback) => {
    // Node emits neither event again for a response that already ended, or whose client
    // disconnected (destroyed): its 'close' fired while the handler was still running.
    if (nodeResponse.writableEnded || nodeResponse.writableFinished || nodeResponse.destroyed) {
      queueMicrotask(callback)
      return
    }

    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      nodeResponse.off('finish', finish)
      nodeResponse.off('close', finish)
      callback()
    }
    nodeResponse.once('finish', finish)
    nodeResponse.once('close', finish)
  }
}

// The peer address the server adapter already knows.
const farmSocketOriginCache = new WeakMap()
export function resolveTrustedLocalOriginFromSocket(socket, nodeReq, request) {
  if (!socket) return undefined
  let cached = farmSocketOriginCache.get(socket)
  const hostHeader = nodeReq?.headers?.host
  if (cached && typeof hostHeader === 'string' && cached.lastHost === hostHeader) {
    return cached.lastResult
  }
  if (!cached) {
    const port = socket.localPort
    let rawAddress = socket.localAddress
    if (!rawAddress || !Number.isInteger(port) || port <= 0) return undefined
    let address = rawAddress
    if (address.startsWith('::ffff:')) address = address.slice('::ffff:'.length)
    const hostname = address.includes(':') ? '[' + address + ']' : address
    const protocol = socket.encrypted ? 'https:' : 'http:'
    let origin
    try {
      origin = new URL(protocol + '//' + hostname + ':' + port).origin
    } catch {
      return undefined
    }
    cached = {
      rawAddress,
      address,
      port,
      protocol,
      encrypted: Boolean(socket.encrypted),
      origin,
      lastHost: undefined,
      lastResult: undefined,
    }
    farmSocketOriginCache.set(socket, cached)
  }
  const requestURL = new URL(request.url)
  let result
  if (requestURL.origin === cached.origin) {
    result = cached.origin
  } else {
    const requestPort = Number(requestURL.port || (requestURL.protocol === 'https:' ? 443 : 80))
    const normalizedRequestHostname =
      requestURL.hostname.startsWith('[') && requestURL.hostname.endsWith(']')
        ? requestURL.hostname.slice(1, -1)
        : requestURL.hostname
    const isLoopback = (value) =>
      value === 'localhost' || value === '::1' || /^127(?:[.][0-9]{1,3}){3}$/.test(value)
    if (
      requestURL.protocol === cached.protocol &&
      requestPort === cached.port &&
      isLoopback(cached.address) &&
      isLoopback(normalizedRequestHostname)
    ) {
      result = requestURL.origin
    } else {
      result = cached.encrypted ? undefined : cached.origin
    }
  }
  if (typeof hostHeader === 'string') {
    cached.lastHost = hostHeader
    cached.lastResult = result
  }
  return result
}${
    nodeAdapterModule
      ? `

export async function farmDirectFetch(request, nodeReq, nodeRes, waitUntil) {
  const response = await handler.fetch(request, {
    waitUntil,
    onResponseFinished: createNodeResponseFinishedHook(nodeRes),
    trustedLocalOrigin: ${
      imageRuntime === "none"
        ? "undefined"
        : "resolveTrustedLocalOriginFromSocket(nodeReq?.socket, nodeReq, request)"
    },
    clientAddress: nodeReq?.socket?.remoteAddress || undefined,
  })
  return toFarmNodeResponse(request, response)
}

// A page Farm still holds as one complete string is sent in a single write with
// Content-Length, instead of srvx reading the Web stream chunk by chunk. Any
// step that read, cloned or replaced the body made a new stream, so its lookup
// misses and that response is sent as it is.
export function toFarmNodeResponse(request, response) {
  if (request.method === 'HEAD') return response
  // Already a FastResponse (a buffered page built as one): srvx sends it as is.
  if (typeof response._toNodeResponse === 'function') return response
  const html = getFarmOwnedBufferedHtml(response)
  if (html === undefined) return response
  return new FastResponse(html, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}`
      : ""
  }
  `.trim();

  const nitroEntryCode = `
// Farm.js Nitro Entry
// This file adapts Farm's Web fetch handler to Nitro's event handler contract.

import { useNitroHooks } from '#nitro/runtime/app'
import {
  createFarmNodeRequestAbortSignal,
  createResponseFinishedHook,
  ${nodeAdapterModule ? "farmDirectFetch,\n  " : ""}farmPrepareNativeRoutes,
  farmProductionLifecycle,${hasNitroCacheRouteRules ? "\n  farmPathNeedsVisitor," : ""}${readsPrerenderedPages ? "\n  farmUsePrerenderedPages," : ""}
  handler,
  resolveTrustedLocalOriginFromSocket,
  ${nodeAdapterModule ? "toFarmNodeResponse," : ""}
} from './${path.basename(directRuntimePath)}'${
    readsPrerenderedPages
      ? `
import { readFarmPrerenderedPage } from './${FARM_PRERENDERED_PAGES_MODULE_FILE}'

farmUsePrerenderedPages(readFarmPrerenderedPage)`
      : ""
  }

export { ${nodeAdapterModule ? "farmDirectFetch, " : ""}farmPrepareNativeRoutes, farmProductionLifecycle }

let farmCloseHookRegistered = false
function registerFarmCloseHook() {
  if (farmCloseHookRegistered) return
  farmCloseHookRegistered = true
  useNitroHooks().hook('close', () =>
    farmProductionLifecycle.close('production-server-closed')
  )
}
${
  usesNitroResponseHook
    ? `
const FARM_PRIVATE_CACHE_DIRECTIVE = /(?:^|,)\\s*(?:private|no-store)\\s*(?:[,=]|$)/i
`
    : ""
}${
    hasPrerenderedPages
      ? `
// A prerendered page's route rule holds its static file's headers, and H3 sets them on
// whatever the server answers at that URL after Farm answered: a Markdown request by
// Accept, or the URL's other trailing-slash spelling. Farm's answer keeps its own headers,
// so a CDN caches its Markdown as it does for a page that renders on request. Headers an
// app's routeRules set still apply, and so does the file's private policy.
const FARM_ROUTE_RULE_HEADERS = new Set(${JSON.stringify(getFarmRouteRuleHeaderNames(config.routeRules))})
const farmPrerenderedPageHeadersKey = Symbol.for('farm.prerenderedPageHeaders')
let farmPrerenderedPageHookRegistered = false
function keepFarmPrerenderedPageHeaders(event, response) {
  const ruleHeaders = event.context?.routeRules?.headers
  if (!ruleHeaders || !event.context) return
  const own = []
  for (const name of Object.keys(ruleHeaders)) {
    const key = name.toLowerCase()
    if (FARM_ROUTE_RULE_HEADERS.has(key)) continue
    if (key === 'cache-control' && FARM_PRIVATE_CACHE_DIRECTIVE.test(String(ruleHeaders[name]))) continue
    own.push([key, response.headers.get(key)])
  }
  if (own.length === 0) return
  if (!farmPrerenderedPageHookRegistered) {
    farmPrerenderedPageHookRegistered = true
    useNitroHooks().hook('response', (response, responseEvent) => {
      const headers = responseEvent.context?.[farmPrerenderedPageHeadersKey]
      if (!headers) return
      try {
        for (const [key, value] of headers) {
          if (value === null) response.headers.delete(key)
          else if (response.headers.get(key) !== value) response.headers.set(key, value)
        }
      } catch {
        // Immutable headers belong to a response Nitro passed through untouched.
      }
    })
  }
  event.context[farmPrerenderedPageHeadersKey] = own
}
`
      : ""
  }${
    hasNitroCacheRouteRules
      ? `
// A swr route rule caches through Nitro, which writes its own public Cache-Control on
// the event after Farm answered, and a headers route rule sets its headers there too. H3
// lets those replace the response's. A response middleware let through keeps Farm's
// private policy and no CDN cache header, so no CDN serves it to others.
const FARM_CDN_CACHE_CONTROL_HEADERS = [
  'cdn-cache-control',
  'vercel-cdn-cache-control',
  'netlify-cdn-cache-control',
  'cloudflare-cdn-cache-control',
]
const farmPrivateCacheControlKey = Symbol.for('farm.privateCacheControl')
let farmPrivateCacheHookRegistered = false
function keepFarmPrivateCacheControl(event, cacheControl) {
  if (!farmPrivateCacheHookRegistered) {
    farmPrivateCacheHookRegistered = true
    useNitroHooks().hook('response', (response, responseEvent) => {
      const value = responseEvent.context?.[farmPrivateCacheControlKey]
      if (!value) return
      try {
        if (response.headers.get('cache-control') !== value) {
          response.headers.set('cache-control', value)
        }
        for (const name of FARM_CDN_CACHE_CONTROL_HEADERS) response.headers.delete(name)
      } catch {
        // Immutable headers belong to a response Nitro passed through untouched.
      }
    })
  }
  if (event.context) event.context[farmPrivateCacheControlKey] = cacheControl
}
`
      : ""
  }
function mergeVaryHeaders(target, source) {
  const values = new Set(
    [target.get('Vary'), source]
      .filter(Boolean)
      .flatMap((value) => value.split(','))
      .map((value) => value.trim())
      .filter(Boolean),
  )

  if (values.size > 0) target.set('Vary', Array.from(values).join(', '))
}

// The peer address the server adapter already knows. The Request handed to
// Farm is rebuilt below and has no socket, so without this a built app cannot
// tell its visitors apart even though its development server can. Mirrors h3's
// getRequestIP without the forwarded header, which only trustProxy may honor.
function resolveFarmClientAddress(event) {
  try {
    return event.req?.context?.clientAddress || event.req?.ip ||
      event.node?.req?.socket?.remoteAddress || undefined
  } catch {
    return undefined
  }
}

function resolveTrustedLocalOrigin(event, request) {
  return resolveTrustedLocalOriginFromSocket(event.node?.req?.socket, event.node?.req, request)
}

${
  hasNitroCacheRouteRules
    ? `
// A swr or cache route rule renders without the request's cookies and headers, and gives
// visitors who arrive together one answer. A guard has to see each visitor's own request, and
// so does locale detection, so a path with either skips the rule's cache and is answered as if
// it had no such rule.
const farmRuleCacheKey = Symbol.for('farm.routeRuleCache')
const farmGuardMetInRuleCache = new Error('[Farm.js] Middleware guards this path, so its route rule cannot cache it.')
export function guardFarmCacheRule(cached) {
  return async function farmCacheRouteRule(event, next) {
    const { req, url } = event
    // Nitro caches no other method and no range request, and leaves them as they came.
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.headers.has('range')) {
      return cached(event, next)
    }
    if (!farmPathNeedsVisitor(new URL(req.url).pathname, () => ({
      request: req._request || req,
      clientAddress: resolveFarmClientAddress(event),
    }))) {
      event.context[farmRuleCacheKey] = true
      try {
        return await cached(event, next)
      } catch (error) {
        // A rewrite led to a guard. Each waiting visitor starts over with their own request.
        if (error !== farmGuardMetInRuleCache) throw error
        event.req = req
        event.url = url
      }
    }
    event.context[farmRuleCacheKey] = false
    return next()
  }
}
`
    : ""
}
${
  isVercel
    ? `
// The seconds an isr route rule lets Vercel's CDN keep a page. Without an end (isr: true) it
// keeps the page until the next deployment, whose cache starts empty. A swr or cache rule goes
// through Nitro's cache, which sets its own Cache-Control.
function resolveFarmIsrSeconds(rules) {
  if (!rules?.isr || rules.cache) return 0
  const seconds = typeof rules.isr === 'object' ? rules.isr.expiration : rules.isr
  return typeof seconds === 'number' ? seconds : 31536000
}
`
    : ""
}
// Export the event handler for Nitro
export default async function farmNitroEventHandler(event) {
  registerFarmCloseHook()
  // Abort only on an actual disconnect, the same events as Farm's development
  // server. srvx's NodeRequest already aborts that way via ._request, a real Request: app code
  // (middleware, server functions, plugin hooks) may copy or forward it, which new Request()
  // and fetch() refuse for the wrapper. Other Node adapters get a copy with Farm's own signal.
  const node = event.node
  const srvxRequest = event.req?._request
  const webRequest = srvxRequest || event.req
  const request = !srvxRequest && !webRequest?.runtime?.node?.res && node?.req && node?.res
    ? new Request(webRequest, { signal: createFarmNodeRequestAbortSignal(node.req, node.res) })
    : webRequest
${hasNitroCacheRouteRules ? "  let farmGuardedResponse = false\n  let farmGuardMet = false\n" : ""}  const response = await handler.fetch(request, {
    waitUntil: (promise) => event.waitUntil(promise),
    onResponseFinished: createResponseFinishedHook(event),
    trustedLocalOrigin: ${imageRuntime === "none" ? "undefined" : "resolveTrustedLocalOrigin(event, request)"},
    clientAddress: resolveFarmClientAddress(event),${
      isVercel
        ? `
    routeRuleIsr: resolveFarmIsrSeconds(event.context?.routeRules),`
        : ""
    }${
      hasNitroCacheRouteRules
        ? `
    routeRuleCache: Boolean(event.context?.routeRules?.cache) && event.context[farmRuleCacheKey] !== false,
    onGuardedResponse: () => {
      farmGuardedResponse = true
    },
    onGuardMet: () => {
      farmGuardMet = true
    },`
        : ""
    }
  })${
    hasNitroCacheRouteRules
      ? `
  if (farmGuardMet && event.context?.[farmRuleCacheKey]) {
    response.body?.cancel().catch(() => {})
    throw farmGuardMetInRuleCache
  }`
      : ""
  }

  // Nitro records asset compression negotiation on the event response. Merge
  // Farm's cache signals there so H3 preserves both sets of Vary values. Only
  // merge into a Vary Nitro set: any event header makes H3 rebuild the response
  // around its body, and without one H3 keeps Farm's Vary as it is.
  const nitroHeaders = event.res.headers
  if (nitroHeaders.has('Vary')) {
    const farmVary = response.headers.get('Vary')
    if (farmVary) mergeVaryHeaders(nitroHeaders, farmVary)
  }${
    hasPrerenderedPages
      ? `
  if (event.context?.routeRules?.prerender) keepFarmPrerenderedPageHeaders(event, response)`
      : ""
  }${
    hasNitroCacheRouteRules
      ? `
  const farmCacheControl = response.headers.get('cache-control')
  if (
    // A guarded response, or any response Farm kept private under a swr or cache rule: the
    // rule's cache does not store it, and the rule's public Cache-Control must not reach a CDN.
    (farmGuardedResponse || event.context?.routeRules?.cache) &&
    farmCacheControl &&
    FARM_PRIVATE_CACHE_DIRECTIVE.test(farmCacheControl)
  ) {
    keepFarmPrivateCacheControl(event, farmCacheControl)
  }`
      : ""
  }
  return ${nodeAdapterModule ? "toFarmNodeResponse(request, response)" : "response"}
}
  `.trim();

  await fs.writeFile(directRuntimePath, directRuntimeCode);
  await fs.writeFile(nitroEntryPath, nitroEntryCode);
  const farmCacheRulePath = hasNitroCacheRouteRules
    ? path.join(ssrOutputDir, "farm-cache-rule.mjs")
    : null;
  if (farmCacheRulePath) {
    await fs.writeFile(
      farmCacheRulePath,
      createFarmCacheRule({
        nitroCacheRule: resolveNitroCacheRule(resolveNitroPackageEntry(root)),
        nitroEntryFile: path.basename(nitroEntryPath),
      }),
    );
  }
  // `farm build --desktop`: the entry exports start() for the shell and guards every request.
  const desktopServerEntry = config.desktop
    ? {
        basePath: config.basePath === "/" ? "" : config.basePath || "",
        guardModule: "@farm.js/core/internal/desktop-guard",
      }
    : undefined;
  if (desktopServerEntry) {
    if (preset !== "bun" && preset !== "node-server") {
      throw new Error(
        `[Farm] A desktop build runs its server in the shell, so it needs the "bun" or "node-server" preset, not "${preset}".`,
      );
    }
    await fs.writeFile(
      path.join(ssrOutputDir, FARM_DESKTOP_ENV_MODULE_FILE),
      FARM_DESKTOP_ENV_MODULE_SOURCE,
    );
  }
  const farmNodeServerEntryPath =
    preset === "node-server" ? path.join(ssrOutputDir, "farm-node-server-entry.mjs") : null;
  if (farmNodeServerEntryPath && nodeAdapterModule) {
    await fs.writeFile(
      farmNodeServerEntryPath,
      createFarmNodeServerEntry({
        nitroEntryFile: path.basename(nitroEntryPath),
        nodeAdapterModule,
        server: config.server,
        websocketAdapterModule: resolveNitroRuntimeDependency(root, "crossws/adapters/node"),
        desktop: desktopServerEntry,
      }),
    );
  }
  // Nitro's bun entry leaves SIGTERM to srvx, which skips Farm's lifecycle and keeps an
  // idle server alive for a second; Farm's entry drains and exits like the Node one.
  const farmBunServerEntryPath =
    preset === "bun" ? path.join(ssrOutputDir, "farm-bun-server-entry.mjs") : null;
  if (farmBunServerEntryPath) {
    await fs.writeFile(
      farmBunServerEntryPath,
      createFarmBunServerEntry({
        nitroEntryFile: path.basename(nitroEntryPath),
        bunAdapterModule: resolveNitroRuntimeDependency(root, "srvx/bun"),
        server: config.server,
        websocketAdapterModule: resolveNitroRuntimeDependency(root, "crossws/adapters/bun"),
        desktop: desktopServerEntry,
      }),
    );
  }
  const farmNetlifyEntryPath =
    preset === "netlify" ? path.join(ssrOutputDir, "farm-netlify-entry.mjs") : null;
  if (farmNetlifyEntryPath) {
    await fs.writeFile(
      farmNetlifyEntryPath,
      createFarmNetlifyEntry({
        nitroNetlifyEntry: resolveNitroNetlifyEntry(resolveNitroPackageEntry(root)),
      }),
    );
  }
  const farmAzureEntryPath =
    preset === AZURE_PRESET ? path.join(ssrOutputDir, "farm-azure-entry.mjs") : null;
  if (farmAzureEntryPath) {
    await fs.writeFile(
      farmAzureEntryPath,
      createFarmAzureEntry({
        nitroAzureUtils: resolveNitroAzureUtils(resolveNitroPackageEntry(root)),
      }),
    );
  }
  // On Workers, only the prerendered pages that post server actions reach the worker.
  const farmCloudflarePagesPath =
    preset === "cloudflare-pages" ||
    (isCloudflareWorker && resolveFarmIslxActionsMode(config) !== null)
      ? path.join(ssrOutputDir, "farm-cloudflare-pages.mjs")
      : null;
  if (farmCloudflarePagesPath) {
    await fs.writeFile(farmCloudflarePagesPath, FARM_CLOUDFLARE_PAGES_HANDLER_SOURCE);
  }
  // Written again once the build knows its prerendered pages, before Nitro bundles the server.
  const prerenderedPagesModulePath =
    readsPrerenderedPages || farmCloudflarePagesPath
      ? path.join(ssrOutputDir, FARM_PRERENDERED_PAGES_MODULE_FILE)
      : null;
  if (prerenderedPagesModulePath) {
    await fs.writeFile(prerenderedPagesModulePath, createFarmPrerenderedPagesModule(preset, []));
  }
  const prebuiltSSRPlugin = createExternalSSRBundlePlugin(
    nitroEntryPath,
    ssrOutputDir,
    ssrEntryFile,
    [directRuntimePath],
  );
  const nitroRouteRules = routeRulesToNitroRouteRules(config.routeRules);
  const configuredNitroRouteRules = nitroRouteRulesBelowBasePath(
    varyFarmNitroCacheRules(isVercel ? setVercelSwrLifetimes(nitroRouteRules) : nitroRouteRules, [
      ...(config.md.enabled ? ["accept"] : []),
      ...(shouldBuildFarmMobileClient(config) ? ["x-farm-shell"] : []),
      ...(resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config)) === "islands"
        ? ["f-layouts"]
        : []),
    ]),
    config.basePath,
    resolveFarmAPIServerBasePath(config.api),
    config.trailingSlash,
  );
  // Visitors request a page below the basePath, and the platform serves a prerendered file
  // only at the URL it was written for, so the page is rendered at its public URL. Farm's
  // headers() and routeRules are written for the app path, so they are matched on it.
  // The public URL carries the app's trailingSlash preference: any other spelling is answered
  // with Farm's body-less 308 to it, which Nitro would save as the page, an empty file.
  // A docs file (page data, a stylesheet) is no page: it answers without the slash alone.
  const toPrerenderPublicPath = (route: string) =>
    normalizeFarmTrailingSlashPathname(
      applyFarmBasePath(encodePageUrl(route), config.basePath),
      config.trailingSlash === true && !docsFileRoutes.has(route),
    );
  // Nitro's prerenderer names a route by its decoded URL.
  const prerenderPublicPathByNitroRoute = new Map(
    prerenderRoutes.map((route) => {
      const publicPath = toPrerenderPublicPath(route);
      return [decodeURI(publicPath), publicPath];
    }),
  );
  const getPrerenderPublicPath = (route: { route: string }) =>
    prerenderPublicPathByNitroRoute.get(route.route) ?? route.route;
  // Nitro prerenders every path whose rule says so, without Farm's checks and only when another
  // page starts the prerenderer. The build decided on these pages above, and marks the ones it
  // writes below.
  for (const pathname of prerenderRulePages) {
    for (const source of [
      pathname,
      applyFarmBasePath(pathname, config.basePath),
      toPrerenderPublicPath(pathname),
    ]) {
      const rule = configuredNitroRouteRules[source];
      if (rule?.prerender === true) {
        configuredNitroRouteRules[source] = { ...rule, prerender: undefined };
      }
    }
  }
  const edgeGuardedPrerenderRouteSet = new Set(edgeGuardedPrerenderRoutes);
  const prerenderNitroRouteRules = Object.fromEntries(
    prerenderRoutes.map((route) => {
      const publicPath = toPrerenderPublicPath(route);
      const configuredRule: (typeof configuredNitroRouteRules)[string] = Object.assign(
        {},
        ...getPageUrlSpellings(route).map((spelling) => configuredNitroRouteRules[spelling]),
      );
      const { headers: configuredHeaders, ...restConfiguredRule } = configuredRule;
      const headers = withFarmEdgeGuardedPrerenderHeaders(
        {
          ...getPrerenderRouteHeaders(
            route,
            configuredHeaderRoutes,
            docsStylesheets.has(route) ? FARM_IMMUTABLE_ASSET_CACHE_CONTROL : undefined,
          ),
          ...configuredHeaders,
        },
        edgeGuardedPrerenderRouteSet.has(route),
      );
      const rule = {
        ...restConfiguredRule,
        prerender: true,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      };
      return [publicPath, rule];
    }),
  );
  const farmPrerenderRouteRulePaths = new Set<string>([
    ...Object.keys(prerenderNitroRouteRules),
    ...(staticNotFoundPrerenderPath ? [staticNotFoundPrerenderPath] : []),
  ]);

  // The client output is final here: the hashed stylesheet copy and the farm-client.js shim are
  // its last writes, so each precompressed copy is of the bytes the server sends. Start compressing
  // in the background (with a content-addressed cache) so Nitro setup, copyPublicAssets, and
  // prerendering overlap with Brotli/zstd work; the `.br` and `.zst` files are flushed before the
  // final Nitro server build scans `output.publicDir`.
  const brotliCacheDir = path.join(root, distDir, "cache", "brotli");
  const pendingClientBrotli =
    preset === "node-server" || preset === "bun"
      ? await startFarmClientBrotliAssets(clientOutputDir, undefined, {
          cacheDir: brotliCacheDir,
          concurrency: 2,
          zstd: true,
        })
      : null;

  // Content-hashed client files never change, so they are cached for a year. Vercel gets the same
  // policy from the immutable route postProcessVercelOutput writes, which replaces Nitro's routes.
  const immutableAssets = isVercel
    ? { publicAssets: [], routeRules: {} }
    : planFarmImmutableAssets({
        clientOutputDir,
        files: pendingClientBrotli
          ? pendingClientBrotli.outputUrlPaths
          : await listFarmClientOutputFiles(clientOutputDir),
        routeRules: configuredNitroRouteRules,
        routePaths: [
          ...[...routeManager.getRoutes().keys()].map((pattern) =>
            applyFarmBasePath(pattern, config.basePath),
          ),
          ...apiRouteManager.getRoutes().keys(),
          resolveFarmAPIServerBasePath(config.api),
        ],
      });

  let nitroConfig: NitroConfig = {
    preset,
    ...resolveFarmVercelSkewProtection(preset, config.deploy?.vercel?.skewProtection),
    ...(farmNodeServerEntryPath ? { entry: farmNodeServerEntryPath } : {}),
    ...(farmBunServerEntryPath ? { entry: farmBunServerEntryPath } : {}),
    ...(farmNetlifyEntryPath ? { entry: farmNetlifyEntryPath } : {}),
    ...(farmAzureEntryPath
      ? {
          entry: farmAzureEntryPath,
          azure: { config: { platform: { apiRuntime: AZURE_API_RUNTIME } } },
        }
      : {}),
    // The response hooks that keep Farm's headers under a route rule's (nitro-entry).
    ...(usesNitroResponseHook ? { features: { runtimeHooks: true } } : {}),
    rootDir: root,
    // Farm registers every handler, task, and plugin explicitly. Scanning the
    // project root would bundle an app's own `middleware/`, `api/`, `routes/`,
    // `plugins/`, or `tasks/` folder, or a root `server.ts` (common without a
    // `src` directory), as Nitro handlers outside Farm's aliases.
    serverDir: false,
    serverEntry: false,
    buildDir: path.join(root, distDir, ".nitro"),
    alias: {
      ...resolveNitroInternalRuntimeAliases(root),
      ...(farmCacheRulePath ? { [NITRO_CACHE_RULE_ID]: toPosixPath(farmCacheRulePath) } : {}),
    },
    compatibilityDate: "2024-12-01",
    output: resolveFarmNitroOutputConfig(preset, outputDir),
    // Nitro gives the root directory no Cache-Control on any preset (it falls through to the
    // app), so public files keep revalidating; the hashed directories carry their own maxAge.
    publicAssets: [{ dir: clientOutputDir, baseURL: "/" }, ...immutableAssets.publicAssets],
    // A self-hosted Node or Bun server sends static files itself, so precompress
    // them with gzip and let Nitro serve that by Accept-Encoding. Brotli at Nitro's
    // fixed top quality on every file cost a docs app ~20 s of build CPU, so only
    // client scripts and stylesheets (writeFarmClientBrotliAssets) and prerendered pages
    // (createPrerenderCompressionQueue) get a brotli copy, at a lower quality.
    // Serverless and edge targets sit behind a CDN that compresses.
    ...(preset === "node-server" || preset === "bun"
      ? { compressPublicAssets: { gzip: true } }
      : {}),
    // Nitro gzips every server output file at level 9, node_modules included, to
    // print sizes after the build. A self-hosted server is never shipped compressed,
    // so list plain sizes; zipped serverless and edge bundles keep the gzip column.
    ...(preset === "node-server" || preset === "bun"
      ? { logging: { compressedSizes: false } }
      : {}),
    ...(prerenderRoutes.length > 0 || staticNotFoundPrerenderPath
      ? {
          prerender: {
            crawlLinks: false,
            failOnError: true,
            // Nitro's default renders one route at a time. Each prerender request is
            // answered independently, as by the production server, so keeping several
            // in flight overlaps the worker's rendering with this thread's per-route work.
            concurrency: Math.min(os.availableParallelism(), 8),
            workers: resolveFarmPrerenderWorkers(
              prerenderRoutes.length + (staticNotFoundPrerenderPath ? 1 : 0),
            ),
            routes: [
              ...prerenderRoutes.map(toPrerenderPublicPath),
              ...(staticNotFoundPrerenderPath ? [staticNotFoundPrerenderPath] : []),
            ],
            // Cloudflare's asset server answers a directory index (about/index.html) at the
            // trailing-slash URL and redirects the other spelling to it, so a page is written as
            // about.html unless trailingSlash asks for the slash, as Nitro's Netlify and Vercel
            // presets already write it.
            ...(preset.startsWith("cloudflare")
              ? { autoSubfolderIndex: config.trailingSlash === true }
              : {}),
          },
        }
      : {}),
    experimental: {
      tasks: farmWorkflows.workflows.length > 0 || Object.keys(farmCron.tasks).length > 0,
    },
    tasks: {
      ...farmWorkflows.tasks,
      ...farmCron.tasks,
    },
    // Vercel crons call Farm's own secret-checked workflow and cron routes
    // (postProcessVercelOutput). Nitro's Vercel preset would also turn
    // scheduledTasks into a `/_vercel/cron` route that runs tasks without a
    // secret check unless CRON_SECRET is set, and double-schedules them when it is.
    scheduledTasks: isVercel ? {} : scheduledTasks,
    ...(isCloudflareWorker && cloudflareCronConfig
      ? {
          cloudflare: cloudflareCronConfig,
        }
      : {}),
    // Use serverHandlers to define our workflow handler first, then the catch-all handler.
    handlers: [
      ...(farmCloudflarePagesPath
        ? [{ route: "/**", middleware: true, handler: toPosixPath(farmCloudflarePagesPath) }]
        : []),
      ...(farmWorkflows.handlerPath
        ? [
            {
              route: `${config.workflows.route}/**`,
              handler: farmWorkflows.handlerPath,
            },
          ]
        : []),
      {
        route: "/**",
        handler: toPosixPath(nitroEntryPath),
      },
    ],
    routeRules: {
      "/**": {
        prerender: false,
      },
      ...immutableAssets.routeRules,
      ...configuredNitroRouteRules,
      // Exact user rules must retain their runtime settings without replacing
      // the headers and prerender marker generated for a safe physical page.
      ...prerenderNitroRouteRules,
      ...(staticNotFoundPrerenderPath
        ? { [staticNotFoundPrerenderPath]: { prerender: true } }
        : {}),
    },
    rollupConfig: {
      external: nitroRollupExternal,
      plugins: [
        // On Cloudflare, Nitro imports @vercel/og's `?module` wasm files as
        // precompiled modules, and bundles @vercel/og itself when the SSR
        // graph kept it external.
        ...(isCloudflareImagePreset(preset)
          ? [createVercelOgFontInlinePlugin()]
          : hasGeneratedMetadataImages && !useExternalMetadataImageRuntime
            ? [createMetadataImageWasmPlugin()]
            : []),
        // Workers bundle React here rather than loading it from node_modules.
        // Unenv rewrites `process` before Nitro's own replacements run, so
        // React's development builds would otherwise ship next to production.
        ...(isCloudflareWorker
          ? [createReactProductionModePlugin(), createWorkerProcessRequirePlugin()]
          : []),
        ...(preset.startsWith("cloudflare") ? [farmCloudflareModulesPlugin("worker")] : []),
      ],
    },
    // Keep the public Nitro boolean intact for build hooks. Farm replaces
    // Nitro's minifier only when no custom OXC transform was requested.
    minify: true,
    sourcemap: false, // Skip sourcemaps for faster build
  };
  const baseNitroRouteRules = nitroConfig.routeRules;
  const initialSSRRebundleOptions = snapshotSSRRebundleOptions(nitroConfig);

  if (pluginManager) {
    nitroConfig = await pluginManager.runHookSerial("beforeNitroBuild", nitroConfig);
  }

  const expectedServerDir = runtimeServerOutputDir;
  const customRollupKeys = Object.keys(nitroConfig.rollupConfig || {}).filter(
    (key) => key !== "external" && key !== "plugins",
  );
  const hasCustomOxcOptions = Boolean(nitroConfig.oxc && Object.keys(nitroConfig.oxc).length > 0);
  const hasLateBuildMutationConfig = Boolean(
    Object.keys(nitroConfig.hooks || {}).length > 0 ||
    (Array.isArray(nitroConfig.modules) ? nitroConfig.modules.some(Boolean) : nitroConfig.modules),
  );
  const isDirectNodeFetchEligible =
    farmNodeServerEntryPath !== null &&
    Boolean(nodeAdapterModule) &&
    !desktopServerEntry &&
    !hasNitroCacheRouteRules &&
    !hasPrerenderedPages &&
    staticNotFoundPrerenderPath === null &&
    !hasFarmNitroRuntimeRouteRule(configuredNitroRouteRules) &&
    !hasLateBuildMutationConfig &&
    (!nitroConfig.plugins || nitroConfig.plugins.length === 0) &&
    (nitroConfig.handlers?.length ?? 0) === 1 &&
    path.resolve(nitroConfig.handlers?.[0]?.handler || "") === nitroEntryPath &&
    isDeepStrictEqual(nitroConfig.routeRules, baseNitroRouteRules);
  if (farmNodeServerEntryPath && nodeAdapterModule && isDirectNodeFetchEligible) {
    await fs.writeFile(
      farmNodeServerEntryPath,
      createFarmNodeServerEntry({
        nitroEntryFile: path.basename(nitroEntryPath),
        directEntryFile: path.basename(directRuntimePath),
        nodeAdapterModule,
        server: config.server,
        websocketAdapterModule: resolveNitroRuntimeDependency(root, "crossws/adapters/node"),
        basePath: config.basePath || "/",
        desktop: desktopServerEntry,
        directFetch: true,
      }),
    );
  }
  const hasUnsupportedSSRRebundleOverrides = !isDeepStrictEqual(
    initialSSRRebundleOptions,
    snapshotSSRRebundleOptions(nitroConfig),
  );
  const requestedBuilder = nitroConfig.builder ?? process.env.NITRO_BUILDER;
  // Nitro's build is the one Farm configured: nothing else changes how it bundles the SSR graph.
  const nitroBuildIsFarms =
    (requestedBuilder === undefined ||
      requestedBuilder === "rollup" ||
      requestedBuilder === "rolldown") &&
    nitroConfig.sourcemap === false &&
    !hasCustomOxcOptions &&
    !hasLateBuildMutationConfig &&
    !hasUnsupportedSSRRebundleOverrides &&
    nitroConfig.rollupConfig?.external === nitroRollupExternal &&
    !hasRollupPlugins(nitroConfig.rollupConfig?.plugins) &&
    customRollupKeys.length === 0 &&
    Boolean(
      nitroConfig.handlers?.some(
        (handler) => path.resolve(handler?.handler || "") === nitroEntryPath,
      ),
    );
  const canReusePrebuiltSSR =
    isPrebuiltSSRCandidate &&
    PREBUILT_SSR_PRESETS.has(nitroConfig.preset ?? "") &&
    nitroBuildIsFarms &&
    path.resolve(nitroConfig.output?.serverDir || "") === path.resolve(expectedServerDir);
  // The prerenderer's temporary server always runs in Node, here, whatever the deploy target, so
  // it can import the prebuilt SSR bundle instead of Nitro bundling the SSR graph again for it.
  const prerenderReusesPrebuiltSSR =
    (prerenderRoutes.length > 0 || staticNotFoundPrerenderPath !== null) &&
    ssrExternalsArePackaged &&
    nitroBuildIsFarms;
  const selectRolldownBuilder =
    canReusePrebuiltSSR && requestedBuilder === undefined && (await canUseRolldownBuilder());
  if (selectRolldownBuilder) nitroConfig.builder = "rolldown";
  const useRolldownBuilder =
    canReusePrebuiltSSR && (nitroConfig.builder ?? process.env.NITRO_BUILDER) === "rolldown";

  const shouldMinify = nitroConfig.minify !== false;
  // Docs adapters serialize provider-script functions with toString(), so their
  // builds have always minified without name preservation.
  const keepServerNames = !(config.docs?.enabled && config.docs.adapter?.server);
  const useFarmServerMinifier =
    shouldMinify &&
    nitroConfig.sourcemap === false &&
    !hasCustomOxcOptions &&
    !hasLateBuildMutationConfig;
  const serverChunkMinifier = useFarmServerMinifier
    ? createServerChunkMinifyPlugin({ keepNames: keepServerNames, target: "esnext" })
    : null;
  // The prebuilt Node output copies the whole SSR bundle, its assets included, beside the
  // server. When Nitro rebundles the SSR output instead, it must also emit the files that
  // server code reads from beside itself.
  const ssrRollupPlugin = canReusePrebuiltSSR
    ? prebuiltSSRPlugin
    : createServerReadSSRAssetsPlugin(ssrBundle, ssrOutputDir);
  const configuredRollupPlugins = nitroConfig.rollupConfig?.plugins;
  nitroConfig.rollupConfig = {
    ...nitroConfig.rollupConfig,
    plugins: [
      ...(Array.isArray(configuredRollupPlugins)
        ? configuredRollupPlugins
        : configuredRollupPlugins
          ? [configuredRollupPlugins]
          : []),
      ...(ssrRollupPlugin ? [ssrRollupPlugin] : []),
      ...(desktopServerEntry ? [createFarmDesktopEnvPlugin()] : []),
      // Added after the checks above: it changes no SSR output, only how public files answer
      // `Range` and how a prerendered page's other slash spelling redirects. Nitro's static
      // handler answers both spellings, and a route rule cannot redirect one of them: Nitro's
      // router matches the rule at the canonical URL too, which loops on h3 before 2.0.8.
      // Platform presets serve their own static files and redirects.
      createNitroStaticRangePlugin(
        resolveNitroPackageEntry(root),
        isVercel || preset.startsWith("cloudflare") || preset.startsWith("netlify")
          ? []
          : prerenderRoutes.map(toPrerenderPublicPath),
        { nativeScreens: Boolean(config.mobileClient) },
      ),
      ...(Object.keys(scheduledTasks).length > 0
        ? [
            createNitroScheduleRunnerPlugin(
              resolveNitroPackageEntry(root),
              Object.keys(farmCron.tasks),
            ),
          ]
        : []),
    ],
  };

  nitroConfig.minify = useFarmServerMinifier ? false : shouldMinify;

  // Nothing of the app's own reaches the adapter, so the one this package ships may be the one
  // Nitro would bundle. The signature decides.
  const nodeAdapterSignature =
    canReusePrebuiltSSR &&
    isDirectNodeFetchEligible &&
    useFarmServerMinifier &&
    keepServerNames &&
    requestedBuilder === undefined &&
    !useExternalMetadataImageRuntime &&
    !pluginManager?.hasHook("beforeNitroBuild")
      ? signFarmNodeAdapter({
          entries: {
            server: await fs.readFile(farmNodeServerEntryPath, "utf8"),
            // The adapter imports the app's entry by a package import, whatever its file is named.
            direct: directRuntimeCode.replace(
              `'./${ssrEntryFile}'`,
              `'${FARM_SSR_PACKAGE_IMPORT}'`,
            ),
            nitro: nitroEntryCode,
          },
          modulePaths: {
            [nodeAdapterModule!]: "srvx/node",
            [resolveNitroRuntimeDependency(root, "crossws/adapters/node")]: "crossws/adapters/node",
          },
          nitroConfig,
          nativeScreens: Boolean(config.mobileClient),
        })
      : null;
  let nodeAdapterTemplate: ReturnType<typeof createFarmNodeAdapterTemplatePlugin> | undefined;
  if (nodeAdapterTemplateDir) {
    if (!nodeAdapterSignature) throw new Error("This app cannot be the shipped Node adapter.");
    nodeAdapterTemplate = createFarmNodeAdapterTemplatePlugin();
    (nitroConfig.rollupConfig.plugins as unknown[]).push(nodeAdapterTemplate);
  }
  const nodeAdapter =
    nodeAdapterSignature && !nodeAdapterTemplateDir && !hasOwnNitroConfiguration(root, process.env)
      ? findFarmNodeAdapter({
          coreRoot: farmCoreRoot,
          signature: nodeAdapterSignature,
          nitroEntry: resolveNitroPackageEntry(root),
        })
      : null;
  let nitroBuilder: FarmNitroBuilder;
  if (nodeAdapter) {
    // The build cache compares what a build read, and Nitro's bundle would have read these.
    for (const source of nodeAdapter.sources) recordFarmBuildModule(source);
    nitroBuilder = createFarmNodeAdapterBuilder(nodeAdapter) as unknown as FarmNitroBuilder;
  } else {
    const nitroBuilderResult = await (nitroBuilderResultPromise ?? preloadFarmNitroBuilder());
    if (nitroBuilderResult.status === "rejected") throw nitroBuilderResult.reason;
    nitroBuilder = nitroBuilderResult.value;
  }

  // Build with Nitro
  const nitroInstance = await nitroBuilder.createNitro(nitroConfig);
  // Nitro lists prerendered routes as they finish, and presets serialize that list
  // (Vercel overrides, Azure routes). Restore the request order so concurrent
  // prerendering writes the same output as rendering one route at a time.
  let prerenderOrder = new Map<string, number>();
  nitroInstance.hooks.hook("prerender:routes", (routes) => {
    prerenderOrder = new Map(
      Array.from(routes, (route, index): [string, number] => {
        try {
          return [decodeURI(route), index];
        } catch {
          return [route, index];
        }
      }),
    );
  });
  // Nitro looks a route's rule up by its decoded URL, while its router keys rules by the encoded
  // one. A page whose two URLs differ then meets only the catch-all rule that prerenders nothing.
  // The pages are listed above, so that rule can step aside while Nitro renders them.
  if (prerenderRoutes.some((route) => encodePageUrl(route) !== decodeURI(encodePageUrl(route)))) {
    const catchAllRule = nitroInstance.options.routeRules["/**"];
    nitroInstance.hooks.hook("prerender:routes", (routes) => {
      nitroInstance.options.routeRules["/**"] = { ...catchAllRule, prerender: undefined };
      // The rule also kept Nitro from rendering `/x%26y` as `/x%2526y`, after the page's own `/x&y`.
      for (const route of routes) if (encodeURI(decodeURI(route)) !== route) routes.delete(route);
    });
    nitroInstance.hooks.hook("prerender:done", () => {
      nitroInstance.options.routeRules["/**"] = catchAllRule;
    });
  }
  nitroInstance.hooks.hook("prerender:done", ({ prerenderedRoutes }) => {
    const orderOf = (route: string) => prerenderOrder.get(route) ?? Number.MAX_SAFE_INTEGER;
    prerenderedRoutes.sort((a, b) => orderOf(a.route) - orderOf(b.route));
  });
  const prerenderedPages: FarmPrerenderedPage[] = [];
  nitroInstance.hooks.hook("prerender:done", async ({ prerenderedRoutes }) => {
    for (const route of prerenderedRoutes) {
      if (!route.fileName?.endsWith(".html") || route.route === staticNotFoundPrerenderPath) {
        continue;
      }
      prerenderedPages.push({ pathname: getPrerenderPublicPath(route), fileName: route.fileName });
    }
    if (prerenderedPagesModulePath) {
      await fs.writeFile(
        prerenderedPagesModulePath,
        createFarmPrerenderedPagesModule(preset, prerenderedPages),
      );
    }
  });
  // A page that answers with something other than its HTML, such as the body-less 307/308 of a
  // `redirect()` it calls, has no page to save: Nitro would write that empty body as the page's
  // file and serve it as a blank 200. Keep such a page server-handled, with the route rules any
  // other server-handled page has, so each request gets the page's own response.
  const prerenderPagePaths = new Set(
    prerenderRoutes.filter((pathname) => !docsFileRoutes.has(pathname)).map(toPrerenderPublicPath),
  );
  let skippedNonHtmlPrerenderRoute = false;
  const keepPrerenderRouteServerHandled = (route: { route: string; skip?: boolean }) => {
    route.skip = true;
    skippedNonHtmlPrerenderRoute = true;
    const publicPath = getPrerenderPublicPath(route);
    const configuredRule = configuredNitroRouteRules[publicPath];
    if (configuredRule) nitroInstance.options.routeRules[publicPath] = configuredRule;
    else delete nitroInstance.options.routeRules[publicPath];
  };
  // experimental.staticPages: a candidate is written only if its render read no request state.
  // Any other answer, a failed render included, keeps it server-handled without failing the
  // build: the page asked for nothing. "analyze" keeps every candidate on the server and reports.
  const staticPageCandidatePublicPaths = new Map(
    staticPageCandidatePaths.map((pathname) => [toPrerenderPublicPath(pathname), pathname]),
  );
  const staticPageVerdicts = new Map<string, string | null>();
  if (staticPageCandidatePublicPaths.size > 0) {
    nitroInstance.hooks.hook("prerender:generate", (route) => {
      const pathname = staticPageCandidatePublicPaths.get(getPrerenderPublicPath(route));
      if (pathname === undefined) return;
      const refusal = getFarmStaticPageRefusal(route);
      staticPageVerdicts.set(pathname, refusal);
      if (route.error) {
        route.error = undefined;
        if (appliesStaticPageVerdict(pathname)) {
          logger.warn(
            `↪ Keeping ${pathname} server-handled: ${refusal}. Fix the page, or export ` +
              `\`dynamic = "force-dynamic"\` to render it on each request.`,
          );
        }
      } else if (refusal && appliesStaticPageVerdict(pathname)) {
        logger.info(`↪ Keeping ${pathname} server-handled (${refusal})`);
      }
      if (refusal || !appliesStaticPageVerdict(pathname)) keepPrerenderRouteServerHandled(route);
    });
  }
  nitroInstance.hooks.hook("prerender:generate", (route) => {
    if (route.error || route.skip || !prerenderPagePaths.has(getPrerenderPublicPath(route))) return;
    if (route.contentType?.toLowerCase().includes("html")) return;
    keepPrerenderRouteServerHandled(route);
    logger.info(`↪ Keeping SSG route ${route.route} server-handled (it does not render HTML)`);
  });
  nitroInstance.hooks.hook("prerender:done", () => {
    if (skippedNonHtmlPrerenderRoute) nitroInstance.routing.sync();
  });
  if (config.md?.enabled) {
    // A prerendered page is served as a static file, so it cannot negotiate
    // `Accept: text/markdown`. Send the same Link header dynamic pages send, so
    // agents still find its .md mirror.
    nitroInstance.hooks.hook("prerender:generate", (route) => {
      // A page kept server-handled sends the header itself; a route rule would outlive the file.
      if (route.skip) return;
      if (!route.contentType?.toLowerCase().includes("html") || !hasPrerenderedBody(route)) return;
      const publicPath = getPrerenderPublicPath(route);
      const alternatePath = getFarmMarkdownAlternatePath(config.md, publicPath, {
        routePathname: (pathname) => routeManager.toRoutePathname(pathname),
      });
      if (!alternatePath) return;
      const routeRule = nitroInstance.options.routeRules[publicPath] || {};
      const alternate = `<${alternatePath}>; rel="alternate"; type="text/markdown"`;
      // Append to a configured Link header, whatever its case, as dynamic pages
      // do; two differently cased keys would leave only one on the response.
      const headers: Record<string, string> = { ...routeRule.headers };
      let link: string | undefined;
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() !== "link") continue;
        link = link ? `${link}, ${headers[key]}` : headers[key];
        delete headers[key];
      }
      headers.Link = !link ? alternate : link.includes(alternate) ? link : `${link}, ${alternate}`;
      nitroInstance.options.routeRules[publicPath] = { ...routeRule, headers };
    });
    nitroInstance.hooks.hook("prerender:done", () => {
      nitroInstance.routing.sync();
    });
  }
  if (config.security.csp && config.security.csp.nonce) {
    nitroInstance.hooks.hook("prerender:generate", async (route) => {
      // A page kept server-handled answers with its own nonce. The hashes of this one render
      // would replace it on every response and block the scripts of each later render.
      if (route.skip) return;
      if (!route.contentType?.toLowerCase().includes("html")) return;
      const html = route.contents;
      if (!html) return;
      const staticCsp = await applyFarmCspHashesToHtml(html, config.security);
      if (!staticCsp) return;
      const publicPath = getPrerenderPublicPath(route);

      route.contents = staticCsp.html;
      const routeRule = nitroInstance.options.routeRules[publicPath] || {};
      const headers = { ...routeRule.headers };
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === staticCsp.header.key.toLowerCase()) delete headers[key];
      }
      headers[staticCsp.header.key] = staticCsp.header.value;
      nitroInstance.options.routeRules[publicPath] = { ...routeRule, headers };
    });
    nitroInstance.hooks.hook("prerender:done", () => {
      // The final adapter build reads both the resolved options and Nitro's
      // routing index. Refresh the latter after per-page policies are known.
      nitroInstance.routing.sync();
    });
  }
  if (docsStylesheets.size > 0) {
    const docsPagePaths = new Set(prerenderedDocsPages.map(toPrerenderPublicPath));
    nitroInstance.hooks.hook("prerender:done", async ({ prerenderedRoutes }) => {
      const page = prerenderedRoutes.find(
        (route) => route.fileName && docsPagePaths.has(getPrerenderPublicPath(route)),
      );
      const { publicDir } = nitroInstance.options.output;
      const html = page?.fileName
        ? await fs.readFile(path.join(publicDir, page.fileName), "utf8")
        : "";
      for (const publicPath of [...docsStylesheets].map(toPrerenderPublicPath)) {
        // An older adapter's pages link the stylesheet without a version, so a browser that keeps
        // it would miss the next deployment's.
        if (html.includes(`${publicPath}?`)) continue;
        const headers = nitroInstance.options.routeRules[publicPath]?.headers;
        if (headers && headers["cache-control"] === FARM_IMMUTABLE_ASSET_CACHE_CONTROL) {
          headers["cache-control"] = PRERENDERED_FILE_CACHE_CONTROL;
        }
      }
      nitroInstance.routing.sync();
    });
  }
  // experimental.staticNotFound: the not-found page must answer its own URL with status 404 and
  // HTML, rendered as for any visitor. Registered after the Markdown and CSP hooks, so the file
  // already carries its CSP hashes. Any other answer keeps missing URLs on the server.
  let staticNotFoundWritten = false;
  let staticNotFoundRefusal: string | null = null;
  if (staticNotFoundPrerenderPath) {
    nitroInstance.hooks.hook("prerender:generate", (route) => {
      if (route.route !== staticNotFoundPrerenderPath) return;
      const status = route.error?.status ?? 200;
      const contentType = route.contentType?.toLowerCase() ?? "";
      route.error = undefined;
      if (status === 404 && contentType.includes("text/html")) {
        staticNotFoundWritten = true;
        return;
      }
      route.skip = true;
      staticNotFoundRefusal = contentType.includes(FARM_STATIC_NOT_FOUND_REFUSAL_TYPE)
        ? route.contents || "the not-found page can't be served as a file"
        : `the build's request for the not-found page answered ${status} instead of 404`;
    });
  }
  nitroInstance.hooks.hook("prerender:config", (prerendererConfig) => {
    // Inherit the prerender preset's server directory. Nitro leaves existing chunks in the
    // deployment directory, including the temporary server the worker imports.
    if (prerendererConfig.output?.serverDir) {
      prerendererConfig.output = { ...prerendererConfig.output };
      delete prerendererConfig.output.serverDir;
    }
    if (
      farmNodeServerEntryPath ||
      farmBunServerEntryPath ||
      farmNetlifyEntryPath ||
      farmAzureEntryPath
    ) {
      delete prerendererConfig.entry;
    }
  });
  if (farmPrerenderRouteRulePaths.size > 0) {
    // Only the parent Nitro instance checks `{ prerender: true }` via `canPrerender()`, and only
    // the final server sends a page's headers. Stripping both from a cloned config keeps the
    // temporary prerender server from compiling a rule for every page.
    nitroInstance.hooks.hook("prerender:config", (prerendererConfig) => {
      if (prerendererConfig.routeRules) {
        prerendererConfig.routeRules = filterPrerenderServerRouteRules(
          prerendererConfig.routeRules,
          farmPrerenderRouteRulePaths,
        );
      }
    });
  }
  if (
    (prerenderRoutes.length > 0 || staticNotFoundPrerenderPath) &&
    isGzipOnlyCompressPublicAssets(nitroInstance.options.compressPublicAssets)
  ) {
    const prerenderCompressionQueue = createPrerenderCompressionQueue(
      nitroInstance.options.output.publicDir,
    );
    nitroInstance.hooks.hook("prerender:route", (route) => {
      prerenderCompressionQueue.enqueue(route);
    });
    nitroInstance.hooks.hook("prerender:done", async () => {
      await prerenderCompressionQueue.flush();
    });
  }
  nitroInstance.hooks.hook("prerender:init", (prerenderer) => {
    const workerEntry = "#farm/prerender-worker";
    prerenderer.options.virtual[workerEntry] = prerenderWorkerEntry(prerenderer.options.entry);
    prerenderer.options.entry = workerEntry;
    prerenderer.hooks.hook("rollup:before", (_prerenderNitro, rollupConfig) => {
      nameCodeSplittingGroups(rollupConfig);
      skipImportAttributesParse(rollupConfig.plugins, ssrOutputDir);
      // Nitro's virtual modules (storage, tasks, ...) emit bare imports of
      // Nitro's own runtime dependencies (unstorage, h3, ...). Their virtual
      // importer is discarded during resolution, so under pnpm's strict
      // node_modules layout these transitive dependencies cannot be resolved,
      // and rollup silently leaves them as bare imports in the temporary
      // prerender server. Importing that server from the output directory
      // then fails with ERR_MODULE_NOT_FOUND (#403). Retry unresolved bare
      // ids from Nitro's own package context so they bundle like the rest.
      const configuredPlugins = rollupConfig.plugins;
      rollupConfig.plugins = [
        // First: the plugins of a Worker's build, which this server shares, leave them to the Worker.
        farmCloudflareModulesPlugin("node"),
        ...(Array.isArray(configuredPlugins)
          ? configuredPlugins
          : configuredPlugins
            ? [configuredPlugins]
            : []),
        createPrerenderRuntimeResolverPlugin(config.root),
        ...(markdownPrecompiledPages
          ? [createPrerenderMarkdownPagesPlugin(markdownPrecompiledPages)]
          : []),
      ];
    });
  });
  await nitroBuilder.prepare(nitroInstance);
  await nitroBuilder.copyPublicAssets(nitroInstance);
  if (prerenderReusesPrebuiltSSR && (!canReusePrebuiltSSR || preset !== "node-server")) {
    nitroInstance.hooks.hook("prerender:config", (prerendererConfig) => {
      const configuredPlugins = prerendererConfig.rollupConfig?.plugins;
      const plugins = Array.isArray(configuredPlugins)
        ? configuredPlugins
        : configuredPlugins
          ? [configuredPlugins]
          : [];
      prerendererConfig.rollupConfig = {
        ...prerendererConfig.rollupConfig,
        plugins: [...plugins.filter((plugin) => plugin !== ssrRollupPlugin), prebuiltSSRPlugin],
      };
    });
  }
  if (prerenderReusesPrebuiltSSR) {
    // The prerenderer builds and immediately imports a temporary server before
    // the final adapter exists. Materialize the same prebuilt SSR package
    // import for that temporary server so it can render the static routes.
    nitroInstance.hooks.hook("prerender:init", (prerenderer) => {
      if (useRolldownBuilder) {
        prerenderer.hooks.hook("rollup:before", (_nitro, rollupConfig) => {
          const rolldownConfig = rollupConfig as typeof rollupConfig & {
            inject?: unknown;
            jsx?: unknown;
          };
          delete rolldownConfig.inject;
          delete rolldownConfig.jsx;
        });
      }
      prerenderer.hooks.hook("compiled", async () => {
        const prerenderServerDir = prerenderer.options.output.serverDir;
        await copyPrebuiltSSRBundle(
          ssrBundle,
          path.join(prerenderServerDir, FARM_SSR_OUTPUT_DIR),
          null,
          fs,
        );
        await registerPrebuiltSSRPackageImport(prerenderServerDir, ssrEntryFile, fs);
      });
    });
  }
  if (
    shipsFarmDocsContent(preset) &&
    docsPrerenderPages.some((pathname) => prerenderRouteSet.has(pathname))
  ) {
    // The deployed server reads docs content, and its pages' "Last updated" dates, from the
    // copy bundled beside it. Give the temporary server the same copy, so a prerendered page
    // shows the date the server would, not the time the build checked the file out.
    nitroInstance.hooks.hook("prerender:init", (prerenderer) => {
      prerenderer.hooks.hook("compiled", async () => {
        await copyFarmDocsContent(config, root, prerenderer.options.output.serverDir, fs, {
          log: false,
        });
      });
    });
  }
  nitroInstance.hooks.hook("rollup:before", (_nitro, rollupConfig) => {
    nameCodeSplittingGroups(rollupConfig);
    skipImportAttributesParse(rollupConfig.plugins, ssrOutputDir);
    if (runsOnDeno(preset)) prefixNodeBuiltinImports(rollupConfig);
  });
  // The whole-build cache stamps every module the server bundles read, the prerenderer's included.
  const recordBundleModules = (rollupConfig: { plugins?: unknown }) => {
    const configuredPlugins = rollupConfig.plugins;
    rollupConfig.plugins = [
      ...(Array.isArray(configuredPlugins)
        ? configuredPlugins
        : configuredPlugins
          ? [configuredPlugins]
          : []),
      farmBuildRecordPlugin(),
    ];
  };
  nitroInstance.hooks.hook("rollup:before", (_nitro, rollupConfig) => {
    recordBundleModules(rollupConfig);
  });
  nitroInstance.hooks.hook("prerender:init", (prerenderer) => {
    prerenderer.hooks.hook("rollup:before", (_nitro, rollupConfig) => {
      recordBundleModules(rollupConfig);
    });
  });
  if (serverChunkMinifier || useRolldownBuilder) {
    // Register after Nitro and user hooks are prepared so the minifier is the
    // final renderChunk transform, matching Nitro's Terser ordering.
    nitroInstance.hooks.hook("rollup:before", (_nitro, rollupConfig) => {
      if (useRolldownBuilder) {
        // Nitro 3 alpha still emits transform options that this Rolldown API
        // rejects. The generated native Node adapter contains neither JSX nor
        // browser-global injections, so omit both without changing its output.
        const rolldownConfig = rollupConfig as typeof rollupConfig & {
          inject?: unknown;
          jsx?: unknown;
        };
        delete rolldownConfig.inject;
        delete rolldownConfig.jsx;
      }
      if (serverChunkMinifier) {
        const configuredPlugins = rollupConfig.plugins;
        rollupConfig.plugins = [
          ...(Array.isArray(configuredPlugins)
            ? configuredPlugins
            : configuredPlugins
              ? [configuredPlugins]
              : []),
          serverChunkMinifier,
        ];
      }
    });
  }
  // Minifying the prebuilt SSR bundle depends neither on the pages nor on Nitro's output, so do it
  // while the pages render and Nitro builds; the files are written once Nitro has finished
  // preparing the server directory.
  const prebuiltSSRFilesPromise = canReusePrebuiltSSR
    ? prepareSSRBundleFiles(
        ssrBundle,
        shouldMinify ? { keepNames: keepServerNames, target: "node18" } : null,
      )
    : Promise.resolve(null);
  // Nothing awaits it when a page fails to render, and the build reports that error.
  prebuiltSSRFilesPromise.catch(() => {});
  if (prerenderRoutes.length > 0 || staticNotFoundPrerenderPath) {
    const ssgPageCount = prerenderRoutes.length - staticPageCandidatePaths.length;
    if (ssgPageCount > 0) {
      logger.info(`📄 Pre-rendering ${ssgPageCount} SSG page(s)`);
    }
    if (staticPageCandidatePaths.length > 0) {
      logger.info(
        `📄 Rendering ${staticPageCandidatePaths.length} page(s) ` +
          (staticPagesMode === "off"
            ? "that a route rule prerenders"
            : `that set no rendering mode (experimental.staticPages: "${staticPagesMode}")`),
      );
    }
    // Nitro's prerender worker copies this environment, so built-in analytics
    // doesn't report the build's own page requests as traffic.
    const previousPrerender = process.env[FARM_PRERENDER_ENV];
    process.env[FARM_PRERENDER_ENV] = "1";
    try {
      recordFarmBuildPrerender();
      await prerenderFarmRoutes(nitroBuilder, nitroInstance, prerenderPublicPathByNitroRoute);
    } catch (error) {
      await nitroInstance.close();
      throw error;
    } finally {
      if (previousPrerender === undefined) delete process.env[FARM_PRERENDER_ENV];
      else process.env[FARM_PRERENDER_ENV] = previousPrerender;
    }
    // Prerendering has finished and per-page hooks (Markdown Link headers, CSP hashes)
    // have attached any runtime headers. Drop `{ prerender: true }`-only entries so the
    // final server bundle does not compile or ship dead route rules.
    if (
      prunePrerenderOnlyFarmRouteRules(
        nitroInstance.options.routeRules,
        farmPrerenderRouteRulePaths,
      )
    ) {
      nitroInstance.routing.sync();
    }
  }
  if (staticPagesMode !== "off") {
    reportFarmStaticPages(
      staticPagesMode,
      staticPageCandidatePaths,
      staticPageVerdicts,
      staticPageBypasses,
    );
  }
  if (pendingClientBrotli) {
    const brotliTargets = nitroInstance.options.noPublicDir
      ? [clientOutputDir]
      : [clientOutputDir, nitroInstance.options.output.publicDir];
    await pendingClientBrotli.writeTo(brotliTargets);
  }
  const sharpRuntimeStagePromise = needsSharpRuntime
    ? stageSharpRuntime(config, root, distDir, fs, preset)
    : Promise.resolve<StagedSharpRuntime | null>(null);
  const [nitroBuildResult, sharpRuntimeStageResult, prebuiltSSRFilesResult] =
    await Promise.allSettled([
      nitroBuilder.build(nitroInstance),
      sharpRuntimeStagePromise,
      prebuiltSSRFilesPromise,
    ]);
  for (const dir of [
    nitroInstance.options.output.dir,
    nitroInstance.options.output.publicDir,
    nitroInstance.options.output.serverDir,
  ]) {
    recordFarmBuildOutputDir(dir);
  }
  await nitroInstance.close();
  if (nitroBuildResult.status === "rejected") {
    if (sharpRuntimeStageResult.status === "fulfilled" && sharpRuntimeStageResult.value) {
      await fs.rm(sharpRuntimeStageResult.value.stageDir, {
        recursive: true,
        force: true,
      });
    }
    throw nitroBuildResult.reason;
  }
  if (sharpRuntimeStageResult.status === "rejected") {
    throw sharpRuntimeStageResult.reason;
  }
  if (prebuiltSSRFilesResult.status === "rejected") {
    throw prebuiltSSRFilesResult.reason;
  }
  const stagedSharpRuntime =
    sharpRuntimeStageResult.value ??
    (needsSharpRuntime ? await stageSharpRuntime(config, root, distDir, fs, preset) : null);

  const runtimeCopyPromise = (async () => {
    if (stagedSharpRuntime) {
      await installStagedSharpRuntime(stagedSharpRuntime, runtimeServerOutputDir, fs);
    }
    if (useExternalMetadataImageRuntime) {
      await copyMetadataImageRuntime(root, runtimeServerOutputDir, fs);
    }
  })();
  const copyResults = await Promise.allSettled([
    // Vercel's output gets its copy when it is post-processed. A static output has no server.
    shipsFarmDocsContent(preset) && !isVercel && existsSync(nitroInstance.options.output.serverDir)
      ? copyFarmDocsContent(config, root, nitroInstance.options.output.serverDir, fs)
      : Promise.resolve(),
    prebuiltSSRFilesResult.value
      ? writeSSRBundleFiles(
          prebuiltSSRFilesResult.value,
          path.join(expectedServerDir, FARM_SSR_OUTPUT_DIR),
          fs,
        )
      : Promise.resolve(),
    runtimeCopyPromise,
  ]);
  const failedCopy = copyResults.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failedCopy) throw failedCopy.reason;

  if (canReusePrebuiltSSR) {
    await registerPrebuiltSSRPackageImport(expectedServerDir, ssrEntryFile, fs);
    logger.info("⚡ Reused Farm's prebuilt SSR bundle for the Node output");
  }
  if (nodeAdapter) {
    logger.info("⚡ Used the Node adapter that ships with Farm.js");
  } else if (useRolldownBuilder) {
    logger.info("⚡ Built the Node adapter with Rolldown");
  }
  if (nodeAdapterTemplateDir && nodeAdapterSignature && nodeAdapterTemplate) {
    await writeFarmNodeAdapter({
      dir: nodeAdapterTemplateDir,
      root,
      outputDir,
      serverDir: expectedServerDir,
      signature: nodeAdapterSignature,
      nitroEntry: resolveNitroPackageEntry(root),
      modules: nodeAdapterTemplate.modules,
    });
  }

  // `index.mjs` becomes the launcher that primes V8's code cache, with Nitro's
  // built server moved beside it.
  const compileCacheServerDir = path.join(outputDir, "server");
  const prewarmCompileCache =
    compileCacheWarmer !== undefined &&
    (await installFarmCompileCacheLauncher(compileCacheServerDir, fs));

  if (preset.startsWith("cloudflare")) {
    const { dir, publicDir, serverDir } = nitroInstance.options.output;
    await writeFarmCloudflareEnvironment(nitroInstance.options, logger);
    await addCloudflareCompatibilityFlags(serverDir, fs);
    const pageFiles = new Map(
      prerenderedPages.map(({ pathname, fileName }) => [pathname, fileName]),
    );
    await fitFarmCloudflareOutput({
      // Pages reads the rules beside its worker, and Workers from the assets directory.
      outputDir: preset === "cloudflare-pages" ? dir : publicDir,
      serverDir,
      pages: [...pageFiles.keys()],
      postsActions: createFarmActionPageTest({
        callers:
          farmCloudflarePagesPath && resolveFarmIslxActionsMode(config) !== null
            ? await readFarmActionCallers(path.join(root, distDir))
            : null,
        publicDir,
        filesOf: (page) => [pageFiles.get(page)!],
      }),
      fs,
      warn: (message) => logger.warn(message),
    });
  }

  if (preset === AZURE_PRESET && resolveFarmIslxActionsMode(config) !== null) {
    const { publicDir } = nitroInstance.options.output;
    const files = new Map(prerenderedPages.map(({ pathname, fileName }) => [pathname, fileName]));
    await routeFarmAzureActions({
      rootDir: nitroInstance.options.rootDir,
      files,
      postsActions: createFarmActionPageTest({
        callers: await readFarmActionCallers(path.join(root, distDir)),
        publicDir,
        filesOf: (page) => [files.get(page)!],
      }),
      fs,
      warn: (message) => logger.warn(message),
    });
  }

  if (pluginManager) {
    await pluginManager.runHookParallel("afterNitroBuild", {
      root,
      preset,
      distDir,
      outputDir,
      serverDir: path.resolve(nitroInstance.options.output.serverDir),
    });
  }

  // The pages a function's Markdown answers and native screens read. Middleware guards some of Vercel's prerendered
  // pages in front of the CDN; those have no copy, so the server renders them behind their guard.
  const edgeGuardedPublicPaths = new Set(edgeGuardedPrerenderRoutes.map(toPrerenderPublicPath));
  const copiedPages =
    readsPrerenderedPages && needsFarmPrerenderedPageCopies(preset)
      ? prerenderedPages.filter(({ pathname }) => !edgeGuardedPublicPaths.has(pathname))
      : [];
  if (!isVercel) {
    const { publicDir, serverDir } = nitroInstance.options.output;
    logUncopiedPages(
      await writeFarmPrerenderedPageCopies({
        pages: copiedPages,
        publicDir,
        functionDir: serverDir,
        fs,
      }),
    );
  }

  // After the plugins, which may still change the server's code.
  if (compileCacheWarmer && prewarmCompileCache) {
    const warmed = await compileCacheWarmer.warm(compileCacheServerDir, fs);
    if (warmed.status === "compiled") {
      logger.info(`⚡ Compiled ${warmed.modules} server modules into V8's code cache`);
    } else if (warmed.status === "failed") {
      logger.warn(
        `⚠️  Could not write V8's code cache for the server, so it compiles on its first start instead: ${warmed.reason}`,
      );
    }
  }

  let staticNotFoundRoutes: FarmVercelRoute[] | undefined;
  if (staticNotFoundPlan && "input" in staticNotFoundPlan && staticNotFoundPrerenderPath) {
    const toHandlerKey = (handler: string) => toPosixPath(path.resolve(root, handler));
    const handlerSources = getFarmStaticNotFoundHandlerSources(
      nitroInstance.options.handlers.map((handler) => ({
        route: handler.route,
        handler: toHandlerKey(handler.handler),
      })),
      new Set(
        [nitroEntryPath, farmWorkflows.handlerPath]
          .filter((handler): handler is string => Boolean(handler))
          .map(toHandlerKey),
      ),
    );
    if (!handlerSources) {
      staticNotFoundRefusal = "a Nitro handler that a plugin or module adds may answer any path";
    } else if (staticNotFoundWritten) {
      staticNotFoundRoutes = createFarmVercelStaticNotFoundRoutes({
        ...staticNotFoundPlan.input,
        matcherSources: [...staticNotFoundPlan.input.matcherSources, ...handlerSources],
      });
      // The file's CSP hashes, which a route rule keyed to its own URL would not send at the
      // missing URLs it is served to.
      const fileHeaders = nitroInstance.options.routeRules[staticNotFoundPrerenderPath]?.headers;
      const cspHeaders = Object.fromEntries(
        Object.entries(fileHeaders || {}).filter(([name]) =>
          name.toLowerCase().startsWith("content-security-policy"),
        ),
      );
      const notFoundRoute = staticNotFoundRoutes[staticNotFoundRoutes.length - 1];
      if (notFoundRoute && Object.keys(cspHeaders).length > 0) notFoundRoute.headers = cspHeaders;
      logger.info("📄 Serving the not-found page as a file to missing URLs");
    }
    if (!staticNotFoundRoutes) {
      logger.info(
        `↪ Keeping missing URLs server-handled: experimental.staticNotFound is off because ${
          staticNotFoundRefusal ?? "the build did not write the not-found page"
        }`,
      );
    }
  }

  // Post-process for Vercel Build Output API v3
  // Move server/ to functions/__nitro.func/ and update config.json
  if (isVercel) {
    await postProcessVercelOutput(
      root,
      outputDir,
      fs,
      config,
      farmWorkflows,
      routeRuntimeManifest,
      farmCron.provider === "host" ? farmCron.jobs : [],
      {
        buildDir: path.join(root, distDir),
        middlewareRoutes: edgeMiddlewareRoutes,
        guardedPages: edgeGuardedPrerenderRoutes,
      },
      // A candidate page the build kept on the server has no file to redirect to or negotiate.
      prerenderRoutes
        .filter(
          (pathname) =>
            !staticPageVerdicts.has(pathname) ||
            (appliesStaticPageVerdict(pathname) && staticPageVerdicts.get(pathname) === null),
        )
        .map(toPrerenderPublicPath),
      copiedPages,
      staticNotFoundRoutes,
    );
  }

  logger.success(`✅ Nitro build completed with preset: ${preset}`);
}

// Nitro's queue logs rejected tasks but only counts HTTP errors towards failOnError.
// A failed fetch, body read or write never reaches prerender:route. A deliberate skip does.
async function prerenderFarmRoutes(
  builder: FarmNitroBuilder,
  nitro: Nitro,
  publicPathByRoute: ReadonlyMap<string, string>,
): Promise<void> {
  const { prerender, publicAssets, output, routeRules } = nitro.options;
  if (!prerender.failOnError) return builder.prerender(nitro);

  const pending = new Set<string>();
  const { ignore } = prerender;
  const assetBases = publicAssets.flatMap(({ baseURL, fallthrough }) =>
    baseURL && baseURL !== "/" && !fallthrough
      ? [baseURL.endsWith("/") ? baseURL : baseURL + "/"]
      : [],
  );
  // Observe routes after the app's ignore rules without running its predicates twice.
  prerender.ignore = [
    ...(ignore ?? []),
    (route) => {
      const publicPath = publicPathByRoute.get(route) ?? route;
      if (!routeRules[publicPath]?.prerender || assetBases.some((base) => route.startsWith(base))) {
        return false;
      }
      pending.add(route);
      // Nitro also skips copied files. Check before rendering, since a failed write can
      // itself leave a file at this path.
      if (
        prerender.ignoreUnprefixedPublicAssets &&
        statSync(path.join(output.publicDir, route), { throwIfNoEntry: false })?.isFile()
      ) {
        pending.delete(route);
      }
      return false;
    },
  ];
  const unhook = nitro.hooks.hook("prerender:route", ({ route }) => {
    pending.delete(route);
  });
  try {
    await builder.prerender(nitro);
  } finally {
    prerender.ignore = ignore;
    unhook();
  }

  if (pending.size > 0) {
    throw new Error(
      `Prerendering did not finish for ${[...pending].join(", ")}. Check the preceding error and run the build again.`,
    );
  }
}

/**
 * Worker threads Nitro renders `routeCount` prerendered routes in. With one, a large site
 * renders on a single core while this thread mostly waits. A page renders from its request
 * alone, as on the production server, so routes can be split across workers. Each worker loads
 * the server bundle before its first route and keeps its own copy in memory, so a worker is
 * added only per 50 routes, one core stays free for this thread, which writes every page, and
 * the count stops at four. Nitro reads `prerender.workers` through this repository's patch
 * until it ships upstream; a Nitro without it ignores the key.
 */
export function resolveFarmPrerenderWorkers(routeCount: number): number {
  return Math.max(1, Math.min(4, os.availableParallelism() - 1, Math.ceil(routeCount / 50)));
}

/**
 * Keep Farm's conventional server/public split only for targets whose
 * post-processing and runtime adapters consume it. Platform presets such as
 * Cloudflare Pages and Netlify define their own output layout (for example
 * `_worker.js` or `.netlify/functions-internal`); supplying these directories
 * here overrides Nitro's preset defaults and produces an undeployable bundle.
 */
export function resolveFarmNitroOutputConfig(
  preset: string,
  outputDir: string,
): NonNullable<NitroConfig["output"]> {
  const isVercel = preset === "vercel";

  return {
    dir: outputDir,
    ...(preset === "node-server"
      ? {
          serverDir: path.join(outputDir, "server"),
          publicDir: path.join(outputDir, "public"),
        }
      : isVercel
        ? {
            serverDir: path.join(outputDir, "functions", "__nitro.func"),
            publicDir: path.join(outputDir, "static"),
          }
        : {}),
  };
}

/** Add the compatibility flags the worker needs to the Wrangler config Nitro wrote. */
async function addCloudflareCompatibilityFlags(
  serverDir: string,
  fs: typeof import("fs/promises"),
): Promise<void> {
  const wranglerPath = path.join(serverDir, "wrangler.json");
  let source: string;
  try {
    source = await fs.readFile(wranglerPath, "utf8");
  } catch (error) {
    // `cloudflare.deployConfig: false` writes no Wrangler config.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const wrangler = JSON.parse(source) as Record<string, unknown>;
  let flags: string[] | undefined;
  for (const resolve of [resolveCloudflareProcessEnvFlags, resolveCloudflareNodeModuleFlags]) {
    flags = resolve({ ...wrangler, ...(flags ? { compatibility_flags: flags } : {}) }) ?? flags;
  }
  if (!flags) return;
  await fs.writeFile(
    wranglerPath,
    JSON.stringify({ ...wrangler, compatibility_flags: flags }, null, 2),
  );
}

interface PreparedSSRBundleFile {
  fileName: string;
  contents: string | Uint8Array;
}

/** Produce the prebuilt SSR bundle's output files in memory, minified when requested. */
function prepareSSRBundleFiles(
  ssrBundle: OutputBundle,
  minifyOptions: FarmServerChunkMinifyOptions | null,
): Promise<PreparedSSRBundleFile[]> {
  return Promise.all(
    Object.entries(ssrBundle).map(async ([fileName, output]) => ({
      fileName,
      contents:
        output.type === "asset"
          ? output.source
          : minifyOptions
            ? await minifyFarmServerChunk(output.code, fileName, minifyOptions)
            : output.code,
    })),
  );
}

async function writeSSRBundleFiles(
  files: readonly PreparedSSRBundleFile[],
  targetDir: string,
  fs: typeof import("fs/promises"),
): Promise<void> {
  await fs.rm(targetDir, { recursive: true, force: true });
  await Promise.all(
    files.map(async ({ fileName, contents }) => {
      const targetPath = path.join(targetDir, fileName);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, contents);
    }),
  );
}

async function copyPrebuiltSSRBundle(
  ssrBundle: OutputBundle,
  targetDir: string,
  minifyOptions: FarmServerChunkMinifyOptions | null,
  fs: typeof import("fs/promises"),
): Promise<void> {
  await writeSSRBundleFiles(await prepareSSRBundleFiles(ssrBundle, minifyOptions), targetDir, fs);
}

/**
 * Point `#farm-ssr-entry` at the prebuilt SSR entry in the server's package.json. Its chunks are
 * ES modules in `.js` files, so a package.json without a `type` (Nitro writes one for traced
 * dependencies) is marked `module`: otherwise Node parses the entry as CommonJS first, fails,
 * parses it again as an ES module, and warns on every start.
 */
export async function registerPrebuiltSSRPackageImport(
  serverDir: string,
  ssrEntryFile: string,
  fs: typeof import("fs/promises"),
): Promise<void> {
  const packagePath = path.join(serverDir, "package.json");
  const packageJSON = await fs
    .readFile(packagePath, "utf8")
    .then((contents) => JSON.parse(contents))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return { type: "module" };
      throw error;
    });
  const existingImports =
    packageJSON.imports && typeof packageJSON.imports === "object" ? packageJSON.imports : {};
  const outputEntry = `${FARM_SSR_OUTPUT_DIR}/${ssrEntryFile}`.replace(/\\/g, "/");

  packageJSON.type ??= "module";
  packageJSON.imports = {
    ...existingImports,
    [FARM_SSR_PACKAGE_IMPORT]: `./${outputEntry}`,
  };
  await fs.mkdir(serverDir, { recursive: true });
  await fs.writeFile(packagePath, `${JSON.stringify(packageJSON, null, 2)}\n`);
}

/**
 * Move a file or directory, falling back to copy-and-remove when rename is
 * not permitted. On Windows, fs.rename fails with EPERM/EACCES when another
 * process (antivirus, indexing, a running dev server) holds a handle on the
 * directory, and with EXDEV across drives; a copy is slower but succeeds. A
 * non-empty destination directory fails with ENOTEMPTY or, on Linux, EEXIST,
 * and the copy merges into it.
 */
export async function moveVercelOutputPath(
  src: string,
  dest: string,
  fs: typeof import("fs/promises"),
): Promise<void> {
  try {
    await fs.rename(src, dest);
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (
      code !== "EPERM" &&
      code !== "EACCES" &&
      code !== "EXDEV" &&
      code !== "ENOTEMPTY" &&
      code !== "EEXIST"
    ) {
      throw error;
    }
  }
  await fs.cp(src, dest, { recursive: true, force: true });
  await fs.rm(src, { recursive: true, force: true });
}

/** A site whose prerendered pages are too large to copy into the function that serves Markdown. */
function logUncopiedPages(count: number): void {
  if (count === 0) return;
  logger.info(
    `↪ Rendering the Markdown of ${count} prerendered page(s) on request: copies of their HTML ` +
      "would make the server function too large",
  );
}

/**
 * Post-process Vercel output to match Build Output API v3
 * Moves server/ to functions/__nitro.func/ and updates routes
 */
async function postProcessVercelOutput(
  root: string,
  outputDir: string,
  fs: typeof import("fs/promises"),
  config: ResolvedFarmConfig,
  farmWorkflows: PreparedFarmWorkflows,
  routeRuntimeManifest: FarmRouteRuntimeManifest,
  cronJobs: FarmCronJob[],
  edgeMiddleware: {
    buildDir: string;
    /** `runtime: "edge"` middleware files, root first. */
    middlewareRoutes: readonly UniversalMiddlewareRoute[];
    /** Prerendered pages that middleware guards. */
    guardedPages: readonly string[];
  },
  /** The URLs pages were prerendered at, in the configured trailing-slash spelling. */
  prerenderedPages: readonly string[],
  /** The prerendered pages whose files the server function reads. */
  copiedPages: readonly FarmPrerenderedPage[],
  /** experimental.staticNotFound: replaces the route that sends every other URL to the server. */
  notFoundRoutes?: FarmVercelRoute[],
) {
  const serverDir = path.join(outputDir, "server");
  const functionsDir = path.join(outputDir, "functions");
  const nitroFuncDir = path.join(functionsDir, "__nitro.func");
  const staticDir = path.join(outputDir, "static");
  const publicDir = path.join(outputDir, "public");

  // Patched Nitro v3 Vercel presets already write the function in its Build
  // Output API directory. Retain migration support for older preset output.
  await fs.mkdir(nitroFuncDir, { recursive: true });
  const serverContents = await fs.readdir(serverDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const file of serverContents) {
    await moveVercelOutputPath(path.join(serverDir, file), path.join(nitroFuncDir, file), fs);
  }
  if (serverContents.length > 0) await fs.rm(serverDir, { recursive: true, force: true });

  // Rename public to static (Vercel expects static files in static/)
  try {
    await moveVercelOutputPath(publicDir, staticDir, fs);
  } catch (error) {
    // public might not exist
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
  }

  // Brotli copies of the static scripts and stylesheets, which Vercel would otherwise compress
  // itself at a lower quality. The routes serve the copies that exist. Quality 8 keeps the vast
  // majority of max-quality savings at a small fraction of the build CPU.
  const brotliPaths = (
    await writeFarmClientBrotliAssets(staticDir, undefined, {
      cacheDir: path.join(edgeMiddleware.buildDir, "cache", "brotli"),
    }).catch((error) => {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
      throw error;
    })
  ).map((file) => `/${path.relative(staticDir, file).split(path.sep).join("/")}`);

  // Add runtime assets before cloning route-specific functions.
  await copyFarmDocsContent(config, root, nitroFuncDir, fs);
  await copyPrismaClientForVercel(root, nitroFuncDir, fs);

  // Update config.json routes to point to the function
  const configPath = path.join(outputDir, "config.json");
  const configContent = await fs.readFile(configPath, "utf-8");
  const vercelConfig = JSON.parse(configContent);

  const runtimeRoutes = await createFarmVercelRouteRuntimeFunctions(
    outputDir,
    routeRuntimeManifest,
    fs,
    config.basePath,
  );
  // After the route functions, which are copies of this one and render no prerendered page.
  logUncopiedPages(
    await writeFarmPrerenderedPageCopies({
      pages: copiedPages,
      publicDir: staticDir,
      functionDir: nitroFuncDir,
      fs,
    }),
  );

  // `runtime: "edge"` middleware guards the pages it covers before Vercel serves their static
  // files. Only the middleware files that cover a prerendered page go in the Edge function.
  const edgeMiddlewareRoutes = edgeMiddleware.middlewareRoutes.filter((route) =>
    edgeMiddleware.guardedPages.some((pathname) => appMiddlewareMayHandlePath([route], pathname)),
  );
  if (edgeMiddlewareRoutes.length > 0) {
    await writeFarmVercelEdgeMiddlewareFunction({
      root,
      outputDir,
      buildDir: edgeMiddleware.buildDir,
      config,
      routes: edgeMiddlewareRoutes,
      guardedPages: edgeMiddleware.guardedPages,
      fs,
    });
  }

  // Rebuild the routes around Farm's `__nitro` function while preserving the
  // preset's redirect and header routes (previously discarded). See
  // buildFarmVercelRoutes for the full merge contract.
  vercelConfig.routes = buildFarmVercelRoutes({
    presetRoutes: Array.isArray(vercelConfig.routes) ? vercelConfig.routes : [],
    prerenderedPages,
    runtimeRoutes,
    middlewareRoutes:
      edgeMiddlewareRoutes.length > 0
        ? createFarmVercelEdgeMiddlewareRoutes(edgeMiddleware.guardedPages, config.basePath)
        : [],
    canonicalSlashRoutes: createFarmVercelCanonicalSlashRoutes(prerenderedPages),
    markdownRoutes: [
      ...createFarmVercelMarkdownRoutes(prerenderedPages, {
        nativeScreens: Boolean(config.mobileClient),
      }),
      ...(resolveFarmIslxActionsMode(config) === null
        ? []
        : createFarmVercelActionRoutes(prerenderedPages)),
    ],
    notFoundRoutes,
    brotliRoutes: createFarmVercelBrotliRoutes(brotliPaths),
  });
  if (vercelConfig.routes.length > FARM_VERCEL_ROUTE_LIMIT) {
    logger.warn(
      `⚠️  This build has ${vercelConfig.routes.length} Vercel routes, and Vercel refuses a ` +
        `deployment with more than ${FARM_VERCEL_ROUTE_LIMIT}. Pages that send the same headers share a route.`,
    );
  }

  const vercelConfigWithWorkflowCrons = applyFarmWorkflowVercelCrons(
    vercelConfig,
    farmWorkflows.workflows,
  );
  const vercelConfigWithCrons = applyFarmCronVercelCrons(vercelConfigWithWorkflowCrons, cronJobs);

  await fs.writeFile(configPath, JSON.stringify(vercelConfigWithCrons, null, 2));

  logger.info("✅ Post-processed Vercel output for Build Output API v3");
}

/**
 * Copies each docs root's content, with its "Last updated" manifest, beside a server entry.
 * `log: false` keeps a second copy in the same build from repeating its messages.
 */
/**
 * Each build's "Last updated" manifests, by content directory. The prerender server's copy and the
 * function's take one: a page Git cannot date gets the same build time in both, and Git's history
 * is read once.
 */
const farmDocsBuildLastModified = new WeakMap<
  ResolvedFarmConfig,
  Map<string, FarmDocsLastModifiedManifest>
>();

async function copyFarmDocsContent(
  config: ResolvedFarmConfig,
  root: string,
  serverDir: string,
  fs: typeof import("fs/promises"),
  options: { log?: boolean } = {},
) {
  if (!config.docs?.enabled) return;
  // The server looks beside its entry and in the two folders above it.
  let manifests = farmDocsBuildLastModified.get(config);
  if (!manifests) farmDocsBuildLastModified.set(config, (manifests = new Map()));
  const copyOptions = { ...options, manifests };
  const [mainRoot, ...extraRoots] = getFarmDocsRoots(config.docs);
  await copyFarmDocsRootContent(
    mainRoot!,
    root,
    config.srcDir,
    path.join(serverDir, "farm-docs-content"),
    fs,
    copyOptions,
  );
  const bundledRootPaths = getFarmDocsBundledRootPaths(config.docs, root, config.srcDir);
  for (const [index, docsRoot] of extraRoots.entries()) {
    const bundledRootDir = path.join(serverDir, "farm-docs-roots", String(index));
    await fs.rm(bundledRootDir, { recursive: true, force: true });
    await copyFarmDocsRootContent(
      docsRoot,
      root,
      config.srcDir,
      path.join(bundledRootDir, ...bundledRootPaths[index]!.split("/")),
      fs,
      copyOptions,
    );
  }
}

async function copyFarmDocsRootContent(
  docs: FarmDocsResolvedConfig,
  root: string,
  srcDir: string | undefined,
  bundledContentDir: string,
  fs: typeof import("fs/promises"),
  {
    log = true,
    manifests,
  }: { log?: boolean; manifests?: Map<string, FarmDocsLastModifiedManifest> } = {},
) {
  const docsContentDir = resolveBuildDocsContentDir(docs, root, srcDir);
  if (!docsContentDir) return;

  let lastModifiedManifest = manifests?.get(docsContentDir);
  if (!lastModifiedManifest) {
    lastModifiedManifest = createFarmDocsLastModifiedManifest(docsContentDir, { fallback: "now" });
    manifests?.set(docsContentDir, lastModifiedManifest);
  }
  const undatedPages = lastModifiedManifest.unknown?.length ?? 0;
  if (log && undatedPages > 0) {
    logger.warn(
      `${undatedPages} docs page(s) were last changed before this shallow clone's Git history, so they show no "Last updated" date. Build from a full clone (git fetch --unshallow) or set lastModified in the page's frontmatter.`,
    );
  }
  await fs.rm(bundledContentDir, { recursive: true, force: true });
  await fs.mkdir(path.dirname(bundledContentDir), { recursive: true });
  // A linked docs folder must ship as files: a symlink would point at the build machine.
  await fs.cp(docsContentDir, bundledContentDir, {
    recursive: true,
    force: true,
    dereference: true,
  });
  await fs.writeFile(
    path.join(bundledContentDir, FARM_DOCS_LAST_MODIFIED_MANIFEST),
    `${JSON.stringify(lastModifiedManifest, null, 2)}\n`,
  );

  if (log) {
    logger.info(`📚 Bundled docs content: ${path.relative(root, docsContentDir)}`);
  }
}

interface StagedSharpRuntime {
  stageDir: string;
  dependencies: Record<string, string>;
}

interface ServerFunctionPlatform {
  os: string;
  cpu: string;
  libc: string;
}

/**
 * The platform a preset's server function runs on when the provider fixes it, whatever machine
 * builds the app: Vercel and Netlify run functions on x86-64 Linux with glibc. Other presets run
 * wherever their output is deployed, so staging keeps every installed binary for them.
 */
function resolveServerFunctionPlatform(preset: string): ServerFunctionPlatform | null {
  return preset === "vercel" || preset === "netlify"
    ? { os: "linux", cpu: "x64", libc: "glibc" }
    : null;
}

/** Whether a package's `os`, `cpu`, and `libc` fields allow it on a platform, as npm reads them. */
function packageSupportsPlatform(
  packageJson: { os?: unknown; cpu?: unknown; libc?: unknown },
  platform: ServerFunctionPlatform,
): boolean {
  return (
    platformFieldAllows(packageJson.os, platform.os) &&
    platformFieldAllows(packageJson.cpu, platform.cpu) &&
    platformFieldAllows(packageJson.libc, platform.libc)
  );
}

function platformFieldAllows(field: unknown, value: string): boolean {
  if (!Array.isArray(field)) return true;
  const entries = field.filter((entry): entry is string => typeof entry === "string");
  if (entries.includes(`!${value}`)) return false;
  const allowed = entries.filter((entry) => !entry.startsWith("!"));
  return allowed.length === 0 || allowed.includes(value);
}

/**
 * @internal Copy Sharp and the dependencies it loads into a staging directory for the server
 * output. Platform packages that cannot load where the preset's function runs are left out:
 * an install that ignores platforms (`pnpm install --force`, `supportedArchitectures`) has one
 * native Sharp build per platform, which is over 200 MB.
 */
export async function stageSharpRuntime(
  config: ResolvedFarmConfig,
  root: string,
  distDir: string,
  fs: typeof import("fs/promises"),
  preset: string,
): Promise<StagedSharpRuntime> {
  const functionPlatform = resolveServerFunctionPlatform(preset);
  const projectRequire = createRequire(path.join(root, "package.json"));
  let sharpRequire = projectRequire;
  if (!resolvePackageJson(projectRequire, "sharp")) {
    try {
      // Sharp is an optional peer the app installs. Also resolve it beside
      // the framework entry, where pnpm links an installed peer.
      sharpRequire = createRequire(projectRequire.resolve("@farm.js/core"));
    } catch {
      // The existing missing-Sharp diagnostic below remains authoritative.
    }
  }
  const copiedPackages = new Map<string, string>();
  const packageCopies = new Map<string, Promise<void>>();
  const stageRoot = path.join(root, distDir, "tmp");
  await fs.mkdir(stageRoot, { recursive: true });
  const stageDir = await fs.mkdtemp(path.join(stageRoot, "sharp-runtime-"));
  const targetNodeModules = path.join(stageDir, "node_modules");

  function copyPackage(packageName: string, parentRequire: NodeJS.Require): Promise<void> {
    const activeCopy = packageCopies.get(packageName);
    if (activeCopy) return activeCopy;

    const packageCopy = copyPackageOnce(packageName, parentRequire);
    packageCopies.set(packageName, packageCopy);
    return packageCopy;
  }

  async function copyPackageOnce(
    packageName: string,
    parentRequire: NodeJS.Require,
  ): Promise<void> {
    const packageJsonPath = resolvePackageJson(parentRequire, packageName);
    if (!packageJsonPath) return;
    const packageJson = JSON.parse(await fs.readFile(packageJsonPath, "utf8"));
    if (functionPlatform && !packageSupportsPlatform(packageJson, functionPlatform)) return;
    const packageDir = path.dirname(packageJsonPath);
    const targetDir = path.join(targetNodeModules, ...packageName.split("/"));
    copiedPackages.set(packageName, String(packageJson.version || "*"));

    await fs.mkdir(path.dirname(targetDir), { recursive: true });
    const packageRequire = createRequire(packageJsonPath);
    const dependencies = {
      ...packageJson.dependencies,
      ...packageJson.optionalDependencies,
    };
    await settleAllOrThrow([
      fs.cp(packageDir, targetDir, {
        recursive: true,
        force: true,
        dereference: true,
        // Reflinks make native runtime packaging nearly metadata-only on
        // supporting filesystems and transparently fall back to byte copies.
        mode: fsConstants.COPYFILE_FICLONE,
      }),
      ...Object.keys(dependencies).map((dependency) => copyPackage(dependency, packageRequire)),
    ]);
  }

  try {
    await copyPackage("sharp", sharpRequire);
    if (!copiedPackages.has("sharp")) {
      throw new Error(`Farm image optimization requires sharp. ${SHARP_INSTALL_HINT}`);
    }
  } catch (error) {
    await fs.rm(stageDir, { recursive: true, force: true });
    throw error;
  }

  return {
    stageDir,
    dependencies: Object.fromEntries(
      [...copiedPackages].sort(([left], [right]) => left.localeCompare(right)),
    ),
  };
}

async function installStagedSharpRuntime(
  staged: StagedSharpRuntime,
  nitroFuncDir: string,
  fs: typeof import("fs/promises"),
): Promise<void> {
  const stagedNodeModules = path.join(staged.stageDir, "node_modules");
  const targetNodeModules = path.join(nitroFuncDir, "node_modules");

  try {
    await mergeStagedDirectory(stagedNodeModules, targetNodeModules, fs);

    const functionPackage = await readNitroOutputPackage(nitroFuncDir, fs);
    functionPackage.dependencies = {
      ...functionPackage.dependencies,
      ...staged.dependencies,
    };
    await writeNitroOutputPackage(nitroFuncDir, functionPackage, fs);
  } finally {
    await fs.rm(staged.stageDir, { recursive: true, force: true });
  }

  logger.info(
    `🖼️  Bundled Sharp image runtime (${Object.keys(staged.dependencies).length} packages)`,
  );
}

/**
 * Wait for every operation, then throw the first failure. A plain Promise.all rejects while its
 * siblings still write, so cleanup that follows races them and fails with ENOTEMPTY, hiding the
 * real error.
 */
async function settleAllOrThrow(operations: Promise<unknown>[]): Promise<void> {
  const results = await Promise.allSettled(operations);
  const failure = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failure) throw failure.reason;
}

async function mergeStagedDirectory(
  sourceDir: string,
  targetDir: string,
  fs: typeof import("fs/promises"),
): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });

  await settleAllOrThrow(
    entries.map(async (entry) => {
      const sourcePath = path.join(sourceDir, entry.name);
      const targetPath = path.join(targetDir, entry.name);

      try {
        await fs.rename(sourcePath, targetPath);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EEXIST" && code !== "ENOTEMPTY" && code !== "EXDEV") {
          throw error;
        }
      }

      if (entry.isDirectory()) {
        await mergeStagedDirectory(sourcePath, targetPath, fs);
        await fs.rm(sourcePath, { recursive: true, force: true });
        return;
      }

      await fs.cp(sourcePath, targetPath, {
        force: true,
        dereference: true,
        mode: fsConstants.COPYFILE_FICLONE,
      });
      await fs.rm(sourcePath, { force: true });
    }),
  );
}

/**
 * Generated `opengraph-image`/`twitter-image` modules render with @vercel/og,
 * an optional peer. Fail the build before bundling when it is not installed.
 */
export function assertMetadataImageRuntimeInstalled(
  root: string,
  metadataImageRoutes: ReadonlyArray<
    Pick<UniversalMetadataImageRoute, "sourceType" | "modulePath">
  >,
): void {
  const generated = metadataImageRoutes.find((image) => image.sourceType === "module");
  if (!generated || resolveMetadataImageRuntimePackageJson(root)) return;
  const file = generated.modulePath ? toPosixPath(path.relative(root, generated.modulePath)) : "";
  throw new Error(
    `${file || "A generated metadata image"} renders with @vercel/og, which is not installed. ${VERCEL_OG_INSTALL_HINT}`,
  );
}

/** @vercel/og is an optional peer: the app installs it, and core resolves it beside itself. */
function resolveMetadataImageRuntimePackageJson(root: string): string | null {
  const projectRequire = createRequire(path.join(root, "package.json"));
  const packageJsonPath = resolvePackageJson(projectRequire, "@vercel/og");
  if (packageJsonPath) return packageJsonPath;
  try {
    return resolvePackageJson(createRequire(projectRequire.resolve("@farm.js/core")), "@vercel/og");
  } catch {
    return null;
  }
}

/** @internal Exported for tests. */
export async function copyMetadataImageRuntime(
  root: string,
  nitroFuncDir: string,
  fs: typeof import("fs/promises"),
): Promise<void> {
  const packageJsonPath = resolveMetadataImageRuntimePackageJson(root);
  // Core's shared runtime keeps a lazy `import("@vercel/og")` for JSX metadata
  // images, so the server output can reference it in apps that never render
  // one. Generated metadata images and `@farm.js/core/og` imports already fail
  // before bundling when the package is missing, so nothing here needs it.
  if (!packageJsonPath) return;

  const packageJson = JSON.parse(await fs.readFile(packageJsonPath, "utf8"));
  const packageDir = path.dirname(packageJsonPath);
  const targetDir = path.join(nitroFuncDir, "node_modules", "@vercel", "og");
  await fs.mkdir(path.dirname(targetDir), { recursive: true });
  await fs.cp(packageDir, targetDir, {
    recursive: true,
    force: true,
    dereference: true,
    mode: fsConstants.COPYFILE_FICLONE,
  });

  const functionPackage = await readNitroOutputPackage(nitroFuncDir, fs);
  functionPackage.dependencies = {
    ...functionPackage.dependencies,
    "@vercel/og": String(packageJson.version || "0.11.1"),
  };
  await writeNitroOutputPackage(nitroFuncDir, functionPackage, fs);
  logger.info("🖼️  Bundled generated metadata image runtime");
}

async function readNitroOutputPackage(
  outputDir: string,
  fs: typeof import("fs/promises"),
): Promise<NitroOutputPackage> {
  const packagePath = path.join(outputDir, "package.json");
  return fs
    .readFile(packagePath, "utf8")
    .then((contents) => JSON.parse(contents))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return {};
      throw error;
    });
}

async function writeNitroOutputPackage(
  outputDir: string,
  packageJson: NitroOutputPackage,
  fs: typeof import("fs/promises"),
): Promise<void> {
  await fs.mkdir(outputDir, { recursive: true });
  await fs.writeFile(
    path.join(outputDir, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
  );
}

/** @internal The package.json of a dependency, as staged into a server output. */
export function resolvePackageJson(
  parentRequire: NodeJS.Require,
  packageName: string,
): string | null {
  let metadataModule: string | undefined;
  for (const request of [`${packageName}/package.json`, `${packageName}/package`]) {
    try {
      const resolved = parentRequire.resolve(request);
      // A `./package` export can be a module rather than the manifest (Sharp's wasm
      // packages map it to export/package.cjs). Only a JSON file is the manifest itself.
      if (resolved.endsWith(".json")) return resolved;
      metadataModule ??= resolved;
    } catch {
      // Try the next package metadata export.
    }
  }

  // Some modern packages, including Sharp 0.35+, do not export their
  // package.json. Resolve their entry point (or metadata module) and walk back
  // to the package root so production staging works without a legacy export.
  try {
    let directory = path.dirname(metadataModule ?? parentRequire.resolve(packageName));
    while (directory !== path.dirname(directory)) {
      const candidate = path.join(directory, "package.json");
      if (existsSync(candidate)) {
        try {
          const manifest = JSON.parse(readFileSync(candidate, "utf8")) as { name?: unknown };
          if (manifest.name === packageName) return candidate;
        } catch {
          // Ignore unrelated or malformed metadata while walking upward.
        }
      }
      if (path.basename(directory) === "node_modules") break;
      directory = path.dirname(directory);
    }
  } catch {
    // Keep the existing null result and caller diagnostics when resolution fails.
  }
  return null;
}

/**
 * The real directory of a package the project installed, found as Node's `node_modules` lookup
 * finds it from the project root (the root's own `node_modules`, then each parent's, so a hoisted
 * workspace install counts). Unlike `require.resolve`, it never searches `NODE_PATH`: pnpm points
 * that at its store (`node_modules/.pnpm/node_modules`) for every script it runs, which made a
 * Prisma client another workspace package installed look like the app's own.
 */
async function resolveProjectInstalledPackageDir(
  root: string,
  packageName: string,
  fs: typeof import("fs/promises"),
): Promise<string | null> {
  let directory = path.resolve(root);
  while (true) {
    const candidate = path.join(directory, "node_modules", ...packageName.split("/"));
    try {
      const packageDir = await fs.realpath(candidate);
      if ((await fs.stat(path.join(packageDir, "package.json"))).isFile()) return packageDir;
    } catch {
      // Not installed here; Node's lookup moves to the parent directory.
    }
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

/**
 * Files in `@prisma/client/runtime` that nothing loads at run time. The query engine and compiler
 * bundles for every database are read only by `prisma generate`, which copies the one a client
 * needs into the generated client. Source maps and type declarations aren't loaded either.
 */
const PRISMA_RUNTIME_GENERATE_ONLY_FILE = /^query_(?:engine|compiler)_bg\.|\.map$|\.d\.m?ts$/;

/**
 * Copy the app's own Prisma client, and the client `prisma generate` wrote beside it, into the
 * Vercel function, where Nitro leaves `@prisma/client` external.
 *
 * @internal
 */
export async function copyPrismaClientForVercel(
  root: string,
  nitroFuncDir: string,
  fs: typeof import("fs/promises"),
) {
  const prismaClientDir = await resolveProjectInstalledPackageDir(root, "@prisma/client", fs);
  if (!prismaClientDir) return;

  const generatedClientDir = path.join(prismaClientDir, "..", "..", ".prisma", "client");

  try {
    await fs.access(generatedClientDir);
  } catch {
    return;
  }

  const targetNodeModules = path.join(nitroFuncDir, "node_modules");
  const targetPrismaScopeDir = path.join(targetNodeModules, "@prisma");
  const targetGeneratedDir = path.join(targetNodeModules, ".prisma", "client");
  const targetClientDir = path.join(targetPrismaScopeDir, "client");
  const runtimeDir = path.join(prismaClientDir, "runtime");

  await fs.mkdir(targetPrismaScopeDir, { recursive: true });
  await fs.cp(prismaClientDir, targetClientDir, {
    recursive: true,
    force: true,
    filter: (source) =>
      path.dirname(source) !== runtimeDir ||
      !PRISMA_RUNTIME_GENERATE_ONLY_FILE.test(path.basename(source)),
  });
  await fs.cp(generatedClientDir, targetGeneratedDir, {
    recursive: true,
    force: true,
  });

  const clientPackagePath = path.join(prismaClientDir, "package.json");
  const [functionPackage, clientPackageContent] = await Promise.all([
    readNitroOutputPackage(nitroFuncDir, fs),
    fs.readFile(clientPackagePath, "utf-8"),
  ]);
  const clientPackage = JSON.parse(clientPackageContent);

  functionPackage.dependencies = {
    ...functionPackage.dependencies,
    "@prisma/client": clientPackage.version,
  };

  await writeNitroOutputPackage(nitroFuncDir, functionPackage, fs);
}
export { generateNativeMCPPluginSource } from "./native-mcp-source";

/**
 * Islands mode seals the values an inline action captures with a key every instance of one build
 * shares (islx reads `ISLX_ACTIONS_KEY` first, so an app can keep it across deploys). Without it,
 * each serverless instance would make its own key and reject forms another one rendered.
 */
/** The build's key for sealing actions' bound values, set through `runtimeModule`'s islx server. */
function islandsActionKeyCode(runtimeModule: string): string {
  const key = randomBytes(32).toString("base64url");
  return `import { setBuildDefaults as __farmIslxBuildDefaults } from ${JSON.stringify(runtimeModule)};\n__farmIslxBuildDefaults({ key: ${JSON.stringify(key)} });`;
}
