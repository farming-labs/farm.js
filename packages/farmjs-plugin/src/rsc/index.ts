import {
  loadFarmDevModule,
  FarmDevEnvironmentError,
  _createFarmDevViteCorsMiddleware,
  _invalidateFailedFarmDevModules,
} from "@farm.js/core/plugin";
/**
 * Farm.js RSC Plugin
 *
 * Provides React Server Components support for Farm.js.
 * When enabled, this plugin:
 * - Configures three build environments (rsc, ssr, client)
 * - Generates virtual entry files for routing, rendering, and hydration
 * - Supports server actions when experimental.serverActions is true
 * - Integrates with @vitejs/plugin-rsc for core RSC transforms
 *
 * @example
 * ```ts
 * import { defineConfig } from '@farm.js/plugin/rsc'
 *
 * export default defineConfig({
 *   srcDir: 'src',
 *   experimental: {
 *     serverComponents: true,
 *     serverActions: true,
 *   },
 * })
 * ```
 */

import {
  parseAst,
  version as viteVersion,
  type ConfigEnv,
  type EnvironmentModuleNode,
  type Plugin,
  type UserConfig,
  type ViteDevServer,
} from "vite";
import { init as initModuleLexer, parse as parseModuleImports } from "es-module-lexer";
import type { HeaderConfig, RedirectConfig, RewriteConfig } from "./types.js";
import {
  createRscConfigRouteMatchers,
  createRscConfigRoutesMiddleware,
  isRscConfigRewritten,
  resolveRscConfigRoutes,
  type RscConfigRouteList,
  type RscDevConfigRoutes,
} from "./config-routes.js";
import type {
  FarmRscPluginOptions,
  EntryContext,
  FarmRscClientPlugins,
  FarmRscServerPlugins,
  FarmRscMobileClient,
} from "./types.js";
import { isRscWorkersPreset } from "./presets.js";
import { createWorkerModulesPlugin } from "./worker-modules.js";
import * as productionNodeEnv from "@farm.js/core/internal/production-node-env";
import type { FarmServerActionsConfig } from "@farm.js/core/server-action-security";
import type { FarmAPIConfig } from "@farm.js/core/api";
import type { FarmMiddlewareConfig } from "@farm.js/core/middleware";
import type { FarmServerConfig } from "@farm.js/core/internal/production-runtime";
import type { FarmLayerEntry, ResolvedFarmLayer } from "@farm.js/core/server";
import { FARM_CONFIG_FILENAMES } from "./config-filenames.js";
import { farmEnvironmentFunctionsPlugin } from "@farm.js/core/environment/vite";
import type { FarmCacheUserConfig } from "@farm.js/core/cache";
import type { FarmThemeConfig } from "@farm.js/core/theme";
import type { FarmI18nUserConfig } from "@farm.js/core/i18n";
import {
  collectDevStylesheetUrls,
  farmFontImportsPlugin,
  farmImageImportsPlugin,
  findFarmPublicFavicon,
  generateClientCachePersistenceCode,
  getPublicFarmImageConfig,
  resolveFarmClientCacheAdapterEntry,
  resolveFarmClientOptimizeDeps,
  resolveFarmImageConfig,
  resolveFarmImageProviderForRuntime,
  resolveFarmImageServerRuntime,
  readRouteRenderingDirectiveFromFile,
} from "@farm.js/core/vite";
import { FARM_METADATA_IMAGE_QUERY, generateRscEntry } from "./entries/rsc.js";
import { resolveMarkdownConfig, type FarmMarkdownUserConfig } from "@farm.js/core/markdown";
import type {
  FarmAgentCrawlers,
  FarmAgentJsonLd,
  FarmAgentSitemapUserConfig,
  FarmLlmsTxtUserConfig,
} from "@farm.js/core/internal/production-runtime";
import { generateSsrEntry } from "./entries/ssr.js";
import { ERROR_PAGE_BACK_SCRIPT, generateErrorFallbackEntry } from "./entries/error-fallback.js";
import {
  CLIENT_ENTRY_CORE_IMPORTS,
  CLIENT_ENTRY_I18N_IMPORTS,
  generateClientEntry,
  serverFnTransportErrorClientRuntime,
} from "./entries/client.js";
import { transformFarmRouteActionClients } from "./route-action-transform.js";
import {
  createFarmServerFnBoundaryModule,
  isFarmServerFnBoundaryId,
  transformFarmServerFns,
} from "./server-fn-transform.js";
import { transformAutomaticOptimizedBoundaries } from "./automatic-optimized-boundary.js";
import { createFarmRscActionCallersPlugin } from "./action-callers.js";
import { resolveRscBuildOutputPath } from "./build-paths.js";
import {
  FARM_RSC_MOBILE_CLIENT_ENTRY_NAME,
  createFarmRscMobileClientManifestPlugin,
  generateMobileClientEntry,
  removeFarmRscMobileClientManifest,
} from "./mobile-client.js";
import { rscPrivateClientSourcemaps } from "./client-sourcemaps.js";
import { findDocumentLayouts, findRouteFiles } from "./document-layouts.js";
import { assertRscPackageCompatibility } from "./compatibility.js";
import { sendRscDevelopmentResponse } from "./dev-response.js";
import { reuseCompiledDependencies } from "./dev-dependency-cache.js";
import { rscDevEntrySourceMaps } from "./dev-source-maps.js";
import { getRscDevEnvironmentOptions, warmUpRscDevEntries } from "./dev-warmup.js";
import { appResolvesFarmCore, FARM_CORE_NATIVE_IMPORTS } from "./native-core.js";
import {
  loadRscConfigPropertyModule,
  loadRscMiddlewareConfigModule,
} from "./middleware-config-module.js";
import type { FarmMCPUserConfig } from "@farm.js/core/server";
import fs from "fs/promises";
import path from "path";
import { isViteDevPathname } from "../dev-static.js";
import { createDevRequestHeaders, resolveDevRequestURL, stripViteBase } from "../dev-request.js";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
// Require core so the CJS build resolves when its ESM .mjs is missing.
const require_ = createRequire(import.meta.url);
const { resolveFarmThemeConfig } = require_(
  "@farm.js/core/theme",
) as typeof import("@farm.js/core/theme");
const { FARM_VERSION } = require_(
  "@farm.js/core/version",
) as typeof import("@farm.js/core/version");
const {
  resolveServerActionsConfig,
  validateServerActionRequest,
  createServerActionRequestErrorResponse,
} = require_(
  "@farm.js/core/server-action-security",
) as typeof import("@farm.js/core/server-action-security");
const { normalizeFarmDeploymentId } = require_(
  "@farm.js/core/deployment",
) as typeof import("@farm.js/core/deployment");
const {
  createDefaultErrorDiagnostics,
  createFarmClientRootModule,
  FARM_CLIENT_ROOT_ID,
  FARM_CLIENT_ROOT_MODULES,
  getFarmLayerAliases,
  getFarmSourceRoots,
  inspectStaticMetadataImage,
  isOptionalPeerInstalled,
  resolveFarmLayers,
  resolveFarmMCPConfig,
  VERCEL_OG_INSTALL_HINT,
} = require_("@farm.js/core/server") as typeof import("@farm.js/core/server");
const {
  readNodeRequestBody,
  resolveFarmServerConfig,
  resolveFarmI18nConfig,
  createFarmRequestBodyErrorResponse,
  createDefaultErrorMarkup,
  resolveFarmLlmsTxtConfig,
  resolveFarmAgentSitemap,
  resolveFarmAgentCrawlers,
  resolveFarmInstrumentationRuntime,
  _setDefaultFarmThemeConfig,
} = require_(
  "@farm.js/core/internal/production-runtime",
) as typeof import("@farm.js/core/internal/production-runtime");
const { FARM_INTERNAL_SERVER_ERROR_BODY, isFarmAPIPathname } = require_(
  "@farm.js/core/api/runtime",
) as typeof import("@farm.js/core/api/runtime");
const { resolveFarmAPIConfig, resolveFarmAPIServerBasePath } = require_(
  "@farm.js/core/api",
) as typeof import("@farm.js/core/api");
const { getResolvedEnv } = require_("@farm.js/core/env") as typeof import("@farm.js/core/env");

export type { FarmRscPluginOptions, EntryContext };
export { buildRscNitro, waitForRscManifest, waitForRscOutputs } from "./nitro-build.js";
import { registerRscNitroRuntimePackage, RSC_ASSETS_DIR } from "./nitro-build.js";
export type { BuildRscNitroOptions } from "./nitro-build.js";
export { default as nitro } from "./vite-plugin-nitro.js";
export type { NitroPluginOptions } from "./vite-plugin-nitro.js";

const PAGE_FILE = /^page\.(tsx|jsx|ts|js)$/;
const LAYOUT_FILE = /^layout\.(tsx|jsx|ts|js)$/;
/** Core's metadata route files. */
const METADATA_ROUTE_FILE = /^(sitemap|robots|manifest|llms|llms-full)\.(ts|js)$/;
/** Core's metadata image files: a generated module or a static image. */
const METADATA_IMAGE_FILE =
  /^(opengraph-image|twitter-image)\.(tsx|jsx|ts|js|png|jpg|jpeg|gif|webp)$/;
const STATIC_METADATA_IMAGE_FILE = /\.(png|jpg|jpeg|gif|webp)$/;
/** The static metadata image files the entry globs, and so the only files its loader reads. */
const STATIC_METADATA_IMAGE_NAME = /^(opengraph-image|twitter-image)\.(png|jpg|jpeg|gif|webp)$/;

/** Whether `file` is inside one of `roots` (each resolved, without a trailing separator). */
function isFileInsideRoots(file: string, roots: readonly string[]): boolean {
  return roots.some((root) => {
    const relative = path.relative(root, file);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  });
}

/** Packages the generated RSC entries import that belong to this plugin, not to the app. */
const PLUGIN_OWNED_ENTRY_IMPORTS = ["rsc-html-stream/server", "rsc-html-stream/client"];

type FarmImageConfig = NonNullable<Parameters<typeof resolveFarmImageConfig>[0]>;

// Extended config type for Farm.js RSC
export interface FarmRscConfig {
  srcDir?: string;
  extends?: readonly FarmLayerEntry[];
  layers?: readonly ResolvedFarmLayer[];
  outDir?: string;
  basePath?: string;
  /**
   * Same as core's `trailingSlash`: pages answer at `/about/`, `<Link>` renders that URL, and
   * `/about` redirects (308) to it. Without it, `/about/` redirects to `/about`.
   * @default false
   */
  trailingSlash?: boolean;
  api?: FarmAPIConfig;
  server?: FarmServerConfig;
  middleware?: FarmMiddlewareConfig;
  /** Same options as core's `images`: `<Image>` URLs and the optimizer at `images.path`. */
  images?: FarmImageConfig;
  port?: number;
  experimental?: {
    /**
     * Enable React Server Components rendering. `{ mode: "rsc" }` is the same as `true`; this
     * pipeline is the `"rsc"` engine of core's `serverComponents`.
     * @default true
     */
    serverComponents?: boolean | { mode: "rsc" };
    /**
     * Enable React Server Actions and their public POST decoder.
     * @default false
     */
    serverActions?: boolean;
    /**
     * Automatically optimize eligible server-only host-element subtrees with
     * the native Strata renderer. Unsupported trees keep normal React
     * rendering; application components do not need a boundary import.
     *
     * @experimental
     * @default false
     */
    optimizedBoundary?: boolean;
  };
  debug?: boolean;
  encryptActions?: boolean;
  serverActions?: FarmServerActionsConfig;
  deploymentId?: string;
  generateBuildId?: () => string | Promise<string>;
  routesDir?: string;
  entries?: {
    rsc?: string;
    ssr?: string;
    client?: string;
  };
  /** Extra Vite plugins (e.g. rsc() with entries so client build resolves virtual:vite-rsc/client-references). */
  plugins?: any[];
  /**
   * Markdown mirrors for agents: `/page.md` and `Accept: text/markdown`, with
   * `?outline`, `?section`, `?max_tokens`, and `?actions`. Same options as core's `md`.
   * @default true
   */
  md?: FarmMarkdownUserConfig | boolean;
  /**
   * Agent-facing files. `llmsTxt` serves `/llms.txt`, an index of the app's
   * static pages that links to their Markdown mirrors, and with `full: true`
   * also `/llms-full.txt`, which inlines them. `sitemap` serves `/sitemap.xml`
   * of the same pages. Same options as core's `agent.llmsTxt` and
   * `agent.sitemap`; `false` turns each off. `crawlers` serves a generated
   * `/robots.txt` for AI search and training crawlers, off by default, with the
   * same options as core's `agent.crawlers`. `jsonLd` describes the site to search
   * engines in each page's head, as core's `agent.jsonLd` does.
   * @default { llmsTxt: { full: false }, sitemap: true, jsonLd: { type: "WebSite" } }
   */
  agent?: {
    jsonLd?: boolean | FarmAgentJsonLd;
    llmsTxt?: boolean | FarmLlmsTxtUserConfig;
    sitemap?: boolean | FarmAgentSitemapUserConfig;
    crawlers?: boolean | FarmAgentCrawlers;
  };
  /**
   * An MCP endpoint for agents, with the same options as core's top-level
   * `mcp`. Requires `@farm.js/mcp`. Declare it directly in this config object:
   * the server reads it, and only the bindings it uses, from this file.
   * `oauth` is not supported in RSC apps yet.
   */
  mcp?: FarmMCPUserConfig;
  /** @internal See `FarmRscPluginOptions.mobileClient`; set by `farm dev` and `farm build`. */
  mobileClient?: FarmRscMobileClient;
  /** @internal See `FarmRscPluginOptions.clientPlugins`; set by `farm dev` and `farm build`. */
  clientPlugins?: FarmRscClientPlugins;
  /** @internal See `FarmRscPluginOptions.serverPlugins`; set by `farm build`. */
  serverPlugins?: FarmRscServerPlugins;
  /** @internal See `FarmRscPluginOptions.preset`; set by `farm build`. */
  preset?: string;
}

