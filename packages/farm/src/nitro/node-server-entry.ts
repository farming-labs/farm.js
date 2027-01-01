import type { Rollup } from "vite";
import type { ResolvedFarmServerConfig } from "../server-http";

/**
 * Build the entry for a desktop shell instead of a public server. The module then starts
 * nothing on import: it exports `start()`, binds 127.0.0.1 on an OS-assigned port, puts the
 * desktop guard in front of every request, and reports the bound port.
 */
export interface FarmDesktopServerEntryOptions {
  /** The app's basePath; the handshake URL lives under it. */
  basePath: string;
  /** Module that exports `createFarmDesktopGuard`. */
  guardModule: string;
}

export interface FarmNodeServerEntryOptions {
  nitroEntryFile: string;
  directEntryFile?: string;
  nodeAdapterModule: string;
  server: ResolvedFarmServerConfig;
  websocketAdapterModule: string;
  basePath?: string;
  desktop?: FarmDesktopServerEntryOptions;
  directFetch?: boolean;
}

export interface FarmBunServerEntryOptions {
  nitroEntryFile: string;
  /** srvx's Bun adapter, as Nitro's bun preset resolves it. */
  bunAdapterModule: string;
  server: ResolvedFarmServerConfig;
  websocketAdapterModule: string;
  desktop?: FarmDesktopServerEntryOptions;
}

/** The module that sets NODE_ENV in a server components build, whose entry keeps it external. */
export const FARM_NODE_ENV_MODULE_FILE = "farm-node-env.mjs";

/**
 * The production server's NODE_ENV, as `next start` sets it: "production" unless the deployment
 * set its own. Packages read it at runtime (a dev-only devtools panel, say) where the build left
 * `process.env.NODE_ENV` in place, and must agree with the browser bundle's inlined value.
 */
export const FARM_NODE_ENV_MODULE_SOURCE = `if (!process.env.NODE_ENV) process.env.NODE_ENV = "production";\n`;

/** Imported first by a desktop entry: `platform()` reads it from any module, the app's included. */
export const FARM_DESKTOP_ENV_MODULE_FILE = "farm-desktop-env.mjs";
export const FARM_DESKTOP_ENV_MODULE_SOURCE = `process.env.FARM_PLATFORM = "desktop";\n${FARM_NODE_ENV_MODULE_SOURCE}`;

/**
 * Keeps the desktop environment module in the server. The entry only imports it to run it, and it
 * is written in the app's folder, where a `sideEffects` field in the app's `package.json` tells the
 * bundler to drop it.
 */
export function createFarmDesktopEnvPlugin(): Rollup.Plugin {
  return {
    name: "farm-desktop-env",
    transform: {
      filter: { id: /[\\/]farm-desktop-env\.mjs$/ },
      handler: (code: string) => ({ code, map: null, moduleSideEffects: true }),
    },
  };
}

/**
 * The built server that Nitro emits, moved aside so `index.mjs` can be the launcher below.
 * Hosts keep invoking `node .output/server/index.mjs`, as `nitro.json` records.
 */
export const FARM_SERVER_MODULE_FILE = "farm-server.mjs";

/** Where the launcher keeps V8's code cache, inside the build output it belongs to. */
export const FARM_COMPILE_CACHE_DIR = ".compile-cache";

/**
 * The production entry, which primes V8's on-disk code cache before loading the server.
 *
 * Every start otherwise recompiles the whole server bundle from source, and a React app's
 * SSR bundle is around half a megabyte of it. `enableCompileCache` reads V8's bytecode from
 * next to the output instead: measured on a built React starter, importing the SSR bundle drops
 * from 17.1 ms to 9.2 ms and boot to a first rendered page from 95.2 ms to 88.2 ms. `farm build`
 * fills the cache (see `FARM_COMPILE_CACHE_WARM_SOURCE`), and the server adds what it compiles.
 *
 * A portable cache keys entries by their path inside the folder, so the build's entries still
 * match once the output is copied elsewhere. Node 22 takes only a directory and keys them by
 * absolute path, which a Docker image that copies the output to the same path still matches.
 *
 * The server import has to stay dynamic. Static imports are compiled before any statement
 * in this module runs, so a cache enabled beside one is never consulted -- it writes no
 * entries at all.
 *
 * NODE_ENV is set here for the same reason. Packages read it while they load, and the bundled
 * server evaluates the app's chunks before any statement of its own entry.
 *
 * Nothing here can fail the server: Node validates each entry against the source and its
 * own version, and a stale, corrupt, unwritable or missing cache just compiles as before.
 *
 * An error while the server loads, such as an integration's missing key, stays fatal. Node prints
 * the source line of an uncaught error before the error itself, and a line of the minified bundle
 * can be over 100 KB: a pipe, which is how hosts collect logs, takes the first 64 KB, so the error
 * was missing. The launcher prints the error alone, unless the app handles uncaught errors.
 */
