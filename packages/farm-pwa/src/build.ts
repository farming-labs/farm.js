import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ResolvedPwaOptions } from "./config.js";

export interface PwaBuildInput {
  root?: string;
  outputDir: string;
  publicDir?: string;
  preset: string;
  basePath: string;
  /** The part of the URL that the paths of the HTML files already have. */
  htmlBasePath?: string;
  options: ResolvedPwaOptions;
}

export interface PwaBuildResult {
  mode: "generated" | "custom";
  workerPath: string;
  workerUrl: string;
  precacheUrls: string[];
  staticRoutes: Record<string, string>;
  cacheId: string;
}

const PRECACHE_EXTENSIONS = new Set([
  ".css",
  ".js",
  ".mjs",
  ".otf",
  ".ttf",
  ".wasm",
  ".webmanifest",
  ".woff",
  ".woff2",
]);

export async function writePwaBuildArtifacts(input: PwaBuildInput): Promise<PwaBuildResult> {
  const publicDir = input.publicDir ?? resolvePwaPublicDir(input.outputDir, input.preset);
  const basePath = normalizeBasePath(input.basePath);
  const htmlBasePath = normalizeBasePath(input.htmlBasePath);
  const workerRelativePath = path.posix.join(basePath.replace(/^\//, ""), "sw.js");
  const workerPath = path.join(publicDir, ...workerRelativePath.split("/"));
  await assertWorkerPathInsidePublicDir(publicDir, workerPath);

  if (input.options.serviceWorker) {
    const sourcePath = path.resolve(
      input.root ?? process.cwd(),
      input.options.serviceWorker.source,
    );
    let source: Buffer;
    try {
      source = await readFile(sourcePath);
    } catch (cause) {
      throw new Error(
        `[farm:pwa] Custom service worker ${JSON.stringify(input.options.serviceWorker.source)} could not be read.`,
        { cause },
      );
    }
    await mkdir(path.dirname(workerPath), { recursive: true });
    await writeFile(workerPath, source);
    return {
      mode: "custom",
      workerPath,
      workerUrl: withBasePath("/sw.js", basePath),
      precacheUrls: [],
      staticRoutes: {},
      cacheId: createHash("sha256").update(source).digest("hex").slice(0, 16),
    };
  }

  const files = await walkFiles(publicDir);
  const staticRouteFiles = resolveStaticRouteFiles(files, htmlBasePath);
  const selectedRoutes = selectStaticRoutes(
    staticRouteFiles,
    input.options.cache.staticRoutes,
    basePath,
  );

  const configuredOfflineRoute = input.options.offline;
  const offlineRoute = configuredOfflineRoute
    ? withBasePath(configuredOfflineRoute, basePath)
    : false;
  if (offlineRoute && configuredOfflineRoute) {
    const emittedOfflineFile = staticRouteFiles[configuredOfflineRoute];
    if (!emittedOfflineFile) {
      throw new Error(
        `[farm:pwa] Offline route ${JSON.stringify(input.options.offline)} was not emitted as a static page. ` +
          "Create that page as a static Farm route so it can be precached.",
      );
    }
    selectedRoutes[offlineRoute] = emittedOfflineFile;
  }

  const assetFiles = files.filter(
    (file) =>
      file !== workerRelativePath &&
      file !== "sw.js" &&
      PRECACHE_EXTENSIONS.has(path.extname(file).toLowerCase()),
  );
  const precacheFiles = [...new Set([...assetFiles, ...Object.values(selectedRoutes)])].sort();
  const htmlFiles = new Set(Object.values(selectedRoutes));
  const precacheUrls = precacheFiles.map((file) =>
    // Farm.js serves assets and public files at the root of the origin, also below a base path.
    htmlFiles.has(file) ? toPublicUrl(file, basePath, htmlBasePath) : toPublicUrl(file, "/"),
  );
  const fileHashes = await Promise.all(
    precacheFiles.map(async (file) => {
      const content = await readFile(path.join(publicDir, file));
      return `${file}:${createHash("sha256").update(content).digest("hex")}`;
    }),
  );
  const cacheId = createHash("sha256")
    .update(
      JSON.stringify({
        files: fileHashes,
        urls: precacheUrls,
        routes: selectedRoutes,
        offlineRoute,
        update: input.options.update,
        images: input.options.cache.images,
      }),
    )
    .digest("hex")
    .slice(0, 16);

  await mkdir(path.dirname(workerPath), { recursive: true });
  await writeFile(
    workerPath,
    generateServiceWorker({
      basePath,
      htmlBasePath,
      cacheId,
      precacheUrls,
      staticRoutes: selectedRoutes,
      offlineRoute,
      update: input.options.update,
      images: input.options.cache.images,
    }),
  );

  return {
    mode: "generated",
    workerPath,
    workerUrl: withBasePath("/sw.js", basePath),
    precacheUrls,
    staticRoutes: selectedRoutes,
    cacheId,
  };
}

export interface GenerateServiceWorkerOptions {
  basePath: string;
  htmlBasePath?: string;
  cacheId: string;
  precacheUrls: string[];
  staticRoutes: Record<string, string>;
  offlineRoute: string | false;
  update: "prompt" | "auto";
  images: ResolvedPwaOptions["cache"]["images"];
}

export function generateServiceWorker(options: GenerateServiceWorkerOptions): string {
  const routeFiles = Object.fromEntries(
    Object.entries(options.staticRoutes).map(([route, file]) => [
      encodeRoutePathname(route, options.basePath),
      toPublicUrl(file, options.basePath, options.htmlBasePath ?? "/"),
    ]),
  );
  const offlineFile = options.offlineRoute
    ? (routeFiles[encodeRoutePathname(options.offlineRoute, options.basePath)] ?? null)
    : null;
  const cacheScope = createHash("sha256")
    .update(normalizeBasePath(options.basePath))
    .digest("hex")
    .slice(0, 16);
  const precachePrefix = `farm-pwa-precache-${cacheScope}-`;

  return `/* Generated by @farm.js/pwa. */
const PRECACHE_PREFIX = ${JSON.stringify(precachePrefix)};
const PRECACHE = ${JSON.stringify(`${precachePrefix}${options.cacheId}`)};
const IMAGE_CACHE = ${JSON.stringify(`farm-pwa-images-${cacheScope}-v1`)};
const PRECACHE_URLS = ${JSON.stringify(options.precacheUrls)};
const PRECACHE_PATHS = new Set(PRECACHE_URLS.map((value) => new URL(value, self.location.origin).pathname));
const STATIC_ROUTES = ${JSON.stringify(routeFiles)};
const OFFLINE_FILE = ${JSON.stringify(offlineFile)};
const IMAGE_OPTIONS = ${JSON.stringify(options.images)};

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(PRECACHE);
    await Promise.all(PRECACHE_URLS.map((url) => precache(cache, url)));
    ${options.update === "auto" ? "await self.skipWaiting();" : ""}
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith(PRECACHE_PREFIX) && name !== PRECACHE)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "FARM_PWA_SKIP_WAITING") void self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request, url));
    return;
  }

  if (PRECACHE_PATHS.has(url.pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (IMAGE_OPTIONS && request.destination === "image") {
    const image = staleWhileRevalidateImage(request);
    event.respondWith(image.response);
    event.waitUntil(image.lifetime);
  }
});

// Only a file with a hash in its name is the same in every deployment. Any other one has to come from
// the server: the browser's HTTP cache can hold the one of the deployment before.
async function precache(cache, url) {
  const response = await fetch(url, /-h[0-9a-f]{8,}\\.[^/]+$/.test(url) ? {} : { cache: "no-cache" });
  if (!response.ok) throw new Error("Could not precache " + url + ": " + response.status);
  // Some hosts redirect /page/index.html to /page. A browser does not show a redirected response
  // for a navigation, so the cache gets a copy. A script keeps its URL, for its relative imports.
  const isRedirectedPage = response.redirected && url.endsWith(".html");
  await cache.put(url, isRedirectedPage ? new Response(response.body, response) : response);
}

async function cacheFirst(request) {
  const cache = await caches.open(PRECACHE);
  return (await cache.match(request, { ignoreSearch: true })) ?? fetch(request);
}

async function handleNavigation(request, url) {
  const staticFile = STATIC_ROUTES[normalizePathname(url.pathname)];
  if (staticFile) {
    const cached = await caches.match(staticFile, { cacheName: PRECACHE });
    if (cached) return cached;
  }

  try {
    return await fetch(request);
  } catch (error) {
    if (OFFLINE_FILE) {
      const fallback = await caches.match(OFFLINE_FILE, { cacheName: PRECACHE });
      if (fallback) return fallback;
    }
    throw error;
  }
}

function staleWhileRevalidateImage(request) {
  let update = Promise.resolve();
  const response = (async () => {
    if (request.headers.has("authorization")) return fetch(request);

    let cache;
    let cached;
    try {
      cache = await caches.open(IMAGE_CACHE);
      cached = await cache.match(request);
    } catch {
      // Runtime caching is optional when browser storage is unavailable.
      return fetch(request);
    }
    const cachedAt = Number(cached?.headers.get("x-farm-pwa-cached-at") || 0);
    const fresh = cached && Date.now() - cachedAt <= IMAGE_OPTIONS.ttlMs;
    update = fetchAndCacheImage(request, cache);

    if (fresh) return cached;

    try {
      return await update;
    } catch (error) {
      if (cached) return cached;
      throw error;
    }
  })();
  const lifetime = response
    .then(
      () => update,
      () => update,
    )
    .then(
      () => undefined,
      () => undefined,
    );
  return { response, lifetime };
}

async function fetchAndCacheImage(request, cache) {
  const response = await fetch(request);
  if (!isPublicCacheableImage(response)) return response;

  let stored;
  try {
    const headers = new Headers(response.headers);
    headers.set("x-farm-pwa-cached-at", String(Date.now()));
    stored = new Response(response.clone().body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
    await cache.put(request, stored);
    await trimImageCache(cache, IMAGE_OPTIONS.limit);
  } catch {
    // Quota and storage failures must not discard a successful network response.
    // Do not wait for tee cancellation, which can depend on the response consumer.
    if (stored?.body) void stored.body.cancel().catch(() => undefined);
  }
  return response;
}

// Cache Storage is shared by every account that signs in on this browser, and a
// service worker cannot see the request's cookies to tell those accounts apart.
// So an image is kept only when the server marked it shareable or it looks like a
// static file, the same responses the browser's own HTTP cache would reuse.
function isPublicCacheableImage(response) {
  if (!response.ok || response.type === "opaque") return false;
  const directives = parseCacheControl(response.headers.get("cache-control"));
  if (directives.has("private") || directives.has("no-store") || directives.has("no-cache")) {
    return false;
  }
  const vary = (response.headers.get("vary") || "")
    .toLowerCase()
    .split(",")
    .map((value) => value.trim());
  // A response that varies on the caller's identity cannot be keyed here.
  if (vary.includes("*") || vary.includes("cookie") || vary.includes("authorization")) {
    return false;
  }
  if (directives.has("max-age")) return Number(directives.get("max-age")) > 0;
  if (directives.has("public")) return true;
  const expires = Date.parse(response.headers.get("expires") || "");
  if (Number.isFinite(expires)) return expires > Date.now();
  // Heuristic freshness (RFC 9111 section 4.2.2) needs a Last-Modified validator.
  // Static files carry one. A dynamic response with no caching headers at all, such
  // as an API route returning the signed-in account's avatar, does not, and keeping
  // it would show that image to whoever uses this browser next.
  return response.headers.has("last-modified");
}

function parseCacheControl(value) {
  const directives = new Map();
  for (const part of (value || "").toLowerCase().split(",")) {
    const separator = part.indexOf("=");
    const name = (separator === -1 ? part : part.slice(0, separator)).trim();
    if (!name) continue;
    const raw = separator === -1 ? "" : part.slice(separator + 1).trim();
    directives.set(name, raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw);
  }
  return directives;
}

async function trimImageCache(cache, limit) {
  const keys = await cache.keys();
  if (keys.length <= limit) return;

  const entries = await Promise.all(keys.map(async (request) => {
    const response = await cache.match(request);
    return {
      request,
      cachedAt: Number(response?.headers.get("x-farm-pwa-cached-at") || 0),
    };
  }));
  entries.sort((left, right) => left.cachedAt - right.cachedAt);
  await Promise.all(entries.slice(0, entries.length - limit).map(({ request }) => cache.delete(request)));
}

function normalizePathname(pathname) {
  if (pathname === "/") return pathname;
  return pathname.replace(/\\/+$/, "");
}
`;
}

export function resolvePwaPublicDir(outputDir: string, preset: string): string {
  return path.join(outputDir, preset === "vercel" ? "static" : "public");
}

async function assertWorkerPathInsidePublicDir(
  publicDir: string,
  workerPath: string,
): Promise<void> {
  const prospectivePublicDir = await resolveProspectiveRealPath(publicDir);
  const prospectiveWorkerPath = await resolveProspectiveRealPath(workerPath);
  const relativePath = path.relative(prospectivePublicDir, prospectiveWorkerPath);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error(
      "[farm:pwa] Service worker output must stay inside the public output directory, including through symlinks.",
    );
  }
}

async function resolveProspectiveRealPath(candidate: string): Promise<string> {
  const missingSegments: string[] = [];
  let existingAncestor = path.resolve(candidate);

  while (true) {
    try {
      return path.join(await realpath(existingAncestor), ...missingSegments);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      let existingEntry = false;
      try {
        await lstat(existingAncestor);
        existingEntry = true;
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== "ENOENT") throw statError;
      }
      if (existingEntry) {
        throw new Error(
          "[farm:pwa] Service worker output must stay inside the public output directory, including through symlinks.",
        );
      }
      const parent = path.dirname(existingAncestor);
      if (parent === existingAncestor) throw error;
      missingSegments.unshift(path.basename(existingAncestor));
      existingAncestor = parent;
    }
  }
}

