import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { DocsConfig } from "@farming-labs/docs";
import type { FarmLayoutFonts } from "../font";
import type { FarmMCPServerRegistration } from "../mcp-catalog";
import { findFarmPublicFavicon } from "../public-favicon";
import type { FarmRendererServerModule } from "../renderer";
import { getFarmDocsAdapterConfigModule } from "./adapter-client";
import {
  getFarmDocsAdapterRenderer,
  getFarmDocsAdapterUIModule,
  hasFarmDocsRuntimeAdapter,
} from "./adapter-descriptor";
import {
  discoverFarmDocsPages,
  getFarmDocsMarkdownPath,
  getFarmDocsRoots,
  resolveFarmDocsContentDir,
} from "./handler";
import type { FarmDocsCompiledManifest } from "./precompiled-runtime";
import type { FarmDocsResolvedConfig } from "./types";

export { hasFarmDocsRuntimeAdapter };

interface FarmDocsAdapterRuntimeHandlerOptions {
  rootDir: string;
  clientEntry: string;
  stylesheets: string[];
  resolveLayoutFonts?: (
    pathname: string,
  ) => FarmLayoutFonts | undefined | Promise<FarmLayoutFonts | undefined>;
  /** Loads the adapter's UI module through the app's module pipeline, as the browser loads it. */
  loadUIModule?: () => Promise<any>;
  /**
   * @deprecated The same loader as `loadUIModule`, passed only for an adapter with a React UI.
   * Adapters written before `loadUIModule` read it.
   */
  loadReactModule?: () => Promise<any>;
  /**
   * Loads the app renderer's server module, for a UI that builds its pages with it. Its
   * `generateHydrationScript()`, when the renderer has one, belongs in the page's head.
   */
  loadRenderer?: () => Promise<
    Pick<
      FarmRendererServerModule,
      "name" | "createElement" | "Fragment" | "renderToString" | "generateHydrationScript"
    >
  >;
  registerMCPServer?: (server: FarmMCPServerRegistration) => () => void;
  /**
   * Builds a complete HTML page's response. The production server passes it: a response built
   * with it keeps its HTML string, so Farm scans and writes the page without reading and
   * re-encoding its body. Adapters fall back to `new Response(html, init)` without it.
   */
  createHtmlResponse?: (html: string, init: ResponseInit) => Response;
  /**
   * Whether a path guard covers a pathname. Passed only to an adapter that declares the
   * `guarded-pages` capability, which keeps such pages off its anonymous surfaces.
   */
  isPathGuarded?: (pathname: string) => boolean;
}

interface FarmDocsAdapterServerModule {
  createFarmDocsRuntimeHandler?: (
    config: Record<string, unknown>,
    options: FarmDocsAdapterRuntimeHandlerOptions,
  ) => (request: Request) => Promise<Response | null>;
  /** One handler for several docs roots; the first config is the main root. */
  createFarmDocsMultiRuntimeHandler?: (
    configs: Record<string, unknown>[],
    options: FarmDocsAdapterRuntimeHandlerOptions,
  ) => (request: Request) => Promise<Response | null>;
  /**
   * The page paths the runtime renders as HTML, for a build that prerenders them. Older
   * adapters do not export it, and their pages keep rendering on request.
   */
  listFarmDocsPages?: (
    config: Record<string, unknown>,
    options: { rootDir: string },
  ) => readonly string[] | Promise<readonly string[]>;
  /**
   * The URL of a page's client-navigation data. A build that prerenders the page writes this
   * file beside it, so navigating to the page downloads its data instead of its whole HTML.
   * Older adapters do not export it, and navigation keeps fetching the page.
   */
  getFarmDocsPageDataPath?: (pathname: string) => string;
  /**
   * Every path the runtime answers, for a build that serves a static 404 page to the rest
   * (`experimental.staticNotFound`). Older adapters do not export it, and every path keeps
   * reaching the server.
   */
  listFarmDocsRoutes?: (
    config: Record<string, unknown>,
    options: { rootDir: string },
  ) => FarmDocsAdapterRoutes | Promise<FarmDocsAdapterRoutes>;
}