export function createFarmCompileCacheLauncher(serverModuleFile: string): string {
  return `import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

${FARM_NODE_ENV_MODULE_SOURCE}
// A deployment that set NODE_COMPILE_CACHE itself already chose a location.
if (!process.env.NODE_COMPILE_CACHE) {
  try {
    const { enableCompileCache } = await import("node:module");
    const directory = join(dirname(fileURLToPath(import.meta.url)), ${JSON.stringify(FARM_COMPILE_CACHE_DIR)});
    try {
      enableCompileCache?.({ directory, portable: true });
    } catch {
      // Node 22 takes the directory alone.
      enableCompileCache?.(directory);
    }
  } catch {
    // Node without the API, or an output directory it cannot write: start uncached.
  }
}

let farmServer;
try {
  farmServer = await import(${JSON.stringify(`./${serverModuleFile}`)});
} catch (error) {
  if (process.listenerCount("uncaughtException") === 0) {
    process.once("uncaughtException", (uncaught) => {
      console.error(uncaught);
      process.exit(1);
    });
  }
  throw error;
}

// The built server starts on import and exports a placeholder default. Pass it through so
// the entry's module shape is the one Nitro emitted.
export default farmServer.default;
`;
}

/**
 * Run at build time as `node --input-type=module --eval <source>`: writes V8's code cache for every
 * module of the built server, enabled as the launcher enables it, without running any of the server.
 *
 * The server's folder arrives on stdin, so the build can start this process while it still bundles.
 * Until then it loads `node:http`, which every server imports and which takes longest to load. If
 * stdin ends without a folder, the build ended before it had a server.
 *
 * Each module is imported behind a module that throws. Node compiles a module and everything it
 * imports statically while linking it, before any of it runs, and evaluation stops at the module
 * that throws, which comes first. Chunks the server only loads lazily are listed too. One that
 * cannot load, such as a chunk that imports an optional package the app never installed, is
 * skipped on its own. The result is the last line of output, as JSON.
 */
export const FARM_COMPILE_CACHE_WARM_SOURCE = `import { readdirSync, realpathSync } from "node:fs";
import { constants, enableCompileCache, flushCompileCache } from "node:module";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const http = import("node:http");
let input = "";
for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
if (!input) process.exit(0);
await http;

// Node loads modules by their real path, as it loads the launcher. A portable entry is keyed by
// its path from the cache folder, so a folder reached through a symlink would key every entry
// differently from the server that reads it.
const serverDir = realpathSync(input);
const directory = join(serverDir, ${JSON.stringify(FARM_COMPILE_CACHE_DIR)});
let portable = true;
let enabled;
try {
  enabled = enableCompileCache({ directory, portable: true });
} catch {
  portable = false;
  enabled = enableCompileCache(directory);
}
if (enabled.status !== constants.compileCacheStatus.ENABLED) {
  const status = enabled.status === constants.compileCacheStatus.DISABLED ? "off" : "failed";
  console.log(JSON.stringify({ status, reason: enabled.message ?? "" }));
  process.exit(0);
}

const files = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // Packages load through the chunks that import them; the cache folder holds no code.
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const file = join(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (/\\.m?js$/.test(entry.name)) files.push(file);
  }
};
walk(serverDir);
// The launcher compiles before it enables the cache, so its own entry would never be read.
const launcher = join(serverDir, "index.mjs");

const STOP = "farm:compile-only";
const stop = "data:text/javascript," + encodeURIComponent("throw new Error(" + JSON.stringify(STOP) + ");");
let modules = 0;
const skipped = [];
for (const file of files.sort()) {
  if (file === launcher) continue;
  const root = "import " + JSON.stringify(stop) + ";\\nimport " + JSON.stringify(pathToFileURL(file).href) + ";\\n";
  try {
    await import("data:text/javascript," + encodeURIComponent(root));
  } catch (error) {
    if (error?.message === STOP) modules++;
    else skipped.push(relative(serverDir, file));
  }
}
flushCompileCache();
console.log(JSON.stringify({ status: "compiled", modules, skipped, portable }));
`;

/** The line a desktop entry run as its own process prints once it listens. */
export const FARM_DESKTOP_READY_PREFIX = "farm:ready ";

