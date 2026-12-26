import nodePath from "node:path";
import { loadFarmDevModule } from "../dev-module";
/**
 * Farm.js API Routes Vite Plugin
 *
 * Standalone API route support that works with any Vite setup.
 * Discovers and handles route.ts files in the api directory.
 * Also supports root routes.ts for custom route definitions.
 *
 * @example
 * ```ts
 * import { farmApiPlugin } from '@farm.js/core'
 *
 * export default defineConfig({
 *   plugins: [farmApiPlugin({ srcDir: 'src' })],
 * })
 * ```
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, ViteDevServer } from "vite";
import { isFarmI18nCatalogFile, resolveFarmI18nConfig } from "../i18n/config";
import { createFarmLocaleCookie, getFarmLocaleVaryHeaders } from "../i18n/resolver";
import type { FarmI18nRuntime } from "../i18n/runtime";
import type { FarmI18nUserConfig, ResolvedFarmI18nConfig } from "../i18n/types";
import {
  APIRouteConflictError,
  API_ROUTE_METHODS,
  getAllowedAPIRouteMethods,
  invokeAPIRouteEndpoint,
  resolveAPIRouteEndpoint,
} from "./route-manager";
import {
  createFarmInternalServerErrorResponse,
  createStaticAPIRouteMatcherAtBasePath,
  FARM_INTERNAL_SERVER_ERROR_BODY,
  isFarmAPIPathname,
  type APIRouteMatch,
} from "./runtime";
import { loadMergePluginAPIRoutes } from "./merge-routes";
import type { PluginRoutesFactory } from "./route";
import { sendWebResponse } from "../server/response";
import { resolveFarmRequestURL } from "../server/request";
import type { FarmRequest } from "../types";
import { hasPolyroutePlugin, isFarmAPIRouteFileName } from "./route-files";
import { _withAfterNodeMiddleware } from "../after";
import { _runWithAPIRequestRuntime } from "./server-context";
import { isProgrammaticRoutesFileName } from "../routes-shared";
import { findProgrammaticRouteFilesInDir } from "../routes.server";
import { toPosixPath, toViteModuleId } from "../utils";
import {
  createFarmRequestBodyErrorResponse,
  readNodeRequestBody,
  resolveFarmServerConfig,
} from "../server-http";
import { createCliColors } from "../cli-colors";
import { createFarmDevServerDispatch } from "./dev-dispatch";
import {
  AmbiguousRouteError,
  assertUniqueRouteParameters,
  getRoutePatternShape,
} from "../routing/specificity";

export interface FarmApiPluginOptions {
  /** Source directory containing the api folder (default: 'src') */
  srcDir?: string;
  /**
   * Directory of file API routes, relative to the project root. Defaults to `<srcDir>/api`;
   * the RSC pipeline points it at `<routes dir>/api`, where its production server finds them.
   */
  apiDir?: string;
  /** Enable debug logging */
  debug?: boolean;
  /** Maximum request body size, for example `"10mb"`. */
  bodySizeLimit?: number | string;
  /** Same-origin path where canonical `/api` routes are served. @default "/api" */
  basePath?: string;
  /**
   * Plugins whose `routes` hook adds API routes, such as the `mcp` endpoint.
   * Merged after file routes, as core's dev server and production bundle do.
   */
  plugins?: (context: {
    root: string;
  }) =>
    | readonly { name: string; routes?: PluginRoutesFactory }[]
    | Promise<readonly { name: string; routes?: PluginRoutesFactory }[]>;
}

/**
 * The i18n runtime of an app whose Vite config carries the Farm config's `i18n`, read from its
 * catalogs as core's dev server reads them and reloaded when one changes. Undefined without i18n,
 * which loads none of the i18n runtime.
 */
function createDevI18n(server: ViteDevServer):
  | Promise<{
      runtime: FarmI18nRuntime;
      run: typeof import("../i18n/server")._runWithFarmI18nRequest;
    }>
  | undefined {
  const farmConfig = server.config as {
    i18n?: FarmI18nUserConfig | false;
    basePath?: string;
    trailingSlash?: boolean;
  };
  if (!farmConfig.i18n) return undefined;
  return loadDevI18n(
    server,
    resolveFarmI18nConfig(farmConfig.i18n, {
      root: server.config.root,
      mode: "development",
      basePath: farmConfig.basePath ?? "/",
      trailingSlash: farmConfig.trailingSlash,
    }),
  );
}