/** The paths a docs adapter's runtime answers, as its `listFarmDocsRoutes` returns them. */
export interface FarmDocsAdapterRoutes {
  /** Exact paths, such as `/llms.txt`. */
  paths?: readonly string[];
  /** Paths answered along with every path below them, such as the docs entry or `/mcp`. */
  prefixes?: readonly string[];
}

interface FarmDocsAdapterEdgeCompilerModule {
  compileFarmDocsEdgeManifest?: (
    config: Record<string, unknown>,
    options: {
      rootDir: string;
      clientEntry: string;
      stylesheets: string[];
    },
  ) => FarmDocsCompiledManifest | Promise<FarmDocsCompiledManifest>;
}

export interface FarmDocsAdapterHandlerOptions {
  root: string;
  srcDir?: string;
  /** The app's `publicDir`, where docs pages find the favicon they link. */
  publicDir?: string;
  clientEntry: string;
  fontStylesheetHref?: string;
  globalStylesheetHref?: string;
  resolveLayoutFonts?: (
    pathname: string,
  ) => FarmLayoutFonts | undefined | Promise<FarmLayoutFonts | undefined>;
  loadModule: (specifier: string) => Promise<any>;
  /** The app renderer's server module (`renderer.server`), loaded with `loadModule`. */
  rendererServer?: string;
  /**
   * Lists the adapter's MCP endpoint in the app's AI catalog. The adapter knows its
   * route, name, and version; older adapters ignore it and older hosts do not pass it.
   */
  registerMCPServer?: (server: FarmMCPServerRegistration) => () => void;
  /** The app's path guards; a guarded docs page refuses the adapter. */
  isPathGuarded?: (pathname: string) => boolean;
}

export interface FarmDocsAdapterEdgeCompileOptions {
  root: string;
  srcDir?: string;
  publicDir?: string;
  clientEntry: string;
  fontStylesheetHref?: string;
  globalStylesheetHref?: string;
}

/**
 * Whether the docs adapter keeps pages a path guard covers off the surfaces that answer without
 * running the guard (its `guarded-pages` capability), given Farm's `isPathGuarded`.
 */
export function farmDocsAdapterServesGuardedPages(
  docs: FarmDocsResolvedConfig | undefined,
): boolean {
  return Boolean(
    hasFarmDocsRuntimeAdapter(docs) && docs.adapter.capabilities?.includes("guarded-pages"),
  );
}

/**
 * The adapter answers pages, Markdown, llms-full.txt, search, and MCP from its own index,
 * which never runs the app's guards, so a docs page behind a path guard would reach anyone.
 * Refuse that pairing instead of serving it, unless the adapter declares `guarded-pages`: it
 * then takes `isPathGuarded` and leaves those pages out. An edge target serves the adapter's
 * build-time snapshot, where no guard check runs, so it always refuses.
 */
