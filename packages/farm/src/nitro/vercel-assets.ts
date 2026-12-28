import { FARM_NATIVE_TREE_CONTENT_TYPE } from "../mobile/native-tree-type";
import {
  FARM_IMMUTABLE_ASSET_CACHE_CONTROL,
  FARM_IMMUTABLE_ASSET_PATH_SOURCE,
  isFarmImmutableAssetPath,
} from "./immutable-assets";

export { FARM_IMMUTABLE_ASSET_CACHE_CONTROL };

export interface FarmVercelImmutableAssetRoute {
  src: string;
  headers: { "Cache-Control": typeof FARM_IMMUTABLE_ASSET_CACHE_CONTROL };
  continue: true;
  caseSensitive: true;
}

/**
 * Apply immutable caching only to Farm's content-hashed client files, as
 * `isFarmImmutableAssetPath` defines them for every target. Stable entry
 * filenames and HTML are deliberately excluded because they can change between
 * deployments. Hashed client files are served at the root even when a basePath
 * is configured, so the route matches root paths unconditionally.
 */
export function createFarmVercelImmutableAssetRoute(): FarmVercelImmutableAssetRoute {
  return {
    src: FARM_IMMUTABLE_ASSET_PATH_SOURCE,
    headers: {
      "Cache-Control": FARM_IMMUTABLE_ASSET_CACHE_CONTROL,
    },
    continue: true,
    caseSensitive: true,
  };
}

export function isFarmVercelImmutableAssetPath(pathname: string): boolean {
  return isFarmImmutableAssetPath(pathname);
}

export interface FarmVercelRoute {
  handle?: string;
  src?: string;
  dest?: string;
  status?: number;
  headers?: Record<string, string>;
  continue?: boolean;
  caseSensitive?: boolean;
  /** The request methods the route matches: all of them when left out. */
  methods?: string[];
  /** Request conditions the route also needs to match. */
  has?: Array<{ type: "header"; key: string; value?: string }>;
  /** The Edge function Vercel runs as routing middleware for a matching request. */
  middlewarePath?: string;
  middlewareRawSrc?: string[];
}

/**
 * Rebuild the Vercel Build Output `routes` array around Farm's serverless
 * function while preserving the preset-generated source routes.
 *
 * Nitro's Vercel builder emits, before the `filesystem` handler, the redirect
 * and header routes declared through `routeRules` (this is how Farm ships its
 * configured `headers()` and per-prerendered-route cache policy on Vercel), then
 * a blanket immutable public-asset route. Farm previously discarded the whole
 * array, which silently dropped those redirect and header routes on Vercel while
 * they kept working on every other target.
 *
 * We keep the redirect/header source routes and, with Skew Protection, the route
 * that pins a document's later requests to its deployment (the `__vdpl` cookie).
 * We replace the preset's blanket immutable asset route with Farm's
 * fingerprint-precise one so stable filenames and HTML are not over-cached, and
 * re-point the runtime, API, and catch-all routes at the `__nitro` function this post-processing
 * creates. Routes after the `filesystem` handler (ISR invocations, observability,
 * the preset's own `/__fallback` catch-all) are intentionally not carried over:
 * Farm keeps ISR routes server-handled, and the preset's catch-all targets a
 * function name Farm does not emit. The preset's header routes of prerendered pages are grouped.
 *
 * A matching route without `continue` ends Vercel's routing, and the preset
 * gives each prerendered page a header route without it, so a later route for
 * the same URL is never reached. Routes that send a prerendered page's Markdown
 * requests and server actions to the server follow the cookie route. Routing middleware (`runtime: "edge"`
 * middleware in front of the pages it guards) comes next, ahead of the page's
 * header route and its static file, so it decides every request for the page.
 * Routes that send a prerendered page's other trailing-slash spelling to the
 * server follow the preset's routes, ahead of the static files that would
 * otherwise answer it.
 */
