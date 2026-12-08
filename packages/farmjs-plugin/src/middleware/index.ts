import { loadFarmDevModule } from "@farm.js/core/plugin";
/**
 * Farm.js Middleware Plugin
 *
 * Standalone middleware support that works with or without RSC.
 * Discovers and executes middleware.ts files in the source directory.
 *
 * @example
 * ```ts
 * import { farmMiddleware } from '@farm.js/plugin/middleware'
 *
 * export default defineConfig({
 *   plugins: [farmMiddleware({ srcDir: 'src' })],
 * })
 * ```
 */

import type { Plugin, ViteDevServer } from "vite";
import type { IncomingMessage, ServerResponse } from "http";
import { createRequire } from "node:module";
import { _withAfterNodeMiddleware } from "@farm.js/core/after";
import {
  createFarmRequestBodyErrorResponse,
  readNodeRequestBody,
  resolveFarmServerConfig,
} from "@farm.js/core/internal/production-runtime";
import { sendWebResponse } from "@farm.js/core/server";
import { devServableFileExists } from "../dev-static.js";
import {
  createDevRequestHeaders,
  resolveDevRequestURL,
  resolveViteHtmlFallbackUrl,
} from "../dev-request.js";
import {
  canonicalizeRequestPathname,
  matchesMiddlewareConfig,
  serializeMiddlewareCookieDeletion,
} from "@farm.js/core/middleware";
import type { MiddlewareConfig } from "@farm.js/core/middleware";
import { middlewareMatchesPath, parseCookies, serializeCookie } from "./matching.js";

// Create require for ESM compatibility
const require_ = createRequire(import.meta.url);

// Get picocolors with forced color support (to handle NO_COLOR env being set)
const getColors = () => {
  try {
    const pico = require_("picocolors");
    if (typeof pico?.createColors === "function") {
      return pico.createColors(true);
    }
    if (typeof pico?.green === "function") return pico;
  } catch {}
  const id = (s: string) => s;
  return {
    bold: id,
    dim: id,
    cyan: id,
    red: id,
    yellow: id,
    blue: id,
    white: id,
    gray: id,
    green: id,
    magenta: id,
  };
};

export interface FarmMiddlewareOptions {
  /** Source directory containing middleware files (default: 'src') */
  srcDir?: string;
  /** Enable debug logging */
  debug?: boolean;
  /** Maximum request body middleware can read, for example `"10mb"`. Match `farmApi()`'s. */
  bodySizeLimit?: number | string;
}

/**
 * The request middleware reads: a Web `Request`, as in `farm dev` and production, with the
 * client's address on `socket.remoteAddress`.
 */
export type MiddlewareRequest = Request & { socket: { remoteAddress?: string } };

/**
 * Cookie options
 */
export interface CookieOptions {
  maxAge?: number;
  expires?: Date;
  path?: string;
  domain?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "strict" | "lax" | "none";
}

/**
 * Cookie management interface
 */
export interface CookieJar {
  get(name: string): string | undefined;
  set(name: string, value: string, options?: CookieOptions): void;
  delete(name: string, options?: CookieOptions): void;
  getAll(): Record<string, string>;
}

/**
 * Full middleware context - compatible with @farm.js/core/middleware
 */
export interface MiddlewareContext {
  // Core request/response
  /**
   * The request as a Web `Request`. Reading its body leaves the body for later middleware files
   * and the route.
   */
  request: MiddlewareRequest;
  response: ServerResponse;
  url: URL;
  /** Request pathname as received: still percent-encoded. */
  pathname: string;
  /**
   * The pathname the router matches: each segment decoded once, as core's
   * `ctx.routePathname`. `.when()` conditions and function matchers also see it,
   * so `/%61dmin` cannot skip a check written for `/admin`. Updated by `rewrite()`.
   */
  readonly routePathname: string;
  searchParams: URLSearchParams;
  method: string;

  // Route information
  params: Record<string, string>;
  route: string;

  // Parent middleware data (for cascading)
  parent?: {
    data: Map<string, any>;
    headers: Record<string, string>;
  };

  // Vite integration
  vite: {
    isDev: boolean;
    hmr: boolean;
    server?: ViteDevServer;
  };

  // Data storage between middleware and pages
  data: Map<string, any>;

  // Helpers
  headers: Map<string, string>;
  cookies: CookieJar;

  // Response state
  _handled: boolean;
  _redirectUrl?: string;
  _rewriteUrl?: string;

