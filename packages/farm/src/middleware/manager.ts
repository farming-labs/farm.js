import { createFarmDevModuleCheck, loadFarmDevModule } from "../dev-module";
/**
 * Middleware Manager
 *
 * Discovers and executes middleware files in the file system
 */

import * as fs from "fs";
import * as path from "path";
import type { ViteDevServer } from "vite";
import { toFileModuleUrl } from "../utils/file-module";
import { readFarmDirectoryEntries } from "../utils/source-snapshot";
import type { IncomingMessage, ServerResponse } from "http";
import type {
  FarmMiddlewareConfig,
  MiddlewareFunction,
  MiddlewareConfig,
  MiddlewareContext,
  MiddlewareResult,
} from "./types";
import { createContext } from "./context";
import { normalizeMiddlewareModule } from "./module";
import { logger } from "../utils";
import { sendWebResponse } from "../server/response";
import { runMiddlewareHandler } from "./request-body";
import { emitFarmEvent } from "../observability";
import {
  getFarmRedirectError,
  isFarmNotFoundError,
  isFarmRedirectError,
} from "../navigation-errors";
import { stripFarmLocaleFromPathname } from "../i18n/routing";
import { stripFarmBasePath } from "../base-path";
import type { ResolvedFarmI18nConfig } from "../i18n/types";
import { createCliColors } from "../cli-colors";
import {
  appendMiddlewareDirectory,
  appendMiddlewareRoutePath,
  compareMiddlewareRouteLocations,
  type MiddlewareRouteLocation,
} from "./path";
import type { FarmServerConfig, ResolvedFarmServerConfig } from "../server-http";
import { resolveFarmRequestURL } from "../server/request";
import {
  compileMiddlewareConfig,
  compileMiddlewareRoute,
  matchesMiddlewareConfigAt,
  matchesMiddlewareRouteAt,
} from "./matcher";
import { createFarmAPIMiddlewarePathnames } from "../api/server-path";

export interface DiscoveredMiddleware {
  path: string;
  filePath: string;
  handlers: MiddlewareFunction[];
  config?: MiddlewareConfig;
  source?: "config" | "file";
}

function isMiddlewareResponse(value: unknown): value is Response {
  return value instanceof Response;
}

// In the order a folder's middleware is picked when it has more than one.
const MIDDLEWARE_FILE_NAMES = [
  "middleware.ts",
  "middleware.tsx",
  "middleware.js",
  "middleware.jsx",
];

/**
 * Middleware Manager - discovers and executes middleware
 */
export class MiddlewareManager {
  private middleware: DiscoveredMiddleware[] = [];
  private configMiddleware: DiscoveredMiddleware[] = [];
  private globalConfig?: MiddlewareConfig;
  private viteServer?: ViteDevServer;
  private appDirs: string[];
  private i18n?: ResolvedFarmI18nConfig;
  private server?: FarmServerConfig | ResolvedFarmServerConfig;
  private toMiddlewarePathnames: (pathname: string) => readonly string[];
  /** In development, whether the module runner still keeps the copy of a file `discover()` loaded. */
  private moduleChecks = new WeakMap<DiscoveredMiddleware, () => boolean>();
  private replacedModulesReload?: Promise<void>;

  constructor(
    appDir: string | readonly string[],
    viteServer?: ViteDevServer,
    config?: FarmMiddlewareConfig,
    i18n?: ResolvedFarmI18nConfig,
    server?: FarmServerConfig | ResolvedFarmServerConfig,
    /** The app's public API path (`api.basePath`); `/api` middleware guards it too. */
    apiBasePath?: string,
  ) {
    this.appDirs = Array.isArray(appDir) ? [...appDir] : [appDir as string];
    this.viteServer = viteServer;
    this.i18n = i18n;
    this.server = server;
    this.toMiddlewarePathnames = createFarmAPIMiddlewarePathnames(apiBasePath);
    this.configure(config);
  }

  configure(config?: FarmMiddlewareConfig): void {
    this.configMiddleware = [];
    this.globalConfig = undefined;

    if (!config) return;

    const entries = Array.isArray(config) ? config : [config];

    for (const [index, entry] of entries.entries()) {
      const handlers = this.getConfigHandlers(entry);
      const middlewareConfig = this.toMiddlewareConfig(entry);
      compileMiddlewareConfig(middlewareConfig);

      if (handlers.length === 0) {
        this.globalConfig = middlewareConfig;
        continue;
      }

      this.configMiddleware.push({
        path: "/",
        filePath: `farm.config.ts#middleware-${index}`,
        handlers,
        config: middlewareConfig,
        source: "config",
      });
    }
  }