const nodeServerSource = (
  desktop: boolean,
  directFetch: boolean,
  websocketAdapterModule: string,
) => `const socketPath = process.env.NITRO_UNIX_SOCKET;
const server = serve({
  manual: true,
  silent: true,
  gracefulShutdown: false,
  port,
  hostname: host,
  node: socketPath ? { path: socketPath } : undefined,
  tls: cert && key ? { cert, key } : undefined,
  fetch: ${
    directFetch
      ? "(request) => loadNitroFallback().then((fb) => fb.nitroApp.fetch(request))"
      : desktop
        ? "(request) => farmDesktopGuard(request) ?? nitroApp.fetch(request)"
        : "nitroApp.fetch"
  },
  plugins: [...tracingSrvxPlugins],
});
const nodeServer = server.node?.server;
if (!nodeServer) throw new Error("[Farm] Nitro did not create a Node server");

nodeServer.headersTimeout = farmServerConfig.headersTimeout;
nodeServer.requestTimeout = farmServerConfig.requestTimeout;
nodeServer.keepAliveTimeout = farmServerConfig.keepAliveTimeout;

let isShuttingDown = false;${
  directFetch && !desktop
    ? `
const activeResponses = new Set();
const srvxRequestListener = server.node.handler;
const farmPublicPaths = collectFarmPublicAssetPaths();
const invalidHostUrl = /^https?:\\/\\/_invalid_(?=[:/])/;
if (srvxRequestListener && tracingSrvxPlugins.length === 0) {
  nodeServer.off("request", srvxRequestListener);
  nodeServer.on("request", (req, res) => {
    if (isShuttingDown) {
      res.once("finish", () => nodeServer.closeIdleConnections?.());
    }
    const rawUrl = req.url || "/";
    if (rawUrl.charCodeAt(0) !== 47 || req.headers.upgrade) {
      return srvxRequestListener(req, res);
    }
    const qIdx = rawUrl.indexOf("?");
    const rawPathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
    if (
      rawPathname.indexOf("%") !== -1 ||
      farmPublicPaths.has(rawPathname) ||
      (rawPathname.length > 1 &&
        rawPathname.charCodeAt(rawPathname.length - 1) === 47 &&
        farmPublicPaths.has(rawPathname.slice(0, -1)))
    ) {
      return srvxRequestListener(req, res);
    }
    // App code (middleware, server functions, plugin runtime hooks) gets this request and may
    // copy or forward it, which new Request() and fetch() refuse for srvx's lazy wrapper.
    let request;
    try {
      const srvxReq = new NodeRequest({ req, res });
      request = srvxReq._request || srvxReq;
      // Newer srvx replaces a Host it refuses with "_invalid_" instead of throwing. That includes
      // hosts a URL can hold, such as "example.com.", so only refuse the ones it can't.
      if (
        invalidHostUrl.test(request.url) &&
        !URL.canParse("http://" + (req.headers.host || req.headers[":authority"]))
      ) {
        throw new TypeError("Invalid Host header");
      }
    } catch {
      // A Web Request can't be a TRACE, nor have a Host such as "example.com:99999" in its URL.
      res.statusCode = req.method === "TRACE" ? 501 : 400;
      res.end();
      return;
    }
    activeResponses.add(res);
    let pending;
    try {
      pending = farmDirectFetch(request, req, res, server.waitUntil);
    } catch (error) {
      activeResponses.delete(res);
      sendFarmDirectErrorResponse(res, error);
      return;
    }
    if (typeof pending?.then === "function") {
      pending.then(
        (response) =>
          sendFarmDirectResponse(
            req,
            res,
            response,
            activeResponses,
            nodeServer,
            () => isShuttingDown,
          ),
        (error) => {
          activeResponses.delete(res);
          sendFarmDirectErrorResponse(res, error);
        },
      );
    } else {
      sendFarmDirectResponse(req, res, pending, activeResponses, nodeServer, () => isShuttingDown);
    }
  });
}`
    : `
nodeServer.on("request", (_request, response) => {
  response.once("finish", () => {
    if (isShuttingDown) nodeServer.closeIdleConnections?.();
  });
});`
}

if (import.meta._websocket) {
  ${directFetch ? `const [{ default: wsAdapter }, { resolveWebsocketHooks }] = await Promise.all([\n    import(${JSON.stringify(websocketAdapterModule)}),\n    loadNitroFallback(),\n  ]);` : ""}
  const { handleUpgrade } = wsAdapter({ resolve: resolveWebsocketHooks });
  nodeServer.on("upgrade", (request, socket, head) => {${
    desktop
      ? `
    const blocked = farmDesktopGuard({
      method: request.method || "GET",
      url: request.url || "/",
      headers: { get: (name) => [request.headers[name]].flat()[0] ?? null },
    });
    if (blocked) {
      socket.end("HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n");
      return;
    }`
      : ""
  }
    handleUpgrade(
      request,
      socket,
      head,
      new NodeRequest({ req: request, upgrade: { socket, head } }),
    );
  });
}
`;

