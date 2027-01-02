import { compileFarmDevModule, loadFarmDevModule } from "../dev-module";
import { loadMergePluginAPIRoutes, type PluginAPIDispatch } from "./merge-routes";
import type { FarmPlugin } from "../plugin";
import * as fs from "fs";
import * as path from "path";
import type { ViteDevServer } from "vite";
import { explainMissingOptionalPeer } from "../optional-peer";
import { logger } from "../utils";
import { toFileModuleUrl } from "../utils/file-module";
import type { ProgrammaticApiRoute } from "../routes";
import { createProgrammaticRouteModuleId, parseProgrammaticRouteModuleId } from "../routes-shared";
import { findProgrammaticRouteFilesInDir } from "../routes.server";
import {
  getFarmRouteRuntimeConfig,
  normalizeFarmRouteRuntimeConfig,
  type FarmRouteRuntimeConfig,
} from "../route-runtime";
import { _runWithFarmI18nRequest, type FarmI18nRuntime } from "../i18n/server";
import {
  API_ROUTE_METHODS,
  createFarmInternalServerErrorResponse,
  createStaticAPIRouteMatcherAtBasePath,
  getAllowedAPIRouteMethods,
  invokeAPIRouteEndpoint,
  registerAPIRouteShape,
  type APIRouteShapeSource,
  resolveAPIRouteEndpoint,
  type APIRouteMatch,
} from "./runtime";
import { hasPolyroutePlugin, isFarmAPIRouteFileName } from "./route-files";
import { resolveRouteOpenAPIConfig } from "../openapi/route-config";
import type { RouteOpenAPIConfig } from "../openapi/types";
import { AmbiguousRouteError, NonTerminalCatchAllRouteError } from "../routing/specificity";
import {
  readFarmDirectoryEntries,
  withFarmSourceSnapshotOf,
  type FarmSourceSnapshotStore,
} from "../utils/source-snapshot";

export interface APIRoute extends FarmRouteRuntimeConfig {
  pluginMethods?: string[];
  path: string;
  filePath: string;
  methods: string[];
  endpoints: Record<string, any>;
  /** A route file's `openapi` export, under each method that file defines. */
  openapi?: Record<string, RouteOpenAPIConfig>;
}

/** The module export that handles one method of a route. */
export interface APIRouteEndpointSource {
  method: string;
  filePath: string;
  exportName: string;
}

export interface APIRouteManagerOptions {
  plugins?: readonly FarmPlugin[];
  throwOnLoadError?: boolean;
  i18n?: FarmI18nRuntime;
  bodySizeLimit?: number;
  /** Same-origin path where canonical `/api` routes are served. */
  basePath?: string;
  /** Runs a plugin's call to an app endpoint through the app's request pipeline. */
  dispatch?: PluginAPIDispatch;
  /** Whether Vite loaded the Polyroute plugin (avoids probing a lazy build server). */
  polyroute?: boolean;
  /** @internal Shared build snapshot to reuse cached directory listings. */
  sourceSnapshot?: FarmSourceSnapshotStore;
}

export interface APIRouteHandlerOptions {
  /** Let a framework request boundary report the original endpoint error. */
  throwOnError?: boolean;
}

export class APIRouteConflictError extends Error {
  constructor(routePath: string, method: string, existingFile: string, conflictingFile: string) {
    super(
      `Duplicate API route for ${method.toUpperCase()} ${routePath}: ${existingFile} conflicts with ${conflictingFile}`,
    );
    this.name = "APIRouteConflictError";
  }
}

export { API_ROUTE_METHODS };

class VersionedAPIRouteMap extends Map<string, APIRoute> {
  version = 0;

  override set(key: string, value: APIRoute): this {
    this.version++;
    return super.set(key, value);
  }

  override delete(key: string): boolean {
    const deleted = super.delete(key);
    if (deleted) this.version++;
    return deleted;
  }

  override clear(): void {
    if (this.size > 0) this.version++;
    super.clear();
  }
}

/** How many route files past the one that runs Vite compiles at once. */
const COMPILE_AHEAD = 8;

