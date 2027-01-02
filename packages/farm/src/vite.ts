import { farmLinkedCoreImportsPlugin } from "./package-imports";
import {
  readFarmServerComponentsConfig,
  resolveFarmServerComponentsMode,
} from "./server-components-mode";
import { transformFarmFormActionModule } from "./form-actions-transform";
import { FARM_SERVER_ACTION_MODULE_META } from "./nitro/action-pages";
import {
  createFarmServerFnBoundaryModule,
  isFarmServerFnBoundaryId,
  transformFarmServerFns,
} from "./server-fn-transform";
import {
  getFarmSsrDevEnvironmentOptions,
  invalidateFailedFarmDevModules,
  FARM_DEV_SERVER_EDIT_EVENT,
  findFarmDevDependents,
  invalidateFarmDevDependents,
  invalidateFarmDevImporters,
  loadFarmDevModule,
  silenceFarmSsrPreTransformErrors,
} from "./dev-module";
import { createBundledEnv } from "./env";
import {
  FARM_ROOT_NEUTRAL_ENTRY,
  loadFarmClientRoot,
  resolveFarmClientRoot,
} from "./client-root-exports";
import { createRunnableDevEnvironment, parseSync } from "vite";
import {
  hasPolyroutePlugin,
  isFarmAPIRouteFileName,
  isPolyrouteRouteDeclarationFileName,
} from "./api/route-files";
import { generateFarmLayoutScopeSource } from "./routing/route-groups";
import { isAppMetadataRouteFileName } from "./routing/scan-app-dir";
import { initSync as initModuleLexer, parse as lexModule } from "es-module-lexer";
import type {
  AliasOptions,
  ConfigEnv,
  Plugin,
  ResolvedConfig,
  UserConfig,
  ViteDevServer,
  HmrContext,
  Connect,
} from "vite";
import type { FarmConfig, FarmRequest } from "./types";
import { AsyncLocalStorage } from "node:async_hooks";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FarmApp } from "./app";
import { logger, toPosixPath, toViteModuleId } from "./utils";
import { resolveFarmImageProviderForRuntime } from "./image-runtime";
import { isOptionalPeerInstalled, VERCEL_OG_INSTALL_HINT } from "./optional-peer";
import { builtinModules, isBuiltin } from "node:module";
import {
  FARM_BROWSER_BUILTIN_PREFIX,
  farmBrowserBuiltinsOptimizerPlugin,
  loadFarmBrowserBuiltin,
  resolveFarmBrowserBuiltin,
} from "./browser-builtins";
import { exactIdPattern } from "./utils/hook-filters";
import {
  FARM_NODE_RESPONSE_END_PENDING,
  type FarmPlugin,
  type FarmPluginRuntimeKind,
  type FarmPluginRuntimeRequestOptions,
  type FarmPluginRuntimeRequestScope,
  type FarmPluginRuntimeSession,
  type PluginManager,
  type RenderLifecyclePayload,
} from "./plugin";
import { hasFarmServerRuntimePlugins } from "./plugin-server-runtime";
import { generateFarmClientPluginEntryCode, isFarmAppClientEntryFile } from "./client-plugin-build";
import {
  generateClientCachePersistenceCode,
  resolveFarmClientCacheAdapterEntry,
  type ClientCachePersistenceEntryCode,
} from "./client-cache-persistence-build";

export {
  generateClientCachePersistenceCode,
  resolveFarmClientCacheAdapterEntry,
} from "./client-cache-persistence-build";
export type { ClientCachePersistenceEntryCode } from "./client-cache-persistence-build";
import type { APIRouteManager } from "./api/route-manager";
import type { createFarmDevServerDispatch as FarmDevServerDispatchFactory } from "./api/dev-dispatch";
import { DEFAULT_FARM_API_BASE_PATH } from "./api/config";
import { resolveFarmAPIServerBasePath } from "./api/server-path";
import {
  createFarmInternalServerErrorResponse,
  FARM_INTERNAL_SERVER_ERROR_BODY,
  isFarmAPIPathname,
} from "./api/runtime";
import type { OpenAPIManager } from "./openapi/manager";
import type { MiddlewareManager } from "./middleware/manager";
import { _runWithMiddlewareContext, _runWithMiddlewareData } from "./middleware/server";
import type { GenerateFarmTypeArtifactsOptions } from "./type-artifacts";
import type { ProgrammaticRouteCache } from "./routes.server";
import {
  isProgrammaticRoutesFileName,
  isTestSourceFile,
  parseProgrammaticRouteModuleId,
  scanProgrammaticPagePaths,
} from "./routes-shared";
import {
  generateProgrammaticClientRouteModule,
  programmaticClientRouteKey,
  type FarmProgrammaticRoutesPluginApi,
  type ProgrammaticClientRoutes,
} from "./programmatic-routes-client";
import type { FarmDocsAPIHandler } from "./docs";
import {
  createMarkdownMirrorResponse,
  getFarmMarkdownAlternatePath,
  resolveMarkdownMirrorTarget,
} from "./markdown";
import { applyFarmBasePath, stripFarmBasePath } from "./base-path";
import { emitAPIRouteDiscovery, emitPageRouteDiscovery } from "./plugin-route-discovery";
import { warnOnRuntimeEndpointShadows } from "./plugin-runtime-endpoint-shadows";
import { resolveFarmTrailingSlashRedirect, toFarmTrailingSlashPageRequest } from "./trailing-slash";
import { toBakedMarkdownSourcePath } from "./markdown-source-path";
import { FARM_NATIVE_TREE_CONTENT_TYPE } from "./mobile/native-tree-type";
import { resolveFarmLlmsTxtConfig } from "./llms-txt";
import { resolveFarmAgentCrawlers } from "./agent-crawlers";
import { resolveFarmAgentSitemap } from "./agent-sitemap";
import {
  FARM_MARKDOWN_CONTENT_TYPE,
  createFarmMarkdownErrorBody,
  createFarmMarkdownSourceResponse,
  farmRequestWantsMarkdown,
  isFarmMarkdownPageFile,
  normalizeFarmMarkdownRoutePath,
  resolveFarmMdxComponentsModulePath,
  resolveMdxConfig,
} from "./app-markdown";
import {
  applyWebResponseHeaders,
  fetchFarmExternalRewrite,
  sendWebResponse,
} from "./server/response";
import { createFarmAiCatalogResponse } from "./ai-catalog";
import { FARM_DEFAULT_MCP_PATH } from "./agent-mcp";
import {
  listFarmBuiltInRoutePaths,
  resolveFarmDocsEngineRouteLabel,
  resolveFarmDocsRouteLabel,
  resolveFarmMarkdownRouteLabel,
  resolveFarmMCPRouteLabel,
  setFarmRouteLabel,
} from "./route-label";
import { registerFarmMCPServer } from "./mcp-catalog";
import { _setFarmInfraAnalyticsWebMCPRoute } from "./plugins/infra-analytics";
import {
  _listFarmRegisteredMCPServerTools,
  _observeFarmRegisteredMCPResponse,
  _readFarmRegisteredMCPCalls,
} from "./registered-mcp";
import {
  createFarmApiCatalogResponse,
  FARM_API_CATALOG_PATH,
  resolveFarmApiCatalogInput,
} from "./api-catalog";
import {
  createFarmAppManifestResponse,
  isFarmAppManifestPath,
  resolveFarmAppManifestInput,
} from "./app-manifest";
import { farmPathGuardCoversEndpoint, farmPathGuardCoversPage } from "./middleware/may-handle";
import { resolveFarmAppPackages } from "./app-manifest-packages";
import { collectFarmWebMCPTools } from "./app-manifest-webmcp";
import { isFarmDevLinkedStyleBlock } from "./server/dev-component-styles";
import { FARM_DEV_CSS_MODULE_EVENT } from "./server/dev-css-modules";
import {
  getFarmAppGlobalStylesheetFile,
  isFarmStylesheetFile,
  resolveDevGlobalStylesheetHref,
} from "./server/dev-styles";
import {
  FARM_LAYOUT_ELEMENT_CLIENT_SOURCE,
  FARM_SERVER_TREE_LAYOUT_CLIENT_SOURCE,
} from "./document-layout-client";
import {
  createFarmHoistedTagsSource,
  FARM_NAVIGATION_SCRIPT_SOURCE,
} from "./client/navigation-scripts";
import { createFarmLayoutSlotsSource } from "./client/layout-slots";
import {
  createFarmNavigationSlotsSource,
  FARM_SAME_SLOT_PAGE_SOURCE,
} from "./client/navigation-slots";
import {
  FARM_EARLY_NAVIGATION_SOURCE,
  FARM_NAVIGATION_STREAM_READER_SOURCE,
  createFarmRootPageStreamSource,
  FARM_SHARED_NAVIGATION_STREAM_SOURCE,
  createFarmNavigationStreamSource,
} from "./client/navigation-stream-client";
import { FARM_REFRESH_FIELDS_SOURCE } from "./client/refresh-fields";
import {
  getClientModuleMetadata,
  resolveModuleSourcePath,
  getIslandStrategyExport,
  collectFarmServerBundledPackageInfo,
  getFarmClientReachableModules,
  getFarmClientRenderingBindings,
  createFarmChildrenPlaceResolver,
  getFarmIslandRenderingBindings,
  getStaticImportBindings,
  hasUseClientDirective,
  isFarmPackageClientBoundary,
  isIsolatableClientBoundarySource,
  noteFarmClientReachableModuleChange,
  resolveFarmIsolatedClientHydrationMode,
  stripUseClientDirective,
} from "./utils/client-component";
import { type FarmSourceSnapshotStore, withFarmSourceSnapshotOf } from "./utils/source-snapshot";
import {
  bindPackageClientBoundaryCache,
  dropLatestPackageClientBoundaryCache,
  resolvePackageClientBoundaryCacheFile,
} from "./utils/package-client-boundary-cache";
import { resolveRouteHydrationPlanCacheFile } from "./utils/route-hydration-plan-cache";
import {
  dispatchIntegrationRequest,
  getFarmIntegrationPluginOwner,
  getIntegrationDocumentNavigationMatchers,
  getIntegrationProviders,
  matchIntegrationRoute,
  providerSupportsIslands,
} from "./integrations";
import type { FarmDiscoveredWorkflow } from "./workflows";
import { resolveFarmRouteContext, withFarmRouteContext } from "./route-context";
import {
  FARM_DEVTOOLS_LAUNCH_PARAM,
  FARM_DEVTOOLS_PATH,
  resolveFarmDevtoolsConfig,
} from "./devtools-config";
import { generateFarmDevIndicatorsClientRuntime } from "./dev-indicators";
import { createFarmDevPreviewGuard, getFarmDevFsDeny } from "./dev-preview-guard";
import { createFarmDevViteCorsMiddleware } from "./server/dev-cors";
import { resolveRouteRuleCorsPreflightHeaders } from "./route-rules";
import { resolveFarmPlatform } from "./desktop/config";
import type { FarmPlatform } from "./platform";
import { farmDesktopDevGuardPlugin } from "./desktop/dev-guard-plugin";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import type { FarmUserConfig } from "./config";
import {
  getFarmAppDirectories,
  getFarmLayerAliases,
  getFarmSourceRoots,
  isFarmConfigFile,
} from "./layers";
import { generateFarmDevClientManifestModule } from "./server/dev-client-manifest";
import { watchPathsOutsideRoot } from "./server/watch-paths";
import { farmEnvironmentFunctionsPlugin } from "./environment-vite";
import { FARM_VERSION } from "./version";
import { createDeferredDataResponse, prepareDeferredData } from "./deferred";
import { _withAfterNodeMiddleware } from "./after";
import { _runWithAPIRequestRuntime } from "./api/server-context";
import type { APIRequestRuntime } from "./api/server-client-bridge";
import {
  createFarmPublicFileIndex,
  FARM_MALFORMED_REQUEST_BODY,
  devServableFileExists,
  farmAppOwnsDocsEnginePath,
  getDevStaticContentType,
  hasViteModuleQuery,
  isMalformedFarmRequestPathname,
  isViteDevClientRequest,
  isViteModuleRequest,
  resolveFarmPublicFilePath,
  resolvePrecompressedPublicAsset,
  shouldBypassFarmRouterForDottedPath,
} from "./dev-static";
import {
  createServerFnBoundaryDiagnostic,
  createUseServerBoundaryDiagnostic,
  findClientServerFnViolation,
  findUseServerDirective,
} from "./server-query-boundary";
import { farmBrowserServerFnsEnabled, resolveFarmIslxActionsMode } from "./server-actions-mode";

/** The @farm.js/plugin/rsc transform that turns client imports of server functions into stubs. */
const SERVER_FN_TRANSFORM_PLUGIN = "@farm.js/plugin/rsc:server-fn-actions";
import {
  analyzeClientBoundary,
  createClientBoundaryDiagnostic,
  shouldInspectClientBoundary,
} from "./client-boundary-env";
import { createFarmDiagnostic, createFarmSourceLocator, formatFarmDiagnostic } from "./diagnostics";
import {
  createFarmDeploymentMismatchResponse,
  FARM_DEPLOYMENT_ID_HEADER,
  getFarmDeploymentMismatch,
  withFarmDeploymentResponse,
} from "./deployment";
import { _withFarmResponseHeaders } from "./owned-response";
import { getPublicFarmImageConfig, resolveFarmImageConfig } from "./image-config";
import { farmImageImportsPlugin } from "./image-vite";
import { farmFontImportsPlugin, isFarmLayoutModule } from "./font-vite";
import type { FarmServerBundledPackage } from "./islands-react-server-exports";
import {
  createFarmDeferredMiddleware,
  type FarmDeferredDevSetup,
  type FarmDevMiddlewareTarget,
} from "./dev/deferred-setup";
import { resolveFarmLayoutFonts } from "./font";
import { createFarmImageHandler, type FarmImageHandler } from "./image-server";
import { isFarmI18nCatalogFile, resolveFarmI18nMessagePath } from "./i18n/config";
import { rewriteFormStatusImports, type AstNode } from "@farm.js/islx/compiler";
import {
  ensureFarmInternalClientReference,
  ensureFarmPackageClientReference,
  FARM_CLIENT_REFERENCE_DIRECTORY,
  FARM_CLIENT_REFERENCE_PRAGMA,
  FARM_RESOLVE_FROM_PREFIX,
  parseFarmResolveFrom,
  rewriteFarmPackageClientImports,
} from "./islands-package-references";
import {
  FARM_ISLAND_CONTAINER_TAG,
  ensureFarmIslandContainerReference,
  findFarmIslandContainers,
  farmIslandContainerReferencePath,
  wrapFarmIslandContainers,
} from "./islands-containers";
import {
  invalidateFarmClientOnlyScan,
  farmRelativeImportFiles,
  persistPackageScanCache,
  resolveFarmClientOnlyScanCacheFile,
  rewriteFarmReactServerClientModuleImports,
  rewriteFarmReactServerImports,
  useFarmClientOnlyScanCacheFile,
  usePackageScanCacheFile,
} from "./islands-react-server-exports";
import {
  FARM_REACT_CACHE_MODULE,
  rewriteFarmReactCacheImport,
} from "./islands-react-cache-transform";
import { getFarmI18nClientSnapshot } from "./i18n/server";
import { renderFarmLocaleAlternateLinks } from "./i18n/alternates";
import type { FarmI18nClientSnapshot } from "./i18n/types";
import {
  createFarmClientOptimizeDepsConfig,
  createFarmClientOptimizeDepsEntries,
  createFarmSourceAlias,
  mergeFarmViteAlias,
} from "./server/vite-config";
import {
  generateFarmDocsAdapterClientRuntime,
  getFarmDocsAdapterConfigModule,
} from "./docs/adapter-client";
import { getFarmDocsAdapterUIModule, hasFarmDocsRuntimeAdapter } from "./docs/adapter-descriptor";
import { isFarmDocsClientConfigModule, redactFarmDocsClientConfig } from "./docs/client-config";
import { resolveFarmDocsFontAssets, toFarmDocsPublicFontAssets } from "./docs/fonts";
import {
  createFarmNodeRequestAbortSignal,
  createFarmNodeRequestBodyStream,
  createFarmRequestBodyErrorResponse,
  readNodeRequestBody,
  resolveFarmServerConfig,
} from "./server-http";
import { createCliColors } from "./cli-colors";
import { getTheme as getFarmTheme } from "./theme/server";
import { createFarmThemeCssPlugin } from "./theme/vite";
import {
  createFarmSearchParams,
  searchParamsToObject,
  type FarmSearchParams,
} from "./search-params";
import { emitFarmEvent, hasActiveFarmEvents, runWithFarmRequestSpan } from "./observability";
import { startFarmDevtoolsTraffic } from "./tracing";
import {
  getFarmRendererCapabilities,
  isFarmRendererDisabled,
  isReactRenderer,
  loadFarmRendererVitePlugins,
  REACT_RENDERER,
  resolveFarmComponentExtensions,
  resolveFarmRenderer,
  resolveFarmRendererAppSetup,
} from "./renderer";
import type { FarmRenderer } from "./renderer";
import { usesFarmRendererIslands } from "./renderer-islands";
import { createFarmReactRefreshPlugins, isFarmReactRefreshActive } from "./react-refresh";
import { generateFarmIntegrationProviderClientCode } from "./integration-provider-build";
import type { FarmIslandStrategy } from "./island";
import {
  inferFarmIslandStrategy,
  invalidateFarmRouteRootInferences,
  resolveFarmRouteRootStrategy,
} from "./island-inference";
import { resolveRouteRenderingConfig } from "./ssg";
import {
  createFarmRouteRenderPlan,
  getSharedLayoutPrefixLength,
  getFarmFragmentCacheControl,
  parseFarmLayoutChainHeader,
} from "./navigation/render-plan";
import {
  createFarmFlushToken,
  farmFlushMarker,
  getFarmLayoutKey,
} from "./navigation/segment-navigation";
import { classifyFarmDocumentPrefix } from "./server/full-document";
import { resolveFarmPageDataFailure } from "./navigation/page-data-error";
import {
  createFarmPageDataRedirectResponse,
  getFarmPageDataRedirectFromResponse,
  type FarmPageDataRedirect,
} from "./navigation/page-data-redirect";
import { FARM_LATE_PAGE_DIGEST } from "./navigation/late-navigation-recovery";
import { readFarmNotFoundPathname } from "./navigation/not-found-request";
import {
  addMetadataMarkdownAlternate,
  FARM_VIDEO_PLAYER_PATH,
  mergeMetadata,
  mergeModuleViewport,
} from "./metadata";
import { FARM_VIDEO_PLAYER_HTML } from "./video-player";
import { FARM_CONFIG_HEADERS_PLUGIN_NAME } from "./plugins/headers";
import { FARM_CONFIG_REDIRECTS_PLUGIN_NAME, getConfigRedirectMatcher } from "./plugins/redirects";
import { FARM_CONFIG_REWRITES_PLUGIN_NAME } from "./plugins/rewrites";
import { isFarmPreviewDeploymentEnvironment } from "./deployment-environment";
import { FARM_PREVIEW_ROBOTS_TAG } from "./preview-noindex";
import {
  _resolveCachedFarmRequestURL,
  _runWithCurrentRequest,
  parseFarmRequestTarget,
  resolveFarmRequestURL,
} from "./server/request";
import { reportOpenAPIDevGenerationResult } from "./openapi/dev-status";

/** Paths `agent.llmsTxt` serves without a route file. */
function farmLlmsTxtGeneratedPaths(config: { agent?: { llmsTxt?: unknown } }): string[] {
  const llms = resolveFarmLlmsTxtConfig(config.agent?.llmsTxt as never);
  if (!llms.enabled) return [];
  return llms.full ? ["/llms.txt", "/llms-full.txt"] : ["/llms.txt"];
}

/** Paths `agent.llmsTxt`, `agent.sitemap`, and `agent.crawlers` serve without a route file. */
function farmAgentGeneratedPaths(config: {
  agent?: { llmsTxt?: unknown; sitemap?: unknown; crawlers?: unknown };
}): string[] {
  const crawlers = resolveFarmAgentCrawlers(config.agent?.crawlers as never);
  const sitemap = resolveFarmAgentSitemap(config.agent?.sitemap as never);
  return [
    ...farmLlmsTxtGeneratedPaths(config),
    ...(sitemap.enabled ? ["/sitemap.xml"] : []),
    ...(crawlers.enabled ? ["/robots.txt"] : []),
  ];
}

interface FarmVitePluginOptions extends FarmConfig {
  /** The resolved config's flag: the app has a `mobile` block. */
  mobileClient?: boolean;
  openapi?: FarmUserConfig["openapi"];
  images?: FarmUserConfig["images"];
  publicDir?: FarmUserConfig["publicDir"];
  distDir?: FarmUserConfig["distDir"];
  /** @internal Modules selected by the compiled isolated-hydration ownership plan. */
  isolatedClientBoundaryModules?: ReadonlySet<string>;
  /** @internal Component modules of programmatic routes, read from the evaluated routes files. */
  programmaticClientRoutes?: ProgrammaticClientRoutes;
  /**
   * @internal A production build: what the route manager's plan read, parsed and resolved
   * (RouteManager.keepBuildSourceSnapshot), which the package import rewrites start from.
   */
  sourceSnapshot?: FarmSourceSnapshotStore;
}

type TypeArtifactSelection = Pick<
  GenerateFarmTypeArtifactsOptions,
  "routes" | "api" | "env" | "images" | "i18n"
>;

const ALL_TYPE_ARTIFACTS: TypeArtifactSelection = {
  routes: true,
  api: true,
  env: true,
  images: false,
  i18n: true,
};

const createEmptyTypeArtifactSelection = (): TypeArtifactSelection => ({
  routes: false,
  api: false,
  env: false,
  images: false,
  i18n: false,
});

const FARM_I18N_CLIENT_BRIDGE_ID = "\0farm-i18n-client-bridge";

// The @farm.js/devtools plugin serves this path itself; reaching the built-in
// dashboard render means the app is still on the deprecated core UI.
let warnedDeprecatedDevtoolsDashboard = false;
const EMPTY_FARM_DOCS_SEARCH_CLIENT_RUNTIME = `
function isFarmDocsSearchPage() {
  return false;
}

async function mountFarmDocsSearch() {
  return false;
}
`;

function loadFarmDocsDevRuntime() {
  return import("./docs");
}

function loadFarmDocsSearchDevRuntime() {
  return import("./docs/search-client");
}

function loadFarmOpenAPIDevRuntime() {
  return import("./openapi/manager");
}

function loadFarmWorkflowsDevRuntime() {
  return import("./workflows");
}

function loadFarmDevtoolsSnapshotRuntime() {
  return import("./devtools");
}

function loadFarmDevtoolsUIRuntime() {
  return import("./devtools-ui");
}

function loadFarmDevtoolsClientRuntime() {
  return import("./devtools-client");
}

export function farmI18nClientBridgePlugin(): Plugin {
  return {
    name: "farm:i18n-client-bridge",
    enforce: "pre",
    resolveId(id, _importer, options) {
      if (id === "@farm.js/core/i18n/server" && !options?.ssr) {
        return FARM_I18N_CLIENT_BRIDGE_ID;
      }
      return null;
    },
    load(id) {
      if (id !== FARM_I18N_CLIENT_BRIDGE_ID) return null;
      return 'export { createTranslator, format, getLocale, getLocaleSource, t } from "@farm.js/core/i18n/client";';
    },
  };
}

/**
 * In development, browser code that imports `@farm.js/core` gets the exports a client build gives
 * it. The entry itself loads the server and the build, and failed before the page hydrated.
 */
export function farmClientRootPlugin(): Plugin {
  return {
    name: "farm:client-root",
    enforce: "pre",
    apply: "serve",
    resolveId(id, _importer, options) {
      const clientRoot = resolveFarmClientRoot(id);
      return clientRoot && isClientEnvironment(this, options) ? clientRoot : null;
    },
    load(id) {
      return loadFarmClientRoot(id);
    },
  };
}

/**
 * `@farm.js/core` and its `client`, `navigation` and `i18n/client` entries export React components
 * or hooks next to functions any app calls, such as `defineRoutes()`, `createIntegrations()`,
 * `notFound()` and `t()`, so loading them loads React. An app on another renderer doesn't install
 * React, so they are aliases there for the same functions without it, on the server and in the
 * browser, in development and in builds. Farm's own browser code imports the client and i18n ones
 * too. They are aliases, not a resolveId hook, because the development server leaves a package
 * import it externalizes for Node to resolve, unless the import matches an alias.
 * `renderer: false` has no pages for the entries to act on and gets the first one alone. Preact is
 * left alone: its plugin maps React's API to `preact/compat`, so the components and hooks run on
 * Preact.
 */
export function farmRendererNeutralEntriesPlugin(
  renderer: FarmRenderer | false | undefined,
): Plugin {
  const backendOnly = isFarmRendererDisabled(renderer);
  const otherRenderer =
    !backendOnly &&
    !isReactRenderer(renderer || undefined) &&
    (renderer || undefined)?.name !== "preact";
  return {
    name: "farm:renderer-neutral-entries",
    config() {
      if (!backendOnly && !otherRenderer) return;
      return {
        resolve: {
          alias: [
            { find: /^@farm\.js\/core$/, replacement: FARM_ROOT_NEUTRAL_ENTRY },
            ...(otherRenderer
              ? [
                  {
                    find: /^@farm\.js\/core\/client$/,
                    replacement: "@farm.js/core/internal/client-neutral",
                  },
                  {
                    find: /^@farm\.js\/core\/navigation$/,
                    replacement: "@farm.js/core/internal/navigation-neutral",
                  },
                  {
                    find: /^@farm\.js\/core\/i18n\/client$/,
                    replacement: "@farm.js/core/internal/i18n-client-neutral",
                  },
                ]
              : []),
          ],
        },
      };
    },
  };
}

/** Core entries whose runtime must never ship to the browser. */
const FARM_SERVER_ONLY_ENTRIES = new Set(["@farm.js/core/og"]);

/**
 * The `server-only` package marks a module that must never reach the browser. It is written for
 * React Server Components, where server code resolves its empty `react-server` build and anything
 * else gets one that throws. Farm renders server code on its normal server pipeline too (islands
 * mode, SSR), so a server graph gets an empty module, and a browser graph that imports it fails.
 */
const SERVER_ONLY_PACKAGE = "server-only";

/** Files the server graph reached through a package's `react-server` build (islands mode). */
const farmReactServerFiles = new Set<string>();
const FARM_SERVER_ONLY_PACKAGE_ID = "\0farm:server-only";

const FARM_PLATFORM_ENTRY = "@farm.js/core/platform";
const FARM_PLATFORM_CLIENT_ID = "\0farm:platform-client";

/** The specifiers `farm:server-only-entries` resolves: its own entries and Node builtins. */
const FARM_SERVER_ONLY_ENTRIES_RESOLVE_FILTER = [
  exactIdPattern([FARM_PLATFORM_ENTRY, SERVER_ONLY_PACKAGE, ...FARM_SERVER_ONLY_ENTRIES]),
  new RegExp(`^${FARM_RESOLVE_FROM_PREFIX}`),
  // What isBuiltin() accepts: `node:` ids and the builtin names, subpaths such as fs/promises
  // included.
  /^node:/,
  exactIdPattern(builtinModules),
];

/** The ids `farm:server-only-entries` loads. */
const FARM_SERVER_ONLY_ENTRIES_LOAD_FILTER = [
  exactIdPattern([FARM_SERVER_ONLY_PACKAGE_ID, FARM_PLATFORM_CLIENT_ID]),
  new RegExp(`^${FARM_BROWSER_BUILTIN_PREFIX}`),
];

/**
 * `@farm.js/core/platform` in browser code: `platform()` returns this build's platform as a
 * literal, so `platform() === "desktop"` branches fold away, and nothing reaches for node:fs.
 */
function createFarmPlatformClientModule(platform: FarmPlatform): string {
  return `export function platform() { return ${JSON.stringify(platform)}; }
export function appDataDir() {
  throw new Error("[Farm] appDataDir() is server-only. Read and write app data from a server function or API route.");
}
`;
}

/**
 * In a Vite server that loads the app's modules (`farm dev`, and the server a build loads route
 * modules with), pre-bundle each server-bundled package whose only ES module build is `module`
 * into one file, with Vite's SSR dependency optimizer. Served unbundled, such a package is loaded
 * one module at a time through the SSR module runner: a barrel like lucide-react's is thousands of
 * modules on the first page that imports one icon. The bundle is cached in Vite's `deps_ssr`
 * directory and rebuilt when the lockfile or config changes.
 *
 * A bundle holds only the package's own modules, so only self-contained packages qualify (see
 * `FarmServerBundledPackage.prebundle`). Every other bare import stays an import of a peer the app
 * provides: the renderer, which the app must share, or react-native under a React Native library,
 * whose Flow source no bundler parses. CSS and asset imports stay imports too, which Vite's own
 * pipeline serves. Every other server-bundled package keeps being served unbundled.
 */
function createFarmServerPrebundleConfig(bundledPackages: readonly FarmServerBundledPackage[]): {
  optimizeDeps?: {
    include: string[];
    rolldownOptions: { external: (id: string) => boolean };
  };
} {
  const include = bundledPackages.filter(({ prebundle }) => prebundle).map(({ name }) => name);
  if (include.length === 0) return {};
  const isBare = (id: string) => /^(?![a-zA-Z]:)[\w@]/.test(id) && !id.includes(":");
  const isIncluded = (id: string) =>
    include.some((name) => id === name || id.startsWith(`${name}/`));
  return {
    optimizeDeps: {
      include,
      rolldownOptions: { external: (id) => isBare(id) && !isIncluded(id) },
    },
  };
}

/** What the `farm` plugin shares with Farm's other plugins about package inspections. */
interface FarmPackageInspectionPluginApi {
  /** Runs `operation` (synchronous) with the latest dev plan's or the build's package inspections. */
  inspectPackages<T>(operation: () => T): T;
}

/**
 * Islands (RFC 0006): a client component in a position that cannot hold `<f-island>` (a row in a
 * table, an option in a select, a shape in an svg, an item in a list) makes the element around it
 * the island. Runs before JSX compiles, on the server module's source.
 */
export function farmIslandContainersPlugin(config: {
  root?: string;
  renderer?: FarmVitePluginOptions["renderer"];
  experimental?: FarmVitePluginOptions["experimental"];
  /** @internal A build's island modules. Without the container among them, no page needs one. */
  isolatedClientBoundaryModules?: ReadonlySet<string>;
}): Plugin {
  let root = config.root ?? process.cwd();
  let farmApi: FarmPackageInspectionPluginApi | undefined;
  const mode = () => resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config));
  /** Whether the default engine can render an island in a server module of this graph. */
  const rendersAsyncPages = (isClient: boolean) =>
    !isClient && mode() === undefined && isReactRenderer(resolveFarmRenderer(config.renderer));
  return {
    name: "farm:island-containers",
    enforce: "pre",
    configResolved(resolved) {
      root = config.root || resolved.root;
      farmApi = resolved.plugins.find((plugin) => plugin.name === "farm")?.api as
        | FarmPackageInspectionPluginApi
        | undefined;
    },
    transform: {
      // Most modules a build transforms open no container element. The bundler skips them
      // without calling into JavaScript.
      filter: {
        id: { include: /\.[jt]sx(?:$|\?)/, exclude: /\/node_modules\// },
        code: FARM_ISLAND_CONTAINER_TAG,
      },
      handler(code, id, options) {
        const reference = path.resolve(farmIslandContainerReferencePath(root));
        if (config.isolatedClientBoundaryModules?.has(reference) === false) return null;
        const islandsMode = mode() === "islands";
        // The browser hydrates the default engine's synchronous pages from their own code.
        if (!islandsMode && !rendersAsyncPages(isClientEnvironment(this, options))) return null;
        if (id.startsWith("\0") || id.includes("/node_modules/") || !/\.[jt]sx(?:$|\?)/.test(id)) {
          return null;
        }
        if (hasUseClientDirective(code)) return null;
        // Before the import analysis below, which reads every module and package this one imports.
        if (!FARM_ISLAND_CONTAINER_TAG.test(code)) return null;
        const file = id.split("?", 1)[0]!;
        const grow = () => {
          const resolve = createFarmChildrenPlaceResolver(file, root);
          const imported = [...getStaticImportBindings(code).values()].flat();
          if (!findFarmIslandContainers(code, file, imported, resolve)?.length) return null;
          const bindings = islandsMode
            ? getFarmClientRenderingBindings(code, file, root)
            : getFarmIslandRenderingBindings(code, file, root);
          return wrapFarmIslandContainers({
            code,
            file,
            bindings,
            reference,
            resolve,
          });
        };
        // With the dev plan's package inspections, as Farm's other transforms: each server module
        // that imports an icon barrel would otherwise read every one of its icon modules again.
        const grown = farmApi ? farmApi.inspectPackages(grow) : grow();
        if (grown === null) return null;
        ensureFarmIslandContainerReference(root);
        return { code: grown, map: null };
      },
    },
  };
}
/**
 * Fail a browser graph that imports a server-only core entry, instead of
 * bundling its server runtime (for `@farm.js/core/og`, the `@vercel/og` wasm
 * renderer) into client code. A server graph that imports `@farm.js/core/og`
 * without the optional `@vercel/og` peer fails with the install command.
 * A Node builtin in a browser graph resolves to Farm's browser module for it.
 */
const serverBundledPackagesBySnapshot = new WeakMap<
  FarmSourceSnapshotStore,
  Map<string, FarmServerBundledPackage[]>
>();

export function farmServerOnlyEntriesPlugin(
  options: {
    /** The browser graph's platform; a web build's mobile client passes `"mobile"`. */
    platform?: FarmPlatform;
    /**
     * Pre-bundle module-entry packages for SSR (`createFarmServerPrebundleConfig`). The dev server
     * and a build's own Vite server, which load the project's modules, set it; bundling does not.
     */
    prebundleServerPackages?: boolean;
    /**
     * The app's `distDir`. Package scans are saved under it and reused by later runs while the
     * packages are unchanged; without it each process scans them again.
     */
    distDir?: string;
    /** @internal Build-scoped source snapshot shared across the client and SSR Vite configs. */
    sourceSnapshot?: FarmSourceSnapshotStore;
    /** @internal Reuse the dev server's first source walk for route type generation. */
    readSource?: Parameters<typeof collectFarmServerBundledPackageInfo>[1];
  } = {},
): Plugin {
  let root = process.cwd();
  let vercelOgInstalled = false;
  return {
    name: "farm:server-only-entries",
    enforce: "pre",
    config(config) {
      const appRoot = path.resolve(config.root ?? process.cwd());
      if (options.distDir) {
        usePackageScanCacheFile(
          path.resolve(appRoot, options.distDir, "cache", "package-scans.json"),
        );
      }
      let bundledPackages: FarmServerBundledPackage[];
      if (options.sourceSnapshot) {
        let byRoot = serverBundledPackagesBySnapshot.get(options.sourceSnapshot);
        if (!byRoot) {
          byRoot = new Map();
          serverBundledPackagesBySnapshot.set(options.sourceSnapshot, byRoot);
        }
        const cached = byRoot.get(appRoot);
        if (cached) {
          bundledPackages = cached;
        } else {
          bundledPackages = withFarmSourceSnapshotOf(options.sourceSnapshot, () =>
            collectFarmServerBundledPackageInfo(appRoot),
          );
          byRoot.set(appRoot, bundledPackages);
          persistPackageScanCache();
        }
      } else {
        bundledPackages = collectFarmServerBundledPackageInfo(appRoot, options.readSource);
        persistPackageScanCache();
      }
      const prebundle = options.prebundleServerPackages
        ? createFarmServerPrebundleConfig(bundledPackages)
        : {};
      return {
        optimizeDeps: {
          // A package that defines fonts is served unbundled, so Farm's font compiler sees it.
          exclude: bundledPackages.filter(({ fonts }) => fonts).map(({ name }) => name),
          rolldownOptions: { plugins: [farmBrowserBuiltinsOptimizerPlugin()] },
        },
        ssr: {
          noExternal: [
            // Resolve `server-only` here rather than in Node, which would load its throwing build.
            SERVER_ONLY_PACKAGE,
            // Packages Node cannot load as a bundler does (stylesheet imports, `module`-only ESM,
            // fonts that only Farm's font compiler can build).
            ...bundledPackages.map(({ name }) => name),
          ],
          ...prebundle,
        },
      };
    },
    configResolved(config) {
      root = config.root;
    },
    resolveId: {
      filter: { id: FARM_SERVER_ONLY_ENTRIES_RESOLVE_FILTER },
      handler(id, importer, options) {
        if (id === FARM_PLATFORM_ENTRY) return options?.ssr ? null : FARM_PLATFORM_CLIENT_ID;
        if (id === SERVER_ONLY_PACKAGE) {
          // Vite's dependency scan walks every route file as if it were browser code.
          if (options?.ssr || (options as { scan?: boolean } | undefined)?.scan) {
            return FARM_SERVER_ONLY_PACKAGE_ID;
          }
          this.error(
            formatFarmDiagnostic(
              createFarmDiagnostic(
                "CLIENT_SERVER_ONLY_IMPORT",
                importer ?? "<unknown module>",
                `${importer ? "This module" : "A module"} imports "server-only", so it must not reach the browser, but client code imports it.`,
              ),
              root,
            ),
          );
        }
        if (!options?.ssr && isBuiltin(id)) {
          return resolveFarmBrowserBuiltin(this, id, importer, options);
        }
        // A client reference for a package the app root does not resolve to the importer's copy
        // (a workspace package's dependency in a pnpm monorepo) resolves it from the importer's
        // side, as React Server Components resolve a client reference.
        const resolveFrom = importer ? parseFarmResolveFrom(id, importer.split("?", 1)[0]!) : null;
        if (resolveFrom) {
          const directory = path.dirname(resolveFrom.importer);
          return this.resolve(resolveFrom.specifier, resolveFrom.importer, {
            ...options,
            skipSelf: true,
          }).then((resolved) => {
            if (resolved) return resolved;
            return this.error(
              `Could not resolve "${resolveFrom.specifier}" from ${directory}, the package whose server component renders it. Install it in that package, or run your package manager's install again.`,
            );
          });
        }
        if (!FARM_SERVER_ONLY_ENTRIES.has(id)) return null;
        const importedBy = importer ? ` (imported by ${importer})` : "";
        if (!options?.ssr) {
          this.error(
            formatFarmDiagnostic(
              createFarmDiagnostic(
                "CLIENT_SERVER_ONLY_ENTRY",
                importer ?? id,
                `${id} is server-only and cannot be imported into client code.`,
              ),
              root,
            ),
          );
        }
        vercelOgInstalled ||= isOptionalPeerInstalled(root, "@vercel/og");
        if (!vercelOgInstalled) {
          this.error(
            `${id} needs @vercel/og, which is not installed${importedBy}. ${VERCEL_OG_INSTALL_HINT}`,
          );
        }
        return null;
      },
    },
    load: {
      filter: { id: FARM_SERVER_ONLY_ENTRIES_LOAD_FILTER },
      handler(id) {
        if (id === FARM_SERVER_ONLY_PACKAGE_ID) return "export {};";
        if (id === FARM_PLATFORM_CLIENT_ID) {
          return createFarmPlatformClientModule(options.platform ?? resolveFarmPlatform());
        }
        return loadFarmBrowserBuiltin(id) ?? null;
      },
    },
  };
}

function serializeFarmInlineValue(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeFarmHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderFarmI18nStaticHead(
  requestPath: string,
  snapshot: FarmI18nClientSnapshot | undefined,
): string {
  if (!snapshot) return "";
  const runtime = `<script>window.__FARM_I18N__ = ${serializeFarmInlineValue(snapshot)};</script>`;
  if (snapshot.routing === "none") return runtime;

  // Pre-rendered without a request or route metadata, so there is no origin to
  // resolve against and the hrefs stay paths.
  return `${renderFarmLocaleAlternateLinks(requestPath, snapshot)}${runtime}`;
}

function getPublicEnvDefine(config: FarmVitePluginOptions): Record<string, unknown> {
  const publicEnv = (config as any).env?.public;
  if (!isResolvedEnvScope(publicEnv)) {
    return {};
  }

  return publicEnv;
}

function createRequestFromNodeRequest(
  req: {
    method?: string;
    headers: Record<string, string | string[] | undefined>;
  },
  url: URL,
  signal?: AbortSignal,
): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }

  return new Request(url.toString(), {
    method: req.method || "GET",
    headers,
    signal,
  });
}

export {
  collectFarmClientPackageImports,
  resolveFarmClientOptimizeDeps,
} from "./utils/client-component";
export { collectDevStylesheetUrls } from "./server/dev-styles";
export { createFarmNodeRequestAbortSignal } from "./server-http";
// The font call compiler and static image imports, for pipelines that build without farmPlugin
// (React Server Components).
export { farmFontImportsPlugin } from "./font-vite";
export { farmImageImportsPlugin } from "./image-vite";
export { getPublicFarmImageConfig, resolveFarmImageConfig } from "./image-config";
export { readRouteRenderingDirectiveFromFile } from "./ssg";
export { resolveFarmImageProviderForRuntime, resolveFarmImageServerRuntime } from "./image-runtime";
export { findFarmPublicFavicon } from "./public-favicon";
// Config headers() on those pipelines' dev responses, and the requests Vite keeps from config
// routes (#2685).
export { installConfigResponseHeaders } from "./plugins/headers";
export { isViteDevClientRequest, isViteModuleRequest } from "./dev-static";

/** Exported for tests: the request boundary all Farm dev middlewares share. */
export function withFarmRequestTracing(
  handler: Parameters<typeof _withAfterNodeMiddleware>[0],
  apiRuntime?: APIRequestRuntime,
  resolveTraceUrl: (request: Connect.IncomingMessage) => URL = (request) =>
    resolveFarmRequestURL(request as FarmRequest),
  traffic?: ReturnType<typeof startFarmDevtoolsTraffic>,
): Connect.NextHandleFunction {
  const middleware = _withAfterNodeMiddleware(handler);
  return (req, res, next) => {
    const run = () => {
      if (!hasActiveFarmEvents()) {
        return middleware(req, res, next);
      }
      const traceRequest = createRequestFromNodeRequest(req, resolveTraceUrl(req));
      return runWithFarmRequestSpan(traceRequest, () => middleware(req, res, next), {
        ...traffic?.options,
        getStatusCode: () => res.statusCode || 200,
      });
    };
    const result = apiRuntime ? _runWithAPIRequestRuntime(apiRuntime, run) : run();
    // connect ignores returned promises, so a rejection from the handler
    // becomes an unhandled rejection and kills the dev server process. A
    // throw from one request must cost that request a 500, not an outage.
    return Promise.resolve(result).catch((error) => {
      console.error(
        `[FARM] Unhandled error while handling ${req.method || "GET"} ${req.url || "/"}:`,
        error,
      );
      if (res.writableEnded) {
        return;
      }
      if (res.headersSent) {
        res.destroy?.(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(FARM_INTERNAL_SERVER_ERROR_BODY);
    });
  };
}

/**
 * What was thrown, as an error Vite's error page can show: it reads the message, and Connect takes
 * `throw null` for a middleware that passed the request on.
 */
function toFarmDevPageError(thrown: unknown): unknown {
  if (typeof (thrown as { message?: unknown } | null | undefined)?.message === "string") {
    return thrown;
  }
  return new Error(typeof thrown === "string" ? thrown : `Thrown value: ${inspect(thrown)}`);
}

/**
 * The JSON 500 the production entry answers when app middleware throws on an API path or with
 * `renderer: false`: the generic body, kept out of shared caches as production keeps a request
 * middleware handled.
 */
function sendFarmDevErrorJSON(res: ServerResponse): void {
  res.statusCode = 500;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "private, no-store");
  res.end(FARM_INTERNAL_SERVER_ERROR_BODY);
}

/** `sendFarmDevErrorJSON`'s 500 as a `Response`, for `runtime.after` to see. */
function createFarmDevMiddlewareErrorResponse(): Response {
  return new Response(FARM_INTERNAL_SERVER_ERROR_BODY, {
    status: 500,
    headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
  });
}

/**
 * The status and headers of the runtime hook 500. Production answers a new response, so none of
 * the headers the failed request set (app middleware's headers and cookies, a page's cache
 * policy) is kept; the headers() config, Set-Cookie included, is applied again when the head is
 * written, as production applies it to that response.
 */
function setFarmDevRuntimeHookErrorHead(res: ServerResponse, json: boolean): void {
  for (const name of res.getHeaderNames()) res.removeHeader(name);
  res.statusCode = 500;
  res.setHeader("Content-Type", json ? "application/json" : "text/plain; charset=utf-8");
}

/**
 * The 500 a request answers when a plugin runtime hook throws, as in the production entry: the
 * generic JSON body on an API path or with `renderer: false`, plain text for a page.
 */
function sendFarmDevRuntimeHookError(res: ServerResponse, json: boolean): void {
  setFarmDevRuntimeHookErrorHead(res, json);
  res.end(json ? FARM_INTERNAL_SERVER_ERROR_BODY : "Internal Server Error");
}

/**
 * Whether a dev request runs inside a plugin runtime session. The production entry runs every
 * request inside the plugin runtime whenever a plugin has hooks its server runs, runtime hooks
 * or not, so a page failure is the runtime's to report, as the "runtime" phase.
 */
function opensFarmDevRuntimeSession(pm: PluginManager): boolean {
  return pm.hasRuntimeRequestHooks() || hasFarmServerRuntimePlugins(pm.getPlugins());
}

const FARM_CONFIG_ROUTE_PLUGIN_NAMES = new Set([
  FARM_CONFIG_HEADERS_PLUGIN_NAME,
  FARM_CONFIG_REDIRECTS_PLUGIN_NAME,
  FARM_CONFIG_REWRITES_PLUGIN_NAME,
]);

/** The config redirects(), rewrites(), and headers() plugins, which run once, before routing. */
function isFarmConfigRoutePlugin(plugin: FarmPlugin): boolean {
  return FARM_CONFIG_ROUTE_PLUGIN_NAMES.has(plugin.name);
}

/** The requested URL of a dev request a config rewrite re-entered the handler with. */
const FARM_DEV_CONFIG_REWRITE_SOURCE = Symbol.for("farm.devConfigRewriteSource");

type FarmDevConfigRewriteRequest = Connect.IncomingMessage & {
  [FARM_DEV_CONFIG_REWRITE_SOURCE]?: string;
};

/**
 * A config rewrite to another origin leaves `req.url` absolute. Forward the request there, as the
 * production server does.
 */
async function proxyFarmExternalRewrite(
  req: Connect.IncomingMessage,
  res: ServerResponse,
  bodySizeLimit: number,
): Promise<boolean> {
  const destination = req.url;
  if (!destination || !/^https?:\/\//i.test(destination)) return false;

  let request = createRequestFromNodeRequest(req, new URL(destination));
  if (request.method !== "GET" && request.method !== "HEAD") {
    const body = await readNodeRequestBody(req as any, bodySizeLimit);
    request = new Request(request, { method: request.method, body: toRequestBody(body) });
  }
  await sendWebResponse(res, await fetchFarmExternalRewrite(request));
  return true;
}

function toRequestBody(body: Buffer | undefined): ArrayBuffer | undefined {
  if (!body) return undefined;
  const copy = new Uint8Array(body.byteLength);
  copy.set(body);
  return copy.buffer;
}

function applyWebRequestToNodeRequest(
  request: Request,
  req: {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
  },
): void {
  const url = new URL(request.url);
  req.method = request.method;
  req.url = `${url.pathname}${url.search}`;

  for (const key of Object.keys(req.headers)) {
    delete req.headers[key];
  }
  request.headers.forEach((value, key) => {
    req.headers[key] = value;
  });
}

function createHeadersFromNodeResponse(res: {
  getHeaders(): Record<string, string | number | string[] | undefined>;
}): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(res.getHeaders())) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (value !== undefined) {
      headers.set(key, String(value));
    }
  }
  return headers;
}

function applyWebResponseToNodeResponse(
  response: Response,
  res: {
    statusCode: number;
    headersSent: boolean;
    getHeaderNames(): string[];
    removeHeader(name: string): void;
    setHeader(name: string, value: string): void;
  },
): void {
  if (res.headersSent) return;

  res.statusCode = response.status;
  for (const name of res.getHeaderNames()) {
    res.removeHeader(name);
  }
  applyWebResponseHeaders(res as any, response.headers);
}

function toNodeResponseBuffer(chunk: unknown, encoding?: unknown): Buffer | undefined {
  if (chunk === undefined || chunk === null || typeof chunk === "function") return undefined;
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  return Buffer.from(
    String(chunk),
    typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8",
  );
}

function applyNodeWriteHeadHeaders(res: any, headers: unknown): void {
  if (Array.isArray(headers)) {
    const grouped = new Map<string, { name: string; values: Array<string | number> }>();
    for (let index = 0; index + 1 < headers.length; index += 2) {
      const name = String(headers[index]);
      const key = name.toLowerCase();
      const entry = grouped.get(key) ?? { name, values: [] };
      const value = headers[index + 1];
      entry.values.push(...(Array.isArray(value) ? value : [value]).map(String));
      grouped.set(key, entry);
    }
    for (const { name, values } of grouped.values()) {
      res.setHeader(name, values.length === 1 ? values[0] : values);
    }
    return;
  }

  if (!headers || typeof headers !== "object") return;
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) res.setHeader(name, value);
  }
}

function interceptFarmDevPageResponse(options: {
  req: any;
  res: any;
  pm: PluginManager;
  runtimeSession?: FarmPluginRuntimeSession;
  hasRuntimeAfterHook: boolean;
  hasAfterResponseHook: boolean;
  hasHTMLTransformHook: boolean;
  renderPayload: Record<string, unknown>;
  method: string;
  urlPath: string;
  pathname: string;
  startTime: number;
  logResponse(method: string, path: string, status: number, durationMs: number, type: "PAGE"): void;
  emitError(error: unknown): Promise<void>;
  /** A failure that has not sent the head answers the generic JSON 500, not plain text. */
  jsonError?: boolean;
}): {
  isEnded(): boolean;
  /** Stops intercepting a response nothing has ended yet, so the caller can send its own. */
  release(): void;
} {
  const {
    req,
    res,
    pm,
    runtimeSession,
    hasRuntimeAfterHook,
    hasAfterResponseHook,
    hasHTMLTransformHook,
    renderPayload,
    method,
    urlPath,
    startTime,
  } = options;
  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res);
  const originalWriteHead = res.writeHead.bind(res);
  const originalFlushHeaders = res.flushHeaders?.bind(res);
  let afterResponseCalled = false;
  let interceptedEnd = false;
  const restore = () => {
    res.write = originalWrite;
    res.end = originalEnd;
    res.writeHead = originalWriteHead;
    if (originalFlushHeaders) res.flushHeaders = originalFlushHeaders;
    delete res[FARM_NODE_RESPONSE_END_PENDING];
  };
  // A runtime.after failure, or an HTML transform failure inside a runtime session, is the
  // runtime's to report, once, and fails the response with the runtime hook 500 production
  // answers instead of the response the hook never finished.
  let runtimeHookFailed = false;
  const endRuntimeRequest = (response: Response) =>
    pm.endRuntimeRequest(runtimeSession!, response).catch((error: unknown) => {
      runtimeHookFailed = true;
      throw error;
    });
  const reportFailure = (error: unknown) => {
    if (!runtimeHookFailed) void options.emitError(error);
    console.error("Error in afterResponse hook:", error);
  };
  const writeRuntimeHookFailure = () => {
    setFarmDevRuntimeHookErrorHead(res, Boolean(options.jsonError));
    originalWriteHead(500);
    originalWrite(options.jsonError ? FARM_INTERNAL_SERVER_ERROR_BODY : "Internal Server Error");
  };
  const htmlChunks: Buffer[] = [];
  const responseChunks: Buffer[] = [];
  let didStreamHtml = false;
  const bufferPluginResponse = Boolean(
    hasHTMLTransformHook || (runtimeSession && hasRuntimeAfterHook),
  );
  const shouldBufferCurrentResponse = () => {
    const contentTypeHeader = res.getHeader("content-type") || res.getHeader("Content-Type");
    const contentType = typeof contentTypeHeader === "string" ? contentTypeHeader : "";
    return contentType.includes("text/html")
      ? bufferPluginResponse
      : Boolean(runtimeSession && hasRuntimeAfterHook);
  };

  // A response only runtime.after needs streams through it, as in production: the hook gets a
  // Response whose body is the page as it renders, and what it returns is written as it arrives.
  // Buffering would hold every Suspense boundary until the last resolved, whenever any plugin
  // (the mobile session plugin of every app with a `mobile` block, say) has an `after` hook.
  // HTML transform hooks still need the whole document, so those responses stay buffered.
  let runtimeStream:
    | { controller: ReadableStreamDefaultController<Uint8Array>; done: Promise<void> }
    | undefined;
  const streamsThroughRuntime = () => {
    if (runtimeStream) return true;
    if (!runtimeSession || !hasRuntimeAfterHook) return false;
    if (!hasHTMLTransformHook) return true;
    const contentTypeHeader = res.getHeader("content-type") || res.getHeader("Content-Type");
    return !(typeof contentTypeHeader === "string" && contentTypeHeader.includes("text/html"));
  };
  const startRuntimeStream = () => {
    if (runtimeStream) return runtimeStream;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        controller = streamController;
      },
    });
    const status = res.statusCode || 200;
    const canHaveBody = method !== "HEAD" && status !== 204 && status !== 205 && status !== 304;
    pm.copyRequestContext(req, runtimeSession!.request);
    const done = endRuntimeRequest(
      new Response(canHaveBody ? body : null, {
        status,
        headers: createHeadersFromNodeResponse(res),
      }),
    ).then(async (runtimeResponse) => {
      applyWebResponseToNodeResponse(runtimeResponse, res);
      if (!res.headersSent) originalWriteHead(res.statusCode);
      originalFlushHeaders?.();
      if (!runtimeResponse.body) return;
      const reader = runtimeResponse.body.getReader();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        originalWrite(chunk.value);
        if (typeof res.flush === "function") res.flush();
      }
    });
    // Settled by `end`, which reports a failure; until then a rejection is not unhandled.
    done.catch(() => {});
    runtimeStream = { controller, done };
    return runtimeStream;
  };
  const streamRuntimeChunk = (chunk: Buffer | undefined) => {
    const stream = startRuntimeStream();
    if (!chunk || chunk.byteLength === 0) return;
    try {
      stream.controller.enqueue(new Uint8Array(chunk));
    } catch {
      // The hook cancelled the body or replaced it; the rest of the page has nowhere to go.
    }
  };

  res.writeHead = ((statusCode: number, ...args: unknown[]) => {
    const statusMessage = typeof args[0] === "string" ? args[0] : undefined;
    const headers = statusMessage === undefined ? args[0] : args[1];
    res.statusCode = statusCode;
    if (statusMessage !== undefined) res.statusMessage = statusMessage;
    applyNodeWriteHeadHeaders(res, headers);

    // Streamed responses send their head once runtime.after has answered.
    if (streamsThroughRuntime() || shouldBufferCurrentResponse()) return res;
    return statusMessage === undefined
      ? originalWriteHead(statusCode)
      : originalWriteHead(statusCode, statusMessage);
  }) as any;

  if (originalFlushHeaders) {
    res.flushHeaders = (() => {
      if (streamsThroughRuntime()) {
        startRuntimeStream();
        return undefined;
      }
      return shouldBufferCurrentResponse() ? undefined : originalFlushHeaders();
    }) as any;
  }

  res.write = ((chunk: unknown, ...args: unknown[]) => {
    const contentTypeHeader = res.getHeader("content-type") || res.getHeader("Content-Type");
    const contentType = typeof contentTypeHeader === "string" ? contentTypeHeader : "";
    const isHtmlResponse = contentType.includes("text/html");
    const bufferChunk = toNodeResponseBuffer(chunk, args[0]);

    if (streamsThroughRuntime()) {
      streamRuntimeChunk(bufferChunk);
      const callback = args.find((arg) => typeof arg === "function") as (() => void) | undefined;
      callback?.();
      return true;
    }

    if (isHtmlResponse && bufferChunk) {
      htmlChunks.push(bufferChunk);
      didStreamHtml = true;
    } else if (runtimeSession && hasRuntimeAfterHook && bufferChunk) {
      responseChunks.push(bufferChunk);
    }

    const shouldBufferResponse = isHtmlResponse
      ? bufferPluginResponse
      : Boolean(runtimeSession && hasRuntimeAfterHook);
    if (shouldBufferResponse) {
      const callback = args.find((arg) => typeof arg === "function") as (() => void) | undefined;
      callback?.();
      return true;
    }

    const writeResult = originalWrite(chunk, ...args);
    if (isHtmlResponse && typeof res.flush === "function") res.flush();
    return writeResult;
  }) as any;

  res.end = ((...args: unknown[]) => {
    interceptedEnd = true;
    res[FARM_NODE_RESPONSE_END_PENDING] = true;
    if (afterResponseCalled) return res;

    afterResponseCalled = true;
    options.logResponse(method, urlPath, res.statusCode || 200, Date.now() - startTime, "PAGE");
    const originalEndArgs = [...args];
    const callback =
      typeof originalEndArgs[originalEndArgs.length - 1] === "function"
        ? (originalEndArgs[originalEndArgs.length - 1] as () => void)
        : undefined;
    if (streamsThroughRuntime()) {
      const stream = startRuntimeStream();
      streamRuntimeChunk(toNodeResponseBuffer(args[0], args[1]));
      try {
        stream.controller.close();
      } catch {
        // Already cancelled by the hook.
      }
      stream.done
        .then(() =>
          hasAfterResponseHook ? pm.runHookParallel("afterResponse", req, res) : undefined,
        )
        .catch((error) => {
          reportFailure(error);
          if (!res.headersSent) writeRuntimeHookFailure();
        })
        .finally(() => {
          restore();
          if (callback) originalEnd(callback);
          else originalEnd();
        });
      return res;
    }
    const contentTypeHeader = res.getHeader("content-type") || res.getHeader("Content-Type");
    const contentType = typeof contentTypeHeader === "string" ? contentTypeHeader : "";
    const isHtmlResponse = contentType.includes("text/html");
    const finalChunk = toNodeResponseBuffer(args[0], args[1]);
    if (finalChunk) {
      if (isHtmlResponse) htmlChunks.push(finalChunk);
      else if (runtimeSession && hasRuntimeAfterHook) responseChunks.push(finalChunk);
    }

    Promise.resolve()
      .then(async () => {
        if (isHtmlResponse) {
          const fullHtml = Buffer.concat(htmlChunks).toString("utf8");
          try {
            if (!didStreamHtml || bufferPluginResponse) {
              let html = await pm.runHookSerial("transformHTML", fullHtml);
              html = await pm.runHookSerial("afterRender", html, renderPayload);
              originalEndArgs.length = 0;
              originalEndArgs.push(html);
              if (callback) originalEndArgs.push(callback);
            } else {
              await pm.runHookSerial("transformHTML", fullHtml);
              await pm.runHookSerial("afterRender", fullHtml, renderPayload);
            }
          } catch (error) {
            // Production runs these hooks inside the runtime request, so a throw fails it:
            // runtime.error and onError ("runtime") observe it, runtime.after does not run, and
            // the page answers the runtime hook 500.
            if (runtimeSession) {
              runtimeHookFailed = true;
              await pm.failRuntimeRequest(runtimeSession, error);
            }
            throw error;
          }
        }

        if (runtimeSession) {
          pm.copyRequestContext(req, runtimeSession.request);
          const status = res.statusCode || 200;
          const canHaveBody =
            method !== "HEAD" && status !== 204 && status !== 205 && status !== 304;
          const firstArg = originalEndArgs[0];
          const responseBody = canHaveBody
            ? isHtmlResponse
              ? didStreamHtml && !bufferPluginResponse
                ? Buffer.concat(htmlChunks)
                : toNodeResponseBuffer(firstArg, originalEndArgs[1])
              : hasRuntimeAfterHook
                ? Buffer.concat(responseChunks)
                : toNodeResponseBuffer(firstArg, originalEndArgs[1])
            : null;
          const runtimeResponse = await endRuntimeRequest(
            new Response(responseBody ? toRequestBody(responseBody) : responseBody, {
              status,
              headers: createHeadersFromNodeResponse(res),
            }),
          );
          applyWebResponseToNodeResponse(runtimeResponse, res);

          const canReplaceOutput = isHtmlResponse
            ? !didStreamHtml || bufferPluginResponse
            : hasRuntimeAfterHook;
          if (canReplaceOutput) {
            const body = runtimeResponse.body
              ? Buffer.from(await runtimeResponse.arrayBuffer())
              : undefined;
            originalEndArgs.length = 0;
            if (body) originalEndArgs.push(body);
            if (callback) originalEndArgs.push(callback);
          }
        }
      })
      .then(() =>
        hasAfterResponseHook ? pm.runHookParallel("afterResponse", req, res) : undefined,
      )
      .then(() => {
        res.write = originalWrite;
        res.end = originalEnd;
        res.writeHead = originalWriteHead;
        if (originalFlushHeaders) res.flushHeaders = originalFlushHeaders;
        delete res[FARM_NODE_RESPONSE_END_PENDING];
        originalEnd(...originalEndArgs);
      })
      .catch((error) => {
        reportFailure(error);
        if (runtimeHookFailed && !res.headersSent) {
          restore();
          writeRuntimeHookFailure();
          originalEnd(callback);
          return;
        }
        const shouldBufferResponse = isHtmlResponse
          ? bufferPluginResponse
          : Boolean(runtimeSession && hasRuntimeAfterHook);
        if (shouldBufferResponse) {
          const body = Buffer.concat(isHtmlResponse ? htmlChunks : responseChunks);
          res.write = originalWrite;
          res.end = originalEnd;
          res.writeHead = originalWriteHead;
          if (originalFlushHeaders) res.flushHeaders = originalFlushHeaders;
          delete res[FARM_NODE_RESPONSE_END_PENDING];
          originalEnd(body, callback);
        } else {
          res.write = originalWrite;
          res.end = originalEnd;
          res.writeHead = originalWriteHead;
          if (originalFlushHeaders) res.flushHeaders = originalFlushHeaders;
          delete res[FARM_NODE_RESPONSE_END_PENDING];
          originalEnd(...originalEndArgs);
        }
      });

    return res;
  }) as any;

  return {
    isEnded: () => interceptedEnd || res.writableEnded,
    release() {
      if (!interceptedEnd) restore();
    },
  };
}

function getFullEnvDefine(config: FarmVitePluginOptions): {
  server: Record<string, unknown>;
  public: Record<string, unknown>;
} {
  const env = (config as any).env;
  if (!env || typeof env !== "object") {
    return { server: {}, public: {} };
  }

  return {
    server: isResolvedEnvScope(env.server) ? env.server : {},
    public: isResolvedEnvScope(env.public) ? env.public : {},
  };
}

function getEnvDefines(
  config: FarmVitePluginOptions,
  configEnv?: ConfigEnv,
): Record<string, string> {
  const defines: Record<string, string> = {
    __FARM_API_BASE_URL__: JSON.stringify(getFarmAPIBaseURLDefine(config)),
    __FARM_PUBLIC_ENV__: JSON.stringify(getPublicEnvDefine(config)),
    __FARM_IMAGE_CONFIG__: JSON.stringify(
      getPublicFarmImageConfig(
        resolveFarmImageConfig(
          config.images,
          isFarmRendererDisabled(config.renderer) ? "none" : undefined,
        ),
      ),
    ),
  };

  if (configEnv?.isSsrBuild) {
    defines.__FARM_ENV__ = JSON.stringify(createBundledEnv(getFullEnvDefine(config)));
  }

  return defines;
}

function getFarmAPIBaseURLDefine(config: FarmVitePluginOptions): string {
  const baseURL = config.api?.baseURL;
  return typeof baseURL === "string" && baseURL ? baseURL : DEFAULT_FARM_API_BASE_PATH;
}

function isResolvedEnvScope(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  return !Object.values(value).some(
    (entry) =>
      typeof entry === "function" ||
      (!!entry && typeof entry === "object" && typeof (entry as any).parse === "function"),
  );
}

function isPotentialProgrammaticRouteSourceFile(
  normalizedFile: string,
  srcDirSlug: string,
): boolean {
  return (
    normalizedFile.startsWith(`${srcDirSlug}/`) &&
    /\.(ts|tsx|js|jsx)$/.test(normalizedFile) &&
    // A declaration file, including TypeScript's `.d.<ext>.ts` form such as a
    // Polyroute `route.d.rs.ts`, has no runtime code to register a route.
    !/\.d(\.[^./]+)?\.ts$/.test(normalizedFile) &&
    !normalizedFile.endsWith("/farm-routes.d.ts") &&
    !normalizedFile.endsWith("/farm-env.d.ts") &&
    !normalizedFile.endsWith("/lib/api.generated.ts") &&
    !isTestSourceFile(normalizedFile.slice(srcDirSlug.length))
  );
}

function fileContainsProgrammaticPageRoute(file: string): boolean {
  if (!fs.existsSync(file)) {
    return false;
  }

  try {
    return scanProgrammaticPagePaths(fs.readFileSync(file, "utf8")).length > 0;
  } catch {
    return false;
  }
}

interface FarmModuleAstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

/** A string-literal module specifier: its value, and the range of the literal with its quotes. */
interface FarmModuleSpecifier {
  value: string;
  start: number;
  end: number;
}

let moduleLexerReady = false;

/**
 * The string-literal specifiers of a JavaScript module's imports, re-exports and dynamic
 * imports, read with es-module-lexer instead of a full parse. Null when the lexer cannot read
 * the code, so the caller falls back to the parser.
 */
function lexModuleSpecifiers(code: string): FarmModuleSpecifier[] | null {
  if (!moduleLexerReady) {
    initModuleLexer();
    moduleLexerReady = true;
  }
  let imports: ReturnType<typeof lexModule>[0];
  try {
    [imports] = lexModule(code);
  } catch {
    return null;
  }
  const specifiers: FarmModuleSpecifier[] = [];
  for (const entry of imports) {
    if (entry.n === undefined || entry.d === -2) continue;
    // A static specifier's range excludes its quotes; a dynamic import's argument includes them.
    const start = entry.d === -1 ? entry.s - 1 : entry.s;
    const end = entry.d === -1 ? entry.e + 1 : entry.e;
    const quote = code[start];
    if ((quote !== '"' && quote !== "'") || code[end - 1] !== quote) continue;
    specifiers.push({ value: entry.n, start, end });
  }
  return specifiers;
}

function parseModuleSpecifiers(options: {
  code: string;
  parse: (code: string) => FarmModuleAstNode;
}): FarmModuleSpecifier[] | null {
  let ast: FarmModuleAstNode;
  try {
    ast = options.parse(options.code);
  } catch {
    return null;
  }
  const specifiers: FarmModuleSpecifier[] = [];
  walkModuleAst(ast, (node) => {
    if (
      node.type !== "ImportDeclaration" &&
      node.type !== "ExportNamedDeclaration" &&
      node.type !== "ExportAllDeclaration" &&
      node.type !== "ImportExpression"
    ) {
      return;
    }
    const source = node.source;
    if (!isFarmModuleAstNode(source) || typeof source.value !== "string") return;
    specifiers.push({ value: source.value, start: source.start, end: source.end });
  });
  return specifiers;
}

export function rewriteEarlySsrRelativeImports(options: {
  code: string;
  id: string;
  root: string;
  parse: (code: string) => FarmModuleAstNode;
}): string | null {
  const cleanId = options.id.split("?", 1)[0];
  if (!path.isAbsolute(cleanId) || cleanId.replace(/\\/g, "/").includes("/node_modules/")) {
    return null;
  }

  const sources = lexModuleSpecifiers(options.code) ?? parseModuleSpecifiers(options);
  if (!sources) return null;

  const replacements: Array<{ start: number; end: number; code: string }> = [];
  for (const source of sources) {
    if (!source.value.startsWith(".")) continue;

    const suffixIndex = source.value.search(/[?#]/);
    const sourcePath = suffixIndex === -1 ? source.value : source.value.slice(0, suffixIndex);
    const suffix = suffixIndex === -1 ? "" : source.value.slice(suffixIndex);
    const resolvedPath = path.resolve(path.dirname(cleanId), sourcePath);
    const moduleId = toViteModuleId(resolvedPath, options.root);
    // Vite takes a `/@fs/` id as an exact file. An absolute path gets the extension, index and
    // `.js`-to-`.ts` resolution the relative specifier had.
    const specifier = moduleId.startsWith("/@fs/") ? toPosixPath(resolvedPath) : moduleId;

    replacements.push({
      start: source.start,
      end: source.end,
      code: JSON.stringify(`${specifier}${suffix}`),
    });
  }

  if (replacements.length === 0) return null;

  let output = "";
  let copied = 0;
  for (const replacement of replacements.sort((left, right) => left.start - right.start)) {
    output += options.code.slice(copied, replacement.start) + replacement.code;
    copied = replacement.end;
  }
  return output + options.code.slice(copied);
}

export function transformIsolatedClientBoundaryModule(options: {
  code: string;
  moduleReference: string;
  islandStrategy: FarmIslandStrategy;
  parse: (code: string) => FarmModuleAstNode;
  /** Islands mode: server output in props travels as DOM slots (RFC 0003). */
  slots?: boolean;
  /** The browser build, which exports the components as they are: only the server renders islands. */
  browser?: boolean;
  /**
   * Islands mode: the module sets no `island` export and its islands can wait for an interaction
   * (RFC 0003, section 11); `islandStrategy` is ignored.
   */
  inferredInteraction?: boolean;
  /** The specifier the module imports a Farm runtime module by (see farmPlugin's transform). */
  runtimeModule?: (specifier: string) => string;
  /**
   * The server module of a renderer that declares `capabilities.islands` (RFC 0012), server build
   * only: each component export is wrapped with that module's `withIsland` instead of React's
   * boundary.
   */
  withIsland?: string;
}): string | null {
  const runtimeModule = options.runtimeModule ?? ((specifier: string) => specifier);
  const islxReact = JSON.stringify(runtimeModule("@farm.js/core/internal/islx-react"));
  const isolatedBoundary = JSON.stringify(
    runtimeModule("@farm.js/core/internal/isolated-boundary"),
  );
  // Islands mode: a server component's form around an island reports its submit to the island's
  // useFormStatus, which then comes from islx instead of react-dom. Both builds rewrite it.
  if (options.slots) {
    try {
      const rewritten = rewriteFormStatusImports({
        code: options.code,
        id: options.moduleReference,
        parse: options.parse as (code: string) => AstNode,
        from: runtimeModule("@farm.js/core/internal/islx-react"),
      });
      if (rewritten) options = { ...options, code: rewritten.code };
    } catch {
      return null;
    }
  }
  let ast: FarmModuleAstNode;
  try {
    ast = options.parse(options.code);
  } catch {
    return null;
  }

  const body = Array.isArray((ast as any).body) ? ((ast as any).body as any[]) : [];
  // A generated client reference re-exports one client export, whatever its name. Its marker
  // comment is gone once TSX is compiled, so its location under `.farm/client-references/` names it.
  const everyExportIsComponent =
    options.code.includes(FARM_CLIENT_REFERENCE_PRAGMA) ||
    options.moduleReference.includes(FARM_CLIENT_REFERENCE_DIRECTORY);
  const replacements: Array<{ start: number; end: number; code: string }> = [];
  const wrapperStatements: string[] = [];
  const originalEntries: string[] = [];
  let transformedExports = 0;

  const addWrapper = (localName: string, exportName: string, isDefault = false) => {
    originalEntries.push(`${JSON.stringify(exportName)}: ${localName}`);
    transformedExports++;
    if (options.browser) {
      wrapperStatements.push(`export { ${localName} as ${exportName} };`);
      return;
    }
    const safeName = exportName.replace(/[^A-Za-z0-9_$]/g, "_");
    const wrapperName = `__farm_isolated_boundary_${safeName || "default"}__`;
    wrapperStatements.push(
      // Islands mode renders through islx; the older isolated hydration keeps Farm's boundary.
      options.withIsland
        ? `const ${wrapperName} = __farm_with_island__(${localName}, { src: ${JSON.stringify(options.moduleReference)}, export: ${JSON.stringify(exportName)}, strategy: ${JSON.stringify(options.islandStrategy)} });`
        : options.slots && options.inferredInteraction
          ? `const ${wrapperName} = __farm_islx_island__(${localName}, ${JSON.stringify(options.moduleReference)}, ${JSON.stringify(exportName)}, "interaction", { inferred: true });`
          : options.slots
            ? `const ${wrapperName} = __farm_islx_island__(${localName}, ${JSON.stringify(options.moduleReference)}, ${JSON.stringify(exportName)}, ${JSON.stringify(options.islandStrategy)});`
            : `const ${wrapperName} = __farm_create_isolated_boundary__(__farm_isolated_react__, ${localName}, ${JSON.stringify(options.moduleReference)}, ${JSON.stringify(exportName)}, ${JSON.stringify(options.islandStrategy)});`,
    );
    wrapperStatements.push(
      isDefault ? `export default ${wrapperName};` : `export { ${wrapperName} as ${exportName} };`,
    );
  };

  for (const node of body) {
    if (node?.type === "ExportDefaultDeclaration" && node.declaration) {
      const declaration = node.declaration;
      if (
        (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") &&
        declaration.id?.name
      ) {
        replacements.push({
          start: node.start,
          end: node.end,
          code: options.code.slice(declaration.start, declaration.end),
        });
        addWrapper(declaration.id.name, "default", true);
      } else {
        const originalName = "__farm_isolated_original_default__";
        replacements.push({
          start: node.start,
          end: node.end,
          code: `const ${originalName} = (${options.code.slice(declaration.start, declaration.end)});`,
        });
        addWrapper(originalName, "default", true);
      }
      continue;
    }

    // `export { Name }`, `export { Name as default }`, and `export { Name } from "./name"`.
    if (
      node?.type === "ExportNamedDeclaration" &&
      !node.declaration &&
      node.exportKind !== "type"
    ) {
      const specifiers = (node.specifiers || []).filter(
        (specifier: any) => specifier.type === "ExportSpecifier" && specifier.exportKind !== "type",
      );
      const specifierName = (name: any): string => name?.name ?? String(name?.value ?? "");
      const isComponentExport = (specifier: any) => {
        const exported = specifierName(specifier.exported);
        return everyExportIsComponent || exported === "default" || /^[A-Z]/.test(exported);
      };
      if (!specifiers.some(isComponentExport)) continue;
      const imports: string[] = [];
      const kept: string[] = [];
      specifiers.forEach((specifier: any, index: number) => {
        const local = specifierName(specifier.local);
        const exported = specifierName(specifier.exported);
        let localName = local;
        if (node.source) {
          localName = `__farm_isolated_reexport_${index}__`;
          imports.push(`${moduleExportName(local)} as ${localName}`);
        }
        if (isComponentExport(specifier)) addWrapper(localName, exported, exported === "default");
        else kept.push(`${localName} as ${moduleExportName(exported)}`);
      });
      replacements.push({
        start: node.start,
        end: node.end,
        code: node.source
          ? `import { ${imports.join(", ")} } from ${options.code.slice(node.source.start, node.source.end)};`
          : "",
      });
      if (kept.length > 0) wrapperStatements.push(`export { ${kept.join(", ")} };`);
      continue;
    }

    if (node?.type !== "ExportNamedDeclaration" || !node.declaration) continue;
    const declaration = node.declaration;
    const declaredNames: string[] = [];
    if (
      (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") &&
      declaration.id?.name
    ) {
      declaredNames.push(declaration.id.name);
    } else if (declaration.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations || []) {
        if (declarator.id?.type === "Identifier") declaredNames.push(declarator.id.name);
      }
    }
    const componentNames = declaredNames.filter((name) => /^[A-Z]/.test(name));
    if (componentNames.length === 0) continue;

    replacements.push({
      start: node.start,
      end: node.end,
      code: options.code.slice(declaration.start, declaration.end),
    });
    for (const name of declaredNames) {
      if (/^[A-Z]/.test(name)) addWrapper(name, name);
      else wrapperStatements.push(`export { ${name} };`);
    }
  }

  if (transformedExports === 0) return null;
  let output = options.code;
  for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
    output = output.slice(0, replacement.start) + replacement.code + output.slice(replacement.end);
  }

  // Names are a guess: an uppercase export can be a constant (`SURFACES`) or a context, which
  // stay as they are.
  const isComponent = `(value) => typeof value === "function" || (typeof value === "object" && value !== null && [Symbol.for("react.memo"), Symbol.for("react.forward_ref"), Symbol.for("react.lazy")].includes(value.$$typeof))`;
  const runtimeImport = options.browser
    ? ""
    : options.withIsland
      ? // The renderer's withIsland returns a value that isn't one of its components unchanged.
        `import { withIsland as __farm_renderer_with_island__ } from ${JSON.stringify(options.withIsland)};\nconst __farm_with_island__ = (component, reference) => component !== null && (typeof component === "function" || typeof component === "object") ? __farm_renderer_with_island__(component, reference) : component;`
      : options.slots
        ? `import { createIsland as __farm_islx_create_island__ } from ${islxReact};\nconst __farm_is_component__ = ${isComponent};\nconst __farm_islx_island__ = (component, ...rest) => __farm_is_component__(component) ? __farm_islx_create_island__(component, ...rest) : component;`
        : `import * as __farm_isolated_react__ from "react";\nimport { createFarmIsolatedClientBoundary as __farm_create_boundary__ } from ${isolatedBoundary};\nconst __farm_is_component__ = ${isComponent};\nconst __farm_create_isolated_boundary__ = (react, component, ...rest) => __farm_is_component__(component) ? __farm_create_boundary__(react, component, ...rest) : component;`;
  return `${runtimeImport}\n${output}\n${wrapperStatements.join("\n")}\nexport const __farm_client_boundary_originals__ = Object.freeze({ ${originalEntries.join(", ")} });\n`;
}

/** An import or export name: an identifier, or a string literal for an arbitrary name. */
function moduleExportName(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
}

function walkModuleAst(node: FarmModuleAstNode, visit: (node: FarmModuleAstNode) => void): void {
  visit(node);

  for (const [key, value] of Object.entries(node)) {
    if (key === "start" || key === "end" || key === "loc" || key === "range") continue;
    if (isFarmModuleAstNode(value)) {
      walkModuleAst(value, visit);
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isFarmModuleAstNode(item)) walkModuleAst(item, visit);
      }
    }
  }
}

function isFarmModuleAstNode(value: unknown): value is FarmModuleAstNode {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as FarmModuleAstNode).type === "string" &&
    typeof (value as FarmModuleAstNode).start === "number" &&
    typeof (value as FarmModuleAstNode).end === "number"
  );
}

// The names Vite looks for in the root when no `configFile` is given, in its order.
const VITE_CONFIG_FILENAMES = new Set([
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.ts",
  "vite.config.cjs",
  "vite.config.mts",
  "vite.config.cts",
]);

const warnedClientBoundaryIds = new Set<string>();
const warnedServerActionsOffRoots = new Set<string>();

/**
 * Warn once per app about `"use server"` code on the server of an app that runs no server actions.
 * A form with such a function as its action renders, and does nothing when submitted.
 */
function warnServerActionsOffOnce(id: string, code: string, config: FarmVitePluginOptions): void {
  const root = config.root || process.cwd();
  if (warnedServerActionsOffRoots.has(root) || !findUseServerDirective(code, id)) return;
  warnedServerActionsOffRoots.add(root);
  const file = path.relative(root, id.split("?", 1)[0]!).replace(/\\/g, "/");
  const setting = isReactRenderer(config.renderer || undefined)
    ? "serverComponents: true"
    : "experimental.serverActions: true";
  logger.warn(
    `Server actions are off in this app, so a form that uses a "use server" function, such as ` +
      `those in ${file}, does nothing. Set ${setting} in farm.config.ts to turn them on, or use ` +
      "an API route.",
  );
}

/**
 * Warn once per module about server-only access in client-compiled code:
 * module-scope non-public process.env reads (undefined in the browser, #560)
 * and Node builtin imports (stubbed by farmServerOnlyEntriesPlugin).
 * Diagnostics only; behavior is unchanged (#1065). Each finding is reported
 * with its code and its position in the original source.
 */
async function warnClientBoundaryOnce(
  context: {
    parse(code: string): unknown;
    resolve(source: string, importer?: string): Promise<{ id: string } | null>;
    getCombinedSourcemap(): unknown;
    environment?: { config: { define?: Record<string, unknown> } };
  },
  id: string,
  code: string,
  config: FarmVitePluginOptions,
): Promise<void> {
  if (warnedClientBoundaryIds.has(id)) return;

  let program: unknown;
  try {
    program = context.parse(code);
  } catch {
    // Unparseable at this stage; another transform will surface the error.
    return;
  }
  const publicKeys = new Set(Object.keys((config as any).env?.public ?? {}));
  const definedKeys = new Set(Object.keys(context.environment?.config.define ?? {}));
  const findings = [];
  for (const finding of analyzeClientBoundary(program as any, publicKeys, definedKeys)) {
    // A bare specifier counts only when the browser gets Farm's stub for it, not a package the
    // app installed under the builtin's name (`events`, `buffer`).
    if (finding.kind === "builtin" && !finding.name.startsWith("node:")) {
      const resolved = await context.resolve(finding.name, id).catch(() => null);
      if (!resolved?.id.startsWith(FARM_BROWSER_BUILTIN_PREFIX)) continue;
    }
    findings.push(finding);
  }
  if (findings.length === 0) return;

  warnedClientBoundaryIds.add(id);
  const locate = createFarmSourceLocator(code, () => context.getCombinedSourcemap());
  logger.warn(
    findings
      .map((finding) =>
        formatFarmDiagnostic(
          createClientBoundaryDiagnostic(id, finding, locate(finding.start)),
          config.root,
        ),
      )
      .join("\n"),
  );
}

/**
 * Whether adding or removing this file changes the routes `farm dev` serves. Route modules
 * count with any of `routeModuleExtensions`: the renderer's component extensions and Markdown.
 */
export function isFarmAppRuntimeFile(
  file: string,
  appDirs: readonly string[],
  routeModuleExtensions: ReadonlySet<string>,
): boolean {
  const normalized = file.replace(/\\/g, "/");
  if (!appDirs.some((appDir) => normalized.startsWith(`${appDir}/`))) return false;
  const routeModule = /\/(?:page|default|layout|loading|error)(\.[^./]+)$/.exec(normalized);
  if (routeModule) return routeModuleExtensions.has(routeModule[1]!.toLowerCase());
  if (isAppMetadataRouteFileName(normalized.slice(normalized.lastIndexOf("/") + 1))) return true;
  return /\/(?:middleware|route)\.(?:ts|tsx|js|jsx|md|mdx)$|\/(?:opengraph-image|twitter-image)(?:\.(?:ts|tsx|js|jsx|png|jpg|jpeg|gif|webp)|\.alt\.txt)$/.test(
    normalized,
  );
}

/**
 * Whether `file` is a page or layout module, by its whole name. A stylesheet named after its page
 * (`page.css`) and a component (`landing-page.tsx`) are not, and take their own hot updates.
 */
export function isFarmPageOrLayoutModuleFile(
  file: string,
  rendererExtensions?: readonly string[],
): boolean {
  const extension = /\/(?:page|layout)(?:\.(?:native|ios|android))?(\.[^./]+)$/.exec(file)?.[1];
  if (!extension) return false;
  return (
    extension === ".md" ||
    extension === ".mdx" ||
    resolveFarmComponentExtensions(rendererExtensions).includes(extension.toLowerCase())
  );
}

/**
 * Whether Farm should append its own client-root HMR handler to a
 * `"use client"` module.
 *
 * Re-rendering the whole root on every edit only makes sense for a renderer
 * that diffs the result against the live DOM. Rebuilding renderers such as
 * Solid would otherwise wipe the page's state for a one-character edit. They
 * ship their own HMR integration, which can only preserve component state if
 * Farm leaves the module unaccepted.
 */
export function shouldEmitFarmClientRootHmr(renderer?: FarmRenderer | false): boolean {
  return getFarmRendererCapabilities(resolveFarmRenderer(renderer)).reconcilesRerenders;
}

interface FarmHotModuleNode {
  id?: string | null;
  file: string | null;
  importers: Set<FarmHotModuleNode>;
}

/**
 * The modules of `file` in a graph. A file that a module only watches is in the graph too, without
 * an id: with `@tailwindcss/vite`, the app's stylesheet watches every source file Tailwind scans.
 */
function getLoadedModulesByFile<T extends { id?: string | null }>(
  graph: { getModulesByFile(file: string): Set<T> | undefined } | undefined,
  file: string,
): T[] {
  return [...(graph?.getModulesByFile(file) ?? [])].filter(({ id }) => id !== null);
}

/**
 * Whether an edit to `file` reaches a renderer island module that other browser code imports too.
 * An island module takes its own hot update, which renders its islands again and stops there, so
 * an importer such as a hydrating layout would keep running the old code.
 */
export function reachesSharedFarmRendererIsland(
  graph: { getModulesByFile(file: string): Set<FarmHotModuleNode> | undefined } | undefined,
  file: string,
  islandModules: ReadonlySet<string>,
): boolean {
  const queue = getLoadedModulesByFile(graph, file);
  const seen = new Set(queue);
  for (const node of queue) {
    if (node.file && islandModules.has(path.resolve(node.file))) {
      if (node.importers.size > 0) return true;
      continue;
    }
    for (const importer of node.importers) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      queue.push(importer);
    }
  }
  return false;
}

/**
 * Prefix of the id a development server module imports a Farm runtime module by when the module
 * lives outside the app root. Farm's plugin resolves it from Farm's own install.
 *
 * Vite's server environment externalizes a bare `@farm.js/core/internal/*` import, deciding once
 * per specifier, and then resolves it with Node from the importing file's directory. A workspace
 * package that does not depend on Farm cannot resolve it from there, so a client component in
 * one failed to load in `farm dev` once an app component had made the specifier external.
 */
const FARM_RUNTIME_MODULE_PREFIX = "/@farm/runtime/";

function toFarmRuntimeModuleId(specifier: string): string {
  return FARM_RUNTIME_MODULE_PREFIX + specifier;
}

/** A file of the `@farm.js/core` install this code runs from, which resolves its own exports. */
function getFarmCoreFile(): string {
  return typeof __filename === "string" ? __filename : fileURLToPath(import.meta.url);
}

/** The directory holding the modules of that install (`dist` built, `src` from source), with a `/`. */
let farmCoreModuleDirectory: string | undefined;

/**
 * Whether `id` is a module of the `@farm.js/core` install this code runs from. An app in a
 * workspace links the package, so Vite resolves its modules to a path without a `node_modules`
 * segment and transforms them as it would app source; they are a dependency's output all the same.
 */
function isFarmCoreModule(id: string): boolean {
  farmCoreModuleDirectory ??= `${toPosixPath(path.dirname(getFarmCoreFile()))}/`;
  return toPosixPath(id.split("?", 1)[0]!).startsWith(farmCoreModuleDirectory);
}

// `@/` imports an app alias must answer to stand in for Farm's own `@`: shallow and nested paths,
// with and without an extension, and a directory no app would alias by name.
const FARM_SOURCE_ALIAS_PROBES = [
  "@/x",
  "@/index.ts",
  "@/components/button",
  "@/lib/utils/format.ts",
  "@/__farm__/probe",
];

/** Whether a Vite alias `find` matches a specifier, as Vite matches it. */
function matchesViteAlias(find: string | RegExp, specifier: string): boolean {
  if (typeof find === "string") return specifier === find || specifier.startsWith(`${find}/`);
  // A global or sticky pattern carries `lastIndex` from one test to the next.
  find.lastIndex = 0;
  const matched = find.test(specifier);
  find.lastIndex = 0;
  return matched;
}

/**
 * Whether one of the app's aliases answers every `@/…` import, so Farm's `@` alias would never be
 * reached: `"@"` itself, or a pattern such as `/^@\/(.*)$/`. One that answers only some, such as
 * `/^@\/components\/ui\/(.*)$/`, narrows `@` for those paths; Farm's `@`, merged after the app's
 * aliases, still serves the rest.
 */
function hasFarmSourceAliasOverride(alias: AliasOptions | undefined): boolean {
  if (!alias) return false;
  const finds = Array.isArray(alias)
    ? alias.map((entry: { find: string | RegExp }) => entry.find)
    : Object.keys(alias);
  return finds.some((find) =>
    FARM_SOURCE_ALIAS_PROBES.every((probe) => matchesViteAlias(find, probe)),
  );
}

/** @internal What the Farm dev server's owner handles for Farm's Vite plugin. */
export interface FarmDevServerHooks {
  programmaticRoutes?: ProgrammaticRouteCache;
  /**
   * A Farm config file (`farm.config.*` or a layer's config) changed. Without it, Farm logs that
   * the dev server needs a restart.
   */
  onConfigChange?: (file: string) => void;
  /**
   * Farm.js found the app's pages, API routes and middleware. The caller runs `report` once the
   * plugins' `setup()` has run, so the router hooks receive its state as they do in `farm build`.
   * Without this hook the routes are reported right away.
   */
  onRoutesDiscovered?: (report: () => Promise<void>) => void;
}

export function farmPlugin(
  options: FarmVitePluginOptions = {},
  initialPluginManager?: PluginManager,
  deferredSetup?: FarmDeferredDevSetup,
  devServer: FarmDevServerHooks = {},
): Plugin {
  const rendererDisabled = isFarmRendererDisabled(options.renderer);
  const imageImports = farmImageImportsPlugin();
  const fontImports = farmFontImportsPlugin({
    root: options.root,
    basePath: options.basePath,
    publicDir: options.publicDir,
    // A production build never starts the app, so it reads the directories from these options.
    isLayoutModule: (id) =>
      isFarmLayoutModule(id, getFarmAppDirectories(farmApp?.getConfig() ?? options)),
  });
  let farmApp: FarmApp;
  // Files Farm writes under its output directory (client references, caches), as a POSIX path.
  const isFarmGeneratedOutput = (file: string): boolean => {
    const root = farmApp?.getConfig().root ?? options.root;
    if (!root) return file.includes("/.farm/");
    const output = toPosixPath(path.resolve(root, options.distDir || ".farm"));
    return file === output || file.startsWith(`${output}/`);
  };
  // Farm's persisted caches (`<distDir>/cache`), which no module imports.
  const isFarmCacheFile = (file: string): boolean => {
    const root = farmApp?.getConfig().root ?? options.root;
    if (!root) return file.includes("/.farm/cache/");
    const cache = toPosixPath(path.resolve(root, options.distDir || ".farm", "cache"));
    return file.startsWith(`${cache}/`);
  };
  let serverFnTransformActive = false;
  // The modules a page render evaluates on the server: route modules and the MDX components.
  const getFarmRenderedServerModules = (): Set<string> => {
    const routeManager = farmApp?.getRouteManager();
    if (!routeManager) return new Set();
    const files = new Set<string>();
    for (const entries of [
      routeManager.getRoutes(),
      routeManager.getLayouts(),
      routeManager.getLoadings(),
      routeManager.getErrors(),
      routeManager.getRouteSlots(),
    ]) {
      for (const entry of entries.values()) files.add(entry.modulePath);
    }
    const config = farmApp.getConfig();
    const mdxComponents = resolveFarmMdxComponentsModulePath(
      resolveMdxConfig(config.mdx),
      config.root,
    );
    if (mdxComponents) files.add(mdxComponents);
    return files;
  };
  // Islands mode, and every renderer other than React, run server functions on islx's actions:
  // no @farm.js/plugin/rsc needed.
  const islxActionsMode = () =>
    resolveFarmIslxActionsMode((farmApp?.getConfig() ?? options) as FarmVitePluginOptions);
  /** The client's modules with `"use server"` code and no engine to run it, and what to say. */
  const clientUseServerModules = new Map<string, { message: string; inline: boolean }>();
  const islandsServerFns = () =>
    farmBrowserServerFnsEnabled((farmApp?.getConfig() ?? options) as FarmVitePluginOptions);
  let reactRefreshActive = false;
  let server: ViteDevServer;
  // Where configureServer registers Farm's middleware: Vite's stack, or the stacks a deferred
  // setup's gates run once it finishes.
  let deferredGates:
    | {
        pre: ReturnType<typeof createFarmDeferredMiddleware>;
        post: ReturnType<typeof createFarmDeferredMiddleware>;
      }
    | undefined;
  // While a deferred setup runs, browser-side load and transform calls wait for it: the routes,
  // config and plans they read are still being built (Vite's dependency scan, for one, would
  // otherwise cache a plan made mid-discovery). Calls the setup makes itself run in
  // `farmSetupContext` and never wait. resolveId never waits: Vite resolves the client entries
  // before it listens, and resolving reads none of that state.
  let pendingClientSetup: Promise<void> | null = null;
  const farmSetupContext = new AsyncLocalStorage<true>();
  let apiRouteManager: APIRouteManager;
  let createFarmDevServerDispatch!: typeof FarmDevServerDispatchFactory;
  let openAPIManager: OpenAPIManager | null = null;
  let middlewareManager: MiddlewareManager;
  let refreshRouteDiscovery: ((reason: string) => Promise<void>) | null = null;
  // Creates the docs runtime again when `file` is the docs config module or one it imports.
  let refreshFarmDocsConfig: ((file: string) => boolean) | null = null;
  let reloadFarmDocsContent: ((file: string) => void) | null = null;
  // Creates a docs adapter's runtime again. It keeps the docs config module and the app's
  // stylesheets it was created with.
  let recreateFarmDocsAdapterRuntime: (() => void) | null = null;
  // Finds the workflow modules again when `file` is in a workflow directory, or one imports it.
  let refreshFarmWorkflows:
    | ((file: string, event: "add" | "change" | "unlink") => Promise<void> | null)
    | null = null;
  const pendingRouteReloads = new Set<Set<string>>();
  let workflowHandler: ((request: Request) => Promise<Response | null>) | null = null;
  let isBuild = false;
  let buildClientReachableModules:
    | { srcDir: string; projectRoot: string; modules: Set<string> }
    | undefined;
  // Whether this dev server turned Vite's `server.cors` off (see the `config` hook).
  let farmOwnsDevCors = false;
  // MCP servers the docs runtime lists in the AI catalog, removed when the dev server closes.
  const docsMCPServerDisposers = new Set<() => void>();
  let devtoolsTraffic: ReturnType<typeof startFarmDevtoolsTraffic> | undefined;
  // Ends each dev server's type generation. A Vite restart can run this plugin for the next server
  // before it closes the last one, so each server's config finds its own.
  const typeArtifactStops = new WeakMap<ResolvedConfig, () => Promise<unknown>>();
  const releaseDocsMCPServers = () => {
    for (const dispose of docsMCPServerDisposers) dispose();
    docsMCPServerDisposers.clear();
  };
  const logUpdate = (tag: "PAGE" | "API" | "MIDDLEWARE" | "TYPE", message: string) => {
    const pc = createCliColors();
    const log = [
      pc.dim("[") + pc.bold(pc.blue("FARM")) + pc.dim("]"),
      pc.dim("[") + pc.bold(pc.cyan(tag)) + pc.dim("]"),
      pc.dim("[") + pc.bold(pc.yellow("UPDATE")) + pc.dim("]"),
      pc.gray(message),
    ].join(" ");
    console.log(log);
  };

  const getProgrammaticClientRoutes = () =>
    options.programmaticClientRoutes ?? farmApp?.getRouteManager().getProgrammaticClientRoutes();

  // A build creates this plugin inside its package inspection scope, which its hooks run outside.
  const inBuildPackageCache = bindPackageClientBoundaryCache();
  const inspectPackages = <T>(operation: () => T): T => {
    const routeManager = farmApp?.getRouteManager();
    return inBuildPackageCache(() =>
      routeManager ? routeManager.inspectPackages(operation) : operation(),
    );
  };

  // A workspace package's source or a linked package: Node resolution from there may not reach
  // the app's dependencies.
  const isOutsideAppRoot = (file: string) => {
    const root = farmApp?.getConfig().root || server?.config.root || options.root;
    if (!root) return false;
    const relative = path.relative(root, file.split("?", 1)[0]!);
    return relative.startsWith("..") || path.isAbsolute(relative);
  };

  const plugin: Plugin = {
    name: "farm",
    api: {
      getProgrammaticClientRoutes,
      inspectPackages,
    } satisfies FarmProgrammaticRoutesPluginApi & FarmPackageInspectionPluginApi,

    config(userConfig, configEnv) {
      isBuild = configEnv.command === "build";
      // In development every load also waits for the setup that `startDevServer` defers.
      plugin.load = isBuild ? { filter: { id: FARM_LOADED_ID }, handler: load } : load;
      // `@/` resolves to the source directory in development as it does in production
      // builds. An app alias that answers every `@/` import replaces it.
      const farmAliases = {
        ...getFarmLayerAliases(options.layers),
        ...(hasFarmSourceAliasOverride(userConfig.resolve?.alias)
          ? {}
          : createFarmSourceAlias(options.root || process.cwd(), options.srcDir)),
      };
      // Vite puts the aliases a plugin's config hook returns ahead of the app's, and uses the
      // first that matches, so an app alias for `@/components/ui/*` lost to Farm's `@` in
      // development while production builds, which merge the app's first, honored it. Merge
      // Farm's after the app's here too.
      if (Object.keys(farmAliases).length > 0) {
        userConfig.resolve ??= {};
        userConfig.resolve.alias = mergeFarmViteAlias(farmAliases, userConfig.resolve.alias);
      }
      const layerRoots = (options.layers ?? []).map((layer) => layer.root);
      // Vite's CORS middleware runs ahead of every plugin's and ends each OPTIONS request with a
      // 204, so route OPTIONS exports, app middleware, and routeRules CORS never saw one, and app
      // responses carried CORS headers production does not send. Farm turns it off and applies
      // Vite's default policy only to the requests it hands to Vite. An app's server.cors wins.
      farmOwnsDevCors = !isBuild && userConfig.server?.cors === undefined;
      return {
        // Honor Farm's publicDir so the dev server serves the same static
        // directory the production client build emits.
        ...(options.publicDir ? { publicDir: options.publicDir } : {}),
        define: getEnvDefines(options, configEnv),
        // Keep development module ownership explicit; the RSC plugin adds its
        // environment only when enabled. Production environment setup is unchanged.
        ...(!isBuild
          ? { environments: { client: {}, ssr: getFarmSsrDevEnvironmentOptions(userConfig) } }
          : {}),
        server: {
          ...(farmOwnsDevCors ? { cors: false } : {}),
          fs: {
            ...(layerRoots.length
              ? { allow: [path.resolve(options.root || process.cwd()), ...layerRoots] }
              : {}),
            deny: getFarmDevFsDeny(userConfig.server?.fs?.deny, options),
          },
        },
      };
    },

    configEnvironment(name, environmentConfig, env) {
      // Vite's default server module runner turns on Node's source map support for the whole
      // process, which then parses the source map of every module Node or the runner loads. The
      // prepareStackTrace interceptor maps the same app frames when a stack is read. An
      // environment a plugin creates keeps its own runner.
      if (
        env.command !== "serve" ||
        (name !== "ssr" && name !== "rsc") ||
        environmentConfig.dev?.createEnvironment
      ) {
        return;
      }
      return {
        dev: {
          createEnvironment: (environmentName, config) =>
            createRunnableDevEnvironment(environmentName, config, {
              runnerOptions: { sourcemapInterceptor: "prepareStackTrace" },
            }),
        },
      };
    },

    async configResolved(config) {
      buildClientReachableModules = undefined;
      if (typeof fontImports.configResolved === "function") {
        await fontImports.configResolved.call(this, config);
      }
      serverFnTransformActive = config.plugins.some(
        (plugin) => plugin.name === SERVER_FN_TRANSFORM_PLUGIN,
      );
      reactRefreshActive = isFarmReactRefreshActive(config);
      if (
        options.experimental?.serverActions === true &&
        !serverFnTransformActive &&
        !islandsServerFns()
      ) {
        logger.warn(
          "experimental.serverActions has no effect without @farm.js/plugin/rsc in the Vite " +
            "plugins. Server functions stay server-only, and importing one from client code " +
            "is a build error.",
        );
      }
      // Defer Farm application initialization until Vite server is available.
    },

    async configureServer(viteServer) {
      silenceFarmSsrPreTransformErrors(viteServer);
      // At the front of the stack, so a tunnelled request is checked before any plugin's
      // middleware, Farm's routes, and Vite's file serving.
      viteServer.middlewares.stack.unshift({
        route: "",
        handle: createFarmDevPreviewGuard(viteServer, {
          getSourceRoots: () => getFarmSourceRoots(farmApp?.getConfig() ?? options),
        }),
      });
      if (typeof fontImports.configureServer === "function") {
        await fontImports.configureServer.call(this, viteServer);
      }
      server = viteServer;
      const farmMiddlewares: FarmDevMiddlewareTarget =
        deferredGates?.pre.target ?? viteServer.middlewares;
      const farmPostMiddlewares: FarmDevMiddlewareTarget =
        deferredGates?.post.target ?? viteServer.middlewares;

      // Store the plugin manager passed during creation
      const pm = initialPluginManager;
      const configRoutePlugins = new Set(
        pm
          ?.getPlugins()
          .filter(isFarmConfigRoutePlugin)
          .map((plugin) => plugin.name),
      );
      const configRedirectMatchers = (pm?.getPlugins() ?? []).flatMap((plugin) => {
        const matcher = getConfigRedirectMatcher(plugin);
        return matcher ? [matcher] : [];
      });
      const emitPluginError = async (
        phase: string,
        error: unknown,
        meta?: Record<string, unknown>,
      ) => {
        if (!pm) return;
        try {
          await pm.runHookParallel("onError", { phase, error, meta });
        } catch {
          // Ignore plugin error reporter failures
        }
      };

      const { FarmApp } = await import("./app");
      farmApp = new FarmApp(
        {
          ...options,
          root: resolveDevelopmentRoot(options.root, server.config.root),
        },
        server,
      );
      // Reuse the package inspections a build or an earlier dev start saved; startup's plan and
      // each replan after a source edit then read only packages that changed.
      farmApp
        .getRouteManager()
        .usePackageClientBoundaryCacheFile(
          resolvePackageClientBoundaryCacheFile(
            farmApp.getConfig().root,
            options.distDir || ".farm",
          ),
        );
      farmApp
        .getRouteManager()
        .useHydrationPlanCacheFile(
          resolveRouteHydrationPlanCacheFile(farmApp.getConfig().root, options.distDir || ".farm"),
        );
      useFarmClientOnlyScanCacheFile(
        resolveFarmClientOnlyScanCacheFile(farmApp.getConfig().root, options.distDir || ".farm"),
        true,
        farmApp.getConfig().root,
      );
      // A replan after an edit reuses the plans of route modules that read no edited file.
      farmApp.getRouteManager().trackSourceChanges();

      if (deferredGates) {
        const httpServer = viteServer.httpServer;
        if (httpServer && !httpServer.listening) {
          // Let createServer() resolve and startDevServer() bind the listening port before
          // synchronous route discovery and hydration planning run on the event loop.
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              httpServer.off("listening", done);
              httpServer.off("close", done);
              httpServer.off("error", done);
              resolve();
            };
            const timer = setTimeout(done, 1000);
            timer.unref?.();
            httpServer.once("listening", done);
            httpServer.once("close", done);
            httpServer.once("error", done);
          });
        } else {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }

      await farmApp.initialize();

      const farmConfig = farmApp.getConfig();
      devtoolsTraffic?.dispose();
      const traffic = farmConfig.devtools.enabled ? startFarmDevtoolsTraffic() : undefined;
      devtoolsTraffic = traffic;
      let farmAppPackages: Record<string, string> | undefined;
      // agent.noindexPreviews marks every dev response, Vite's own included, when
      // the environment says this is a preview (`FARM_PREVIEW=1 farm dev`).
      if (farmConfig.agent?.noindexPreviews) {
        farmMiddlewares.use((_req, res, next) => {
          if (isFarmPreviewDeploymentEnvironment(process.env)) {
            res.setHeader("X-Robots-Tag", FARM_PREVIEW_ROBOTS_TAG);
          }
          next();
        });
      }
      const apiServerBasePath = resolveFarmAPIServerBasePath(farmConfig.api);
      // Every fixed path a built-in endpoint below may answer. A path is only labeled when
      // its endpoint answered, so listing one this config never serves costs nothing.
      const devBuiltInRoutePaths = new Set(
        listFarmBuiltInRoutePaths({
          agent: {
            apiCatalog: true,
            mcp: true,
            llmsTxt: { enabled: true, full: true },
            sitemap: { enabled: true },
            crawlers: { enabled: true },
          },
          openapi: options.openapi,
        }),
      );
      const serverConfig = resolveFarmServerConfig(farmConfig.server);
      // Development SSR loads an installed @farm.js/core untransformed, so the
      // defines never reach it. Publish the same values as globals: server-rendered
      // image URLs match the client and the handler, and API clients call api.baseURL.
      Object.assign(globalThis, {
        __FARM_IMAGE_CONFIG__: getPublicFarmImageConfig(farmConfig.images),
        __FARM_API_BASE_URL__: getFarmAPIBaseURLDefine(farmConfig),
      });
      let imageHandler: FarmImageHandler | null = null;
      if (farmConfig.images.provider !== "none") {
        const { createNodeImageFetcher, createNodeImageUrlValidator, createSharpImageTransformer } =
          await import("./image-sharp");
        imageHandler = createFarmImageHandler(farmConfig.images, {
          transform: createSharpImageTransformer(),
          fetchRemote: createNodeImageFetcher(farmConfig.images),
          validateRemoteUrl: createNodeImageUrlValidator(farmConfig.images),
          // Vite owns this address. Unlike request.url, it cannot be replaced by
          // a caller-controlled Host header.
          trustedLocalOrigin: () => server.resolvedUrls?.local[0],
          onError(error) {
            logger.error(
              `Image optimization failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          },
        });
      }
      const sourceRoots = getFarmSourceRoots(farmConfig);
      // Vite watches the app root, which holds the project's srcDir and any layer inside it. A
      // layer elsewhere needs its own watch, and its config sits at its root, beside its srcDir.
      // Watch the root, not the config path: chokidar skips a path that does not exist yet, and a
      // layer that starts without a config can gain one.
      watchPathsOutsideRoot(server, server.config.root, [
        ...sourceRoots.map((source) => path.join(source.root, source.srcDir)),
        ...farmConfig.layers.map((layer) => layer.root),
      ]);
      if (farmConfig.i18n.enabled) {
        server.watcher.add(
          farmConfig.i18n.locales.map((locale) =>
            resolveFarmI18nMessagePath(farmConfig.i18n, locale),
          ),
        );
      }
      const workflowConfig = farmConfig.workflows;
      const farmDocsDevRuntime = farmConfig.docs.enabled ? await loadFarmDocsDevRuntime() : null;
      const getExtraRouteTypes = () => [
        ...(options.openapi?.enabled && options.openapi.route ? [options.openapi.route] : []),
        ...(farmDocsDevRuntime?.getFarmDocsRouteTypeEntries(farmConfig.docs) ?? []),
      ];
      const appDirSlugs = sourceRoots.map((source) =>
        path.join(source.root, source.srcDir, "app").replace(/\\/g, "/"),
      );
      const polyroute = hasPolyroutePlugin(server.config.plugins);
      // A Vite restart can reuse the plugin options. Each watcher owns its own entries.
      const programmaticRoutes: ProgrammaticRouteCache = new Map(devServer.programmaticRoutes);
      devServer.programmaticRoutes?.clear();
      const generateTypeArtifacts = async (
        reason: string,
        selection: TypeArtifactSelection = ALL_TYPE_ARTIFACTS,
        log = false,
      ) => {
        try {
          const { generateFarmTypeArtifacts } = await import("./type-artifacts");
          const result = await generateFarmTypeArtifacts({
            root: farmConfig.root,
            srcDir: farmConfig.srcDir,
            layers: farmConfig.layers,
            storage: farmConfig.storage,
            plugins: farmConfig.plugins,
            extraRoutes: getExtraRouteTypes(),
            suppressLintOnLink: farmConfig.suppressLintOnLink,
            componentExtensions: farmConfig.renderer.componentExtensions,
            renderer: farmConfig.renderer,
            i18nConfig: farmConfig.i18n,
            polyroute,
            programmaticRoutes,
            ...selection,
          });
          if (log) {
            const refreshed = [
              selection.routes !== false && "route",
              selection.api !== false && "API",
              selection.env !== false && "env",
              selection.images !== false && "image",
              selection.i18n !== false && farmConfig.i18n.enabled && "i18n",
            ].filter(Boolean);
            logUpdate(
              "TYPE",
              `${reason} - refreshed ${refreshed.join(", ")} types${
                selection.api !== false
                  ? ` (${result.apiRoutes.length} API route${result.apiRoutes.length === 1 ? "" : "s"})`
                  : ""
              }`,
            );
          }
          if (openAPIManager) {
            await openAPIManager.invalidateCache();
          }
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          logger.warn(`Route type generation failed (farm.d.ts may be stale): ${message}`);
          if (pm) {
            await emitPluginError("type-artifact-generation", e, { reason });
          }
        }
      };
      await generateTypeArtifacts("startup");

      const srcDirSlugs = sourceRoots.map((source) =>
        path.join(source.root, source.srcDir).replace(/\\/g, "/"),
      );
      const layerConfigFiles = new Set(
        farmConfig.layers
          .map((layer) => layer.configFile?.replace(/\\/g, "/"))
          .filter((file): file is string => Boolean(file)),
      );
      // Every file the route type generator reads: page, layout, loading and error modules.
      const routeModuleExtensions = new Set([
        ...resolveFarmComponentExtensions(farmConfig.renderer.componentExtensions),
        ".md",
        ".mdx",
      ]);
      const isRouteModuleFile = (file: string) => {
        const normalized = file.replace(/\\/g, "/");
        const match = /\/(?:page|layout|loading|error)(\.[^./]+)$/.exec(normalized);
        return (
          appDirSlugs.some((appDir) => normalized.startsWith(`${appDir}/`)) &&
          !!match &&
          routeModuleExtensions.has(match[1].toLowerCase())
        );
      };
      const isApiRouteFile = (file: string) => {
        const normalized = file.replace(/\\/g, "/");
        return (
          appDirSlugs.some((appDir) => normalized.startsWith(`${appDir}/api/`)) &&
          isFarmAPIRouteFileName(path.posix.basename(normalized), polyroute)
        );
      };
      // A Rust, Go, Python, or Blood route's `route.d.<ext>.ts` types it in the API client.
      const isApiRouteDeclarationFile = (file: string) => {
        const normalized = file.replace(/\\/g, "/");
        return (
          polyroute &&
          appDirSlugs.some((appDir) => normalized.startsWith(`${appDir}/api/`)) &&
          isPolyrouteRouteDeclarationFileName(path.posix.basename(normalized))
        );
      };
      const isProgrammaticRouteFile = (file: string) => {
        const normalized = file.replace(/\\/g, "/");
        return (
          srcDirSlugs.some((srcDir) => normalized.startsWith(`${srcDir}/`)) &&
          isProgrammaticRoutesFileName(normalized)
        );
      };
      const isProgrammaticRouteSourceFile = (file: string) => {
        const normalized = file.replace(/\\/g, "/");
        return srcDirSlugs.some((srcDir) =>
          isPotentialProgrammaticRouteSourceFile(normalized, srcDir),
        );
      };
      const isAppRuntimeFile = (file: string) =>
        isFarmAppRuntimeFile(file, appDirSlugs, routeModuleExtensions);
      // A file under a renderer's route directory (its `routes()`) can be a route whatever its name.
      const isRendererRouteFile = (file: string) =>
        routeModuleExtensions.has(path.extname(file).toLowerCase()) &&
        farmApp?.getRouteManager().isRendererRouteFile(file) === true;
      const isStaticMetadataImageFile = (file: string) =>
        /\/(?:opengraph-image|twitter-image)(?:\.(?:png|jpg|jpeg|gif|webp)|\.alt\.txt)$/.test(
          file.replace(/\\/g, "/"),
        );
      const isI18nCatalogFile = (file: string) => isFarmI18nCatalogFile(farmConfig.i18n, file);
      let typeArtifactGenScheduled: ReturnType<typeof setTimeout> | null = null;
      let typeArtifactGenStopped = false;
      const typeArtifactGens = new Set<Promise<void>>();
      // A generation that outlives its server would write its config's types over the next
      // server's, or into a directory the caller has removed.
      typeArtifactStops.set(server.config, () => {
        typeArtifactGenStopped = true;
        if (typeArtifactGenScheduled) clearTimeout(typeArtifactGenScheduled);
        return Promise.all(typeArtifactGens);
      });
      let pendingTypeArtifacts = createEmptyTypeArtifactSelection();
      let pendingTypeArtifactReason = "";
      let queuedRouteFiles: Set<string> | undefined;
      const scheduleTypeArtifactGen = (
        file: string,
        event: string,
        selection: TypeArtifactSelection,
      ) => {
        if (typeArtifactGenStopped) return;
        const normalizedFile = toPosixPath(file);
        for (const [artifact, enabled] of Object.entries(selection)) {
          if (enabled) {
            pendingTypeArtifacts[artifact as keyof TypeArtifactSelection] = true;
          }
        }
        pendingTypeArtifactReason ||= `${event} ${normalizedFile.split("/app/")[1] || normalizedFile}`;
        if (typeArtifactGenScheduled) return;
        typeArtifactGenScheduled = setTimeout(() => {
          typeArtifactGenScheduled = null;
          const artifacts = pendingTypeArtifacts;
          const reason = pendingTypeArtifactReason;
          pendingTypeArtifacts = createEmptyTypeArtifactSelection();
          pendingTypeArtifactReason = "";
          const generation = generateTypeArtifacts(reason, artifacts, true)
            .catch(() => {})
            .finally(() => typeArtifactGens.delete(generation));
          typeArtifactGens.add(generation);
        }, 100);
      };
      ["add", "change", "unlink"].forEach((ev) => {
        server.watcher.on(ev as "add", (file: string) => {
          if (ev === "add") {
            invalidateFailedFarmDevModules(server);
          }
          const normalizedFile = file.replace(/\\/g, "/");
          // Invalidate even same-size saves on coarse clocks. Losing the last page in a helper
          // also changes the declarations, though the edited file no longer matches the scanner.
          const key = path.resolve(file);
          const hadPages = programmaticRoutes.get(key)?.paths.length;
          programmaticRoutes.delete(key);
          // Match by name under every layer root too: a layer that had no
          // config at startup has nothing in `layerConfigFiles` to match.
          const configChanged =
            isFarmConfigFile(file, farmConfig.root) ||
            layerConfigFiles.has(normalizedFile) ||
            farmConfig.layers.some((layer) => isFarmConfigFile(file, layer.root));
          if (configChanged) {
            programmaticRoutes.clear();
            // Farm resolves its config once when the dev server is created (#3324), so an edit
            // applies only to a new server. `startDevServer` creates one when it owns the
            // restart; the new server regenerates the type artifacts as it starts.
            const displayPath = path.posix.relative(toPosixPath(farmConfig.root), normalizedFile);
            if (devServer.onConfigChange) {
              devServer.onConfigChange(displayPath);
              return;
            }
            logger.warn(`${displayPath} changed. Restart the dev server to apply the change.`);
          }
          // Vite restarts for an edit to the vite.config it loaded. An app that started without one
          // gives it nothing to watch, so restart the same way when one is saved in the root.
          if (
            ev !== "unlink" &&
            !server.config.configFile &&
            server.config.inlineConfig.configFile !== false &&
            VITE_CONFIG_FILENAMES.has(path.basename(file)) &&
            path.resolve(path.dirname(file)) === path.resolve(server.config.root)
          ) {
            logger.info(`${path.basename(file)} changed. Restarting the dev server...`);
            server.restart().catch((error: unknown) => {
              logger.error(
                `The dev server did not restart for ${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}`,
              );
            });
            return;
          }
          // An edit reaches the workflows through handleHotUpdate, after Vite has the new source.
          if (ev !== "change") void refreshFarmWorkflows?.(file, ev as "add" | "unlink");
          const programmaticRouteChanged =
            isProgrammaticRouteFile(file) ||
            (isProgrammaticRouteSourceFile(file) &&
              (ev === "unlink" || !!hadPages || fileContainsProgrammaticPageRoute(file)));
          const typeArtifacts: TypeArtifactSelection = configChanged
            ? ALL_TYPE_ARTIFACTS
            : {
                routes:
                  (ev !== "change" && (isRouteModuleFile(file) || isRendererRouteFile(file))) ||
                  programmaticRouteChanged,
                api:
                  isApiRouteFile(file) ||
                  isApiRouteDeclarationFile(file) ||
                  programmaticRouteChanged,
                env: false,
                images: false,
                i18n: isI18nCatalogFile(file),
              };
          if (Object.values(typeArtifacts).some(Boolean)) {
            scheduleTypeArtifactGen(file, ev, typeArtifacts);
          }
          if (isI18nCatalogFile(file)) {
            farmApp
              ?.getI18nRuntime()
              .reload()
              .then(() => server.ws.send({ type: "full-reload", path: "*" }))
              .catch((error) => logger.warn(`i18n catalog reload failed: ${error.message}`));
          }
          // The client entry imports src/client.* only if the file exists when the entry loads.
          if (
            ev !== "change" &&
            isFarmAppClientEntryFile(file, farmConfig.root, farmConfig.srcDir || "src")
          ) {
            for (const clientId of ["/@farm/client", "/@farm/client.js"]) {
              const clientModule = server.moduleGraph.getModuleById(clientId);
              if (clientModule) server.moduleGraph.invalidateModule(clientModule);
            }
            server.ws.send({ type: "full-reload", path: "*" });
          }
          // Each page links the app's globals.css only while it exists, and no module imports it:
          // an open page gets a created one only by loading again.
          if (
            ev !== "change" &&
            path.resolve(file) ===
              getFarmAppGlobalStylesheetFile(farmConfig.root, farmConfig.srcDir || "src")
          ) {
            recreateFarmDocsAdapterRuntime?.();
            server.ws.send({ type: "full-reload", path: "*" });
          }
          const isRouteRefreshEvent =
            (ev !== "change" || isStaticMetadataImageFile(file)) &&
            (isAppRuntimeFile(file) ||
              (polyroute && isApiRouteFile(file)) ||
              isRendererRouteFile(file) ||
              isProgrammaticRouteFile(file) ||
              (isProgrammaticRouteSourceFile(file) &&
                (ev === "unlink" || fileContainsProgrammaticPageRoute(file))));
          if (isRouteRefreshEvent) {
            if (!queuedRouteFiles) {
              const files = new Set<string>();
              queuedRouteFiles = files;
              pendingRouteReloads.add(files);
              setTimeout(async () => {
                queuedRouteFiles = undefined;
                try {
                  await Promise.all([
                    refreshRouteDiscovery?.(`${ev} ${file}`),
                    [...files].some((path) => path.includes("middleware."))
                      ? middlewareManager?.reload()
                      : undefined,
                  ]);
                  if (pendingRouteReloads.size === 1)
                    server.ws.send({ type: "full-reload", path: "*" });
                } catch (error) {
                  logger.warn(
                    `Route refresh failed: ${error instanceof Error ? error.message : String(error)}`,
                  );
                } finally {
                  pendingRouteReloads.delete(files);
                }
              }, 50);
            }
            queuedRouteFiles.add(normalizedFile);
          }
        });
      });

      // Initialize API route manager
      const appDirs = getFarmAppDirectories(farmConfig);
      const routeManager = farmApp.getRouteManager();

      const [
        { createFarmDevServerDispatch: loadDevServerDispatch },
        { APIRouteManager },
        { MiddlewareManager },
      ] = await Promise.all([
        import("./api/dev-dispatch"),
        import("./api/route-manager"),
        import("./middleware/manager"),
      ]);
      createFarmDevServerDispatch = loadDevServerDispatch;
      const dispatchToDevServer = createFarmDevServerDispatch(server);
      if (options.mobileClient) {
        // Server functions that native screens call load where API routes load theirs.
        const { FARM_DEV_SERVER_MODULE_LOADER } = await import("./mobile/native-server-fns");
        const load = (file: string) => loadFarmDevModule(server, file);
        (globalThis as Record<symbol, unknown>)[FARM_DEV_SERVER_MODULE_LOADER] = load;
        server.httpServer?.once("close", () => {
          const globals = globalThis as Record<symbol, unknown>;
          if (globals[FARM_DEV_SERVER_MODULE_LOADER] === load) {
            delete globals[FARM_DEV_SERVER_MODULE_LOADER];
          }
        });
      }
      apiRouteManager = new APIRouteManager(appDirs, server, {
        plugins: farmConfig.plugins,
        i18n: farmApp.getI18nRuntime(),
        bodySizeLimit: serverConfig.bodySizeLimit,
        basePath: apiServerBasePath,
        // A plugin calling an app endpoint (an MCP tool, say) goes back through this server,
        // so the endpoint's middleware and integration guards run for it, as in production.
        dispatch: (request) => {
          const url = new URL(request.url);
          url.pathname = applyFarmBasePath(url.pathname, farmConfig.basePath);
          return dispatchToDevServer(new Request(url, request));
        },
      });
      let endpointShadows: Set<string> | undefined;
      const discoverAPIRoutes = async () => {
        await apiRouteManager.discoverRoutes();
        if (pm) {
          endpointShadows = warnOnRuntimeEndpointShadows(
            pm.getPlugins(),
            farmConfig,
            routeManager,
            apiRouteManager,
            endpointShadows,
          );
        }
      };
      await discoverAPIRoutes();
      // The default MCP server steps aside for an app API route at /api/mcp.
      farmApp
        .getServerRenderer()
        .setAPIRouteLookup((routePath) => apiRouteManager.getRoutes().has(routePath));
      let discoveredWorkflows: FarmDiscoveredWorkflow[] = [];
      const workflowDirs = workflowConfig.dirs.map((dir) =>
        path.isAbsolute(dir) ? dir : path.join(farmConfig.root, dir),
      );
      const discoverDevWorkflows = async () => {
        if (!workflowDirs.some((dir) => fs.existsSync(dir))) {
          discoveredWorkflows = [];
          workflowHandler = null;
          return;
        }
        const { createFarmWorkflowRequestHandler, discoverFarmWorkflows } =
          await loadFarmWorkflowsDevRuntime();
        const workflows = await discoverFarmWorkflows(
          { ...farmConfig, workflows: workflowConfig },
          {
            loadModule: async (filePath) =>
              loadFarmDevModule(server, filePath) as Promise<Record<string, any>>,
          },
        );
        discoveredWorkflows = workflows;
        workflowHandler =
          workflows.length > 0
            ? createFarmWorkflowRequestHandler({
                workflows,
                config: workflowConfig,
                loadModule: async (workflow: FarmDiscoveredWorkflow) =>
                  loadFarmDevModule(server, workflow.filePath) as Promise<Record<string, any>>,
                server: farmConfig.server,
              })
            : null;
      };
      if (workflowConfig.enabled) {
        await discoverDevWorkflows();
        if (discoveredWorkflows.length > 0) {
          logger.success(`✅ Discovered ${discoveredWorkflows.length} Farm workflow task(s)`);
        }
        const isInWorkflowDir = (file: string) =>
          workflowDirs.some((dir) => {
            const relative = path.relative(dir, file);
            return (
              relative !== "" && !path.isAbsolute(relative) && !/^\.\.(?:[/\\]|$)/.test(relative)
            );
          });
        // Discovery loads every module in the workflow directories, so a queued run reads all
        // the edits made before it starts. A failed run keeps the workflows found before it.
        let workflowRefresh = Promise.resolve();
        let workflowRefreshQueued = false;
        refreshFarmWorkflows = (file, event) => {
          const inWorkflowDir = isInWorkflowDir(file);
          if (event === "change") {
            const targets = new Set(discoveredWorkflows.map((workflow) => workflow.filePath));
            if (inWorkflowDir) targets.add(file);
            if (invalidateFarmDevDependents(server, file, targets).length === 0 && !inWorkflowDir) {
              return null;
            }
          } else if (!inWorkflowDir) {
            return null;
          }
          if (workflowRefreshQueued) return workflowRefresh;
          workflowRefreshQueued = true;
          workflowRefresh = workflowRefresh.then(async () => {
            workflowRefreshQueued = false;
            try {
              await discoverDevWorkflows();
            } catch (error) {
              logger.warn(
                `Workflow discovery failed after ${event} ${path.relative(farmConfig.root, file)}, so the previous workflows stay: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          });
          return workflowRefresh;
        };
      }

      middlewareManager = new MiddlewareManager(
        appDirs,
        server,
        farmConfig.middleware,
        farmConfig.i18n,
        farmConfig.server,
        apiServerBasePath,
      );
      await middlewareManager.discover();
      // sitemap.xml, llms.txt and the default MCP server leave pages middleware guards out.
      farmApp
        .getServerRenderer()
        // Config middleware is matched from the config itself; these are the files.
        .setMiddlewareRouteLookup(() =>
          middlewareManager.getMiddlewares().filter((entry) => entry.source !== "config"),
        );
      if (pm) {
        const discoveredMiddleware = middlewareManager;
        const reportRoutes = async () => {
          await emitPageRouteDiscovery(pm, routeManager);
          await emitAPIRouteDiscovery(pm, apiRouteManager);
          for (const middleware of discoveredMiddleware.getMiddlewares()) {
            await pm.runHookParallel("middlewareDiscovered", {
              path: middleware.path,
              filePath: middleware.filePath,
              handlerCount: middleware.handlers.length,
            });
          }
        };
        if (devServer.onRoutesDiscovered) devServer.onRoutesDiscovered(reportRoutes);
        else await reportRoutes();
      }

      // Initialize OpenAPI manager if enabled
      if (options.openapi?.enabled) {
        const { OpenAPIManager } = await loadFarmOpenAPIDevRuntime();
        openAPIManager = new OpenAPIManager(appDirs, options.openapi, {
          mode: "development",
          apiBaseURL: typeof options.api?.baseURL === "string" ? options.api.baseURL : undefined,
          routes: () => apiRouteManager.getRoutes().values(),
          loadModule: (filePath) => apiRouteManager.loadModule(filePath),
        });
        const spec = await openAPIManager.generateSpec();
        reportOpenAPIDevGenerationResult(spec);
      }

      const readClientBoundaries = () => {
        try {
          return new Set(routeManager.getIsolatedClientBoundaryModules(farmConfig.root));
        } catch {
          // A file that does not parse: the page that renders it reports the error.
          return undefined;
        }
      };
      refreshRouteDiscovery = async (reason: string) => {
        const previousBoundaries = readClientBoundaries();
        await routeManager.discoverRoutes();
        const nextBoundaries = readClientBoundaries();
        if (previousBoundaries && nextBoundaries) {
          recompileFarmClientBoundaries(server, previousBoundaries, nextBoundaries);
        }
        await discoverAPIRoutes();
        invalidateProgrammaticClientRouteModules(server);
        const manifestModule = server.moduleGraph.getModuleById("/@farm/manifest");
        if (manifestModule) {
          server.moduleGraph.invalidateModule(manifestModule);
        }
        if (openAPIManager) {
          await openAPIManager.invalidateCache();
        }
        if (process.env.FARM_VERBOSE) {
          logger.info(`Refreshed routes: ${reason}`);
        }
      };

      const farmDocsFontAssetList = farmDocsDevRuntime
        ? resolveFarmDocsFontAssets(farmConfig.root)
        : [];
      const resolveDocsLayoutFonts = async (pathname: string) => {
        const layouts = routeManager.matchRoute(pathname).layouts;
        const layoutModules = await Promise.all(
          layouts.map((layout) => routeManager.loadLayoutModule(layout.modulePath)),
        );
        return resolveFarmLayoutFonts(layoutModules);
      };
      // A restarted server's docs runtime registers its MCP endpoint again.
      releaseDocsMCPServers();
      // Docs pages a path-specific guard covers stay out of the docs API, llms, and
      // sitemaps, as the production build decides.
      const isFarmDocsPathGuarded = (href: string) =>
        farmPathGuardCoversPage(
          {
            config: farmConfig,
            middlewareRoutes: middlewareManager
              .getMiddlewares()
              .filter((entry) => entry.source !== "config"),
          },
          href,
        );
      let farmDocsRuntimeGeneration = 0;
      const createFarmDocsAdapterHandler = () => {
        const generation = ++farmDocsRuntimeGeneration;
        return farmDocsDevRuntime!.createFarmDocsAdapterHandler(farmConfig.docs, {
          root: farmConfig.root,
          srcDir: farmConfig.srcDir,
          publicDir: server.config.publicDir,
          clientEntry: "/@farm/client.js",
          rendererServer: farmConfig.renderer.server,
          resolveLayoutFonts: resolveDocsLayoutFonts,
          fontStylesheetHref: "/@farm/fonts.css",
          globalStylesheetHref: resolveDevGlobalStylesheetHref(farmConfig.root, farmConfig.srcDir),
          loadModule: async (specifier) => {
            const resolved = await server.environments.ssr.pluginContainer.resolveId(specifier);
            if (specifier === farmConfig.docs.adapter?.server && resolved?.id) {
              // Node loads the adapter itself. Drop the `?v=` version query Vite's SSR
              // optimizer adds to a dependency's id: Node would read it as part of the path.
              const file = resolved.id.split("?", 1)[0]!;
              return import(/* @vite-ignore */ pathToFileURL(file).href);
            }
            return loadFarmDevModule(server, resolved?.id ?? specifier);
          },
          registerMCPServer: (mcpServer) => {
            // A runtime that a later edit replaced while it loaded must not list its endpoint
            // over the current runtime's.
            if (generation !== farmDocsRuntimeGeneration) return () => {};
            const dispose = registerFarmMCPServer(mcpServer);
            docsMCPServerDisposers.add(dispose);
            return () => {
              docsMCPServerDisposers.delete(dispose);
              dispose();
            };
          },
          isPathGuarded: isFarmDocsPathGuarded,
        });
      };
      // The adapter's runtime keeps the docs config module it was created with. When that module
      // or one it imports (the sidebar's list, say) changes, handleHotUpdate creates it again.
      let farmDocsAdapterHandler = farmDocsDevRuntime?.hasFarmDocsRuntimeAdapter(farmConfig.docs)
        ? createFarmDocsAdapterHandler()
        : undefined;
      if (farmDocsAdapterHandler) {
        await farmDocsAdapterHandler;
        recreateFarmDocsAdapterRuntime = () => {
          releaseDocsMCPServers();
          farmDocsAdapterHandler = createFarmDocsAdapterHandler();
          // A config saved mid-edit can fail to load. Nothing awaits the runtime until the next
          // docs request, which reports the error; unobserved, the rejection would end the process.
          farmDocsAdapterHandler.catch(() => {});
        };
      }
      const farmDocsConfigModule = farmDocsAdapterHandler
        ? getFarmDocsAdapterConfigModule(farmConfig.docs)
        : undefined;
      if (farmDocsConfigModule) {
        const configFile = toPosixPath(path.resolve(farmConfig.root, farmDocsConfigModule));
        refreshFarmDocsConfig = (file) => {
          if (invalidateFarmDevDependents(server, file, new Set([configFile])).length === 0) {
            return false;
          }
          recreateFarmDocsAdapterRuntime!();
          return true;
        };
      }
      const farmDocsHandler = farmDocsDevRuntime
        ? farmDocsAdapterHandler
          ? (request: Request) => farmDocsAdapterHandler!.then((handle) => handle(request))
          : farmDocsDevRuntime.createFarmDocsHandler(farmConfig.docs, {
              root: farmConfig.root,
              srcDir: farmConfig.srcDir,
              clientEntry: "/@farm/client.js",
              fontAssets: toFarmDocsPublicFontAssets(farmDocsFontAssetList),
              resolveLayoutFonts: resolveDocsLayoutFonts,
              fontStylesheetHref: "/@farm/fonts.css",
              // Read for each page: the app's globals.css can be created or deleted meanwhile.
              get globalStylesheetHref() {
                return resolveDevGlobalStylesheetHref(farmConfig.root, farmConfig.srcDir);
              },
              isPathGuarded: isFarmDocsPathGuarded,
              basePath: farmConfig.basePath,
            })
        : null;
      // Farm Infra analytics reports a docs page the renderer publishes by its path, as in
      // production (see route-label.ts). Only when analytics runs, the pages are listed on the
      // first docs request and again after a file is added or removed.
      const farmDocsListsPages = Boolean(
        farmDocsDevRuntime &&
        pm?.getPlugins().some((plugin) => plugin.name === "farm:infra-analytics"),
      );
      let farmDocsPagePaths: Promise<ReadonlySet<string> | undefined> | undefined;
      const getFarmDocsPagePaths = () => {
        if (!farmDocsDevRuntime || !farmDocsListsPages) return undefined;
        farmDocsPagePaths ??= farmDocsDevRuntime
          .listFarmDocsPagePaths(farmConfig.docs, {
            root: farmConfig.root,
            srcDir: farmConfig.srcDir,
            adapter: farmDocsDevRuntime.hasFarmDocsRuntimeAdapter(farmConfig.docs),
          })
          .then(
            (pages) => new Set(pages),
            (error) => {
              logger.warn(
                `Farm Infra analytics reports docs pages by the docs route, not each page's path: listing them failed (${error instanceof Error ? error.message : String(error)}).`,
              );
              return undefined;
            },
          );
        return farmDocsPagePaths;
      };
      if (farmDocsListsPages) {
        for (const event of ["add", "unlink"] as const) {
          server.watcher.on(event, () => {
            farmDocsPagePaths = undefined;
          });
        }
      }
      // A WebMCP tool call is reported under the route of the page it ran on, matched as a
      // request for that page is: a docs page by its docs label, else the app's page route.
      const farmInfraAnalyticsPlugin = pm
        ?.getPlugins()
        .find((plugin) => plugin.name === "farm:infra-analytics");
      if (farmInfraAnalyticsPlugin) {
        _setFarmInfraAnalyticsWebMCPRoute(farmInfraAnalyticsPlugin, async (pathname) => {
          if (farmDocsDevRuntime) {
            const label = resolveFarmDocsRouteLabel(
              stripFarmBasePath(pathname, farmConfig.basePath),
              {
                path: farmConfig.docs?.entry || "/docs",
                roots: farmConfig.docs?.roots?.map((root) => root.entry),
                pages: await getFarmDocsPagePaths(),
              },
            );
            if (label) return setFarmRouteLabel({ pathname }, label);
          }
          const match = farmApp.getRouteManager().matchRoute(pathname);
          return { pathname, pattern: match.route?.pattern || null };
        });
      }
      // Docs content outside the app directories is neither a module nor a route file, so Vite
      // matched no module for a change there and the open docs page kept its old content. Reload
      // it with the runtime's page dates read again, as a docs page under src/app reloads.
      if (farmDocsDevRuntime && !farmDocsDevRuntime.hasFarmDocsRuntimeAdapter(farmConfig.docs)) {
        const docsContentDirs = farmDocsDevRuntime.getFarmDocsContentDirs(farmConfig.docs, {
          root: farmConfig.root,
          srcDir: farmConfig.srcDir,
        });
        // A content directory outside the project root is outside Vite's watch.
        server.watcher.add(docsContentDirs);
        const findContentDirs = (file: string) => {
          const normalizedFile = toPosixPath(file);
          // Files under the app directories keep their own handling, which reloads for a docs
          // `page.md` there as for any route module.
          if (appDirSlugs.some((appDir) => normalizedFile.startsWith(`${appDir}/`))) return [];
          return docsContentDirs.filter((contentDir) =>
            farmDocsDevRuntime.isFarmDocsContentFile(contentDir, file),
          );
        };
        const reload = (action: string, file: string) => {
          logUpdate("PAGE", `${action} ${toPosixPath(path.relative(farmConfig.root, file))}`);
          server.ws.send({ type: "full-reload", path: "*" });
        };
        for (const event of ["add", "change", "unlink"] as const) {
          server.watcher.on(event, (file: string) => {
            const contentDirs = findContentDirs(file);
            for (const contentDir of contentDirs) {
              farmDocsDevRuntime.invalidateFarmDocsLastModified(contentDir);
            }
            if (contentDirs.length === 0 || event === "change") return;
            reload(event === "add" ? "added" : "removed", file);
          });
        }
        // An edit reloads from handleHotUpdate, after farmDevSavedFilesPlugin has held the update
        // of a file that is still empty. From the watcher, the page reloaded into the empty file.
        reloadFarmDocsContent = (file) => {
          if (findContentDirs(file).length > 0) reload("updated", file);
        };
      }
      // A docs page under layouts that hydrate renders in an app page's tree, with its client.
      const wrapFarmDocsResponseWithLayouts = (request: Request, response: Response) =>
        farmApp.getServerRenderer().wrapDocsResponseWithLayouts(request, response);
      const farmDocsAPIHandler: FarmDocsAPIHandler | null =
        farmDocsDevRuntime && !farmDocsDevRuntime.hasFarmDocsRuntimeAdapter(farmConfig.docs)
          ? farmDocsDevRuntime.createFarmDocsAPIHandler({
              rootDir: farmConfig.root,
              srcDir: farmConfig.srcDir,
              docs: farmConfig.docs,
              diagnostics: true,
              isPathGuarded: isFarmDocsPathGuarded,
              basePath: farmConfig.basePath,
            })
          : null;
      const farmDocsFontAssets = new Map(
        farmDocsFontAssetList.map(({ url, sourcePath }) => [url, sourcePath]),
      );
      const logResponse = (
        method: string,
        urlPath: string,
        status: number,
        duration: number,
        tag: "API" | "PAGE",
      ) => {
        // In dev, browsers can trigger bursts of identical requests (reload/prefetch).
        // Collapse near-identical page logs to keep terminal output readable.
        const now = Date.now();
        const dedupeKey = `${tag}:${method}:${urlPath}:${status}`;
        const dedupeWindowMs = 250;
        const last = (logResponse as any).__last as { key: string; ts: number } | undefined;
        if (tag === "PAGE" && last && last.key === dedupeKey && now - last.ts < dedupeWindowMs) {
          return;
        }
        (logResponse as any).__last = { key: dedupeKey, ts: now };

        const pc = createCliColors();
        let statusColor = pc.green;
        if (status >= 500) statusColor = pc.red;
        else if (status >= 400) statusColor = pc.yellow;
        else if (status >= 300) statusColor = pc.cyan;

        const log = [
          pc.dim("[") + pc.bold(pc.blue("FARM")) + pc.dim("]"),
          pc.dim("[") + pc.bold(pc.cyan(tag)) + pc.dim("]"),
          pc.dim("[") + pc.bold(pc.white(method.padEnd(3))) + pc.dim("]"),
          pc.gray(urlPath),
          pc.dim("-"),
          statusColor(status.toString()),
          pc.dim(`(${duration}ms)`),
        ].join(" ");
        console.log(log);
      };

      let lastServerConfigInput = options.server;
      let cachedServerConfig = resolveFarmServerConfig(options.server);
      const getServerConfig = (serverInput: typeof options.server) => {
        if (serverInput !== lastServerConfigInput) {
          lastServerConfigInput = serverInput;
          cachedServerConfig = resolveFarmServerConfig(serverInput);
        }
        return cachedServerConfig;
      };

      // Register middleware directly (not in return function) to ensure it runs early
      const withAPIRequestTracing = (handler: Parameters<typeof withFarmRequestTracing>[0]) =>
        withFarmRequestTracing(
          handler,
          {
            basePath: apiServerBasePath,
            dispatch: async (request) => {
              // Resolve at call time so HMR never leaves a captured endpoint map.
              const handler = apiRouteManager.getHandler();
              return handler
                ? handler(request)
                : Response.json({ error: "Not Found" }, { status: 404 });
            },
          },
          (request) => {
            const currentConfig = farmApp?.getConfig() ?? options;
            const currentServerConfig = getServerConfig(currentConfig.server);
            return _resolveCachedFarmRequestURL(request as FarmRequest, {
              trustProxy: currentServerConfig.trustProxy,
            });
          },
          traffic,
        );
      // Production serves public files before middleware and routes; see resolveFarmPublicFilePath.
      const publicFileIndex = createFarmPublicFileIndex(() => server.config.publicDir);
      for (const event of ["add", "unlink", "addDir", "unlinkDir"] as const) {
        server.watcher.on(event, (file: string) => publicFileIndex.invalidate(file));
      }
      // Dotted paths handed to Vite's file serving, by the URL they had then. One that nothing in
      // Vite answered comes back through the post hook below and is routed like any other path.
      const deferredDottedRequests = new WeakMap<Connect.IncomingMessage, string>();
      // A notFound() in the browser asks for the page's 404 document, as in production.
      farmMiddlewares.use((req, _res, next) => {
        const [pathname, ...search] = (req.url || "/").split("?");
        const notFoundPathname = readFarmNotFoundPathname(pathname!);
        if (notFoundPathname !== null) {
          (req as FarmRequest).__FARM_NOT_FOUND__ = true;
          req.url = req.originalUrl = [notFoundPathname, ...search].join("?");
        }
        next();
      });
      // A configured rewrite re-enters this handler with the destination URL, as the production
      // entry re-enters its request handler, so every route and guard sees the destination.
      farmMiddlewares.use(
        withAPIRequestTracing(async function handleFarmDevRequest(req, res, next) {
          const requestUrl = req.url || "/";
          const requestMethod = req.method || "GET";
          const configRewriteSource = (req as FarmDevConfigRewriteRequest)[
            FARM_DEV_CONFIG_REWRITE_SOURCE
          ];
          const isInternalViteAssetRequest =
            (requestMethod === "GET" || requestMethod === "HEAD") &&
            configRewriteSource === undefined &&
            (requestUrl.startsWith("/@") || requestUrl.startsWith("/node_modules/"));
          // Internal script requests go straight to Vite. A navigation under the same
          // prefix can still name a public directory such as /@author.
          if (
            isInternalViteAssetRequest &&
            req.headers["sec-fetch-dest"] === "script" &&
            !requestUrl.includes("%")
          ) {
            return next();
          }

          const currentConfig = farmApp?.getConfig() ?? options;
          const currentServerConfig = getServerConfig(currentConfig.server);
          const parsedRequestUrl = _resolveCachedFarmRequestURL(req as FarmRequest, {
            trustProxy: currentServerConfig.trustProxy,
          });
          const fullUrl = parsedRequestUrl.toString();
          const requestPathname = parsedRequestUrl.pathname;

          // Production's HTTP layer (h3) rejects a path that does not percent-decode before any
          // middleware, file, or route sees it.
          if (isMalformedFarmRequestPathname(requestPathname)) {
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(requestMethod === "HEAD" ? undefined : FARM_MALFORMED_REQUEST_BODY);
            return;
          }

          // A script destination alone can also mean a plain <script src> from public/.
          // An explicit module query such as ?raw always belongs to Vite.
          const viteModuleRequest = isViteModuleRequest(parsedRequestUrl, req.headers);

          // A GET or HEAD for a public file, or a public directory's index.html, is served before
          // anything else, as Nitro's static handler does in production. Vite's public-file
          // middleware sends it; it only knows exact file paths, so the URL names the file.
          if (
            (requestMethod === "GET" || requestMethod === "HEAD") &&
            configRewriteSource === undefined &&
            (!viteModuleRequest ||
              (req.headers["sec-fetch-dest"] === "script" && !hasViteModuleQuery(parsedRequestUrl)))
          ) {
            const publicFiles = publicFileIndex.get();
            // Never substitute a directory's index.html for a script.
            const publicFile = resolveFarmPublicFilePath(
              requestPathname,
              publicFiles,
              !viteModuleRequest,
            );
            if (publicFile) {
              if (typeof server.config.publicDir === "string") {
                const precompressed = resolvePrecompressedPublicAsset(
                  publicFile,
                  publicFiles,
                  req.headers.range ? undefined : req.headers["accept-encoding"],
                );
                if (precompressed.hasVariants) {
                  const currentVary = res.getHeader("Vary");
                  const varyParts = (
                    Array.isArray(currentVary)
                      ? currentVary.join(",")
                      : typeof currentVary === "string"
                        ? currentVary
                        : ""
                  )
                    .split(",")
                    .map((item) => item.trim())
                    .filter(Boolean);
                  if (!varyParts.includes("*")) {
                    if (!varyParts.some((item) => item.toLowerCase() === "accept-encoding")) {
                      varyParts.push("Accept-Encoding");
                    }
                    res.setHeader("Vary", varyParts.join(", "));
                  }
                  if (precompressed.encoding) {
                    const resolvedPublicDir = path.resolve(server.config.publicDir);
                    const diskPath = path.resolve(resolvedPublicDir, `.${precompressed.file}`);
                    if (diskPath.startsWith(resolvedPublicDir + path.sep)) {
                      try {
                        const fileStat = await fs.promises.stat(diskPath);
                        if (fileStat.isFile()) {
                          res.statusCode = 200;
                          res.setHeader("Content-Type", getDevStaticContentType(publicFile));
                          res.setHeader("Content-Encoding", precompressed.encoding);
                          res.setHeader("Content-Length", String(fileStat.size));
                          if (requestMethod === "HEAD") {
                            res.end();
                          } else {
                            fs.createReadStream(diskPath).pipe(res);
                          }
                          return;
                        }
                      } catch {
                        // Fall through to Vite static serving if the sidecar disappeared.
                      }
                    }
                  }
                }
              }
              if (publicFile !== requestPathname) {
                req.url = `${encodeURI(publicFile)}${parsedRequestUrl.search}`;
              }
              return next();
            }
          }

          if (isInternalViteAssetRequest) return next();

          // A routeRules `cors` preflight is answered ahead of middleware and routes, as
          // production's route rule does.
          if (
            requestMethod === "OPTIONS" &&
            req.headers.origin &&
            req.headers["access-control-request-method"]
          ) {
            const preflightHeaders = resolveRouteRuleCorsPreflightHeaders(
              currentConfig.routeRules,
              requestPathname,
            );
            if (preflightHeaders) {
              res.writeHead(204, preflightHeaders);
              res.end();
              return;
            }
          }

          if (imageHandler && requestPathname === farmConfig.images.path) {
            const imageResponse = await imageHandler(
              createRequestFromNodeRequest(req, new URL(fullUrl)),
            );
            if (imageResponse) {
              await sendWebResponse(res, imageResponse);
              return;
            }
          }

          // A plugin endpoint a request with a body reaches (a WebMCP tool call report) answers
          // before routing with that body, as in production. The routes below build their
          // Request without one, so an endpoint reached through them would read an empty body.
          if (
            pm &&
            requestMethod !== "GET" &&
            requestMethod !== "HEAD" &&
            pm._hasRuntimeEndpoint(requestPathname)
          ) {
            let body: Buffer;
            try {
              body = await readNodeRequestBody(req as any, currentServerConfig.bodySizeLimit);
            } catch (error) {
              res.statusCode = (error as { status?: number }).status ?? 400;
              res.end();
              return;
            }
            let response: Response;
            try {
              const endpointRequest = createRequestFromNodeRequest(req, parsedRequestUrl);
              response = await pm.runRuntimeRequest(
                new Request(endpointRequest, { method: requestMethod, body: toRequestBody(body) }),
                // An endpoint answers before the handler would run.
                () => new Response(null, { status: 404 }),
                { kind: "request", route: { pathname: requestPathname } },
              );
            } catch {
              // The runtime reported a hook failure to runtime.error and onError.
              sendFarmDevRuntimeHookError(res, true);
              return;
            }
            await sendWebResponse(res, response);
            return;
          }

          // Production ships this page as a static file in the client output (see FARM_VIDEO_PLAYER_HTML).
          if (
            !rendererDisabled &&
            (requestMethod === "GET" || requestMethod === "HEAD") &&
            requestPathname === FARM_VIDEO_PLAYER_PATH
          ) {
            res.statusCode = 200;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.end(requestMethod === "HEAD" ? undefined : FARM_VIDEO_PLAYER_HTML);
            return;
          }

          const farmDocsFontPath = farmDocsFontAssets.get(requestPathname);
          if (
            (requestMethod === "GET" || requestMethod === "HEAD") &&
            farmDocsFontPath &&
            fs.existsSync(farmDocsFontPath)
          ) {
            res.statusCode = 200;
            res.setHeader("Content-Type", "font/woff2");
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            if (requestMethod === "HEAD") res.end();
            else fs.createReadStream(farmDocsFontPath).pipe(res);
            return;
          }

          if (
            requestMethod === "GET" &&
            (requestPathname === FARM_DEVTOOLS_PATH ||
              requestPathname === `${FARM_DEVTOOLS_PATH}.json`)
          ) {
            if (!farmConfig.devtools.enabled) {
              res.statusCode = 404;
              res.setHeader("Content-Type", "text/plain; charset=utf-8");
              res.setHeader("Cache-Control", "no-store");
              res.end("Farm DevTools are disabled.");
              return;
            }

            // The launcher opens the overlay on an app page. A backend-only app has no pages, so it
            // gets the standalone panel instead.
            if (
              requestPathname === FARM_DEVTOOLS_PATH &&
              parsedRequestUrl.searchParams.get("embedded") !== "1" &&
              !rendererDisabled
            ) {
              let launchUrl = new URL(farmConfig.basePath || "/", parsedRequestUrl.origin);
              const referrer = req.headers.referer;
              if (referrer) {
                try {
                  const referrerUrl = new URL(referrer);
                  if (
                    referrerUrl.origin === parsedRequestUrl.origin &&
                    !referrerUrl.pathname.startsWith(FARM_DEVTOOLS_PATH)
                  ) {
                    launchUrl = referrerUrl;
                  }
                } catch {
                  // Ignore malformed referrers and return to the application root.
                }
              }
              launchUrl.searchParams.set(FARM_DEVTOOLS_LAUNCH_PARAM, "1");
              res.statusCode = 302;
              res.setHeader(
                "Location",
                `${launchUrl.pathname}${launchUrl.search}${launchUrl.hash}`,
              );
              res.setHeader("Cache-Control", "no-store");
              res.setHeader("Vary", "Referer");
              res.end();
              return;
            }

            const { createFarmDevtoolsSnapshot } = await loadFarmDevtoolsSnapshotRuntime();
            const snapshot = await createFarmDevtoolsSnapshot({
              traffic: traffic?.summary(),
              root: farmConfig.root,
              srcDir: farmConfig.srcDir,
              routeManager: farmApp.getRouteManager(),
              apiRouteManager,
              middlewareManager,
              config: {
                ...currentConfig,
                openapi: options.openapi,
              },
              workflows: discoveredWorkflows,
              plugins: pm?.getSortedPlugins(),
            });

            res.statusCode = 200;
            res.setHeader(
              "Content-Type",
              requestPathname.endsWith(".json")
                ? "application/json; charset=utf-8"
                : "text/html; charset=utf-8",
            );
            res.setHeader("Cache-Control", "no-store");
            if (requestPathname.endsWith(".json")) {
              res.end(JSON.stringify(snapshot, null, 2));
            } else {
              if (!warnedDeprecatedDevtoolsDashboard) {
                warnedDeprecatedDevtoolsDashboard = true;
                logger.warn(
                  "The built-in DevTools dashboard is deprecated. Install @farm.js/devtools and add devtools() to plugins in farm.config.ts.",
                );
              }
              const { renderFarmDevtoolsHtml } = await loadFarmDevtoolsUIRuntime();
              res.end(renderFarmDevtoolsHtml(snapshot));
            }
            return;
          }

          // Vite answers its own endpoints, modules, and files; config routes leave them alone, as
          // production serves public files before its request handler. Production's static
          // handler only answers GET and HEAD, so any other method for a file's path is the app's.
          // Production emits no other file under the project root, so only the dev client's own
          // requests for one are Vite's; a navigation or curl for it meets config routes first.
          const isViteOwnedRequest = () =>
            requestUrl.startsWith("/@") ||
            requestUrl.startsWith("/node_modules/") ||
            requestUrl.startsWith("/__farm/") ||
            viteModuleRequest ||
            ((requestMethod === "GET" || requestMethod === "HEAD") &&
              requestPathname.includes(".") &&
              (devServableFileExists(requestPathname, [server.config.publicDir]) ||
                (isViteDevClientRequest(parsedRequestUrl, req.headers) &&
                  devServableFileExists(requestPathname, [server.config.root]))));

          // Config headers() and redirects(), and route-file redirects, see the requested URL
          // before any route or app middleware does, as in the production entry: headers() then
          // apply to whatever answers, a redirect or a middleware response included, and a
          // redirect passes through the plugin runtime like any response. A request a config
          // rewrite re-entered this handler with, or a dotted path back from Vite's file
          // serving, has passed them already.
          // A plugin runtime hook that throws fails the request with the generic JSON 500 on an
          // API path or with `renderer: false`, and plain text on a page, as in production.
          const runtimeHookErrorAnswersJSON =
            rendererDisabled || isFarmAPIPathname(requestPathname, apiServerBasePath);

          // The router and render hooks, as the production entry runs them for every request its
          // plugin runtime classes as a page (kind "page"): on the URL as requested (a config
          // rewrite's source, and the incoming URL when runtime.before returned a replacement
          // Request), inside the runtime request, before the request is resolved. So
          // they run for a config redirect, the generated llms.txt, sitemap.xml and robots.txt,
          // a Markdown mirror, the app manifest, and the not-found page as for a page route, and
          // not for an app metadata route (sitemap.ts, robots.ts, a metadata image), which
          // production classes as an asset. A hook that throws rejects; the caller fails the
          // request as it fails a throwing runtime hook.
          const requestedPagePathname =
            configRewriteSource === undefined
              ? requestPathname
              : new URL(configRewriteSource).pathname;
          let pageHookRouteMatch:
            | { render: RenderLifecyclePayload & Record<string, unknown>; layoutPatterns: string[] }
            | undefined;
          const pageHookRoute = () => {
            if (pageHookRouteMatch) return pageHookRouteMatch;
            const pathname = requestedPagePathname;
            const match = farmApp.getRouteManager().matchRoute(pathname);
            pageHookRouteMatch = {
              render: {
                pathname,
                method: requestMethod,
                routePattern: match?.route?.pattern || null,
                params: match?.params || {},
              },
              layoutPatterns: (match?.layouts || []).map((layout) => layout.pattern),
            };
            return pageHookRouteMatch;
          };
          // An app metadata route (sitemap.ts, robots.ts, manifest.ts, llms.ts, a metadata
          // image) the path matches: production's plugin runtime classes its request as an asset,
          // with the metadata route's pattern and params, whatever the method.
          const matchAppMetadataRoute = (
            pathname: string,
          ): { pattern: string; params: Record<string, string> } | null => {
            const routeManager = farmApp.getRouteManager();
            const image = routeManager.matchMetadataImage(pathname);
            if (image) return { pattern: image.image.pattern, params: image.params };
            const metadata = routeManager.matchMetadataRoute(pathname);
            return metadata
              ? { pattern: metadata.metadata.pattern, params: metadata.params }
              : null;
          };
          const runFarmDevPageHooks = async (): Promise<void> => {
            if (
              !pm ||
              (!pm.hasHook("beforeRouteMatch") &&
                !pm.hasHook("afterRouteMatch") &&
                !pm.hasHook("beforeRender"))
            ) {
              return;
            }
            const { render, layoutPatterns } = pageHookRoute();
            if (
              matchAppMetadataRoute(render.pathname) ||
              // A path no page route matches is a page only for a GET or HEAD request.
              (!render.routePattern && requestMethod !== "GET" && requestMethod !== "HEAD")
            ) {
              return;
            }
            await pm.runHookParallel("beforeRouteMatch", {
              pathname: render.pathname,
              method: requestMethod,
            });
            await pm.runHookParallel("afterRouteMatch", {
              pathname: render.pathname,
              matched: Boolean(render.routePattern),
              routePattern: render.routePattern,
              params: render.params,
              layoutPatterns,
            });
            await pm.runHookParallel("beforeRender", render);
          };

          const meetsRequestedURLRoutes =
            configRewriteSource === undefined && !deferredDottedRequests.has(req);
          // Production lists route-file redirects before config redirects, so they win.
          const routeRedirect =
            meetsRequestedURLRoutes && !viteModuleRequest
              ? farmApp.getRouteManager().matchRedirect(requestPathname, parsedRequestUrl.search)
              : null;
          if (
            meetsRequestedURLRoutes &&
            (routeRedirect ||
              (pm &&
                (configRoutePlugins.has(FARM_CONFIG_HEADERS_PLUGIN_NAME) ||
                  configRedirectMatchers.length > 0))) &&
            !isViteOwnedRequest()
          ) {
            let redirect: { destination: string; statusCode: number } | null = routeRedirect;
            try {
              if (pm) {
                await pm.runHookParallelFiltered(
                  "beforeRequest",
                  (plugin) => plugin.name === FARM_CONFIG_HEADERS_PLUGIN_NAME,
                  req,
                  res,
                );
              }
              for (const matchRedirect of configRedirectMatchers) {
                redirect ??= matchRedirect(parsedRequestUrl);
              }
            } catch (error) {
              await emitPluginError("before-request", error, { urlPath: requestUrl });
              if (!res.headersSent) {
                res.statusCode = 500;
                res.setHeader("Content-Type", "text/plain; charset=utf-8");
              }
              res.end("Internal Server Error");
              return;
            }
            if (redirect) {
              let response = new Response(`Redirecting to ${redirect.destination}`, {
                status: redirect.statusCode,
                headers: { Location: redirect.destination },
              });
              if (pm && opensFarmDevRuntimeSession(pm)) {
                const redirectResponse = response;
                try {
                  // The session describes the request as production's does for a path no route
                  // answers, or an app metadata route.
                  const metadataRoute = matchAppMetadataRoute(requestPathname);
                  const kind = metadataRoute
                    ? "asset"
                    : isFarmAPIPathname(requestPathname, apiServerBasePath)
                      ? "api"
                      : requestMethod === "GET" || requestMethod === "HEAD"
                        ? "page"
                        : "request";
                  response = await pm.runRuntimeRequest(
                    createRequestFromNodeRequest(req, parsedRequestUrl),
                    async () => {
                      // Production runs the page hooks before it answers the redirect.
                      if (kind === "page") await runFarmDevPageHooks();
                      return redirectResponse;
                    },
                    { kind, route: { pathname: requestPathname, ...metadataRoute } },
                  );
                } catch {
                  // The runtime reported the failure to runtime.error and onError.
                  sendFarmDevRuntimeHookError(res, runtimeHookErrorAnswersJSON);
                  logResponse(requestMethod, requestUrl, 500, 0, "PAGE");
                  return;
                }
              }
              await sendWebResponse(res, response);
              logResponse(requestMethod, requestUrl, res.statusCode, 0, "PAGE");
              return;
            }
          }

          // The OpenAPI spec and reference, docs, raw markdown-source, the
          // markdown mirror, the Markdown 404 fallback, and API routes expose
          // page content, data, or route-existence, so app middleware must pass
          // before they are sent — matching the production entry, where these
          // handlers run after the middleware runner.
          const runAppMiddlewareForContentRoute = async (): Promise<boolean> => {
            if (!middlewareManager?.hasMiddleware()) return false;
            const middlewareRequest = createRequestFromNodeRequest(req, new URL(fullUrl));
            return runFarmMiddlewareWithNavigation(
              farmApp.getServerRenderer(),
              middlewareRequest,
              req,
              res,
              () => middlewareManager!.execute(req, res),
            );
          };

          // Vite's error page, with its overlay, reports a page error in place of production's
          // error document. It is HTML kept out of caches like that document, and runtime.after
          // sees it through a response interceptor, as it sees the document in production.
          const sendDevErrorPage = (error: unknown) => {
            if (!res.headersSent) {
              res.setHeader("Content-Type", "text/html; charset=utf-8");
              res.setHeader("Cache-Control", "private, no-store");
            }
            next(toFarmDevPageError(error));
          };

          // The JSON 500 production answers when app middleware throws on an API path or with
          // `renderer: false`: runtime.error and onError observe the throw once, and
          // runtime.after sees the 500, as for a throwing API route. Returns the status sent.
          const sendMiddlewareErrorJSON = async (
            runtimeSession: FarmPluginRuntimeSession | undefined,
            error: unknown,
          ): Promise<number> => {
            let response = createFarmDevMiddlewareErrorResponse();
            if (runtimeSession) {
              const errorResponse = response;
              try {
                response = await pm!.completeRuntimeRequest(
                  runtimeSession,
                  async (_request, runtime) => {
                    await runtime.reportError(error);
                    return errorResponse;
                  },
                );
              } catch {
                // A runtime.after hook threw; the runtime reported it.
                sendFarmDevRuntimeHookError(res, runtimeHookErrorAnswersJSON);
                return 500;
              }
            }
            await sendWebResponse(res, response);
            return response.status;
          };

          // Runs app middleware inside a plugin runtime session `beginRuntimeRequest` opened,
          // as production runs it inside the runtime request: runtime.after sees a response
          // middleware answers with. A middleware throw on a page path answers Vite's error
          // page, as on any page, and counts as handled; elsewhere it is rethrown for the caller
          // to report and answer. `logResponse` reports the status of a request middleware
          // handled.
          const runAppMiddlewareInRuntimeSession = async (
            runtimeSession: FarmPluginRuntimeSession | undefined,
            logResponse?: (status: number) => void,
          ): Promise<boolean> => {
            const interceptor =
              runtimeSession && pm?.hasRuntimeHook("after") && middlewareManager?.hasMiddleware()
                ? interceptFarmDevPageResponse({
                    req,
                    res,
                    pm,
                    runtimeSession,
                    hasRuntimeAfterHook: true,
                    hasAfterResponseHook: false,
                    hasHTMLTransformHook: false,
                    renderPayload: {},
                    method: requestMethod,
                    urlPath: requestUrl,
                    pathname: requestPathname,
                    startTime: Date.now(),
                    logResponse: (_method, _path, status) => logResponse?.(status),
                    // The runtime reports a runtime.after failure itself.
                    emitError: async () => {},
                    jsonError: runtimeHookErrorAnswersJSON,
                  })
                : undefined;
            let handled: boolean;
            try {
              handled = await runAppMiddlewareForContentRoute();
            } catch (error) {
              if (runtimeHookErrorAnswersJSON || res.headersSent) {
                // The caller answers the throw and reports it to the runtime.
                interceptor?.release();
                throw error;
              }
              // As in production, runtime.error and onError observe the throw once, and
              // runtime.after sees the HTML 500 through the interceptor. The session is not
              // failed, so a runtime.after throw is reported too.
              if (runtimeSession) await pm!.reportRuntimeRequestError(runtimeSession, error);
              sendDevErrorPage(error);
              return true;
            }
            if (!handled) {
              interceptor?.release();
              return false;
            }
            if (!interceptor?.isEnded()) logResponse?.(res.statusCode || 200);
            return true;
          };

          // Built-in endpoints (these content routes, the app manifest, and the API and AI
          // catalogs) answer inside the plugin runtime, as every request does in production:
          // runtime.before can refuse or replace the request, and runtime.after sees the
          // response. `computed` is a response already made to learn that the route matched;
          // it is released when the request is refused. `respond` may write to `res` itself.
          const serveBuiltInRoute = async (
            respond: (request: Request) => Promise<Response | void> | Response | void,
            {
              kind = requestMethod === "GET" || requestMethod === "HEAD" ? "page" : "request",
              computed,
              label,
            }: {
              kind?: FarmPluginRuntimeKind;
              computed?: Response;
              /**
               * The route template analytics reports (see route-label.ts). Without one, a
               * built-in endpoint's fixed path, or nothing: never the requested path.
               */
              label?: string | null;
            } = {},
          ): Promise<void> => {
            const discard = async () => {
              await computed?.body?.cancel().catch(() => {});
            };
            // A runtime.after failure answers the runtime hook 500, plain text on a page path.
            const sendRuntimeResponse = async (
              runtimeSession: FarmPluginRuntimeSession,
              response: Response,
            ) => {
              let runtimeResponse: Response;
              try {
                runtimeResponse = await pm!.endRuntimeRequest(runtimeSession, response);
              } catch {
                // The runtime reported the failure to runtime.error and onError.
                sendFarmDevRuntimeHookError(res, runtimeHookErrorAnswersJSON);
                return;
              }
              await sendWebResponse(res, runtimeResponse);
            };
            let runtimeSession: FarmPluginRuntimeSession | undefined;
            if (pm && opensFarmDevRuntimeSession(pm)) {
              try {
                const routePathname = stripFarmBasePath(requestPathname, farmConfig.basePath);
                const route = setFarmRouteLabel(
                  { pathname: requestPathname },
                  label !== undefined
                    ? label
                    : devBuiltInRoutePaths.has(routePathname)
                      ? routePathname
                      : resolveFarmMCPRouteLabel(routePathname, apiServerBasePath),
                );
                runtimeSession = await pm.beginRuntimeRequest(
                  createRequestFromNodeRequest(req, new URL(fullUrl)),
                  { kind, route },
                );
              } catch {
                // The runtime reported the failure to runtime.error and onError.
                await discard();
                sendFarmDevRuntimeHookError(res, runtimeHookErrorAnswersJSON);
                return;
              }
              if (runtimeSession.response) {
                await discard();
                await sendRuntimeResponse(runtimeSession, runtimeSession.response);
                return;
              }
              pm.copyRequestContext(runtimeSession.request, req);
              applyWebRequestToNodeRequest(runtimeSession.request, req);
              if (kind === "page") {
                try {
                  await runFarmDevPageHooks();
                } catch (error) {
                  // A throwing router or render hook fails the request as a runtime hook does.
                  await discard();
                  await pm.failRuntimeRequest(runtimeSession, error);
                  sendFarmDevRuntimeHookError(res, runtimeHookErrorAnswersJSON);
                  return;
                }
              }
            }
            let response: Response | void;
            let responding = false;
            try {
              if (await runAppMiddlewareInRuntimeSession(runtimeSession)) {
                await discard();
                return;
              }
              responding = true;
              response = await respond(
                runtimeSession?.request ?? createRequestFromNodeRequest(req, new URL(fullUrl)),
              );
            } catch (error) {
              if (!responding && !res.headersSent) {
                // App middleware threw on an API path or with `renderer: false`.
                logger.error(`Middleware error: ${error}`);
                await discard();
                await sendMiddlewareErrorJSON(runtimeSession, error);
                return;
              }
              if (runtimeSession) await pm!.failRuntimeRequest(runtimeSession, error);
              if (!runtimeSession || res.headersSent) throw error;
              // The route answers inside the runtime request, as in production, so its throw
              // fails that request: runtime.error and onError observed it once, runtime.after
              // does not run, and the request answers the runtime hook 500 for its path.
              console.error("[FARM] Built-in route error:", error);
              sendFarmDevRuntimeHookError(res, runtimeHookErrorAnswersJSON);
              return;
            }
            if (!response) return;
            if (runtimeSession) await sendRuntimeResponse(runtimeSession, response);
            else await sendWebResponse(res, response);
          };

          // OpenAPI routes are app routes, so they live beneath the basePath.
          const openAPIRequestPathname = openAPIManager
            ? stripFarmBasePath(requestPathname, farmConfig.basePath)
            : requestPathname;
          // Serve the raw OpenAPI spec as JSON at a predictable URL for agents
          // and API tooling.
          if (
            openAPIManager &&
            options.openapi?.specRoute &&
            openAPIRequestPathname === options.openapi.specRoute
          ) {
            const specManager = openAPIManager;
            await serveBuiltInRoute(async () => {
              if (requestMethod !== "GET" && requestMethod !== "HEAD") {
                return new Response("Method Not Allowed", {
                  status: 405,
                  headers: { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" },
                });
              }
              const spec = await specManager.getSpec(parsedRequestUrl.origin);
              return new Response(requestMethod === "HEAD" ? null : JSON.stringify(spec), {
                status: 200,
                headers: {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": "no-store",
                },
              });
            });
            return;
          }

          // Handle OpenAPI docs route
          if (openAPIManager && openAPIRequestPathname === options.openapi?.route) {
            const docsManager = openAPIManager;
            await serveBuiltInRoute(
              async () => {
                const docsHandler = docsManager.getDocsRouteHandler(parsedRequestUrl.origin);
                await docsHandler(req, res);
              },
              { kind: "docs" },
            );
            return;
          }

          // agent.manifest: /.well-known/farmjs.json, the app's public manifest, as in production.
          if (
            options.agent?.manifest !== false &&
            isFarmAppManifestPath(stripFarmBasePath(requestPathname, farmConfig.basePath))
          ) {
            const manifestGuardCoversPath = (path: string) =>
              farmPathGuardCoversEndpoint(
                {
                  config: farmConfig,
                  middlewareRoutes: middlewareManager
                    .getMiddlewares()
                    .filter((entry) => entry.source !== "config"),
                },
                path,
                apiServerBasePath,
              );
            await serveBuiltInRoute(async () => {
              farmAppPackages ??= resolveFarmAppPackages(farmConfig.root ?? process.cwd());
              const manifest = await createFarmAppManifestResponse(
                new Request(parsedRequestUrl, {
                  method: requestMethod,
                  headers: { "if-none-match": String(req.headers["if-none-match"] ?? "") },
                }),
                {
                  ...resolveFarmAppManifestInput(farmConfig, {
                    build: "development",
                    packages: farmAppPackages,
                    // Read again on each request; unchanged files come from a cache.
                    webmcpTools: farmConfig.plugins?.some(({ name }) => name === "farm:webmcp")
                      ? collectFarmWebMCPTools(farmConfig.root ?? process.cwd(), farmConfig.srcDir)
                      : [],
                  }),
                  defaultMCP: () => farmApp.getServerRenderer().getDefaultMCPServer(),
                  // A guard written for an MCP server's path keeps its tools out of the public view.
                  guardCoversPath: manifestGuardCoversPath,
                  // A docs runtime's MCP server lists its tools when asked, read on each request.
                  ...(farmDocsHandler
                    ? {
                        registeredMCP: (request: Request) =>
                          _listFarmRegisteredMCPServerTools(farmDocsHandler, request, {
                            basePath: farmConfig.basePath,
                            guardCoversPath: manifestGuardCoversPath,
                          }),
                      }
                    : {}),
                },
              );
              return manifest;
            });
            return;
          }

          // agent.apiCatalog: list the OpenAPI and MCP surfaces at the RFC 9727 path.
          if (
            options.agent?.apiCatalog &&
            stripFarmBasePath(requestPathname, farmConfig.basePath) === FARM_API_CATALOG_PATH
          ) {
            await serveBuiltInRoute(() =>
              createFarmApiCatalogResponse(
                requestMethod,
                resolveFarmApiCatalogInput({ ...options, api: farmConfig.api }),
                new Request(parsedRequestUrl, {
                  headers: { "user-agent": String(req.headers["user-agent"] ?? "") },
                }),
              ),
            );
            return;
          }

          // agent.aiCatalog: the AI catalog of MCP servers and each server's card.
          if (
            options.agent?.aiCatalog !== false &&
            (requestPathname.endsWith("/server-card") || requestPathname.includes("/.well-known/"))
          ) {
            const aiCatalog = createFarmAiCatalogResponse(
              new Request(parsedRequestUrl, {
                method: requestMethod,
                headers: {
                  "user-agent": String(req.headers["user-agent"] ?? ""),
                  "if-none-match": String(req.headers["if-none-match"] ?? ""),
                },
              }),
              {
                basePath: farmApp.getConfig().basePath,
                apiServerBasePath,
                defaultMCP: () => farmApp.getServerRenderer().getDefaultMCPServer(),
              },
              parsedRequestUrl,
            );
            if (aiCatalog) {
              await serveBuiltInRoute(() => aiCatalog, { computed: aiCatalog });
              return;
            }
          }

          let cachedDocsHeaders: Headers | undefined;
          const getDocsHeaders = (): Headers => {
            if (cachedDocsHeaders) return cachedDocsHeaders;
            const headers = new Headers();
            for (const [key, value] of Object.entries(req.headers)) {
              if (value) {
                headers.set(key, Array.isArray(value) ? value.join(", ") : value);
              }
            }
            cachedDocsHeaders = headers;
            return headers;
          };
          // The request's path as routes see it, without the basePath and locale prefix.
          const toRoutePathname = (pathname: string) =>
            farmApp.getRouteManager().toRoutePathname(pathname);
          // An app's own llms.txt, llms-full.txt, sitemap.xml, and robots.txt (agent.llmsTxt,
          // agent.crawlers, a root llms.ts, llms-full.ts, sitemap.ts, or robots.ts, or a public
          // file) take those paths from the docs engine. Production decides on the route path,
          // so this does too.
          if (
            farmDocsHandler &&
            !viteModuleRequest &&
            !farmAppOwnsDocsEnginePath(toRoutePathname(requestPathname), {
              generatedPaths: farmAgentGeneratedPaths(farmConfig),
              routeManager: farmApp.getRouteManager(),
              publicDir: server.config.publicDir,
            })
          ) {
            const docsRequest = new Request(fullUrl, {
              method: requestMethod,
              headers: getDocsHeaders(),
            });
            // The docs handler gets the body (MCP, feedback, AI) as in production. It is read
            // lazily, so a path the docs runtime declines keeps its body for the app's routes.
            // As in production, where the docs handler reads its own copy of the request, the
            // routes' bodySizeLimit is not the docs runtime's: the app's routes still apply it
            // when they read the kept bytes.
            const docsBodyInit: RequestInit & { duplex?: "half" } =
              requestMethod === "GET" || requestMethod === "HEAD"
                ? {}
                : {
                    body: createFarmNodeRequestBodyStream(req, Number.POSITIVE_INFINITY),
                    duplex: "half",
                  };
            const docsHandlerRequest = new Request(docsRequest, docsBodyInit);
            // Tool calls to a docs runtime's MCP server emit mcp.tool.complete, as in production.
            const registeredMCPCalls = await _readFarmRegisteredMCPCalls(
              docsHandlerRequest,
              farmConfig.basePath,
            );
            const docsResponse = await farmDocsHandler(docsHandlerRequest);
            if (docsResponse) {
              const docsPage = docsResponse.headers
                .get("content-type")
                ?.toLowerCase()
                .includes("text/html");
              await serveBuiltInRoute(
                async (request) => {
                  if (!docsPage) {
                    const response = await wrapFarmDocsResponseWithLayouts(
                      docsRequest,
                      docsResponse,
                    );
                    // Inside the runtime request, so analytics ties each tool call to it.
                    return _runWithCurrentRequest(request, () =>
                      _observeFarmRegisteredMCPResponse(response, registeredMCPCalls),
                    );
                  }
                  // A docs page is a page document: it names this deployment, and a navigation
                  // from another deployment's page is refused, as for an app page.
                  const deploymentMismatch = getFarmDeploymentMismatch(
                    request,
                    farmConfig.deploymentId,
                  );
                  if (deploymentMismatch) {
                    await docsResponse.body?.cancel();
                    return createFarmDeploymentMismatchResponse(deploymentMismatch);
                  }
                  // The docs engine answers this URL with Markdown for an Accept that asks for
                  // it, so a shared cache keys the page on Accept, as in production.
                  const page = _withFarmResponseHeaders(
                    await wrapFarmDocsResponseWithLayouts(docsRequest, docsResponse),
                    (headers) => {
                      const vary = (headers.get("Vary") ?? "")
                        .split(",")
                        .map((value) => value.trim())
                        .filter(Boolean);
                      if (!vary.some((value) => value.toLowerCase() === "accept")) {
                        headers.set("Vary", [...vary, "Accept"].join(", "));
                      }
                    },
                  );
                  return withFarmDeploymentResponse(page, farmConfig.deploymentId, {
                    setCookie: request.method.toUpperCase() === "GET",
                    cookiePath: farmConfig.basePath || "/",
                    secureCookie: new URL(request.url).protocol === "https:",
                  });
                },
                {
                  kind: "docs",
                  computed: docsResponse,
                  label: resolveFarmDocsEngineRouteLabel(
                    stripFarmBasePath(requestPathname, farmConfig.basePath),
                    {
                      path: farmConfig.docs?.entry || "/docs",
                      roots: farmConfig.docs?.roots?.map((root) => root.entry),
                      pages: await getFarmDocsPagePaths(),
                    },
                  ),
                },
              );
              return;
            }
          }

          // The mobile app's native-tier screens: the page, rendered as for a browser, read into
          // a tree of native views. Only for apps with a `mobile` block.
          // A POST is a form a native-tier screen submitted: its body goes to the page or route.
          if (
            options.mobileClient &&
            !viteModuleRequest &&
            (requestMethod === "GET" || requestMethod === "HEAD" || requestMethod === "POST") &&
            req.headers.accept?.includes(FARM_NATIVE_TREE_CONTENT_TYPE)
          ) {
            const { createFarmNativeTreeResponse } = await import("./mobile/native-tree");
            const treeBodyInit: RequestInit & { duplex?: "half" } =
              requestMethod === "POST"
                ? {
                    body: createFarmNodeRequestBodyStream(req, currentServerConfig.bodySizeLimit),
                    duplex: "half",
                  }
                : {};
            const treeResponse = await createFarmNativeTreeResponse({
              request: new Request(fullUrl, {
                method: requestMethod,
                headers: getDocsHeaders(),
                ...treeBodyInit,
              }),
              // As for the Markdown mirror: this server's own listener, redirects not followed.
              renderPage: (request) =>
                createFarmDevServerDispatch(server)(
                  new Request(request, {
                    signal: res.destroyed
                      ? AbortSignal.abort()
                      : createFarmNodeRequestAbortSignal(req, res),
                  }),
                ),
            });
            await serveBuiltInRoute(() => treeResponse, {
              computed: treeResponse,
              label:
                farmApp
                  .getRouteManager()
                  .matchRoute(stripFarmBasePath(requestPathname, farmConfig.basePath)).route
                  ?.pattern ?? null,
            });
            return;
          }

          const wantsMarkdown =
            !viteModuleRequest && farmRequestWantsMarkdown(requestPathname, req.headers.accept);
          const canServeMarkdown =
            wantsMarkdown && (requestMethod === "GET" || requestMethod === "HEAD");
          const markdownRouteLabel = () =>
            // On the route path, as production labels it: /fr/index.md is /index.md.
            resolveFarmMarkdownRouteLabel(
              toRoutePathname(requestPathname),
              (page) => farmApp.getRouteManager().matchRoute(page).route?.pattern,
            );
          const markdownSourceResponse =
            !canServeMarkdown || currentConfig.mdx?.markdownRoutes === false
              ? null
              : await createFarmMarkdownSourceResponse({
                  request: new Request(fullUrl, {
                    method: requestMethod,
                    headers: getDocsHeaders(),
                  }),
                  config: currentConfig.mdx,
                  routePathname: toRoutePathname,
                  resolveSource: async (pathname) => {
                    const match = farmApp.getRouteManager().matchRoute(pathname);
                    const sourcePath =
                      match.route?.markdownSourcePath ||
                      (match.route && isFarmMarkdownPageFile(match.route.modulePath)
                        ? match.route.modulePath
                        : null);
                    if (!sourcePath) {
                      return null;
                    }
                    return {
                      source: await fs.promises.readFile(sourcePath, "utf8"),
                      // Project-relative, as production sends it: never the machine's path.
                      filePath: toBakedMarkdownSourcePath(farmApp.getConfig().root, sourcePath),
                    };
                  },
                  // The anonymous check goes through this server, so its guards and
                  // middleware see the page's own path, as in production. It connects to
                  // this server's own listener, never the host the caller's Host names. The
                  // page is asked for at the URL it answers at, not through the trailing-slash 308.
                  renderPage: async (request) =>
                    createFarmDevServerDispatch(server)(
                      new Request(
                        toFarmTrailingSlashPageRequest(
                          request,
                          farmApp.getConfig().trailingSlash === true,
                        ),
                        {
                          signal: res.destroyed
                            ? AbortSignal.abort()
                            : createFarmNodeRequestAbortSignal(req, res),
                        },
                      ),
                    ),
                });
          if (markdownSourceResponse) {
            await serveBuiltInRoute(() => markdownSourceResponse, {
              computed: markdownSourceResponse,
              label: markdownRouteLabel(),
            });
            return;
          }

          const markdownResponse =
            !canServeMarkdown || !currentConfig.md?.enabled
              ? null
              : await createMarkdownMirrorResponse({
                  request: new Request(fullUrl, {
                    method: requestMethod,
                    headers: getDocsHeaders(),
                  }),
                  requestUrl: parsedRequestUrl,
                  config: currentConfig.md,
                  routePathname: toRoutePathname,
                  routeExists: (pathname) =>
                    Boolean(farmApp.getRouteManager().matchRoute(pathname).route),
                  // The page is rendered by this server's own listener, never the host the
                  // caller's Host names. Redirects are not followed, so the mirror answers with
                  // the page's own (a sign-in gate, say), as production does. The page is read
                  // at the URL it answers at ('/about/' with trailingSlash), not through the 308.
                  renderPage: async (request) => {
                    const headers = new Headers(request.headers);
                    // The mirror reads the HTML itself; the dispatch does not decompress.
                    headers.delete("accept-encoding");
                    return createFarmDevServerDispatch(server)(
                      new Request(
                        toFarmTrailingSlashPageRequest(
                          request,
                          farmApp.getConfig().trailingSlash === true,
                        ),
                        {
                          headers,
                          // Only accepted mirrors need disconnect listeners. An earlier
                          // close (for example while the docs handler ran) must also abort.
                          signal: res.destroyed
                            ? AbortSignal.abort()
                            : createFarmNodeRequestAbortSignal(req, res),
                        },
                      ),
                    );
                  },
                  apiServerBasePath,
                });
          if (markdownResponse) {
            await serveBuiltInRoute(() => markdownResponse, {
              computed: markdownResponse,
              label: markdownRouteLabel(),
            });
            return;
          }

          // No Markdown source or mirror matched. When the client explicitly
          // asked for Markdown (a `.md` URL or `Accept: text/markdown`) and no
          // page route exists, return a Markdown 404 body rather than letting a
          // `.md` request fall through to a static-asset 404 or an HTML shell.
          if (wantsMarkdown) {
            const markdownRoute = farmApp
              .getRouteManager()
              .matchRoute(normalizeFarmMarkdownRoutePath(requestPathname, toRoutePathname));
            if (!markdownRoute.route) {
              await serveBuiltInRoute(
                () =>
                  new Response(
                    createFarmMarkdownErrorBody(404, requestPathname, farmConfig.basePath || "/"),
                    {
                      status: 404,
                      headers: {
                        "Content-Type": FARM_MARKDOWN_CONTENT_TYPE,
                        "X-Farm-Markdown-Error": "404",
                        "Cache-Control": "no-store",
                      },
                    },
                  ),
              );
              return;
            }
          }

          const markdownPageTarget =
            !viteModuleRequest &&
            currentConfig.md?.enabled &&
            !isFarmAPIPathname(requestPathname, apiServerBasePath)
              ? resolveMarkdownMirrorTarget(currentConfig.md, requestPathname, {
                  accept: "text/markdown",
                  routePathname: toRoutePathname,
                })
              : null;
          if (
            markdownPageTarget &&
            farmApp.getRouteManager().matchRoute(markdownPageTarget.pathname).route
          ) {
            const vary = res.getHeader("Vary");
            const varyValues = String(vary || "")
              .split(",")
              .map((value) => value.trim())
              .filter(Boolean);
            if (!varyValues.some((value) => value.toLowerCase() === "accept")) {
              res.setHeader("Vary", [...varyValues, "Accept"].join(", "));
            }
            const alternateLink = `<${markdownPageTarget.markdownPath}>; rel="alternate"; type="text/markdown"`;
            const currentLink = res.getHeader("Link");
            res.setHeader(
              "Link",
              currentLink ? `${String(currentLink)}, ${alternateLink}` : alternateLink,
            );
          }

          if (
            workflowHandler &&
            (requestPathname === workflowConfig.route ||
              requestPathname.startsWith(`${workflowConfig.route}/`))
          ) {
            let workflowBody: Buffer | undefined;
            try {
              if (requestMethod !== "GET" && requestMethod !== "HEAD") {
                workflowBody = await readNodeRequestBody(
                  req as any,
                  currentServerConfig.bodySizeLimit,
                );
              }
            } catch (error) {
              const response = createFarmRequestBodyErrorResponse(error);
              if (!response) throw error;
              await sendWebResponse(res, response);
              return;
            }
            const workflowResponse = await workflowHandler(
              new Request(fullUrl, {
                method: requestMethod,
                headers: getDocsHeaders(),
                body: toRequestBody(workflowBody),
                signal: createFarmNodeRequestAbortSignal(req, res),
              }),
            );
            if (workflowResponse) {
              await sendWebResponse(res, workflowResponse);
              return;
            }
          }

          const configuredIntegrations = currentConfig.integrations;

          const tryConfiguredIntegrationRoute = async () => {
            const matchedRoute = matchIntegrationRoute(configuredIntegrations, {
              pathname: requestPathname,
              method: requestMethod,
            });

            if (!matchedRoute) {
              return false;
            }

            const startTime = Date.now();
            // Once the plugin runtime runs the request, it reports a failure itself.
            let runtimeReportsErrors = false;

            try {
              if (pm) {
                await pm.runHookParallelFiltered(
                  "beforeRequest",
                  (plugin) => {
                    const owner = getFarmIntegrationPluginOwner(plugin);
                    return (
                      !isFarmConfigRoutePlugin(plugin) &&
                      (owner?.source !== "lifecycle" || owner.key !== matchedRoute.key)
                    );
                  },
                  req,
                  res,
                );
              }

              if (res.writableEnded) {
                const duration = Date.now() - startTime;
                logResponse(requestMethod, requestUrl, res.statusCode || 200, duration, "API");
                return true;
              }

              const headers = new Headers();
              for (const [key, value] of Object.entries(req.headers)) {
                if (value) {
                  headers.set(key, Array.isArray(value) ? value.join(", ") : value);
                }
              }

              let body: Buffer | undefined;
              if (req.method !== "GET" && req.method !== "HEAD") {
                body = await readNodeRequestBody(req as any, currentServerConfig.bodySizeLimit);
              }

              const integrationRequest = new Request(fullUrl, {
                method: req.method,
                headers,
                body: toRequestBody(body),
                signal: createFarmNodeRequestAbortSignal(req, res),
              });

              const dispatchIntegration = async (
                request: Request,
                runtime?: FarmPluginRuntimeRequestScope,
              ) => {
                try {
                  const result = await dispatchIntegrationRequest(
                    {
                      integration: matchedRoute.integration,
                      config: currentConfig,
                      isDev: true,
                      isProd: false,
                    },
                    request,
                    { clientAddress: req.socket?.remoteAddress },
                  );
                  if (!result) {
                    throw new Error(`Matched integration route did not return a response`);
                  }
                  return result;
                } catch (error) {
                  // As for an API route, and as in production: runtime.error observes the
                  // throw (and reports it to onError as the "runtime" phase), and
                  // runtime.after still sees the 500.
                  logger.error(`Integration route error: ${error}`);
                  await runtime?.reportError(error);
                  return createFarmInternalServerErrorResponse();
                }
              };
              runtimeReportsErrors = Boolean(pm);
              const response = pm
                ? await pm.runRuntimeRequest(integrationRequest, dispatchIntegration, {
                    kind: "integration",
                    route: {
                      pathname: requestPathname,
                      pattern: matchedRoute.route.path,
                    },
                  })
                : await dispatchIntegration(integrationRequest);

              if (!response) {
                return false;
              }

              const duration = Date.now() - startTime;
              logResponse(requestMethod, requestUrl, response.status, duration, "API");

              await sendWebResponse(res, response);
              return true;
            } catch (error) {
              const bodyErrorResponse = createFarmRequestBodyErrorResponse(error);
              if (bodyErrorResponse) {
                await sendWebResponse(res, bodyErrorResponse);
                return true;
              }
              const duration = Date.now() - startTime;
              logResponse(requestMethod, requestUrl, 500, duration, "API");
              // A runtime hook failure was already reported to runtime.error and onError.
              if (!runtimeReportsErrors) {
                await emitPluginError("integration-handler", error, {
                  pathname: requestPathname,
                  routePath: requestUrl,
                  method: requestMethod,
                  integration: matchedRoute.key,
                });
              }
              logger.error(`Integration route error: ${error}`);
              if (runtimeReportsErrors) {
                // A runtime hook failed the request: answer the runtime hook 500 for its path,
                // plain text outside the API base path, as production does.
                if (!res.headersSent) sendFarmDevRuntimeHookError(res, runtimeHookErrorAnswersJSON);
                else if (!res.writableEnded) res.end();
              } else if (!res.writableEnded) {
                res.statusCode = 500;
                res.setHeader("Content-Type", "application/json");
                res.end(FARM_INTERNAL_SERVER_ERROR_BODY);
              }
              return true;
            }
          };

          // Config rewrites are a fallback: a request no local route serves is rewritten, and the
          // destination re-enters this handler as the production entry re-enters its own, so
          // app middleware, API routes, and pages all see the destination, and only it.
          if (
            pm &&
            configRewriteSource === undefined &&
            configRoutePlugins.has(FARM_CONFIG_REWRITES_PLUGIN_NAME)
          ) {
            // Local routes win, as in the production entry. Checked only once a rewrite matched.
            const hasLocalDevRoute = () => {
              const routeManager = farmApp.getRouteManager();
              return Boolean(
                matchIntegrationRoute(configuredIntegrations, {
                  pathname: requestPathname,
                  method: requestMethod,
                }) ||
                routeManager.matchRedirect(requestPathname) ||
                apiRouteManager.matchRoute(requestPathname) ||
                (farmDocsAPIHandler && farmDocsDevRuntime?.isFarmDocsAPIRequest(requestPathname)) ||
                routeManager.matchRoute(requestPathname).route ||
                routeManager.matchMetadataRoute(requestPathname) ||
                routeManager.matchMetadataImage(requestPathname),
              );
            };
            try {
              await pm.runHookParallelFiltered(
                "beforeRequest",
                (plugin) => plugin.name === FARM_CONFIG_REWRITES_PLUGIN_NAME,
                req,
                res,
              );
            } catch (error) {
              await emitPluginError("before-request", error, { urlPath: requestUrl });
              res.statusCode = 500;
              res.setHeader("Content-Type", "text/plain; charset=utf-8");
              res.end("Internal Server Error");
              return;
            }
            if (req.url !== requestUrl) {
              if (isViteOwnedRequest() || hasLocalDevRoute()) {
                req.url = requestUrl;
              } else {
                if (await proxyFarmExternalRewrite(req, res, currentServerConfig.bodySizeLimit)) {
                  return;
                }
                (req as FarmDevConfigRewriteRequest)[FARM_DEV_CONFIG_REWRITE_SOURCE] = fullUrl;
                return handleFarmDevRequest(req, res, next);
              }
            }
          }

          if (await tryConfiguredIntegrationRoute()) {
            return;
          }

          // The route handler's Request, read from the (possibly rewritten) Node request. The
          // body is kept per request, so middleware that reads it still can.
          const createAPIRequest = async () => {
            const headers = new Headers();
            for (const [key, value] of Object.entries(req.headers)) {
              if (value) {
                headers.set(key, Array.isArray(value) ? value.join(", ") : value);
              }
            }
            let body: Buffer | undefined;
            if (req.method !== "GET" && req.method !== "HEAD") {
              body = await readNodeRequestBody(req as any, currentServerConfig.bodySizeLimit);
            }
            // Like production, the handler can see the client go away. Under
            // server.trustProxy it reads the public URL, as pages and middleware do.
            return new Request(
              resolveFarmRequestURL(req as FarmRequest, {
                trustProxy: currentServerConfig.trustProxy,
              }),
              {
                method: req.method,
                headers,
                body: toRequestBody(body),
                signal: createFarmNodeRequestAbortSignal(req, res),
              },
            );
          };

          // Answers a request with the API route its URL names once app middleware ran: the API
          // branch below, and a page request a middleware ctx.rewrite() sent to an API route, as the
          // production entry routes the rewritten request. `pathname` is the one the request was
          // routed on before middleware. The runtime session, when there is one, ends here.
          const dispatchAPIRequest = async ({
            method,
            urlPath,
            pathname,
            startTime,
            matchedApiRoute,
            runtimeSession,
            sessionRequestUrl,
            docsRuntimeOptions,
          }: {
            method: string;
            urlPath: string;
            pathname: string;
            startTime: number;
            matchedApiRoute?: ReturnType<APIRouteManager["matchRoute"]>;
            runtimeSession?: FarmPluginRuntimeSession;
            /** The URL of the session's Request, which the handler gets while the URL is unchanged. */
            sessionRequestUrl?: string;
            /** Set for a request to the docs API. */
            docsRuntimeOptions?: () => FarmPluginRuntimeRequestOptions;
          }): Promise<void> => {
            // The handler gets the session's Request, as in production, unless middleware
            // rewrote the URL or a runtime.before hook read the body.
            const createHandlerRequest = async () => {
              if (
                runtimeSession &&
                req.url === sessionRequestUrl &&
                !runtimeSession.request.bodyUsed
              ) {
                return runtimeSession.request;
              }
              const request = await createAPIRequest();
              if (runtimeSession) pm!.copyRequestContext(runtimeSession.request, request);
              return request;
            };
            const runInRuntime = (
              request: Request,
              handler: (
                request: Request,
                runtime?: FarmPluginRuntimeRequestScope,
              ) => Promise<Response>,
              options: FarmPluginRuntimeRequestOptions,
            ): Promise<Response> =>
              runtimeSession
                ? pm!.completeRuntimeRequest(runtimeSession, (_request, runtime) =>
                    handler(request, runtime),
                  )
                : pm
                  ? pm.runRuntimeRequest(request, handler, options)
                  : handler(request);

            // Let this request boundary observe endpoint failures before it
            // converts them into the development 500 response.
            const apiHandler = apiRouteManager.getHandler({ throwOnError: true });
            // A middleware ctx.rewrite() changed req.url: route the rewritten request, as the
            // production entry does.
            const routedPathname = resolveFarmRequestURL(req as FarmRequest, {
              trustProxy: currentServerConfig.trustProxy,
            }).pathname;
            const rewritten = routedPathname !== pathname;
            const routedApiRoute = rewritten
              ? apiRouteManager.matchRoute(routedPathname)
              : matchedApiRoute || apiRouteManager.matchRoute(pathname);
            const hasExplicitAPIRoute = Boolean(routedApiRoute);
            if (apiHandler && hasExplicitAPIRoute) {
              const apiRoutePattern = routedApiRoute?.route.path || urlPath;
              emitFarmEvent({
                type: "route.matched",
                pathname,
                route: apiRoutePattern,
              });
              emitFarmEvent({
                type: "api.request.start",
                pathname,
                route: apiRoutePattern,
                method,
              });
              // The route's outcome reaches observability once, when the route settles, as in
              // production: a runtime.after hook that fails the request later does not turn a
              // completed request into an api.error.
              let apiOutcomeReported = false;
              try {
                const url = `http://${req.headers.host || "localhost:3000"}${req.url}`;
                const request = await createHandlerRequest();

                const apiLifecyclePayload = {
                  pathname: new URL(url).pathname,
                  method,
                  routePath: apiRoutePattern,
                };
                const invokeAPIHandler = async (
                  runtimeRequest: Request,
                  runtime?: FarmPluginRuntimeRequestScope,
                ) => {
                  const handledRequest: Request = pm
                    ? await pm.runHookSerial(
                        "beforeApiHandler",
                        runtimeRequest,
                        apiLifecyclePayload,
                      )
                    : runtimeRequest;

                  let response: Response;
                  try {
                    // The route reads what middleware set, as a page does.
                    const { __FARM_MIDDLEWARE_DATA__, __FARM_MIDDLEWARE_CONTEXT__ } =
                      req as FarmDevMiddlewareRequest;
                    response = await _runWithMiddlewareData(__FARM_MIDDLEWARE_DATA__ ?? {}, () =>
                      _runWithMiddlewareContext(__FARM_MIDDLEWARE_CONTEXT__ ?? {}, () =>
                        apiHandler(handledRequest),
                      ),
                    );
                    apiOutcomeReported = true;
                    emitFarmEvent({
                      type: "api.request.complete",
                      pathname,
                      route: apiRoutePattern,
                      method,
                      status: response.status,
                      durationMs: Date.now() - startTime,
                    });
                  } catch (error) {
                    // As in production, a throwing route answers 500: runtime.error observes
                    // the throw, and runtime.after still sees that response.
                    apiOutcomeReported = true;
                    emitFarmEvent({
                      type: "api.error",
                      pathname,
                      route: apiRoutePattern,
                      method,
                      durationMs: Date.now() - startTime,
                      error,
                    });
                    logger.error(`API route error: ${error}`);
                    // Reports the throw to onError as the "runtime" phase, as production does.
                    await runtime?.reportError(error);
                    response = createFarmInternalServerErrorResponse();
                  }
                  return pm
                    ? await pm.runHookSerial("afterApiHandler", response, apiLifecyclePayload)
                    : response;
                };
                const handledResponse = await runInRuntime(request, invokeAPIHandler, {
                  kind: "api",
                  route: {
                    pathname: apiLifecyclePayload.pathname,
                    pattern: apiLifecyclePayload.routePath,
                  },
                });

                const duration = Date.now() - startTime;
                logResponse(method, urlPath, handledResponse.status, duration, "API");

                // Send response
                await sendWebResponse(res, handledResponse);
                return;
              } catch (error) {
                const duration = Date.now() - startTime;
                if (!apiOutcomeReported) {
                  emitFarmEvent({
                    type: "api.error",
                    pathname,
                    route: apiRoutePattern,
                    method,
                    durationMs: duration,
                    error,
                  });
                }
                const bodyErrorResponse = createFarmRequestBodyErrorResponse(error);
                if (bodyErrorResponse) {
                  logResponse(method, urlPath, bodyErrorResponse.status, duration, "API");
                  await sendWebResponse(res, bodyErrorResponse);
                  return;
                }
                // The plugin runtime already reported the failure to runtime.error and onError.
                logger.error(`API route error: ${error}`);
                sendFarmDevRuntimeHookError(res, true);
                return;
              }
            }

            if (farmDocsAPIHandler && docsRuntimeOptions) {
              try {
                const request = await createHandlerRequest();

                const apiLifecyclePayload = {
                  pathname,
                  method,
                  routePath: urlPath,
                };
                const invokeDocsAPIHandler = async (runtimeRequest: Request) => {
                  const handledRequest: Request = pm
                    ? await pm.runHookSerial(
                        "beforeApiHandler",
                        runtimeRequest,
                        apiLifecyclePayload,
                      )
                    : runtimeRequest;
                  const response = await farmDocsAPIHandler(handledRequest);
                  if (!response) {
                    return new Response(null, { status: 404 });
                  }
                  return pm
                    ? await pm.runHookSerial("afterApiHandler", response, apiLifecyclePayload)
                    : response;
                };
                const docsResponse = await runInRuntime(
                  request,
                  invokeDocsAPIHandler,
                  docsRuntimeOptions(),
                );
                if (docsResponse) {
                  const duration = Date.now() - startTime;
                  logResponse(method, urlPath, docsResponse.status, duration, "API");
                  await sendWebResponse(res, docsResponse);
                  return;
                }
              } catch (error) {
                const bodyErrorResponse = createFarmRequestBodyErrorResponse(error);
                if (bodyErrorResponse) {
                  await sendWebResponse(res, bodyErrorResponse);
                  return;
                }
                // The plugin runtime already reported the failure to runtime.error and onError.
                logger.error(`Docs API route error: ${error}`);
                sendFarmDevRuntimeHookError(res, true);
                return;
              }
            }

            const notFoundBody = JSON.stringify({ error: "API route not found", pathname });
            if (!runtimeSession) {
              logResponse(method, urlPath, 404, Date.now() - startTime, "API");
              res.statusCode = 404;
              res.setHeader("Content-Type", "application/json");
              res.end(notFoundBody);
              return;
            }
            // As in production, an unmatched API path still passes through the plugin
            // runtime: runtime.after sees the 404.
            try {
              const response = await pm!.completeRuntimeRequest(
                runtimeSession,
                () =>
                  new Response(notFoundBody, {
                    status: 404,
                    headers: { "Content-Type": "application/json" },
                  }),
              );
              logResponse(method, urlPath, response.status, Date.now() - startTime, "API");
              await sendWebResponse(res, response);
            } catch (error) {
              // The runtime already reported a hook failure to runtime.error and onError.
              logger.error(`API route error: ${error}`);
              sendFarmDevRuntimeHookError(res, true);
            }
          };

          // Handle API routes first
          const matchedApiRoute = apiRouteManager.matchRoute(requestPathname);
          const hasMatchedApiRoute = Boolean(matchedApiRoute);
          if (hasMatchedApiRoute || isFarmAPIPathname(requestPathname, apiServerBasePath)) {
            const startTime = Date.now();
            const method = req.method || "GET";
            const urlPath = req.url || "/";
            const pathname = resolveFarmRequestURL(req as FarmRequest, {
              trustProxy: currentServerConfig.trustProxy,
            }).pathname;

            try {
              if (pm) {
                await pm.runHookParallelFiltered(
                  "beforeRequest",
                  (plugin) => !isFarmConfigRoutePlugin(plugin),
                  req,
                  res,
                );
              }

              if (res.writableEnded) {
                const duration = Date.now() - startTime;
                logResponse(method, urlPath, res.statusCode || 200, duration, "API");
                return;
              }
            } catch (error) {
              await emitPluginError("before-request", error, {
                urlPath,
                method,
              });
              logger.error(`Request hook error: ${error}`);
              res.statusCode = 500;
              res.setHeader("Content-Type", "application/json");
              res.end(FARM_INTERNAL_SERVER_ERROR_BODY);
              return;
            }

            const isDocsAPIRequest = Boolean(
              farmDocsAPIHandler && farmDocsDevRuntime?.isFarmDocsAPIRequest(pathname),
            );
            const docsRuntimeOptions = (): FarmPluginRuntimeRequestOptions => ({
              kind: "docs",
              route: setFarmRouteLabel(
                { pathname, pattern: urlPath },
                resolveFarmDocsRouteLabel(pathname, {
                  path: farmConfig.docs?.entry || "/docs",
                  roots: farmConfig.docs?.roots?.map((root) => root.entry),
                }),
              ),
            });

            // runtime.before runs before app middleware, as it does for pages and in
            // production, where middleware runs inside the runtime request. The session
            // describes the requested route, as production computes it from the incoming
            // request; middleware and the route handler then run inside it.
            let runtimeSession: FarmPluginRuntimeSession | undefined;
            let sessionRequestUrl: string | undefined;
            if (pm && opensFarmDevRuntimeSession(pm)) {
              try {
                runtimeSession = await pm.beginRuntimeRequest(
                  await createAPIRequest(),
                  !hasMatchedApiRoute && isDocsAPIRequest
                    ? docsRuntimeOptions()
                    : {
                        kind: "api",
                        route: matchedApiRoute
                          ? { pathname, pattern: matchedApiRoute.route.path }
                          : { pathname },
                      },
                );
                if (runtimeSession.response) {
                  const response = await pm.endRuntimeRequest(
                    runtimeSession,
                    runtimeSession.response,
                  );
                  logResponse(method, urlPath, response.status, Date.now() - startTime, "API");
                  await sendWebResponse(res, response);
                  return;
                }
              } catch (error) {
                const bodyErrorResponse = createFarmRequestBodyErrorResponse(error);
                if (bodyErrorResponse) {
                  logResponse(
                    method,
                    urlPath,
                    bodyErrorResponse.status,
                    Date.now() - startTime,
                    "API",
                  );
                  await sendWebResponse(res, bodyErrorResponse);
                  return;
                }
                // The runtime already reported a hook failure to runtime.error and onError.
                logger.error(`API route error: ${error}`);
                sendFarmDevRuntimeHookError(res, true);
                return;
              }
              pm.copyRequestContext(runtimeSession.request, req);
              applyWebRequestToNodeRequest(runtimeSession.request, req);
              sessionRequestUrl = req.url;
            }

            // App middleware guards API routes, including plugin routes, as the
            // production entry does before it dispatches them. runtime.after sees a response
            // middleware answers with, as in production.
            try {
              if (
                await runAppMiddlewareInRuntimeSession(runtimeSession, (status) =>
                  logResponse(method, urlPath, status, Date.now() - startTime, "API"),
                )
              ) {
                return;
              }
            } catch (error) {
              if (res.headersSent) {
                if (runtimeSession) await pm!.failRuntimeRequest(runtimeSession, error);
                throw error;
              }
              logger.error(`Middleware error: ${error}`);
              const status = await sendMiddlewareErrorJSON(runtimeSession, error);
              logResponse(method, urlPath, status, Date.now() - startTime, "API");
              return;
            }

            await dispatchAPIRequest({
              method,
              urlPath,
              pathname,
              startTime,
              matchedApiRoute,
              runtimeSession,
              sessionRequestUrl,
              docsRuntimeOptions: isDocsAPIRequest ? docsRuntimeOptions : undefined,
            });
            return;
          }

          // Skip internal Vite requests
          if (req.url?.startsWith("/@") || req.url?.startsWith("/node_modules")) {
            return next();
          }

          // Dotted paths are usually static assets (modules, images, source
          // maps), but dots are also valid inside route segments and in
          // application metadata routes (/manifest.webmanifest, /sitemap.xml,
          // /robots.txt, metadata images). Only skip the router when the
          // request maps to a real file on disk or nothing in the app matches
          // the pathname. A path no Vite middleware answers comes back here
          // (see the post hook), and is then routed: middleware runs and the
          // not-found page renders, as in production.
          if (
            !deferredDottedRequests.has(req) &&
            shouldBypassFarmRouterForDottedPath(
              requestPathname,
              farmApp?.getRouteManager(),
              [server.config.publicDir, server.config.root],
              farmAgentGeneratedPaths(farmConfig),
              requestMethod,
            )
          ) {
            if (!viteModuleRequest) deferredDottedRequests.set(req, requestUrl);
            return next();
          }

          // Handle SPA page-data requests for client-side navigation
          if (req.url?.startsWith("/__farm/page-data")) {
            const urlObj = parsedRequestUrl;
            const targetPath = urlObj.searchParams.get("path") || "/";
            let renderedRequest: Request | undefined;

            try {
              const request = createRequestFromNodeRequest(
                req,
                urlObj,
                createFarmNodeRequestAbortSignal(req, res),
              );
              const deploymentMismatch = getFarmDeploymentMismatch(
                request,
                farmConfig.deploymentId,
              );
              if (deploymentMismatch) {
                await sendWebResponse(
                  res,
                  createFarmDeploymentMismatchResponse(deploymentMismatch),
                );
                return;
              }

              const targetRequestUrl = new URL(targetPath, request.url);
              const targetRequest = new Request(targetRequestUrl, {
                method: "GET",
                headers: request.headers,
                signal: request.signal,
              });
              renderedRequest = targetRequest;
              // Client navigation must pass the same middleware a document
              // request for the target does: production navigates by fetching
              // the target document, which runs its middleware first.
              let middlewareMap = new Map<string, unknown>();
              let middlewareContext = new Map<string, unknown>();
              if (middlewareManager?.hasMiddleware()) {
                const targetNodeRequest = createPageDataMiddlewareRequest(req, targetRequestUrl);
                const targetNodeResponse = createPageDataMiddlewareResponse(res);
                const handled = await runFarmMiddlewareWithNavigation(
                  farmApp.getServerRenderer(),
                  targetRequest,
                  targetNodeRequest,
                  targetNodeResponse.response,
                  () => middlewareManager!.execute(targetNodeRequest, targetNodeResponse.response),
                );
                const middlewareRedirect = targetNodeResponse.redirect();
                if (middlewareRedirect) {
                  await sendFarmPageDataRedirect(res, middlewareRedirect, farmConfig.deploymentId);
                  return;
                }
                if (handled) return;
                middlewareMap = targetNodeRequest.__FARM_MIDDLEWARE_DATA__ ?? middlewareMap;
                middlewareContext =
                  targetNodeRequest.__FARM_MIDDLEWARE_CONTEXT__ ?? middlewareContext;
              }
              await farmApp.getServerRenderer().runWithRequestContext(targetRequest, async () => {
                const routeManager = farmApp.getRouteManager();
                if (pm) {
                  await pm.runHookParallel("beforeRouteMatch", {
                    pathname: targetPath,
                    method: req.method || "GET",
                  });
                }
                const interceptFromHeader =
                  request.headers.get("x-farm-intercept-from") || undefined;
                const match = routeManager.matchRoute(targetRequestUrl.pathname, {
                  interceptFrom: interceptFromHeader,
                });
                if (pm) {
                  await pm.runHookParallel("afterRouteMatch", {
                    pathname: targetPath,
                    matched: !!match?.route,
                    routePattern: match?.route?.pattern || null,
                    params: match?.params || {},
                    layoutPatterns: (match?.layouts || []).map((l) => l.pattern),
                  });
                }

                if (!match) {
                  res.statusCode = 404;
                  res.setHeader("Content-Type", "application/json");
                  res.end(JSON.stringify({ error: "Route not found" }));
                  return;
                }

                const { route, params, layouts, slots } = match;

                // Check if route was found
                if (!route) {
                  res.statusCode = 404;
                  res.setHeader("Content-Type", "application/json");
                  res.end(JSON.stringify({ error: "Route not found" }));
                  return;
                }

                // A document request for this URL answers with the trailing-slash 308 (in
                // production too), which the navigation follows. A redirect() to '/about' with
                // trailingSlash lands here, and would otherwise stay at the non-canonical URL.
                const trailingSlashLocation = resolveFarmTrailingSlashRedirect(
                  targetRequestUrl,
                  farmApp.getConfig().trailingSlash === true,
                );
                if (trailingSlashLocation) {
                  await sendFarmPageDataRedirect(
                    res,
                    { location: trailingSlashLocation, status: 308 },
                    farmConfig.deploymentId,
                  );
                  return;
                }

                // Load route module to get metadata
                const routeModule = await routeManager.loadRouteModule(route.modulePath);
                const loadingBoundary = routeManager.getMatchingLoading(
                  targetRequestUrl.pathname,
                  route,
                );
                const loadingModule = loadingBoundary
                  ? await routeManager.loadRouteModule(loadingBoundary.modulePath)
                  : null;

                const navigationManifest = routeManager.generateClientManifest(server.config.root);
                const moduleMetadata =
                  navigationManifest.routes.find((entry) => entry.pattern === route.pattern) ??
                  getClientModuleMetadata(route.modulePath, server.config.root);
                const isClientComponent = moduleMetadata.isClientComponent;
                const shouldHydrate = moduleMetadata.shouldHydrate;

                // Collect metadata from layouts and page
                let mergedMetadata: Record<string, any> = {};
                const layoutModules = await Promise.all(
                  layouts.map((layout) => routeManager.loadLayoutModule(layout.modulePath)),
                );
                const layoutHydrationMetadata = layouts.map(
                  (layout) =>
                    navigationManifest.layouts.find(
                      (entry) => entry.pattern === layout.pattern,
                    ) ?? {
                      ...getClientModuleMetadata(layout.modulePath, server.config.root),
                      serverTree: false,
                    },
                );
                const shouldHydrateLayout = layoutHydrationMetadata.some(
                  (metadata) => metadata.shouldHydrate,
                );
                const hydrationStrategies = [
                  ...(shouldHydrate && moduleMetadata.islandStrategy
                    ? [moduleMetadata.islandStrategy]
                    : []),
                  ...layoutHydrationMetadata.flatMap((metadata) =>
                    metadata.shouldHydrate && metadata.islandStrategy
                      ? [metadata.islandStrategy]
                      : [],
                  ),
                ];
                // Islands mode resolves the root's strategy as the document render does, so a
                // root that waits renders the same attributes either way (RFC 0003, section 11).
                const hydrationIslandStrategy =
                  resolveFarmServerComponentsMode(
                    readFarmServerComponentsConfig(farmApp?.getConfig() ?? options),
                  ) === "islands"
                    ? resolveFarmRouteRootStrategy(
                        route,
                        { shouldHydrate, islandStrategy: moduleMetadata.islandStrategy ?? null },
                        layouts.map((layout, index) => ({
                          pattern: layout.pattern,
                          modulePath: layout.modulePath,
                          shouldHydrate: layoutHydrationMetadata[index]?.shouldHydrate === true,
                          // Manifest entries carry it; metadata read from source does not.
                          hasIsolatedClientBoundaries:
                            (
                              layoutHydrationMetadata[index] as
                                | { hasIsolatedClientBoundaries?: boolean }
                                | undefined
                            )?.hasIsolatedClientBoundaries === true,
                          islandStrategy: layoutHydrationMetadata[index]?.islandStrategy ?? null,
                        })),
                        server.config.root,
                        true,
                      )
                    : hydrationStrategies.every((strategy) => strategy === hydrationStrategies[0])
                      ? (hydrationStrategies[0] ?? "load")
                      : "load";

                // Build search params
                const targetUrl = new URL(targetPath, "http://localhost");
                const searchParams = searchParamsToObject(targetUrl.searchParams);
                const routeContext = await resolveFarmRouteContext(farmApp.getConfig(), {
                  request: targetRequest,
                  params,
                  search: searchParams,
                  path: targetUrl.pathname,
                });
                const routeProps = await parseRouteModuleProps(routeModule as RouteModuleLike, {
                  props: withFarmRouteContext(
                    {
                      params,
                      searchParams: createFarmSearchParams(searchParams),
                      path: targetUrl.pathname,
                      middleware: middlewareMap.size > 0 ? { data: middlewareMap } : undefined,
                    },
                    routeContext,
                  ),
                  search: searchParams,
                  routePath: route.pattern,
                });

                // Collect metadata exactly the way a full-page load does:
                // static and generated interleaved per layer, deep-merged with
                // mergeMetadata so a page's openGraph extends a layout's
                // instead of replacing it. Layouts receive the params,
                // the route receives its full resolved props.
                for (const layoutModule of layoutModules) {
                  mergedMetadata = mergeMetadata(mergedMetadata, (layoutModule as any).metadata);
                  if (typeof (layoutModule as any).generateMetadata === "function") {
                    mergedMetadata = mergeMetadata(
                      mergedMetadata,
                      await (layoutModule as any).generateMetadata({ params: routeProps.params }),
                    );
                  }
                  mergedMetadata = await mergeModuleViewport(mergedMetadata, layoutModule, {
                    params: routeProps.params,
                  });
                }
                mergedMetadata = mergeMetadata(mergedMetadata, (routeModule as any).metadata);
                if (typeof (routeModule as any).generateMetadata === "function") {
                  mergedMetadata = mergeMetadata(
                    mergedMetadata,
                    await (routeModule as any).generateMetadata(routeProps),
                  );
                }
                mergedMetadata = await mergeModuleViewport(mergedMetadata, routeModule, routeProps);
                mergedMetadata = addMetadataMarkdownAlternate(
                  mergedMetadata,
                  getFarmMarkdownAlternatePath(farmApp.getConfig().md, targetRequestUrl.pathname, {
                    routePathname: (pathname) => routeManager.toRoutePathname(pathname),
                  }),
                );

                const routeSlots = await Promise.all(
                  slots.map(async (slot) => {
                    const slotModule = await routeManager.loadRouteModule(slot.route.modulePath);
                    const slotMetadata =
                      navigationManifest.slots.find(
                        (entry) =>
                          entry.name === slot.name &&
                          entry.ownerPattern === slot.ownerPattern &&
                          entry.pattern === slot.route.pattern,
                      ) ?? getClientModuleMetadata(slot.route.modulePath, server.config.root);
                    const slotContext = await resolveFarmRouteContext(farmApp.getConfig(), {
                      request: targetRequest,
                      params: slot.params,
                      search: searchParams,
                      path: targetUrl.pathname,
                    });
                    const slotProps = await parseRouteModuleProps(slotModule as RouteModuleLike, {
                      props: withFarmRouteContext(
                        {
                          params: slot.params,
                          searchParams: createFarmSearchParams(searchParams),
                          path: targetUrl.pathname,
                        },
                        slotContext,
                      ),
                      search: searchParams,
                      routePath: slot.route.pattern,
                    });

                    return {
                      name: slot.name,
                      ownerPattern: slot.ownerPattern,
                      ...(slot.ownerDirectory ? { ownerDirectory: slot.ownerDirectory } : {}),
                      containerId: slot.containerId,
                      interception: slot.interception,
                      fallback: slot.fallback,
                      modulePath: slot.route.modulePath,
                      renderModule: slotModule,
                      isClientComponent: slotMetadata.isClientComponent,
                      shouldHydrate: slotMetadata.shouldHydrate,
                      props: {
                        params: slotProps.params,
                        search: (slotProps as any).search,
                        searchParams: (slotProps as any).search,
                        ...("data" in slotProps ? { data: (slotProps as any).data } : {}),
                        ...((slotProps as any).__farmCanonicalPath
                          ? {
                              __farmCanonicalPath: (slotProps as any).__farmCanonicalPath,
                            }
                          : {}),
                        ...((slotProps as any).__farmRoutePropsResolved
                          ? { __farmRoutePropsResolved: true }
                          : {}),
                        path: targetUrl.pathname,
                      },
                    };
                  }),
                );

                // Convert absolute paths to URL paths (relative to project root)
                const projectRoot = server.config.root;
                const toUrlPath = (absolutePath: string) =>
                  toViteModuleId(absolutePath, projectRoot);

                const renderPlan = createFarmRouteRenderPlan({
                  pageShouldHydrate: shouldHydrate,
                  layoutShouldHydrate: shouldHydrateLayout,
                  islandStrategy: hydrationIslandStrategy,
                  rendering: resolveRouteRenderingConfig(routeModule as any),
                });
                // The browser names the layouts it shows by key. Those of a chain that hydrates
                // have none on their boundaries, so they go by their pattern.
                const destinationLayoutKeys = layouts.map((layout) =>
                  getFarmLayoutKey(layout.pattern, params),
                );
                const activeLayoutChain = parseFarmLayoutChainHeader(
                  request.headers.get("x-farm-layout-chain"),
                );
                const layoutStartIndex = getSharedLayoutPrefixLength(
                  activeLayoutChain,
                  layouts.map((layout, index) =>
                    shouldHydrateLayout && activeLayoutChain[index] === layout.pattern
                      ? layout.pattern
                      : destinationLayoutKeys[index]!,
                  ),
                );
                const renderer = farmApp.getServerRenderer();
                const serverTree =
                  "serverTree" in moduleMetadata && moduleMetadata.serverTree === true;
                // As the production server: a navigation shows a page before its slow content,
                // unless a root hydrates it, or it comes with route slots or defer() data.
                const streamsPage =
                  request.headers.get("f-stream") === "flush" &&
                  isReactRenderer(farmConfig.renderer) &&
                  !isClientComponent &&
                  !shouldHydrate &&
                  routeSlots.length === 0 &&
                  prepareDeferredData(routeProps).records.length === 0;
                const fragment = await _runWithMiddlewareData(middlewareMap, () =>
                  _runWithMiddlewareContext(middlewareContext, () =>
                    renderer.renderNavigationFragmentWithHead({
                      PageComponent: (routeModule as any).default,
                      LoadingComponent: (loadingModule as any)?.default,
                      pageProps: routeProps as Record<string, unknown>,
                      params,
                      layouts: layouts.map((layout, index) => ({
                        pattern: layout.pattern,
                        module: layoutModules[index] as any,
                        serverTree: layoutHydrationMetadata[index]?.serverTree,
                      })),
                      layoutStartIndex,
                      slots: routeSlots.map((slot) => ({
                        name: slot.name,
                        ownerPattern: slot.ownerPattern,
                        ownerDirectory: slot.ownerDirectory,
                        containerId: slot.containerId,
                        module: slot.renderModule as any,
                        props: {
                          ...slot.props,
                          searchParams: createFarmSearchParams(slot.props.search ?? {}),
                        },
                        shouldHydrate: slot.isClientComponent || slot.shouldHydrate,
                      })),
                      pageShouldHydrate: shouldHydrate,
                      layoutShouldHydrate: shouldHydrateLayout,
                      islandStrategy: hydrationIslandStrategy,
                      serverTree,
                      refresh: request.headers.get("x-farm-refresh") === "1",
                      stream: streamsPage,
                    }),
                  ),
                );

                // Return page data for SPA navigation
                const pageData = {
                  props: {
                    params: routeProps.params,
                    search: (routeProps as any).search,
                    searchParams: (routeProps as any).search,
                    ...("data" in routeProps ? { data: (routeProps as any).data } : {}),
                    ...((routeProps as any).__farmCanonicalPath
                      ? {
                          __farmCanonicalPath: (routeProps as any).__farmCanonicalPath,
                        }
                      : {}),
                    ...((routeProps as any).__farmRoutePropsResolved
                      ? { __farmRoutePropsResolved: true }
                      : {}),
                    // The same serialized shape a full load embeds in __FARM_PROPS__.
                    ...(middlewareMap.size > 0
                      ? { middleware: { data: Object.fromEntries(middlewareMap) } }
                      : {}),
                  },
                  canonicalPath: (routeProps as any).__farmCanonicalPath,
                  modulePath: toUrlPath(route.modulePath),
                  loadingModulePath: loadingBoundary ? toUrlPath(loadingBoundary.modulePath) : null,
                  errorPages: routeManager.getClientErrorPages(
                    targetRequestUrl.pathname,
                    route,
                    farmConfig.root,
                  ),
                  isClientComponent: routeSlots.length > 0 ? false : isClientComponent,
                  pageShouldHydrate: shouldHydrate,
                  layoutShouldHydrate: shouldHydrateLayout,
                  shouldHydrate:
                    shouldHydrate ||
                    shouldHydrateLayout ||
                    routeSlots.some((slot) => slot.isClientComponent || slot.shouldHydrate),
                  islandStrategy: hydrationIslandStrategy,
                  renderPlan,
                  fragment: {
                    html: fragment.html,
                    head: fragment.head,
                    documentShell: fragment.documentShell,
                    layoutPatterns: layouts.map((layout) => layout.pattern),
                    layoutKeys: destinationLayoutKeys,
                    opensDocument:
                      layoutStartIndex === 0 &&
                      classifyFarmDocumentPrefix(fragment.html) === "document",
                  },
                  // The full merged metadata, not a title/description
                  // projection: client navigation reconciles the same head
                  // tags a full-page load renders, so it needs the same input.
                  metadata: mergedMetadata,
                  layoutModules: layouts.map((l) => toUrlPath(l.modulePath)),
                  // The browser may not have loaded the whole manifest yet (ensureFarmManifest).
                  treeLayouts: layouts
                    .filter((_layout, index) => layoutHydrationMetadata[index]?.serverTree)
                    .map((layout) => layout.pattern),
                  // The page's modules are loaded by now, and with them the stylesheets they import.
                  stylesheets: renderer.getDevStylesheets(),
                  routeSlots: routeSlots.map(({ renderModule: _renderModule, ...slot }) => ({
                    ...slot,
                    modulePath: toUrlPath(slot.modulePath),
                  })),
                  interception: routeSlots.some((slot) => slot.interception)
                    ? {
                        from: interceptFromHeader,
                        slots: routeSlots
                          .filter((slot) => slot.interception)
                          .map((slot) => slot.name),
                      }
                    : undefined,
                  i18n: getFarmI18nClientSnapshot(),
                  theme: farmConfig.theme.enabled ? getFarmTheme() : undefined,
                };

                if (fragment.rest) {
                  // The data and the shell, then each flush of the page (readFarmPageDataStream).
                  const token = createFarmFlushToken();
                  const body = fragment.rest.pipeThrough(
                    new TransformStream<string, string>({
                      start(controller) {
                        controller.enqueue(JSON.stringify(pageData) + farmFlushMarker(token));
                      },
                      transform(flush, controller) {
                        controller.enqueue(flush + farmFlushMarker(token));
                      },
                    }),
                  );
                  await sendWebResponse(
                    res,
                    new Response(body.pipeThrough(new TextEncoderStream()), {
                      headers: {
                        "Content-Type": "application/x-farm-page-stream",
                        "Cache-Control": "private, no-store",
                        "X-Farm-Navigation": "html-fragment",
                        "F-Flush": token,
                        [FARM_DEPLOYMENT_ID_HEADER]: farmConfig.deploymentId,
                      },
                    }),
                  );
                  return;
                }
                await sendWebResponse(
                  res,
                  createDeferredDataResponse(
                    pageData,
                    {
                      status: 200,
                      headers: {
                        "Cache-Control": getFarmFragmentCacheControl(renderPlan),
                        "X-Farm-Navigation": "html-fragment",
                        Vary: "X-Farm-Layout-Chain, F-Stream",
                        [FARM_DEPLOYMENT_ID_HEADER]: farmConfig.deploymentId,
                      },
                    },
                    {
                      onError(error, id) {
                        logger.error(`Deferred route data ${id} failed: ${error}`);
                      },
                    },
                  ),
                );
                return;
              });
              return;
            } catch (error) {
              // redirect() is control flow: the navigation continues at its target.
              const redirect = renderedRequest
                ? await farmApp.getServerRenderer().resolvePageDataRedirect(renderedRequest, error)
                : null;
              if (redirect && !res.headersSent) {
                await sendFarmPageDataRedirect(res, redirect, farmConfig.deploymentId);
                return;
              }
              const failure = resolveFarmPageDataFailure(error);
              if (failure.status >= 500) {
                await emitPluginError("page-data", error, {
                  path: targetPath,
                });
                console.error("[Farm.js] Page data error:", error);
              }
              res.statusCode = failure.status;
              res.setHeader("Content-Type", "application/json");
              res.end(JSON.stringify(failure.payload));
              return;
            }
          }

          const startTime = Date.now();
          const method = req.method || "GET";
          const urlPath = req.url || "/";
          const requestedPathname = _resolveCachedFarmRequestURL(req as FarmRequest, {
            trustProxy: currentServerConfig.trustProxy,
          }).pathname;
          const routeManager = farmApp.getRouteManager();
          const hasBeforeRequestHook = pm?.hasHook("beforeRequest") ?? false;
          const hasAfterResponseHook = pm?.hasHook("afterResponse") ?? false;
          const hasHTMLTransformHook =
            (pm?.hasHook("transformHTML") ?? false) || (pm?.hasHook("afterRender") ?? false);
          const opensRuntimeSession = pm ? opensFarmDevRuntimeSession(pm) : false;
          const hasRuntimeAfterHook = pm?.hasRuntimeHook("after") ?? false;

          // `runtime.before` may return a replacement Request, and the page has
          // to be routed on whatever the session yields: that is what
          // `runRuntimeRequest` does in the production entry, where the routed
          // request is the session's. So the session opens before the route is
          // resolved. The session options, and the router and render hooks, still
          // describe the requested route, because production computes them from the
          // incoming request too.
          // What the renderer serves without a route (llms.txt, robots.txt, sitemap.xml, the
          // default MCP server) is reported by its fixed path; see route-label.ts.
          const pageBuiltInRouteLabel = (pathname: string) => {
            const routePathname = stripFarmBasePath(pathname, farmConfig.basePath);
            const mcpLabel = resolveFarmMCPRouteLabel(routePathname, apiServerBasePath);
            if (mcpLabel) return mcpLabel;
            if (farmAgentGeneratedPaths(farmConfig).includes(routePathname)) return routePathname;
            return routePathname === FARM_DEFAULT_MCP_PATH &&
              farmApp.getServerRenderer().getDefaultMCPServer()
              ? FARM_DEFAULT_MCP_PATH
              : null;
          };
          const pageRuntimeOptions = (pathname: string): FarmPluginRuntimeRequestOptions => {
            const match = routeManager.matchRoute(pathname);
            return {
              kind: "page",
              route: setFarmRouteLabel(
                {
                  pathname,
                  pattern: match?.route?.pattern || null,
                  params: match?.params || {},
                },
                match?.route ? null : pageBuiltInRouteLabel(pathname),
              ),
            };
          };
          let runtimeSession: FarmPluginRuntimeSession | undefined;
          let pathname = requestedPathname;
          if (pm && opensRuntimeSession) {
            try {
              // The renderer answers an app metadata route here too; production classes it as
              // an asset. A config rewrite never starts from one, since a local route wins.
              const metadataRoute =
                configRewriteSource === undefined ? matchAppMetadataRoute(requestedPathname) : null;
              // A config rewrite's session opens on the requested URL, with the route that URL
              // matches, and runtime.before runs again on the destination with the destination's
              // route and the same ctx, as on production's re-entry. requestedPathname is the
              // destination's here.
              const sessionOptions: FarmPluginRuntimeRequestOptions = metadataRoute
                ? { kind: "asset", route: { pathname: requestedPathname, ...metadataRoute } }
                : pageRuntimeOptions(
                    configRewriteSource === undefined ? requestedPathname : requestedPagePathname,
                  );
              runtimeSession = await pm.beginRuntimeRequest(
                createRequestFromNodeRequest(req, new URL(configRewriteSource ?? fullUrl)),
                sessionOptions,
              );
              // The router and render hooks run once runtime.before let the request through,
              // and before a config rewrite's runtime.before. They describe the URL as
              // requested even when runtime.before replaced the Request, as production takes
              // their route from the incoming request; the page is still routed on the
              // replacement below. A hook that throws fails the session below.
              if (!runtimeSession.response) await runFarmDevPageHooks();
              const routedRequest =
                runtimeSession.response ??
                (configRewriteSource === undefined
                  ? runtimeSession.request
                  : await pm.runRuntimeBeforeForRewrite(
                      runtimeSession.request,
                      createRequestFromNodeRequest(req, new URL(fullUrl)),
                      pageRuntimeOptions(requestedPathname),
                    ));

              if (routedRequest instanceof Response) {
                const response = await pm.endRuntimeRequest(runtimeSession, routedRequest);
                await sendWebResponse(res, response);
                return;
              }
              pm.copyRequestContext(routedRequest, req);
              applyWebRequestToNodeRequest(routedRequest, req);
              pathname = new URL(routedRequest.url).pathname;
            } catch (error) {
              // runtime.error and onError observe a hook failure once: the runtime reported a
              // throw from opening or ending the session, and a router or render hook, or a
              // rewrite's runtime.before, fails the session here.
              if (runtimeSession) await pm.failRuntimeRequest(runtimeSession, error);
              sendFarmDevRuntimeHookError(res, runtimeHookErrorAnswersJSON);
              return;
            }
          }

          // A router or render hook that throws fails the page as a throwing runtime hook does,
          // as in production, where these hooks run inside the runtime request: runtime.error
          // observes it, onError gets it once as the "runtime" phase, no runtime.after runs,
          // and the page answers the runtime hook 500.
          const failPageHook = async (error: unknown): Promise<void> => {
            logResponse(method, urlPath, 500, Date.now() - startTime, "PAGE");
            if (runtimeSession) {
              await pm!.failRuntimeRequest(runtimeSession, error);
            } else {
              // No session to fail (no plugin has runtime request hooks): report what the
              // runtime would, as production does.
              await emitPluginError("runtime", error, {
                kind: "page",
                pathname,
                durationMs: Date.now() - startTime,
              });
            }
            if (!res.headersSent) sendFarmDevRuntimeHookError(res, runtimeHookErrorAnswersJSON);
          };

          // Without a runtime session the hooks have not run yet. As in production, they run
          // before app middleware, which may then answer the request itself.
          if (!runtimeSession) {
            try {
              await runFarmDevPageHooks();
            } catch (error) {
              await failPageHook(error);
              return;
            }
          }

          // Runtime response transforms need the complete byte stream, including
          // responses completed by middleware or beforeRequest hooks.
          const shouldInterceptResponse = Boolean(
            pm &&
            (hasAfterResponseHook ||
              hasHTMLTransformHook ||
              (runtimeSession && hasRuntimeAfterHook)),
          );
          const responseInterceptor =
            pm && shouldInterceptResponse
              ? interceptFarmDevPageResponse({
                  req,
                  res,
                  pm,
                  runtimeSession,
                  hasRuntimeAfterHook,
                  hasAfterResponseHook,
                  hasHTMLTransformHook,
                  // render.html gets the render info render.before got.
                  renderPayload: pageHookRoute().render,
                  method,
                  urlPath,
                  pathname,
                  startTime,
                  logResponse,
                  emitError: (error) => emitPluginError("response-end", error, { pathname }),
                  jsonError: runtimeHookErrorAnswersJSON,
                })
              : undefined;

          // As in production, a middleware throw inside a runtime session is the runtime's to
          // report, once, as the "runtime" phase.
          let middlewareFailed = false;
          try {
            if (middlewareManager?.hasMiddleware()) {
              const middlewareRequest = createRequestFromNodeRequest(req, new URL(fullUrl));
              const handled = await runFarmMiddlewareWithNavigation(
                farmApp.getServerRenderer(),
                middlewareRequest,
                req,
                res,
                () => middlewareManager!.execute(req, res),
              ).catch((error: unknown) => {
                middlewareFailed = true;
                throw error;
              });
              if (handled) {
                if (!responseInterceptor?.isEnded()) {
                  const duration = Date.now() - startTime;
                  logResponse(method, urlPath, res.statusCode || 200, duration, "PAGE");
                }
                return; // Middleware handled the response
              }
            }

            // Run beforeRequest hooks
            if (pm && hasBeforeRequestHook) {
              await pm.runHookParallelFiltered(
                "beforeRequest",
                (plugin) => !isFarmConfigRoutePlugin(plugin),
                req,
                res,
              );
            }

            if (res.writableEnded || responseInterceptor?.isEnded()) {
              if (!responseInterceptor?.isEnded()) {
                const duration = Date.now() - startTime;
                logResponse(method, urlPath, res.statusCode || 200, duration, "PAGE");
              }
              return;
            }

            // A middleware ctx.rewrite() to an API route is answered by that route, inside this
            // request's runtime session, as the production entry routes the rewritten request.
            const routedPathname = resolveFarmRequestURL(req as FarmRequest, {
              trustProxy: currentServerConfig.trustProxy,
            }).pathname;
            if (
              routedPathname !== pathname &&
              (apiRouteManager.matchRoute(routedPathname) ||
                isFarmAPIPathname(routedPathname, apiServerBasePath))
            ) {
              responseInterceptor?.release();
              await dispatchAPIRequest({ method, urlPath, pathname, startTime, runtimeSession });
              return;
            }

            // Note: __FARM_PROPS__ is set by the renderer with actual page props (params, searchParams)

            const renderer = farmApp.getServerRenderer();
            await renderer.renderPage(req as any, res as any);
            if (!shouldInterceptResponse) {
              logResponse(method, urlPath, res.statusCode || 200, Date.now() - startTime, "PAGE");
            }
          } catch (error) {
            // Log error response
            const duration = Date.now() - startTime;
            logResponse(method, urlPath, 500, duration, "PAGE");
            if (pm && runtimeSession) {
              if (middlewareFailed) {
                // A middleware throw is answered inside the runtime request, as production's
                // reportError reports it: runtime.after still runs on the 500, and a throw
                // there is reported too.
                await pm.reportRuntimeRequestError(runtimeSession, error);
              } else {
                // The renderer answers a page that throws with its error page, a 500
                // runtime.after sees, so what throws here is a hook around the render
                // (beforeRequest, say) or the renderer itself. Production runs both inside the
                // runtime request, so the throw fails it: runtime.error and onError observe it
                // once, as the "runtime" phase, runtime.after does not run, and the page answers
                // the runtime hook 500.
                await pm.failRuntimeRequest(runtimeSession, error);
                if (!res.headersSent && !responseInterceptor?.isEnded()) {
                  responseInterceptor?.release();
                  console.error("[FARM] Page error:", error);
                  sendFarmDevRuntimeHookError(res, runtimeHookErrorAnswersJSON);
                  return;
                }
              }
            } else {
              await emitPluginError("render-page", error, { pathname });
            }
            // With `renderer: false` no error page renders: answer the JSON 500 production
            // answers (a throwing middleware, say), not Vite's HTML error page.
            if (rendererDisabled && !res.headersSent) {
              sendFarmDevErrorJSON(res);
              return;
            }
            sendDevErrorPage(error);
          }
        }),
      );
      // The handler just registered, so the post hook below can route a deferred dotted path.
      const farmRequestMiddleware = farmMiddlewares.stack.at(-1)
        ?.handle as Connect.NextHandleFunction;

      // What Farm passed on is Vite's (modules, /@vite/*, /@fs/*, public files): give it the CORS
      // policy Vite would have, unless a later plugin turned Vite's own back on.
      if (farmOwnsDevCors && viteServer.config.server.cors === false) {
        farmMiddlewares.use(createFarmDevViteCorsMiddleware());
      }

      // A dotted path that no route or file answered falls through to Vite, whose 404 has an
      // empty body. The post hook runs after Vite's module and static-file middleware, so only
      // true misses reach it: route them as production does, where middleware runs and the
      // not-found page (or, with `renderer: false`, the JSON miss) answers.
      return () => {
        farmPostMiddlewares.use((req, res, next) => {
          if (res.headersSent || res.writableEnded) return next();
          // Vite's SPA fallback may have rewritten req.url to /index.html by now.
          const deferredUrl = deferredDottedRequests.get(req);
          if (deferredUrl !== undefined) {
            req.url = deferredUrl;
            return farmRequestMiddleware(req, res, next);
          }
          if (!rendererDisabled) return next();
          const requested = (req as { originalUrl?: string }).originalUrl ?? req.url ?? "/";
          const pathname = parseFarmRequestTarget(requested, "http://localhost").pathname;
          res.statusCode = 404;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: "Not found", pathname }));
        });
      };
    },

    async resolveId(id, importer, resolveOptions) {
      // A Farm runtime module the transform below anchored at Farm's own install.
      if (id.startsWith(FARM_RUNTIME_MODULE_PREFIX)) {
        return this.resolve(id.slice(FARM_RUNTIME_MODULE_PREFIX.length), getFarmCoreFile(), {
          ...resolveOptions,
          skipSelf: true,
        });
      }
      // The island transform imports Farm's runtime into client components, including ones in a
      // workspace package's source that does not depend on Farm: those resolve from the app.
      if (id.startsWith("@farm.js/core/internal/") && importer && isOutsideAppRoot(importer)) {
        const root = (farmApp?.getConfig().root || server?.config.root || options.root)!;
        return this.resolve(id, path.join(root, "package.json"), {
          ...resolveOptions,
          skipSelf: true,
        });
      }

      if (typeof fontImports.resolveId === "function") {
        const fontId = await fontImports.resolveId.call(this, id, importer, resolveOptions);
        if (fontId) return fontId;
      }

      if (typeof imageImports.resolveId === "function") {
        const imageId = await imageImports.resolveId.call(this, id, importer, resolveOptions);
        if (imageId) return imageId;
      }

      if (parseProgrammaticRouteModuleId(id)) {
        return id;
      }

      if (isFarmClientVirtualId(id) || id === FARM_DEV_CLIENT_BOOT_ID) {
        return id;
      }

      if (id === "/@farm/server") {
        return id;
      }

      // Virtual manifest module - TanStack Start pattern
      if (id === "virtual:farm-manifest" || id === "/@farm/manifest") {
        return "/@farm/manifest";
      }
    },

    async load(id, loadOptions) {
      if (pendingClientSetup && !loadOptions?.ssr && !farmSetupContext.getStore()) {
        await pendingClientSetup;
      }
      if (isFarmServerFnBoundaryId(id) && islandsServerFns()) {
        // The "use server" boundary of a module whose server functions were found without a
        // directive. Its exports come from the source on disk, never from the request.
        const file = id.split("?", 1)[0]!;
        this.addWatchFile(file);
        const source = await fs.promises.readFile(file, "utf8");
        return createFarmServerFnBoundaryModule(source, file) ?? "export {};\n";
      }

      if (typeof fontImports.load === "function") {
        const fontModule = await fontImports.load.call(this, id, loadOptions);
        if (fontModule) return fontModule;
      }

      if (typeof imageImports.load === "function") {
        const imageModule = await imageImports.load.call(this, id, loadOptions);
        if (imageModule) return imageModule;
      }

      if (parseProgrammaticRouteModuleId(id)) {
        const renderer = farmApp?.getConfig().renderer || resolveFarmRenderer(options.renderer);
        const root = server?.config.root || options.root;
        if (isClientEnvironment(this, loadOptions)) {
          return generateProgrammaticClientRouteModuleForId(
            id,
            root,
            renderer,
            getProgrammaticClientRoutes(),
            (file) => this.addWatchFile(file),
          );
        }
        return generateProgrammaticRouteModule(id, root, renderer);
      }

      if (id === FARM_DEV_CLIENT_BOOT_ID) {
        return FARM_DEV_CLIENT_BOOT_MODULE;
      }

      if (isFarmClientVirtualId(id)) {
        const resolvedConfig = farmApp?.getConfig();
        const renderer = resolvedConfig?.renderer || resolveFarmRenderer(options.renderer);
        const integrations = resolvedConfig?.integrations || options.integrations;
        const root = resolvedConfig?.root || server?.config.root || process.cwd();
        const docs = resolvedConfig?.docs;
        const adapterOwnsDocsRuntime = hasFarmDocsRuntimeAdapter(docs);
        const devtools = resolvedConfig?.devtools ?? resolveFarmDevtoolsConfig(false, "production");
        const [docsRuntime, docsSearchRuntime, devtoolsClientRuntime] = await Promise.all([
          docs?.enabled ? loadFarmDocsDevRuntime() : null,
          docs?.enabled && !adapterOwnsDocsRuntime ? loadFarmDocsSearchDevRuntime() : null,
          devtools.enabled ? loadFarmDevtoolsClientRuntime() : null,
        ]);
        const docsSearchEnabled = docsSearchRuntime?.isFarmDocsSearchEnabled(docs) ?? false;
        const generatedDocsSearchRuntime = docsSearchRuntime
          ? docsSearchRuntime.generateFarmDocsSearchClientRuntime(
              docsSearchEnabled,
              docsSearchEnabled
                ? docsSearchRuntime.resolveFarmDocsSearchClientModule(root)
                : undefined,
            )
          : EMPTY_FARM_DOCS_SEARCH_CLIENT_RUNTIME;
        const generatedDevtoolsClientRuntime = devtoolsClientRuntime
          ? devtoolsClientRuntime.generateFarmDevtoolsClientRuntime(devtools)
          : "";
        const generatedDevIndicatorsClientRuntime = farmApp
          ? generateFarmDevIndicatorsClientRuntime(farmApp.getConfig().devIndicators)
          : "";
        // Every renderer, as the server render and the production entry wrap pages: a page
        // rendered inside a provider on the server hydrates inside it too.
        const integrationProviders = getIntegrationProviders(integrations);
        const isolatedHydrationMode = resolveFarmIsolatedClientHydrationMode(
          resolvedConfig?.experimental?.isolatedClientHydration,
          {
            serverComponents:
              resolveFarmServerComponentsMode(readFarmServerComponentsConfig(resolvedConfig)) ===
              "rsc",
            hasUnsupportedIntegrationProvider: integrationProviders
              .filter((provider) => provider.component || provider.type === "clerk")
              .some((provider) => !providerSupportsIslands(provider)),
          },
        );

        return generateClientCode(
          integrationProviders,
          [
            ...getIntegrationDocumentNavigationMatchers(integrations),
            ...(docsRuntime?.getFarmDocsDocumentNavigationMatchers(docs) ?? []),
          ],
          generatedDocsSearchRuntime,
          `${generatedDevtoolsClientRuntime}\n${generatedDevIndicatorsClientRuntime}`,
          resolvedConfig?.plugins || [],
          root,
          resolvedConfig?.srcDir || options.srcDir || "src",
          resolvedConfig?.publicRuntimeConfig || options.publicRuntimeConfig,
          adapterOwnsDocsRuntime ? getFarmDocsAdapterUIModule(docs?.adapter) : undefined,
          renderer,
          isolatedHydrationMode === "enabled" ||
            (isReactRenderer(renderer) &&
              ((
                options.isolatedClientBoundaryModules ??
                farmApp?.getRouteManager().getIsolatedClientBoundaryModules(root)
              )?.size > 0 ||
                // A layout tree needs the runtime too, in an app without islands.
                farmApp?.getRouteManager().hasServerTreeLayouts(root) === true)),
          resolvedConfig?.trailingSlash ?? false,
          resolvedConfig?.basePath ?? "/",
          generateClientCachePersistenceCode(
            resolveFarmClientCacheAdapterEntry(root, resolvedConfig?.cache),
          ),
          adapterOwnsDocsRuntime ? getFarmDocsAdapterConfigModule(docs) : undefined,
          resolveFarmServerComponentsMode(readFarmServerComponentsConfig(resolvedConfig)) ===
            "islands",
        );
      }

      if (id === "/@farm/server") {
        return generateServerCode();
      }

      // The development client route manifest (FARM_DEV_CLIENT_MANIFEST_MODULE)
      if (id === "/@farm/manifest") {
        const routeManager = farmApp?.getRouteManager();
        if (!routeManager) {
          return `
export const getManifest = () => ({
  routes: {},
  layouts: {},
  slots: [],
  clientEntry: "/@farm/client.js",
  sharedAssets: []
});
`;
        }

        const globalStylesheetHref = resolveDevGlobalStylesheetHref(
          server.config.root,
          farmApp?.getConfig().srcDir,
        );
        const code = generateFarmDevClientManifestModule(
          routeManager.generateClientManifest(server.config.root),
          {
            sharedAssets: globalStylesheetHref
              ? [{ tag: "link", attrs: { rel: "stylesheet", href: globalStylesheetHref } }]
              : [],
          },
        );

        // A source map would repeat the manifest several times over.
        return {
          code,
          map: { mappings: "" },
        };
      }
    },

    async transform(code, id, transformOptions) {
      if (pendingClientSetup && !transformOptions?.ssr && !farmSetupContext.getStore()) {
        await pendingClientSetup;
      }
      // How the runtime imports Farm adds below are written. A development server module outside
      // the app root imports them from Farm's own install (see FARM_RUNTIME_MODULE_PREFIX). Builds
      // and the browser keep the package specifier, which the resolveId hook resolves from the
      // app, so the browser shares the copy Vite pre-bundles for the app's own modules.
      const runtimeModule =
        !isBuild && transformOptions?.ssr === true && isOutsideAppRoot(id)
          ? toFarmRuntimeModuleId
          : undefined;
      // Islands mode: `"use server"` modules register as actions on the server and become stubs in
      // the browser (RFC 0003). The RSC engine has its own transform.
      const actionConfig = (farmApp?.getConfig() ?? options) as FarmVitePluginOptions;
      // Islands mode: a server module's imports of package client components point at their
      // client references, so they render as islands, as RSC renders them as client references.
      // Farm's own runtime modules are a dependency's, as an installed copy's are: a linked copy
      // would otherwise have each of its chunks parsed by these analyses on the first render.
      // Nor is Farm's browser entry a server module: a reference for its router was written when
      // the browser asked for the entry, and Vite reloaded the page for the new file.
      let rewrotePackageImports = false;
      if (
        resolveFarmServerComponentsMode(readFarmServerComponentsConfig(actionConfig)) ===
          "islands" &&
        ((!id.includes("/node_modules/") && !isFarmCoreModule(id)) ||
          (transformOptions?.ssr === true && farmReactServerFiles.has(id.split("?", 1)[0]!))) &&
        !id.startsWith("\0") &&
        !isFarmClientVirtualId(id) &&
        /\.[cm]?[jt]sx?(?:$|\?)/.test(id) &&
        !hasUseClientDirective(code)
      ) {
        const file = id.split("?", 1)[0]!;
        const projectRoot = actionConfig.root || server?.config.root || process.cwd();
        // A build's plan already read, parsed and resolved most of what these analyses ask, and
        // in its snapshot they parse this module once between them.
        const buildSnapshot = isBuild ? options.sourceSnapshot : undefined;
        const rewrite = () => {
          // Server code only: a package's `react-server` build, as React Server Components resolve
          // it, and the files that build reaches.
          if (transformOptions?.ssr === true) {
            if (farmReactServerFiles.has(file)) {
              for (const child of farmRelativeImportFiles(code, file))
                farmReactServerFiles.add(child);
            }
            // A module client code also reaches stays client code, as it is in React Server
            // Components' client graph: its packages keep their default build.
            const srcDir = actionConfig.srcDir || "src";
            const clientReachable =
              isBuild &&
              buildClientReachableModules &&
              buildClientReachableModules.srcDir === srcDir &&
              buildClientReachableModules.projectRoot === projectRoot
                ? buildClientReachableModules.modules
                : (() => {
                    const modules = getFarmClientReachableModules(
                      path.resolve(projectRoot, srcDir),
                      projectRoot,
                    );
                    if (isBuild) {
                      buildClientReachableModules = { srcDir, projectRoot, modules };
                    }
                    return modules;
                  })();
            const serverModule =
              farmReactServerFiles.has(file) || !clientReachable.has(path.resolve(file));
            const reactServer = !serverModule
              ? null
              : rewriteFarmReactServerImports({
                  code,
                  file,
                  reference: (specifier, exportName) =>
                    ensureFarmPackageClientReference(projectRoot, specifier, exportName, file),
                  onServerFile: (serverFile) => farmReactServerFiles.add(serverFile),
                });
            if (reactServer !== null) {
              code = reactServer;
              rewrotePackageImports = true;
            }
            // The package's own `"use client"` modules render through their client references.
            const internal = farmReactServerFiles.has(file)
              ? rewriteFarmReactServerClientModuleImports({
                  code,
                  file,
                  reference: (clientFile) =>
                    ensureFarmInternalClientReference(projectRoot, clientFile),
                })
              : null;
            if (internal !== null) {
              code = internal;
              rewrotePackageImports = true;
            }
          }
          const rewritePackageImports = (source: string) =>
            rewriteFarmPackageClientImports({
              code: source,
              file,
              root: projectRoot,
              isClientPackage: (specifier) =>
                isFarmPackageClientBoundary(file, specifier, projectRoot),
            });
          // Each module that imports a package would otherwise read the package's whole entry graph.
          const source = code;
          const referenced = inspectPackages(() => rewritePackageImports(source));
          if (referenced !== null) {
            code = referenced;
            rewrotePackageImports = true;
          }
          // Server code only: in the browser React's own cache is the one RSC has there too.
          if (transformOptions?.ssr === true) {
            const cached = rewriteFarmReactCacheImport(
              code,
              file,
              runtimeModule?.(FARM_REACT_CACHE_MODULE),
            );
            if (cached !== null) {
              code = cached;
              rewrotePackageImports = true;
            }
          }
        };
        if (buildSnapshot) withFarmSourceSnapshotOf(buildSnapshot, rewrite);
        else rewrite();
      }
      if (
        islandsServerFns() &&
        !isFarmServerFnBoundaryId(id) &&
        !id.includes("/node_modules/") &&
        /\.[cm]?[jt]sx?(?:$|\?)/.test(id)
      ) {
        // A module that exports createServerFn or createServerQuery: on the server its server
        // functions register through a "use server" boundary; in the browser they become
        // references. An explicit "use server" module keeps its directive and goes on below.
        const serverFns = transformFarmServerFns(code, id, {
          environment: transformOptions?.ssr === true ? "rsc" : "client",
        });
        if (serverFns) {
          if (!serverFns.code.includes("use server")) return { code: serverFns.code, map: null };
          code = serverFns.code;
        }
      }
      const actionsMode = islxActionsMode();
      if (
        actionsMode !== null &&
        code.includes("use server") &&
        !id.includes("/node_modules/") &&
        /\.[cm]?[jt]sx?(?:$|\?)/.test(id)
      ) {
        // A `"use server"` module, or an inline `"use server"` function in a server component.
        const file = id.split("?", 1)[0]!;
        const actionModule = transformFarmFormActionModule({
          code,
          id,
          root: actionConfig.root || server?.config.root || process.cwd(),
          ssr: transformOptions?.ssr === true,
          // Parsed by file type: page components are TSX.
          parse: (source) => (parseSync(file, source) as { program: unknown }).program as never,
          runtimeModule,
          runtime: actionsMode,
        });
        if (actionModule) {
          return { code: actionModule, map: null, meta: FARM_SERVER_ACTION_MODULE_META };
        }
      }
      if (!transformOptions?.ssr) {
        // The docs config module reaches the browser for adapter hydration: without credentials.
        const docsConfigModule = getFarmDocsAdapterConfigModule(farmApp?.getConfig()?.docs);
        if (isFarmDocsClientConfigModule(id, docsConfigModule)) {
          const redacted = redactFarmDocsClientConfig(code, id.split("?")[0]);
          if (redacted !== null) return { code: redacted, map: null };
        }
      }
      if (!transformOptions?.ssr) {
        const currentConfig = (farmApp?.getConfig() ?? options) as FarmVitePluginOptions;
        if (
          (currentConfig.experimental?.serverActions !== true || !serverFnTransformActive) &&
          !islandsServerFns()
        ) {
          // Without the server-function transform there is no client stub for
          // server queries: bundling the defining module into the browser
          // executes the server handler there. Fail with an actionable
          // boundary error instead of Vite's Node-builtin externalization
          // failure at runtime. The flag alone is not enough: only the
          // @farm.js/plugin/rsc transform makes client imports safe.
          const violation = findClientServerFnViolation(code, id);
          if (violation) {
            const locate = createFarmSourceLocator(code, () => this.getCombinedSourcemap());
            this.error(
              formatFarmDiagnostic(
                createServerFnBoundaryDiagnostic(violation, id, locate(violation.start)),
                currentConfig.root,
              ),
            );
          }
        }
        // Only islx's actions and @farm.js/plugin/rsc turn a "use server" module into references.
        if (islxActionsMode() === null && !serverFnTransformActive) {
          const directive = findUseServerDirective(code, id);
          if (directive) {
            const locate = createFarmSourceLocator(code, () => this.getCombinedSourcemap());
            const message = formatFarmDiagnostic(
              createUseServerBoundaryDiagnostic(directive, id, locate(directive.start)),
              currentConfig.root,
            );
            // Tree shaking may drop the code, so a build waits for its output to fail.
            const known = clientUseServerModules.get(id);
            if (!isBuild && known?.message !== message) logger.warn(message);
            clientUseServerModules.set(id, { message, inline: directive.inline });
          }
        }
      }

      if (
        transformOptions?.ssr &&
        !rendererDisabled &&
        islxActionsMode() === null &&
        !serverFnTransformActive
      ) {
        warnServerActionsOffOnce(id, code, farmApp?.getConfig() ?? options);
      }

      if (!transformOptions?.ssr && shouldInspectClientBoundary(id, code)) {
        await warnClientBoundaryOnce(this, id, code, farmApp?.getConfig() ?? options);
      }

      if (typeof imageImports.transform === "function") {
        const imageModule = await imageImports.transform.call(this, code, id, transformOptions);
        if (imageModule) return imageModule;
      }

      let transformedCode = code;
      let transformed = rewrotePackageImports;

      if (typeof fontImports.transform === "function") {
        const fontResult = await fontImports.transform.call(
          this,
          transformedCode,
          id,
          transformOptions,
        );
        const fontCode = typeof fontResult === "string" ? fontResult : fontResult?.code?.toString();
        if (fontCode) {
          transformedCode = fontCode;
          transformed = true;
        }
      }

      if (transformOptions?.ssr && server) {
        const rewrittenImports = rewriteEarlySsrRelativeImports({
          code: transformedCode,
          id,
          root: server.config.root,
          parse: (source) => this.parse(source) as unknown as FarmModuleAstNode,
        });
        if (rewrittenImports) {
          transformedCode = rewrittenImports;
          transformed = true;
        }
      }

      if (hasUseClientDirective(transformedCode)) {
        const clientBoundarySource = transformedCode;
        const moduleInfo = this.getModuleInfo(id);
        if (moduleInfo) {
          (moduleInfo as any).isClientComponent = true;
        }

        transformedCode = stripUseClientDirective(transformedCode);
        transformed = true;

        const currentConfig = (farmApp?.getConfig() ?? options) as FarmVitePluginOptions;
        let isolatedModuleReference: string | null = null;
        let rendererIslandModule = false;
        const root = currentConfig.root || server?.config.root || process.cwd();
        const cleanId = id.split("?", 1)[0];
        const selectedIsolatedModules =
          options.isolatedClientBoundaryModules ??
          farmApp?.getRouteManager().getIsolatedClientBoundaryModules(root);
        // The plan selects a boundary when the experiment is enabled or when an
        // async server page or layout renders it (those islands do not depend
        // on the experiment).
        const selectedForIsolatedHydration =
          selectedIsolatedModules?.has(path.resolve(cleanId)) === true;
        if (
          isReactRenderer(resolveFarmRenderer(currentConfig.renderer)) &&
          selectedForIsolatedHydration &&
          (isIsolatableClientBoundarySource(clientBoundarySource) ||
            // A generated client reference, whose marker comment compiled TSX no longer has.
            cleanId.replace(/\\/g, "/").includes(FARM_CLIENT_REFERENCE_DIRECTORY))
        ) {
          isolatedModuleReference = toViteModuleId(cleanId, root);
          // The browser imports the island by this URL, not from an importer Vite resolved for it,
          // so a module outside `server.fs.allow` (a linked workspace source) needs the grant.
          if (transformOptions?.ssr === true) server?.environments.client.addSafeModule(cleanId);
          const islandsMode =
            resolveFarmServerComponentsMode(readFarmServerComponentsConfig(currentConfig)) ===
            "islands";
          const explicitStrategy = getIslandStrategyExport(clientBoundarySource);
          // Islands mode: a module that sets no strategy waits for an interaction when its code
          // provably does nothing before one (RFC 0003, section 11).
          const inference =
            islandsMode && explicitStrategy === null
              ? inferFarmIslandStrategy(cleanId, root)
              : null;
          if (inference) {
            for (const file of inference.files) {
              if (file !== path.resolve(cleanId)) this.addWatchFile(file);
              recordFarmIslandInferenceDependency(file, cleanId);
            }
          }
          const transformedBoundary = transformIsolatedClientBoundaryModule({
            code: transformedCode,
            moduleReference: isolatedModuleReference,
            islandStrategy: explicitStrategy ?? "load",
            parse: (source) => this.parse(source) as unknown as FarmModuleAstNode,
            slots: islandsMode,
            browser: transformOptions?.ssr !== true,
            inferredInteraction: inference?.strategy === "interaction",
            runtimeModule,
          });
          if (!transformedBoundary) {
            this.error(
              `[Farm.js] Could not compile isolated client boundary ${cleanId}. ` +
                `Use experimental.isolatedClientHydration = "analyze" to inspect eligibility ` +
                `or "off" to retain route-wide hydration.`,
            );
          }
          transformedCode = transformedBoundary;
        } else if (
          selectedForIsolatedHydration &&
          usesFarmRendererIslands(currentConfig) &&
          (isIsolatableClientBoundarySource(clientBoundarySource) ||
            cleanId.replace(/\\/g, "/").includes(FARM_CLIENT_REFERENCE_DIRECTORY))
        ) {
          // A renderer that declares `islands` (RFC 0012): the server graph wraps each export with
          // the renderer's withIsland, and the browser imports the module as written.
          rendererIslandModule = true;
          if (transformOptions?.ssr === true) {
            server?.environments.client.addSafeModule(cleanId);
            const renderer = resolveFarmRenderer(currentConfig.renderer);
            const transformedBoundary = transformIsolatedClientBoundaryModule({
              code: transformedCode,
              moduleReference: toViteModuleId(cleanId, root),
              islandStrategy: getIslandStrategyExport(clientBoundarySource) ?? "load",
              parse: (source) => this.parse(source) as unknown as FarmModuleAstNode,
              withIsland: renderer.server,
            });
            if (!transformedBoundary) {
              this.error(
                `[Farm.js] Could not compile the island module ${cleanId} for renderer ` +
                  `\`${renderer.name}\`. Set experimental.isolatedClientHydration = "off" to ` +
                  `hydrate its routes whole.`,
              );
            }
            transformedCode = transformedBoundary;
          }
        }

        // Store client component for later injection
        if (!farmApp) {
          return {
            code: transformedCode,
            map: null,
          };
        }

        const clientComponents = (farmApp as any).__clientComponents__ || new Set();
        clientComponents.add(id);
        (farmApp as any).__clientComponents__ = clientComponents;

        // Add HMR support for client components
        // This ensures React re-renders when the component updates
        const isolatedHmrUpdate = isolatedModuleReference
          ? `
    if (
      newModule &&
      newModule.__farm_client_boundary_originals__ &&
      window.__FARM_ISOLATED_HYDRATION_RUNTIME__
    ) {
      window.__FARM_ISOLATED_HYDRATION_RUNTIME__.updateModule(
        ${JSON.stringify(isolatedModuleReference)},
        newModule,
      );
      return;
    }`
          : "";
        // Re-rendering the whole root on every edit only makes sense for a
        // renderer that diffs the result against the live DOM. On Solid and
        // Svelte `render()` tears the tree down and rebuilds it, so a one
        // character change in any client component would wipe the page's
        // state. Those renderers ship their own HMR integration (solid-refresh
        // and svelte's hot API) which preserves component state, so leave the
        // module for them to accept: appending our own `import.meta.hot.accept`
        // here would swallow the update instead of letting theirs run.
        //
        // React Fast Refresh, when present, swaps the edited components in
        // place across the page and isolated island roots alike. A second
        // accept here would re-render the module's default export as the
        // whole root and do nothing for a module with only named exports.
        //
        // An island of a renderer that declares `islands` is its own root, which the route's root
        // doesn't render. Unless the renderer's plugin handles the module's hot updates itself,
        // the island runtime renders each of its islands again with the new module, and the page
        // reloads when it can't (see updateModule).
        const rendererIslandHmr =
          rendererIslandModule &&
          !transformOptions?.ssr &&
          !/\bimport\.meta\.hot\b/.test(transformedCode) &&
          shouldEmitFarmClientRootHmr(currentConfig.renderer);
        const hmrCode = rendererIslandHmr
          ? `
if (import.meta.hot) {
  import.meta.hot.accept((newModule) => {
    const runtime = window.__FARM_ISOLATED_HYDRATION_RUNTIME__;
    if (!newModule || !runtime?.updateModule?.(${JSON.stringify(toViteModuleId(cleanId, root))}, newModule)) {
      import.meta.hot.invalidate();
    }
  });
}
`
          : transformOptions?.ssr ||
              reactRefreshActive ||
              rendererIslandModule ||
              !shouldEmitFarmClientRootHmr(currentConfig.renderer)
            ? ""
            : `
if (import.meta.hot) {
  import.meta.hot.accept((newModule) => {
    ${isolatedHmrUpdate}
    if (newModule && newModule.default && window.__FARM_REACT_ROOT__) {
      // Re-render with the new component
      const React = window.__FARM_REACT__;
      const props = window.__FARM_PROPS__ || {};
      const nextElement = React.createElement(newModule.default, props);
      const wrapProviders = window.__FARM_WRAP_PROVIDERS__;
      const wrapClientGraph = window.__FARM_WRAP_CLIENT_GRAPH__;
      Promise.resolve(
        typeof wrapProviders === 'function' ? wrapProviders(nextElement) : nextElement
      ).then((wrappedElement) => {
        window.__FARM_REACT_ROOT__.render(
          typeof wrapClientGraph === 'function'
            ? wrapClientGraph(wrappedElement)
            : wrappedElement
        );
      });
    }
  });
}
`;
        return {
          code: transformedCode + "\n" + hmrCode,
          map: null,
        };
      }

      return transformed ? { code: transformedCode, map: null } : null;
    },

    async generateBundle(options, bundle) {
      if (typeof fontImports.generateBundle === "function") {
        await fontImports.generateBundle.call(this, options, bundle, false);
      }
      for (const chunk of clientUseServerModules.size > 0 ? Object.values(bundle) : []) {
        if (chunk.type !== "chunk") continue;
        for (const [id, module] of Object.entries(chunk.modules)) {
          const found = module.renderedLength > 0 && clientUseServerModules.get(id);
          // A function keeps its directive in the output, which may have only the module's others.
          if (!found || (found.inline && !module.code?.includes("use server"))) continue;
          this.error(found.message);
        }
      }
      // `renderer: false` has no browser client; the server bundle's chunks are not public.
      if (rendererDisabled) return;
      this.emitFile({
        type: "asset",
        fileName: "farm-client-manifest.json",
        source: serializeClientManifest(bundle),
      });
    },

    async closeBundle() {
      // SSG: Pre-render static pages at build time. Vite also runs this hook
      // when a dev server closes, after its SSR module runner has stopped.
      if (!isBuild) {
        devtoolsTraffic?.dispose();
        releaseDocsMCPServers();
        await typeArtifactStops.get(this.environment.getTopLevelConfig())?.();
      }
      if (!farmApp || !isBuild) return;

      try {
        const routeManager = farmApp.getRouteManager();
        if (!routeManager) return;

        const { ssg: ssgPages, ssr: ssrRoutes } = await routeManager.collectSSGPages();

        if (ssgPages.length === 0) {
          logger.info("No SSG pages found - all pages will use SSR");
          return;
        }

        logger.info(`Found ${ssgPages.length} SSG pages, ${ssrRoutes.length} SSR routes`);
        logger.info("Pre-rendering SSG pages...");

        const outDir = path.join(server?.config.root || process.cwd(), options.outDir || "dist");
        const clientDir = path.join(outDir, "client");

        // Pre-render each SSG page
        for (const page of ssgPages) {
          try {
            const staticRequest = new Request(new URL(page.urlPath, "http://farm.static"));
            await farmApp.getServerRenderer().runWithRequestContext(staticRequest, async () => {
              // Load the route module
              const mod = await routeManager.loadRouteModule(page.filePath);
              if (!mod?.default) return;

              // Find matching layouts
              const { layouts } = routeManager.matchRoute(page.urlPath);
              const layoutModules = await Promise.all(
                layouts.map((l) => routeManager.loadLayoutModule(l.modulePath)),
              );

              // Render the page
              const React = await import("react");
              const { renderToString } = await import("react-dom/server");

              const PageComponent = mod.default;
              const pageProps = {
                params: page.params,
                searchParams: createFarmSearchParams({}),
                path: page.urlPath,
              };

              let pageElement = React.createElement(
                PageComponent as React.ComponentType<unknown>,
                pageProps as React.Attributes,
              );

              // Wrap with layouts
              for (let i = layoutModules.length - 1; i >= 0; i--) {
                const layoutModule = layoutModules[i];
                const LayoutComponent = layoutModule.default;
                pageElement = React.createElement(
                  LayoutComponent as React.ComponentType<unknown>,
                  {
                    children: pageElement,
                    params: page.params,
                  } as React.Attributes,
                );
              }

              const html = renderToString(pageElement);

              // Generate full HTML with proper structure
              const i18nSnapshot = getFarmI18nClientSnapshot();
              const i18nHead = renderFarmI18nStaticHead(page.urlPath, i18nSnapshot);
              const fullHtml = `<!DOCTYPE html>
<html lang="${escapeFarmHtmlAttribute(i18nSnapshot?.locale || "en")}"${
                i18nSnapshot ? ` dir="${i18nSnapshot.direction}"` : ""
              }>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/assets/globals.css">
  ${page.revalidate ? `<meta name="x-farm-revalidate" content="${page.revalidate}">` : ""}
  ${i18nHead}
</head>
<body>
  <div id="root">${html}</div>
  <script type="module" src="/assets/client.js"></script>
</body>
</html>`;

              // Write to output directory
              const outputPath =
                page.urlPath === "/"
                  ? path.join(clientDir, "index.html")
                  : path.join(clientDir, page.urlPath + ".html");

              fs.mkdirSync(path.dirname(outputPath), { recursive: true });
              fs.writeFileSync(outputPath, fullHtml);

              const revalidateInfo = page.revalidate ? ` (revalidate: ${page.revalidate}s)` : "";
              logger.success(`  ✓ ${page.urlPath}${revalidateInfo}`);
            });
          } catch (error) {
            logger.error(`  ✗ ${page.urlPath}: ${error}`);
          }
        }

        // Write SSG manifest for server to know which pages are pre-rendered
        const manifestPath = path.join(outDir, "__ssg_manifest.json");
        fs.writeFileSync(
          manifestPath,
          JSON.stringify(
            ssgPages.map((p) => ({
              urlPath: p.urlPath,
              params: p.params,
              revalidate: p.revalidate,
            })),
            null,
            2,
          ),
        );

        logger.success(`SSG complete: ${ssgPages.length} pages pre-rendered`);
      } catch (error) {
        logger.error(`SSG build failed: ${error}`);
      }
    },

    watchChange(id, change) {
      // The next hydration plan replans only the route modules that read an edited source file.
      // Generated output (client references, caches, Vite's deps) is not the app's source.
      const watched = toPosixPath(id);
      // The dev server writes its caches while it serves pages. Forgetting what they hold then
      // (a created file counts as a structural change) would walk every package again.
      if (isFarmCacheFile(watched)) return;
      const appSource = !watched.includes("/node_modules/") && !isFarmGeneratedOutput(watched);
      if (appSource) farmApp?.getRouteManager().noteSourceChange(id, change.event);
      // A module that gains or loses "use client", or an import, changes what client code reaches.
      noteFarmClientReachableModuleChange(id, change.event, { appSource });
      invalidateFarmClientOnlyScan(id, change.event);
      invalidateFarmRouteRootInferences(id, change.event);
      dropLatestPackageClientBoundaryCache(id);
    },
    async handleHotUpdate(ctx: HmrContext) {
      // A file changed while a deferred setup still discovers routes: handle it against the result.
      if (pendingClientSetup && !farmSetupContext.getStore()) await pendingClientSetup;
      const { file, server, modules } = ctx;
      if (initialPluginManager) {
        try {
          await initialPluginManager.runHookParallel("hmrUpdate", {
            file,
            modules: modules.map((m) => m.id || m.url || "").filter(Boolean),
          });
        } catch (error) {
          await initialPluginManager.runHookParallel("onError", {
            phase: "hmrUpdate",
            error,
            meta: { file },
          });
        }
      }

      // A file an island's inferred hydration read: the island transforms again on its next
      // request, so its strategy follows the change. Vite still updates the file itself.
      for (const island of farmIslandInferenceDependents.get(path.resolve(file)) ?? []) {
        if (island === path.resolve(file)) continue;
        for (const mod of server.moduleGraph.getModulesByFile(toPosixPath(island)) ?? []) {
          server.moduleGraph.invalidateModule(mod);
        }
      }

      const currentFarmConfig = farmApp?.getConfig();
      const normalizedFile = file.replace(/\\/g, "/");
      const reloadAfterEdit = () => {
        // A save can report both add and change. Discovery owns the reload until the new
        // manifest is available, while the change still invalidates the edited modules.
        for (const files of pendingRouteReloads) {
          if (files.has(normalizedFile)) return;
        }
        server.ws.send({ type: "full-reload", path: "*" });
      };
      // Rendering can write a package's client reference before the browser has requested it.
      // Leave that generated module to Vite. The source edit has its own hot update.
      if (
        normalizedFile.includes(FARM_CLIENT_REFERENCE_DIRECTORY) &&
        normalizedFile.startsWith(
          path.posix.join(
            toPosixPath(currentFarmConfig?.root || options.root || server.config.root),
            FARM_CLIENT_REFERENCE_DIRECTORY,
          ),
        )
      )
        return modules;

      if (
        currentFarmConfig &&
        isFarmAPIRouteFileName(
          path.posix.basename(normalizedFile),
          hasPolyroutePlugin(server.config.plugins),
        ) &&
        getFarmAppDirectories(currentFarmConfig).some((appDir) =>
          normalizedFile.startsWith(`${toPosixPath(appDir)}/api/`),
        )
      ) {
        // Vite has not invalidated these modules yet. Refreshing only generated
        // types leaves both HTTP and direct server calls bound to old handlers.
        for (const mod of modules) server.moduleGraph.invalidateModule(mod);
        await refreshRouteDiscovery?.(`updated ${file}`);
        reloadAfterEdit();
        return [];
      }
      const currentSrcRoot = currentFarmConfig
        ? getFarmSourceRoots(currentFarmConfig)
            .map((source) => path.join(source.root, source.srcDir).replace(/\\/g, "/"))
            .find((sourceRoot) => normalizedFile.startsWith(`${sourceRoot}/`)) || null
        : null;
      if (
        currentSrcRoot &&
        normalizedFile.startsWith(`${currentSrcRoot}/`) &&
        isProgrammaticRoutesFileName(normalizedFile)
      ) {
        logUpdate("PAGE", `updated ${path.basename(file)}`);

        for (const mod of modules) {
          server.moduleGraph.invalidateModule(mod);
        }

        await refreshRouteDiscovery?.(`updated ${file}`);

        reloadAfterEdit();

        return [];
      }

      if (
        currentSrcRoot &&
        isPotentialProgrammaticRouteSourceFile(normalizedFile, currentSrcRoot) &&
        fileContainsProgrammaticPageRoute(file)
      ) {
        const shortPath = normalizedFile.slice(currentSrcRoot.length + 1);
        logUpdate("PAGE", `updated ${shortPath}`);

        for (const mod of modules) {
          server.moduleGraph.invalidateModule(mod);
        }

        await refreshRouteDiscovery?.(`updated ${file}`);

        reloadAfterEdit();

        return [];
      }

      // A module API routes or a routes file import, such as a programmatic page's component:
      // the router and route manager still hold the handlers and components they loaded with, so
      // load them again against the new code. Vite's own update for the file continues below.
      const routeSourceFiles = new Set([
        ...(apiRouteManager?.getSourceFiles() ?? []),
        ...(farmApp?.getRouteManager().getProgrammaticRouteFiles() ?? []),
      ]);
      if (
        routeSourceFiles.size > 0 &&
        invalidateFarmDevDependents(server, file, routeSourceFiles).length > 0
      ) {
        await refreshRouteDiscovery?.(`updated ${file}`);
      }
      // A module middleware imports: the middleware keeps the code it loaded with until it loads
      // again. An edit to a middleware file itself reloads it below.
      const middlewareSourceFiles = new Set(
        (middlewareManager?.getMiddlewares() ?? [])
          .filter(
            (entry) => entry.source === "file" && toPosixPath(entry.filePath) !== normalizedFile,
          )
          .map((entry) => entry.filePath),
      );
      if (
        middlewareSourceFiles.size > 0 &&
        invalidateFarmDevDependents(server, file, middlewareSourceFiles).length > 0
      ) {
        await middlewareManager.reload();
      }

      // A workflow module, or a module one imports: list its new id, schedule, and description.
      await refreshFarmWorkflows?.(file, "change");

      // For a tsconfig.json edit (a `paths` target, say), Vite drops every transform and its
      // tsconfig resolution cache, then reloads the page. The API routes and middleware
      // Farm.js loaded keep their old imports until they load again.
      if (normalizedFile.endsWith("/tsconfig.json")) {
        await Promise.all([
          refreshRouteDiscovery?.(`updated ${file}`),
          middlewareManager?.reload(),
        ]);
      }

      // The docs config module or a module it imports: the next docs request reads the new config.
      // After the API routes, which can import the same module.
      if (refreshFarmDocsConfig?.(file)) {
        logUpdate("PAGE", `updated ${path.basename(file)}`);
        reloadAfterEdit();
        return [];
      }
      reloadFarmDocsContent?.(file);

      const isolatedHydrationMode = currentFarmConfig?.experimental?.isolatedClientHydration;
      const planRouteManager = farmApp?.getRouteManager();
      // A source module outside src (a workspace package's) can be a client boundary too. A replan
      // recomputes only the route modules that read the edited file, so it costs nothing for a
      // module no plan read.
      const isHydrationPlanSource =
        /\.[cm]?[jt]sx?$/.test(normalizedFile) &&
        !normalizedFile.includes("/node_modules/") &&
        !isFarmGeneratedOutput(normalizedFile);
      // Any source module can become an async owner's client boundary. Replan
      // React source updates even when the previous plan had no islands, but
      // keep CSS and generated output off this static pass.
      const tracksAsyncOwnerIslands =
        isReactRenderer(currentFarmConfig?.renderer) && planRouteManager !== undefined;
      // Set once the plan below is rebuilt from this edit, so it is not rebuilt again right after.
      let clientPlanCurrent = false;
      if (
        isHydrationPlanSource &&
        (isolatedHydrationMode === "enabled" ||
          isolatedHydrationMode === "analyze" ||
          tracksAsyncOwnerIslands)
      ) {
        const routeManager = planRouteManager;
        // An editor that saves in place empties the file first, and the watcher can report the
        // edit before the new content lands. Vite's read() waits for it, so the check below reads
        // the saved file instead of an empty one, which would replan twice and reload the page.
        await ctx.read?.();
        // An edit that keeps what plans read of a module (a client component's markup, state or
        // handlers, a server component's markup text or logic) changes no plan, so it applies
        // without the replan; the next replan reads the file again.
        if (routeManager?.isEditPlanNeutral(file)) {
          clientPlanCurrent = true;
        } else if (routeManager) {
          // Vite reported the change to watchChange first; say it again for a caller that runs
          // this hook alone, so the replan recomputes every route module that read the file.
          routeManager.noteSourceChange(file, "update");
          try {
            const previousPlan = JSON.stringify(
              routeManager.generateClientManifest(currentFarmConfig.root),
            );
            const previousBoundaries = new Set(
              routeManager.getIsolatedClientBoundaryModules(currentFarmConfig.root),
            );
            const nextPlan = JSON.stringify(
              routeManager.regenerateClientManifest(currentFarmConfig.root),
            );
            const nextBoundaries = routeManager.getIsolatedClientBoundaryModules(
              currentFarmConfig.root,
            );
            const planChanged = previousPlan !== nextPlan;
            const manifestModule = server.moduleGraph.getModuleById("/@farm/manifest");
            if (manifestModule) server.moduleGraph.invalidateModule(manifestModule);
            if (planChanged) {
              for (const mod of modules) server.moduleGraph.invalidateModule(mod);
              recompileFarmClientBoundaries(server, previousBoundaries, nextBoundaries);
              reloadAfterEdit();
              return [];
            }
            clientPlanCurrent = true;
          } catch (error) {
            logger.warn(
              `[Farm.js] Could not refresh the client hydration plan after ${file}: ${error instanceof Error ? error.message : String(error)}`,
            );
            // regenerateClientManifest() restored the last usable plan. Do not
            // fall through to the generic app-module invalidation below, which
            // would discard that plan while the edited source is still invalid.
            return modules;
          }
        }
      }

      const stylesheet = isFarmStylesheetFile(normalizedFile);
      // A renderer's route rules can put route files outside src/app, under any name. Other files
      // in that directory, such as stylesheets and components, keep their hot updates.
      const rendererRouteFile =
        farmApp?.getRouteManager().isRendererRouteModule(normalizedFile) === true;
      // Not any folder named app: a project can be in one, as `/app` in a container.
      const appDir = currentFarmConfig
        ? getFarmAppDirectories(currentFarmConfig)
            .map((directory) => `${toPosixPath(directory)}/`)
            .find((directory) => normalizedFile.startsWith(directory))
        : normalizedFile.match(/^.*?\/app\//)?.[0];
      if (appDir || rendererRouteFile) {
        // Hot reload middleware changes
        if (/\/middleware\.[jt]sx?$/.test(normalizedFile)) {
          if (middlewareManager) {
            await middlewareManager.reload();
            logger.success("✅ Middleware reloaded!");
            if (initialPluginManager) {
              for (const middleware of middlewareManager.getMiddlewares()) {
                await initialPluginManager.runHookParallel("middlewareDiscovered", {
                  path: middleware.path,
                  filePath: middleware.filePath,
                  handlerCount: middleware.handlers.length,
                });
              }
            }
          }

          return [];
        }

        // Dropping a plan rebuilt above from this same edit would only make the next request
        // rebuild it, which reads and parses every route module again. No plan reads a stylesheet.
        if (!clientPlanCurrent && !stylesheet) {
          farmApp?.getRouteManager().invalidateClientManifest();
        }
        const manifestModule = server.moduleGraph.getModuleById("/@farm/manifest");
        if (manifestModule) {
          server.moduleGraph.invalidateModule(manifestModule);
        }

        if (
          isFarmPageOrLayoutModuleFile(
            normalizedFile,
            currentFarmConfig?.renderer?.componentExtensions,
          ) ||
          rendererRouteFile
        ) {
          const shortPath = appDir ? normalizedFile.slice(appDir.length) : normalizedFile;
          logUpdate("PAGE", `updated ${shortPath}`);

          for (const mod of modules) {
            server.moduleGraph.invalidateModule(mod);
          }

          reloadAfterEdit();

          return [];
        }
      }

      if (
        currentFarmConfig &&
        planRouteManager &&
        usesFarmRendererIslands(currentFarmConfig) &&
        shouldEmitFarmClientRootHmr(currentFarmConfig.renderer) &&
        reachesSharedFarmRendererIsland(
          server.environments.client?.moduleGraph,
          normalizedFile,
          planRouteManager.getIsolatedClientBoundaryModules(currentFarmConfig.root),
        )
      ) {
        reloadAfterEdit();
        return [];
      }

      // A module a page or layout renders on the server only: a component, data such as JSON, or
      // text (`?raw`). The browser holds none of it, so no hot update reached the open page, which
      // kept the old server output until a manual reload. Run the new code on the next render and
      // reload the page, as an edit to the page itself does. The same goes for a stylesheet the
      // server reads as text (`?inline`), next to the one a page links.
      const { client, ssr } = server.environments;
      const clientModules = getLoadedModulesByFile(client?.moduleGraph, normalizedFile).filter(
        ({ id }) => !isFarmDevLinkedStyleBlock(id),
      );
      const serverOnly = stylesheet
        ? getLoadedModulesByFile(ssr?.moduleGraph, normalizedFile).some(
            ({ id }) => id?.includes("?") && !clientModules.some((mod) => mod.id === id),
          )
        : clientModules.length === 0;
      if (
        serverOnly &&
        invalidateFarmDevDependents(server, file, getFarmRenderedServerModules()).length > 0
      ) {
        logUpdate("PAGE", `updated ${path.basename(file)}`);
        reloadAfterEdit();
        return [];
      }

      // The browser runs this module on some page, and Vite's update below reaches it there. A tab
      // that shows it as server HTML has no code to update, so it loads its page again. An edit
      // inside a client boundary reaches the page through that boundary's own hot update.
      if (!stylesheet && clientModules.length > 0 && ssr?.moduleGraph && currentFarmConfig) {
        const root = currentFarmConfig.root || server.config.root;
        const rendered = getFarmRenderedServerModules();
        // Only an app that can have islands has boundaries, and its plan is current by now. Asking
        // for them in another one would rebuild the plan dropped above before the update goes out.
        const boundaries =
          clientPlanCurrent || usesFarmRendererIslands(currentFarmConfig)
            ? planRouteManager?.getIsolatedClientBoundaryModules(currentFarmConfig.root)
            : undefined;
        const edited = findFarmDevDependents(ssr.moduleGraph, normalizedFile, rendered, boundaries);
        if (edited.length > 0) {
          invalidateFarmDevDependents(server, file, rendered);
          const pageModules = new Set(
            Array.from(planRouteManager?.getRoutes().values() ?? [], (route) => route.modulePath),
          );
          const pages = edited.filter((modulePath) => pageModules.has(modulePath));
          client?.hot.send(FARM_DEV_SERVER_EDIT_EVENT, {
            pages: pages.map((modulePath) => toViteModuleId(modulePath, root)),
            shared: pages.length < edited.length,
          });
        }
      }

      return modules;
    },
  };
  const load = plugin.load as Extract<Plugin["load"], (...args: never[]) => unknown>;
  const setUpDevServer = plugin.configureServer as (
    this: unknown,
    server: ViteDevServer,
  ) => Promise<() => void>;
  // After the app's Vite plugins, so middleware one adds in its configureServer (a dev-only
  // endpoint, an API mock) answers its paths ahead of Farm's routes, as it would in plain Vite,
  // instead of Farm answering them with its not-found page.
  plugin.configureServer = { order: "post", handler: setUpDevServer };
  if (!deferredSetup) return plugin;

  // startDevServer opens the port before Farm's setup finishes. Vite awaits configureServer, so
  // this hook returns as soon as the setup has started, leaving gates where Farm's middleware
  // goes; requests wait there until the setup is done.
  let deferred = false;
  const setUpDeferredDevServer = function (this: unknown, viteServer: ViteDevServer) {
    // Only the first start is deferred: a server Vite restarts finishes setup before it listens.
    if (deferred) {
      deferredGates = undefined;
      return setUpDevServer.call(this, viteServer);
    }
    deferred = true;
    const ready = () => deferredSetup.ready;
    deferredGates = {
      pre: createFarmDeferredMiddleware(ready),
      post: createFarmDeferredMiddleware(ready),
    };
    // Registers the preview guard and font middleware synchronously, ahead of the gate below.
    const setup = farmSetupContext
      .run(true, () => setUpDevServer.call(this, viteServer))
      .then((registerPostMiddleware) => {
        registerPostMiddleware();
      });
    viteServer.middlewares.use(deferredGates.pre.handle);
    deferredSetup.setup = setup;
    deferredSetup.ready = setup;
    pendingClientSetup = setup.then(
      () => {
        pendingClientSetup = null;
      },
      () => {
        pendingClientSetup = null;
      },
    );
    const post = deferredGates.post.handle;
    return () => {
      viteServer.middlewares.use(post);
    };
  };
  plugin.configureServer = { order: "post", handler: setUpDeferredDevServer };
  return plugin;
}

/**
 * Run app middleware so that redirect() and notFound() answer the request (a
 * redirect, or the app's not-found page) instead of failing it with a 500,
 * matching the production middleware runner.
 */
function runFarmMiddlewareWithNavigation(
  renderer: ReturnType<FarmApp["getServerRenderer"]>,
  middlewareRequest: Request,
  req: IncomingMessage,
  res: ServerResponse,
  execute: () => Promise<boolean>,
): Promise<boolean> {
  return renderer.runWithRequestContext(middlewareRequest, async () => {
    // Middleware writes ctx.cookies to the response as it runs.
    const headersBeforeMiddleware = res.getHeaders();
    try {
      return await execute();
    } catch (error) {
      if (await renderer.respondToNavigationError(req as any, res as any, error)) return true;
      // As in production, the 500 a throwing middleware fails the request with carries nothing
      // the failed run set: drop its headers and cookies.
      if (!res.headersSent) {
        for (const name of res.getHeaderNames()) res.removeHeader(name);
        for (const [name, value] of Object.entries(headersBeforeMiddleware)) {
          if (value !== undefined) res.setHeader(name, value);
        }
      }
      throw error;
    }
  });
}

/** A request that middleware ran for. */
type FarmDevMiddlewareRequest = IncomingMessage & {
  originalUrl?: string;
  __FARM_MIDDLEWARE_DATA__?: Map<string, unknown>;
  __FARM_MIDDLEWARE_CONTEXT__?: Map<string, unknown>;
};

/**
 * The page-data request seen as the document request for its target, so app
 * middleware matches and reads the target path while headers, cookies and the
 * socket stay the navigating client's.
 */
function createPageDataMiddlewareRequest(
  req: IncomingMessage,
  target: URL,
): FarmDevMiddlewareRequest {
  const targetNodeRequest = Object.create(req) as FarmDevMiddlewareRequest;
  targetNodeRequest.url = `${target.pathname}${target.search}`;
  targetNodeRequest.originalUrl = targetNodeRequest.url;
  targetNodeRequest.method = "GET";
  return targetNodeRequest;
}

/**
 * The navigating client's response as page-data middleware sees it. A
 * redirect the middleware answers with (a returned 3xx Response,
 * `ctx.redirect()`, or a thrown `redirect()`) is held back rather than sent:
 * `fetch` would follow it to the target's HTML, so the page-data handler
 * answers with a redirect instruction instead. Any other response goes out
 * unchanged.
 */
function createPageDataMiddlewareResponse(res: ServerResponse): {
  response: ServerResponse;
  redirect(): FarmPageDataRedirect | null;
} {
  let redirect: FarmPageDataRedirect | null = null;
  let passthrough = false;
  // Decided when the response would first go out: its status and Location
  // are final by then.
  const captures = (status: number, location: unknown): boolean => {
    if (redirect) return true;
    if (passthrough) return false;
    redirect = getFarmPageDataRedirectFromResponse(
      status,
      Array.isArray(location) ? location[0] : typeof location === "string" ? location : null,
    );
    passthrough = !redirect;
    return !passthrough;
  };
  const response: ServerResponse = new Proxy(res, {
    get(target, property) {
      if (property === "writeHead") {
        return (status: number, ...args: unknown[]) => {
          const headers = args.find((arg) => arg && typeof arg === "object");
          if (captures(status, readWriteHeadLocation(headers) ?? target.getHeader("location"))) {
            return response;
          }
          return (target.writeHead as (...writeHeadArgs: unknown[]) => ServerResponse)(
            status,
            ...args,
          );
        };
      }
      if (property === "write" || property === "end") {
        return (...args: unknown[]) => {
          if (captures(target.statusCode, target.getHeader("location"))) {
            const callback = args.find((arg) => typeof arg === "function") as
              | (() => void)
              | undefined;
            callback?.();
            return property === "write" ? true : response;
          }
          return (target[property] as (...writeArgs: unknown[]) => unknown)(...args);
        };
      }
      // Middleware stops its chain once the response looks sent.
      if (
        redirect &&
        (property === "headersSent" || property === "writableEnded" || property === "finished")
      ) {
        return true;
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, property, value) {
      return Reflect.set(target, property, value, target);
    },
  });
  return { response, redirect: () => redirect };
}

function readWriteHeadLocation(headers: unknown): unknown {
  if (Array.isArray(headers)) {
    for (let index = 0; index + 1 < headers.length; index += 2) {
      if (String(headers[index]).toLowerCase() === "location") return headers[index + 1];
    }
    return undefined;
  }
  if (!headers || typeof headers !== "object") return undefined;
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "location") return value;
  }
  return undefined;
}

/**
 * Answer page data with a redirect instruction. Headers middleware set on the
 * response (cookies, security headers) are kept; the held-back redirect's own
 * Location and body headers are not.
 */
async function sendFarmPageDataRedirect(
  res: ServerResponse,
  redirect: FarmPageDataRedirect,
  deploymentId: string | undefined,
): Promise<void> {
  for (const name of ["location", "content-length", "content-type"]) res.removeHeader(name);
  await sendWebResponse(
    res,
    withFarmDeploymentResponse(createFarmPageDataRedirectResponse(redirect), deploymentId),
  );
}

/**
 * Vite 8.2+ resolves its root through symlinks, so watcher events, module ids
 * and `server.config.root` use the real path. Keep Farm on the same spelling
 * when both name one directory, or source-root checks and route URLs diverge.
 */
function resolveDevelopmentRoot(farmRoot: string | undefined, viteRoot: string): string {
  if (!farmRoot) return viteRoot;
  // Same directory spelled with native separators: keep Farm's spelling.
  if (path.resolve(farmRoot) === path.resolve(viteRoot)) return farmRoot;
  try {
    if (fs.realpathSync(farmRoot) === fs.realpathSync(viteRoot)) {
      return path.resolve(viteRoot);
    }
  } catch {
    // A missing root fails later with Farm's own error.
  }
  return farmRoot;
}

// Islands mode: the island modules whose inferred hydration (RFC 0003, section 11) read each file.
const farmIslandInferenceDependents = new Map<string, Set<string>>();

function recordFarmIslandInferenceDependency(file: string, island: string): void {
  const key = path.resolve(file);
  let islands = farmIslandInferenceDependents.get(key);
  if (!islands) farmIslandInferenceDependents.set(key, (islands = new Set()));
  islands.add(path.resolve(island));
}

/**
 * The ids that the `farm` plugin loads: its fonts and images, its `/@farm/` modules, and app modules
 * that a query turns into a programmatic route or a server function boundary.
 */
const FARM_LOADED_ID = /farm:|^\/@farm\/|\?/;

/** Islands mode's boot entry in `farm dev` (RFC 0003, section 10); it runs /@farm/client.js. */
const FARM_DEV_CLIENT_BOOT_ID = "/@farm/client-boot.js";
const FARM_DEV_CLIENT_BOOT_MODULE = `import { startFarmIslandsBoot } from "@farm.js/core/internal/islands-boot";
startFarmIslandsBoot();
if (import.meta.hot) {
  // The client, once it runs, knows which edits its page needs. Until then the page is server HTML,
  // also where it shows client components: Vite's update finds no code to replace.
  const reloadServerHtml = () => {
    if (!window.__FARM_SPA_ROUTER__) window.location.reload();
  };
  import.meta.hot.on("${FARM_DEV_SERVER_EDIT_EVENT}", reloadServerHtml);
  import.meta.hot.on("vite:beforeUpdate", ({ updates }) => {
    if (updates.some((update) => update.type === "js-update")) reloadServerHtml();
  });
}
`;

function isFarmClientVirtualId(id: string): boolean {
  const pathname = id.split("?", 1)[0];
  return pathname === "/@farm/client" || pathname === "/@farm/client.js";
}

function isClientEnvironment(
  context: unknown,
  loadOptions: { ssr?: boolean } | undefined,
): boolean {
  const environment = (
    context as { environment?: { name?: string; config?: { consumer?: string } } }
  ).environment;
  if (environment?.config?.consumer) return environment.config.consumer === "client";
  if (environment?.name) return environment.name === "client";
  return loadOptions?.ssr !== true;
}

/**
 * After the routes or their hydration plan changed: a client component that gained or lost island
 * ownership needs a fresh transform. The server modules that import it have to run again with it. A
 * provider in one copy of a module gives its context to no component in another.
 */
function recompileFarmClientBoundaries(
  server: ViteDevServer,
  previous: ReadonlySet<string>,
  next: ReadonlySet<string>,
): void {
  for (const boundary of new Set([...previous, ...next])) {
    if (previous.has(boundary) === next.has(boundary)) continue;
    // The plan resolves platform paths; Vite keys files by POSIX paths.
    for (const mod of server.moduleGraph.getModulesByFile(toPosixPath(boundary)) ?? []) {
      server.moduleGraph.invalidateModule(mod);
    }
    invalidateFarmDevImporters(server, boundary);
  }
  // The client entry includes the island runtime only when a plan needs it.
  for (const clientId of ["/@farm/client", "/@farm/client.js"]) {
    const clientModule = server.moduleGraph.getModuleById(clientId);
    if (clientModule) server.moduleGraph.invalidateModule(clientModule);
  }
}

/**
 * The browser copy of a programmatic route imports only its component module, so a route list
 * change does not reach it through the module graph. Drop the cached copies after discovery.
 */
function invalidateProgrammaticClientRouteModules(server: ViteDevServer): void {
  const graph = server.environments?.client?.moduleGraph;
  if (!graph) return;
  for (const [id, module] of graph.idToModuleMap) {
    if (parseProgrammaticRouteModuleId(id)) graph.invalidateModule(module);
  }
}

function generateProgrammaticClientRouteModuleForId(
  moduleId: string,
  root: string | undefined,
  renderer: FarmRenderer,
  clientRoutes: ProgrammaticClientRoutes | undefined,
  watchFile: (file: string) => void,
): string {
  const parsed = parseProgrammaticRouteModuleId(moduleId)!;
  const routesFile = resolveRealModuleFile(parsed.filePath, root);
  watchFile(routesFile);
  return generateProgrammaticClientRouteModule({
    kind: parsed.kind,
    routePath: parsed.routePath,
    routesFile,
    route:
      parsed.kind === "api"
        ? undefined
        : clientRoutes?.routes.get(
            programmaticClientRouteKey(routesFile, parsed.kind, parsed.routePath),
          ),
    // React's client module exports no createElement; the main client entry imports React too.
    rendererClient: isReactRenderer(renderer) ? "react" : renderer.client,
    toImportSpecifier: (file) => toProgrammaticRouteImportSpecifier(file, root),
  });
}

function resolveRealModuleFile(filePath: string, root: string | undefined): string {
  const resolved = resolveModuleSourcePath(filePath, root) ?? filePath;
  try {
    return toPosixPath(fs.realpathSync(resolved));
  } catch {
    return toPosixPath(resolved);
  }
}

function generateProgrammaticRouteModule(
  moduleId: string,
  root?: string,
  renderer: FarmRenderer = REACT_RENDERER,
): string {
  const parsed = parseProgrammaticRouteModuleId(moduleId);
  if (!parsed) {
    return "";
  }

  const routeFile = toProgrammaticRouteImportSpecifier(parsed.filePath, root);

  if (parsed.kind === "api") {
    return generateProgrammaticApiRouteModule(parsed.routePath, routeFile);
  }

  return `
import * as __farmRendererRuntime from ${JSON.stringify(renderer.server)};
import {
  createLayoutModuleFromProgrammaticLayout as __farmCreateLayoutRouteModule,
  createRouteModuleFromProgrammaticPage as __farmCreatePageRouteModule,
} from "@farm.js/core/routes";
import * as __farmRoutesModule from ${JSON.stringify(routeFile)};

const __farmCreateElement = __farmRendererRuntime.createElement;
const __farmSuspense = __farmRendererRuntime.Suspense;
// Optional hook: only renderers that need it export markFunctionComponent.
const __farmMarkFunctionComponent = Reflect.get(__farmRendererRuntime, "markFunctionComponent");

const __farmIsRouteDefinition = (value) => (
  value &&
  typeof value === "object" &&
  (
    value.kind === "page" ||
    value.kind === "layout" ||
    value.kind === "api" ||
    value.kind === "redirect"
  )
);
const __farmRouteListFromCandidate = (candidate) => {
  if (Array.isArray(candidate)) return candidate;
  if (Array.isArray(candidate?.routes)) return candidate.routes;
  if (__farmIsRouteDefinition(candidate)) return [candidate];
  return [];
};
const __farmGetRouteExport = (name) => Reflect.get(__farmRoutesModule, name);
const __farmRouteCandidates = [
  __farmGetRouteExport("default"),
  __farmGetRouteExport("routes"),
  __farmGetRouteExport("Route"),
];
let __farmRoutes = [];
for (const __farmCandidate of __farmRouteCandidates) {
  __farmRoutes = __farmRouteListFromCandidate(__farmCandidate);
  if (__farmRoutes.length > 0) break;
}

if (__farmRoutes.length === 0) {
  __farmRoutes = Object.values(__farmRoutesModule).filter(__farmIsRouteDefinition);
}
const __farmNormalizeRoutePath = (routePath) => {
  const withSlash = routePath && routePath.startsWith("/") ? routePath : "/" + (routePath || "");
  const withoutTrailing = withSlash.length > 1 ? withSlash.replace(/\\/+$/, "") : withSlash;
  return withoutTrailing || "/";
};
const __farmRoute = __farmRoutes.find((route) => (
  route &&
  route.kind === ${JSON.stringify(parsed.kind)} &&
  __farmNormalizeRoutePath(route.path) === ${JSON.stringify(parsed.routePath)}
));

if (!__farmRoute) {
  throw new Error(${JSON.stringify(
    `Programmatic ${parsed.kind} route "${parsed.routePath}" was not found in ${routeFile}.`,
  )});
}

const __farmRouteModule = __farmRoute.kind === "layout"
  ? __farmCreateLayoutRouteModule(__farmRoute)
  : __farmCreatePageRouteModule(__farmRoute, {
      createElement: __farmCreateElement,
      Suspense: __farmSuspense,
      markFunctionComponent: __farmMarkFunctionComponent,
    });

export const metadata = __farmRouteModule.metadata;
export const generateMetadata = __farmRouteModule.generateMetadata;
const __farmIsSearchSchema = (value) => value && typeof value.parse === "function";
const __farmGetSearchSchema = (search) => __farmIsSearchSchema(search) ? search : search?.schema;
const __farmGetSearchOptions = (search) => __farmIsSearchSchema(search) ? undefined : search;
const __farmSearchSchema = __farmGetSearchSchema(__farmRoute.search);
const __farmSearchOptions = __farmGetSearchOptions(__farmRoute.search);
export const __farmRouteSchemas = __farmRouteModule.__farmRouteSchemas;
export const __farmRouteSearch = __farmRouteModule.__farmRouteSearch;
export const __farmRouteData = __farmRouteModule.__farmRouteData;
export const __farmRouteGuard = __farmRouteModule.__farmRouteGuard;
export const __farmRouteParsesProps = __farmRouteModule.__farmRouteParsesProps;
export const __farmRouteComponents = __farmRouteModule.__farmRouteComponents;
export const __farmResolveRouteCanonicalPath =
  __farmRouteModule.__farmResolveRouteCanonicalPath;
export const ssg = __farmRouteModule.ssg;
export const dynamic = __farmRouteModule.dynamic;
export const revalidate = __farmRouteModule.revalidate;
export const ppr = __farmRouteModule.ppr;
export const getStaticPaths = __farmRouteModule.getStaticPaths;

const __farmParseSchema = (schema, value, label) => {
  if (!schema || typeof schema.parse !== "function") {
    return value;
  }

  try {
    return schema.parse(value);
  } catch (error) {
    throw new Error("Invalid " + label + " for route " + JSON.stringify(__farmRoute.path) + ": " + (error?.message || String(error)));
  }
};

const __farmMarkRoutePropsResolved = (props) => ({
  ...props,
  __farmRoutePropsResolved: true,
});

const __farmAddCanonicalPath = (props, canonicalPath) => (
  canonicalPath ? { ...props, __farmCanonicalPath: canonicalPath } : props
);

const __farmStripRoutePropsMarker = (props) => {
  if (!props || props.__farmRoutePropsResolved !== true) {
    return props;
  }

  const {
    __farmRoutePropsResolved,
    __farmCanonicalPath,
    __farmRoutePropsPromise,
    ...componentProps
  } = props;
  return componentProps;
};

const __farmCreateSearchParams = (value) => {
  const params = new URLSearchParams();
  for (const [key, item] of Object.entries(value || {})) {
    if (item == null) continue;
    const values = Array.isArray(item) ? item : [item];
    for (const entry of values) {
      if (entry != null) params.append(key, String(entry));
    }
  }
  return params;
};

const __farmComparable = (value) => {
  if (Array.isArray(value)) return value.map(__farmComparable);
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce((output, key) => {
      output[key] = __farmComparable(value[key]);
      return output;
    }, {});
  }
  return value;
};

const __farmEqual = (left, right) => (
  JSON.stringify(__farmComparable(left)) === JSON.stringify(__farmComparable(right))
);

const __farmReadSearchValue = (value, key) => (
  value && typeof value === "object" ? value[key] : undefined
);

const __farmParseDefaultSearch = () => {
  if (!__farmSearchSchema) return undefined;
  try {
    const value = __farmSearchSchema.parse({});
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
};

const __farmResolveCanonicalPath = (rawSearch, parsedSearch, path) => {
  if (!__farmSearchOptions?.temporary?.length && !__farmSearchOptions?.stripDefaults) {
    return undefined;
  }

  const params = __farmCreateSearchParams(rawSearch);
  const original = params.toString();

  for (const key of __farmSearchOptions.temporary || []) {
    params.delete(key);
  }

  if (__farmSearchOptions.stripDefaults) {
    const defaults = __farmParseDefaultSearch();
    if (defaults) {
      const keys = __farmSearchOptions.stripDefaults === true
        ? Array.from(new Set(Array.from(params.keys())))
        : [...__farmSearchOptions.stripDefaults];
      for (const key of keys) {
        if (params.has(key) && __farmEqual(__farmReadSearchValue(parsedSearch, key), __farmReadSearchValue(defaults, key))) {
          params.delete(key);
        }
      }
    }
  }

  const next = params.toString();
  if (next === original) return undefined;
  return next ? path + "?" + next : path;
};

export async function __farmResolveRouteProps(props) {
  return typeof __farmRouteModule.__farmResolveRouteProps === "function"
    ? __farmRouteModule.__farmResolveRouteProps(props)
    : props;
}

const __farmNeedsPageWrapper = __farmRoute.kind === "page" && !!(
  __farmRoute.params ||
  __farmRoute.search ||
  __farmRoute.data
);

async function __farmProgrammaticPage(props) {
  const deferredRouteProps = props?.__farmRoutePropsPromise;
  const resolvedProps = props?.__farmRoutePropsResolved === true
    ? props
    : deferredRouteProps && typeof deferredRouteProps.then === "function"
      ? await deferredRouteProps
      : await __farmResolveRouteProps(props);

  return __farmCreateElement(
    __farmRoute.component,
    __farmStripRoutePropsMarker(resolvedProps)
  );
}

export default __farmRouteModule.default;
`;
}

function generateProgrammaticApiRouteModule(routePath: string, routeFile: string): string {
  return `
import * as __farmRoutesModule from ${JSON.stringify(routeFile)};

const __farmIsRouteDefinition = (value) => (
  value && typeof value === "object" && (
    value.kind === "page" ||
    value.kind === "layout" ||
    value.kind === "api" ||
    value.kind === "redirect"
  )
);
const __farmRouteListFromCandidate = (candidate) => {
  if (Array.isArray(candidate)) return candidate;
  if (Array.isArray(candidate?.routes)) return candidate.routes;
  if (__farmIsRouteDefinition(candidate)) return [candidate];
  return [];
};
const __farmGetRouteExport = (name) => Reflect.get(__farmRoutesModule, name);
const __farmRouteCandidates = [
  __farmGetRouteExport("default"),
  __farmGetRouteExport("routes"),
  __farmGetRouteExport("Route"),
];
let __farmRoutes = [];
for (const __farmCandidate of __farmRouteCandidates) {
  __farmRoutes = __farmRouteListFromCandidate(__farmCandidate);
  if (__farmRoutes.length > 0) break;
}
if (__farmRoutes.length === 0) {
  __farmRoutes = Object.values(__farmRoutesModule).filter(__farmIsRouteDefinition);
}
const __farmNormalizeRoutePath = (value) => {
  const withSlash = value && value.startsWith("/") ? value : "/" + (value || "");
  return withSlash.length > 1 ? withSlash.replace(/\\/+$/, "") : withSlash;
};
const __farmRoute = __farmRoutes.find((route) => (
  route?.kind === "api" &&
  __farmNormalizeRoutePath(route.path) === ${JSON.stringify(routePath)}
));

if (!__farmRoute) {
  throw new Error(${JSON.stringify(
    `Programmatic api route "${routePath}" was not found in ${routeFile}.`,
  )});
}

export const GET = __farmRoute.methods.GET;
export const HEAD = __farmRoute.methods.HEAD;
export const QUERY = __farmRoute.methods.QUERY;
export const POST = __farmRoute.methods.POST;
export const PUT = __farmRoute.methods.PUT;
export const DELETE = __farmRoute.methods.DELETE;
export const PATCH = __farmRoute.methods.PATCH;
export const OPTIONS = __farmRoute.methods.OPTIONS;
`.trim();
}

function toProgrammaticRouteImportSpecifier(filePath: string, root?: string): string {
  return root ? toViteModuleId(filePath, root) : filePath;
}

type RouteModuleLike = {
  __farmRouteParsesProps?: boolean;
  __farmResolveRouteProps?: (props: {
    params: Record<string, string>;
    searchParams: FarmSearchParams;
    path: string;
    [key: string]: unknown;
  }) => Promise<Record<string, unknown>>;
  __farmRouteSchemas?: {
    params?: { parse?: (value: unknown) => unknown };
    search?: { parse?: (value: unknown) => unknown };
  };
};

async function parseRouteModuleProps(
  routeModule: RouteModuleLike,
  input: {
    props: {
      params: Record<string, string>;
      searchParams: FarmSearchParams;
      path: string;
      [key: string]: unknown;
    };
    search: Record<string, string | string[] | undefined>;
    routePath: string;
  },
): Promise<Record<string, unknown>> {
  if (typeof routeModule.__farmResolveRouteProps === "function") {
    return await routeModule.__farmResolveRouteProps(input.props);
  }

  if (routeModule.__farmRouteParsesProps) {
    return {
      ...input.props,
      search: input.search,
    };
  }

  const schemas = routeModule.__farmRouteSchemas;
  const params = parseRouteModuleSchema(
    schemas?.params,
    input.props.params,
    "params",
    input.routePath,
  );
  const search = parseRouteModuleSchema(schemas?.search, input.search, "search", input.routePath);

  return {
    ...input.props,
    params,
    search,
    searchParams: createFarmSearchParams(search as Record<string, string | string[] | undefined>),
  };
}

function parseRouteModuleSchema(
  schema: { parse?: (value: unknown) => unknown } | undefined,
  value: unknown,
  label: string,
  routePath: string,
): unknown {
  if (!schema || typeof schema.parse !== "function") {
    return value;
  }

  try {
    return schema.parse(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid ${label} for route "${routePath}": ${message}`);
  }
}

function generateClientCode(
  integrationProviders: ReturnType<typeof getIntegrationProviders> = [],
  documentNavigationMatchers: string[] = [],
  docsSearchClientRuntime = EMPTY_FARM_DOCS_SEARCH_CLIENT_RUNTIME,
  devtoolsClientRuntime = "",
  plugins: readonly FarmPlugin[] = [],
  root = process.cwd(),
  srcDir = "src",
  publicRuntimeConfig: Record<string, unknown> | undefined = undefined,
  docsAdapterUI?: string,
  renderer: FarmRenderer = REACT_RENDERER,
  isolatedHydrationEnabled = false,
  trailingSlash = false,
  basePath = "/",
  clientCachePersistence: ClientCachePersistenceEntryCode = { imports: "", init: "" },
  docsConfigModule?: string,
  islandValues = false,
): string {
  const providerClientCode = generateFarmIntegrationProviderClientCode(
    integrationProviders,
    root,
    renderer.componentExtensions ?? [],
  );
  const clientPluginEntry = generateFarmClientPluginEntryCode(
    plugins,
    root,
    srcDir,
    publicRuntimeConfig,
  );
  const appSetupPath = resolveFarmRendererAppSetup(root, renderer);
  const rendererClientImports = isReactRenderer(renderer)
    ? `import React from 'react'\nimport { hydrateRoot, createRoot } from 'react-dom/client'\nimport { restorePagePosition } from '@farm.js/core/internal/client-runtime'`
    : // Named exports only: a renderer's client module needs no default export. `React` is a
      // copy of the namespace, as in the production entry, where Rolldown warns about each
      // optional export (`Children`, `markFunctionComponent`) feature-checked on the namespace.
      appSetupPath
      ? `import * as __farmRendererClient from ${JSON.stringify(renderer.client)}\nimport { hydrateRoot, createRoot, configureApp as __farmConfigureApp } from ${JSON.stringify(renderer.client)}\nimport __farmAppSetup from ${JSON.stringify(toViteModuleId(appSetupPath, root))}\nconst React = { ...__farmRendererClient }\n__farmConfigureApp(__farmAppSetup)`
      : `import * as __farmRendererClient from ${JSON.stringify(renderer.client)}\nimport { hydrateRoot, createRoot } from ${JSON.stringify(renderer.client)}\nconst React = { ...__farmRendererClient }`;
  // A renderer that declares `islands` (RFC 0012) starts its islands with islx's runtime through
  // its own client module, under the same names as React's runtime.
  const rendererIslands =
    isolatedHydrationEnabled &&
    !islandValues &&
    !isReactRenderer(renderer) &&
    getFarmRendererCapabilities(renderer).islands;
  // Whether a document can start this client before its body ends (startsClientEarly, renderer.ts).
  const startsEarly = islandValues || (isolatedHydrationEnabled && isReactRenderer(renderer));
  // Whether a navigation shows its page as soon as the shell arrives (followFarmNavigationStream).
  const streamsNavigations = islandValues || isReactRenderer(renderer);
  // Whether a page shows before its late content under layouts that hydrate (followFarmRootPage).
  const rootPagesStream = streamsNavigations && !islandValues;
  // Islands mode runs on islx (internal/islands-runtime), under the same names.
  const isolatedHydrationImport = rendererIslands
    ? "import { createFarmRendererIslandRuntime } from '@farm.js/core/internal/renderer-islands'"
    : isolatedHydrationEnabled
      ? `${islandValues ? "import { createFarmIsolatedHydrationRuntime, createFarmServerPageBoundary, wrapFarmIsolatedClientGraph, createFarmServerTreeElement, createFarmServerTreeLayout } from '@farm.js/core/internal/islands-runtime'" : "import { createFarmIsolatedHydrationRuntime, createFarmServerPageBoundary, wrapFarmIsolatedClientGraph } from '@farm.js/core/internal/isolated-boundary'\nimport { createFarmServerTreeElement, createFarmServerTreeIsland, createFarmServerTreeLayout } from '@farm.js/core/internal/server-tree'"}`
      : "";
  const docsAdapterImportBlock = generateFarmDocsAdapterClientRuntime(
    docsAdapterUI,
    docsConfigModule,
    // Config resolution keeps an adapter to its UI's renderer, so this is the UI's renderer too.
    isReactRenderer(renderer) ? undefined : renderer.client,
  );
  const isolatedHydrationRuntime = rendererIslands
    ? `const farmIsolatedHydrationRuntime = createFarmRendererIslandRuntime({
  renderer: React,
  load: (reference) => import(/* @vite-ignore */ farmModuleUrl(reference)),
  schedule: scheduleFarmIslandHydration,
});
window.__FARM_ISOLATED_HYDRATION_RUNTIME__ = farmIsolatedHydrationRuntime;
// A hydrating layout keeps a page that doesn't hydrate as server HTML in a plain element. The
// renderer's root never renders the page's islands, so the runtime starts them after each render.
const FarmServerPage = 'div';
// Island modules reach the browser as written, so a client tree has nothing to mark.
function wrapFarmIsolatedClientGraph(_React, element) { return element; }

function disposeFarmIsolatedClientBoundaries(scope) {
  farmIsolatedHydrationRuntime.dispose(scope);
}

async function hydrateFarmIsolatedClientBoundaries(scope = document, signal) {
  await farmIsolatedHydrationRuntime.hydrate(scope, signal);
}

// After a hydrating layout renders another page: release the islands whose markup it replaced,
// and start the new page's.
async function hydrateFarmLayoutPageIslands(container) {
  farmIsolatedHydrationRuntime.prune();
  await hydrateFarmIsolatedClientBoundaries(container);
}

async function createFarmServerTreePageElement() { return null; }
async function buildFarmTreeLayouts() { return true; }
function farmTreeLayoutsWait() { return false; }
function getFarmTreeLayoutComponent() { return null; }
let farmLastRouteState = null;
function rerenderFarmTreeLayouts() {}`
    : isolatedHydrationEnabled
      ? `const farmIsolatedHydrationRuntime = createFarmIsolatedHydrationRuntime({
  ReactRuntime: React,
  hydrateRoot,
  load: (reference) => import(/* @vite-ignore */ farmModuleUrl(reference)),
  schedule: scheduleFarmIslandHydration,
  wrap: wrapWithIntegrationProviders,
${islandValues ? "" : "  loadTree: async () => createFarmServerTreeIsland,\n"}  report(message, error) {
    // The island shows its server HTML and does nothing until the page loads again.
    hasHydrationFailed = true;
    ${islandValues ? "console.error('[islx] ' + message, error);" : "console.warn('[Farm.js] ' + message, error);"}
  },
});
window.__FARM_ISOLATED_HYDRATION_RUNTIME__ = farmIsolatedHydrationRuntime;
// A hydrating layout keeps a non-hydrating page as server HTML; this wrapper runs its islands.
const FarmServerPage = createFarmServerPageBoundary(React, farmIsolatedHydrationRuntime);

function disposeFarmIsolatedClientBoundaries(scope) {
  farmIsolatedHydrationRuntime.dispose(scope);
}

async function hydrateFarmIsolatedClientBoundaries(scope = document, signal) {
  await farmIsolatedHydrationRuntime.hydrate(scope, signal);
}

// A server-tree page (an async page below a hydrating layout) rebuilds in the layout's root.
async function createFarmServerTreePageElement(source, pathname, rest) {
  try {
    return await createFarmServerTreeElement(React, source, {
      load: (reference) => import(/* @vite-ignore */ farmModuleUrl(reference)),
      ServerHtml: FarmServerPage,
      rest,
      // No key: the next page of the same layout updates this one in place, as React Server
      // Components do, instead of unmounting it and building every node again.
    });
  } catch (error) {
    // The whole page comes next, which reports it.
    if (rest) return null;
    console.warn('[Farm.js] Could not rebuild the server tree of ' + pathname + '; its server HTML was kept.', error);
    return null;
  }
}
${FARM_SERVER_TREE_LAYOUT_CLIENT_SOURCE}
let farmLastRouteState = null;

// A hot update to a layout tree's client module renders the route again.
function rerenderFarmTreeLayouts() {
  const route = farmLastRouteState;
  const root = appRoot || reactRoot;
  if (!route || !root) return;
  root.render(
    route.wrap(wrapWithLoadedLayouts(route.page, route.layouts, route.params, route.errorPages, route.layoutSlots)),
  );
}`
      : `async function createFarmServerTreePageElement() { return null; }
async function buildFarmTreeLayouts() { return true; }
function farmTreeLayoutsWait() { return false; }
function getFarmTreeLayoutComponent() { return null; }
let farmLastRouteState = null;
function rerenderFarmTreeLayouts() {}`;

  return `
${rendererClientImports}
${isolatedHydrationImport}
import { createClientPluginManager } from '@farm.js/core/plugin/client'
// Not @farm.js/core/client: that module's graph imports react, which other renderers' apps lack.
import { SPARouter } from '@farm.js/core/internal/spa-router'
import { isFarmRouteActive } from '@farm.js/core/router'
import { createFarmStatusPageProps, farmContentShown, holdFarmLateClicks, installChunkErrorRecovery, installFarmLinkPrefetch, loadFarmTraversedPage, isFarmBlockedNavigationURL, readFarmLinkNavigateOptions, targetsCurrentContext, rememberFarmLinkLocale, rememberFarmRenderedPage, replayFarmQueuedInteraction, scheduleFarmIslandHydration, createFarmSearchParams, searchParamsToObject, setFarmBasePath, setFarmTrailingSlashPreference, stripFarmBasePath } from '@farm.js/core/internal/client-runtime'
${isReactRenderer(renderer) ? "import { createFarmPageBoundaryWrapper, hasFarmPageFailed, localizeActiveFarmRedirect, setFarmRedirectLocalizer } from '@farm.js/core/internal/client-runtime'\n" : ""}import { reviveDeferredData } from '@farm.js/core/deferred'
import {
  createFarmDeploymentMismatchError,
  createFarmDeploymentRequestHeaders,
  isFarmDeploymentMismatchResponse,
} from '@farm.js/core/deployment'
${
  islandValues
    ? "import { getFarmIslandValueHeaders, holdFarmIslandInteractions, keepFarmIslandValues, readFarmDocumentTheme } from '@farm.js/core/internal/client-runtime'"
    : streamsNavigations && isolatedHydrationEnabled
      ? "import { holdFarmIslandInteractions } from '@farm.js/core/internal/client-runtime'"
      : ""
}
${providerClientCode.imports}
${clientPluginEntry.imports}

// Vite appends ?import to a dynamic import of a variable, and the browser keys that URL as a second
// copy of a module other modules import statically: two React contexts, two stores. Vite leaves an
// absolute URL alone. Other files (Markdown pages) need ?import to be served as JavaScript.
function farmModuleUrl(reference) {
  return typeof reference === "string" &&
    reference[0] === "/" &&
    reference[1] !== "/" &&
    /\\.(?:[cm]?[jt]sx?|vue|svelte)(?:$|\\?)/.test(reference)
    ? new URL(reference, location.origin).href
    : reference;
}
${clientCachePersistence.imports}
${docsSearchClientRuntime}
${devtoolsClientRuntime}
${docsAdapterImportBlock}

// ⭐ Farm.js SPA Client Runtime (TanStack Start pattern)
// Uses manifest-based chunk loading - NO HTML fetching!
// Manifest is inlined in HTML via window.__FARM_MANIFEST__

// Expose React for HMR
window.__FARM_REACT__ = React;
const integrationDocumentNavigationMatchers = ${JSON.stringify(documentNavigationMatchers)};

setFarmBasePath(${JSON.stringify(basePath)});
setFarmTrailingSlashPreference(${JSON.stringify(trailingSlash)});
installChunkErrorRecovery();
const farmLoadsAnotherPage = loadFarmTraversedPage();
${clientCachePersistence.init}

let reactRoot = null;
${isolatedHydrationRuntime}

function matchesDocumentNavigation(pathname) {
  pathname = stripFarmBasePath(pathname);
  return integrationDocumentNavigationMatchers.some((matcher) => {
    if (matcher === '/(.*)' || matcher === '*') {
      return true;
    }
    if (matcher.endsWith('(.*)')) {
      const prefix = matcher.slice(0, -4);
      return pathname === prefix || pathname.startsWith(prefix + '/');
    }
    return matcher === pathname;
  });
}

${providerClientCode.runtime}

window.__FARM_WRAP_PROVIDERS__ = wrapWithIntegrationProviders;
${isolatedHydrationEnabled ? "window.__FARM_WRAP_CLIENT_GRAPH__ = (element) => wrapFarmIsolatedClientGraph(React, element);" : ""}

function wrapFarmClientRouteGraph(element) {
  const wrapped = wrapWithIntegrationProviders(element);
  ${isolatedHydrationEnabled ? "return wrapFarmIsolatedClientGraph(React, wrapped);" : "return wrapped;"}
}

// Get manifest from window (inlined by server in HTML)
// Fallback to empty manifest if not available yet
const getManifest = () => window.__FARM_MANIFEST__ || { routes: {}, layouts: {}, slots: [], clientEntry: '', sharedAssets: [] };

// A document inlines only the entries its page boots with and names the module that has the
// whole manifest (manifest.module), as production keeps its route table out of the HTML. Code
// that matches another route awaits this first; it imports the module once. A failed import
// keeps the inlined entries, so the router treats other routes as it treats an unknown one.
let farmManifestLoad = null;
function ensureFarmManifest() {
  const inlined = window.__FARM_MANIFEST__;
  if (!inlined || typeof inlined.module !== 'string') return Promise.resolve();
  if (!farmManifestLoad) {
    farmManifestLoad = import(/* @vite-ignore */ new URL(inlined.module, location.origin).href)
      .then((loaded) => {
        const manifest = loaded.getManifest();
        if (window.__FARM_MANIFEST__ !== inlined) return;
        const { module: _module, ...boot } = inlined;
        window.__FARM_MANIFEST__ = {
          ...boot,
          routes: manifest.routes,
          layouts: manifest.layouts,
          slots: manifest.slots,
        };
      })
      .catch((error) => {
        farmManifestLoad = null;
        console.warn('[Farm.js] Could not load the route manifest: ' + inlined.module, error);
      });
  }
  return farmManifestLoad;
}

// ====== CLIENT-SIDE ROUTE MATCHING ======
// Matches URL to route using manifest (no server request!)

function matchSegment(urlSegment, routeSegment) {
  if (!routeSegment.isDynamic) {
    return urlSegment === routeSegment.segment ? {} : null;
  }
  if (routeSegment.isCatchAll) {
    return { [routeSegment.segment]: urlSegment };
  }
  return { [routeSegment.segment]: urlSegment };
}

function decodeRouteSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function matchRoute(pathname, routeSegments) {
  const normalizedPath = pathname === '/' ? '' : pathname.replace(/^\\//, '').replace(/\\/$/, '');
  const pathSegments = normalizedPath ? normalizedPath.split('/').map(decodeRouteSegment) : [];
  
  // Handle catch-all routes
  const hasCatchAll = routeSegments.some(s => s.isCatchAll);
  
  if (!hasCatchAll && pathSegments.length !== routeSegments.length) {
    return null;
  }
  
  const params = {};
  
  for (let i = 0; i < routeSegments.length; i++) {
    const routeSeg = routeSegments[i];
    const pathSeg = pathSegments[i];

    if (routeSeg.isCatchAll) {
      // Collect remaining segments
      params[routeSeg.segment] = pathSegments.slice(i).join('/');
      return params;
    }
    
    if (pathSeg === undefined) {
      if (routeSeg.isOptional) continue;
      return null;
    }
    
    const match = matchSegment(pathSeg, routeSeg);
    if (match === null) return null;
    Object.assign(params, match);
  }
  
  return params;
}

function findRoute(pathname) {
  pathname = stripFarmBasePath(pathname);
  const manifest = getManifest();
  const routes = Object.values(manifest.routes);
  
  for (const route of routes) {
    const params = matchRoute(pathname, route.segments);
    if (params !== null) {
      return { route, params };
    }
  }
  return null;
}

${generateFarmLayoutScopeSource({ dynamic: true })}

function findLayouts(pathname) {
  pathname = stripFarmBasePath(pathname);
  const manifest = getManifest();
  const layouts = Object.values(manifest.layouts);
  const matchingLayouts = [];
  let directory;
  
  for (const layout of layouts) {
    // Route groups add no URL segment: match the layout's URL, then keep a layout in a
    // group or a dynamic folder to the pages inside it.
    const urlPattern = layout.urlPattern || layout.pattern;
    if (urlPattern !== '/' && !isFarmRouteActive(urlPattern, pathname, { exact: false })) continue;
    if (layout.groupScope || layout.dynamicScope) {
      if (directory === undefined) {
        const route = findRoute(pathname)?.route;
        directory = route ? route.directory || route.pattern : null;
      }
      if (!isInFarmLayoutScope(layout, directory)) continue;
    }
    matchingLayouts.push(layout);
  }
  
  return matchingLayouts.sort(
    (a, b) => a.pattern.split('/').filter(Boolean).length - b.pattern.split('/').filter(Boolean).length,
  );
}

// ====== SPA ROUTER ======
// Client-side router - no server requests needed!

class LegacyManifestSPARouter {
  constructor() {
    this.moduleCache = new Map();
    this.prefetchingUrls = new Set();
    this.prefetchObserver = null;
    this.observedPrefetchLinks = new Map();
    this.prefetchTimers = new Map();
    this.viewportPrefetchQueue = [];
    this.viewportPrefetchTasksByHref = new Map();
    this.viewportPrefetchTasksByElement = new Map();
    this.activeViewportPrefetches = 0;
    
    if (typeof window !== 'undefined') {
      window.addEventListener('popstate', this.handlePopState.bind(this));
    }
  }

  setNavigationHandler(handler) {
    this.onNavigate = handler;
  }

  async navigate(href, options = {}) {
    const { replace = false, scroll = true } = options;
    const url = new URL(href, window.location.origin);
    if (isFarmBlockedNavigationURL(url)) return;
    const pathname = url.pathname;
    const search = url.search;
    const fullPath = pathname + search;

    if (matchesDocumentNavigation(pathname)) {
      if (replace) {
        window.location.replace(url.toString());
      } else {
        window.location.assign(url.toString());
      }
      return;
    }

    // Same page - update fragment history without loading route data.
    if (pathname === window.location.pathname && search === window.location.search) {
      if (url.hash === window.location.hash) return;
      if (replace) {
        window.history.replaceState(window.history.state, '', url);
      } else {
        window.history.pushState(window.history.state, '', url);
      }
      if (scroll) {
        if (url.hash) document.querySelector(url.hash)?.scrollIntoView();
        else window.scrollTo(0, 0);
      }
      return;
    }

    // Save scroll position
    this.saveScrollPosition(window.location.pathname + window.location.search);

    try {
      // CLIENT-SIDE route matching - no server request!
      const match = findRoute(pathname);
      if (!match) {
        console.warn('[Farm.js] Route not found:', pathname);
        window.location.href = href;
        return;
      }

      const { route, params } = match;

      // Parse search params
      const searchParams = searchParamsToObject(url.searchParams);

      // Build page data from manifest (no server request!)
      const pageData = {
        route: route, // Full route entry from manifest
        params,
        searchParams,
        layouts: findLayouts(pathname),
      };

      // Update URL
      if (replace) {
        window.history.replaceState({ path: fullPath }, '', fullPath);
      } else {
        window.history.pushState({ path: fullPath }, '', fullPath);
      }

      // Navigate using the handler
      if (this.onNavigate) {
        await this.onNavigate(pageData);
      }
      applyCanonicalPathFromProps(currentPageProps);

      // Handle scroll
      if (scroll) {
        if (url.hash) {
          const element = document.querySelector(url.hash);
          if (element) element.scrollIntoView();
        } else {
          window.scrollTo(0, 0);
        }
      }
    } catch (error) {
      console.error('[Farm.js] Navigation error:', error);
      window.location.href = href; // Fallback
    }
  }

  async prefetch(href) {
    // Prefetching disabled in dev mode to avoid Vite dep optimization issues
    // In production, assets are already bundled and prefetched via link tags
    if (import.meta.env?.DEV) return;
    
    const url = new URL(href, window.location.origin);
    const pathname = url.pathname;

    if (this.prefetchingUrls.has(pathname)) return;

    // Find route in manifest
    const match = findRoute(pathname);
    if (!match) return;

    // Only prefetch routes that will hydrate on the client.
    if (!match.route.isClientComponent && !match.route.shouldHydrate) return;
    if (match.route.islandStrategy && match.route.islandStrategy !== 'load') return;

    const modulePath = match.route.modulePath;
    if (this.moduleCache.has(modulePath)) return;

    this.prefetchingUrls.add(pathname);
    try {
      // Prefetch by importing the module (Vite caches it)
      const module = await import(/* @vite-ignore */ farmModuleUrl(modulePath));
      this.moduleCache.set(modulePath, module);
      pageModuleCache.set(modulePath, module);
    } catch (error) {
      // Silently fail for prefetch
    } finally {
      this.prefetchingUrls.delete(pathname);
    }
  }

  observeForPrefetch(element) {
    if (typeof IntersectionObserver === 'undefined') return;
    const href = element.getAttribute('href');
    if (!href || this.isExternalUrl(href)) return;
    this.unobserveForPrefetch(element);
    const observer = this.getPrefetchObserver();
    this.observedPrefetchLinks.set(element, href);
    observer.observe(element);
  }

  unobserveForPrefetch(element) {
    if (this.observedPrefetchLinks.delete(element)) {
      this.prefetchObserver?.unobserve(element);
    }
    const timer = this.prefetchTimers.get(element);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.prefetchTimers.delete(element);
    }
    this.cancelViewportPrefetch(element);
  }

  getPrefetchObserver() {
    if (this.prefetchObserver) return this.prefetchObserver;
    this.prefetchObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const element = entry.target;
        const href = this.observedPrefetchLinks.get(element);
        if (!href) continue;
        this.prefetchObserver.unobserve(element);
        this.observedPrefetchLinks.delete(element);
        const timer = setTimeout(() => {
          if (this.prefetchTimers.get(element) !== timer) return;
          this.prefetchTimers.delete(element);
          this.enqueueViewportPrefetch(element, href);
        }, 100);
        this.prefetchTimers.set(element, timer);
      }
    }, { rootMargin: '200px' });
    return this.prefetchObserver;
  }

  enqueueViewportPrefetch(element, href) {
    let task = this.viewportPrefetchTasksByHref.get(href);
    if (!task) {
      task = { href, elements: new Set(), started: false };
      this.viewportPrefetchTasksByHref.set(href, task);
      this.viewportPrefetchQueue.push(task);
    }
    task.elements.add(element);
    this.viewportPrefetchTasksByElement.set(element, task);
    this.drainViewportPrefetchQueue();
  }

  cancelViewportPrefetch(element) {
    const task = this.viewportPrefetchTasksByElement.get(element);
    if (!task) return;
    this.viewportPrefetchTasksByElement.delete(element);
    task.elements.delete(element);
    if (task.elements.size > 0) return;
    if (task.started) return;
    if (this.viewportPrefetchTasksByHref.get(task.href) === task) {
      this.viewportPrefetchTasksByHref.delete(task.href);
    }
  }

  drainViewportPrefetchQueue() {
    while (this.activeViewportPrefetches < 4 && this.viewportPrefetchQueue.length > 0) {
      const task = this.viewportPrefetchQueue.shift();
      for (const element of task.elements) {
        if (targetsCurrentContext(element)) break;
        this.cancelViewportPrefetch(element);
      }
      if (task.elements.size === 0) continue;
      task.started = true;
      this.activeViewportPrefetches += 1;
      let prefetchResult;
      try {
        prefetchResult = this.prefetch(task.href);
      } catch {
        prefetchResult = undefined;
      }
      Promise.resolve(prefetchResult)
        .catch(() => undefined)
        .finally(() => {
          if (this.viewportPrefetchTasksByHref.get(task.href) === task) {
            this.viewportPrefetchTasksByHref.delete(task.href);
          }
          for (const element of task.elements) {
            if (this.viewportPrefetchTasksByElement.get(element) === task) {
              this.viewportPrefetchTasksByElement.delete(element);
            }
          }
          this.activeViewportPrefetches -= 1;
          this.drainViewportPrefetchQueue();
        });
    }
  }

  async handlePopState(event) {
    if (document.documentElement.dataset.farmDocsRuntime === 'true') return;

    const pathname = window.location.pathname;
    const search = window.location.search;
    
    try {
      // Client-side route matching for back/forward
      const match = findRoute(pathname);
      if (!match) {
        window.location.reload();
        return;
      }

      const { route, params } = match;
      const url = new URL(window.location.href);
      const searchParams = searchParamsToObject(url.searchParams);

      const pageData = {
        route: route,
        params,
        searchParams,
        layouts: findLayouts(pathname),
      };

      if (this.onNavigate) await this.onNavigate(pageData);
      this.restoreScrollPosition(pathname + search);
    } catch (error) {
      console.error('[Farm.js] Popstate error:', error);
      window.location.reload();
    }
  }

  isExternalUrl(href) {
    return href.startsWith('http://') || href.startsWith('https://') || href.startsWith('//');
  }

  saveScrollPosition(path) {
    try {
      sessionStorage.setItem('farm-scroll-' + path, JSON.stringify({ x: window.scrollX, y: window.scrollY }));
    } catch {}
  }

  restoreScrollPosition(path) {
    try {
      const saved = sessionStorage.getItem('farm-scroll-' + path);
      if (saved) {
        const { x, y } = JSON.parse(saved);
        setTimeout(() => window.scrollTo(x, y), 0);
      }
    } catch {}
  }
}

// Initialize the SPA router
const spaRouter = new SPARouter({
  shouldUseDocumentNavigation: matchesDocumentNavigation,
  ${
    islandValues
      ? "fetchNavigationDocument: fetchFarmNavigationDocument,"
      : startsEarly || rootPagesStream
        ? "documentNavigationWhileLoading: true,"
        : ""
  }${streamsNavigations && !islandValues ? "\n  streamedPageData: { link: linkFarmNavigationRequest, read: readFarmPageDataStream }," : ""}
});
window.__FARM_SPA_ROUTER__ = spaRouter;

const farmClientRuntime = createClientPluginManager(
  ${clientPluginEntry.registrations},
  {
    router: spaRouter,
    isDev: import.meta.env?.DEV === true,
    isProd: import.meta.env?.PROD === true,
    deploymentId: window.__FARM_DEPLOYMENT_ID__,
  },
);
spaRouter.setClientPluginManager(farmClientRuntime);
window.__FARM_CLIENT_RUNTIME__ = farmClientRuntime;
void farmClientRuntime.start();

if (import.meta.hot) {
  // Vite awaits a promise returned from dispose before evaluating the new
  // module, so the old runtime is fully closed before its successor starts.
  // The router is destroyed afterwards — plugins may still touch navigation
  // during close — and unconditionally, or every entry reload would leave
  // another popstate/beforeunload listener behind.
  import.meta.hot.dispose(async () => {
    try {
      await farmClientRuntime.close('hmr');
    } finally {
      spaRouter.destroy();
    }
  });
}

// Cache for loaded page modules
const pageModuleCache = new Map();

// Current page state for React rendering
let currentPageComponent = null;
let currentPageProps = {};
let appRoot = null;

// Layout modules are cached independently so nested client-aware layouts are
// composed with the same root-to-leaf structure that the server rendered.
const layoutComponentCache = new Map();

// Track if we've taken over rendering from SSR
let hasClientTakenOver = false;
let farmFailedPages = 0;
const routeSlotRoots = new Map();
const routeSlotContainers = new Map();
const routeSlotDefinitions = new Map();
let activeRouteInterception = null;
let pendingPageHydrationController = null;

function cancelPendingPageHydration() {
  pendingPageHydrationController?.abort();
  pendingPageHydrationController = null;
}

function normalizeServerProps(rawProps) {
  const props = rawProps && typeof rawProps === 'object' ? { ...rawProps } : {};
  if (props.middleware && props.middleware.data && !(props.middleware.data instanceof Map)) {
    props.middleware = { ...props.middleware, data: new Map(Object.entries(props.middleware.data)) };
  }
  if (props.context && props.context.data && !(props.context.data instanceof Map)) {
    props.context = { ...props.context, data: new Map(Object.entries(props.context.data)) };
  }
  // An error or not-found page's props name its route, and an error page's error is JSON.
  return createFarmStatusPageProps(props);
}

function getRouteSlotKey(slot) {
  return slot.ownerPattern + ':' + slot.name;
}

async function renderRouteSlot(slot, mode = 'render', isCurrent = () => true) {
  const container = document.getElementById(slot.containerId);
  if (!container || !slot.modulePath) return false;
  if (mode === 'intercept' && !slot.isClientComponent && !slot.shouldHydrate) {
    return false;
  }

  let slotModule = pageModuleCache.get(slot.modulePath);
  if (!slotModule) {
    slotModule = await import(/* @vite-ignore */ farmModuleUrl(slot.modulePath));
    pageModuleCache.set(slot.modulePath, slotModule);
    // A navigation while it loaded: the element shows another page's slot now, or is gone.
    if (!container.isConnected || !isCurrent()) return false;
  }
  const SlotComponent = slotModule?.default;
  if (!SlotComponent) return false;

  const props = reviveDeferredData(
    normalizeServerProps(slot.props || {}),
    window.__FARM_DEFERRED_DATA__ || {},
  );
  props.searchParams = createFarmSearchParams(props.searchParams ?? {});
  let element = wrapWithIntegrationProviders(React.createElement(SlotComponent, props));
  ${isolatedHydrationEnabled ? "element = wrapFarmIsolatedClientGraph(React, element);" : ""}
  const key = getRouteSlotKey(slot);
  const existingRoot = routeSlotRoots.get(key);

  if (mode === 'hydrate') {
    // The slot stayed on screen through a navigation: it takes its new props.
    if (existingRoot) existingRoot.render(element);
    else routeSlotRoots.set(key, hydrateRoot(container, element));
  } else {
    if (existingRoot) {
      try { existingRoot.unmount(); } catch (error) {}
    }
    const root = createRoot(container);
    root.render(element);
    routeSlotRoots.set(key, root);
  }

  routeSlotContainers.set(key, container);
  routeSlotDefinitions.set(key, slot);
  return true;
}

function hasRouteSlotRoot(container) {
  return Array.from(routeSlotRoots.keys()).some((key) => routeSlotContainers.get(key) === container);
}

function unmountRouteSlot(key) {
  try { routeSlotRoots.get(key).unmount(); } catch (error) {}
  routeSlotRoots.delete(key);
}

// Before a navigation swaps: unmounts the slots that show another page next. The others keep
// their root.
function releaseRouteSlotRoots(nextSlots) {
  for (const key of Array.from(routeSlotRoots.keys())) {
    const next = nextSlots.find((slot) => getRouteSlotKey(slot) === key);
    if (!isSameFarmSlotPage(routeSlotDefinitions.get(key), next)) unmountRouteSlot(key);
  }
}

// After it: the slots on screen are the next page's, and those that left with their layout unmount.
async function showRouteSlots(nextSlots) {
  for (const key of Array.from(routeSlotRoots.keys())) {
    if (!routeSlotContainers.get(key).isConnected) unmountRouteSlot(key);
  }
  rememberRouteSlots(nextSlots);
  await hydrateInitialRouteSlots();
}

function rememberRouteSlots(slots) {
  window.__FARM_ROUTE_SLOTS__ = slots;
  routeSlotDefinitions.clear();
  for (const slot of slots) routeSlotDefinitions.set(getRouteSlotKey(slot), slot);
}

async function hydrateInitialRouteSlots() {
  const slots = Array.isArray(window.__FARM_ROUTE_SLOTS__)
    ? window.__FARM_ROUTE_SLOTS__
    : [];
  let hydrated = false;

  const isCurrent = () => window.__FARM_ROUTE_SLOTS__ === slots;
  for (const slot of slots) {
    if (!isCurrent()) break;
    routeSlotDefinitions.set(getRouteSlotKey(slot), slot);
    if (!slot.isClientComponent && !slot.shouldHydrate) continue;
    try {
      const slotHydrated = await renderRouteSlot(slot, 'hydrate', isCurrent);
      hydrated = slotHydrated || hydrated;
      if (slotHydrated) {
        replayPreHydrationClicks(document.getElementById(slot.containerId));
      }
    } catch (error) {
      console.warn('[Farm.js] Could not hydrate route slot:', slot.name, error);
    }
  }

  return hydrated;
}

async function renderRouteInterception(pageData, isCurrent) {
  const slots = Array.isArray(pageData.routeSlots)
    ? pageData.routeSlots.filter((slot) => slot.interception)
    : [];
  if (!pageData.interception || slots.length === 0) return false;

  // A modal opened from another one takes its place: below both is what the first one covered.
  const open = activeRouteInterception;
  const previous = new Map();
  for (const slot of slots) {
    const key = getRouteSlotKey(slot);
    previous.set(key, (open?.previous.has(key) ? open.previous : routeSlotDefinitions).get(key) || null);
    if (!(await renderRouteSlot(slot, 'intercept', isCurrent))) {
      return false;
    }
  }
  for (const slot of open?.slots || []) {
    const key = getRouteSlotKey(slot);
    if (!previous.has(key)) await restoreRouteSlot(slot, open.previous.get(key));
  }

  activeRouteInterception = {
    from: pageData.interception.from,
    slots,
    previous,
  };
  return true;
}

// Puts back what a slot showed before a modal opened in it.
async function restoreRouteSlot(slot, previous) {
  const key = getRouteSlotKey(slot);
  const root = routeSlotRoots.get(key);
  if (root) {
    try { root.unmount(); } catch (error) {}
    routeSlotRoots.delete(key);
  }

  if (previous && (previous.isClientComponent || previous.shouldHydrate)) {
    await renderRouteSlot(previous, 'render');
    return;
  }
  const container = document.getElementById(slot.containerId);
  if (container) container.replaceChildren();
  if (previous) routeSlotDefinitions.set(key, previous);
  else routeSlotDefinitions.delete(key);
}

async function clearRouteInterception(destination) {
  if (!activeRouteInterception) return false;
  const active = activeRouteInterception;
  activeRouteInterception = null;

  for (const slot of active.slots) {
    await restoreRouteSlot(slot, active.previous.get(getRouteSlotKey(slot)));
  }

  if (!active.from) return false;
  const background = new URL(active.from, window.location.origin);
  return destination === background.pathname + background.search;
}

function applyCanonicalPathFromProps(props) {
  const canonicalPath = props && typeof props.__farmCanonicalPath === 'string'
    ? props.__farmCanonicalPath
    : null;
  if (!canonicalPath) return;
  const currentPath = window.location.pathname + window.location.search;
  if (canonicalPath === currentPath) return;
  window.history.replaceState({ ...(window.history.state || {}), path: canonicalPath }, '', canonicalPath);
}

function replayPreHydrationClicks(container = null) {
  if (!container) {
    markFarmHydrated();
  } else {
    container.dataset.farmIslandHydrated = 'true';
  }

  const queue = Array.isArray(window.__FARM_PREHYDRATION_CLICK_QUEUE__)
    ? window.__FARM_PREHYDRATION_CLICK_QUEUE__
    : [];
  if (queue.length === 0) return;

  const queuedClicks = [];
  const remainingClicks = [];
  for (const queuedClick of queue) {
    const target = queuedClick?.target;
    if (!container || (target instanceof Node && container.contains(target))) {
      queuedClicks.push(queuedClick);
    } else {
      remainingClicks.push(queuedClick);
    }
  }
  queue.splice(0, queue.length, ...remainingClicks);
  for (const queuedClick of queuedClicks) {
    const target = queuedClick?.target;
    if (!(target instanceof Element) || target.isConnected === false) continue;
    // A held submit is replayed as a submit; click() on a form does nothing.
    setTimeout(() => replayFarmQueuedInteraction(target, queuedClick.kind), 0);
  }
}

function markFarmHydrated() {
  window.__FARM_HYDRATED__ = true;
  document.documentElement.dataset.farmHydrated = 'true';
}

async function buildClientHydrationElement(
  PageComponent,
  pageProps,
  loadingModuleOverride,
) {
  let element = React.createElement(PageComponent, pageProps);
  const loadingModulePath = loadingModuleOverride === undefined
    ? window.__FARM_LOADING_MODULE__
    : loadingModuleOverride;

  if (loadingModulePath) {
    try {
      const loadingModule = await import(/* @vite-ignore */ farmModuleUrl(loadingModulePath));
      const LoadingComponent = loadingModule?.default;
      if (LoadingComponent) {
        const loadingFallback = React.createElement(LoadingComponent, {
          params: pageProps?.params || {},
          path: pageProps?.path || window.location.pathname,
        });
        element = React.createElement(React.Suspense, { fallback: loadingFallback }, element);
      }
    } catch (error) {
      console.error(
        '[Farm.js] Loading boundary failed to load and was skipped: ' + loadingModulePath,
        error,
      );
    }
  }

  return element;
}

async function loadLayoutComponents(layouts = [], params = {}, source, rest) {
  // A layout rendered as a server tree rebuilds from source (the document, or a
  // navigation's HTML) instead of importing its module. Null when one cannot.
  const loadedLayouts = [];
  // A navigation's layout list names modules only; the manifest knows which render as trees.
  const manifestLayouts = Object.values(getManifest().layouts || {});
  const isTreeLayout = (layout) =>
    layout?.serverTree === true ||
    manifestLayouts.some((entry) => entry.pattern === layout?.pattern && entry.serverTree === true);
  const treeLayouts = layouts.filter(isTreeLayout);
  if (
    treeLayouts.length > 0 &&
    !(await buildFarmTreeLayouts(treeLayouts, params, source || document.getElementById('root') || document, {
      load: (reference) => import(/* @vite-ignore */ farmModuleUrl(reference)),
      onUpdate: rerenderFarmTreeLayouts,
      rest,
    }))
  ) {
    return null;
  }

  for (const layout of layouts) {
    if (isTreeLayout(layout)) {
      loadedLayouts.push({ ...layout, Component: getFarmTreeLayoutComponent(layout.pattern) });
      continue;
    }
    if (!layout?.modulePath) continue;
    try {
      let LayoutComponent = layoutComponentCache.get(layout.modulePath);
      if (!LayoutComponent) {
        const layoutModule = await import(/* @vite-ignore */ farmModuleUrl(layout.modulePath));
        LayoutComponent = layoutModule.default;
        if (LayoutComponent) {
          layoutComponentCache.set(layout.modulePath, LayoutComponent);
        }
      }
      if (LayoutComponent) loadedLayouts.push({ ...layout, Component: LayoutComponent });
    } catch (error) {
      // Skipping the layout leaves the client tree different from the server's,
      // so React discards the server rendered markup for this branch, including
      // whatever the layout drew. Losing visible UI deserves more than a warning.
      console.error(
        '[Farm.js] Layout failed to load and was skipped: ' + layout.modulePath +
          '. The client tree no longer matches the server, so React will discard the ' +
          'server rendered markup for this route, including anything this layout renders.',
        error,
      );
    }
  }

  return loadedLayouts;
}

${FARM_LAYOUT_ELEMENT_CLIENT_SOURCE}
${FARM_SAME_SLOT_PAGE_SOURCE}
${createFarmLayoutSlotsSource({
  clientSlots: {
    key: "getRouteSlotKey",
    development: true,
    render: `if (!slot.isClientComponent && !slot.shouldHydrate) return;
  renderRouteSlot(slot, mode).catch(function(error) {
    console.warn("[Farm.js] Could not render route slot:", slot.name, error);
  });`,
  },
  carriesIslands: islandValues,
  isolatedHydration: isolatedHydrationEnabled,
})}
function wrapWithLoadedLayouts(element, loadedLayouts, params, errorPages, layoutSlots) {
  let wrapped = element;
  const wrapWithBoundaries = createFarmPageBoundaries(errorPages, params, true);
  for (let index = loadedLayouts.length - 1; index >= 0; index--) {
    const layout = loadedLayouts[index];
    wrapped = wrapWithBoundaries(wrapped, layout.pattern);
    wrapped = createFarmLayoutElement(
      layout.Component,
      layout.pattern,
      wrapped,
      params,
      getFarmLayoutSlotProps(layoutSlots, layout.pattern),
    );
  }
  return wrapWithBoundaries(wrapped);
}

${
  isReactRenderer(renderer)
    ? `setFarmRedirectLocalizer(localizeActiveFarmRedirect);

// What puts the page's error boundaries around it (client/error-page-boundary.ts). Below a layout
// the browser renders, an error page takes the page's boundary element too.
function createFarmPageBoundaries(errorPages, params, inLayouts) {
  return createFarmPageBoundaryWrapper(React, {
    errorPages: (errorPages || []).map((page) => ({
      pattern: page.pattern,
      load: () =>
        import(/* @vite-ignore */ farmModuleUrl(page.modulePath)).then((module) => module.default),
    })),
    path: window.location.pathname,
    params: params || {},
    wrap: (page) => {
      const failed = React.createElement(FarmFailedPage, null, page);
      return inLayouts ? createLayoutPageBoundary(true, 'load', failed) : failed;
    },
  });
}

// Around an error page that stands in for a page: an update loads the page again.
function FarmFailedPage({ children }) {
  React.useEffect(() => {
    farmFailedPages++;
    return () => {
      farmFailedPages--;
    };
  }, []);
  return children;
}`
    : `// A page that fails in the browser keeps its DOM under this renderer.
function createFarmPageBoundaries() {
  return (element) => element;
}`
}

function getCurrentSearchParams() {
  const url = new URL(window.location.href);
  return searchParamsToObject(url.searchParams);
}

function parseClientRouteSchema(schema, value, label) {
  if (!schema || typeof schema.parse !== 'function') {
    return value;
  }

  try {
    return schema.parse(value);
  } catch (error) {
    throw new Error('Invalid route ' + label + ': ' + (error?.message || String(error)));
  }
}

async function buildRouteComponentProps(pageModule, params, searchParams, path, existingProps) {
  if (existingProps?.__farmRoutePropsResolved === true) {
    const revivedProps = reviveDeferredData(
      existingProps,
      window.__FARM_DEFERRED_DATA__ || {},
    );
    window.__FARM_PROPS__ = revivedProps;
    return {
      ...revivedProps,
      searchParams: createFarmSearchParams(revivedProps.search ?? revivedProps.searchParams ?? {}),
      path: revivedProps.path || path,
    };
  }

  if (typeof pageModule?.__farmResolveRouteProps === 'function') {
    const rawProps = {
      ...(existingProps || {}),
      params,
      searchParams: createFarmSearchParams(searchParams),
      path,
    };
    // Keep top-level route errors inside the router's navigation transaction.
    // Explicit defer() values can still suspend nested UI after this resolves.
    return await pageModule.__farmResolveRouteProps(rawProps);
  }

  const schemas = pageModule?.__farmRouteSchemas;
  const parsedParams = parseClientRouteSchema(schemas?.params, params, 'params');
  const parsedSearch = parseClientRouteSchema(schemas?.search, searchParams, 'search');

  return {
    ...(existingProps || {}),
    params: parsedParams,
    search: parsedSearch,
    searchParams: createFarmSearchParams(parsedSearch ?? {}),
    path,
  };
}

async function buildWrappedHydrationElement(PageComponent, pageProps, layouts = [], errorPages) {
  const loadedLayouts = (await loadLayoutComponents(layouts, pageProps?.params || {})) || [];
  const pageElement = await buildClientHydrationElement(PageComponent, pageProps);
  const wrappedTree = wrapWithLoadedLayouts(
    pageElement,
    loadedLayouts,
    pageProps?.params || {},
    errorPages,
  );
  return wrapFarmClientRouteGraph(wrappedTree);
}

${
  rootPagesStream
    ? `// Late content with this digest is no failure (late-navigation-recovery.ts).
const farmHydrationOptions = {
  onRecoverableError(error) {
    if (error?.digest === '${FARM_LATE_PAGE_DIGEST}') return;
    (globalThis.reportError || console.error)(error);
  },
};

`
    : ""
}function hydrateFarmRoute(container, route) {
  farmLastRouteState = route;
  updateFarmLayoutSlots(route.layoutSlots);
  ${
    isReactRenderer(renderer)
      ? `return hydrateRoot(container, route.element${rootPagesStream ? ", farmHydrationOptions" : ""});`
      : "return route.layouts.length > 0 ? hydrateRoot(container, route.element, route) : hydrateRoot(container, route.element);"
  }
}

function renderFarmRoute(root, route) {
  farmLastRouteState = route;
  updateFarmLayoutSlots(route.layoutSlots);
  if (route?.layouts?.length > 0 && typeof root.renderRoute === 'function') {
    root.renderRoute(route);
  } else {
    root.render(route.element);
  }
}

function createLayoutPageBoundary(
  pageShouldHydrate,
  islandStrategy,
  pageElement,
  serverHtml,
  rest,
) {
  const props = {
    id: '__farm_page__',
    // Same attributes as the server's page boundary, or React reports a mismatch.
    'data-farm-segment': 'page',
    'data-farm-client': pageShouldHydrate ? 'true' : 'false',
    'data-farm-layout-client': 'true',
    'data-farm-island': 'page',
    'data-farm-island-strategy': islandStrategy || 'load',
    style: { display: 'contents' },
  };
  if (typeof serverHtml === 'string') {
    props.suppressHydrationWarning = true;
    props.dangerouslySetInnerHTML = { __html: serverHtml };
    const as = ${isolatedHydrationEnabled ? "FarmServerPage" : "'div'"};${
      rootPagesStream
        ? `
    if (rest?.document) return React.createElement(FarmDocumentPage, { ...props, rest, as });
    if (rest) return React.createElement(FarmArrivingPage, { ...props, key: rest.id, rest, as });`
        : ""
    }
    return React.createElement(as, props);
  }
  return React.createElement('div', props, pageElement);
}

async function tryHydrateImportedPage(
  container,
  route,
  params,
  layouts,
  useHydrate = false,
  existingProps = null,
  signal = null,
  hydrationOptions = {},
) {
  const modulePath = route?.modulePath;
  const pageShouldHydrate = hydrationOptions.pageShouldHydrate !== false;
  const layoutShouldHydrate = hydrationOptions.layoutShouldHydrate === true;
  // Layouts that hydrate around server HTML need no page module: a docs runtime page has none.
  if ((!modulePath && (pageShouldHydrate || !layoutShouldHydrate)) || signal?.aborted) {
    return false;
  }

  const islandStrategy = hydrationOptions.islandStrategy || route.islandStrategy || 'load';
  const errorPages = hydrationOptions.errorPages || window.__FARM_ERROR_PAGES__;
  // The address names another page once a modal is open over this one, or while Back loads.
  const address =
    hydrationOptions.address && hydrationOptions.address.pathname !== window.location.pathname
      ? hydrationOptions.address
      : window.location;
  let pageElement = null;
  // Import layouts before the page, root first, so Vite injects their CSS in the same
  // layout-then-page order as the server's stylesheet links and the production bundle.
  const loadedLayouts = layoutShouldHydrate
    ? await loadLayoutComponents(layouts, params, hydrationOptions.layoutSource, hydrationOptions.rest)
    : [];
  if (signal?.aborted || !loadedLayouts) return false;

  if (pageShouldHydrate) {
    let pageModule = pageModuleCache.get(modulePath);
    if (!pageModule) {
      pageModule = await import(/* @vite-ignore */ farmModuleUrl(modulePath));
      pageModuleCache.set(modulePath, pageModule);
    }
    if (signal?.aborted || !container?.isConnected) return false;

    const PageComponent = pageModule?.default;
    if (!PageComponent) return false;

    if (
      typeof PageComponent === 'function' &&
      PageComponent.constructor &&
      PageComponent.constructor.name === 'AsyncFunction'
    ) {
      console.warn(
        '[Farm.js] Skipping hydration for ' + modulePath +
        ': async server components cannot run in the browser. ' +
        'Server-rendered HTML is preserved; move interactive UI into a "use client" child of a synchronous page.'
      );
      return false;
    }

    if (PageComponent.__farmServerProps === true && existingProps?.__farmRoutePropsResolved !== true) {
      // This route's guard and data run only on the server, and it did not
      // resolve them (it rendered error or notFound UI): keep its HTML.
      return false;
    }

    currentPageComponent = PageComponent;
    currentPageProps = await buildRouteComponentProps(
      pageModule,
      params,
      searchParamsToObject(new URLSearchParams(address.search)),
      address.pathname,
      existingProps,
    );
    pageElement = await buildClientHydrationElement(
      PageComponent,
      currentPageProps,
      hydrationOptions.loadingModulePath,
    );
  } else if (layoutShouldHydrate) {
    currentPageProps = existingProps || { params };
    // A navigation passes the page element of the document it fetched, read as it is rather
    // than serialized and parsed again; hydration reads the page in this document.
    const serverPage = document.getElementById('__farm_page__');
    const pageSource = hydrationOptions.navigationPage === undefined
      ? serverPage
      : hydrationOptions.navigationPage;
    const serverTree = pageSource
      ? await createFarmServerTreePageElement(pageSource, address.pathname, hydrationOptions.rest)
      : null;
    if (signal?.aborted || !container?.isConnected) return false;
    if (hydrationOptions.rest && !serverTree) {
      // A page without a tree is HTML, which gets the rest of it on screen. One whose tree cannot wait
      // for content comes whole.
      if (!pageSource || pageSource.querySelector('script[type="f/tree"]')) return false;
      hydrationOptions.rest.source = pageSource;
    }
    pageElement = serverTree
      ? // The tree names no component, so its page is the key: another page starts with its own state.
        createLayoutPageBoundary(
          false,
          islandStrategy,
          React.createElement(React.Fragment, { key: modulePath }, serverTree),
        )
      : createLayoutPageBoundary(
          false,
          islandStrategy,
          null,
          pageSource ? pageSource.innerHTML : '',
          hydrationOptions.rest,
        );
  }
  if (signal?.aborted || !container?.isConnected || !pageElement) return false;

  let wrappedElement;
  let routeState = null;
  if (layoutShouldHydrate) {
    if (pageShouldHydrate) {
      pageElement = createLayoutPageBoundary(true, islandStrategy, pageElement);
    }
    const layoutSlots = createFarmLayoutSlots(
      hydrationOptions.layoutSource || document,
      hydrationOptions.routeSlots || window.__FARM_ROUTE_SLOTS__,
      farmLastRouteState?.layoutSlots,
    );
    const wrappedTree = wrapWithLoadedLayouts(pageElement, loadedLayouts, params, errorPages, layoutSlots);
    wrappedElement = wrapFarmClientRouteGraph(wrappedTree);
    routeState = {
      element: wrappedElement,
      // With their slots, for a root that renders the layouts itself.
      layouts: loadedLayouts.map((layout) => ({
        ...layout,
        slots: getFarmLayoutSlotProps(layoutSlots, layout.pattern),
      })),
      layoutSlots,
      page: pageElement,
      params,
      errorPages,
      wrap: wrapFarmClientRouteGraph,
    };
  } else if (useHydrate && container?.id === '__farm_page__') {
    wrappedElement = wrapFarmClientRouteGraph(${isReactRenderer(renderer) ? "createFarmPageBoundaries(errorPages, params, false)(restorePagePosition(React, container, pageElement))" : "pageElement"});
  } else {
    wrappedElement = await buildWrappedHydrationElement(
      currentPageComponent,
      currentPageProps,
      layouts,
      errorPages,
    );
  }
  if (signal?.aborted || !container?.isConnected) return false;

  if (routeState) routeState.element = wrappedElement;

  ${
    islandValues
      ? `if (hydrationOptions.livePage) {
    // In a transition, so data the page still waits for keeps what it showed.
    React.startTransition(() => { (appRoot || reactRoot).render(wrappedElement); });
    return true;
  }

  `
      : ""
  }if (useHydrate) {${
    rootPagesStream
      ? `
    // The page called notFound(), or failed, by now.
    if (hydrationOptions.rest && document.documentElement.dataset.farmLateNotFound === 'true') return false;`
      : ""
  }
    try {
      reactRoot = routeState
        ? hydrateFarmRoute(container, routeState)
        : hydrateRoot(container, wrappedElement);
      window.__FARM_REACT_ROOT__ = reactRoot;
      return true;
    } catch (error) {
      // The page still works, but the server's DOM, focus, and typed input are gone, so say so.
      console.error('[Farm.js] Hydration error; rendering the page on the client instead:', error);
      appRoot = createRoot(container);
      if (routeState) renderFarmRoute(appRoot, routeState);
      else appRoot.render(wrappedElement);
      window.__FARM_REACT_ROOT__ = appRoot;
      hasClientTakenOver = true;
      return true;
    }
  }

  hasClientTakenOver = true;
  const existingRoot = appRoot || reactRoot;
  if (existingRoot && layoutShouldHydrate) {
    renderFarmRoute(existingRoot, routeState);
    appRoot = existingRoot;
    reactRoot = null;
    window.__FARM_REACT_ROOT__ = appRoot;
    return true;
  }
  if (reactRoot) { try { reactRoot.unmount(); } catch (e) {} reactRoot = null; }
  if (appRoot) { try { appRoot.unmount(); } catch (e) {} appRoot = null; }
  appRoot = createRoot(container);
  window.__FARM_REACT_ROOT__ = appRoot;
  if (routeState) renderFarmRoute(appRoot, routeState);
  else appRoot.render(wrappedElement);
  return true;
}

// A boundary is the same layout when its key matches: a layout whose params change renders again.
function readLayoutKey(boundary) {
  return boundary.getAttribute('data-farm-layout-key') || boundary.getAttribute('data-farm-layout-pattern');
}

function findLayoutBoundary(root, key) {
  const boundaries = root.querySelectorAll
    ? root.querySelectorAll('[data-farm-layout-boundary="true"]')
    : [];
  for (const boundary of boundaries) {
    if (readLayoutKey(boundary) === key) return boundary;
  }
  return null;
}

// A layout that renders the document itself has no boundary element: the document names it.
function readDocumentLayoutKeys(source) {
  try {
    const keys = JSON.parse(source.documentElement.getAttribute('data-farm-document-layouts') || '[]');
    return Array.isArray(keys) ? keys.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
}

function readBoundaryLayoutKeys(root) {
  return Array.from(root.querySelectorAll ? root.querySelectorAll('[data-farm-layout-boundary="true"]') : [])
    .map(readLayoutKey)
    .filter(Boolean);
}

// Whether other layouts render the next page's <html>: a route group's, or [lang]/layout.tsx with
// another language. A swap would keep this page's <html> and <body>, so such a page loads.
function needsAnotherDocument(pageData) {
  ${
    islandValues
      ? `// Its HTML can also be in another language: the visitor changed it in another tab, or an action
  // did. A swap would keep the messages of this one.
  const lang = pageData.farmDocument?.lang;
  if (lang && window.__FARM_I18N__ && lang !== window.__FARM_I18N__.locale) return true;`
      : ""
  }
  const current = readDocumentLayoutKeys(document);
  const next = pageData.${islandValues ? "farmDocument?.layoutKeys || pageData." : ""}fragment?.layoutKeys;
  if (!next) return false;
  return (
    current.some((key, index) => next[index] !== key) ||
    ${islandValues ? "(pageData.farmDocument ? next.length > current.length : pageData.fragment.opensDocument === true)" : "pageData.fragment.opensDocument === true"}
  );
}

// Every layout a document shows, outermost first: this page, or one a navigation fetched.
function readLayoutKeys(source) {
  return readDocumentLayoutKeys(source).concat(readBoundaryLayoutKeys(source));
}

${FARM_NAVIGATION_SCRIPT_SOURCE}${createFarmHoistedTagsSource(isReactRenderer(renderer))}

function activateFragmentScripts(root) {
  for (const script of Array.from(root.querySelectorAll?.('script') || [])) {
    script.replaceWith(createFarmNavigationScript(script));
  }
}

function parseNavigationFragment(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
}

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

// A layout's own server output, without what it wraps and without its islands, whose live DOM
// always differs from fresh HTML.
function getLayoutShell(root, keys, index) {
  const shell = findLayoutBoundary(root, keys[index])?.cloneNode(true);
  if (!shell) return null;
  const inner = index + 1 < keys.length
    ? findLayoutBoundary(shell, keys[index + 1])
    : shell.querySelector('#__farm_page__');
  inner?.replaceChildren();
  // A slot changes on its own.
  shell.querySelectorAll('[data-farm-route-slot]').forEach((slot) => slot.replaceChildren());
  return readServerMarkup(shell);
}

function readServerMarkup(shell) {
  removeSuspenseContent(shell);
  // Each island's props stay, without its id, so new props count as a change.
  shell.querySelectorAll('script').forEach((script) => {
    if (script.type !== 'f/props') return script.remove();
    Array.from(script.attributes).forEach((attribute) => {
      if (attribute.name !== 'type') script.removeAttribute(attribute.name);
    });
  });
  shell.querySelectorAll('f-island').forEach((island) => {
    island.replaceChildren();
    Array.from(island.attributes).forEach((attribute) => island.removeAttribute(attribute.name));
  });
  return shell.innerHTML;
}

${islandValues ? FARM_REFRESH_FIELDS_SOURCE : ""}${createFarmNavigationSlotsSource({
    carriesIslands: islandValues,
    isolatedHydration: isolatedHydrationEnabled,
    activateScripts: "activateFragmentScripts",
  })}
// Whether the slots beside a fragment that leaves out the layouts on screen are the ones they
// show. A layout that gets or loses a slot renders again, from the whole page.
function fitsFarmFragmentSlots(container, fragment, currentKeys, nextKeys) {
  const outlet = fragment.querySelector('[data-farm-layout-boundary="true"], #__farm_page__');
  const start = nextKeys.indexOf(outlet?.getAttribute('data-farm-layout-boundary') ? readLayoutKey(outlet) : '');
  const current = start !== -1 && start < currentKeys.length
    ? findLayoutBoundary(container, currentKeys[start])
    : container.querySelector('#__farm_page__');
  return Boolean(outlet && current) &&
    hasSameFarmRouteSlots(listFarmRouteSlots(container, current), listFarmRouteSlots(fragment, outlet));
}

function replaceNavigationBoundary(
  container,
  fragment,
  currentKeys,
  nextKeys,
  refresh = false,
  nextRouteSlots = [],${islandValues ? "\n  livePage = null," : ""}
) {
  let sharedCount = 0;
  while (
    sharedCount < currentKeys.length &&
    sharedCount < nextKeys.length &&
    currentKeys[sharedCount] === nextKeys[sharedCount] &&
    // A refresh renders every layout again: start at the first one whose output changed.
    (!refresh ||
      getLayoutShell(container, currentKeys, sharedCount) ===
        getLayoutShell(fragment, nextKeys, sharedCount))
  ) {
    sharedCount++;
  }
  const fragmentTreeRoot = nextKeys.length > 0
    ? findLayoutBoundary(fragment, nextKeys[0])
    : fragment.querySelector('#__farm_page__');
  const findTarget = (root, keys) => sharedCount < keys.length
    ? findLayoutBoundary(root, keys[sharedCount])
    : root.querySelector('#__farm_page__');
  let currentTarget = findTarget(container, currentKeys);
  let nextTarget = findTarget(fragment, nextKeys);
  let currentSlots = new Map();
  let nextSlots = new Map();
  while (currentTarget && nextTarget) {
    currentSlots = listFarmRouteSlots(container, currentTarget);
    nextSlots = listFarmRouteSlots(fragment, nextTarget);
    if (hasSameFarmRouteSlots(currentSlots, nextSlots)) break;
    // A layout whose slots differ renders again, so it is replaced too.
    currentTarget = sharedCount-- === 0 ? null : findTarget(container, currentKeys);
    nextTarget = currentTarget && findTarget(fragment, nextKeys);
  }
  const changedSlots = currentTarget && nextTarget
    ? listFarmChangedSlots(currentSlots, nextSlots, hasRouteSlotRoot, readServerMarkup)
    : [];
  // After the comparisons: a noscript turned to text serializes escaped in the template's document.
  adoptFarmParsedNodes(fragment);
  swapFarmRouteSlots(changedSlots, nextRouteSlots, refresh);

  if (!currentTarget || !nextTarget) {
    ${isolatedHydrationEnabled ? "disposeFarmIsolatedClientBoundaries(container);" : ""}
    container.replaceChildren(fragment);
    activateFragmentScripts(container);
    window.__FARM_SHELL__?.capture();
    return container;
  }
${
  islandValues
    ? `
  if (livePage && currentTarget === livePage) {
    // No layout changed, and the page renders again in the root it has: nothing moves.
    fragment.replaceChildren();
    return livePage;
  }
  // The page's new HTML gives its place in the new layout to the page on screen.
  const pagePlace = livePage ? nextTarget.querySelector('#__farm_page__') : null;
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
  currentTarget.replaceWith(nextTarget);${
    islandValues
      ? `
  if (pagePlace) {
    // Its scripts ran when it loaded.
    activateFragmentScripts(nextTarget);
    pagePlace.replaceWith(livePage);
  }
  if (fields) restoreFarmServerFields(fields, nextTarget);
  if (!pagePlace) `
      : "\n  "
  }activateFragmentScripts(nextTarget);
  if (fragmentTreeRoot && fragmentTreeRoot !== nextTarget) fragmentTreeRoot.remove();
  dropFarmKeptLayouts(fragment);

  // React's completed streaming markup can include reveal instructions next
  // to the route tree. Execute those support nodes after the boundary exists.
  if (fragment.childNodes.length > 0) {
    const support = document.createElement('div');
    support.hidden = true;
    support.dataset.farmFragmentSupport = 'true';
    while (fragment.firstChild) {
      const node = fragment.firstChild;
      // React's staged Suspense content stays in the root, where a later flush of a streamed
      // navigation reveals it; React removes it then.
      if (isFarmLateContent(node)) {
        container.appendChild(node);
        activateFragmentScripts(node);
      } else {
        support.appendChild(node);
      }
    }
    document.body.appendChild(support);
    activateFragmentScripts(support);
    setTimeout(() => support.remove(), 0);
  }
  return nextTarget;
}

${
  islandValues
    ? `${FARM_NAVIGATION_STREAM_READER_SOURCE}

${FARM_SHARED_NAVIGATION_STREAM_SOURCE}

${FARM_EARLY_NAVIGATION_SOURCE}

// Islands mode navigates as the production client does: it fetches the page itself, names the
// layouts it shows by key (F-Layouts), and asks for flush markers (F-Stream), so the shell arrives
// before slow Suspense content. Other pages (a client page, a layout that hydrates, route slots)
// keep the page-data request.

// A segment response leaves out the layouts the browser said it shows. It fits this page only if
// the page still shows each of them, at the same depth.
function fitsFarmSegment(currentRoot, nextRoot) {
  const nextBoundaries = Array.from(nextRoot.querySelectorAll('[data-farm-layout-boundary="true"]'));
  const lastKept = nextBoundaries
    .map((boundary) => boundary.getAttribute('data-farm-layout-kept') === 'true')
    .lastIndexOf(true);
  if (lastKept === -1) return true;
  const current = readBoundaryLayoutKeys(currentRoot);
  for (let index = 0; index <= lastKept; index++) {
    if (current[index] !== readLayoutKey(nextBoundaries[index])) return false;
  }
  return true;
}

function farmDocumentNavigationRoute(pathname) {
  const match = findRoute(pathname);
  if (!match) return null;
  const route = match.route;
  if (route.isClientComponent || route.shouldHydrate) return null;
  if (route.renderPlan && route.renderPlan.hydration !== 'none') return null;
  const layouts = findLayouts(pathname);
  if (layouts.some((layout) => layout.shouldHydrate)) return null;
  const owners = new Set([route.pattern, ...layouts.map((layout) => layout.pattern)]);
  if ((getManifest().slots || []).some((slot) => owners.has(slot.ownerPattern))) return null;
  return { ...match, layouts };
}

async function fetchFarmNavigationDocument(path, context) {
  const url = new URL(path, window.location.href);
  await ensureFarmManifest();
  const match = farmDocumentNavigationRoute(url.pathname);
  const container = document.getElementById('root');
  if (!match || !container) return null;
  const deploymentId = window.__FARM_DEPLOYMENT_ID__;
  const request = async (keepLayouts) => {
    const link = linkFarmNavigationRequest(context.signal);
    // A refresh renders every layout; so does a page whose layout React owns, which the swap
    // replaces whole.
    const keys =
      keepLayouts && !context.refresh && !activeLayoutShouldHydrate
        ? readBoundaryLayoutKeys(container)
        : [];
    const headers = createFarmDeploymentRequestHeaders(deploymentId, {
      Accept: 'text/html',
      // A refresh arrives whole, like a transition: the islands it keeps are all in it.
      ...(context.refresh ? {} : { 'F-Stream': 'flush' }),
      // The swap keeps the values only the page holds (keepFarmIslandValues).
      ...getFarmIslandValueHeaders(container),
      // A prefetch names its layouts even when it keeps none: that marks it as a navigation,
      // which the server answers without loading.tsx.
      ...(keys.length || context.prefetch ? { 'F-Layouts': JSON.stringify(keys) } : {}),
    });
    const target = url.pathname + url.search;
    const response = await (
      (!context.prefetch && takeFarmEarlyNavigation(target, headers, link.signal)) ||
      fetch(target, { signal: link.signal, redirect: 'manual', headers })
    );
    if (isFarmDeploymentMismatchResponse(response, deploymentId)) {
      const error = createFarmDeploymentMismatchError(response, deploymentId || 'unknown');
      window.dispatchEvent(new CustomEvent('farm:deployment-mismatch', { detail: error }));
      throw error;
    }
    // A manual redirect hides its target, so page data answers this navigation and follows it.
    if (response.type === 'opaqueredirect') return null;
    // An error or anything but HTML: the router loads the document instead.
    if (
      !response.ok ||
      !response.body ||
      !(response.headers.get('content-type') || '').includes('text/html')
    ) {
      throw new Error('Failed to fetch the page: ' + response.status);
    }
    const stream = await readFarmNavigationStream(response.body, response.headers.get('F-Flush'));
    stream.release = link.release;
    return { stream, ...parseFarmNavigationPage(stream.shell, !stream.next) };
  };
  let result = await request(true);
  if (result && result.nextRoot && !fitsFarmSegment(container, result.nextRoot)) {
    result.stream.cancel?.();
    result = await request(false);
  }
  if (!result) return null;
  if (result.redirect) return result;
  if (!result.nextRoot) {
    result.stream.cancel?.();
    throw new Error('The page has no #root');
  }
  const pageData = ({ doc, nextRoot }, openStream) => ({
    openStream,
    props: { params: match.params },
    modulePath: match.route.modulePath,
    isClientComponent: false,
    pageShouldHydrate: false,
    layoutShouldHydrate: false,
    shouldHydrate: false,
    islandStrategy: 'load',
    renderPlan: match.route.renderPlan,
    fragment: {
      html: nextRoot.innerHTML,
      head: doc.head.innerHTML,
      layoutPatterns: match.layouts.map((layout) => layout.pattern),
      layoutKeys: readLayoutKeys(doc),
    },
    theme: readFarmDocumentTheme(doc),
    layoutModules: match.layouts.map((layout) => layout.modulePath),
    stylesheets: Array.from(doc.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]'), (link) => ({
      href: link.getAttribute('href'),
      id: link.getAttribute('data-vite-dev-id'),
    })),
    farmDocument: {
      layoutKeys: readDocumentLayoutKeys(doc),
      lang: doc.documentElement.lang,
      root: context.refresh ? nextRoot : null,
    },
  });
  const { stream } = result;
  if (!stream.next) return pageData(result, null);
  if (!context.prefetch) return pageData(result, () => stream);
  // The router keeps a prefetched page whole. A navigation can show its shell before.
  const open = shareFarmNavigationStream(stream);
  context.onShell?.(pageData(result, open));
  const whole = parseFarmNavigationPage(await readWholeFarmNavigation(open()), true);
  return whole.redirect ? whole : pageData(whole, null);
}
`
    : streamsNavigations
      ? `${FARM_NAVIGATION_STREAM_READER_SOURCE}

${FARM_SHARED_NAVIGATION_STREAM_SOURCE}

// Page data of a page with slow content that is still to come: the data and the page's shell, then
// the rest of the page. The router keeps it once all of it is there (\`context.store\`). A prefetch
// waits for that, and a navigation that joins it gets the shell before (\`context.onShell\`).
async function readFarmPageDataStream(response, context) {
  const stream = await readFarmNavigationStream(response.body, response.headers.get('F-Flush'));
  const data = JSON.parse(stream.shell);
  const shell = data.fragment.html;
  const pageData = (html, openStream) => ({
    ...data,
    openStream,
    fragment: { ...data.fragment, html },
  });
  const wholePage = (html) => {
    const { redirect, late, nextRoot } = parseFarmNavigationPage('<div id="root">' + html, true);
    return redirect ? { redirect } : pageData(late ? nextRoot.innerHTML : html, null);
  };
  if (!context.prefetch) {
    const store = (html) => {
      const page = wholePage(html);
      if (!page.redirect) context.store(page);
    };
    return pageData(shell, () => ({ ...stream, html: shell, release: context.release, store }));
  }
  const open = shareFarmNavigationStream({ ...stream, shell });
  context.onShell(pageData(shell, open));
  return wholePage(await readWholeFarmNavigation(open()));
}
`
      : ""
}
${
  streamsNavigations
    ? `
// Each navigation starts a new generation, so a page left while it streams stops adding content.
let farmNavigationStreamGeneration = 0;

// A page that is whole, such as a prefetched one, can end with a late redirect() or notFound().
function parseFarmNavigationPage(html, whole) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const late = whole && takeFarmLateNavigation(doc);
  if (typeof late === 'string') return { redirect: { location: late, status: 307 } };
  return { doc, late, nextRoot: doc.getElementById('root') };
}

${createFarmNavigationStreamSource(isolatedHydrationEnabled)}
${
  rootPagesStream
    ? `
${createFarmRootPageStreamSource(isolatedHydrationEnabled)}

// The not-found page, or the error, in the page's place, as a document shows it.
function showFarmLatePage(islandStrategy, page) {
  const { layouts, params, errorPages, layoutSlots, wrap } = farmLastRouteState;
  const latePage = createLayoutPageBoundary(false, islandStrategy, null, page.innerHTML);
  renderFarmRoute(appRoot || reactRoot, {
    ...farmLastRouteState,
    page: latePage,
    element: wrap(wrapWithLoadedLayouts(latePage, layouts, params, errorPages, layoutSlots)),
  });
}

// The rest of a page that cannot show without it. Null when it leads to another page.
async function readWholeFarmPage(stream) {
  const html = await readWholeFarmNavigation(stream);
  const { redirect, late, nextRoot } = parseFarmNavigationPage('<div id="root">' + html, true);
  if (redirect) {
    openFarmDocument(redirect.location, false);
    return null;
  }
  stream.store?.(html);
  return addFarmHoistedTags(late ? nextRoot.innerHTML : html, true);
}
`
    : ""
}`
    : ""
}

let activeLayoutKeys = readLayoutKeys(document);
let activeLayoutShouldHydrate = window.__FARM_LAYOUT_SHOULD_HYDRATE__ === true;
let activePageModule = window.__FARM_PAGE_MODULE__;
let activePageShouldHydrate = window.__FARM_PAGE_SHOULD_HYDRATE__ === true;${
    islandValues ? "\nlet activePagePathname = window.location.pathname;" : ""
  }

// Links the stylesheets the next page needs and this document lacks, in the server's order, which
// is their cascade order. The first load of a page can be a navigation: only then does the server
// know what it imports. Returns a promise for each one that loads.
function linkFarmDevStylesheets(stylesheets) {
  const present = new Map();
  for (const sheet of document.querySelectorAll('link[rel="stylesheet"], style[data-vite-dev-id]')) {
    for (const name of [sheet.getAttribute('href'), sheet.getAttribute('data-vite-dev-id')]) {
      if (name) present.set(name.replace(/[?&]t=\\d+$/, ''), sheet);
    }
  }
  const find = ({ href, id }) => present.get(id) || present.get(href);
  const linked = (stylesheet) => {
    const sheet = find(stylesheet);
    return sheet && sheet.tagName === 'LINK' ? sheet : null;
  };
  const loading = [];
  let previous = null;
  stylesheets.forEach((stylesheet, index) => {
    if (find(stylesheet)) {
      previous = linked(stylesheet) || previous;
      return;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = stylesheet.href;
    if (stylesheet.id) link.setAttribute('data-vite-dev-id', stylesheet.id);
    // One that fails to load must not keep the page from showing.
    loading.push(new Promise((resolve) => { link.onload = link.onerror = resolve; }));
    const next = previous ? null : stylesheets.slice(index + 1).map(linked).find(Boolean);
    if (previous) previous.after(link);
    else if (next) next.before(link);
    else document.head.appendChild(link);
    previous = link;
  });
  return loading;
}

let farmPageRenderGeneration = 0;

// ====== MANIFEST-DRIVEN HTML-FRAGMENT NAVIGATION ======
// One page-data response carries both server HTML and the hydration plan.
async function renderPage(pageData, info) {
  const container = document.getElementById('root');
  if (!container) return;
  const generation = ++farmPageRenderGeneration;
  const stylesheets = linkFarmDevStylesheets(pageData.stylesheets || []);
  if (stylesheets.length > 0) {
    await Promise.all(stylesheets);
    // A newer navigation rendered its page meanwhile.
    if (generation !== farmPageRenderGeneration) return;
  }
  // Below a modal that Back or Forward restores, the page is not the one the address names.
  const address = new URL(info?.path ?? window.location.href, window.location.href);
  const destination = address.pathname + address.search;

  if (pageData.interception) {
    const isCurrent = () => generation === farmPageRenderGeneration;
    if (await renderRouteInterception(pageData, isCurrent)) return true;
    // A newer navigation shows its page.
    if (isCurrent()) window.location.assign(destination);
    return;
  }

  if (await clearRouteInterception(destination)) {
    return true;
  }

  if (needsAnotherDocument(pageData)) {
    // The URL already changed. Assigning the same one loads nothing when it has a hash.
    if (window.location.hash) window.location.reload();
    else window.location.assign(destination);
    return;
  }

  // Another page takes this one's place. Below a modal, it goes on loading.
  cancelPendingPageHydration();
  ${streamsNavigations ? "const farmStreamGeneration = ++farmNavigationStreamGeneration;" : ""}
  // Page data carries the route's render plan, which the manifest entry only backs up. Islands
  // mode also reads which layouts render as server trees (loadLayoutComponents).
  if (${islandValues ? "true" : "!pageData.renderPlan"}) await ensureFarmManifest();
  const manifestRoute = findRoute(address.pathname)?.route;
  const renderPlan = pageData.renderPlan || manifestRoute?.renderPlan;
  const hydrationMode = renderPlan?.hydration;
  const route = {
    modulePath: pageData.modulePath,
    isClientComponent: pageData.isClientComponent === true,
    pageShouldHydrate:
      hydrationMode === 'route-island' ||
      hydrationMode === 'route-and-layout-islands' ||
      pageData.pageShouldHydrate === true,
    layoutShouldHydrate:
      hydrationMode === 'layout-island' ||
      hydrationMode === 'route-and-layout-islands' ||
      pageData.layoutShouldHydrate === true,
    shouldHydrate: pageData.shouldHydrate === true,
    islandStrategy: renderPlan?.islandStrategy || pageData.islandStrategy || 'load',
    loadingModulePath: pageData.loadingModulePath,
    errorPages: pageData.errorPages || [],
  };
  const params = pageData.props?.params || {};
  // Page data carries middleware data as JSON, the way a full load embeds it.
  const pageProps = pageData.props ? normalizeServerProps(pageData.props) : pageData.props;
  const nextLayoutPatterns = pageData.fragment?.layoutPatterns || [];
  const nextLayoutKeys = pageData.fragment?.layoutKeys || nextLayoutPatterns;
  const layouts = (pageData.layoutModules || []).map((modulePath, index) => ({
    modulePath,
    pattern: nextLayoutPatterns[index] || (index === 0 ? '/' : modulePath),
    serverTree: pageData.treeLayouts?.includes(nextLayoutPatterns[index]) === true,
  }));
  const path = destination;

  // A legacy server may omit the fragment. Keep one compatibility fallback,
  // but current servers send HTML in the page-data response and avoid this
  // second network round trip.
  const fetchAndSwapHTML = async () => {
    let fragmentHtml = pageData.fragment?.html;
    let hoistedHtml = pageData.fragment?.head ?? fragmentHtml;
    let layoutKeys = nextLayoutKeys;

    // The fragment leaves out the layouts both routes share. When the swap below replaces
    // the whole container (React owns the current layouts and will not keep rendering them,
    // or the next route's layouts hydrate), a fragment without its outer layouts would drop
    // them. Load the complete route for that swap instead.
    const updatesInPlace = activeLayoutShouldHydrate && route.layoutShouldHydrate && (appRoot || reactRoot);
    if (
      typeof fragmentHtml === 'string' &&${islandValues ? "\n      // A fetched document is whole when React owns the current layouts.\n      !pageData.farmDocument &&" : ""}
      (activeLayoutShouldHydrate || route.layoutShouldHydrate) &&
      !updatesInPlace &&
      nextLayoutPatterns.length > 0 &&
      parseNavigationFragment(fragmentHtml)
        .querySelector('[data-farm-layout-boundary="true"]')
        ?.getAttribute('data-farm-layout-pattern') !== nextLayoutPatterns[0]
    ) {
      fragmentHtml = undefined;
    }

    // Around a component that its tree cannot describe, a layout has the page in its own HTML, and
    // only that layout's new HTML has the next page.
    if (updatesInPlace && container.querySelector('f-html #__farm_page__')) fragmentHtml = undefined;

    const nextRouteSlots = (pageData.routeSlots || []).filter((slot) => !slot.interception);
    // The tree of a layout has a place only for the slots that the layout got when it rendered. On
    // an error or not-found page it gets none.
    const shownSlots = farmLastRouteState?.layoutSlots;
    if (
      updatesInPlace &&
      pageData.treeLayouts?.length > 0 &&
      (nextRouteSlots.length !== (shownSlots?.size ?? 0) ||
        nextRouteSlots.some((slot) => !shownSlots.has(slot.containerId)))
    ) {
      fragmentHtml = undefined;
    }

    // The same for a layout on screen that gets or loses a slot.
    if (
      typeof fragmentHtml === 'string' &&${islandValues ? " !pageData.farmDocument &&" : ""}
      !activeLayoutShouldHydrate && !route.layoutShouldHydrate &&
      (nextRouteSlots.length > 0 || container.querySelector('[data-farm-route-slot]')) &&
      !fitsFarmFragmentSlots(container, parseNavigationFragment(fragmentHtml), activeLayoutKeys, layoutKeys)
    ) {
      fragmentHtml = undefined;
    }

    ${streamsNavigations ? "let pageStream = pageData.openStream?.();\n    " : ""}if (typeof fragmentHtml !== 'string') {
      ${streamsNavigations ? "pageStream?.cancel();\n      pageStream = null;\n      " : ""}const deploymentId = window.__FARM_DEPLOYMENT_ID__;
      const response = await fetch(path, {
        headers: createFarmDeploymentRequestHeaders(deploymentId, { 'Accept': 'text/html' }),
      });
      if (isFarmDeploymentMismatchResponse(response, deploymentId)) {
        const error = createFarmDeploymentMismatchError(response, deploymentId || 'unknown');
        window.dispatchEvent(new CustomEvent('farm:deployment-mismatch', { detail: error }));
        window.location.assign(path);
        return false;
      }
      const documentHtml = await response.text();
      const doc = new DOMParser().parseFromString(documentHtml, 'text/html');
      const nextRoot = doc.getElementById('root');
      if (!nextRoot) return false;
      fragmentHtml = nextRoot.innerHTML;
      hoistedHtml = documentHtml;
      layoutKeys = readLayoutKeys(doc);
    }
    ${
      rootPagesStream
        ? `// Under layouts that hydrate, only the root that renders them adds late content to a page.
    if (pageStream && route.layoutShouldHydrate && !(activeLayoutShouldHydrate && (appRoot || reactRoot))) {
      fragmentHtml = await readWholeFarmPage(pageStream);
      pageStream = null;
      if (fragmentHtml === null || generation !== farmPageRenderGeneration) return true;
    }
    `
        : ""
    }await addFarmHoistedTags(hoistedHtml);
    // A refresh arrives whole. The fragment has its late content.
    if (info?.refresh === true) fragmentHtml = await addFarmHoistedTags(fragmentHtml, true);
    // A newer navigation rendered its page meanwhile.
    if (generation !== farmPageRenderGeneration) return true;

    ${rootPagesStream ? "let" : "const"} fragment = parseNavigationFragment(fragmentHtml);
    const lateContent = nameFarmLateContent(fragment);
    // As in production, the content that has arrived goes into its place before the page shows.
    revealFarmStreamedContent(fragment);
    ${streamsNavigations ? "if (pageStream) pageStream.lateContent = lateContent;" : ""}
    ${
      isReactRenderer(renderer)
        ? ""
        : `// Content the renderer streamed after the page moves into it before it shows. Its own script
    // moves it later, which could be after the page hydrates, and never in a layout that stays.
    React.revealStreamedContent?.(fragment);
    `
    }const nextPage = fragment.querySelector('#__farm_page__');
    const pageShouldHydrate = route.pageShouldHydrate || route.isClientComponent;
    const layoutShouldHydrate = route.layoutShouldHydrate;
    ${
      isolatedHydrationEnabled
        ? `const hasIsolatedClientBoundaries = Boolean(
      fragment.querySelector('f-island[src]'),
    );
    const shouldHydrate =
      pageShouldHydrate || layoutShouldHydrate || (route.shouldHydrate && !hasIsolatedClientBoundaries);`
        : "const shouldHydrate = route.shouldHydrate || pageShouldHydrate || layoutShouldHydrate;"
    }

    rememberFarmRenderedPage(pageProps, path);

    // Runs as the page shows, before its modules load: a navigation made meanwhile swaps this page,
    // not the one before it.
    const showsPage = () => {
      activeLayoutKeys = layoutKeys;
      activeLayoutShouldHydrate = layoutShouldHydrate;
      activePageModule = route.modulePath;
      activePageShouldHydrate = pageShouldHydrate;${islandValues ? "\n      activePagePathname = address.pathname;" : ""}
      window.__FARM_LOADING_MODULE__ = route.loadingModulePath || null;
      window.__FARM_ERROR_PAGES__ = route.errorPages;
      info?.onShown?.();
    };

    // A React-owned layout can update in place. Rendering the same layout
    // component chain preserves its state while changing only the route child.
    if (activeLayoutShouldHydrate && layoutShouldHydrate && (appRoot || reactRoot)) {
      const renderController = new AbortController();
      pendingPageHydrationController = renderController;
      const renderPage = (nextPage${rootPagesStream ? ", rest" : ""}) => tryHydrateImportedPage(
        container,
        route,
        params,
        layouts,
        false,
        pageProps,
        renderController.signal,
        {
          pageShouldHydrate,
          layoutShouldHydrate,
          address,
          islandStrategy: route.islandStrategy,
          navigationPage: nextPage,
          layoutSource: fragment,
          routeSlots: nextRouteSlots,
          loadingModulePath: route.loadingModulePath,
          errorPages: route.errorPages,${rootPagesStream ? "\n          rest," : ""}
        },
      );
      ${
        rootPagesStream
          ? `const streams = () => farmStreamGeneration === farmNavigationStreamGeneration && container.isConnected;
      const rest = pageStream ? createFarmPageRest(lateContent, () => { if (streams()) info?.onArrived?.(); }) : undefined;
      if (!(await renderPage(nextPage, rest)) && pageStream && !renderController.signal.aborted) {
        // Without a tree that can wait for it, the page shows once its late content is there.
        const whole = await readWholeFarmPage(pageStream);
        pageStream = null;
        if (whole === null || renderController.signal.aborted) return true;
        fragment = parseNavigationFragment(whole);
        nameFarmLateContent(fragment);
        revealFarmStreamedContent(fragment);
        await renderPage(fragment.querySelector('#__farm_page__'));
      }`
          : "await renderPage(nextPage);"
      }
      // A newer navigation shows its page.
      if (renderController.signal.aborted) return true;
      showsPage();${
        rootPagesStream
          ? `
      if (pageStream) {
        void followFarmRootPage(pageStream, fragment, rest, streams, farmTreeLayoutsWait, (target) => {
          openFarmDocument(target, false);
        }, (page) => showFarmLatePage(route.islandStrategy, page));
      }`
          : ""
      }
      ${
        isReactRenderer(renderer)
          ? ""
          : 'await showFarmRenderedHead(pageShouldHydrate ? "page" : "html");\n      '
      }rememberRouteSlots(nextRouteSlots);
      ${rendererIslands ? "await hydrateFarmLayoutPageIslands(container);" : ""}
    } else {
      ${isolatedHydrationEnabled ? "let isolatedHydrationScope = container;" : ""}
      ${
        islandValues
          ? `// A refresh renders the page on screen again. A client page takes its new props in the root it
      // has, as an island does, so its state stays, and so does the result of the action it called.
      let livePage =
        info?.refresh === true &&
        pageShouldHydrate &&
        !layoutShouldHydrate &&
        !activeLayoutShouldHydrate &&
        activePageShouldHydrate &&
        activePageModule === route.modulePath &&
        activePagePathname === address.pathname &&
        nextPage &&
        (appRoot || reactRoot) &&
        // A page that failed starts over from its HTML.
        !hasFarmPageFailed()
          ? container.querySelector('#__farm_page__')
          : null;
      // The server resolved no props for the page this time: its HTML shows instead.
      if (
        livePage &&
        !(await tryHydrateImportedPage(livePage, route, params, layouts, true, pageProps, null, {
          livePage: true,
          pageShouldHydrate,
          layoutShouldHydrate,
          address,
          islandStrategy: route.islandStrategy,
          loadingModulePath: route.loadingModulePath,
          errorPages: route.errorPages,
        }))
      ) {
        livePage = null;
      }
      if (generation !== farmPageRenderGeneration) return true;
      const keepValues = keepFarmIslandValues(container);`
          : ""
      }
      // A refresh updates a root layout that renders <html> in place (document-shell.ts).
      const documentShell =
        info?.refresh === true && window.__FARM_SHELL__ && !activeLayoutShouldHydrate && !layoutShouldHydrate
          ? await import("@farm.js/core/internal/document-shell")
          : null;
      if (generation !== farmPageRenderGeneration) return true;
      let shellChanged = false;
      releaseRouteSlotRoots(nextRouteSlots);
      // A route whose layouts hydrate renders them for its own root (inline client components,
      // islands mode's layout trees), so the HTML of shared layouts is replaced too.
      if (activeLayoutShouldHydrate || layoutShouldHydrate) {
        ${isolatedHydrationEnabled ? "disposeFarmIsolatedClientBoundaries(container);" : ""}
        if (appRoot) { try { appRoot.unmount(); } catch (error) {} appRoot = null; }
        if (reactRoot) { try { reactRoot.unmount(); } catch (error) {} reactRoot = null; }
        ${isReactRenderer(renderer) ? "" : "void showFarmRenderedHead();\n        "}adoptFarmParsedNodes(fragment);
        container.replaceChildren(fragment);
        activateFragmentScripts(container);
        if (!layoutShouldHydrate) window.__FARM_SHELL__?.capture();
      } else {
        ${islandValues ? "if (!livePage) {\n        " : ""}if (appRoot) { try { appRoot.unmount(); } catch (error) {} appRoot = null; }
        if (reactRoot) { try { reactRoot.unmount(); } catch (error) {} reactRoot = null; }
        delete window.__FARM_REACT_ROOT__;${islandValues ? "\n        }" : ""}
        ${isReactRenderer(renderer) ? "" : "void showFarmRenderedHead();"}
        shellChanged = documentShell?.updateFarmDocumentShell(
          ${islandValues ? "pageData.farmDocument?.root || " : ""}
            (pageData.fragment?.documentShell &&
              new DOMParser().parseFromString(pageData.fragment.documentShell, 'text/html').body),
          {
            reveal: revealFarmStreamedContent,
            adopt: adoptFarmParsedNodes,
            activate: activateFragmentScripts,${
              isolatedHydrationEnabled
                ? `${islandValues ? "\n            carryOver: farmIsolatedHydrationRuntime.carryOver," : ""}
            dispose: disposeFarmIsolatedClientBoundaries,`
                : ""
            }
          },
        ) === true;
        ${
          isolatedHydrationEnabled
            ? islandValues
              ? "isolatedHydrationScope = (pageData.farmDocument ? replaceNavigationBoundary(container, fragment, readBoundaryLayoutKeys(container), readBoundaryLayoutKeys(fragment), info?.refresh === true, nextRouteSlots, livePage) : replaceNavigationBoundary(container, fragment, activeLayoutKeys, layoutKeys, info?.refresh === true, nextRouteSlots, livePage)) || container;"
              : "isolatedHydrationScope = replaceNavigationBoundary(container, fragment, activeLayoutKeys, layoutKeys, info?.refresh === true, nextRouteSlots) || container;"
            : islandValues
              ? "if (pageData.farmDocument) replaceNavigationBoundary(container, fragment, readBoundaryLayoutKeys(container), readBoundaryLayoutKeys(fragment), info?.refresh === true, nextRouteSlots, livePage); else replaceNavigationBoundary(container, fragment, activeLayoutKeys, layoutKeys, info?.refresh === true, nextRouteSlots, livePage);"
              : "replaceNavigationBoundary(container, fragment, activeLayoutKeys, layoutKeys, info?.refresh === true, nextRouteSlots);"
        }
      }
      ${isolatedHydrationEnabled ? "if (shellChanged) isolatedHydrationScope = container;" : ""}
      ${islandValues ? "keepValues();" : ""}
      showsPage();
      ${
        streamsNavigations
          ? `if (pageStream) {
        const isCurrent = () => farmStreamGeneration === farmNavigationStreamGeneration && container.isConnected;
        void followFarmNavigationStream(pageStream, container, isCurrent, activateFragmentScripts, info?.onArrived);
      }`
          : ""
      }
      if (nextRouteSlots.length > 0 || routeSlotDefinitions.size > 0) {
        await showRouteSlots(nextRouteSlots);
        if (generation !== farmPageRenderGeneration) return true;
      }

      const hydrationController = new AbortController();
      if (
        shouldHydrate${
          rendererIslands
            ? " || hasIsolatedClientBoundaries"
            : isolatedHydrationEnabled
              ? " || (hasIsolatedClientBoundaries && !layoutShouldHydrate)"
              : ""
        }
      ) {
        pendingPageHydrationController = hydrationController;
      }
      if (shouldHydrate${islandValues ? " && !livePage" : ""}) {
        const hydrationContainer = layoutShouldHydrate
          ? container
          : document.getElementById('__farm_page__') || container;
        const scheduledHydration = scheduleFarmIslandHydration({
          container: hydrationContainer,
          strategy: route.islandStrategy,
          signal: hydrationController.signal,
          hydrate: async () => {
            await tryHydrateImportedPage(
              hydrationContainer,
              route,
              params,
              layouts,
              true,
              pageProps,
              hydrationController.signal,
              {
                pageShouldHydrate,
                layoutShouldHydrate,
                address,
          islandStrategy: route.islandStrategy,
                loadingModulePath: route.loadingModulePath,
                errorPages: route.errorPages,
              },
            );
          },
        });
        if (route.islandStrategy === 'load') {
          await scheduledHydration;
        } else {
          void scheduledHydration.catch((error) => {
            console.warn('[Farm.js] Deferred island hydration failed:', error);
          });
        }
      }
      ${
        isolatedHydrationEnabled
          ? `if (hasIsolatedClientBoundaries${rendererIslands ? "" : " && !layoutShouldHydrate"}) {
        // Not cancelled by a navigation: the swap disposes the islands it removes, and one in a
        // layout it keeps still hydrates.
        await hydrateFarmIsolatedClientBoundaries(isolatedHydrationScope);
        if (hydrationController.signal.aborted) return;
      }`
          : ""
      }
    }

    return true;
  };

  try {
    await fetchAndSwapHTML();
  } catch (error) {
    console.error('[Farm.js] Render error:', error);
    // Fallback to full navigation
    if (info?.path) window.location.reload();
    else window.location.href = path;
  }
}

// Set up the navigation handler
spaRouter.setNavigationHandler(renderPage);

${
  startsEarly || rootPagesStream
    ? `// The client of a page of islands starts while the body streams (an async entry) and hydrates them
// as they arrive. So does one whose layouts hydrate around a page that the server renders
// (createFarmDocumentRest). In islands mode every client starts early, and any other page waits for
// the whole document.
function farmDocumentParsed() {
  if (document.readyState !== 'loading') return Promise.resolve();
  return new Promise((resolve) => {
    document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
  });
}

${
  rootPagesStream
    ? `// Whether the layouts hydrate around a page that the server renders.
function farmHydratesLayoutsOnly() {
  return (
    window.__FARM_LAYOUT_SHOULD_HYDRATE__ === true &&
    window.__FARM_PAGE_SHOULD_HYDRATE__ !== true &&
    window.__FARM_IS_CLIENT__ !== true
  );
}

`
    : ""
}function farmIslandsOnlyDocument() {
  return (
    window.__FARM_HAS_ISOLATED_CLIENT_BOUNDARIES__ === true &&
    window.__FARM_IS_CLIENT__ !== true &&
    window.__FARM_PAGE_SHOULD_HYDRATE__ !== true &&
    window.__FARM_LAYOUT_SHOULD_HYDRATE__ !== true &&
    !(Array.isArray(window.__FARM_ROUTE_SLOTS__) && window.__FARM_ROUTE_SLOTS__.length > 0)
  );
}

`
    : ""
}let hasHydrationFailed = false;

async function hydrate() {
  await window.__FARM_PPR_REFRESH_PROMISE__;
  ${
    startsEarly || rootPagesStream
      ? `// Before the wait, during which a link can open another page.
  rememberFarmRenderedPage(window.__FARM_PROPS__);
  ${rootPagesStream ? "if (farmHydratesLayoutsOnly()) await farmShellParsed();\n  else " : ""}if (!farmIslandsOnlyDocument()) ${islandValues ? "{\n    await farmDocumentParsed();\n    await farmContentShown();\n  }" : "await farmDocumentParsed();"}`
      : ""
  }
  // A PPR refresh that is still retrying must not replace DOM once hydration starts.
  window.__FARM_PPR_HYDRATING__ = true;
  await farmClientRuntime.start();
  ${
    startsEarly || rootPagesStream
      ? `if (window.__FARM_PAGE_LEFT__) {
    // That navigation hydrated its page. The islands of a layout it kept still waited here.
    ${isolatedHydrationEnabled ? "if (!activeLayoutShouldHydrate) await hydrateFarmIsolatedClientBoundaries(document);\n    " : ""}markFarmHydrated();
    return;
  }`
      : ""
  }

  if (isFarmDocsSearchPage()) {
    await mountFarmDocsSearch();
  }

  if (await hydrateFarmDocsAdapterRuntime()) {
    return;
  }

  const rootContainer = document.getElementById('root')
  
  if (!rootContainer) {
    // A document Farm did not render as a page (the docs renderer's) has nothing to hydrate.
    if (window.__FARM_PAGE_MODULE__ !== undefined) {
      console.error('[Farm.js] Root container not found')
    }
    return
  }

  try {
    // Check if this is a client component (set by SSR)
    const isClientComponent = window.__FARM_IS_CLIENT__ === true;
    const modulePath = window.__FARM_PAGE_MODULE__;
    ${
      isolatedHydrationEnabled
        ? `const hasIsolatedClientBoundaries =
      window.__FARM_HAS_ISOLATED_CLIENT_BOUNDARIES__ === true ||
      Boolean(rootContainer.querySelector('f-island[src]'));`
        : ""
    }

    rememberFarmRenderedPage(window.__FARM_PROPS__);
    let pageProps = normalizeServerProps(window.__FARM_PROPS__);
    applyCanonicalPathFromProps(pageProps);

    // A notFound() after the streamed shell swapped the page for the
    // not-found UI (late-navigation-recovery): never hydrate the page that
    // threw. The layouts and islands around it still hydrate.
    const lateNotFound = document.documentElement.dataset.farmLateNotFound === 'true';
    const pageShouldHydrate =
      !lateNotFound &&
      (typeof window.__FARM_PAGE_SHOULD_HYDRATE__ === 'boolean'
        ? window.__FARM_PAGE_SHOULD_HYDRATE__
        : isClientComponent ||
          findRoute(window.location.pathname)?.route?.shouldHydrate === true);
    const layoutShouldHydrate = window.__FARM_LAYOUT_SHOULD_HYDRATE__ === true;
    const shouldHydrate =
      (!lateNotFound && window.__FARM_SHOULD_HYDRATE__ === true) ||
      pageShouldHydrate ||
      layoutShouldHydrate;
    const hydratedSlots = await hydrateInitialRouteSlots();
    ${
      isolatedHydrationEnabled
        ? `if (hasIsolatedClientBoundaries && !pageShouldHydrate && !layoutShouldHydrate) {
      // The document, as production does: more islands can stream in after this runs. Not cancelled
      // by a navigation: an island it removes is disposed with its DOM, and one in a layout it
      // keeps still waits for its trigger.
      const hydrationSession = await farmClientRuntime.beginHydration({
        container: rootContainer || document.body,
        mode: 'hydrate',
      });
      // Each island reports and recovers its own failure, so this resolves once they are live.
      await hydrateFarmIsolatedClientBoundaries(${startsEarly ? "document" : "rootContainer"});
      await farmClientRuntime.completeHydration(hydrationSession);
      // The rest of the document is static server HTML with nothing to hydrate, so
      // stop holding its clicks and submits once the load-strategy islands are live.
      // Deferred islands capture their own interactions, and held targets outside an
      // island are not replayed into DOM no client code owns.
      markFarmHydrated();
      return;
    }`
        : ""
    }
    if (!shouldHydrate) {
      // The page that called notFound() was to hydrate, so its document holds clicks and submits.
      if (hydratedSlots || lateNotFound) replayPreHydrationClicks();
      return
    }
    // Layouts that hydrate around server HTML need no page module: a docs runtime page has none.
    if (!modulePath && (pageShouldHydrate || !layoutShouldHydrate)) {
      console.error('[Farm.js] No page module path found')
      return
    }

    // Use the server-injected props. A document that carries no params (a route
    // without any, or generated HTML) takes them from the current URL, keeping
    // what the server rendered with, such as middleware data.
    if (!pageProps.params || Object.keys(pageProps.params).length === 0) {
      const pathname = window.location.pathname;
      const foundRoute = findRoute(pathname);
      const search = getCurrentSearchParams();
      pageProps = {
        search,
        searchParams: search,
        path: pathname,
        ...pageProps,
        params: foundRoute?.params || {},
      };
    }
    currentPageProps = pageProps;

    // Prefer the exact root-to-leaf layout chain selected by the server. The
    // manifest lookup remains a fallback for generated/static responses.
    const layouts = Array.isArray(window.__FARM_LAYOUTS__)
      ? window.__FARM_LAYOUTS__
      : findLayouts(window.location.pathname);
    const pageContainer = layoutShouldHydrate
      ? rootContainer
      : document.getElementById('__farm_page__') || rootContainer;

    if (!pageContainer) {
      return
    }

    const currentRoute = findRoute(window.location.pathname)?.route;
    const islandStrategy = window.__FARM_ISLAND_STRATEGY__ || currentRoute?.islandStrategy || 'load';
    pageContainer.dataset.farmIsland = 'page';
    pageContainer.dataset.farmIslandStrategy = islandStrategy;

    const address = new URL(window.location.href);
    const hydrationController = new AbortController();
    pendingPageHydrationController = hydrationController;
    try {
      const pageHydration = scheduleFarmIslandHydration({
        container: pageContainer,
        strategy: islandStrategy,
        signal: hydrationController.signal,
        hydrate: async () => {
          if (hydrationController.signal.aborted || !pageContainer.isConnected) return;

          const hydrationSession = await farmClientRuntime.beginHydration({
            container: pageContainer,
            mode: shouldHydrate ? 'hydrate' : 'render',
          });

          let hydrated = false;
          try {
            // A navigation replaced this route before it hydrated. Like a superseded
            // navigation, that is not a failure, so error hooks never see it.
            if (hydrationController.signal.aborted || !pageContainer.isConnected) return;
            const hydratePage = (${rootPagesStream ? "rest" : ""}) => tryHydrateImportedPage(
              pageContainer,
              { modulePath },
              currentPageProps.params || {},
              layouts,
              shouldHydrate,
              currentPageProps,
              hydrationController.signal,
              {
                pageShouldHydrate,
                layoutShouldHydrate,
                islandStrategy,
                address,${rootPagesStream ? "\n                rest," : ""}
              },
            );
            ${
              rootPagesStream
                ? `const rest = document.readyState === 'loading' && layoutShouldHydrate && !pageShouldHydrate
              ? createFarmDocumentRest()
              : undefined;
            hydrated = await hydratePage(rest);
            if (rest && hydrated) {
              // A late notFound() or error: see late-navigation-recovery.ts.
              window.__FARM_SHOW_LATE_PAGE__ = (content) => {
                const page = document.createElement('div');
                page.append(content);
                showFarmLatePage(islandStrategy, page);
              };
            } else if (rest && !hydrationController.signal.aborted) {
              // A tree that cannot wait for content, or a page that failed by now.
              await farmDocumentParsed();
              hydrated = await hydratePage();
            }`
                : "hydrated = await hydratePage();"
            }
            // A navigation replaced this route before it hydrated. Like a superseded
            // navigation, that is not a failure, so error hooks never see it.
            if (hydrationController.signal.aborted || !pageContainer.isConnected) return;
            await farmClientRuntime.completeHydration(hydrationSession);
          } catch (error) {
            await farmClientRuntime.failHydration(hydrationSession, error);
            throw error;
          }

          if (hydrated) {
            // The scheduler owns queue draining and exactly-once click replay.
            markFarmHydrated();
            return;
          }
        },
      });
      ${
        isolatedHydrationEnabled
          ? `// Not cancelled with the page: a navigation disposes the islands it removes, and one in a
      // layout it keeps still waits for its trigger.
      const isolatedHydration =
        hasIsolatedClientBoundaries${rendererIslands ? "" : " &&\n        !layoutShouldHydrate"}
          ? hydrateFarmIsolatedClientBoundaries(rootContainer)
          : Promise.resolve();
      await Promise.all([pageHydration, isolatedHydration]);`
          : "await pageHydration;"
      }
    } finally {
      if (pendingPageHydrationController === hydrationController) {
        pendingPageHydrationController = null;
      }
    }
  } catch (error) {
    hasHydrationFailed = true;
    console.error('[Farm.js] Hydration error:', error)
  }
}

${
  islandValues
    ? `// hydrate() waits for the document itself unless the page is islands only. The boot stops holding
// interactions once this entry runs, so islands, and a route that hydrates as one root, hold them
// here until their schedulers do.
const waitingRoot = document.querySelector('script[data-farm-root]')?.dataset.farmRoot
if (!farmLoadsAnotherPage) {
  hydrate().finally(holdFarmIslandInteractions(waitingRoot ? 'f-island, #' + waitingRoot : 'f-island'))
}`
    : startsEarly || rootPagesStream
      ? `// hydrate() waits for the document itself unless the page is islands only.
if (!farmLoadsAnotherPage) hydrate()`
      : `if (farmLoadsAnotherPage) {
  // Leave the page on screen as it is until then.
} else if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', hydrate)
} else {
  hydrate()
}`
}

// ====== EVENT DELEGATION FOR LINKS ======
// This catches all link clicks even without React hydration
// This is essential for server component pages where React doesn't hydrate

function isModifierEvent(e) {
  return !!(e.metaKey || e.altKey || e.ctrlKey || e.shiftKey);
}

function hasAbsoluteNavigationHref(href) {
  return /^[a-zA-Z][a-zA-Z\\d+.-]*:/.test(href) || href.startsWith('//');
}

document.addEventListener('click', function(event) {
  if (document.documentElement.dataset.farmDocsRuntime === 'true') return;

  // Find the closest anchor element
  let target = event.target;
  while (target && target.tagName !== 'A') {
    target = target.parentElement;
  }
  
  if (!target || target.tagName !== 'A') return;
  
  const href = target.getAttribute('href');
  if (!href) return;
  
  // Leave absolute URLs and non-HTTP schemes to the browser.
  if (hasAbsoluteNavigationHref(href)) return;
  
  // Don't intercept hash-only links
  if (href.startsWith('#')) return;
  
  if (!targetsCurrentContext(target)) return;
  
  // Don't intercept modifier clicks (Ctrl+Click = new tab)
  if (isModifierEvent(event)) return;
  
  // Don't intercept non-left clicks
  if (event.button !== 0) return;
  
  // Don't intercept if already prevented
  if (event.defaultPrevented) return;
  
  // Use SPA router
  event.preventDefault();
  rememberFarmLinkLocale(target);
  spaRouter.navigate(href, readFarmLinkNavigateOptions(target));
});

// Link anchors on a page that does not hydrate prefetch through the router as Link would.
installFarmLinkPrefetch();

if (import.meta.hot) {
  import.meta.hot.on('vite:beforeUpdate', () => {
    // Clear module cache on HMR to pick up changes
    pageModuleCache.clear();
  })

  // New rules of a CSS module. Vite updates the stylesheets the document links itself, except a
  // component's style block (\`linked\`), whose rules take the link's place.
  import.meta.hot.on('${FARM_DEV_CSS_MODULE_EVENT}', ({ id, css, linked }) => {
    for (let sheet of document.querySelectorAll(linked ? '[data-vite-dev-id]' : 'style[data-vite-dev-id]')) {
      if (sheet.getAttribute('data-vite-dev-id') !== id) continue;
      if (sheet.tagName === 'LINK') {
        const style = document.createElement('style');
        style.setAttribute('data-vite-dev-id', id);
        sheet.replaceWith(style);
        sheet = style;
      }
      sheet.textContent = css;
    }
  });

  // An edit to a module this page shows as server HTML, which browser code elsewhere runs too.
  // A page around client components loads again only for its own module, which nothing else
  // updates, so an edit that only a server layout shows does not take their state.
  import.meta.hot.on('${FARM_DEV_SERVER_EDIT_EVENT}', ({ pages, shared }) => {
    if (activePageShouldHydrate) return;
    const live = appRoot || reactRoot || routeSlotRoots.size > 0 || document.querySelector('f-island');
    if (pages.includes(activePageModule) || (shared && !live)) window.location.reload();
  });

  // An error no boundary catches takes the page's root down: React empties its container, and other
  // renderers and islands fail to hydrate. An update has nothing to render into then, so the page
  // loads again. So does one whose error page shows: React does not try a failed page again after
  // the first edit.
  let hasUncaughtError = false;
  window.addEventListener('error', () => {
    hasUncaughtError = true;
  });
  import.meta.hot.on('vite:afterUpdate', () => {
    const containers = document.querySelectorAll('#root, [data-farm-island="page"]');
    if (
      hasHydrationFailed ||
      farmFailedPages > 0 ||
      (hasUncaughtError && Array.from(containers).some((container) => !container.firstElementChild))
    ) {
      window.location.reload();
    }
  });
}
`;
}

function generateServerCode(): string {
  return `
export { FarmApp, createFarmApp } from './app'
export { ServerRenderer } from './server/renderer'
export { RouteManager } from './routing/route-manager'
export * from './types'
`;
}

function serializeClientManifest(bundle: any): string {
  const manifest: Record<string, any> = {};

  for (const [fileName, chunk] of Object.entries(bundle)) {
    if ((chunk as any).type === "chunk") {
      manifest[fileName] = {
        id: fileName,
        chunks: [fileName],
        name: (chunk as any).name || fileName,
      };
    }
  }

  // Nitro skips precompression below 1 KiB. Keep indentation only when removing it
  // would drop a compressed copy and make the manifest larger over the wire.
  const minCompressedBytes = 1024;
  const compact = JSON.stringify(manifest);
  if (compact.length >= minCompressedBytes || Buffer.byteLength(compact) >= minCompressedBytes) {
    return compact;
  }
  const indented = JSON.stringify(manifest, null, 2);
  return Buffer.byteLength(indented) >= minCompressedBytes ? indented : compact;
}

export async function defineConfig(config: FarmVitePluginOptions = {}): Promise<UserConfig> {
  const { loadTailwindVitePlugin } = await import("./build/tailwind");
  const tailwindVitePlugin = await loadTailwindVitePlugin();
  const appRoot = path.resolve(config.root || process.cwd());
  if (config.extends?.length) {
    const { config: layeredConfig } = await import("./layers").then(({ resolveFarmLayers }) =>
      resolveFarmLayers(config, {
        root: appRoot,
        mode: process.env.NODE_ENV === "production" ? "production" : "development",
      }),
    );
    config = layeredConfig;
  }
  config.renderer = resolveFarmRenderer(config.renderer);
  config.images = resolveFarmImageProviderForRuntime(config.images, { root: appRoot, dev: true });
  const rendererVitePlugins = await loadFarmRendererVitePlugins(config.renderer, appRoot, {
    ssr: true,
  });
  // Development-only: these plugins do nothing in a build.
  const reactRefreshPlugins = isReactRenderer(config.renderer || undefined)
    ? await createFarmReactRefreshPlugins()
    : [];
  // Node.js built-in module stubs for browser
  const nodeBuiltinStubs: Record<string, string> = {
    "node:string_decoder":
      "data:text/javascript,export class StringDecoder { write(buf) { return ''; } end() { return ''; } }; export default StringDecoder;",
    "node:buffer":
      "data:text/javascript,export const Buffer = { from: () => ({}), alloc: () => ({}), isBuffer: () => false }; export default { Buffer };",
    "node:stream":
      "data:text/javascript,export class Readable {}; export class Writable {}; export class Transform {}; export default { Readable, Writable, Transform };",
    "node:util":
      "data:text/javascript,export const promisify = (fn) => fn; export const inspect = (obj) => String(obj); export default { promisify, inspect };",
    "node:events":
      "data:text/javascript,export class EventEmitter { on() {} off() {} emit() {} }; export default EventEmitter;",
    "node:path":
      "data:text/javascript,export const join = (...args) => args.join('/'); export const resolve = (...args) => args.join('/'); export default { join, resolve };",
    "node:fs": "data:text/javascript,export default {};",
    "node:url":
      "data:text/javascript,export const URL = globalThis.URL; export const URLSearchParams = globalThis.URLSearchParams; export default { URL, URLSearchParams };",
    "node:crypto":
      "data:text/javascript,export const randomUUID = () => crypto.randomUUID(); export default { randomUUID };",
    "node:os":
      "data:text/javascript,export const platform = () => 'browser'; export const homedir = () => '/'; export default { platform, homedir };",
    "node:child_process": "data:text/javascript,export default {};",
    "node:http": "data:text/javascript,export default {};",
    "node:https": "data:text/javascript,export default {};",
    "node:net": "data:text/javascript,export default {};",
    "node:tls": "data:text/javascript,export default {};",
    "node:zlib": "data:text/javascript,export default {};",
    "node:async_hooks":
      "data:text/javascript,export const AsyncLocalStorage = class {}; export default { AsyncLocalStorage };",
    "node:worker_threads": "data:text/javascript,export default {};",
    "node:perf_hooks":
      "data:text/javascript,export const performance = globalThis.performance; export default { performance };",
    string_decoder:
      "data:text/javascript,export class StringDecoder { write(buf) { return ''; } end() { return ''; } }; export default StringDecoder;",
    buffer:
      "data:text/javascript,export const Buffer = { from: () => ({}), alloc: () => ({}), isBuffer: () => false }; export default { Buffer };",
    stream:
      "data:text/javascript,export class Readable {}; export class Writable {}; export class Transform {}; export default { Readable, Writable, Transform };",
    util: "data:text/javascript,export const promisify = (fn) => fn; export const inspect = (obj) => String(obj); export default { promisify, inspect };",
    events:
      "data:text/javascript,export class EventEmitter { on() {} off() {} emit() {} }; export default EventEmitter;",
    path: "data:text/javascript,export const join = (...args) => args.join('/'); export const resolve = (...args) => args.join('/'); export default { join, resolve };",
    fs: "data:text/javascript,export default {};",
    url: "data:text/javascript,export const URL = globalThis.URL; export const URLSearchParams = globalThis.URLSearchParams; export default { URL, URLSearchParams };",
    crypto:
      "data:text/javascript,export const randomUUID = () => crypto.randomUUID(); export default { randomUUID };",
    os: "data:text/javascript,export const platform = () => 'browser'; export const homedir = () => '/'; export default { platform, homedir };",
    child_process: "data:text/javascript,export default {};",
    http: "data:text/javascript,export default {};",
    https: "data:text/javascript,export default {};",
    net: "data:text/javascript,export default {};",
    tls: "data:text/javascript,export default {};",
    zlib: "data:text/javascript,export default {};",
    async_hooks:
      "data:text/javascript,export const AsyncLocalStorage = class {}; export default { AsyncLocalStorage };",
    worker_threads: "data:text/javascript,export default {};",
    perf_hooks:
      "data:text/javascript,export const performance = globalThis.performance; export default { performance };",
  };

  // Plugin to intercept __vite-browser-external requests
  const viteBrowserExternalPlugin = {
    name: "farm:browser-external-stub",
    enforce: "pre" as const,
    resolveId(id: string) {
      // Handle Vite's browser external markers
      if (id.includes("__vite-browser-external:")) {
        const moduleName = id.replace(/__vite-browser-external:/, "");
        const stub = nodeBuiltinStubs[moduleName];
        if (stub) return stub;
        // Generic stub for unknown node modules
        return "data:text/javascript,export default {};";
      }
      // Handle direct node: imports
      if (id.startsWith("node:")) {
        const stub = nodeBuiltinStubs[id];
        if (stub) return stub;
        return "data:text/javascript,export default {};";
      }
      return null;
    },
  };

  // Custom logger to replace Vite's default logs with Farm.js branding
  const pc = createCliColors();
  let serverStarted = false;
  let startTime = Date.now();

  const farmLogger = {
    info: (msg: string) => {
      // Suppress ALL Vite startup messages - we print our own Farm.js branded output
      if (
        msg.includes("VITE") ||
        msg.includes("vite") ||
        msg.includes("ready in") ||
        msg.includes("Local:") ||
        msg.includes("Network:") ||
        msg.includes("➜") ||
        msg.includes("Port") ||
        msg.includes("trying another")
      ) {
        return;
      }
      // Pass through other info messages
      console.log(msg);
    },
    warn: (msg: string) => console.warn(pc.yellow(msg)),
    warnOnce: (msg: string) => console.warn(pc.yellow(msg)),
    error: (msg: string) => console.error(pc.red(msg)),
    clearScreen: () => {},
    hasErrorLogged: () => false,
    hasWarned: false,
  };

  // Plugin to print Farm.js branding after server starts
  const farmBrandingPlugin = {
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
          const hostConfig = server.config.server.host;
          const isExposed = hostConfig === true || hostConfig === "0.0.0.0";

          console.log("");
          console.log(
            `  ${pc.bold(pc.green("Farm.js"))} ${pc.dim(`v${FARM_VERSION}`)} ${pc.dim(`ready in ${elapsed}ms`)}`,
          );
          console.log("");
          console.log(
            `  ${pc.dim("➜")}  ${pc.bold("Local:")}   ${pc.cyan(`http://localhost:${resolvedPort}/`)}`,
          );
          if (isExposed) {
            // Get actual network address
            const os = require("os");
            const interfaces = os.networkInterfaces();
            for (const name of Object.keys(interfaces)) {
              for (const iface of interfaces[name] || []) {
                if (iface.family === "IPv4" && !iface.internal) {
                  console.log(
                    `  ${pc.dim("➜")}  ${pc.bold("Network:")} ${pc.cyan(`http://${iface.address}:${resolvedPort}/`)}`,
                  );
                  break;
                }
              }
            }
          } else {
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

  return {
    plugins: [
      // `farm dev --desktop`: only the desktop window gets an answer, as in the packaged app.
      farmDesktopDevGuardPlugin(config.basePath),
      createFarmThemeCssPlugin(config.theme, config.basePath),
      tailwindVitePlugin,
      ...(rendererVitePlugins as any[]),
      ...reactRefreshPlugins,
      viteBrowserExternalPlugin,
      farmI18nClientBridgePlugin(),
      farmClientRootPlugin(),
      farmServerOnlyEntriesPlugin({ distDir: config.distDir || ".farm" }),
      farmRendererNeutralEntriesPlugin(config.renderer),
      farmLinkedCoreImportsPlugin(config.experimental?.optimizePackageImports),
      farmIslandContainersPlugin(config),
      farmPlugin(config),
      farmEnvironmentFunctionsPlugin(config),
      farmBrandingPlugin,
    ],
    customLogger: farmLogger,
    clearScreen: false,
    optimizeDeps: {
      ...createFarmClientOptimizeDepsConfig(
        createFarmClientOptimizeDepsEntries(
          appRoot,
          getFarmAppDirectories({ ...config, root: appRoot }),
          config.renderer.componentExtensions,
        ),
        config.renderer,
        appRoot,
      ),
      // Pre-bundle every framework client-runtime entry with the renderer. Without
      // this, Vite can discover a linked Farm entry after the page has loaded,
      // regenerate the optimizer browser hash, and leave the browser runtime
      // holding a different renderer instance from a client component.
      // Exclude server-side packages from browser bundling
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
      ],
    },
    ssr: {
      noExternal: ["farm", "@farm.js/core"],
      // Externalize the renderer to prevent multiple runtime instances during SSR.
      external: [...(config.renderer.dedupe || [])],
    },
    resolve: {
      // Ensure one renderer instance across application and framework modules.
      dedupe: [...(config.renderer.dedupe || [])],
      // Stub out problematic server-only modules during dev mode
      alias: {
        ...getFarmLayerAliases(config.layers),
        ...createFarmSourceAlias(appRoot, config.srcDir),
        // Nitro internals that should not be resolved in browser
        "supports-color":
          "data:text/javascript,export default false; export const supportsColor = false; export const stdout = false; export const stderr = false;",
        "@poppinss/dumper": "data:text/javascript,export default {};",
        "@poppinss/dumper/html":
          "data:text/javascript,export const createScript = () => ''; export const createStyleSheet = () => '';",
        "consola/basic":
          "data:text/javascript,export default { log: console.log, info: console.info, warn: console.warn, error: console.error };",
        youch:
          "data:text/javascript,export default class Youch { toJSON() { return {}; } toHTML() { return ''; } };",
        // Add all node stubs to alias as well
        ...nodeBuiltinStubs,
      },
    },
    define: {
      __FARM_DEV__: JSON.stringify(process.env.NODE_ENV === "development"),
      __FARM_API_BASE_URL__: JSON.stringify(getFarmAPIBaseURLDefine(config)),
      __FARM_PUBLIC_ENV__: JSON.stringify(getPublicEnvDefine(config)),
    },
  };
}