export function assertFarmDocsAdapterServesNoGuardedPages(
  docs: FarmDocsResolvedConfig | undefined,
  options: { root: string; srcDir?: string },
  isPathGuarded: ((pathname: string) => boolean) | undefined,
  runtime: "node" | "edge" = "node",
): void {
  if (!isPathGuarded || !hasFarmDocsRuntimeAdapter(docs)) return;
  const servesGuardedPages = farmDocsAdapterServesGuardedPages(docs);
  if (servesGuardedPages && runtime !== "edge") return;
  const guarded = getFarmDocsRoots(docs)
    .flatMap((root) => discoverFarmDocsPages(resolveFarmDocsContentDir(root, options), root))
    .filter((page) => isPathGuarded(page.href) || isPathGuarded(getFarmDocsMarkdownPath(page.href)))
    .map((page) => page.href);
  if (guarded.length === 0) return;
  if (servesGuardedPages) {
    throw new Error(
      `Docs pages behind a path guard (${guarded.join(", ")}) would be public on an edge target: ` +
        `the docs adapter ${JSON.stringify(docs.adapter.id)} serves a build-time snapshot of their ` +
        "content in llms-full.txt, search, Markdown, and MCP, where no guard runs. Deploy to a " +
        "Node or serverless target, or move those pages out of the docs content directory.",
    );
  }
  throw new Error(
    `Docs pages behind a path guard (${guarded.join(", ")}) would be public: the docs adapter ` +
      `${JSON.stringify(docs.adapter.id)} serves their content in llms-full.txt, search, ` +
      "Markdown, and MCP without running the app's guards. Upgrade the adapter to a release " +
      "that keeps guarded pages off those surfaces (@farming-labs/farmjs declares it as the " +
      "`guarded-pages` capability), move those pages out of the docs content directory, or set " +
      "docs.adapter = false to use Farm's built-in docs runtime, which keeps guarded pages off " +
      "anonymous surfaces.",
  );
}

/**
 * The docs config module, loaded through the app's module pipeline as the browser loads it,
 * so client components it imports render the same on both sides. Production imports it
 * into the server bundle the same way.
 */
async function loadFarmDocsConfigModule(
  docs: FarmDocsResolvedConfig,
  loadModule: FarmDocsAdapterHandlerOptions["loadModule"],
): Promise<Partial<DocsConfig> | undefined> {
  const configModule = getFarmDocsAdapterConfigModule(docs);
  if (!configModule) return undefined;
  const loaded = (await loadModule(configModule)) as { default?: unknown } | undefined;
  const config = loaded?.default ?? loaded;
  return config && typeof config === "object" ? (config as Partial<DocsConfig>) : undefined;
}

/**
 * The docs config module's config for the docs root at `entry`: the module's own fields, with
 * the root of that entry from its `roots` over them. The development and production servers
 * both read the module through it.
 *
 * @internal
 */
export function getFarmDocsConfigModuleRoot(
  moduleConfig: object,
  entry: string,
): Record<string, unknown> {
  const { roots, ...shared } = moduleConfig as Record<string, unknown>;
  const route = entry.replace(/^\/+|\/+$/g, "");
  const own = Array.isArray(roots)
    ? roots.find(
        (root): root is Record<string, unknown> =>
          Boolean(root) &&
          typeof root === "object" &&
          typeof root.entry === "string" &&
          root.entry.replace(/^\/+|\/+$/g, "") === route,
      )
    : undefined;
  return own ? { ...shared, ...own } : shared;
}

/**
 * Marks the runtime config Farm hands a docs adapter with the docs config module's values for
 * that root: the values the browser gets by importing the module. A config value that is still
 * the very value under the same key here came from the module unchanged, so a page can leave it
 * out of its inline config and name it in `configFromModule` instead; Farm's client runtime fills
 * it in from the module. A symbol key survives object spread and never reaches JSON.
 *
 * Shared with adapters as `Symbol.for("farm.docs.configModuleValues")`.
 */
export const FARM_DOCS_CONFIG_MODULE_VALUES = Symbol.for("farm.docs.configModuleValues");

/**
 * A docs root's config from the docs config module: the module's root with farm.config's
 * overrides over it, marked with the module's own values. The development handler and the
 * generated production server both build it here.
 *
 * @internal
 */
export function getFarmDocsConfigModuleRuntimeConfig(
  moduleConfig: object,
  entry: string,
  configOverrides: object | undefined,
): Record<string | symbol, unknown> {
  const moduleRoot = getFarmDocsConfigModuleRoot(moduleConfig, entry);
  return { ...moduleRoot, ...configOverrides, [FARM_DOCS_CONFIG_MODULE_VALUES]: moduleRoot };
}