export function buildFarmVercelRoutes(options: {
  presetRoutes: FarmVercelRoute[];
  /** The URLs of the prerendered pages, whose header routes are grouped. */
  prerenderedPages?: readonly string[];
  runtimeRoutes: FarmVercelRoute[];
  middlewareRoutes?: FarmVercelRoute[];
  canonicalSlashRoutes?: FarmVercelRoute[];
  /** Routes for the requests that a page's file can't answer: its Markdown and server actions. */
  markdownRoutes?: FarmVercelRoute[];
  /**
   * experimental.staticNotFound: routes that send the paths the server answers to it and serve
   * the built not-found page to every other path, in place of sending everything to the server.
   */
  notFoundRoutes?: FarmVercelRoute[];
  /** Routes that serve a static file's brotli copy (createFarmVercelBrotliRoutes). */
  brotliRoutes?: FarmVercelRoute[];
}): FarmVercelRoute[] {
  const {
    presetRoutes,
    prerenderedPages = [],
    runtimeRoutes,
    middlewareRoutes = [],
    canonicalSlashRoutes = [],
    markdownRoutes = [],
    notFoundRoutes,
    brotliRoutes = [],
  } = options;
  const filesystemIndex = presetRoutes.findIndex((route) => route.handle === "filesystem");
  const sourceRoutes = filesystemIndex >= 0 ? presetRoutes.slice(0, filesystemIndex) : [];

  return [
    ...orderFarmVercelSourceRoutes({
      sourceRoutes: sourceRoutes.filter((route) => !isNitroPublicAssetCacheRoute(route)),
      prerenderedPages,
      markdownRoutes,
      middlewareRoutes,
      canonicalSlashRoutes,
    }),
    createFarmVercelImmutableAssetRoute(),
    // After the immutable route, whose `continue` gives a copy the file's Cache-Control.
    ...brotliRoutes,
    { handle: "filesystem" },
    ...runtimeRoutes,
    ...(notFoundRoutes ?? [
      {
        src: "/(.*)",
        dest: "/__nitro",
      },
    ]),
  ];
}

/**
 * The routes ahead of the static files, in the order `buildFarmVercelRoutes` describes. The RSC
 * build, which keeps the preset's other routes, orders its own the same way.
 */