  // Actions
  redirect(url: string, status?: number): void;
  rewrite(url: string): void;
  json(data: any, status?: number): void;
  text(content: string, status?: number): void;
  html(content: string, status?: number): void;
}

export type MiddlewareHandler = (
  ctx: MiddlewareContext,
  next: () => Promise<void>,
) => Promise<void> | void;

export interface DiscoveredMiddleware {
  path: string;
  filePath: string;
  module:
    | MiddlewareHandler
    | { build: () => { handlers: MiddlewareHandler[] }; setBasePath?: (path: string) => void };
  config?: MiddlewareConfig;
}

/**
 * Create a cookie jar for managing cookies
 */
function createCookieJar(req: IncomingMessage, res: ServerResponse): CookieJar {
  const cookies = parseCookies(req.headers.cookie);
  // Keep any Set-Cookie an earlier handler already wrote.
  const existing = res.getHeader("Set-Cookie");
  const setCookies = Array.isArray(existing)
    ? existing.map(String)
    : existing === undefined
      ? []
      : [String(existing)];

  return {
    get(name: string): string | undefined {
      return cookies[name];
    },

    set(name: string, value: string, options: CookieOptions = {}): void {
      cookies[name] = value;
      setCookies.push(serializeCookie(name, value, options));
      res.setHeader("Set-Cookie", setCookies);
    },

    delete(name: string, options: CookieOptions = {}): void {
      delete cookies[name];
      // Path and Domain must match the cookie that was set, or the tombstone
      // addresses a different cookie and the original survives.
      setCookies.push(serializeMiddlewareCookieDeletion(name, options));
      res.setHeader("Set-Cookie", setCookies);
    },

    getAll(): Record<string, string> {
      return { ...cookies };
    },
  };
}

/**
 * The Web Request middleware reads for a Node request. The body is read on first use through
 * core's per-request cache, which `farmApi()` and the RSC plugin read too, so reading it here
 * leaves it for the route.
 */
function createMiddlewareRequest(
  req: IncomingMessage,
  url: URL,
  bodySizeLimit: number,
): MiddlewareRequest {
  const method = (req.method || "GET").toUpperCase();
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers: createDevRequestHeaders(req.headers),
  };
  if (method !== "GET" && method !== "HEAD") {
    init.body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const bytes = await readNodeRequestBody(req, bodySizeLimit);
          if (bytes.byteLength > 0) controller.enqueue(new Uint8Array(bytes));
          controller.close();
        },
      },
      // No read ahead: the body is read when middleware reads it, not when the request is made.
      { highWaterMark: 0 },
    );
    init.duplex = "half";
  }
  const request = new Request(url, init);
  Object.defineProperty(request, "socket", {
    value: { remoteAddress: req.socket?.remoteAddress },
  });
  return request as MiddlewareRequest;
}

/**
 * Create a full middleware context. `releaseRequest()` gives later middleware files a request
 * they can read again once one read the body.
 */