function createFarmDocsAdapterRuntimeConfig(
  docs: FarmDocsResolvedConfig,
  options: { root: string; srcDir?: string; publicDir?: string },
  moduleConfig?: Partial<DocsConfig>,
): Record<string | symbol, unknown> {
  const favicon = findFarmPublicFavicon(options.root, options);
  return {
    // The adapter draws the whole page, outside the app's layouts and their icons. A `favicon`
    // the docs config sets replaces the app's.
    ...(favicon ? { favicon } : {}),
    ...(moduleConfig
      ? getFarmDocsConfigModuleRuntimeConfig(moduleConfig, docs.entry, docs.configOverrides)
      : (docs.runtimeConfig ?? docs.config)),
    entry: docs.config.entry || docs.entry.replace(/^\/+|\/+$/g, "") || "docs",
    docsPath: docs.entry,
    contentDir: resolveFarmDocsContentDir(docs, options),
  };
}

function getFarmDocsAdapterStylesheets(options: {
  fontStylesheetHref?: string;
  globalStylesheetHref?: string;
}): string[] {
  return [options.fontStylesheetHref, options.globalStylesheetHref].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

export async function compileFarmDocsAdapterEdgeManifest(
  docs: FarmDocsResolvedConfig,
  options: FarmDocsAdapterEdgeCompileOptions,
): Promise<FarmDocsCompiledManifest> {
  if (!hasFarmDocsRuntimeAdapter(docs)) {
    throw new Error("Farm docs adapter requires `server` and `ui` entries.");
  }
  if (docs.roots?.length) {
    throw new Error(
      "Several docs roots are not supported on edge deployments yet; they need a Node.js " +
        "deployment target.",
    );
  }
  const compilerEntry = docs.adapter.edgeCompiler;
  if (!compilerEntry) {
    throw new Error(
      `Farm docs adapter ${JSON.stringify(docs.adapter.id)} does not declare the edge compiler required for this deployment.`,
    );
  }

  const requireFromApp = createRequire(path.join(options.root, "package.json"));
  let compilerPath: string;
  try {
    compilerPath = requireFromApp.resolve(compilerEntry);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Farm docs adapter ${JSON.stringify(docs.adapter.id)} edge compiler ${JSON.stringify(compilerEntry)} could not be resolved from the application: ${message}`,
    );
  }

  const compilerModule = (await import(
    /* @vite-ignore */ pathToFileURL(compilerPath).href
  )) as FarmDocsAdapterEdgeCompilerModule;
  if (typeof compilerModule.compileFarmDocsEdgeManifest !== "function") {
    throw new Error(
      `Farm docs adapter ${JSON.stringify(docs.adapter.id)} does not export compileFarmDocsEdgeManifest from ${JSON.stringify(compilerEntry)}.`,
    );
  }

  const manifest = await compilerModule.compileFarmDocsEdgeManifest(
    createFarmDocsAdapterRuntimeConfig(docs, options),
    {
      rootDir: options.root,
      clientEntry: options.clientEntry,
      stylesheets: getFarmDocsAdapterStylesheets(options),
    },
  );
  if (
    !manifest ||
    manifest.protocol !== 1 ||
    !manifest.routes ||
    typeof manifest.routes !== "object" ||
    !manifest.api ||
    typeof manifest.api !== "object"
  ) {
    throw new Error(
      `Farm docs adapter ${JSON.stringify(docs.adapter.id)} returned an invalid edge manifest.`,
    );
  }
  return manifest;
}

/**
 * The docs page paths the adapter renders, read from its server entry during the build, or
 * null when the adapter does not list them.
 */
export async function listFarmDocsAdapterPages(
  docs: FarmDocsResolvedConfig,
  options: { root: string; srcDir?: string },
): Promise<string[] | null> {
  if (!hasFarmDocsRuntimeAdapter(docs)) return null;
  const requireFromApp = createRequire(path.join(options.root, "package.json"));
  const serverModule = (await import(
    /* @vite-ignore */ pathToFileURL(requireFromApp.resolve(docs.adapter.server)).href
  )) as FarmDocsAdapterServerModule;
  if (typeof serverModule.listFarmDocsPages !== "function") return null;

  const listPages = serverModule.listFarmDocsPages;
  const pages = (
    await Promise.all(
      getFarmDocsRoots(docs).map((root) =>
        listPages(createFarmDocsAdapterRuntimeConfig(root, options), { rootDir: options.root }),
      ),
    )
  ).flat();
  if (
    !Array.isArray(pages) ||
    pages.some((page) => typeof page !== "string" || !page.startsWith("/"))
  ) {
    throw new Error(
      `Farm docs adapter ${JSON.stringify(docs.adapter.id)} listed docs pages that are not absolute paths.`,
    );
  }
  return [...new Set(pages)];
}

/**
 * Maps a docs page path to the URL of its client-navigation data, read from the adapter's server
 * entry during the build, or null when the adapter has no such URL.
 */
export async function loadFarmDocsAdapterPageDataPath(
  docs: FarmDocsResolvedConfig,
  options: { root: string },
): Promise<((pathname: string) => string) | null> {
  if (!hasFarmDocsRuntimeAdapter(docs)) return null;
  const requireFromApp = createRequire(path.join(options.root, "package.json"));
  const serverModule = (await import(
    /* @vite-ignore */ pathToFileURL(requireFromApp.resolve(docs.adapter.server)).href
  )) as FarmDocsAdapterServerModule;
  const getDataPath = serverModule.getFarmDocsPageDataPath;
  if (typeof getDataPath !== "function") return null;
  return (pathname) => {
    const dataPath = getDataPath(pathname);
    if (typeof dataPath !== "string" || !dataPath.startsWith("/")) {
      throw new Error(
        `Farm docs adapter ${JSON.stringify(docs.adapter.id)} gave the page ${JSON.stringify(pathname)} a data path that is not absolute.`,
      );
    }
    return dataPath;
  };
}

/**
 * Every path the docs adapter's runtime answers, read from its server entry during the build, or
 * null when the adapter does not list them. Throws when the list is not absolute paths.
 */
export async function listFarmDocsAdapterRoutes(
  docs: FarmDocsResolvedConfig,
  options: { root: string; srcDir?: string },
): Promise<{ paths: string[]; prefixes: string[] } | null> {
  if (!hasFarmDocsRuntimeAdapter(docs)) return null;
  const requireFromApp = createRequire(path.join(options.root, "package.json"));
  const serverModule = (await import(
    /* @vite-ignore */ pathToFileURL(requireFromApp.resolve(docs.adapter.server)).href
  )) as FarmDocsAdapterServerModule;
  if (typeof serverModule.listFarmDocsRoutes !== "function") return null;

  const listRoutes = serverModule.listFarmDocsRoutes;
  const lists = await Promise.all(
    getFarmDocsRoots(docs).map((root) =>
      listRoutes(createFarmDocsAdapterRuntimeConfig(root, options), { rootDir: options.root }),
    ),
  );
  const paths = new Set<string>();
  const prefixes = new Set<string>();
  for (const list of lists) {
    for (const [values, target] of [
      [list?.paths ?? [], paths],
      [list?.prefixes ?? [], prefixes],
    ] as const) {
      if (
        !list ||
        typeof list !== "object" ||
        !Array.isArray(values) ||
        values.some((value) => typeof value !== "string" || !value.startsWith("/"))
      ) {
        throw new Error(
          `Farm docs adapter ${JSON.stringify(docs.adapter.id)} listed routes that are not absolute paths.`,
        );
      }
      for (const value of values) target.add(value);
    }
  }
  return { paths: [...paths], prefixes: [...prefixes] };
}

/**
 * The paths of the docs pages the renderer serving them publishes: the adapter's list when the
 * adapter owns the docs runtime, else every page Farm's built-in renderer discovers. Empty when
 * the adapter does not list its pages. Farm Infra analytics reports these pages by their path.
 *
 * @internal
 */
export async function listFarmDocsPagePaths(
  docs: FarmDocsResolvedConfig,
  options: { root: string; srcDir?: string; adapter: boolean },
): Promise<string[]> {
  if (options.adapter) return (await listFarmDocsAdapterPages(docs, options)) ?? [];
  return getFarmDocsRoots(docs).flatMap((root) =>
    discoverFarmDocsPages(resolveFarmDocsContentDir(root, options), root).map(({ href }) => href),
  );
}

/**
 * Load a documentation runtime through the versioned adapter descriptor.
 *
 * Core deliberately knows nothing about the adapter's DOM or theme. It only
 * supplies host assets, Vite's module loader, and a way to list the adapter's MCP
 * endpoint in the AI catalog; the adapter returns the final Web Request handler.
 */
export async function createFarmDocsAdapterHandler(
  docs: FarmDocsResolvedConfig,
  options: FarmDocsAdapterHandlerOptions,
): Promise<(request: Request) => Promise<Response | null>> {
  if (!hasFarmDocsRuntimeAdapter(docs)) {
    throw new Error("Farm docs adapter requires `server` and `ui` entries.");
  }
  assertFarmDocsAdapterServesNoGuardedPages(docs, options, options.isPathGuarded);

  const serverModule = (await options.loadModule(
    docs.adapter.server,
  )) as FarmDocsAdapterServerModule;
  const multiRoot = Boolean(docs.roots?.length);
  const handlerExport = multiRoot
    ? "createFarmDocsMultiRuntimeHandler"
    : "createFarmDocsRuntimeHandler";
  if (typeof serverModule[handlerExport] !== "function") {
    const adapterId = JSON.stringify(docs.adapter.id);
    const serverEntry = JSON.stringify(docs.adapter.server);
    throw new Error(
      `Farm docs adapter ${adapterId} does not export ${handlerExport} from ${serverEntry}. ` +
        (multiRoot
          ? "Upgrade the adapter to a release that serves several docs roots, or remove the roots."
          : "Upgrade the adapter to a runtime-enabled release."),
    );
  }

  const moduleConfig = await loadFarmDocsConfigModule(docs, options.loadModule);
  const uiModule = getFarmDocsAdapterUIModule(docs.adapter)!;
  const loadUIModule = () => options.loadModule(uiModule);
  const handlerOptions: FarmDocsAdapterRuntimeHandlerOptions = {
    rootDir: options.root,
    clientEntry: options.clientEntry,
    stylesheets: getFarmDocsAdapterStylesheets(options),
    resolveLayoutFonts: options.resolveLayoutFonts,
    loadUIModule,
    ...(getFarmDocsAdapterRenderer(docs.adapter) === "react"
      ? { loadReactModule: loadUIModule }
      : {}),
    ...(options.rendererServer
      ? { loadRenderer: () => options.loadModule(options.rendererServer!) }
      : {}),
    ...(options.registerMCPServer ? { registerMCPServer: options.registerMCPServer } : {}),
    ...(options.isPathGuarded && farmDocsAdapterServesGuardedPages(docs)
      ? { isPathGuarded: options.isPathGuarded }
      : {}),
  };

  if (multiRoot) {
    return serverModule.createFarmDocsMultiRuntimeHandler!(
      getFarmDocsRoots(docs).map((root) =>
        createFarmDocsAdapterRuntimeConfig(root, options, moduleConfig),
      ),
      handlerOptions,
    );
  }
  return serverModule.createFarmDocsRuntimeHandler!(
    createFarmDocsAdapterRuntimeConfig(docs, options, moduleConfig),
    handlerOptions,
  );
}