export function normalizeBasePath(value: string | undefined): string {
  if (!value || value === "/") return "/";
  return `/${value.replace(/^\/+|\/+$/g, "")}`;
}

export function withBasePath(route: string, basePath: string): string {
  const normalizedBase = normalizeBasePath(basePath);
  const normalizedRoute = route === "/" ? "/" : `/${route.replace(/^\/+|\/+$/g, "")}`;
  if (normalizedBase === "/") return normalizedRoute;
  return normalizedRoute === "/" ? normalizedBase : `${normalizedBase}${normalizedRoute}`;
}

async function walkFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const relative = entry.name;
      if (entry.isDirectory()) {
        return (await walkFiles(path.join(root, entry.name))).map((file) =>
          path.posix.join(relative, file),
        );
      }
      return entry.isFile() ? [relative] : [];
    }),
  );
  return files.flat().sort();
}

function resolveStaticRouteFiles(files: string[], htmlBasePath: string): Record<string, string> {
  const routes: Record<string, string> = {};
  for (const file of files) {
    if (path.extname(file).toLowerCase() !== ".html") continue;
    const normalized = file.replace(/\\/g, "/");
    const withoutIndex = normalized.replace(/(?:^|\/)index\.html$/, "");
    const route = withoutIndex
      ? `/${withoutIndex.replace(/\.html$/, "").replace(/^\/+|\/+$/g, "")}`
      : "/";
    // A file beside the app, such as one in `public`, is not in the worker's scope.
    const appRoute = stripBasePath(route, htmlBasePath);
    if (withBasePath(appRoute, htmlBasePath) === route) routes[appRoute] = normalized;
  }
  return routes;
}