async function loadDevI18n(server: ViteDevServer, config: ResolvedFarmI18nConfig) {
  const { _runWithFarmI18nRequest, createFarmI18nRuntime } = await import("../i18n/server");
  const runtime = createFarmI18nRuntime(config);
  await runtime.initialize();
  server.watcher?.on?.("change", (file: string) => {
    if (!isFarmI18nCatalogFile(config, file)) return;
    runtime.reload().catch((error: unknown) => {
      console.error("[FARM] Could not reload the i18n catalogs:", error);
    });
  });
  return { runtime, run: _runWithFarmI18nRequest };
}

export interface ApiRoute {
  path: string;
  filePath: string;
  methods: string[];
  endpoints: Record<string, any>;
}

/**
 * Farm.js API Routes Vite Plugin
 */
export function farmApiPlugin(options: FarmApiPluginOptions = {}): Plugin {
  const srcDir = options.srcDir ?? "src";
  const apiDirFromRoot = options.apiDir ?? nodePath.join(srcDir, "api");
  const debug = options.debug ?? false;
  const bodySizeLimit = resolveFarmServerConfig({
    bodySizeLimit: options.bodySizeLimit,
  }).bodySizeLimit;
  const basePath = options.basePath;

  // API routes cache
  let apiRoutesCache: Map<string, ApiRoute> = new Map();
  let apiRouteMatcher: (pathname: string) => APIRouteMatch<ApiRoute> | null = () => null;
  let apiRouterHandler: ((req: Request) => Promise<Response>) | null = null;
  let projectRoot = process.cwd();
  let devServer: ViteDevServer | undefined;
  // File routes plus plugin routes, when plugins add any. Without plugins,
  // requests match the discovery cache directly, as before.
  let pluginMergedRoutes: Map<string, ApiRoute> | null = null;
  const servedRoutes = (): Map<string, ApiRoute> => pluginMergedRoutes ?? apiRoutesCache;
  let routePlugins: Promise<readonly { name: string; routes?: PluginRoutesFactory }[]> | undefined;
  let discoveryComplete = false;
  let discoveryPromise: Promise<void> | null = null;
  let discoveryError: unknown;
  let recoverFailedDiscovery: (() => Promise<boolean>) | undefined;
  const endpointSources = new Map<string, Map<string, string>>();
  const routeShapes = new Map<string, { routePath: string; filePath: string }>();

  const log = (_message: string) => {};
  const logResponse = (method: string, urlPath: string, status: number, duration: number) => {
    const pc = createCliColors();
    let statusColor = pc.green;
    if (status >= 500) statusColor = pc.red;
    else if (status >= 400) statusColor = pc.yellow;
    else if (status >= 300) statusColor = pc.cyan;

    const logMsg = [
      pc.dim("[") + pc.bold(pc.blue("FARM")) + pc.dim("]"),
      pc.dim("[") + pc.bold(pc.cyan("API")) + pc.dim("]"),
      pc.dim("[") + pc.bold(pc.white(method.padEnd(3))) + pc.dim("]"),
      pc.gray(urlPath),
      pc.dim("-"),
      statusColor(status.toString()),
      pc.dim(`(${duration}ms)`),
    ].join(" ");
    console.log(logMsg);
  };

  const registerRouteShape = (routePath: string, filePath: string): void => {
    assertUniqueRouteParameters(routePath, "api");
    const shape = getRoutePatternShape(routePath, "api");
    const existing = routeShapes.get(shape);
    if (existing && existing.routePath !== routePath) {
      throw new AmbiguousRouteError(
        `Ambiguous API routes "${existing.routePath}" and "${routePath}" match the same URLs. Found ${existing.filePath} and ${filePath}. Keep only one route for this URL shape.`,
      );
    }
    routeShapes.set(shape, { routePath, filePath });
  };

  const addEndpoint = (
    routePath: string,
    filePath: string,
    method: string,
    endpoint: any,
  ): void => {
    registerRouteShape(routePath, filePath);
    const normalizedMethod = method.toUpperCase();
    const existing = apiRoutesCache.get(routePath);
    const existingFile = endpointSources.get(routePath)?.get(normalizedMethod);

    if (existingFile) {
      throw new APIRouteConflictError(routePath, normalizedMethod, existingFile, filePath);
    }

    if (existing) {
      if (!existing.methods.includes(normalizedMethod)) {
        existing.methods.push(normalizedMethod);
      }
      existing.endpoints[normalizedMethod] = endpoint;
      const sources = endpointSources.get(routePath) ?? new Map();
      sources.set(normalizedMethod, filePath);
      endpointSources.set(routePath, sources);
      return;
    }

    apiRoutesCache.set(routePath, {
      path: routePath,
      filePath,
      methods: [normalizedMethod],
      endpoints: { [normalizedMethod]: endpoint },
    });
    endpointSources.set(routePath, new Map([[normalizedMethod, filePath]]));
  };

  const removeEndpointsFromFile = (filePath: string): void => {
    for (const [routePath, sources] of endpointSources) {
      const route = apiRoutesCache.get(routePath);
      if (!route) continue;

      for (const [method, sourceFile] of sources) {
        // Discovery and the watcher report Windows paths with `\`, Vite's update hooks with `/`.
        if (toPosixPath(sourceFile) !== toPosixPath(filePath)) continue;
        sources.delete(method);
        route.methods = route.methods.filter((candidate) => candidate !== method);
        delete route.endpoints[method];
      }

      if (route.methods.length === 0) {
        apiRoutesCache.delete(routePath);
        endpointSources.delete(routePath);
        routeShapes.delete(getRoutePatternShape(routePath, "api"));
      } else {
        const currentSource = sources.values().next().value;
        if (route.filePath === filePath && currentSource) {
          route.filePath = currentSource;
        }
        routeShapes.set(getRoutePatternShape(routePath, "api"), {
          routePath,
          filePath: currentSource ?? route.filePath,
        });
      }
    }
  };

  const snapshotRouteState = () => ({
    routes: new Map(
      [...apiRoutesCache].map(([routePath, route]) => [
        routePath,
        {
          ...route,
          methods: [...route.methods],
          endpoints: { ...route.endpoints },
        },
      ]),
    ),
    sources: new Map(
      [...endpointSources].map(([routePath, sources]) => [routePath, new Map(sources)]),
    ),
    shapes: new Map(routeShapes),
  });

  const restoreRouteState = (snapshot: ReturnType<typeof snapshotRouteState>): void => {
    apiRoutesCache = snapshot.routes;
    endpointSources.clear();
    for (const [routePath, sources] of snapshot.sources) {
      endpointSources.set(routePath, sources);
    }
    routeShapes.clear();
    for (const [shape, route] of snapshot.shapes) {
      routeShapes.set(shape, route);
    }
  };

  // Create API router handler
  const createRouter = async (): Promise<void> => {
    const plugins = options.plugins
      ? await (routePlugins ??= Promise.resolve(options.plugins({ root: projectRoot })))
      : [];
    const mergePluginAPIRoutes = await loadMergePluginAPIRoutes(plugins);
    pluginMergedRoutes = plugins.length
      ? new Map(
          mergePluginAPIRoutes([...apiRoutesCache.values()], plugins, undefined, {
            bodySizeLimit,
            // A plugin calling an app endpoint (an MCP tool, say) goes back through this server,
            // so the middleware that guards the endpoint's path runs for it.
            dispatch: (request) => {
              if (!devServer) throw new Error("The Farm API dev server is not running.");
              return createFarmDevServerDispatch(devServer)(request);
            },
          }).map((route) => [route.path, route]),
        )
      : null;
    const routes = Array.from(servedRoutes().values());
    const totalEndpoints = routes.reduce((sum, route) => sum + route.methods.length, 0);
    const matcher =
      totalEndpoints > 0 ? createStaticAPIRouteMatcherAtBasePath(routes, basePath) : () => null;

    apiRouteMatcher = matcher;
    apiRouterHandler = null;

    if (totalEndpoints > 0) {
      apiRouterHandler = async (request: Request): Promise<Response> => {
        const url = new URL(request.url);
        const method = request.method.toUpperCase();
        const pathname = url.pathname;

        const match = matcher(pathname);
        if (!match) {
          return new Response(JSON.stringify({ error: "Not Found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        }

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

        try {
          return await invokeAPIRouteEndpoint(endpoint, request, params, bodySizeLimit);
        } catch (error) {
          // As in production, the failure stays in the server log, not the response.
          console.error(`[API Error] ${pathname}:`, error);
          return createFarmInternalServerErrorResponse();
        }
      };

      log(`API router created with ${totalEndpoints} endpoints`);
    }
  };

  // One file's refreshes run one after another, in event order. A delete that arrived while the
  // file's add or edit was still loading its module used to find nothing to remove, and the load
  // then served the deleted file until a restart.
  const pendingFileRefreshes = new Map<string, Promise<void>>();
  const refreshInOrder = (file: string, refresh: () => Promise<void>): Promise<void> => {
    // The watcher reports native paths and handleHotUpdate POSIX ones, so key on the resolved path.
    const key = nodePath.resolve(file);
    const current = (pendingFileRefreshes.get(key) ?? Promise.resolve()).then(refresh, refresh);
    pendingFileRefreshes.set(key, current);
    const forget = () => {
      if (pendingFileRefreshes.get(key) === current) pendingFileRefreshes.delete(key);
    };
    current.then(forget, forget);
    return current;
  };

  // Serves a route file's endpoints as the file now is: edited, created, or deleted.
  const refreshFileRoute = (server: ViteDevServer, file: string): Promise<void> =>
    refreshInOrder(file, () => refreshFileRouteNow(server, file));
  const refreshFileRouteNow = async (server: ViteDevServer, file: string): Promise<void> => {
    if (await recoverFailedDiscovery?.()) return;

    const previousState = snapshotRouteState();
    try {
      const apiDir = nodePath.join(server.config.root, apiDirFromRoot);
      const relativePath = nodePath.relative(apiDir, nodePath.dirname(file));
      const routePath = "/api/" + (relativePath === "." ? "" : relativePath.replace(/\\/g, "/"));
      const fs = await import("fs");
      if (!fs.existsSync(file)) {
        removeEndpointsFromFile(file);
        await createRouter();
        log(`API route file removed: ${routePath}`);
        return;
      }
      const routeModule = await loadFarmDevModule(server, file);

      removeEndpointsFromFile(file);
      const availableMethods: string[] = [];
      for (const method of API_ROUTE_METHODS) {
        if (!routeModule[method]) continue;
        availableMethods.push(method);
        addEndpoint(routePath, file, method, routeModule[method]);
      }

      await createRouter();
      log(`API route reloaded: ${availableMethods.join(", ")} ${routePath}`);
      log(`API router recreated`);
    } catch (e: any) {
      restoreRouteState(previousState);
      if (e instanceof APIRouteConflictError || e instanceof AmbiguousRouteError) throw e;
      log(`API route HMR failed: ${e.message}`);
    }
  };

  // Serves the endpoints of a routes file (`src/routes.ts`, `src/farm.routes.ts`, ...) as the file
  // now is: edited, created, or deleted.
  const refreshRoutesFile = (server: ViteDevServer, file: string): Promise<void> =>
    refreshInOrder(file, () => refreshRoutesFileNow(server, file));
  const refreshRoutesFileNow = async (server: ViteDevServer, file: string): Promise<void> => {
    if (await recoverFailedDiscovery?.()) return;

    const previousState = snapshotRouteState();

    try {
      const fs = await import("fs");
      if (!fs.existsSync(file)) {
        removeEndpointsFromFile(file);
        await createRouter();
        log(`Root routes file removed: ${nodePath.basename(file)}`);
        return;
      }
      const routesModule = await loadFarmDevModule(server, file);
      removeEndpointsFromFile(file);

      // As startup discovery and production do, read `__path` exports only from the first of
      // src/routes.ts, routes.tsx and routes.js. Other routes files (farm.routes.ts, routes.jsx,
      // a second routes file beside the first) define their routes with a manifest.
      const srcRoot = server.config?.root
        ? nodePath.join(server.config.root, srcDir)
        : nodePath.dirname(file);
      const rootRoutesFile = ["routes.ts", "routes.tsx", "routes.js"]
        .map((name) => nodePath.join(srcRoot, name))
        .find((candidate) => fs.existsSync(candidate));
      const readsPathExports =
        rootRoutesFile !== undefined && nodePath.resolve(rootRoutesFile) === nodePath.resolve(file);

      for (const exportValue of readsPathExports ? Object.values(routesModule) : []) {
        const endpoint = exportValue as any;

        if (endpoint && endpoint.__path) {
          const routePath = endpoint.__path;
          const method = String(endpoint.__method || "GET").toUpperCase();

          addEndpoint(routePath, file, method, endpoint);
          log(`Root route reloaded: ${method} ${routePath}`);
        }
      }

      const { getProgrammaticRouteManifest } = await import("../routes");
      const manifest = getProgrammaticRouteManifest(routesModule);
      if (manifest) {
        for (const definition of manifest.routes) {
          if (definition.kind !== "api") continue;

          for (const [method, endpoint] of Object.entries(definition.methods)) {
            if (endpoint) {
              addEndpoint(definition.path, file, method, endpoint);
              log(`Programmatic route reloaded: ${method} ${definition.path}`);
            }
          }
        }
      }

      await createRouter();
      log(`API router recreated`);
    } catch (e: any) {
      restoreRouteState(previousState);
      if (e instanceof APIRouteConflictError || e instanceof AmbiguousRouteError) throw e;
      log(`Root routes.ts HMR failed: ${e.message}`);
    }
  };

  return {
    name: "@farm.js/core:api",
    enforce: "pre",

    configureServer(server: ViteDevServer) {
      // Vite calls `handleHotUpdate` for an edit only, so a route or routes file created or deleted
      // while the server runs reaches the router through the watcher.
      const apiDir = nodePath.join(server.config.root, apiDirFromRoot);
      const srcRoot = nodePath.join(server.config.root, srcDir);
      for (const event of ["add", "unlink"] as const) {
        server.watcher?.on?.(event, (file: string) => {
          if (
            nodePath.relative(srcRoot, nodePath.dirname(file)) === "" &&
            isProgrammaticRoutesFileName(file)
          ) {
            void Promise.resolve(discoveryPromise)
              .then(() => refreshRoutesFile(server, file))
              .catch((error: unknown) => {
                console.error(
                  `[FARM] Could not reload the routes file ${nodePath.basename(file)}:`,
                  error,
                );
              });
            return;
          }
          const relative = nodePath.relative(apiDir, file);
          if (relative.startsWith("..") || nodePath.isAbsolute(relative)) return;
          if (
            !isFarmAPIRouteFileName(
              nodePath.basename(file),
              hasPolyroutePlugin(server.config.plugins),
            )
          ) {
            return;
          }
          void Promise.resolve(discoveryPromise)
            .then(() => refreshFileRoute(server, file))
            .catch((error: unknown) => {
              console.error(
                `[FARM] Could not reload the API route ${toPosixPath(relative)}:`,
                error,
              );
            });
        });
      }
      const polyroute = hasPolyroutePlugin(server.config.plugins);
      projectRoot = server.config.root;
      devServer = server;
      // Discover API routes in /api directory
      const discoverFileRoutes = async (apiDir: string): Promise<void> => {
        const fs = await import("fs");
        const path = await import("path");

        if (!fs.existsSync(apiDir)) {
          log("No api directory found");
          return;
        }

        const findRouteFiles = (dir: string): string[] => {
          const files: string[] = [];
          if (!fs.existsSync(dir)) return files;
          const entries = fs.readdirSync(dir, { withFileTypes: true });

          for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              files.push(...findRouteFiles(fullPath));
            } else if (isFarmAPIRouteFileName(entry.name, polyroute)) {
              files.push(fullPath);
            }
          }
          return files;
        };

        const routeFiles = findRouteFiles(apiDir);
        apiRoutesCache.clear();
        endpointSources.clear();
        routeShapes.clear();

        for (const filePath of routeFiles) {
          try {
            const relativePath = path.relative(apiDir, path.dirname(filePath));
            const routePath =
              "/api/" + (relativePath === "." ? "" : relativePath.replace(/\\/g, "/"));

            const routeModule = await loadFarmDevModule(server, filePath);
            const endpoints: Record<string, any> = {};
            const availableMethods: string[] = [];

            for (const method of API_ROUTE_METHODS) {
              if (routeModule[method]) {
                availableMethods.push(method);
                endpoints[method] = routeModule[method];
              }
            }

            if (availableMethods.length > 0) {
              for (const method of availableMethods) {
                addEndpoint(routePath, filePath, method, endpoints[method]);
              }
              log(`API route discovered: ${availableMethods.join(", ")} ${routePath}`);
            }
          } catch (e: any) {
            if (e instanceof APIRouteConflictError || e instanceof AmbiguousRouteError) throw e;
            log(`API route load failed at ${filePath}: ${e.message}`);
          }
        }
      };

      // Discover routes from root routes.ts file
      const discoverRootRoutes = async (): Promise<void> => {
        const fs = await import("fs");
        const path = await import("path");

        const routesFiles = [
          path.join(server.config.root, srcDir, "routes.ts"),
          path.join(server.config.root, srcDir, "routes.tsx"),
          path.join(server.config.root, srcDir, "routes.js"),
        ];

        for (const routesFile of routesFiles) {
          if (fs.existsSync(routesFile)) {
            try {
              const routesModule = await loadFarmDevModule(server, routesFile);

              for (const [exportName, exportValue] of Object.entries(routesModule)) {
                const endpoint = exportValue as any;

                if (endpoint && endpoint.__path) {
                  const routePath = endpoint.__path;
                  const method = String(endpoint.__method || "GET").toUpperCase();

                  addEndpoint(routePath, routesFile, method, endpoint);
                  log(`Root route discovered: ${method} ${routePath}`);
                }
              }
            } catch (e: any) {
              if (e instanceof APIRouteConflictError || e instanceof AmbiguousRouteError) throw e;
              log(`Root routes.ts load failed: ${e.message}`);
            }
            break;
          }
        }
      };

      const discoverProgrammaticRoutes = async (): Promise<void> => {
        const path = await import("path");
        const srcRoot = path.join(server.config.root, srcDir);
        const routeFiles = findProgrammaticRouteFilesInDir(srcRoot);
        if (routeFiles.length === 0) return;
        const { getProgrammaticRouteManifest } = await import("../routes");

        for (const routeFile of routeFiles) {
          try {
            const routesModule = await loadFarmDevModule(
              server,
              toViteModuleId(routeFile, server.config.root),
            );
            const manifest = getProgrammaticRouteManifest(routesModule);
            if (!manifest) continue;

            for (const definition of manifest.routes) {
              if (definition.kind !== "api") continue;

              for (const [method, endpoint] of Object.entries(definition.methods)) {
                if (endpoint) {
                  addEndpoint(definition.path, routeFile, method, endpoint);
                  log(`Programmatic route discovered: ${method} ${definition.path}`);
                }
              }
            }
          } catch (e: any) {
            if (e instanceof APIRouteConflictError || e instanceof AmbiguousRouteError) throw e;
            log(`Programmatic routes file load failed at ${routeFile}: ${e.message}`);
          }
        }
      };

      // Initialize discovery
      const initializeDiscovery = async () => {
        const path = await import("path");
        const apiDir = path.join(server.config.root, apiDirFromRoot);
        log(`Discovering API routes in: ${apiDir}`);

        await discoverFileRoutes(apiDir);
        await discoverRootRoutes();
        await discoverProgrammaticRoutes();
        await createRouter();

        discoveryComplete = true;
        log(`API discovery complete: ${apiRoutesCache.size} routes found`);
      };

      discoveryPromise = initializeDiscovery().catch((e) => {
        discoveryError = e;
        console.error("[FARM] API discovery error:", e);
      });

      const waitForDiscovery = async () => {
        await discoveryPromise;
        if (discoveryError) throw discoveryError;
      };

      recoverFailedDiscovery = async (): Promise<boolean> => {
        if (!discoveryError) return false;

        const previousState = snapshotRouteState();
        try {
          await initializeDiscovery();
          discoveryError = undefined;
          discoveryPromise = Promise.resolve();
        } catch (error) {
          restoreRouteState(previousState);
          discoveryError = error;
          discoveryComplete = false;
          discoveryPromise = Promise.resolve();
          throw error;
        }

        return true;
      };

      // Expose API router for other plugins
      (server as any).__farmApi__ = {
        getHandler: () => apiRouterHandler,
        getRoutes: () => servedRoutes(),
        isReady: () => discoveryComplete,
        waitForDiscovery,
      };

      // An app with i18n (the RSC pipeline passes the Farm config's `i18n` to Vite): route handlers
      // and their middleware read the request locale, as in core's dev server and production. API
      // paths keep their URLs, so nothing redirects.
      const devI18n = createDevI18n(server);
      // A catalog that fails to load fails each API request with its error, not the dev server.
      devI18n?.catch(() => {});
      const runWithDevI18n = async (
        req: IncomingMessage,
        res: ServerResponse,
        handle: () => unknown,
      ): Promise<unknown> => {
        const i18n = (await devI18n)!;
        const pathname = (req.url || "/").split("?")[0]!;
        if (!isFarmAPIPathname(pathname, basePath) && !apiRouteMatcher(pathname)) {
          return handle();
        }
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (value) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        }
        const request = new Request(resolveFarmRequestURL(req as FarmRequest), { headers });
        return i18n.run(
          i18n.runtime,
          request,
          (resolution) => {
            const config = i18n.runtime.config;
            const vary = getFarmLocaleVaryHeaders(config, resolution);
            if (vary.length > 0) {
              const current = String(res.getHeader("Vary") ?? "");
              res.setHeader("Vary", [current, ...vary].filter(Boolean).join(", "));
            }
            if (resolution.persist) {
              const cookies = res.getHeader("Set-Cookie");
              const cookie = createFarmLocaleCookie(resolution.locale, config);
              res.setHeader(
                "Set-Cookie",
                cookies === undefined ? cookie : [...[cookies].flat().map(String), cookie],
              );
            }
            return handle();
          },
          { redirect: false },
        );
      };

      // Add middleware to handle API requests
      return () => {
        const apiMiddleware = _withAfterNodeMiddleware(async (req, res, next) => {
          const url = req.url || "/";
          const pathname = url.split("?")[0];
          const method = req.method || "GET";

          if (discoveryPromise) await waitForDiscovery();

          const farmMiddleware = (server as any).__farmMiddleware__;
          let middlewareRan = false;
          if (!apiRouteMatcher(pathname)) {
            // A path under the API base with no route of its own may still be a middleware
            // rewrite to one, as in production; nothing downstream runs middleware for it.
            if (!farmMiddleware || !apiRouterHandler || !isFarmAPIPathname(pathname, basePath)) {
              return next();
            }
            await farmMiddleware.waitForDiscovery?.();
            if (await farmMiddleware.execute(req, res, pathname, new Map<string, any>())) return;
            middlewareRan = true;
            const rewrittenPathname = (req.url || url).split("?")[0];
            if (rewrittenPathname === pathname || !apiRouteMatcher(rewrittenPathname)) {
              return next();
            }
          }

          if (!apiRouterHandler) {
            return next();
          }

          const startTime = Date.now();

          try {
            // Execute middleware if available
            if (farmMiddleware && !middlewareRan) {
              await farmMiddleware.waitForDiscovery?.();
              const middlewareData = new Map<string, any>();
              const handled = await farmMiddleware.execute(req, res, pathname, middlewareData);
              if (handled) {
                const duration = Date.now() - startTime;
                logResponse(method, pathname, res.statusCode || 200, duration);
                return;
              }
            }

            // ctx.rewrite() mutates req.url; dispatch from the current
            // value so dev matches production, where the rewritten request
            // reaches the API router.
            const currentUrl = req.url || url;
            const currentPathname = currentUrl.split("?")[0];
            if (currentPathname !== pathname && !apiRouteMatcher(currentPathname)) {
              // Rewritten off the API surface; let the page pipeline serve it.
              return next();
            }

            // Convert Node request to Web Request. The path comes from req.url
            // alone, as it does for middleware: a Host header carrying a path
            // must not move the dispatch to a route middleware never matched.
            const fullUrl = resolveFarmRequestURL(req as FarmRequest);
            const headers = new Headers();
            for (const [key, value] of Object.entries(req.headers)) {
              if (value) {
                headers.set(key, Array.isArray(value) ? value.join(", ") : value);
              }
            }

            let body: Buffer | undefined;
            if (method !== "GET" && method !== "HEAD") {
              body = await readNodeRequestBody(req as any, bodySizeLimit);
            }

            const request = new Request(fullUrl, {
              method,
              headers,
              body: body
                ? (body.buffer.slice(
                    body.byteOffset,
                    body.byteOffset + body.byteLength,
                  ) as ArrayBuffer)
                : undefined,
            });

            const response = await apiRouterHandler(request);

            const duration = Date.now() - startTime;
            logResponse(method, currentPathname, response.status, duration);

            await sendWebResponse(res, response);
          } catch (error: any) {
            const bodyErrorResponse = createFarmRequestBodyErrorResponse(error);
            if (bodyErrorResponse) {
              await sendWebResponse(res, bodyErrorResponse);
              return;
            }
            const duration = Date.now() - startTime;
            logResponse(method, pathname, 500, duration);
            console.error("[FARM] API error:", error);
            res.statusCode = 500;
            res.setHeader("Content-Type", "application/json");
            res.end(FARM_INTERNAL_SERVER_ERROR_BODY);
          }
        });
        server.middlewares.use((req, res, next) => {
          const handle = () =>
            _runWithAPIRequestRuntime(
              {
                basePath: basePath ?? "/api",
                dispatch: async (request) =>
                  apiRouterHandler
                    ? apiRouterHandler(request)
                    : Response.json({ error: "Not Found" }, { status: 404 }),
              },
              () => apiMiddleware(req, res, next),
            );
          const result = devI18n ? runWithDevI18n(req, res, handle) : handle();
          return Promise.resolve(result).catch((error) => {
            console.error(
              `[FARM] Unhandled API error while handling ${req.method || "GET"} ${req.url || "/"}:`,
              error,
            );
            if (res.writableEnded) return;
            if (res.headersSent) {
              res.destroy?.(error instanceof Error ? error : new Error(String(error)));
              return;
            }
            res.statusCode = 500;
            res.setHeader("Content-Type", "application/json");
            res.end(FARM_INTERNAL_SERVER_ERROR_BODY);
          });
        });
      };
    },

    async handleHotUpdate({ file, server, modules }) {
      const normalizedFile = toPosixPath(file);
      const fileName = normalizedFile.split("/").pop() || "";

      // Handle root routes.ts updates
      if (
        fileName === "routes.ts" ||
        fileName === "routes.tsx" ||
        fileName === "routes.js" ||
        isProgrammaticRoutesFileName(fileName)
      ) {
        log(`Root routes file updated: ${fileName}`);

        for (const mod of modules) {
          server.moduleGraph.invalidateModule(mod);
        }

        await refreshRoutesFile(server, file);
        return [];
      }

      // Handle file-based route updates
      if (
        normalizedFile.includes("/api/") &&
        isFarmAPIRouteFileName(fileName, hasPolyroutePlugin(server.config.plugins))
      ) {
        const shortPath = normalizedFile.split("/api/")[1] || normalizedFile;
        log(`API route updated: ${shortPath}`);

        for (const mod of modules) {
          server.moduleGraph.invalidateModule(mod);
        }

        await refreshFileRoute(server, file);
        return [];
      }
    },
  };
}