export class APIRouteManager {
  private plugins: readonly FarmPlugin[];
  private routes: VersionedAPIRouteMap = new VersionedAPIRouteMap();
  private cachedRouteMatcher: {
    routes: VersionedAPIRouteMap;
    version: number;
    match: (pathname: string) => APIRouteMatch<APIRoute> | null;
  } | null = null;
  private endpointSources: Map<
    string,
    Map<string, { appDir: string; filePath: string; exportName: string }>
  > = new Map();
  private routeShapes = new Map<string, APIRouteShapeSource<string>>();
  private viteServer?: ViteDevServer;
  private appDirs: string[];
  private throwOnLoadError: boolean;
  private i18n?: FarmI18nRuntime;
  private bodySizeLimit?: number;
  private basePath?: string;
  private dispatch?: PluginAPIDispatch;
  private polyroute?: boolean;
  private sourceSnapshot?: FarmSourceSnapshotStore;
  private discovery: Promise<void> = Promise.resolve();

  constructor(
    appDir: string | readonly string[],
    viteServer?: ViteDevServer,
    options: APIRouteManagerOptions = {},
  ) {
    this.appDirs = Array.isArray(appDir) ? [...appDir] : [appDir as string];
    this.viteServer = viteServer;
    this.plugins = options.plugins ?? [];
    this.throwOnLoadError = options.throwOnLoadError === true;
    this.i18n = options.i18n;
    this.bodySizeLimit = options.bodySizeLimit;
    this.basePath = options.basePath;
    this.dispatch = options.dispatch;
    this.polyroute = options.polyroute;
    this.sourceSnapshot = options.sourceSnapshot;
  }

  /** Files that supply the current app handlers, optionally for one canonical route path. */
  getSourceFiles(routePath?: string): Set<string> {
    const files = new Set<string>();
    const routes =
      routePath === undefined
        ? this.endpointSources.values()
        : [this.endpointSources.get(routePath)];
    for (const sources of routes) {
      if (!sources) continue;
      // A routes file's handler is recorded under its module id, `routes.tsx?farm-route=…`.
      for (const { filePath } of sources.values()) {
        files.add(parseProgrammaticRouteModuleId(filePath)?.filePath ?? filePath);
      }
    }
    return files;
  }

  /** Where the handlers of a route come from: layers and routes files can each add methods. */
  getEndpointSources(routePath: string): APIRouteEndpointSource[] {
    return Array.from(
      this.endpointSources.get(routePath) ?? [],
      ([method, { filePath, exportName }]) => ({ method, filePath, exportName }),
    );
  }

  /**
   * Discover route.ts files in /app/api and explicit endpoints in root routes.ts.
   *
   * Requests keep matching the current routes until discovery finishes, and a failed discovery
   * keeps them: discovery awaits each route module, and a dev server runs it again for each route
   * file a watcher reports. Discoveries run one at a time, so an older scan never replaces a newer
   * one.
   */
  discoverRoutes(): Promise<void> {
    const discovery = this.discovery
      .catch(() => {})
      .then(async () => {
        const next = new APIRouteManager(this.appDirs, this.viteServer, {
          plugins: this.plugins,
          throwOnLoadError: this.throwOnLoadError,
          i18n: this.i18n,
          bodySizeLimit: this.bodySizeLimit,
          basePath: this.basePath,
          dispatch: this.dispatch,
          polyroute: this.polyroute,
          sourceSnapshot: this.sourceSnapshot,
        });
        await next.discoverInto();
        this.routes = next.routes;
        this.cachedRouteMatcher = null;
        this.endpointSources = next.endpointSources;
        this.routeShapes = next.routeShapes;
      });
    this.discovery = discovery;
    return discovery;
  }