  /**
   * Discover all middleware.ts files
   */
  async discover(): Promise<void> {
    // Keyed by folder, not URL path: route groups share a URL path, and every
    // group's middleware has to run. A later layer still overrides the same folder.
    const middlewareByDirectory = new Map<
      string,
      { location: MiddlewareRouteLocation; middleware: DiscoveredMiddleware }
    >();
    for (const appDir of this.appDirs) {
      const discovered: Array<{
        location: MiddlewareRouteLocation;
        middleware: DiscoveredMiddleware;
      }> = [];
      await this.discoverInDirectory(appDir, "/", "", discovered);
      for (const entry of discovered) {
        compileMiddlewareRoute(entry.middleware);
        middlewareByDirectory.set(entry.location.directory, entry);
      }
    }
    // Root first, then nested; the same order production discovery emits.
    this.middleware = Array.from(middlewareByDirectory.values())
      .sort((left, right) => compareMiddlewareRouteLocations(left.location, right.location))
      .map((entry) => entry.middleware);

    if (process.env.FARM_VERBOSE && this.middleware.length > 0) {
      logger.success(`Discovered ${this.middleware.length} middleware files`);
      for (const mw of this.middleware) {
        logger.info(`  ${mw.path} (${mw.handlers.length} handlers)`);
      }
    }
  }