/**
 * Define a Farm.js RSC configuration
 * This is the recommended way to configure your RSC app
 */
export function defineConfig(config: FarmRscConfig = {}): UserConfig {
  const port = config.port ?? 3000;
  const debug = config.debug ?? false;

  return {
    // Core Farm RSC settings
    experimental: {
      // This plugin runs the "rsc" engine: core reads a bare `true` as islands.
      serverComponents:
        config.experimental?.serverComponents === false ? false : { mode: "rsc" as const },
      serverActions: config.experimental?.serverActions ?? false,
      optimizedBoundary: config.experimental?.optimizedBoundary ?? false,
    },
    srcDir: config.srcDir ?? "src",
    extends: config.extends,
    layers: config.layers,
    outDir: config.outDir ?? "dist",
    basePath: config.basePath ?? "/",
    trailingSlash: config.trailingSlash,
    api: config.api,
    serverActions: config.serverActions,
    deploymentId: config.deploymentId,
    generateBuildId: config.generateBuildId,
    md: config.md,
    agent: config.agent,
    mcp: config.mcp,
    middleware: config.middleware,
    images: config.images,

    // Vite server configuration
    server: {
      ...config.server,
      port,
      strictPort: false,
    },

    // Custom logger to hide Vite's default startup banner
    customLogger: createFarmLogger(port, debug),

    plugins: [
      // localFont() from @farm.js/core/font, with its CSS carried by the bundler: this pipeline
      // has no step that merges font CSS into a global stylesheet.
      farmFontImportsPlugin({ basePath: config.basePath ?? "/", importCss: true }),
      // Static image imports as { src, width, height }, which <Image> sizes from.
      farmImageImportsPlugin(),
      farmRsc({
        debug,
        encryptActions: config.encryptActions,
        serverActions: config.serverActions,
        deploymentId: config.deploymentId,
        routesDir: config.routesDir,
        entries: config.entries,
        mobileClient: config.mobileClient,
        clientPlugins: config.clientPlugins,
        serverPlugins: config.serverPlugins,
        preset: config.preset,
      }),
      ...(Array.isArray(config.plugins) ? config.plugins : []),
    ],
  } as any;
}

/**
 * Create a custom logger that shows Farm.js styled startup messages
 */
function createFarmLogger(port: number, debug: boolean) {
  const noop = (s: string) => s;
  let pc: any;
  try {
    pc = require("picocolors");
    if (typeof pc?.red !== "function") pc = null;
  } catch {
    pc = null;
  }
  if (!pc) {
    pc = {
      dim: noop,
      bold: noop,
      blue: noop,
      cyan: noop,
      green: noop,
      yellow: noop,
      red: noop,
      gray: noop,
    };
  }

  return {
    hasWarned: false,
    info(msg: string) {
      // Suppress Vite's startup banner (ready in, Local:, Network:, etc.)
      if (
        msg.includes("VITE v") ||
        msg.includes("ready in") ||
        msg.includes("Local:") ||
        msg.includes("Network:") ||
        msg.includes("press h")
      ) {
        return;
      }
      // Pass through other messages only in debug mode
      if (debug) {
        console.log(msg);
      }
    },
    warn(msg: string) {
      this.hasWarned = true;
      const prefix = pc.dim("[") + pc.bold(pc.blue("FARM")) + pc.dim("]");
      console.warn(`${prefix} ${pc.yellow("⚠")} ${msg}`);
    },
    warnOnce(msg: string) {
      this.warn(msg);
    },
    error(msg: string) {
      const prefix = pc.dim("[") + pc.bold(pc.blue("FARM")) + pc.dim("]");
      console.error(`${prefix} ${pc.bold(pc.red("✖"))} ${msg}`);
    },
    clearScreen() {},
    hasErrorLogged() {
      return false;
    },
  };
}

const VIRTUAL_PREFIX = "\0";
const VIRTUAL_RSC_ENTRY = "virtual:@farm.js/rsc/entry-rsc";
const VIRTUAL_SSR_ENTRY = "virtual:@farm.js/rsc/entry-ssr";
const VIRTUAL_CLIENT_ENTRY = "virtual:@farm.js/rsc/entry-client";
const VIRTUAL_MOBILE_CLIENT_ENTRY = "virtual:@farm.js/rsc/entry-mobile";
/** The browser entry, as the client build's `index` input names it. */
const RSC_CLIENT_ENTRY = "./.farm/rsc-entries/entry.browser.tsx";
/** The mobile client entry a build of an app with a `mobile` block adds. */
const RSC_MOBILE_CLIENT_ENTRY = "./.farm/rsc-entries/entry.mobile.tsx";
const VIRTUAL_HYDRATE_ENTRY = "virtual:@farm.js/rsc/hydrate";
/** Sent to the browser after an edit to a module the server runs. */
const RSC_EDIT_EVENT = "farm:rsc-edit";

/**
 * Whether a module is in the graph only because the module of a `?raw` import of its file watches
 * that file. Nothing imports it as code, and a Markdown or SQL file does not compile as code.
 */
function isWatchedFileModule(mod: EnvironmentModuleNode): boolean {
  return (
    mod.type === "js" &&
    !mod.transformResult &&
    !mod.url.includes("?") &&
    mod.importers.size > 0 &&
    [...mod.importers].every((importer) => importer !== mod && importer.file === mod.file)
  );
}
const OPTIMIZED_BOUNDARY_ADAPTER = "@farm.js/plugin/rsc/optimized-boundary";
const STRATA_PACKAGE = "@farming-labs/strata";
const RSC_MIDDLEWARE_CONFIG_QUERY = "?farm-rsc-middleware";
const RSC_MCP_CONFIG_QUERY = "?farm-rsc-mcp";
const RSC_PLUGINS_CONFIG_QUERY = "?farm-rsc-plugins";
const FARM_CORE_PACKAGE_ROOT = path.resolve(path.dirname(require_.resolve("@farm.js/core")), "..");

function hasFarmMiddlewareConfig(config: FarmMiddlewareConfig | undefined): boolean {
  if (!config) return false;
  if (Array.isArray(config)) return config.length > 0;

  const entry = config as Record<string, unknown>;
  return Boolean(
    entry.matcher ||
    entry.exclude ||
    entry.runtime ||
    entry.handler ||
    (Array.isArray(entry.handlers) && entry.handlers.length > 0),
  );
}

async function findFarmConfigPath(root: string): Promise<string | null> {
  for (const fileName of FARM_CONFIG_FILENAMES) {
    const candidate = path.join(root, fileName);
    try {
      if ((await fs.stat(candidate)).isFile()) return candidate;
    } catch {
      // Continue checking supported config names.
    }
  }
  return null;
}

/** Resolves `mcp` for an RSC app, rejecting what the RSC server cannot serve yet. */
function resolveRscMCPConfig(input: FarmMCPUserConfig | undefined) {
  const config = resolveFarmMCPConfig(input);
  if (config.enabled && config.oauth) {
    throw new Error(
      "[Farm.js] mcp.oauth is not supported in RSC apps yet: the RSC server does not serve " +
        "the protected-resource metadata. Remove oauth, or validate tokens in mcp.authorize.",
    );
  }
  return config;
}

async function resolveMiddlewareConfigPaths(
  root: string,
  layers: readonly ResolvedFarmLayer[] | undefined,
): Promise<string[]> {
  const paths = (layers ?? []).flatMap((layer) =>
    layer.configFile ? [path.resolve(layer.configFile)] : [],
  );
  const projectConfigPath = await findFarmConfigPath(root);
  if (projectConfigPath) paths.push(projectConfigPath);
  return [...new Set(paths)];
}

// Vite's default config names: `defineConfig` from this package is written in one of them.
const VITE_CONFIG_FILENAMES = [
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.ts",
  "vite.config.cjs",
  "vite.config.mts",
  "vite.config.cts",
] as const;

async function findViteConfigPath(root: string): Promise<string | null> {
  for (const fileName of VITE_CONFIG_FILENAMES) {
    const candidate = path.join(root, fileName);
    try {
      if ((await fs.stat(candidate)).isFile()) return candidate;
    } catch {
      // Continue checking supported config names.
    }
  }
  return null;
}

function isOptimizedBoundaryModule(id: string): boolean {
  return (
    id === OPTIMIZED_BOUNDARY_ADAPTER ||
    id === STRATA_PACKAGE ||
    id.startsWith(`${STRATA_PACKAGE}/`)
  );
}

/**
 * The development error page for a failed RSC render: core's error page, with the real error and
 * the line of the app it comes from. It loads the page again after an edit, which may fix it.
 */
function createRscDevErrorDocument(
  error: unknown,
  method: string,
  pathname: string,
  root: string,
): string {
  const diagnostics = createDefaultErrorDiagnostics(error, root);
  const markup = createDefaultErrorMarkup({
    statusCode: 500,
    requestPath: pathname,
    method,
    message: diagnostics.message,
    errorName: diagnostics.name,
    stack: diagnostics.stack,
    sourceFrame: diagnostics.sourceFrame,
    development: true,
    mode: "development",
    farmVersion: FARM_VERSION,
    nodeVersion: process.version,
  });
  const reloadAfterEdit = `<script type="module">import { createHotContext } from "/@vite/client";createHotContext("/@farm.js/rsc-error-page").on("${RSC_EDIT_EVENT}", () => location.reload());</script>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>500 · Farm.js</title>${reloadAfterEdit}${ERROR_PAGE_BACK_SCRIPT}</head><body>${markup}</body></html>`;
}

function resolveOptimizedBoundaryRuntimeRoot(): string {
  try {
    return path.dirname(require_.resolve(`${STRATA_PACKAGE}/package.json`));
  } catch {
    throw new Error(
      `[Farm.js] experimental.optimizedBoundary requires the bundled ${STRATA_PACKAGE} runtime. ` +
        "Reinstall @farm.js/plugin for a supported Node platform.",
    );
  }
}

// Exact-root imports in RSC application code are rewritten to focused public
// runtime subpaths. The root barrel itself also exports config/build/plugin
// surfaces and is intentionally not bundled into standalone request handlers.
// Keeping this list to published runtime entries prevents Vite, Nitro builders,
// Rolldown, and native build integrations from entering the production graph.
const CORE_RUNTIME_SUBPATHS = [
  // For `definePlugin`: the server loads the app's plugins that have server hooks.
  "plugin",
  "integrations",
  "api",
  "query/parsers",
  "query/client",
  "query/server",
  "query",
  "middleware",
  "router",
  "routes",
  "docs",
  "markdown",
  "app-markdown",
  "observability",
  "workflows",
  "cron",
  "env",
  "environment",
  "i18n/server",
  "i18n/client",
  "i18n",
  "server-fn",
  "server-fn/client",
  "server-query",
  "server-query/client",
  "server-action-security",
  "deployment",
  "client",
  "plugin/client",
  "cache",
  "deferred",
  "after",
  "navigation",
  "headers",
  "request",
  "agent-runtime",
  "image",
  "image/server",
] as const;

// These public runtime entries depend on packages that Nitro does not
// currently trace from the rewritten RSC graph. Rejecting them is preferable
// to producing an isolated server that builds successfully and then fails on
// its first request.
const CORE_UNSUPPORTED_STANDALONE_SUBPATHS = ["storage"] as const;

const CORE_RUNTIME_EXPORT_OVERRIDES: Record<string, string> = {
  api: "integrations",
  getCurrentRequest: "request",
  getFarmRedirectError: "navigation",
  isFarmNotFoundError: "navigation",
  isFarmRedirectError: "navigation",
  notFound: "navigation",
  permanentRedirect: "navigation",
  redirect: "navigation",
  usePathname: "navigation",
  useRouter: "client",
  useSearchParams: "navigation",
};