// Bun.serve's graceful stop waits for in-flight requests and closes idle keep-alive
// connections itself.
//
// Bun also closes a connection after 10 seconds without traffic, even while its handler is
// still working or its streamed response is waiting for the next chunk, so an event stream or
// a slow handler is cut off. Node never times out a response. Once Bun hands a request over,
// lift the limit for that request; connections that send no request keep Bun's.
const bunServerSource = (
  desktop: boolean,
) => `const ws = import.meta._websocket ? wsAdapter({ resolve: resolveWebsocketHooks }) : undefined;
const farmFetch = (request) => {
  request.runtime.bun.server.timeout(request, 0);
  return nitroApp.fetch(request);
};
const server = serve({
  manual: true,
  silent: true,
  gracefulShutdown: false,
  port,
  hostname: host,
  tls: cert && key ? { cert, key } : undefined,
  fetch: ${
    desktop
      ? `(request) =>
    farmDesktopGuard(request) ??
    (import.meta._websocket && request.headers.get("upgrade") === "websocket"
      ? ws.handleUpgrade(request, request.runtime.bun.server)
      : farmFetch(request))`
      : `import.meta._websocket
    ? (request) =>
        request.headers.get("upgrade") === "websocket"
          ? ws.handleUpgrade(request, request.runtime.bun.server)
          : farmFetch(request)
    : farmFetch`
  },
  bun: { websocket: import.meta._websocket ? ws?.websocket : undefined },
  plugins: [...tracingSrvxPlugins],
});

let isShuttingDown = false;
`;

/** Generate the long-running Node adapter entry while retaining Nitro's routing runtime. */
export function createFarmNodeServerEntry(options: FarmNodeServerEntryOptions): string {
  return createFarmServerEntry({
    ...options,
    runtime: "node",
    adapterModule: options.nodeAdapterModule,
  });
}

/**
 * Generate the Bun adapter entry. Nitro's own bun entry leaves shutdown to srvx, which
 * ignores Farm's lifecycle and timeout and keeps an idle server alive for a second after
 * SIGTERM; this entry shuts down as the Node one does.
 */
export function createFarmBunServerEntry(options: FarmBunServerEntryOptions): string {
  return createFarmServerEntry({
    ...options,
    runtime: "bun",
    adapterModule: options.bunAdapterModule,
  });
}

function createFarmServerEntry(options: {
  runtime: "node" | "bun";
  adapterModule: string;
  nitroEntryFile: string;
  directEntryFile?: string;
  server: ResolvedFarmServerConfig;
  websocketAdapterModule: string;
  basePath?: string;
  desktop?: FarmDesktopServerEntryOptions;
  directFetch?: boolean;
}): string {
  const serverConfig = JSON.stringify(options.server);
  const nitroEntryImport = `./${options.nitroEntryFile.replace(/^\.\//, "")}`;
  const directEntryImport = options.directEntryFile
    ? `./${options.directEntryFile.replace(/^\.\//, "")}`
    : nitroEntryImport;
  const node = options.runtime === "node";
  const desktop = options.desktop;
  const directFetch = node && !desktop && options.directFetch === true;
  const basePathLiteral = JSON.stringify(options.basePath || "/");
  // The launcher sets NODE_ENV for a Node server. A desktop shell loads this entry without one.
  const envModule = desktop ? `import "./${FARM_DESKTOP_ENV_MODULE_FILE}";\n` : "";

  return `
${envModule}import "#nitro/virtual/polyfills";
import { ${node ? "NodeRequest, " : ""}serve } from ${JSON.stringify(options.adapterModule)};
${
  directFetch
    ? `import { tracingSrvxPlugins } from "#nitro/virtual/tracing";
import { farmDirectFetch, farmPrepareNativeRoutes, farmProductionLifecycle } from ${JSON.stringify(directEntryImport)};`
    : `import wsAdapter from ${JSON.stringify(options.websocketAdapterModule)};
import { resolveWebsocketHooks, useNitroApp, useNitroHooks } from "#nitro/runtime/app";
import { useRuntimeConfig } from "#nitro/runtime/runtime-config";
import { trapUnhandledErrors } from "#nitro/runtime/error/hooks";
import { setupCloseHooks } from "#nitro/runtime/shutdown";
import { startScheduleRunner } from "#nitro/runtime/task";
import { tracingSrvxPlugins } from "#nitro/virtual/tracing";
import { farmPrepareNativeRoutes, farmProductionLifecycle } from ${JSON.stringify(nitroEntryImport)};`
}${
    directFetch
      ? `
import { existsSync as farmExistsSync, readdirSync as farmReaddirSync } from "node:fs";
import { dirname as farmDirname, join as farmJoin } from "node:path";
import { fileURLToPath as farmFileURLToPath } from "node:url";

function collectFarmPublicAssetPaths() {
  const paths = new Set();
  const publicDir = farmJoin(farmDirname(farmFileURLToPath(import.meta.url)), "..", "public");
  if (!farmExistsSync(publicDir)) return paths;
  const visit = (dir, prefix) => {
    for (const entry of farmReaddirSync(dir, { withFileTypes: true })) {
      const fullPath = farmJoin(dir, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath, prefix + "/" + entry.name);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        let name = entry.name;
        if (name.endsWith(".gz") || name.endsWith(".br")) name = name.slice(0, -3);
        else if (name.endsWith(".zst")) name = name.slice(0, -4);
        const assetPath = prefix + "/" + name;
        paths.add(assetPath);
        if (name === "index.html") {
          paths.add(prefix || "/");
          if (prefix) paths.add(prefix + "/");
        }
      }
    }
  };
  visit(publicDir, "");
  return paths;
}