  /**
   * Recursively discover middleware files
   */
  private async discoverInDirectory(
    dir: string,
    routePath: string,
    directory: string,
    discovered: Array<{ location: MiddlewareRouteLocation; middleware: DiscoveredMiddleware }>,
  ): Promise<void> {
    // The other startup scans list the same folders: a listing whose folder is unchanged is reused.
    let entries = readFarmDirectoryEntries(dir);
    if (!entries) {
      if (!fs.existsSync(dir)) {
        return;
      }
      // A folder that exists but cannot be listed fails discovery as it always did.
      entries = fs.readdirSync(dir, { withFileTypes: true });
    }

    // The parent already joined each child path. Let Node handle app roots and trailing separators.
    const prefix = directory && !dir.endsWith(path.sep) ? dir + path.sep : "";
    // The listing names the candidates, so a folder without one (nearly every folder) costs no
    // further check. A name that is not a plain file (a link) is checked as before.
    const listed = new Map(entries.map((entry) => [entry.name, entry]));
    for (const name of MIDDLEWARE_FILE_NAMES) {
      const entry = listed.get(name);
      if (!entry) continue;
      const middlewareFile = prefix ? prefix + name : path.join(dir, name);
      if (!entry.isFile() && !fs.existsSync(middlewareFile)) continue;
      const middleware = await this.loadMiddleware(middlewareFile, routePath);
      if (middleware) {
        discovered.push({ location: { path: routePath, directory }, middleware });
      }
      break;
    }

    // Recursively check subdirectories
    for (const entry of entries) {
      // `_private` folders still route their pages, so their middleware has to guard them.
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        await this.discoverInDirectory(
          path.join(dir, entry.name),
          appendMiddlewareRoutePath(routePath, entry.name),
          appendMiddlewareDirectory(directory, entry.name),
          discovered,
        );
      }
    }
  }

  /**
   * Load a middleware file
   */
  private async loadMiddleware(filePath: string, routePath: string): Promise<DiscoveredMiddleware> {
    try {
      // Load the module
      let module: any;
      let isCurrent: (() => boolean) | undefined;
      if (this.viteServer) {
        module = await loadFarmDevModule(this.viteServer, filePath);
        isCurrent = createFarmDevModuleCheck(this.viteServer, module);
      } else {
        module = await import(/* @vite-ignore */ toFileModuleUrl(filePath));
      }

      const normalized = normalizeMiddlewareModule(module, routePath);
      if (!normalized) {
        throw new Error("must export a default handler or a named middleware handler");
      }
      if (normalized.config) {
        compileMiddlewareConfig(normalized.config);
      }

      const middleware: DiscoveredMiddleware = {
        path: routePath,
        filePath,
        handlers: normalized.handlers,
        config: normalized.config,
        source: "file",
      };
      if (isCurrent) this.moduleChecks.set(middleware, isCurrent);
      return middleware;
    } catch (error) {
      throw new Error(`Failed to load middleware ${filePath}: ${error}`);
    }
  }

  /**
   * After a save, Vite evaluates the server graph again, which replaces the middleware modules
   * `reload()` loaded. A save that lands while it still does makes `reload()` share the module
   * runner's load from before that save, so the tree would keep the older code. Load the copies
   * the runner keeps now. A broken edit keeps the last valid tree, as `reload()` does: Vite has
   * already reported its error.
   */
  private async reloadReplacedModules(): Promise<void> {
    if (!this.middleware.some((entry) => this.moduleChecks.get(entry)?.() === false)) return;
    this.replacedModulesReload ??= this.discover()
      .catch(() => {})
      .finally(() => {
        this.replacedModulesReload = undefined;
      });
    await this.replacedModulesReload;
  }

  /**
   * Execute middleware for a request
   */
  async execute(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    if (this.viteServer) await this.reloadReplacedModules();
    const url = resolveFarmRequestURL(req, { trustProxy: this.server?.trustProxy });
    const pathname = url.pathname;
    // Match the app path page routing sees: without basePath (the locale step
    // strips it too), as the production runner does.
    const toRoutePathname = (value: string) =>
      this.i18n?.enabled
        ? stripFarmLocaleFromPathname(value, this.i18n)
        : stripFarmBasePath(value, this.i18n?.basePath ?? "/");
    const routePathname = toRoutePathname(pathname);
    const toMiddlewarePathnames = this.toMiddlewarePathnames;
    const method = req.method || "GET";
    const startTime = Date.now();

    let parentData: MiddlewareContext["parent"] | undefined;
    let ctx = createContext(req, res, this.viteServer, undefined, this.server, toRoutePathname);

    if (this.globalConfig) {
      const globalMatch = this.matchesConfig(routePathname, this.globalConfig, ctx);
      if (!globalMatch.matched) {
        return false;
      }
      if (globalMatch.params) {
        ctx.params = { ...ctx.params, ...globalMatch.params };
      }
    }

    // Find applicable middleware (config entries first, then cascading files)
    const applicable: Array<{
      mw: DiscoveredMiddleware;
      routeMatch: { matched: boolean; params?: Record<string, string> };
    }> = [
      ...this.configMiddleware.map((mw) => ({ mw, routeMatch: { matched: true } })),
      ...this.middleware
        .map((mw) => ({
          mw,
          routeMatch: matchesMiddlewareRouteAt(toMiddlewarePathnames(routePathname), mw),
        }))
        .filter((entry) => entry.routeMatch.matched),
    ];

    if (applicable.length === 0) {
      return false; // No middleware to run
    }
    const pc = createCliColors();
    const log = [
      pc.dim("[") + pc.bold(pc.blue("FARM")) + pc.dim("]"),
      pc.dim("[") + pc.bold(pc.magenta("MIDDLEWARE")) + pc.dim("]"),
      pc.dim("[") + pc.bold(pc.white(method.padEnd(3))) + pc.dim("]"),
      pc.gray("Executing middleware: "),
      pc.gray(pathname),
      pc.dim(` (${(Date.now() - startTime).toFixed(2)}ms)`),
    ].join(" ");
    console.log(log);

    // A ctx.rewrite() target is guarded as a direct request for it is, the
    // same as the production runner: once a pass ends on a rewritten path, the
    // middleware matching that path which has not run yet gets a pass of its
    // own. Each one runs at most once, so repeated rewrites end.
    const ran = new Set<DiscoveredMiddleware>();
    const allMiddleware = [...this.configMiddleware, ...this.middleware];
    const globalConfig = this.globalConfig;
    const trustProxy = this.server?.trustProxy;
    function* applicableMiddleware() {
      let passPathname = routePathname;
      let pass = applicable;
      for (;;) {
        for (const entry of pass) yield { ...entry, pathname: passPathname };
        const rewrittenPathname = toRoutePathname(
          resolveFarmRequestURL(req, { trustProxy }).pathname,
        );
        if (rewrittenPathname === passPathname) return;
        passPathname = rewrittenPathname;
        const passPathnames = toMiddlewarePathnames(passPathname);
        if (globalConfig && !matchesMiddlewareConfigAt(passPathnames, globalConfig, ctx).matched) {
          return;
        }
        pass = allMiddleware
          .filter((mw) => !ran.has(mw))
          .map((mw) => ({
            mw,
            routeMatch:
              mw.source === "config"
                ? { matched: true }
                : matchesMiddlewareRouteAt(passPathnames, mw),
          }))
          .filter((entry) => entry.routeMatch.matched);
      }
    }

    // Execute middleware in cascade order
    for (const { mw, routeMatch, pathname: passPathname } of applicableMiddleware()) {
      // Check matcher configuration
      const configMatch = mw.config
        ? this.matchesConfig(passPathname, mw.config, ctx)
        : { matched: true };
      if (!configMatch.matched) {
        continue;
      }
      ran.add(mw);
      if (routeMatch.params) {
        ctx.params = { ...ctx.params, ...routeMatch.params };
      }
      if (configMatch.params) {
        ctx.params = { ...ctx.params, ...configMatch.params };
      }

      // Create new context with parent data
      if (parentData) {
        ctx = createContext(req, res, this.viteServer, parentData, this.server, toRoutePathname);
        if (routeMatch.params) {
          ctx.params = { ...ctx.params, ...routeMatch.params };
        }
        if (configMatch.params) {
          ctx.params = { ...ctx.params, ...configMatch.params };
        }
      }

      const middlewareStartTime = Date.now();
      const middlewareEvent = {
        route: mw.path,
        pathname,
        name: mw.filePath,
      };
      emitFarmEvent({ type: "middleware.start", ...middlewareEvent });

      try {
        // Execute all handlers in this middleware
        let handlerIndex = 0;
        let returnedResponse: Response | undefined;
        const executeNext = async (): Promise<MiddlewareResult> => {
          if (handlerIndex < mw.handlers.length) {
            const handler = mw.handlers[handlerIndex++];
            const result = await runMiddlewareHandler(handler, ctx, executeNext);
            if (isMiddlewareResponse(result)) {
              returnedResponse = result;
              return result;
            }
          }
          return returnedResponse;
        };

        const result = await executeNext();
        const response = isMiddlewareResponse(result) ? result : returnedResponse;
        if (response) {
          if (!res.headersSent && !res.writableEnded) {
            for (const [key, value] of ctx.headers) {
              res.setHeader(key, value);
            }
          }
          emitFarmEvent({
            type: "middleware.shortCircuit",
            ...middlewareEvent,
            status: response.status,
          });
          await sendWebResponse(res, response);
          return true;
        }

        // Check if response has been sent or handled by middleware helpers.
        if (ctx._handled || res.headersSent || res.writableEnded) {
          emitFarmEvent({
            type: "middleware.shortCircuit",
            ...middlewareEvent,
            status: res.statusCode,
          });
          return true;
        }

        emitFarmEvent({
          type: "middleware.complete",
          ...middlewareEvent,
          durationMs: Date.now() - middlewareStartTime,
        });
      } catch (error) {
        // redirect() and notFound() are control flow: the caller answers them, with the headers
        // this middleware set, as production does.
        if (
          (isFarmRedirectError(error) || isFarmNotFoundError(error)) &&
          !res.headersSent &&
          !res.writableEnded
        ) {
          for (const [key, value] of ctx.headers) {
            res.setHeader(key, value);
          }
        }
        emitFarmEvent(
          isFarmRedirectError(error) || isFarmNotFoundError(error)
            ? {
                type: "middleware.shortCircuit",
                ...middlewareEvent,
                status: isFarmRedirectError(error) ? getFarmRedirectError(error)!.status : 404,
              }
            : { type: "middleware.error", ...middlewareEvent, error },
        );
        throw error;
      }

      parentData = {
        data: new Map(ctx.data),
        locals: new Map(ctx.locals),
        headers: Object.fromEntries(ctx.headers),
      };
    }

    if (!res.headersSent && !res.writableEnded) {
      for (const [key, value] of ctx.headers) {
        res.setHeader(key, value);
      }
    }

    (req as any).__FARM_MIDDLEWARE_DATA__ = new Map(ctx.data);
    (req as any).__FARM_MIDDLEWARE_CONTEXT__ = new Map(ctx.locals);

    return false; // Continue to page rendering
  }

  /**
   * Check if pathname matches middleware config
   */
  private matchesConfig(
    pathname: string,
    config: MiddlewareConfig,
    ctx: MiddlewareContext,
  ): { matched: boolean; params?: Record<string, string> } {
    return matchesMiddlewareConfigAt(this.toMiddlewarePathnames(pathname), config, ctx);
  }

  /**
   * Reload middleware (for HMR)
   */
  async reload(): Promise<void> {
    await this.discover();
  }

  getMiddlewares(): DiscoveredMiddleware[] {
    return [...this.configMiddleware, ...this.middleware];
  }

  hasMiddleware(): boolean {
    return this.configMiddleware.length > 0 || this.middleware.length > 0;
  }

  private getConfigHandlers(
    entry:
      | MiddlewareConfig
      | (MiddlewareConfig & {
          handler?: MiddlewareFunction;
          handlers?: MiddlewareFunction[];
        }),
  ): MiddlewareFunction[] {
    const handlers: MiddlewareFunction[] = [];
    if ("handler" in entry && typeof entry.handler === "function") {
      handlers.push(entry.handler);
    }
    if ("handlers" in entry && Array.isArray(entry.handlers)) {
      handlers.push(...entry.handlers.filter((handler) => typeof handler === "function"));
    }
    return handlers;
  }

  private toMiddlewareConfig(
    entry: MiddlewareConfig & {
      handler?: MiddlewareFunction;
      handlers?: MiddlewareFunction[];
    },
  ): MiddlewareConfig {
    const { matcher, exclude, runtime } = entry;
    return { matcher, exclude, runtime };
  }
}