  /** Fill this manager's empty route tables. Only a fresh manager made by discoverRoutes runs it. */
  private async discoverInto(): Promise<void> {
    for (const appDir of this.appDirs) {
      const apiDir = path.join(appDir, "api");
      const routeFiles = this.sourceSnapshot
        ? withFarmSourceSnapshotOf(this.sourceSnapshot, () => this.findRouteFiles(apiDir))
        : this.findRouteFiles(apiDir);

      let next = 1;
      for (const [index, filePath] of routeFiles.entries()) {
        await this.loadRoute(filePath, appDir);
        // Routes run one at a time, in order, while Vite compiles the ones that follow.
        while (this.viteServer && next < routeFiles.length && next <= index + COMPILE_AHEAD) {
          void compileFarmDevModule(this.viteServer, routeFiles[next++]!);
        }
      }

      await this.loadRootRoutes(appDir);
      await this.loadProgrammaticApiRoutes(appDir);
    }
    const mergePluginAPIRoutes = await loadMergePluginAPIRoutes(this.plugins);
    this.routes = new VersionedAPIRouteMap(
      mergePluginAPIRoutes([...this.routes.values()], this.plugins, undefined, {
        bodySizeLimit: this.bodySizeLimit,
        dispatch: this.dispatch,
      }).map((route) => [route.path, route]),
    );

    if (process.env.FARM_VERBOSE) {
      logger.success(`Discovered ${this.routes.size} API routes`);
      for (const [routePath, route] of this.routes) {
        logger.info(`  ${route.methods.join(", ")} ${routePath}`);
      }
    }
  }

  /**
   * Recursively find all route.ts files
   */
  private findRouteFiles(
    dir: string,
    polyroute = this.polyroute ?? hasPolyroutePlugin(this.viteServer?.config?.plugins),
  ): string[] {
    const files: string[] = [];
    const entries = readFarmDirectoryEntries(dir);
    if (!entries) {
      return files;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        files.push(...this.findRouteFiles(fullPath, polyroute));
      } else if (isFarmAPIRouteFileName(entry.name, polyroute)) {
        files.push(fullPath);
      }
    }