const UNSAFE_STATUS_TEXT_RE = /[^\\t\\u0020-\\u007E\\u0080-\\u00FF]/g;
function sendFarmDirectErrorResponse(res, error) {
  console.error("[Farm] Unhandled error in fetch handler:", error);
  if (!res.writableEnded) {
    if (res.headersSent) res.destroy();
    else {
      res.statusCode = 500;
      if (res.req?.httpVersion !== "2.0") res.statusMessage = "";
      res.end();
    }
  }
}

function writeFarmDirectHead(res, status, statusText, headers) {
  if (res.headersSent) return;
  if (res.req?.httpVersion === "2.0") {
    res.writeHead(status, headers);
  } else {
    const safeText =
      typeof statusText === "string" && statusText
        ? statusText.replace(UNSAFE_STATUS_TEXT_RE, "")
        : statusText;
    res.writeHead(status, safeText, headers);
  }
}

function sendFarmDirectResponse(req, res, response, activeResponses, nodeServer, getShuttingDown) {
  if (!response) {
    activeResponses.delete(res);
    res.statusCode = 500;
    res.end();
    if (getShuttingDown()) nodeServer.closeIdleConnections?.();
    return;
  }
  try {
    if (typeof response._toNodeResponse === "function") {
      const nodeRes = response._toNodeResponse();
      if (nodeRes.body != null) {
        if (nodeRes.body instanceof ReadableStream) {
          writeFarmDirectHead(res, nodeRes.status, nodeRes.statusText, nodeRes.headers);
          streamFarmDirectBody(nodeRes.body, res, activeResponses, nodeServer, getShuttingDown);
          return;
        }
        if (typeof nodeRes.body.pipe === "function") {
          writeFarmDirectHead(res, nodeRes.status, nodeRes.statusText, nodeRes.headers);
          nodeRes.body.pipe(res);
          res.once("close", () => {
            activeResponses.delete(res);
            if (getShuttingDown()) nodeServer.closeIdleConnections?.();
          });
          return;
        }
        writeFarmDirectHead(res, nodeRes.status, nodeRes.statusText, nodeRes.headers);
        if (req.method === "HEAD") res.end();
        else res.end(nodeRes.body);
      } else {
        writeFarmDirectHead(res, nodeRes.status, nodeRes.statusText, nodeRes.headers);
        res.end();
      }
      activeResponses.delete(res);
      if (getShuttingDown()) nodeServer.closeIdleConnections?.();
      return;
    }
    const headerPairs = [];
    for (const [k, v] of response.headers) headerPairs.push(k, v);
    writeFarmDirectHead(res, response.status, response.statusText, headerPairs);
    if (req.method === "HEAD" || !response.body) {
      res.end();
      activeResponses.delete(res);
      if (getShuttingDown()) nodeServer.closeIdleConnections?.();
      return;
    }
    streamFarmDirectBody(response.body, res, activeResponses, nodeServer, getShuttingDown);
  } catch (error) {
    activeResponses.delete(res);
    sendFarmDirectErrorResponse(res, error);
  }
}

function waitForFarmDirectDrain(res) {
  if (res.destroyed || res.writableEnded) return false;
  return new Promise((resolve) => {
    const settle = (writable) => {
      res.off("drain", onDrain);
      res.off("close", onDisconnect);
      res.off("error", onDisconnect);
      resolve(writable);
    };
    const onDrain = () => settle(true);
    const onDisconnect = () => settle(false);
    res.once("drain", onDrain);
    res.once("close", onDisconnect);
    res.once("error", onDisconnect);
  });
}