function selectStaticRoutes(
  emitted: Record<string, string>,
  configured: boolean | string[],
  basePath: string,
): Record<string, string> {
  if (configured === false) return {};
  if (configured === true) {
    return Object.fromEntries(
      Object.entries(emitted).map(([route, file]) => [withBasePath(route, basePath), file]),
    );
  }

  const selected: Record<string, string> = {};
  for (const requested of configured) {
    const route = withBasePath(requested, basePath);
    const emittedFile = emitted[requested];
    if (!emittedFile) {
      throw new Error(
        `[farm:pwa] Static route ${JSON.stringify(requested)} was not found in the production output.`,
      );
    }
    selected[route] = emittedFile;
  }
  return selected;
}

function stripBasePath(route: string, basePath: string): string {
  const base = normalizeBasePath(basePath);
  if (base === "/") return route;
  if (route === base) return "/";
  return route.startsWith(`${base}/`) ? route.slice(base.length) : route;
}

function toPublicUrl(file: string, basePath: string, fileBasePath = basePath): string {
  // The prefix is explicit: a folder named like basePath can be a real route.
  const route = stripBasePath(`/${file.replace(/\\/g, "/")}`, fileBasePath);
  return withBasePath(encodePathname(route), basePath);
}

// Encode a route path the way browsers encode `location.pathname` so the
// STATIC_ROUTES keys match the pathname a live navigation produces at runtime.
// encodeURIComponent (used by toPublicUrl for asset URLs) is wrong for the keys:
// it percent-encodes ordinary path characters such as @ , = + ; $ that browsers
// leave untouched, so a route like /@alice would be keyed as /%40alice and never
// match a navigation to /@alice, silently falling through to the offline page.
function encodeRoutePathname(pathname: string, basePath: string): string {
  // The mount is already a URL path. Only the emitted filename has literal percent signs.
  const route = stripBasePath(pathname, basePath).replaceAll("%", "%25");
  const url = new URL("http://farm.localhost");
  url.pathname = withBasePath(route, basePath);
  return url.pathname;
}

function encodePathname(pathname: string): string {
  // Match how a browser encodes location.pathname. encodeURIComponent is safe
  // for every character but over-encodes the path sub-delimiters and ":"/"@"
  // that browsers leave literal, so a precached asset like /logo@2x.css would
  // be stored (and its PRECACHE_PATHS key derived) as /logo%402x.css and never
  // match the live request for /logo@2x.css. Restore that path-safe set while
  // leaving "?", "#", spaces and non-ASCII percent-encoded, the same divergence
  // encodeRoutePathname documents for static-route keys.
  return pathname
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replace(/%(24|26|2B|2C|3A|3B|3D|40)/gi, (match) =>
        decodeURIComponent(match),
      ),
    )
    .join("/");
}