/**
 * Resolves `@farm.js/core` to its browser exports, in the browser's modules and in the packages
 * pre-bundled for it. The root entry itself loads the server and the build.
 */
const clientCoreRoot = {
  name: "@farm.js/plugin/rsc:client-core-root",
  resolveId(id: string) {
    // The dev server's alias for the root entry applies first.
    return id === "@farm.js/core" || id === path.join(FARM_CORE_PACKAGE_ROOT, "dist/index.mjs")
      ? FARM_CLIENT_ROOT_ID
      : null;
  },
  load(id: string) {
    return id === FARM_CLIENT_ROOT_ID ? createFarmClientRootModule() : null;
  },
};

interface CoreRuntimeExportSources {
  supported: Map<string, string>;
  unsupported: Map<string, string>;
}

let coreRuntimeExportSourcesPromise: Promise<CoreRuntimeExportSources> | undefined;

function collectEsmExportNames(source: string): Set<string> {
  const names = new Set<string>();
  const ast = parseAst(source) as any;
  for (const statement of ast.body || []) {
    if (statement.type !== "ExportNamedDeclaration") continue;
    for (const specifier of statement.specifiers || []) {
      const exported = specifier.exported;
      const name = exported?.name ?? exported?.value;
      if (typeof name === "string") names.add(name);
    }
  }
  return names;
}

async function getCoreRuntimeExportSources(): Promise<CoreRuntimeExportSources> {
  if (coreRuntimeExportSourcesPromise) return coreRuntimeExportSourcesPromise;

  coreRuntimeExportSourcesPromise = (async () => {
    const manifest = JSON.parse(
      await fs.readFile(path.join(FARM_CORE_PACKAGE_ROOT, "package.json"), "utf8"),
    ) as {
      exports: Record<string, { import?: string }>;
    };
    const rootEntry = manifest.exports["."]?.import;
    if (!rootEntry) throw new Error("@farm.js/core has no ESM root export");

    const rootExports = collectEsmExportNames(
      await fs.readFile(path.resolve(FARM_CORE_PACKAGE_ROOT, rootEntry), "utf8"),
    );
    const sources = new Map<string, string>();
    const unsupportedSources = new Map<string, string>();
    const exportsBySubpath = new Map<string, Set<string>>();

    for (const subpath of CORE_RUNTIME_SUBPATHS) {
      const entry = manifest.exports[`./${subpath}`]?.import;
      if (!entry) continue;
      const exportedNames = collectEsmExportNames(
        await fs.readFile(path.resolve(FARM_CORE_PACKAGE_ROOT, entry), "utf8"),
      );
      exportsBySubpath.set(subpath, exportedNames);
      for (const name of exportedNames) {
        if (rootExports.has(name)) sources.set(name, subpath);
      }
    }

    for (const subpath of CORE_UNSUPPORTED_STANDALONE_SUBPATHS) {
      const entry = manifest.exports[`./${subpath}`]?.import;
      if (!entry) continue;
      const exportedNames = collectEsmExportNames(
        await fs.readFile(path.resolve(FARM_CORE_PACKAGE_ROOT, entry), "utf8"),
      );
      for (const name of exportedNames) {
        if (rootExports.has(name)) unsupportedSources.set(name, subpath);
      }
    }

    for (const [name, subpath] of Object.entries(CORE_RUNTIME_EXPORT_OVERRIDES)) {
      if (rootExports.has(name) && exportsBySubpath.get(subpath)?.has(name)) {
        sources.set(name, subpath);
      }
    }

    return { supported: sources, unsupported: unsupportedSources };
  })();

  return coreRuntimeExportSourcesPromise;
}

function unsupportedStandaloneSubpathError(subpath: string, id: string): Error {
  return new Error(
    `[Farm.js] @farm.js/core/${subpath} is not supported in the standalone RSC runtime (${id}). ` +
      "Its external runtime dependencies are not copied into the isolated server output yet. " +
      "Importing it would create a production build that boots but fails when the module is used.",
  );
}

const CORE_NAMED_IMPORT_RE =
  /^import\s*\{([\s\S]*?)\}\s*from\s*(["'])@farm.js\/core(?:\/client)?\2\s*$/;

/** The subpath a root export is bundled from in a standalone server. */
function findStandaloneSubpath(
  { supported, unsupported }: CoreRuntimeExportSources,
  imported: string,
  id: string,
): string {
  const unsupportedSubpath = unsupported.get(imported);
  if (unsupportedSubpath) throw unsupportedStandaloneSubpathError(unsupportedSubpath, id);
  const subpath = supported.get(imported);
  if (!subpath) {
    throw new Error(
      `[Farm.js] The @farm.js/core root export "${imported}" is not available in the standalone RSC runtime. ` +
        "Config, plugin, Vite, build, code-generation, and framework-bootstrap APIs must stay outside application request modules.",
    );
  }
  return subpath;
}

/**
 * Root exports a server component renders but only the browser can run: `@farm.js/core/client`
 * gives the server a reference to them, and the root entry has no such build.
 */
const CORE_ROOT_CLIENT_COMPONENTS = new Set(["Link"]);

const CORE_CLIENT_CALLERS_SUBPATH = "internal/client-callers";
let coreClientCallersPromise: Promise<Set<string>> | undefined;

/**
 * The exports of `@farm.js/core/client` that server code calls, such as `createApiClients` in a
 * module it shares with the browser. The server gets references from that entry, which throw when
 * called, so these come from an entry without React. Empty for a core that does not have it yet.
 */
function getCoreClientCallers(): Promise<Set<string>> {
  return (coreClientCallersPromise ??= (async () => {
    const { exports } = require_(path.join(FARM_CORE_PACKAGE_ROOT, "package.json"));
    const entry = exports[`./${CORE_CLIENT_CALLERS_SUBPATH}`]?.import;
    if (!entry) return new Set<string>();
    return collectEsmExportNames(
      await fs.readFile(path.resolve(FARM_CORE_PACKAGE_ROOT, entry), "utf8"),
    );
  })());
}

/**
 * Rewrites named imports from the root entry to the public subpath each name comes from. The dev
 * server can load the root entry, so in development a name without a subpath stays there. Loading
 * it takes a second: it is the whole framework. With `clientReferences`, where
 * `@farm.js/core/client` holds references, its callers move too.
 */
async function rewriteCoreRuntimeImports(
  code: string,
  id: string,
  { development = false, clientReferences = false } = {},
): Promise<string | null> {
  if (!code.includes("@farm.js/core")) return null;
  await initModuleLexer;
  const [moduleImports] = parseModuleImports(code, id);
  const coreImports = moduleImports.filter(
    (moduleImport) =>
      moduleImport.d === -1 &&
      (moduleImport.n === "@farm.js/core" ||
        (clientReferences && moduleImport.n === "@farm.js/core/client")),
  );
  if (coreImports.length === 0) return null;

  const callers = clientReferences ? await getCoreClientCallers() : undefined;
  const sources = coreImports.some((moduleImport) => moduleImport.n === "@farm.js/core")
    ? await getCoreRuntimeExportSources()
    : undefined;
  const replacements: Array<{ start: number; end: number; code: string }> = [];

  for (const coreImport of coreImports) {
    // Only the root entry has to be left out of a standalone server.
    const fromRoot = coreImport.n === "@farm.js/core";
    const mayStay = development || !fromRoot;
    const statement = code.slice(coreImport.ss, coreImport.se);
    if (/^import\s+type\b/.test(statement)) continue;

    const namedImport = CORE_NAMED_IMPORT_RE.exec(statement);
    if (!namedImport && mayStay) continue;
    if (!namedImport) {
      throw new Error(
        `[Farm.js] Unsupported @farm.js/core import syntax in ${id}. ` +
          "Standalone RSC request modules must use named imports from the root or a supported focused public subpath.",
      );
    }

    const body = namedImport[1];
    const grouped = new Map<string, string[]>();
    const specifiers = body
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "")
      .split(",")
      .map((specifier) => specifier.trim())
      .filter(Boolean);

    for (const specifier of specifiers) {
      if (specifier.startsWith("type ")) continue;
      const match = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(specifier);
      if (!match) {
        throw new Error(`[Farm.js] Unsupported @farm.js/core import syntax in ${id}: ${specifier}`);
      }
      const [, imported, local = imported] = match;
      let subpath = "";
      if (!fromRoot || (development && CORE_ROOT_CLIENT_COMPONENTS.has(imported))) {
        subpath = "client";
      } else if (sources && development) {
        subpath = sources.supported.get(imported) ?? sources.unsupported.get(imported) ?? "";
      } else if (sources) {
        subpath = findStandaloneSubpath(sources, imported, id);
      }
      if (subpath === "client" && callers?.has(imported)) subpath = CORE_CLIENT_CALLERS_SUBPATH;
      const imports = grouped.get(subpath) || [];
      imports.push(imported === local ? imported : `${imported} as ${local}`);
      grouped.set(subpath, imports);
    }

    const entry = fromRoot ? "" : "client";
    if (mayStay && Array.from(grouped.keys()).every((subpath) => subpath === entry)) continue;

    // On one line: the module's source map still applies.
    const replacement = Array.from(
      grouped,
      ([subpath, imports]) =>
        `import { ${imports.join(", ")} } from "@farm.js/core${subpath && `/${subpath}`}";`,
    ).join(" ");
    const end = code[coreImport.se] === ";" ? coreImport.se + 1 : coreImport.se;
    replacements.push({ start: coreImport.ss, end, code: replacement });
  }

  if (replacements.length === 0) return null;

  let rewritten = code;
  for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
    rewritten =
      rewritten.slice(0, replacement.start) + replacement.code + rewritten.slice(replacement.end);
  }

  return rewritten;
}

/**
 * Farm.js RSC Plugin
 *
 * @param options - Plugin configuration options
 * @returns Array of Vite plugins
 */
/**
 * The RSC entry, loaded in the "rsc" environment so @vitejs/plugin-rsc transforms run with
 * this.environment.name === "rsc". Never evaluate an RSC entry with SSR conditions or share its
 * module cache.
 */
async function loadRscDevEntry(server: ViteDevServer): Promise<any> {
  try {
    return await loadFarmDevModule(server, await resolveRscDevEntry(server), "rsc");
  } catch (error) {
    // The module runner keeps the failure. Drop it, so the next request loads the file as it is by
    // then: a request that arrives while a fix is being saved would otherwise leave the app broken.
    _invalidateFailedFarmDevModules(server);
    throw error;
  }
}

async function resolveRscDevEntry(server: ViteDevServer): Promise<string> {
  const rscEnv = server.environments.rsc;
  if (!rscEnv) {
    throw new FarmDevEnvironmentError(
      '[Farm.js] The "rsc" development environment is missing. Enable @vitejs/plugin-rsc before serving RSC requests.',
    );
  }
  const rscSource =
    (rscEnv.config?.build as any)?.rollupOptions?.input?.index ??
    "./.farm/rsc-entries/entry.rsc.tsx";
  const root = server.config.root;
  const importer = path.join(root, "vite.config.ts");
  const absoluteRscEntry = path.resolve(root, ".farm", "rsc-entries", "entry.rsc.tsx");
  const resolved =
    (await rscEnv.pluginContainer.resolveId(rscSource, importer)) ??
    (await rscEnv.pluginContainer.resolveId(rscSource)) ??
    (await rscEnv.pluginContainer.resolveId(absoluteRscEntry));
  return resolved?.id ?? pathToFileURL(absoluteRscEntry).href;
}

/** The SSR environment's entry, or undefined when Vite cannot resolve it. */
async function resolveSsrDevEntry(server: ViteDevServer): Promise<string | undefined> {
  const ssrEnv = server.environments.ssr;
  const ssrSource =
    (ssrEnv?.config?.build as any)?.rollupOptions?.input?.index ??
    path.join(server.config.root, ".farm/rsc-entries/entry.ssr.tsx");
  return (await ssrEnv?.pluginContainer.resolveId(ssrSource))?.id;
}