async function streamFarmDirectBody(body, res, activeResponses, nodeServer, getShuttingDown) {
  const reader = body.getReader();
  let aborted = false;
  const onClose = () => {
    if (aborted) return;
    aborted = true;
    reader.cancel().catch(() => {});
  };
  res.once("close", onClose);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || aborted || res.destroyed) break;
      if (value && value.byteLength > 0 && !res.write(value)) {
        if (aborted || !(await waitForFarmDirectDrain(res))) {
          onClose();
          break;
        }
      }
    }
  } catch (error) {
    if (!aborted) sendFarmDirectErrorResponse(res, error);
  } finally {
    res.off("close", onClose);
    if (aborted) reader.releaseLock();
    activeResponses.delete(res);
    if (!aborted && !res.writableEnded && !res.destroyed) res.end();
    if (getShuttingDown()) nodeServer.closeIdleConnections?.();
  }
}
`
      : ""
  }${
    desktop
      ? `
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createFarmDesktopGuard } from ${JSON.stringify(desktop.guardModule)};
${DESKTOP_START_SOURCE}
async function startFarmDesktopServer(options) {
let farmDesktopBoundPort;
const farmDesktopGuard = createFarmDesktopGuard({
  secret: options.secret,
  handshakeToken: options.handshakeToken,
  basePath: ${JSON.stringify(desktop.basePath)},
  port: () => farmDesktopBoundPort,
});
if (typeof options.dataDir !== "string" || !options.dataDir) {
  throw new TypeError("[Farm] start() needs dataDir, the directory appDataDir() returns.");
}
process.env.FARM_DESKTOP_DATA_DIR = options.dataDir;`
      : ""
  }

const farmServerConfig = ${serverConfig};
const shutdownConfig = {
  disabled: Boolean(process.env.NITRO_SHUTDOWN_DISABLED),
  signals: (process.env.NITRO_SHUTDOWN_SIGNALS || "SIGTERM SIGINT")
    .split(" ")
    .map((signal) => signal.trim())
    .filter(Boolean),
  // Read, never written back: a runtime with a permission model, such as Ruld, refuses a write
  // to a variable it was not told to grant, and the server would stop before it listened.
  timeout:
    Number.parseInt(
      process.env.NITRO_SHUTDOWN_TIMEOUT || String(farmServerConfig.gracefulShutdownTimeout),
      10,
    ) || 30000,
  forceExit: !process.env.NITRO_SHUTDOWN_NO_FORCE_EXIT,
};

${
  directFetch
    ? `let farmLifecycleClosePromise;
function closeFarmLifecycleOnce(reason) {
  return (farmLifecycleClosePromise ||= Promise.resolve().then(() => farmProductionLifecycle.close(reason)));
}
let nitroFallbackPromise;
let nitroFallbackLoaded;
function loadNitroFallback() {
  return (nitroFallbackPromise ||= Promise.all([
    import("#nitro/runtime/app"),
    import("#nitro/runtime/runtime-config"),
  ]).then(([appMod, rcMod]) => {
    const nitroApp = appMod.useNitroApp();
    appMod.useNitroHooks().hook("close", async () => {
      try {
        await closeFarmLifecycleOnce("production-server-closed");
      } catch (error) {
        process.exitCode = 1;
        throw error;
      }
    });
    nitroFallbackLoaded = {
      resolveWebsocketHooks: appMod.resolveWebsocketHooks,
      useNitroHooks: appMod.useNitroHooks,
      useRuntimeConfig: rcMod.useRuntimeConfig,
      nitroApp,
    };
    return nitroFallbackLoaded;
  }));
}
if (tracingSrvxPlugins.length > 0) {
  await loadNitroFallback();
}`
    : `const nitroApp = useNitroApp();
useNitroHooks().hook("close", async () => {
  try {
    await farmProductionLifecycle.close("production-server-closed");
  } catch (error) {
    process.exitCode = 1;
    throw error;
  }
});`
}

let startupSignal;
let resolveStartupSignal;
const startupSignalPromise = new Promise((resolve) => {
  resolveStartupSignal = resolve;
});
const startupSignalListeners = new Map();
if (!shutdownConfig.disabled) {
  for (const signal of shutdownConfig.signals) {
    const listener = (receivedSignal) => {
      if (!startupSignal) {
        startupSignal = receivedSignal;
        resolveStartupSignal(receivedSignal);
      }
      farmProductionLifecycle.beginDrain(receivedSignal);
    };
    startupSignalListeners.set(signal, listener);
    process.once(signal, listener);
  }
}

try {
  await Promise.race([
    Promise.resolve()
      .then(() => farmProductionLifecycle.start())
      .then(() => farmPrepareNativeRoutes()),
    startupSignalPromise,
  ]);
} catch (error) {
  await farmProductionLifecycle.close("production-start-failed").catch((closeError) => {
    console.error("[Farm] Runtime cleanup after startup failure failed:", closeError);
  });
  throw error;
} finally {
  for (const [signal, listener] of startupSignalListeners) {
    process.removeListener(signal, listener);
  }
}

if (startupSignal) {
  let startupCloseTimer;
  const startupCloseCompleted = await Promise.race([
    Promise.resolve()
      .then(() => farmProductionLifecycle.close(startupSignal))
      .then(
        () => true,
        (error) => {
          console.error("[Farm] Runtime shutdown during startup failed:", error);
          process.exitCode = 1;
          return true;
        },
      ),
    new Promise((resolve) => {
      startupCloseTimer = setTimeout(() => resolve(false), farmServerConfig.gracefulShutdownTimeout);
    }),
  ]);
  clearTimeout(startupCloseTimer);
  if (!startupCloseCompleted) {
    console.warn("[Farm] Runtime startup did not settle before shutdown; forcing cleanup");
    let forcedCloseTimer;
    const forcedCloseCompleted = await Promise.race([
      Promise.resolve()
        .then(() => farmProductionLifecycle.forceClose(startupSignal))
        .then(
          () => true,
          (error) => {
            console.error("[Farm] Forced runtime shutdown during startup failed:", error);
            process.exitCode = 1;
            return true;
          },
        ),
      new Promise((resolve) => {
        forcedCloseTimer = setTimeout(
          () => resolve(false),
          farmServerConfig.gracefulShutdownTimeout,
        );
      }),
    ]);
    clearTimeout(forcedCloseTimer);
    if (!forcedCloseCompleted) {
      console.error("[Farm] Forced runtime shutdown during startup timed out");
      process.exitCode = 1;
    }
  }
  process.exit(process.exitCode || 0);
}

${
  desktop
    ? `// The shell picks the address. HOST and PORT from the user's environment never apply.
const cert = undefined;
const key = undefined;
const port = options.port ?? 0;
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new TypeError("[Farm] start() port must be an integer from 0 to 65535.");
}
const host = options.host || "127.0.0.1";`
    : `const cert = process.env.NITRO_SSL_CERT;