    return files;
  }

  /**
   * Load a route.ts file and extract HTTP method exports
   */
  private async loadRoute(filePath: string, appDir: string): Promise<void> {
    try {
      // Convert file path to API route path
      // /app/api/auth/login/route.ts -> /api/auth/login
      const apiDir = path.join(appDir, "api");
      const relativePath = path.relative(apiDir, path.dirname(filePath));
      const routePath = "/api/" + (relativePath === "." ? "" : relativePath.replace(/\\/g, "/"));

      const routeModule = await this.loadModule(filePath);

      const endpoints: Record<string, any> = {};
      const availableMethods: string[] = [];

      for (const method of API_ROUTE_METHODS) {
        if (routeModule[method]) {
          endpoints[method] = routeModule[method];
          availableMethods.push(method);
        }
      }

      if (availableMethods.length > 0) {
        const existingSources = this.endpointSources.get(routePath);
        if (existingSources) {
          for (const method of availableMethods) {
            const existingSource = existingSources.get(method);
            if (existingSource?.appDir === appDir) {
              throw new APIRouteConflictError(routePath, method, existingSource.filePath, filePath);
            }
          }
        }
        const runtimeConfig = normalizeFarmRouteRuntimeConfig(
          getFarmRouteRuntimeConfig(routeModule),
          `API route "${routePath}"`,
        );
        const routeOpenAPI = resolveRouteOpenAPIConfig(
          routeModule.openapi,
          `API route "${routePath}"`,
        );
        this.registerRouteShape(routePath, filePath, appDir);
        const existingRoute = this.routes.get(routePath);
        const mergedMethods = existingRoute ? [...existingRoute.methods] : [];
        // A project file that overrides a layer's method also replaces its OpenAPI options.
        const openapi = { ...existingRoute?.openapi };
        for (const method of availableMethods) {
          if (!mergedMethods.includes(method)) mergedMethods.push(method);
          if (routeOpenAPI) openapi[method] = routeOpenAPI;
          else delete openapi[method];
        }
        this.routes.set(routePath, {
          ...existingRoute,
          path: routePath,
          filePath,
          methods: mergedMethods,
          endpoints: { ...existingRoute?.endpoints, ...endpoints },
          openapi: Object.keys(openapi).length > 0 ? openapi : undefined,
          ...runtimeConfig,
        });
        const nextSources = new Map(existingSources);
        for (const method of availableMethods) {
          nextSources.set(method, { appDir, filePath, exportName: method });
        }
        this.endpointSources.set(routePath, nextSources);
      }
    } catch (error) {
      this.handleLoadError(`Error loading route ${filePath}`, error);
    }
  }

  /**
   * Load explicit-path endpoints from src/routes.ts-style files.
   */
  private async loadRootRoutes(appDir: string): Promise<void> {
    const routesFile = this.findRootRoutesFile(appDir);
    if (!routesFile) {
      return;
    }

    try {
      const routesModule = await this.loadModule(routesFile);

      for (const [exportName, exportValue] of Object.entries(routesModule)) {
        const endpoint = exportValue as any;
        if (!endpoint?.__path) {
          continue;
        }

        const method = String(endpoint.__method || "GET").toUpperCase();
        this.registerRouteShape(endpoint.__path, routesFile, appDir);
        this.addEndpoint(endpoint.__path, routesFile, method, endpoint, appDir, exportName);
      }
    } catch (error) {
      this.handleLoadError(`Error loading root API routes ${routesFile}`, error);
    }
  }

  private async loadProgrammaticApiRoutes(appDir: string): Promise<void> {
    const candidateRoots = [path.dirname(appDir), appDir];
    const routeFiles = Array.from(
      new Set(candidateRoots.flatMap((srcRoot) => findProgrammaticRouteFilesInDir(srcRoot))),
    );
    if (routeFiles.length === 0) return;

    const { getProgrammaticRouteManifest } = await import("../routes");

    for (const routeFile of routeFiles) {
      try {
        const routesModule = await this.loadModule(routeFile);
        const manifest = getProgrammaticRouteManifest(routesModule);
        if (!manifest) continue;

        for (const definition of manifest.routes) {
          if (definition.kind !== "api") continue;
          if (!Object.values(definition.methods).some(Boolean)) continue;
          this.addProgrammaticApiRoute(routeFile, definition, appDir);
        }
      } catch (error) {
        this.handleLoadError(`Error loading programmatic API routes ${routeFile}`, error);
      }
    }
  }

  private handleLoadError(message: string, loadError: unknown): void {
    const error = explainMissingOptionalPeer(loadError, message.replace(/^Error loading /, ""));
    logger.error(`${message}: ${error}`);
    if (
      this.throwOnLoadError ||
      error instanceof APIRouteConflictError ||
      error instanceof AmbiguousRouteError ||
      error instanceof NonTerminalCatchAllRouteError
    ) {
      throw error;
    }
  }

  private findRootRoutesFile(appDir: string): string | null {
    const routeNames = ["routes.ts", "routes.tsx", "routes.js"];
    const candidateDirs = [path.dirname(appDir), appDir];
    const seen = new Set<string>();

    for (const dir of candidateDirs) {
      for (const routeName of routeNames) {
        const routesFile = path.join(dir, routeName);
        if (seen.has(routesFile)) {
          continue;
        }
        seen.add(routesFile);

        if (fs.existsSync(routesFile)) {
          return routesFile;
        }
      }
    }

    return null;
  }

  /** Load an app module through the server that loads the routes, as their handlers were. */
  async loadModule(filePath: string): Promise<Record<string, unknown>> {
    if (this.viteServer) {
      return await loadFarmDevModule(this.viteServer, filePath);
    }

    return await import(/* @vite-ignore */ toFileModuleUrl(filePath));
  }

  private addEndpoint(
    routePath: string,
    filePath: string,
    method: string,
    endpoint: any,
    appDir: string,
    exportName: string,
    runtimeConfig: FarmRouteRuntimeConfig = {},
  ): void {
    const normalizedMethod = method.toUpperCase();
    const existingRoute = this.routes.get(routePath);
    const existingSource = this.endpointSources.get(routePath)?.get(normalizedMethod);

    if (existingSource?.appDir === appDir) {
      throw new APIRouteConflictError(
        routePath,
        normalizedMethod,
        existingSource.filePath,
        filePath,
      );
    }

    if (existingRoute) {
      if (!existingRoute.methods.includes(normalizedMethod)) {
        existingRoute.methods.push(normalizedMethod);
      }
      existingRoute.endpoints[normalizedMethod] = endpoint;
      delete existingRoute.openapi?.[normalizedMethod];
      Object.assign(existingRoute, runtimeConfig);
      const sources = this.endpointSources.get(routePath) ?? new Map();
      sources.set(normalizedMethod, { appDir, filePath, exportName });
      this.endpointSources.set(routePath, sources);
      return;
    }

    this.routes.set(routePath, {
      path: routePath,
      filePath,
      methods: [normalizedMethod],
      endpoints: { [normalizedMethod]: endpoint },
      ...runtimeConfig,
    });
    this.endpointSources.set(
      routePath,
      new Map([[normalizedMethod, { appDir, filePath, exportName }]]),
    );
  }

  private addProgrammaticApiRoute(
    filePath: string,
    route: ProgrammaticApiRoute,
    appDir: string,
  ): void {
    const modulePath = createProgrammaticRouteModuleId(filePath, "api", route.path);
    const runtimeConfig = normalizeFarmRouteRuntimeConfig(route, `API route "${route.path}"`);
    for (const [method, endpoint] of Object.entries(route.methods)) {
      if (endpoint) {
        this.addEndpoint(route.path, modulePath, method, endpoint, appDir, method, runtimeConfig);
      }
    }
  }

  private registerRouteShape(routePath: string, filePath: string, appDir: string): void {
    const replacedPath = registerAPIRouteShape(this.routeShapes, routePath, filePath, appDir);
    if (replacedPath) {
      this.routes.delete(replacedPath);
      this.endpointSources.delete(replacedPath);
    }
  }

  /**
   * Get the handler that directly invokes endpoint handlers
   */
  getHandler(options: APIRouteHandlerOptions = {}): ((req: Request) => Promise<Response>) | null {
    if (this.routes.size === 0) {
      return null;
    }

    return async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      const pathname = url.pathname;
      const method = request.method.toUpperCase();

      // Find matching route
      const match = this.matchRoute(pathname);
      if (!match) {
        return new Response(JSON.stringify({ error: "Not Found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }

      // Check if method is supported
      const { route, params } = match;
      const endpoint = resolveAPIRouteEndpoint(route, method);
      if (!endpoint) {
        return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
          status: 405,
          headers: {
            Allow: getAllowedAPIRouteMethods(route).join(", "),
            "Content-Type": "application/json",
          },
        });
      }

      const invoke = async () => {
        try {
          return await invokeAPIRouteEndpoint(endpoint, request, params, this.bodySizeLimit);
        } catch (error: any) {
          if (options.throwOnError) throw error;
          console.error(`[API Error] ${pathname}:`, error);
          return createFarmInternalServerErrorResponse();
        }
      };

      return this.i18n?.config.enabled
        ? _runWithFarmI18nRequest(this.i18n, request, invoke, {
            redirect: false,
          })
        : invoke();
    };
  }

  /**
   * Check if a path is an API route
   */
  isAPIRoute(pathname: string): boolean {
    return Boolean(this.matchRoute(pathname));
  }

  matchRoute(pathname: string): APIRouteMatch<APIRoute> | null {
    return this.getRouteMatcher()(pathname);
  }

  private getRouteMatcher(): (pathname: string) => APIRouteMatch<APIRoute> | null {
    if (this.routes.size === 0) {
      return () => null;
    }
    if (
      this.cachedRouteMatcher &&
      this.cachedRouteMatcher.routes === this.routes &&
      this.cachedRouteMatcher.version === this.routes.version
    ) {
      return this.cachedRouteMatcher.match;
    }
    const match = createStaticAPIRouteMatcherAtBasePath(
      Array.from(this.routes.values()),
      this.basePath,
    );
    this.cachedRouteMatcher = {
      routes: this.routes,
      version: this.routes.version,
      match,
    };
    return match;
  }

  /**
   * Get all routes for client type generation
   */
  getRoutes(): Map<string, APIRoute> {
    return this.routes;
  }
}

export {
  getAllowedAPIRouteMethods,
  invokeAPIRouteEndpoint,
  isWebResponse,
  matchAPIRoute,
  normalizeRouteResponse,
  resolveAPIRouteEndpoint,
} from "./runtime";
export type { APIRouteMatch, APIRouteParams, APIRouteParamValue } from "./runtime";