export function orderFarmVercelSourceRoutes(options: {
  /** The preset's routes before its `filesystem` handler. */
  sourceRoutes: readonly FarmVercelRoute[];
  prerenderedPages: readonly string[];
  markdownRoutes: readonly FarmVercelRoute[];
  middlewareRoutes?: readonly FarmVercelRoute[];
  canonicalSlashRoutes: readonly FarmVercelRoute[];
}): FarmVercelRoute[] {
  // Nitro emits the document cookie after route rules that can end routing. Move only that
  // cookie ahead of them, leaving other rules in their original order.
  const cookieRoutes: FarmVercelRoute[] = [];
  const otherRoutes: FarmVercelRoute[] = [];
  for (const route of options.sourceRoutes) {
    const isCookieRoute = route.continue && route.headers?.["Set-Cookie"]?.startsWith("__vdpl=");
    (isCookieRoute ? cookieRoutes : otherRoutes).push(route);
  }
  return [
    ...cookieRoutes,
    ...options.markdownRoutes,
    ...(options.middlewareRoutes ?? []),
    ...groupFarmVercelPageHeaderRoutes(otherRoutes, options.prerenderedPages),
    ...options.canonicalSlashRoutes,
  ];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The longest `src` Vercel's Build Output API accepts on a route. */
export const FARM_VERCEL_ROUTE_SOURCE_MAX_LENGTH = 4096;

/**
 * Groups regex alternatives into as few `^(?:a|b|…)$` sources as fit Vercel's limit on a route's
 * `src`, in order. A site with a few hundred prerendered pages outgrows one source, and Vercel
 * then refuses the whole deployment ("Builder returned invalid routes").
 */
export function groupFarmVercelRouteAlternatives<T>(
  items: readonly T[],
  alternative: (item: T) => string,
): Array<{ src: string; items: T[] }> {
  const groups: Array<{ src: string; items: T[] }> = [];
  let current: { parts: string[]; items: T[]; length: number } | null = null;
  // "^(?:" and ")$"
  const frame = 6;
  for (const item of items) {
    const part = alternative(item);
    if (part.length + frame > FARM_VERCEL_ROUTE_SOURCE_MAX_LENGTH) {
      throw new Error(
        `Farm cannot route ${JSON.stringify(part.slice(0, 80))}… on Vercel: its pattern is longer than Vercel's ${FARM_VERCEL_ROUTE_SOURCE_MAX_LENGTH}-character limit for a route. Shorten the page's path.`,
      );
    }
    if (current && current.length + 1 + part.length > FARM_VERCEL_ROUTE_SOURCE_MAX_LENGTH) {
      groups.push({ src: `^(?:${current.parts.join("|")})$`, items: current.items });
      current = null;
    }
    if (!current) current = { parts: [], items: [], length: frame - 1 };
    current.parts.push(part);
    current.items.push(item);
    current.length += 1 + part.length;
  }
  if (current) groups.push({ src: `^(?:${current.parts.join("|")})$`, items: current.items });
  return groups;
}

/** The most routes Vercel accepts in a deployment. */
export const FARM_VERCEL_ROUTE_LIMIT = 2048;

/**
 * Nitro gives each prerendered page a header route of its own, and Vercel refuses a deployment
 * with more than 2,048 routes. This puts neighbors that send the same headers in one route. A page's
 * `Link` names its own Markdown URL, which the grouped route builds from the URL it matched.
 *
 * Only neighbors: a matching route ends Vercel's routing, so a page's route never passes one that
 * another rule put before it.
 */
export function groupFarmVercelPageHeaderRoutes(
  routes: readonly FarmVercelRoute[],
  pages: readonly string[],
): FarmVercelRoute[] {
  const pageSet = new Set(pages);
  const grouped: FarmVercelRoute[] = [];
  let neighbors = new Map<string, FarmVercelRoute[]>();
  const flush = () => {
    for (const [key, members] of neighbors) {
      if (members.length === 1) {
        grouped.push(members[0]!);
        continue;
      }
      const { slash, headers } = JSON.parse(key) as {
        slash: string;
        headers: Record<string, string>;
      };
      const paths = members.map(({ src }) => (slash ? src!.slice(0, -1) : src!));
      for (const { src } of groupFarmVercelRouteAlternatives(paths, escapeRegExp)) {
        // The path becomes `$1`: `^(?:a|b)$` turns into `^(a|b)$`.
        grouped.push({ src: src.replace(/^\^\(\?:/, "^(").replace(/\$$/, `${slash}$`), headers });
      }
    }
    neighbors = new Map();
  };
  for (const route of routes) {
    const { src, headers, ...rest } = route;
    const values = Object.values(headers ?? {});
    if (
      !src ||
      !headers ||
      !pageSet.has(src) ||
      Object.keys(rest).length > 0 ||
      // Vercel would read it as a reference to what the route matched.
      values.some((value) => value.includes("$"))
    ) {
      flush();
      grouped.push(route);
      continue;
    }
    const slash = src.length > 1 && src.endsWith("/") ? "/" : "";
    const markdown = `<${slash ? src.slice(0, -1) : src}.md>`;
    const key = JSON.stringify({
      slash,
      headers: Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [
          name,
          value.split(markdown).join("<$1.md>"),
        ]),
      ),
    });
    const members = neighbors.get(key);
    if (members) members.push(route);
    else neighbors.set(key, [route]);
  }
  flush();
  return grouped;
}

/**
 * The route that sends the other trailing-slash spelling of each prerendered page to Farm's
 * server. Vercel can answer either spelling with the page's `index.html`, so without it a static
 * page answers both, where Farm's server answers the spelling `trailingSlash` does not
 * choose with a 308 to the one it does (keeping the query), as it does for every dynamic page.
 * `publicPaths` are the URLs the pages were prerendered at, already in the configured spelling.
 * Many pages take several routes: Vercel limits the length of each.
 */
export function createFarmVercelCanonicalSlashRoutes(
  publicPaths: readonly string[],
): FarmVercelRoute[] {
  const otherSpellings = [
    ...new Set(
      publicPaths
        .filter((pathname) => pathname !== "/")
        .map((pathname) => (pathname.endsWith("/") ? pathname.replace(/\/+$/, "") : `${pathname}/`))
        .filter((pathname) => pathname !== ""),
    ),
  ];
  return groupFarmVercelRouteAlternatives(otherSpellings, escapeRegExp).map((group) => ({
    src: group.src,
    dest: "/__nitro",
  }));
}

/**
 * An `Accept` header that names `text/markdown` or `text/plain`, the types Farm's server may
 * answer a page URL with in Markdown. It matches more than the server serves Markdown for
 * (`q=0`, HTML preferred), and the server weighs the header and answers those with HTML.
 */