const key = process.env.NITRO_SSL_KEY;
const configuredPort = Number(process.env.NITRO_PORT?.trim() || process.env.PORT?.trim() || 3000);
// PORT=0 asks the operating system for a free port, as srvx does; "Listening on" names it.
const port = Number.isFinite(configuredPort) && configuredPort >= 0 ? configuredPort : 3000;
const host = process.env.NITRO_HOST || process.env.HOST;`
}
${node ? nodeServerSource(Boolean(desktop), directFetch, options.websocketAdapterModule) : bunServerSource(Boolean(desktop))}
${
  directFetch
    ? `let directCloseHooksPromise;
const closeDirectServer = server.close.bind(server);
server.close = (closeActiveConnections) =>
  closeDirectServer(closeActiveConnections).finally(() => {
    directCloseHooksPromise ||= (
      nitroFallbackPromise
        ? loadNitroFallback().then((fb) => fb.useNitroHooks().callHook("close"))
        : closeFarmLifecycleOnce("production-server-closed")
    ).catch((error) => {
      // A shutdown that failed (an instrumentation shutdown(), a storage flush) exits non-zero,
      // as the Nitro close hook makes it, so a supervisor sees the failure.
      process.exitCode = 1;
      console.error("[nitro] Error while calling \`close\` hooks:", error);
    });
    return directCloseHooksPromise;
  });