function createContext(
  req: IncomingMessage,
  res: ServerResponse,
  bodySizeLimit: number,
  viteServer?: ViteDevServer,
): { ctx: MiddlewareContext; releaseRequest(): void } {
  const url = resolveDevRequestURL(req);
  const headers = new Map<string, string>();
  const data = new Map<string, any>();
  const cookies = createCookieJar(req, res);
  // Made on first use, so middleware that never reads ctx.request pays nothing for it.
  let request: MiddlewareRequest | undefined;

  let handled = false;

  // Mirror @farm.js/core's createContext: a header set on ctx.headers in the
  // same handler that then short-circuits via a helper must still reach the
  // response. The runner's tail flush is unreachable once a helper sets
  // _handled, so each helper applies ctx.headers to res before its writeHead.
  const applyResponseHeaders = () => {
    for (const [key, value] of headers) {
      try {
        res.setHeader(key, value);
      } catch {
        // An invalid optional header must not prevent the response itself
        // from completing.
      }
    }
  };

  const ctx: MiddlewareContext & { routePathname: string } = {
    get request() {
      return (request ??= createMiddlewareRequest(req, ctx.url, bodySizeLimit));
    },
    set request(value: MiddlewareRequest) {
      request = value;
    },
    response: res,
    url,
    pathname: url.pathname,
    // Vite has already removed its base from the URL, so this is the app's path.
    routePathname: canonicalizeRequestPathname(url.pathname),
    searchParams: url.searchParams,
    method: req.method || "GET",
    params: {},
    route: url.pathname,
    vite: {
      isDev: process.env.NODE_ENV !== "production",
      hmr: !!viteServer?.hot,
      server: viteServer,
    },
    data,
    headers,
    cookies,
    _handled: false,

    redirect(redirectUrl: string, status = 307): void {
      if (handled) {
        console.warn("Response already sent, cannot redirect");
        return;
      }

      ctx._redirectUrl = redirectUrl;
      ctx._handled = true;
      handled = true;

      applyResponseHeaders();
      res.writeHead(status, {
        Location: redirectUrl,
        "Content-Type": "text/plain",
      });
      res.end(`Redirecting to ${redirectUrl}`);
    },

    rewrite(rewriteUrl: string): void {
      ctx._rewriteUrl = rewriteUrl;
      // Update the URL for downstream middleware
      const newUrl = new URL(rewriteUrl, `http://${req.headers.host || "localhost"}`);
      ctx.url = newUrl;
      ctx.pathname = newUrl.pathname;
      ctx.routePathname = canonicalizeRequestPathname(newUrl.pathname);
      ctx.searchParams = newUrl.searchParams;
      // Update the original request URL, and make the next ctx.request for it.
      req.url = rewriteUrl;
      request = undefined;
    },

    json(jsonData: any, status = 200): void {
      if (handled) {
        console.warn("Response already sent, cannot send JSON");
        return;
      }

      ctx._handled = true;
      handled = true;

      applyResponseHeaders();
      res.writeHead(status, {
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify(jsonData));
    },

    text(content: string, status = 200): void {
      if (handled) {
        console.warn("Response already sent, cannot send text");
        return;
      }

      ctx._handled = true;
      handled = true;

      applyResponseHeaders();
      res.writeHead(status, {
        "Content-Type": "text/plain",
      });
      res.end(content);
    },

    html(content: string, status = 200): void {
      if (handled) {
        console.warn("Response already sent, cannot send HTML");
        return;
      }

      ctx._handled = true;
      handled = true;

      applyResponseHeaders();
      res.writeHead(status, {
        "Content-Type": "text/html",
      });
      res.end(content);
    },
  };

  return {
    ctx,
    releaseRequest() {
      if (request?.bodyUsed) request = undefined;
    },
  };
}

/**
 * Farm.js Middleware Plugin
 */
export default function farmMiddleware(options: FarmMiddlewareOptions = {}): Plugin {
  const srcDir = options.srcDir ?? "src";
  const debug = options.debug ?? false;
  const bodySizeLimit = resolveFarmServerConfig({
    bodySizeLimit: options.bodySizeLimit,
  }).bodySizeLimit;

  // Middleware cache
  let middlewareCache: Map<string, DiscoveredMiddleware> = new Map();
  let discoveryComplete = false;
  let discoveryPromise: Promise<void> | null = null;

  const log = (message: string) => {
    if (!debug) return;
    try {
      const pc = require("picocolors");
      console.log(pc.dim("[") + pc.bold(pc.blue("FARM")) + pc.dim("]") + " " + pc.gray(message));
    } catch {
      console.log(`[FARM] ${message}`);
    }
  };

  return {
    name: "@farm.js/plugin/middleware",
    enforce: "pre",

    configureServer(server: ViteDevServer) {
      // Discover middleware
      const discoverMiddleware = async (dir: string, routePath: string = "/"): Promise<void> => {
        const fs = await import("fs");
        const path = await import("path");

        if (!fs.existsSync(dir)) return;

        // Check for middleware file
        const extensions = [".ts", ".tsx", ".js", ".jsx"];
        for (const ext of extensions) {
          const middlewareFile = path.join(dir, `middleware${ext}`);
          if (fs.existsSync(middlewareFile)) {
            try {
              const module = await loadFarmDevModule(server, middlewareFile);
              if (module.default) {
                middlewareCache.set(routePath, {
                  path: routePath,
                  filePath: middlewareFile,
                  module: module.default,
                  config: module.config,
                });
                log(`Middleware discovered: ${routePath}`);
              }
            } catch (e: any) {
              log(`Middleware load failed at ${routePath}: ${e.message}`);
            }
            break;
          }
        }

        // Recursively check subdirectories
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (
            entry.isDirectory() &&
            !entry.name.startsWith(".") &&
            !entry.name.startsWith("_") &&
            entry.name !== "api"
          ) {
            const subDir = path.join(dir, entry.name);
            const subRoutePath =
              routePath === "/" ? `/${entry.name}` : `${routePath}/${entry.name}`;
            await discoverMiddleware(subDir, subRoutePath);
          }
        }
      };

      // Initialize discovery
      const initializeDiscovery = async () => {
        const path = await import("path");
        const appDir = path.join(server.config.root, srcDir);
        await discoverMiddleware(appDir);
        discoveryComplete = true;
      };

      discoveryPromise = initializeDiscovery().catch((e) => {
        console.error("[FARM] Middleware discovery error:", e);
      });

      // Execute middleware chain
      const executeMiddleware = async (
        req: IncomingMessage,
        res: ServerResponse,
        pathname: string,
        sharedData?: Map<string, any>,
      ): Promise<boolean> => {
        // Wait for discovery
        if (discoveryPromise && !discoveryComplete) {
          await discoveryPromise;
        }

        // Create the context first: a function matcher in `export const
        // config` receives it, so it has to exist before the filter runs.
        const { ctx, releaseRequest } = createContext(req, res, bodySizeLimit, server);

        // Use shared data if provided
        if (sharedData) {
          for (const [key, value] of sharedData) {
            ctx.data.set(key, value);
          }
        }

        // Find applicable middleware (cascading from root to specific). The
        // directory path decides the subtree; `export const config` then
        // narrows it, using core's own matcher so a matcher/exclude behaves
        // here exactly as it does in the production runner.
        const applicable = Array.from(middlewareCache.values())
          .filter(
            (mw) =>
              middlewareMatchesPath(pathname, mw.path) &&
              (!mw.config || matchesMiddlewareConfig(pathname, mw.config, ctx as never).matched),
          )
          .sort((a, b) => a.path.split("/").length - b.path.split("/").length);

        if (applicable.length === 0) return false;

        const startTime = Date.now();
        const method = req.method || "GET";

        // Log middleware execution in the same format as @farm.js/core
        const pc = getColors();
        const logMsg = [
          pc.dim("[") + pc.bold(pc.blue("FARM")) + pc.dim("]"),
          pc.dim("[") + pc.bold(pc.magenta("MIDDLEWARE")) + pc.dim("]"),
          pc.dim("[") + pc.bold(pc.white(method.padEnd(3))) + pc.dim("]"),
          pc.gray("Executing middleware: "),
          pc.gray(pathname),
          pc.dim(` (${applicable.length} middleware)`),
        ].join(" ");
        console.log(logMsg);

        for (const mw of applicable) {
          const middleware = mw.module;

          try {
            // Handle middleware chain object (has .build method)
            if (middleware && typeof middleware === "object" && "build" in middleware) {
              if (typeof (middleware as any).setBasePath === "function") {
                (middleware as any).setBasePath(mw.path);
              }
              const built = (middleware as any).build();
              const handlers = built.handlers || [];

              let handlerIndex = 0;
              const executeNext = async (): Promise<void> => {
                if (handlerIndex < handlers.length) {
                  const handler = handlers[handlerIndex++];
                  await handler(ctx, executeNext);
                }
              };

              await executeNext();
            } else if (typeof middleware === "function") {
              // Plain middleware function
              await middleware(ctx, async () => {});
            }
          } catch (error) {
            // A body over the size limit answers as the route would (413), as in core.
            const response = createFarmRequestBodyErrorResponse(error);
            if (!response || res.headersSent) throw error;
            await sendWebResponse(res, response);
            return true;
          }

          // Check if response was sent
          if (ctx._handled || res.headersSent || res.writableEnded) {
            return true;
          }
          releaseRequest();
        }

        // Apply collected headers to response
        for (const [key, value] of ctx.headers) {
          try {
            res.setHeader(key, value);
          } catch (e) {}
        }

        // Store middleware data on request for pages to access
        (req as any).__FARM_MIDDLEWARE_DATA__ = Object.fromEntries(ctx.data);

        // Log middleware completion
        const duration = Date.now() - startTime;
        const pc2 = getColors();
        const completeLogMsg = [
          pc2.dim("[") + pc2.bold(pc2.blue("FARM")) + pc2.dim("]"),
          pc2.dim("[") + pc2.bold(pc2.magenta("MIDDLEWARE")) + pc2.dim("]"),
          pc2.dim("[") + pc2.bold(pc2.white(method.padEnd(3))) + pc2.dim("]"),
          pc2.gray("Completed"),
          pc2.gray(pathname),
          pc2.dim(`(${duration}ms)`),
        ].join(" ");
        console.log(completeLogMsg);

        return false;
      };

      // Expose middleware execution for other plugins
      (server as any).__farmMiddleware__ = {
        execute: executeMiddleware,
        getCache: () => middlewareCache,
        isReady: () => discoveryComplete,
        waitForDiscovery: () => discoveryPromise,
      };

      // Add middleware to handle requests
      return () => {
        server.middlewares.use(
          _withAfterNodeMiddleware(async (req, res, next) => {
            // Run middleware for the URL the client sent, not Vite's SPA
            // fallback rewrite, then hand Vite its rewrite back so it still
            // serves the HTML shell (unless middleware rewrote the request).
            const fallbackUrl = req.url;
            const requestedUrl = resolveViteHtmlFallbackUrl(req, server.config.base);
            if (requestedUrl) req.url = requestedUrl;
            const passThrough = (error?: unknown) => {
              if (requestedUrl && req.url === requestedUrl) req.url = fallbackUrl;
              return error === undefined ? next() : next(error);
            };
            const pathname = resolveDevRequestURL(req).pathname;

            // Skip Vite internal requests and real static assets. Dotted
            // paths that don't map to a file on disk are app routes (route
            // segments may contain dots) and must still run middleware.
            if (
              pathname.startsWith("/@") ||
              pathname.startsWith("/__") ||
              pathname.startsWith("/node_modules") ||
              (pathname.includes(".") &&
                !pathname.endsWith("/") &&
                devServableFileExists(pathname, [server.config.publicDir, server.config.root]))
            ) {
              return passThrough();
            }

            // @farm.js/plugin/api runs middleware itself for the requests it
            // serves, because it may be registered ahead of this hook. Running
            // it here as well executed every middleware twice per API request.
            if ((server as any).__farmApi__ && pathname.startsWith("/api/")) {
              return passThrough();
            }

            try {
              // Execute middleware
              const middlewareData = new Map<string, any>();
              const handled = await executeMiddleware(
                req as IncomingMessage,
                res as ServerResponse,
                pathname,
                middlewareData,
              );
              if (handled) {
                return;
              }
            } catch (e) {
              // Fail the request, as core's dev server does. Carrying on would
              // render the page a throwing auth check was meant to protect.
              console.error("[FARM] Middleware error:", e);
              // Vite's error page reports it, kept out of caches like core's.
              if (!res.headersSent) res.setHeader("Cache-Control", "private, no-store");
              return passThrough(e);
            }

            passThrough();
          }),
        );
      };
    },

    async handleHotUpdate({ file, server, modules }) {
      const fileName = file.split("/").pop() || "";
      if (fileName.startsWith("middleware.")) {
        log(`Middleware updated: ${fileName}`);

        // Invalidate the module in Vite's module graph
        for (const mod of modules) {
          server.moduleGraph.invalidateModule(mod);
        }

        // Find and update the cached middleware
        for (const [routePath, mw] of middlewareCache.entries()) {
          if (mw.filePath === file) {
            try {
              // Reload the module
              const module = await loadFarmDevModule(server, file);
              if (module.default) {
                middlewareCache.set(routePath, {
                  path: routePath,
                  filePath: file,
                  module: module.default,
                  config: module.config,
                });
                log(`Middleware reloaded: ${routePath}`);
              }
            } catch (e: any) {
              log(`Middleware reload failed: ${e.message}`);
            }
            break;
          }
        }

        // Also check if this is a new middleware file not yet in cache
        if (!Array.from(middlewareCache.values()).some((mw) => mw.filePath === file)) {
          try {
            const path = await import("path");
            const srcPath = path.join(server.config.root, srcDir);
            const relativePath = file
              .replace(srcPath, "")
              .replace(/\/middleware\.(ts|tsx|js|jsx)$/, "");
            const routePath = relativePath === "" ? "/" : relativePath;

            const module = await loadFarmDevModule(server, file);
            if (module.default) {
              middlewareCache.set(routePath, {
                path: routePath,
                filePath: file,
                module: module.default,
                config: module.config,
              });
              log(`New middleware discovered: ${routePath}`);
            }
          } catch (e: any) {
            log(`New middleware load failed: ${e.message}`);
          }
        }

        server.ws.send({ type: "full-reload", path: "*" });
        return [];
      }
    },
  };
}

export { farmMiddleware };