export const FARM_VERCEL_MARKDOWN_ACCEPT_PATTERN = ".*text/(?:markdown|plain).*";
const NATIVE_SCREEN_ACCEPT_PATTERN = `.*${escapeRegExp(FARM_NATIVE_TREE_CONTENT_TYPE)}.*`;

/**
 * The routes that send a request asking for Markdown at a prerendered page's URL to Farm's
 * server. A static file cannot read `Accept`, so without them an agent asking for
 * `text/markdown` gets the HTML file, where the same page rendered on request answers with its
 * Markdown. With `nativeScreens`, a mobile app that asks for the page's native views reaches the
 * server too. The server runs every middleware, `runtime: "edge"` included, so a page that routing
 * middleware guards stays guarded. Many pages take several routes: Vercel limits the length of
 * each.
 */
export function createFarmVercelMarkdownRoutes(
  publicPaths: readonly string[],
  { nativeScreens = false }: { nativeScreens?: boolean } = {},
): FarmVercelRoute[] {
  const accept = nativeScreens
    ? `(?:${FARM_VERCEL_MARKDOWN_ACCEPT_PATTERN}|${NATIVE_SCREEN_ACCEPT_PATTERN})`
    : FARM_VERCEL_MARKDOWN_ACCEPT_PATTERN;
  return groupFarmVercelRouteAlternatives([...new Set(publicPaths)], escapeRegExp).map((group) => ({
    src: group.src,
    has: [{ type: "header", key: "accept", value: accept }],
    dest: "/__nitro",
  }));
}

const FARM_VERCEL_BROTLI_CONTENT_TYPES = [
  { extension: /\.m?js$/, contentType: "application/javascript; charset=utf-8" },
  { extension: /\.css$/, contentType: "text/css; charset=utf-8" },
] as const;

/**
 * Routes that answer a browser accepting brotli with a static script's or stylesheet's `.br`
 * copy, compressed at brotli's top quality during the build. Vercel otherwise compresses the
 * file itself at a lower quality: farmjs.dev's stylesheet went out at 76 KB, its top-quality
 * copy is 56 KB. A response that already has a `Content-Encoding` is sent as it is, and other
 * browsers get the plain file, which Vercel compresses as before.
 *
 * `paths` are the URL paths of the files that have a copy, so a route never points at a missing
 * file. Many files take several routes: Vercel limits the length of each.
 */
export function createFarmVercelBrotliRoutes(paths: readonly string[]): FarmVercelRoute[] {
  return FARM_VERCEL_BROTLI_CONTENT_TYPES.flatMap(({ extension, contentType }) =>
    groupFarmVercelRouteAlternatives(
      paths.filter((pathname) => extension.test(pathname)),
      escapeRegExp,
    ).map((group) => ({
      // The group captures the path for `dest`: `^(?:a|b)$` becomes `^(a|b)$`.
      src: group.src.replace(/^\^\(\?:/, "^("),
      has: [{ type: "header" as const, key: "accept-encoding", value: ".*br.*" }],
      dest: "$1.br",
      headers: {
        "Content-Encoding": "br",
        "Content-Type": contentType,
        Vary: "Accept-Encoding",
      },
      caseSensitive: true,
    })),
  );
}

/**
 * The continuing route Nitro's Vercel preset adds for a public asset directory:
 * `{ src: "<dir>/(.*)", headers: { "cache-control": "public, max-age=N, immutable" } }`.
 */
function isNitroPublicAssetCacheRoute(route: FarmVercelRoute): boolean {
  if (route.continue !== true || route.has || !route.headers || !route.src?.endsWith("/(.*)")) {
    return false;
  }
  const headers = Object.entries(route.headers);
  return (
    headers.length === 1 &&
    headers[0]![0].toLowerCase() === "cache-control" &&
    /^public,\s*max-age=\d+,\s*immutable$/i.test(headers[0]![1])
  );
}

/**
 * The routes that send the server actions of prerendered pages to Farm's server. The browser posts
 * an action to its page's URL, and Vercel refuses a POST to a static file (405). As for Markdown,
 * the server runs every middleware, and many pages take several routes.
 */
export function createFarmVercelActionRoutes(publicPaths: readonly string[]): FarmVercelRoute[] {
  return groupFarmVercelRouteAlternatives([...new Set(publicPaths)], escapeRegExp).map((group) => ({
    src: group.src,
    methods: ["POST"],
    dest: "/__nitro",
  }));
}