const captureUnhandledDirectError = (error, type) => {
  console.error(\`[\${type}]\`, error);
  nitroFallbackLoaded?.nitroApp?.captureError?.(error, { tags: [type] });
};
process.on("unhandledRejection", (error) => captureUnhandledDirectError(error, "unhandledRejection"));
process.on("uncaughtException", (error) => captureUnhandledDirectError(error, "uncaughtException"));`
    : `setupCloseHooks(server);
trapUnhandledErrors();`
}

let shutdownPromise;
async function shutdown(signal${desktop ? ", exitProcess = true" : ""}) {
  isShuttingDown = true;${
    directFetch && !desktop
      ? `
  for (const activeRes of activeResponses) {
    activeRes.once("finish", () => nodeServer.closeIdleConnections?.());
  }`
      : ""
  }
  farmProductionLifecycle.beginDrain(signal);

  const gracefulClose = server.close().then(
    () => true,
    (error) => {
      console.error("[Farm] Runtime shutdown failed:", error);
      process.exitCode = 1;
      return true;
    },
  );
  ${node ? "nodeServer.closeIdleConnections?.();" : ""}
  let gracefulTimer;
  const gracefullyClosed = await Promise.race([
    gracefulClose,
    new Promise((resolve) => {
      gracefulTimer = setTimeout(() => resolve(false), shutdownConfig.timeout);
    }),
  ]);
  clearTimeout(gracefulTimer);

  if (!gracefullyClosed) {
    console.warn("[Farm] Graceful shutdown timed out; forcing cleanup");
    void server.close(true).catch((error) => {
      console.error("[Farm] Forced server shutdown failed:", error);
      process.exitCode = 1;
    });

    let forceTimer;
    const forceClosed = await Promise.race([
      Promise.resolve()
        .then(() => farmProductionLifecycle.forceClose("production-server-closed"))
        .then(
          () => true,
          (error) => {
            console.error("[Farm] Forced runtime shutdown failed:", error);
            process.exitCode = 1;
            return true;
          },
        ),
      new Promise((resolve) => {
        forceTimer = setTimeout(() => resolve(false), shutdownConfig.timeout);
      }),
    ]);
    clearTimeout(forceTimer);
    if (!forceClosed) {
      console.error("[Farm] Forced runtime shutdown timed out");
      process.exitCode = 1;
    }
  }

  if (shutdownConfig.forceExit${desktop ? " && exitProcess" : ""}) process.exit(process.exitCode || 0);
}

if (!shutdownConfig.disabled) {
  for (const signal of shutdownConfig.signals) {
    process.once(signal, (receivedSignal) => {
      shutdownPromise ||= shutdown(receivedSignal);
    });
  }
}

try {
  await server.serve();
  const protocol = cert && key ? "https" : "http";
  const addressInfo = ${node ? "nodeServer.address()" : "server.bun.server?.address"};${
    desktop
      ? `
  farmDesktopBoundPort = ${node ? "addressInfo?.port" : "server.bun.server?.port"};`
      : ""
  }
  if (typeof addressInfo === "string") {
    console.log(\`Listening on unix socket \${addressInfo}\`);
  } else if (addressInfo) {
    const configuredBaseURL = ${
      directFetch
        ? `nitroFallbackLoaded ? (nitroFallbackLoaded.useRuntimeConfig().app.baseURL || "") : (process.env.NITRO_APP_BASE_URL ?? ${basePathLiteral})`
        : 'useRuntimeConfig().app.baseURL || ""'
    };
    const baseURL = configuredBaseURL.endsWith("/")
      ? configuredBaseURL.slice(0, -1)
      : configuredBaseURL;
    const address = addressInfo.family === "IPv6"
      ? \`[\${addressInfo.address}]\`
      : addressInfo.address;
    console.log(\`Listening on \${protocol}://\${address}:\${addressInfo.port}\${baseURL}\`);
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  await farmProductionLifecycle.close("production-listen-error").catch((closeError) => {
    console.error("[Farm] Runtime cleanup after listen failure failed:", closeError);
  });
  throw error;
}

if (import.meta._tasks) {
  ${directFetch ? `const [{ startScheduleRunner }] = await Promise.all([\n    import("#nitro/runtime/task"),\n    loadNitroFallback(),\n  ]);\n  startScheduleRunner({ waitUntil: server.waitUntil });` : "startScheduleRunner({ waitUntil: server.waitUntil });"}
}
${
  desktop
    ? `
const farmDesktopHost = host.includes(":") ? \`[\${host}]\` : host;
return {
  origin: \`http://\${farmDesktopHost}:\${farmDesktopBoundPort}\`,
  port: farmDesktopBoundPort,
  stop: () => (shutdownPromise ||= shutdown("stop", false)),
};
}

${DESKTOP_MAIN_SOURCE}
`
    : ""
}
export default {};
  `.trim();
}

/**
 * `start()` for a desktop shell that imports the server in-process. One server per process;
 * a second call returns the first one.
 */
const DESKTOP_START_SOURCE = `let farmDesktopServer;
export function start(options = {}) {
  farmDesktopServer ||= startFarmDesktopServer(options);
  return farmDesktopServer;
}`;

/**
 * A shell that runs the server as its own process (a sidecar) passes the values in the
 * environment and waits for the ready line, never for a timeout.
 */
const DESKTOP_MAIN_SOURCE = `function isFarmDesktopMainModule() {
  if (typeof import.meta.main === "boolean") return import.meta.main;
  try {
    return Boolean(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isFarmDesktopMainModule()) {
  const env = process.env;
  const server = await start({
    secret: env.FARM_DESKTOP_SECRET,
    handshakeToken: env.FARM_DESKTOP_HANDSHAKE_TOKEN,
    dataDir: env.FARM_DESKTOP_DATA_DIR,
    port: env.FARM_DESKTOP_PORT ? Number(env.FARM_DESKTOP_PORT) : 0,
    host: env.FARM_DESKTOP_HOST,
  });
  // Child processes the app spawns must not inherit the session secret.
  delete env.FARM_DESKTOP_SECRET;
  delete env.FARM_DESKTOP_HANDSHAKE_TOKEN;
  console.log(${JSON.stringify(FARM_DESKTOP_READY_PREFIX)} + JSON.stringify({ port: server.port }));
}`;