export default function farmRsc(options: FarmRscPluginOptions = {}): Plugin[] {
  let rscEnabled = false;
  // Whether this dev server turned Vite's `server.cors` off (see the `config` hook).
  let farmOwnsDevCors = false;
  let actionsEnabled = false;
  /** Files whose server actions nothing can call, each named in one warning. */
  const filesWithActionsOff = new Set<string>();
  let optimizedBoundaryEnabled = false;
  let bodySizeLimit = resolveFarmServerConfig(undefined).bodySizeLimit;
  let apiBaseURL = "";

  // Context passed to entry generators
  let entryContext: EntryContext;
  let rscBuildRoot: string | undefined;
  /** The app root, when this build adds the mobile client entry. */
  let mobileClientRoot: string | undefined;
  /** The config redirects(), rewrites() and headers() the dev server applies, when set. */
  let devConfigRoutes: RscDevConfigRoutes | undefined;
  const middlewareConfigModules = new Map<string, string>();
  let mcpConfigCandidates: string[] | null = null;
  /** The app's route roots (and their real paths): the only places metadata images load from. */
  let metadataImageRoots: string[] = [];

  // Store for debugging
  const debug = options.debug ?? false;
  const automaticDeploymentId = `build-${Date.now()}`;
  const supportsBuildAppHook = Number(viteVersion.split(".")[0]) >= 7;
  const resolveNitroPreset = () => options.preset || process.env.NITRO_PRESET || "vercel";

  type RscApplicationBuilder = {
    environments: Record<string, { config?: { build?: { outDir?: string; assetsDir?: string } } }>;
    config?: { plugins?: readonly { name?: string }[] };
    build(environment: unknown): Promise<unknown>;
  };

  const runNitroAfterApplicationBuild = async (builder: RscApplicationBuilder) => {
    const nitroEnabled = builder.config?.plugins?.some(
      (plugin) => plugin.name === "vite-plugin-nitro",
    );
    if (!nitroEnabled || !rscBuildRoot) return;

    const { runNitroFromBuildApp } = await import("./vite-plugin-nitro.js");
    if ((globalThis as any).__FARM_NITRO_PATHS) {
      await runNitroFromBuildApp();
      return;
    }

    // Vite creates environment-specific plugin instances by default, so state
    // captured by a Rollup hook is not guaranteed to be visible here. Resolve
    // the final environment outputs directly when that state is unavailable.
    const rscBuild = builder.environments.rsc?.config?.build;
    const ssrBuild = builder.environments.ssr?.config?.build;
    const clientBuild = builder.environments.client?.config?.build;
    if (!rscBuild?.outDir || !ssrBuild?.outDir || !clientBuild?.outDir) return;

    const { buildRscNitro } = await import("./nitro-build.js");
    const root = path.resolve(rscBuildRoot);
    await buildRscNitro({
      root,
      rendererPath: resolveRscBuildOutputPath(root, rscBuild.outDir, "index.js"),
      publicDir: resolveRscBuildOutputPath(root, clientBuild.outDir),
      ssrPath: resolveRscBuildOutputPath(root, ssrBuild.outDir, "index.js"),
      assetsDir: clientBuild.assetsDir,
      preset: process.env.NITRO_PRESET || "vercel",
    });
  };

  const getColors = () => {
    try {
      const pico = require_("picocolors");
      // Use createColors(true) to force colors, overriding NO_COLOR env
      if (typeof pico?.createColors === "function") {
        return pico.createColors(true);
      }
      if (typeof pico?.green === "function") return pico;
    } catch {}
    const id = (s: string) => s;
    return {
      bold: id,
      green: id,
      dim: id,
      cyan: id,
      red: id,
      yellow: id,
      blue: id,
      white: id,
      gray: id,
    };
  };

  const logResponse = (
    method: string,
    urlPath: string,
    status: number,
    duration: number,
    tag: "PAGE" | "API" = "PAGE",
  ) => {
    const pc = getColors();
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

  const logInfo = (_message: string) => {};
  const originalWarn = console.warn;
  console.warn = (...args: any[]) => {
    const msg = args[0]?.toString?.() ?? "";
    if (
      msg.includes("[FARM] ⚠ warning") ||
      msg.includes("registryPath") ||
      msg.includes("farm-registry")
    ) {
      return;
    }
    originalWarn.apply(console, args);
  };

  return [
    farmEnvironmentFunctionsPlugin() as unknown as Plugin,
    rscPrivateClientSourcemaps(),
    rscDevEntrySourceMaps([VIRTUAL_PREFIX + VIRTUAL_RSC_ENTRY, VIRTUAL_PREFIX + VIRTUAL_SSR_ENTRY]),
    createFarmRscMobileClientManifestPlugin(() => mobileClientRoot) as unknown as Plugin,
    createFarmRscActionCallersPlugin(() => rscBuildRoot) as unknown as Plugin,
    {
      // A Worker bundles React and has no NODE_ENV of its own, and `wrangler pages dev` defines it
      // as "development": keep only React's production builds, as core's Workers builds do.
      ...productionNodeEnv.createReactProductionModePlugin(),
      enforce: "pre",
      apply: (_config, env) => env.command === "build" && isRscWorkersPreset(resolveNitroPreset()),
    },
    {
      // Older versions of @farm.js/core have no such plugin.
      ...productionNodeEnv.createWorkerProcessRequirePlugin?.(),
      name: "farm-worker-process-require",
      enforce: "pre",
      apply: (_config, env) => env.command === "build" && isRscWorkersPreset(resolveNitroPreset()),
    },
    {
      ...createWorkerModulesPlugin(),
      apply: (_config, env) => env.command === "build" && isRscWorkersPreset(resolveNitroPreset()),
    },
    {
      // A CommonJS package's `require` of a Node.js module becomes a call of `createRequire`, which
      // needs a URL, and a Worker's modules have none. Nitro adds this fallback to its own chunks,
      // which load these bundles as they are.
      name: "@farm.js/plugin/rsc:workers-require",
      apply: (_config, env) => env.command === "build" && isRscWorkersPreset(resolveNitroPreset()),
      renderChunk: {
        order: "post",
        handler(code) {
          const guarded = code.replace(
            /\b(createRequire[\w$]*)\(import\.meta\.url\)/g,
            '$1(import.meta.url || "file:///")',
          );
          return guarded === code ? null : { code: guarded, map: null };
        },
      },
    },
    {
      name: "@farm.js/plugin/rsc:middleware-config",
      enforce: "pre",

      resolveId(id) {
        if (
          !id.endsWith(RSC_MIDDLEWARE_CONFIG_QUERY) &&
          !id.endsWith(RSC_MCP_CONFIG_QUERY) &&
          !id.endsWith(RSC_PLUGINS_CONFIG_QUERY)
        ) {
          return null;
        }
        return id.replace(/\\/g, "/");
      },

      // The MCP config is read from the Vite config file too, whose path is
      // only known here. Entries are generated on load, after this runs.
      async configResolved(resolved) {
        if (!mcpConfigCandidates || !entryContext) return;
        const configPaths = [...mcpConfigCandidates];
        if (resolved.configFile) configPaths.push(path.resolve(resolved.configFile));
        const mcpConfigPaths: string[] = [];
        for (const configPath of new Set(configPaths)) {
          const extracted = await loadRscConfigPropertyModule(configPath, "mcp");
          if (extracted.kind === "unsupported") {
            throw new Error(
              `[Farm.js] Cannot read mcp for the RSC server from ${configPath}: ${extracted.reason}. ` +
                "Declare mcp directly in defineConfig({ mcp: ... }).",
            );
          }
          if (extracted.kind === "absent") continue;
          const moduleId = `${configPath.replace(/\\/g, "/")}${RSC_MCP_CONFIG_QUERY}`;
          middlewareConfigModules.set(moduleId, extracted.code);
          mcpConfigPaths.push(moduleId);
        }
        if (mcpConfigPaths.length === 0) {
          throw new Error(
            "[Farm.js] The RSC server could not find the mcp config. " +
              "Declare mcp directly in defineConfig({ mcp: ... }) in your Vite or Farm config file.",
          );
        }
        entryContext.mcpConfigPaths = mcpConfigPaths;
      },

      load(id) {
        return middlewareConfigModules.get(id.replace(/\\/g, "/")) ?? null;
      },
    },
    {
      // Static opengraph-image and twitter-image files, as the RSC entry globs them: the info
      // core's router reads (dimensions, content type, alt text, hash) and the bytes, which a
      // build inlines as core's build does. farm dev reloads them when the image or its
      // .alt.txt changes. The query is untrusted (a browser can send it to the dev server), so
      // only the RSC environment, which imports these modules, reads a file, and only an image
      // the entry's glob names: an opengraph-image or twitter-image under a route root.
      name: "@farm.js/plugin/rsc:metadata-images",
      enforce: "pre",

      async load(id) {
        const queryIndex = id.indexOf("?");
        if (
          queryIndex === -1 ||
          !new URLSearchParams(id.slice(queryIndex + 1)).has(FARM_METADATA_IMAGE_QUERY.slice(1))
        ) {
          return null;
        }
        const environmentName = (this as { environment?: { name?: string } }).environment?.name;
        if (environmentName !== "rsc") return null;
        const file = path.resolve(id.slice(0, queryIndex));
        if (
          !STATIC_METADATA_IMAGE_NAME.test(path.basename(file)) ||
          !isFileInsideRoots(file, metadataImageRoots)
        ) {
          throw new Error(
            `[Farm.js] ${file} is not an opengraph-image or twitter-image file of the app's routes.`,
          );
        }
        this.addWatchFile(file);
        this.addWatchFile(
          path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.alt.txt`),
        );
        const info = await inspectStaticMetadataImage(file);
        const data = (await fs.readFile(file)).toString("base64");
        return `export default ${JSON.stringify({ info, data })};`;
      },
    },
    {
      ...clientCoreRoot,
      enforce: "pre",
      applyToEnvironment: (environment) => environment.name === "client",
    },
    {
      name: "@farm.js/plugin/rsc:core-runtime-dev",
      // After Vite compiled TS and JSX, as in a build below.
      enforce: "post",
      apply: "serve",
      applyToEnvironment: (environment) => environment.name !== "client",

      async transform(code, id) {
        const rewritten = await rewriteCoreRuntimeImports(code, id, {
          development: true,
          clientReferences: this.environment.name === "rsc",
        });
        return rewritten ? { code: rewritten, map: null } : null;
      },
    },
    {
      name: "@farm.js/plugin/rsc:core-runtime",
      // Run after Vite/esbuild has lowered TS/JSX. es-module-lexer deliberately
      // parses JavaScript module syntax and rejects raw JSX expression text.
      enforce: "post",
      apply: "build",

      async transform(code, id, options) {
        const environmentName = (this as { environment?: { name?: string } }).environment?.name;
        const isServerEnvironment =
          options?.ssr || environmentName === "rsc" || environmentName === "ssr";
        if (!isServerEnvironment) return null;

        const rewritten = await rewriteCoreRuntimeImports(code, id, {
          clientReferences: environmentName === "rsc",
        });
        return rewritten ? { code: rewritten, map: null } : null;
      },

      resolveId(id, _importer, options) {
        const environmentName = (this as { environment?: { name?: string } }).environment?.name;
        const isServerEnvironment =
          options?.ssr || environmentName === "rsc" || environmentName === "ssr";
        if (isServerEnvironment && id === "@farm.js/core/storage") {
          throw unsupportedStandaloneSubpathError("storage", _importer || "unknown importer");
        }
        if (isServerEnvironment && id === "@farm.js/core") {
          throw new Error(
            "[Farm.js] Standalone RSC runtime modules must use named @farm.js/core imports. " +
              "Namespace/default imports and build-only root exports cannot be bundled safely; use a focused public subpath.",
          );
        }
        return null;
      },
    },
    {
      name: "@farm.js/plugin/rsc:config",
      enforce: "pre",

      async config(config: UserConfig, env: ConfigEnv) {
        const c = config as UserConfig & {
          experimental?: {
            serverComponents?: boolean | { mode?: string };
            serverActions?: boolean;
            optimizedBoundary?: boolean;
          };
          srcDir?: string;
          distDir?: string;
          outDir?: string;
          basePath?: string;
          trailingSlash?: boolean;
          api?: FarmAPIConfig;
          server?: UserConfig["server"] & FarmServerConfig;
          root?: string;
          extends?: readonly FarmLayerEntry[];
          layers?: readonly ResolvedFarmLayer[];
          serverActions?: FarmServerActionsConfig;
          deploymentId?: string;
          generateBuildId?: () => string | Promise<string>;
          cache?: FarmCacheUserConfig;
          i18n?: FarmI18nUserConfig | false;
          theme?: FarmThemeConfig | false;
          middleware?: FarmMiddlewareConfig;
          md?: FarmMarkdownUserConfig | boolean;
          agent?: {
            jsonLd?: boolean | FarmAgentJsonLd;
            llmsTxt?: boolean | FarmLlmsTxtUserConfig;
            sitemap?: boolean | FarmAgentSitemapUserConfig;
            crawlers?: boolean | FarmAgentCrawlers;
          };
          mcp?: FarmMCPUserConfig;
          images?: FarmImageConfig;
          redirects?: RscConfigRouteList<RedirectConfig>;
          rewrites?: RscConfigRouteList<RewriteConfig>;
          headers?: RscConfigRouteList<HeaderConfig>;
          compress?: boolean;
        };
        // Check if user enabled RSC in their config
        const serverComponents = c.experimental?.serverComponents;
        if (
          typeof serverComponents === "object" &&
          serverComponents !== null &&
          serverComponents.mode !== "rsc"
        ) {
          throw new Error(
            `[Farm.js] @farm.js/plugin/rsc runs the "rsc" engine; experimental.serverComponents.mode "${String(serverComponents.mode)}" is not supported here.`,
          );
        }
        rscEnabled =
          serverComponents === true ||
          (typeof serverComponents === "object" && serverComponents !== null);
        actionsEnabled = c.experimental?.serverActions === true;
        bodySizeLimit = resolveFarmServerConfig(c.server).bodySizeLimit;
        optimizedBoundaryEnabled = c.experimental?.optimizedBoundary === true;

        logInfo(`RSC enabled: ${rscEnabled}`);
        logInfo(`Actions enabled: ${actionsEnabled}`);
        logInfo(`Optimized boundary enabled: ${optimizedBoundaryEnabled}`);

        if (optimizedBoundaryEnabled && !rscEnabled) {
          throw new Error(
            "[Farm.js] experimental.optimizedBoundary requires experimental.serverComponents.",
          );
        }

        // If RSC not enabled, don't add environment config
        if (!rscEnabled) {
          return;
        }

        const root = c.root ?? process.cwd();
        assertRscPackageCompatibility(root);
        if (optimizedBoundaryEnabled) {
          registerRscNitroRuntimePackage(
            root,
            STRATA_PACKAGE,
            resolveOptimizedBoundaryRuntimeRoot(),
          );
        }
        if (c.extends?.length) {
          const layerResolution = await resolveFarmLayers(c, {
            root,
            mode: process.env.NODE_ENV === "production" ? "production" : "development",
          });
          Object.assign(c, layerResolution.config);
        }

        middlewareConfigModules.clear();
        // The config files mcp is read from at runtime; the Vite config file is
        // added once it is known, in configResolved.
        mcpConfigCandidates = resolveRscMCPConfig(c.mcp).enabled
          ? await resolveMiddlewareConfigPaths(root, c.layers)
          : null;
        const middlewareConfigPaths: string[] = [];
        if (hasFarmMiddlewareConfig(c.middleware)) {
          const configPaths = await resolveMiddlewareConfigPaths(root, c.layers);
          const viteConfigPath = await findViteConfigPath(root);
          if (viteConfigPath) configPaths.push(viteConfigPath);
          if (configPaths.length === 0) {
            throw new Error(
              "[Farm.js] RSC config middleware requires an importable farm.config or vite.config file. " +
                "Move the middleware to farm.config.ts or src/app/middleware.ts.",
            );
          }
          for (const configPath of configPaths) {
            const extracted = await loadRscMiddlewareConfigModule(configPath);
            if (extracted.kind === "unsupported") {
              throw new Error(
                `[Farm.js] Cannot extract RSC config middleware from ${configPath}: ${extracted.reason}. ` +
                  "Declare middleware directly in defineConfig({ middleware: ... }) or move it to src/app/middleware.ts.",
              );
            }
            if (extracted.kind === "absent") continue;
            const moduleId = `${configPath.replace(/\\/g, "/")}${RSC_MIDDLEWARE_CONFIG_QUERY}`;
            middlewareConfigModules.set(moduleId, extracted.code);
            middlewareConfigPaths.push(moduleId);
          }
          if (middlewareConfigPaths.length === 0) {
            throw new Error(
              "[Farm.js] RSC config middleware could not be traced to an explicit middleware property. " +
                "Declare middleware directly in defineConfig({ middleware: ... }) or move it to src/app/middleware.ts.",
            );
          }
        }

        // Loading a plugin runs its factory in the server, which is how a plugin such as `bot()`
        // registers what its server functions use. Only the entries with server hooks and the
        // bindings they read are bundled, as for middleware.
        const pluginsConfigPaths: string[] = [];
        if (options.serverPlugins && env.command === "build") {
          for (const configPath of await resolveMiddlewareConfigPaths(root, c.layers)) {
            const selection = options.serverPlugins[path.resolve(configPath)];
            if (!selection) continue;
            const extracted = await loadRscConfigPropertyModule(configPath, "plugins", selection);
            if (extracted.kind !== "module") {
              throw new Error(
                `[Farm.js] Cannot read plugins for the RSC server from ${configPath}: ${
                  extracted.kind === "absent"
                    ? "the config has no plugins property"
                    : extracted.reason
                }. Declare plugins directly in defineConfig({ plugins: [...] }).`,
              );
            }
            const moduleId = `${configPath.replace(/\\/g, "/")}${RSC_PLUGINS_CONFIG_QUERY}`;
            middlewareConfigModules.set(moduleId, extracted.code);
            pluginsConfigPaths.push(moduleId);
          }
          if (pluginsConfigPaths.length < Object.keys(options.serverPlugins).length) {
            throw new Error(
              "[Farm.js] The RSC server could not find every config file with plugins to load. " +
                "Declare plugins directly in defineConfig({ plugins: [...] }) in farm.config.ts.",
            );
          }
        }

        // Read user's directory configuration
        const api = await resolveFarmAPIConfig(c.api, {
          root,
          mode: env.command === "build" ? "production" : "development",
          env: getResolvedEnv(),
        });
        const srcDir = c.srcDir ?? "src";
        // Only the dev server pre-bundles, and finding what to pre-bundle reads the app's packages.
        const clientOptimizeDeps =
          env.command === "serve"
            ? resolveFarmClientOptimizeDeps(
                path.resolve(root, srcDir),
                root,
                path.resolve(root, c.distDir ?? ".farm", "cache"),
              )
            : { include: [], exclude: [] };
        const outDir = c.outDir ?? "dist";
        const deploymentId = normalizeFarmDeploymentId(
          options.deploymentId ||
            c.deploymentId ||
            process.env.FARM_DEPLOYMENT_ID ||
            process.env.VERCEL_GIT_COMMIT_SHA ||
            process.env.CF_PAGES_COMMIT_SHA ||
            (process.env.NODE_ENV === "production"
              ? ((await c.generateBuildId?.()) ?? automaticDeploymentId)
              : "development"),
        );
        rscBuildRoot = root;
        const entriesDir = path.join(root, ".farm", "rsc-entries");
        await fs.mkdir(entriesDir, { recursive: true });
        const configuredRoutesDir =
          options.routesDir === undefined ? "app" : options.routesDir.trim();
        const globalCssFile = path.resolve(root, srcDir, configuredRoutesDir, "globals.css");
        let globalCssPath: string | undefined;
        try {
          if ((await fs.stat(globalCssFile)).isFile()) {
            const rootRelativeCssPath = path.relative(root, globalCssFile).replace(/\\/g, "/");
            globalCssPath = rootRelativeCssPath.startsWith("../")
              ? `/@fs/${globalCssFile.replace(/\\/g, "/")}`
              : `/${rootRelativeCssPath}`;
          }
        } catch {
          // Global CSS is optional.
        }
        const routeRoots = getFarmSourceRoots(c).map((source) => {
          const routeSuffix = configuredRoutesDir ? `/${configuredRoutesDir}` : "";
          const projectSourceDir = source.srcDir.replace(/\\/g, "/").replace(/^\.?\//, "");
          const base = source.layer
            ? `#layers/${source.name}${routeSuffix}`
            : `/${projectSourceDir}${routeSuffix}`;
          return { name: source.name, base, glob: base };
        });
        // Each page's rendering directive and whether its source reads request state, which the
        // runtime cannot see from module exports: the same baked input core's server merges.
        // Later roots override earlier ones, as the entry's merged page map does.
        const pageRenderingDirectives: Record<string, unknown> = {};
        // Core's default for an app without docs, as for llms.txt: the sitemap is on.
        const sitemap = resolveFarmAgentSitemap(c.agent?.sitemap ?? true);
        // Off by default, as in core: a generated robots.txt from agent.crawlers.
        const crawlers = resolveFarmAgentCrawlers(c.agent?.crawlers);
        // Core's default for an app with pages: a WebSite built from the page's metadata.
        const jsonLd = c.agent?.jsonLd ?? { type: "WebSite" };
        // Each page file's last change, for the sitemap's lastmod, as core's build reads it.
        const pageLastModified: Record<string, string> = {};
        let layoutDepth = 0;
        for (const source of getFarmSourceRoots(c)) {
          const routesRoot = path.resolve(root, source.srcDir, configuredRoutesDir);
          if (env.command === "build") {
            for (const { key } of await findRouteFiles(routesRoot, (name) =>
              LAYOUT_FILE.test(name),
            )) {
              layoutDepth = Math.max(layoutDepth, key.split("/").filter(Boolean).length - 1);
            }
          }
          for (const { key, file } of await findRouteFiles(routesRoot, (name) =>
            PAGE_FILE.test(name),
          )) {
            const directive = readRouteRenderingDirectiveFromFile(file);
            if (directive) pageRenderingDirectives[key] = directive;
            else delete pageRenderingDirectives[key];
            if (sitemap.enabled) {
              const modified = await fs.stat(file).then(
                (stat) => stat.mtime.toISOString(),
                () => undefined,
              );
              if (modified) pageLastModified[key] = modified;
              else delete pageLastModified[key];
            }
          }
        }
        // sitemap.ts, robots.ts, manifest.ts, llms.ts and llms-full.ts route files, and
        // opengraph-image and twitter-image files, as core serves them. A build bundles them only
        // when the app has one; farm dev always looks, so a file added while it runs is served.
        let appMetadataRoutes = env.command === "serve";
        const metadataImages = { static: appMetadataRoutes, generated: appMetadataRoutes };
        metadataImageRoots = [];
        for (const source of getFarmSourceRoots(c)) {
          const routesRoot = path.resolve(root, source.srcDir, configuredRoutesDir);
          // Vite names a module by its real path, so the root's real path counts too.
          metadataImageRoots.push(
            routesRoot,
            await fs.realpath(routesRoot).catch(() => routesRoot),
          );
          const files = await findRouteFiles(
            routesRoot,
            (name) => METADATA_ROUTE_FILE.test(name) || METADATA_IMAGE_FILE.test(name),
          );
          const images = new Map<string, string>();
          for (const { key, file } of files) {
            const name = path.basename(file);
            if (!METADATA_IMAGE_FILE.test(name)) {
              appMetadataRoutes = true;
              continue;
            }
            const isStatic = STATIC_METADATA_IMAGE_FILE.test(name);
            if (isStatic) metadataImages.static = true;
            else metadataImages.generated = true;
            // A generated image renders with @vercel/og: a build without it fails, as core's does.
            if (
              !isStatic &&
              env.command === "build" &&
              !isOptionalPeerInstalled(root, "@vercel/og")
            ) {
              throw new Error(
                `[Farm.js] ${path.relative(root, file).split(path.sep).join("/")} renders with @vercel/og, which is not installed. ${VERCEL_OG_INSTALL_HINT}`,
              );
            }
            // One image of each kind per route segment (route groups add none), as core's
            // router requires.
            const fileName = name.slice(0, name.indexOf("."));
            const pattern =
              key
                .split("/")
                .slice(0, -1)
                .filter((segment) => !/^\(.+\)$/.test(segment))
                .join("/") || "/";
            const existing = images.get(`${fileName}:${pattern}`);
            if (existing) {
              throw new Error(
                `[Farm.js] Duplicate ${fileName} route "${pattern}". Found both ${existing} and ${file}. Keep only one static image or module per route segment.`,
              );
            }
            images.set(`${fileName}:${pattern}`, file);
          }
        }
        // Root layouts that render <html> own the document (Next.js's root layout contract).
        const documentLayouts = [
          ...new Set(
            (
              await Promise.all(
                getFarmSourceRoots(c).map((source) =>
                  findDocumentLayouts(path.resolve(root, source.srcDir, configuredRoutesDir)),
                ),
              )
            ).flat(),
          ),
        ];
        // The same images contract as core: without Sharp, "auto" keeps original URLs
        // (provider "none") instead of pointing <Image> at an optimizer that cannot run.
        const nitroPreset = resolveNitroPreset();
        // Workers have no node_modules: the server bundles include their packages, built for
        // workerd instead of Node.
        const workersBuild = env.command === "build" && isRscWorkersPreset(nitroPreset);
        apiBaseURL = api.baseURL;
        if (workersBuild && optimizedBoundaryEnabled) {
          throw new Error(
            `[Farm.js] \`experimental.optimizedBoundary\` loads Strata, a native Node module, which Cloudflare Workers can't run (preset \`${nitroPreset}\`). Turn it off for this build, or deploy to a Node target such as \`node-server\` or \`vercel\`.`,
          );
        }
        const imageConfig = resolveFarmImageConfig(
          resolveFarmImageProviderForRuntime(c.images, {
            root,
            preset: nitroPreset,
            dev: env.command === "serve",
          }),
        );
        const publicImageConfig = getPublicFarmImageConfig(imageConfig);
        // An app with a `mobile` block (RFC 0004): a build adds the mobile entry, and
        // `farm dev --mobile` makes the browser entry itself the mobile client.
        const mobileClient =
          options.mobileClient === "entry" && env.command === "build"
            ? "entry"
            : options.mobileClient === "inline" && env.command === "serve"
              ? "inline"
              : undefined;
        mobileClientRoot = mobileClient === "entry" ? root : undefined;
        // A mobile client from an earlier build must not outlive the `mobile` block.
        if (env.command === "build" && mobileClient !== "entry") {
          removeFarmRscMobileClientManifest(root);
        }
        // Resolved the same way core resolves it for the config, so RSC and
        // non-RSC apps match middleware against the same pathname.
        const i18n = resolveFarmI18nConfig(c.i18n, {
          root,
          mode: env.command === "serve" ? "development" : "production",
          basePath: c.basePath ?? "/",
          trailingSlash: c.trailingSlash === true,
        });
        // The config redirects(), rewrites() and headers(), called once and checked as core's
        // config resolution checks them. An app without any generates the same entries as before.
        const configRoutes = await resolveRscConfigRoutes(c);
        const configRouteMatchers = configRoutes
          ? createRscConfigRouteMatchers(configRoutes, { i18n, basePath: c.basePath ?? "/" })
          : undefined;
        devConfigRoutes = env.command === "serve" ? configRouteMatchers : undefined;
        // Vite's CORS middleware runs ahead of every plugin's: it ends each OPTIONS request, so a
        // route's own OPTIONS export never ran, and it adds headers production does not send. As in
        // core's dev server, it applies only to what Vite serves. An app's server.cors wins.
        farmOwnsDevCors = env.command === "serve" && c.server?.cors === undefined;
        // A build inlines the catalogs, read and validated as core's build reads them (a strict
        // mismatch fails the build), so the server needs no catalog files.
        let i18nCatalogs: EntryContext["i18nCatalogs"];
        if (i18n.enabled && env.command === "build") {
          const { createFarmI18nRuntime } = require_(
            "@farm.js/core/i18n/server",
          ) as typeof import("@farm.js/core/i18n/server");
          const catalogRuntime = createFarmI18nRuntime(i18n);
          await catalogRuntime.initialize();
          i18nCatalogs = catalogRuntime.getCatalogs();
        }
        // Development always optimizes with Sharp, as core's dev server does.
        const imageRuntime =
          env.command === "serve"
            ? imageConfig.provider === "none"
              ? "none"
              : "node"
            : resolveFarmImageServerRuntime(imageConfig, nitroPreset);
        const theme = resolveFarmThemeConfig(c.theme, c.basePath ?? "/");
        // A dev server that restarts for a config edit keeps the process, and with it the last theme.
        if (env.command === "serve") _setDefaultFarmThemeConfig(theme);
        // Build context for entry generators
        entryContext = {
          documentLayouts,
          ...(layoutDepth > 0 ? { layoutDepth } : {}),
          pageRenderingDirectives,
          ...(workersBuild ? { workers: true } : {}),
          images: {
            config: imageConfig,
            public: publicImageConfig,
            path: imageConfig.path,
            runtime: imageRuntime,
          },
          srcDir,
          outDir,
          basePath: c.basePath ?? "/",
          trailingSlash: c.trailingSlash === true,
          apiBasePath: resolveFarmAPIServerBasePath(api),
          publicFavicon: findFarmPublicFavicon(root, { publicDir: c.publicDir || undefined }),
          routesDir: options.routesDir,
          globalCssPath,
          routeRoots,
          actionsEnabled,
          serverActions: resolveServerActionsConfig({
            ...c.serverActions,
            ...options.serverActions,
            allowedOrigins:
              options.serverActions?.allowedOrigins ?? c.serverActions?.allowedOrigins,
          }),
          deploymentId,
          markdown: resolveMarkdownConfig(c.md),
          // Core's default for an app without docs: llms.txt on, llms-full.txt off.
          llmsTxt: resolveFarmLlmsTxtConfig(c.agent?.llmsTxt ?? { full: false }),
          sitemap,
          ...(sitemap.enabled ? { pageLastModified } : {}),
          ...(crawlers.enabled ? { crawlers } : {}),
          jsonLd,
          ...(appMetadataRoutes ? { appMetadataRoutes } : {}),
          ...(metadataImages.static || metadataImages.generated ? { metadataImages } : {}),
          i18n,
          theme,
          ...(i18nCatalogs ? { i18nCatalogs } : {}),
          ...(configRoutes ? { configRoutes } : {}),
          server: { trustProxy: resolveFarmServerConfig(c.server).trustProxy },
          middlewareConfigPaths,
          pluginsConfigPaths,
          debug,
          development: env.command === "serve",
          // Core's `compress` (on unless the app turns it off): the production server compresses
          // what it answers, on Node targets only, as core's servers do.
          ...(env.command === "build" &&
          c.compress !== false &&
          resolveFarmInstrumentationRuntime(nitroPreset) === "nodejs"
            ? { compress: true }
            : {}),
          clientCachePersistence: generateClientCachePersistenceCode(
            resolveFarmClientCacheAdapterEntry(root, c.cache),
          ),
          mobileClient,
          clientPlugins: options.clientPlugins,
        };

        logInfo(`srcDir: ${entryContext.srcDir}, outDir: ${entryContext.outDir}`);

        // Write real entry files so @vitejs/plugin-rsc can use file-based entries.
        // This ensures the RSC plugin runs for every environment (rsc, ssr, client) and client build/deploy works.
        const entryRscPath = path.join(entriesDir, "entry.rsc.tsx");
        const entrySsrPath = path.join(entriesDir, "entry.ssr.tsx");
        const entryClientPath = path.join(entriesDir, "entry.browser.tsx");
        await fs.writeFile(entryRscPath, generateRscEntry(entryContext));
        await fs.writeFile(entrySsrPath, generateSsrEntry(entryContext));
        await fs.writeFile(entryClientPath, generateClientEntry(entryContext));
        if (mobileClient === "entry") {
          await fs.writeFile(
            path.join(entriesDir, "entry.mobile.tsx"),
            generateMobileClientEntry(RSC_CLIENT_ENTRY),
          );
        }
        await fs.writeFile(
          path.join(entriesDir, "error-fallback.tsx"),
          generateErrorFallbackEntry(),
        );
        logInfo(`Wrote RSC entries to ${entriesDir}`);

        // User must add rsc({ entries: { rsc, ssr, client } }) to config.plugins so the RSC plugin
        // runs for every environment and client build can resolve virtual:vite-rsc/client-references.

        // Entry paths (relative to root) so Vite runs rsc/ssr/client builds (not index.html).
        const entryRsc = "./.farm/rsc-entries/entry.rsc.tsx";
        const entrySsr = "./.farm/rsc-entries/entry.ssr.tsx";
        const entryClient = RSC_CLIENT_ENTRY;

        // Resolve @farm.js/core so Vite (and rsc/ssr envs) can load it when app code imports it (fixes "Failed to resolve entry" in dev).
        let farmCorePath: string | null = null;
        try {
          farmCorePath = path.dirname(require_.resolve("@farm.js/core/package.json"));
        } catch {
          try {
            farmCorePath = path.resolve(
              path.dirname(require_.resolve("@farm.js/core/server")),
              "..",
            );
          } catch {
            // @farm.js/core not installed or not built; core aliases are not added
          }
        }
        const layerAliases = getFarmLayerAliases(c.layers);
        // In development, Node loads the entries of core that don't need Vite.
        const nativeCoreImports =
          env.command === "serve" && farmCorePath && appResolvesFarmCore(root, farmCorePath)
            ? FARM_CORE_NATIVE_IMPORTS
            : [];
        const coreAliases = farmCorePath
          ? ["middleware", "api", "server-fn", "server-action-security", "environment", "headers"]
              .map((subpath) => ({
                find: `@farm.js/core/${subpath}`,
                replacement: path.join(farmCorePath, `dist/${subpath}.mjs`),
              }))
              // Vite leaves an import that an alias matches to no one else.
              .filter(({ find }) => !nativeCoreImports.includes(find))
              .map(({ find, replacement }) => ({
                find: new RegExp(`^${find.replaceAll(".", "\\.")}$`),
                replacement,
              }))
          : [];

        // Return shared config and environments. RSC plugin (in plugins) needs to run in same
        // pipeline for client build to resolve virtual:vite-rsc/client-references.
        return {
          appType: "custom" as const,
          builder: { sharedConfigBuild: true } as any,
          define: {
            __FARM_API_BASE_URL__: JSON.stringify(api.baseURL),
            __FARM_IMAGE_CONFIG__: JSON.stringify(entryContext.images?.public),
          },
          // A Workers build bundles React too: there is no node_modules to load it from.
          ...(workersBuild
            ? {}
            : {
                ssr: {
                  external: [
                    "react",
                    "react-dom",
                    "react-dom/server",
                    "react/jsx-runtime",
                    "react/jsx-dev-runtime",
                    ...nativeCoreImports,
                    ...(optimizedBoundaryEnabled
                      ? [STRATA_PACKAGE, `${STRATA_PACKAGE}/react-server`]
                      : []),
                  ],
                },
              }),
          ...(optimizedBoundaryEnabled
            ? {
                optimizeDeps: {
                  exclude: [STRATA_PACKAGE, `${STRATA_PACKAGE}/react-server`],
                },
              }
            : {}),
          resolve: {
            dedupe: [
              "react",
              "react-dom",
              "react-server-dom-webpack",
              // A layer or a linked package gets the app's copy, as Vite's own imports of core do.
              ...(nativeCoreImports.length > 0 ? ["@farm.js/core"] : []),
            ],
            alias: [
              // The generated entries import the plugin's own dependencies; resolve them from here
              // so an app (strict pnpm layout) does not have to install them itself.
              ...PLUGIN_OWNED_ENTRY_IMPORTS.flatMap((specifier) => {
                try {
                  return [
                    {
                      find: new RegExp(`^${specifier.replace(/[/.]/g, "\\$&")}$`),
                      replacement: require_.resolve(specifier),
                    },
                  ];
                } catch {
                  return [];
                }
              }),
              ...Object.entries(layerAliases).map(([find, replacement]) => ({
                find,
                replacement,
              })),
              ...coreAliases,
              ...(farmCorePath
                ? [
                    ...(env.command === "serve"
                      ? [
                          {
                            find: /^@farm.js\/core$/,
                            replacement: path.join(farmCorePath, "dist/index.mjs"),
                          },
                        ]
                      : []),
                  ]
                : []),
            ],
          },
          // Vite 8 compiles with oxc, which already uses the automatic runtime;
          // setting esbuild there only prints a "both options were set" warning.
          ...(this?.meta?.rolldownVersion
            ? {}
            : { esbuild: { jsx: "automatic" as const, jsxImportSource: "react" } }),
          build: { assetsDir: c.build?.assetsDir ?? RSC_ASSETS_DIR },
          server: {
            ...(farmOwnsDevCors ? { cors: false } : {}),
            ...(c.layers?.length
              ? { fs: { allow: [root, ...c.layers.map((layer) => layer.root)] } }
              : {}),
          },
          environments: {
            rsc: {
              ...(env.command === "serve" ? getRscDevEnvironmentOptions(c, "rsc") : {}),
              build: {
                outDir: `${outDir}/rsc`,
                copyPublicDir: false,
                rollupOptions: { input: { index: entryRsc } },
              },
              resolve: {
                // Vite adds "import" or "require" for each import itself. With "import" listed here, a
                // package's `require` would get the ES module build of the package it requires.
                conditions: workersBuild
                  ? ["react-server", "workerd", "worker", "module"]
                  : ["react-server", "node"],
                ...(workersBuild ? { noExternal: true } : {}),
                // ssr.external does not reach this environment.
                external: [
                  ...nativeCoreImports,
                  // Strata is a native CommonJS loader: Node must load it, not Vite's
                  // module runner.
                  ...(optimizedBoundaryEnabled
                    ? [STRATA_PACKAGE, `${STRATA_PACKAGE}/react-server`]
                    : []),
                ],
              },
            },
            ssr: {
              ...(env.command === "serve" ? getRscDevEnvironmentOptions(c, "ssr") : {}),
              build: {
                outDir: `${outDir}/ssr`,
                copyPublicDir: false,
                rollupOptions: { input: { index: entrySsr } },
              },
              resolve: workersBuild
                ? { conditions: ["workerd", "worker", "module"], noExternal: true }
                : { conditions: ["node"] },
            },
            client: {
              build: {
                outDir: `${outDir}/client`,
                rollupOptions: {
                  input: {
                    index: entryClient,
                    ...(mobileClient === "entry"
                      ? { [FARM_RSC_MOBILE_CLIENT_ENTRY_NAME]: RSC_MOBILE_CLIENT_ENTRY }
                      : {}),
                  },
                },
              },
              resolve: { conditions: ["browser"] },
              // Optimize what the browser entry needs up front. A dependency first
              // found on page load makes Vite re-optimize and reload, and until the
              // reload client components can see two React copies ("Invalid hook call").
              optimizeDeps: {
                include: [
                  "react",
                  "react/jsx-runtime",
                  "react/jsx-dev-runtime",
                  "react-dom",
                  "react-dom/client",
                  "rsc-html-stream/client",
                  ...CLIENT_ENTRY_CORE_IMPORTS,
                  ...(i18n.enabled ? CLIENT_ENTRY_I18N_IMPORTS : []),
                  // Client components and the packages they use load only once a page renders
                  // (client references), so they would be found late too.
                  ...clientOptimizeDeps.include.flatMap((specifier) =>
                    specifier === "@farm.js/core" ? FARM_CLIENT_ROOT_MODULES : [specifier],
                  ),
                ],
                rolldownOptions: { plugins: [clientCoreRoot] },
                // Packages whose react-server build re-exports a "use client" module: the plugin
                // loads that module from the package, so pre-bundling them would add a copy.
                exclude: clientOptimizeDeps.exclude,
              },
            },
          },
        };
      },
    },
    {
      name: "@farm.js/plugin/rsc:optimized-boundary",
      enforce: "pre",

      resolveId(id, importer, options) {
        if (!isOptimizedBoundaryModule(id)) return null;

        if (!optimizedBoundaryEnabled) {
          throw new Error(
            `[Farm.js] ${id} was imported by ${importer || "an unknown module"}, but ` +
              "experimental.optimizedBoundary is disabled.",
          );
        }

        const environmentName = (this as { environment?: { name?: string } }).environment?.name;
        const isServerEnvironment =
          options?.ssr || environmentName === "rsc" || environmentName === "ssr";
        if (!isServerEnvironment) {
          throw new Error(
            `[Farm.js] ${id} is server-only and cannot be imported into the client environment.`,
          );
        }

        // Strata's published entry points are native CommonJS loaders. Keep
        // them outside Vite's RSC dependency scan and let Node resolve the
        // platform package at runtime.
        if (id === STRATA_PACKAGE || id.startsWith(`${STRATA_PACKAGE}/`)) {
          return { id, external: true };
        }

        return null;
      },
    },

    {
      name: "@farm.js/plugin/rsc:automatic-optimized-boundary",
      enforce: "post",

      transform(code, id) {
        if (!rscEnabled || !optimizedBoundaryEnabled) return null;
        const environmentName = (this as { environment?: { name?: string } }).environment?.name;
        if (environmentName !== "rsc") return null;

        const result = transformAutomaticOptimizedBoundaries(code, id);
        if (!result) return null;
        if (debug) {
          console.log(
            `[Farm.js] Added ${result.boundaryCount} automatic optimized-boundary candidate${result.boundaryCount === 1 ? "" : "s"} in ${id}`,
          );
        }
        return { code: result.code, map: null };
      },
    },

    {
      name: "@farm.js/plugin/rsc:route-action-clients",
      enforce: "pre",

      transform(code, id) {
        if (!rscEnabled || !actionsEnabled) return null;
        const environmentName = (this as { environment?: { name?: string } }).environment?.name;
        if (environmentName !== "client") return null;

        const result = transformFarmRouteActionClients(code, id);
        if (!result) return null;

        return {
          code: result.code,
          map: null,
        };
      },
    },

    {
      name: "@farm.js/plugin/rsc:server-fn-actions",
      enforce: "pre",

      // The "use server" boundary for a module whose server functions were
      // found without an explicit directive. Its exports come from the source
      // file on disk, never from the request, so nothing else can be named.
      async load(id) {
        if (!rscEnabled || !actionsEnabled || !isFarmServerFnBoundaryId(id)) return null;
        const file = id.split("?", 1)[0]!;
        this.addWatchFile(file);
        const source = await fs.readFile(file, "utf8");
        return createFarmServerFnBoundaryModule(source, file) ?? "export {};\n";
      },

      transform(code, id) {
        if (!rscEnabled || !actionsEnabled || isFarmServerFnBoundaryId(id)) return null;

        const environment = (this as { environment?: { name?: string } }).environment?.name;
        const result = transformFarmServerFns(code, id, { environment: environment ?? "rsc" });
        if (!result) return null;

        return {
          code: result.code,
          map: null,
        };
      },
    },

    {
      name: "@farm.js/plugin/rsc:server-actions-off",
      enforce: "post",

      // @vitejs/plugin-rsc registers the functions of a "use server" module with actions off too, so
      // its forms render. Nothing answers them: a click throws in the browser, and a form posted
      // without JavaScript renders the page again.
      transform(code, id) {
        if (!rscEnabled || actionsEnabled || this.environment.name !== "rsc") return null;
        if (!code.includes("$$ReactServer.registerServerReference(")) return null;
        const { root } = this.environment.config;
        const file = path.relative(root, id.split("?", 1)[0]!).replaceAll("\\", "/");
        if (filesWithActionsOff.has(file)) return null;
        filesWithActionsOff.add(file);
        console.warn(
          `[FARM] ${file} has "use server" functions, which forms and client components can't call: ` +
            "server actions are off in this app. Set experimental.serverActions: true in " +
            "farm.config.ts to turn them on.",
        );
        return null;
      },
    },

    {
      name: "@farm.js/plugin/rsc:route-components",
      apply: "build",
      applyToEnvironment: (environment) => environment.name === "rsc",

      async generateBundle() {
        // @vitejs/plugin-rsc builds once to scan for references, without the files' exports.
        if (this.environment.config.build.write === false) return;
        const core = await import("@farm.js/core/internal/production-node-env");
        // An older @farm.js/core has no such check.
        if (typeof core.findRouteFilesWithoutComponent !== "function") return;
        // The entry imports every page and layout of the app and its layers.
        const routeFiles = [...this.getModuleIds()]
          .map((id) => this.getModuleInfo(id))
          .flatMap((info) => (info?.isEntry ? info.importedIds : []))
          .filter((id) => /\/(?:page|layout)\.[jt]sx?$/.test(id));
        const missing = core.findRouteFilesWithoutComponent(routeFiles, (id) =>
          this.getModuleInfo(id),
        );
        if (missing.length === 0) return;
        const { root } = this.environment.config;
        this.environment.logger.warn(core.describeRouteFilesWithoutComponent(missing, root));
      },
    },

    {
      name: "@farm.js/plugin/rsc:nitro-application-build",
      enforce: "post",
      apply: "build",

      // @vitejs/plugin-rsc owns the Vite 6 builder callback. Wrap its final
      // callback after config composition so Nitro starts only after the RSC,
      // client, and SSR outputs have all been written.
      config(config) {
        const builderConfig = (
          config as UserConfig & {
            builder?: { buildApp?: (builder: RscApplicationBuilder) => Promise<unknown> };
          }
        ).builder;
        const buildApp = builderConfig?.buildApp;
        if (typeof buildApp !== "function") return;

        return {
          builder: {
            ...builderConfig,
            async buildApp(builder: RscApplicationBuilder) {
              await buildApp(builder);
              if (!supportsBuildAppHook) {
                await runNitroAfterApplicationBuild(builder);
              }
            },
          },
        } as unknown as UserConfig;
      },

      // Vite 7+ composes application build hooks directly. Keep the Vite 6
      // wrapper above for the versions where this hook is not dispatched.
      buildApp: {
        order: "post",
        async handler(builder: RscApplicationBuilder) {
          if (supportsBuildAppHook) {
            await runNitroAfterApplicationBuild(builder);
          }
        },
      },
    } as Plugin,

    // ────────────────────────────────────────────────────────
    // VIRTUAL ENTRIES PLUGIN
    // Generates entry files dynamically based on user's project structure
    // ────────────────────────────────────────────────────────
    {
      name: "@farm.js/plugin/rsc:virtual-entries",
      enforce: "pre",

      resolveId(source: string) {
        // Mark our virtual modules with \0 prefix (Vite convention)
        if (source === VIRTUAL_RSC_ENTRY) {
          return VIRTUAL_PREFIX + VIRTUAL_RSC_ENTRY;
        }
        if (source === VIRTUAL_SSR_ENTRY) {
          return VIRTUAL_PREFIX + VIRTUAL_SSR_ENTRY;
        }
        if (source === VIRTUAL_CLIENT_ENTRY) {
          return VIRTUAL_PREFIX + VIRTUAL_CLIENT_ENTRY;
        }
        // Resolve file-based entry paths to virtual entries so we always serve generated content
        // (avoids stale .farm/rsc-entries/* on disk causing duplicate content / wrong rootContent fallback)
        if (source.includes("rsc-entries") && source.includes("entry.browser.tsx")) {
          return VIRTUAL_PREFIX + VIRTUAL_CLIENT_ENTRY;
        }
        if (source.includes("rsc-entries") && source.includes("entry.mobile.tsx")) {
          return VIRTUAL_PREFIX + VIRTUAL_MOBILE_CLIENT_ENTRY;
        }
        if (source.includes("rsc-entries") && source.includes("entry.rsc.tsx")) {
          return VIRTUAL_PREFIX + VIRTUAL_RSC_ENTRY;
        }
        if (source.includes("rsc-entries") && source.includes("entry.ssr.tsx")) {
          return VIRTUAL_PREFIX + VIRTUAL_SSR_ENTRY;
        }
        // Handle dynamic hydration entries like /@rsc-hydrate/counter
        if (source.startsWith("/@rsc-hydrate/")) {
          return VIRTUAL_PREFIX + source;
        }
        return null;
      },

      load(id: string) {
        // Only generate entries if RSC is enabled
        if (!rscEnabled) {
          return null;
        }

        // Generate the appropriate entry based on the virtual module ID
        if (id === VIRTUAL_PREFIX + VIRTUAL_RSC_ENTRY) {
          logInfo("Generating RSC entry");
          return generateRscEntry(entryContext);
        }

        if (id === VIRTUAL_PREFIX + VIRTUAL_SSR_ENTRY) {
          logInfo("Generating SSR entry");
          return generateSsrEntry(entryContext);
        }

        if (id === VIRTUAL_PREFIX + VIRTUAL_CLIENT_ENTRY) {
          logInfo("Generating client entry");
          return generateClientEntry(entryContext);
        }

        if (id === VIRTUAL_PREFIX + VIRTUAL_MOBILE_CLIENT_ENTRY) {
          return generateMobileClientEntry(RSC_CLIENT_ENTRY);
        }

        // Handle dynamic hydration entries
        if (id.startsWith(VIRTUAL_PREFIX + "/@rsc-hydrate/")) {
          const pagePath = id.replace(VIRTUAL_PREFIX + "/@rsc-hydrate", "");
          const srcDir = entryContext.srcDir;
          const appSegment =
            entryContext.routesDir === undefined ? "app" : entryContext.routesDir.trim();
          const basePath = appSegment ? `/${srcDir}/${appSegment}` : `/${srcDir}`;
          const pageImportPath =
            pagePath === "/" ? `${basePath}/page.tsx` : `${basePath}${pagePath}/page.tsx`;
          const layoutImportPath = `${basePath}/layout.tsx`;
          const actionBlock = entryContext.actionsEnabled
            ? `
import { setServerCallback, encodeReply, createTemporaryReferenceSet, createFromReadableStream } from '@vitejs/plugin-rsc/browser';
import {
  createFarmDeploymentMismatchError,
  createFarmDeploymentRequestHeaders,
  isFarmDeploymentMismatchResponse,
} from '@farm.js/core/deployment';
import { isFarmBlockedNavigationURL } from '@farm.js/core/internal/client-runtime';
${serverFnTransportErrorClientRuntime}
const farmDeploymentId = ${JSON.stringify(entryContext.deploymentId)};
setServerCallback(async (id, args) => {
  const refs = createTemporaryReferenceSet();
  const body = await encodeReply(args, { temporaryReferences: refs });
  const headers = createFarmDeploymentRequestHeaders(farmDeploymentId, {
    'x-farm-action-id': id,
    'Accept': 'text/x-component',
  });
  if (typeof body === 'string') headers.set('Content-Type', 'text/plain; charset=utf-8');
  else if (!(body instanceof FormData)) headers.set('Content-Type', 'application/octet-stream');
  const res = await fetch(location.href, {
    method: 'POST',
    headers,
    body,
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
  });
  if (isFarmDeploymentMismatchResponse(res, farmDeploymentId)) {
    const error = createFarmDeploymentMismatchError(res, farmDeploymentId);
    globalThis.dispatchEvent?.(new CustomEvent('farm:deployment-mismatch', { detail: error }));
    throw error;
  }
  if (!res.ok) throw new Error('Server action failed: ' + res.status);
  const p = await createFromReadableStream(res.body, { temporaryReferences: refs });
  if (p?.returnValue?.ok) return p.returnValue.data;
  // This entry hydrates a single page and has no client router, so a redirect
  // from the action becomes a full document navigation.
  if (p?.returnValue?.redirect?.url) {
    const target = new URL(p.returnValue.redirect.url, location.href);
    if (!isFarmBlockedNavigationURL(target)) location.assign(target.href);
    return;
  }
  throw createFarmServerFnTransportError(p?.returnValue?.data);
});
`
            : "";
          // Generate a hydration entry for this page
          return `${actionBlock}
import React from 'react';
import { hydrateRoot } from 'react-dom/client';

// Import page and layout using absolute paths
import Page from '${pageImportPath}';
import Layout from '${layoutImportPath}';

// Hydrate when DOM is ready
function hydrate() {
  const root = document.getElementById('root');
  if (root) {
    const pageContent = React.createElement(Page, window.__PAGE_PROPS__ || {});
    const app = React.createElement(Layout, null, pageContent);
    hydrateRoot(root, app);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', hydrate);
} else {
  hydrate();
}
`;
        }

        return null;
      },
    },

    // ────────────────────────────────────────────────────────
    // DEV SERVER PLUGIN
    // Hands every request Vite does not serve to the RSC entry, which runs middleware and answers
    // API routes and pages in one module graph, as in production
    // ────────────────────────────────────────────────────────
    {
      name: "@farm.js/plugin/rsc:config-routes",
      // Ahead of the API and middleware plugins and Vite's own middleware, as core's dev server
      // applies config routes before anything answers.
      configureServer: {
        order: "pre",
        handler(server) {
          if (!rscEnabled) return;
          // Vite's modules and files get the CORS policy Vite would give them, unless a later
          // plugin turned Vite's own back on.
          if (farmOwnsDevCors && server.config.server.cors === false) {
            const viteCors = _createFarmDevViteCorsMiddleware();
            server.middlewares.use((req, res, next) => {
              const pathname = stripViteBase(req.url || "/", server.config.base).split("?")[0];
              if (isViteDevPathname(pathname, [server.config.publicDir, server.config.root])) {
                viteCors(req, res, next);
              } else {
                next();
              }
            });
          }
          if (!devConfigRoutes) return;
          server.middlewares.use(
            createRscConfigRoutesMiddleware({
              routes: () => devConfigRoutes,
              root: server.config.root,
              publicDir: server.config.publicDir,
              isApiPathname: (pathname) =>
                isFarmAPIPathname(pathname, entryContext.apiBasePath) ||
                isFarmAPIPathname(pathname),
              hasLocalRoute: async (url) => {
                const entry = await loadRscDevEntry(server);
                return entry?.__farmHasLocalRequestRoute?.(url.href) === true;
              },
              bodySizeLimit,
            }),
          );
        },
      },
    },
    {
      name: "@farm.js/plugin/rsc:dev-server",

      configureServer(server) {
        if (!rscEnabled) {
          return;
        }

        logInfo("Dev server middleware ready");
        // Vite writes this into the code it compiles. Core's own entries are left to Node here.
        (globalThis as { __FARM_API_BASE_URL__?: string }).__FARM_API_BASE_URL__ = apiBaseURL;
        // The stylesheets the SSR environment's modules import, for entries/ssr.ts to link in the
        // head: a client component's CSS module otherwise arrives with its JavaScript, so its
        // server HTML is unstyled until scripts run. Removed when this server closes.
        const devStyles = () =>
          collectDevStylesheetUrls(
            server.environments.ssr?.moduleGraph.idToModuleMap.values() ?? [],
            undefined,
            {
              cssModules: true,
            },
          )
            .map(
              (href) =>
                `<link rel="stylesheet" href="${href.replace(/"/g, "&quot;")}" data-farm-dev-style>`,
            )
            .join("");
        (
          globalThis as { __FARM_RSC_DEV_CLIENT_STYLES__?: () => string }
        ).__FARM_RSC_DEV_CLIENT_STYLES__ = devStyles;
        server.httpServer?.once("close", () => {
          const scope = globalThis as { __FARM_RSC_DEV_CLIENT_STYLES__?: () => string };
          if (scope.__FARM_RSC_DEV_CLIENT_STYLES__ === devStyles)
            delete scope.__FARM_RSC_DEV_CLIENT_STYLES__;
        });
        for (const name of ["rsc", "ssr"]) {
          const environment = server.environments?.[name];
          if (environment?.depsOptimizer) reuseCompiledDependencies(environment);
        }
        warmUpRscDevEntries(server, {
          rsc: () => resolveRscDevEntry(server),
          ssr: () => resolveSsrDevEntry(server),
        });
        const serverStartTime = Date.now();
        let bannerPrinted = false;

        server.httpServer?.once("listening", () => {
          if (bannerPrinted) return;
          bannerPrinted = true;
          const elapsed = Date.now() - serverStartTime;
          const address = server.httpServer?.address();
          const port = typeof address === "object" && address ? address.port : 3000;
          const colors = getColors();

          console.log("");
          console.log(
            `  ${colors.bold(colors.green("Farm.js"))} ${colors.dim(`v${FARM_VERSION}`)} ${colors.dim(`ready in ${elapsed}ms`)}`,
          );
          console.log("");
          console.log(
            `  ${colors.dim("➜")}  ${colors.bold("Local:")}   ${colors.cyan(`http://localhost:${port}/`)}`,
          );
          console.log(
            `  ${colors.dim("➜")}  ${colors.bold("Network:")} ${colors.dim("use --host to expose")}`,
          );
          console.log("");
        });

        return () => {
          server.middlewares.use(async (req, res, next) => {
            const url = req.url || "/";
            const pathname = url.split("?")[0];
            const method = req.method || "GET";

            if (isViteDevPathname(pathname, [server.config.publicDir, server.config.root])) {
              return next();
            }

            const startTime = Date.now();
            let isApiRequest =
              isFarmAPIPathname(pathname, entryContext.apiBasePath) || isFarmAPIPathname(pathname);

            try {
              const clientEntryUrl = "/.farm/rsc-entries/entry.browser.tsx";
              (globalThis as any).__VITE_RSC_LOAD_SSR__ = async () =>
                loadFarmDevModule(
                  server,
                  (await resolveSsrDevEntry(server)) ?? "./.farm/rsc-entries/entry.ssr.tsx",
                );
              // When server actions are enabled, prepend an inline assignment so __viteRscCallServer
              // is always a function before any chunk runs (avoids "globalThis.__viteRscCallServer is not a function").
              const bootstrapPrefix = actionsEnabled
                ? `(function(){if(typeof globalThis.__viteRscCallServer!=='function'){globalThis.__viteRscCallServer=function(){return Promise.reject(new Error('Farm.js: server actions not ready'));}}})();\n`
                : "";
              (globalThis as any).__FARM_VITE_RSC_LOAD_BOOTSTRAP__ = async () =>
                bootstrapPrefix +
                `import("/@react-refresh").then(m=>{m.default.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;return import("/@vite/client");}).then(()=>import(${JSON.stringify(clientEntryUrl)}));`;

              const rscEntry = await loadRscDevEntry(server);
              if (!rscEntry?.default?.fetch)
                throw new Error("[Farm.js] Could not load RSC entry in rsc environment");

              const requestUrl = resolveDevRequestURL(req);
              isApiRequest ||= rscEntry.__farmHasAPIRoute?.(requestUrl.pathname) === true;
              const isAction = actionsEnabled && method === "POST" && !isApiRequest;
              if (isAction) {
                validateServerActionRequest(
                  new Request(requestUrl, {
                    method,
                    headers: createDevRequestHeaders(req.headers),
                  }),
                  entryContext.serverActions,
                  { trustProxy: entryContext.server?.trustProxy === true },
                );
              }
              let body: Buffer | undefined;
              if (method !== "GET" && method !== "HEAD") {
                body = await readNodeRequestBody(
                  req,
                  isAction ? entryContext.serverActions.bodySizeLimit : bodySizeLimit,
                );
              }
              const request = new Request(requestUrl, {
                method,
                headers: createDevRequestHeaders(req.headers),
                body:
                  body && body.length > 0
                    ? (body.buffer.slice(
                        body.byteOffset,
                        body.byteOffset + body.byteLength,
                      ) as ArrayBuffer)
                    : undefined,
              });

              const response = await rscEntry.default.fetch(request, {
                // The rebuilt Request has no socket; the default rate-limit key
                // needs the peer address, as the Nitro handler passes it.
                clientAddress: req.socket?.remoteAddress,
                configRewritten: isRscConfigRewritten(req),
              });

              await sendRscDevelopmentResponse(res, response);
              const duration = Date.now() - startTime;
              logResponse(method, pathname, response.status, duration);
              return;
            } catch (rscError: any) {
              const rejection =
                createFarmRequestBodyErrorResponse(rscError) ??
                createServerActionRequestErrorResponse(rscError);
              if (rejection && !res.headersSent && !res.writableEnded && !res.destroyed) {
                await sendRscDevelopmentResponse(res, rejection);
                return;
              }
              if (res.headersSent || res.writableEnded || res.destroyed) {
                console.error("[Farm.js] RSC dev response error:", rscError);
                if (!res.destroyed)
                  res.destroy(rscError instanceof Error ? rscError : new Error(String(rscError)));
                return;
              }
              // Show the failure. Rendering another page instead (the old legacy
              // SSR fallback) served the wrong page and hid the error.
              const duration = Date.now() - startTime;
              logResponse(method, pathname, 500, duration);
              console.error(`[Farm.js] RSC render failed for ${method} ${pathname}:`, rscError);
              res.statusCode = 500;
              if (isApiRequest) {
                res.setHeader("Content-Type", "application/json");
                res.setHeader("Cache-Control", "private, no-store");
                res.end(FARM_INTERNAL_SERVER_ERROR_BODY);
                return;
              }
              res.setHeader("Content-Type", "text/html; charset=utf-8");
              res.setHeader("Cache-Control", "no-store");
              res.end(createRscDevErrorDocument(rscError, method, pathname, server.config.root));
            }
          });
        };
      },
    },

    // ────────────────────────────────────────────────────────
    // RSC CORE TRANSFORMS PLUGIN (placeholder for any configResolved logic)
    // @vitejs/plugin-rsc is now injected in the config hook above so its
    // virtual modules (e.g. virtual:vite-rsc/client-references) run in all environments.
    // ────────────────────────────────────────────────────────
    {
      name: "@farm.js/plugin/rsc:core-loader",
      enforce: "pre",
    },

    // ────────────────────────────────────────────────────────
    // HMR PLUGIN
    // Sends HMR updates when server components, middleware, or API routes change
    // ────────────────────────────────────────────────────────
    {
      name: "@farm.js/plugin/rsc:hmr",

      handleHotUpdate({ file, server, modules }) {
        if (!rscEnabled) {
          return;
        }

        const srcDir = entryContext?.srcDir || "src";
        const fileName = file.split("/").pop() || "";

        // Handle middleware changes
        if (fileName.startsWith("middleware.")) {
          logInfo(`Middleware updated: ${fileName}`);
          // Full reload for middleware changes
          server.ws.send({ type: "full-reload", path: "*" });
          return [];
        }

        // Handle API route changes
        if (file.includes("/api/") && fileName.startsWith("route.")) {
          const shortPath = file.split("/api/")[1] || file;
          logInfo(`API route updated: ${shortPath}`);
          // Invalidate modules and reload
          for (const mod of modules) {
            server.moduleGraph.invalidateModule(mod);
          }
          return [];
        }

        // The browser follows on its own. `@vitejs/plugin-rsc` sends `rsc:update` once a changed
        // server module compiled, and the client entry then renders the page again in place, state
        // kept. A client component's module goes through Fast Refresh alone: rendering the page
        // again would give it a new reference, which React mounts as another component.
        if (file.includes(srcDir) && (file.endsWith(".tsx") || file.endsWith(".jsx"))) {
          const isRouteFile = fileName.startsWith("page.") || fileName.startsWith("layout.");
          const shortPath = file.split(`/${srcDir}/`)[1] || file;
          logInfo(isRouteFile ? `Updated: ${shortPath}` : `HMR update: ${fileName}`);
        }

        return modules;
      },
    },
    {
      // Before `@vitejs/plugin-rsc`, which compiles every module of an edited file and drops the
      // update when one fails.
      name: "@farm.js/plugin/rsc:hmr-watched-files",

      hotUpdate: {
        order: "pre",
        handler({ modules }) {
          if (!rscEnabled || this.environment.name !== "rsc") return;
          const loaded = modules.filter((mod) => !isWatchedFileModule(mod));
          if (loaded.length < modules.length) return loaded;
        },
      },
    },
    {
      // Vite tells the browser only about modules it loaded, and `@vitejs/plugin-rsc` only about
      // server modules. A client component that failed on the server is neither, so the client
      // entry and the error page also hear of every edit to a module the server runs, once it
      // compiled.
      name: "@farm.js/plugin/rsc:hmr-edits",

      hotUpdate: {
        order: "post",
        handler({ file, modules, server }) {
          if (!rscEnabled || this.environment.name !== "rsc") return;
          const { client, ssr } = server.environments;
          if (modules.length > 0 || ssr?.moduleGraph.getModulesByFile(file)?.size) {
            client.hot.send(RSC_EDIT_EVENT);
          }
        },
      },
    },
  ];
}
