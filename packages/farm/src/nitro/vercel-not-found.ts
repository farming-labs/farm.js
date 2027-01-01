import {
  FARM_VERCEL_MARKDOWN_ACCEPT_PATTERN,
  groupFarmVercelRouteAlternatives,
  type FarmVercelRoute,
} from "./vercel-assets";
import { farmRoutePatternToVercelSource } from "./vercel-route-runtime";

/**
 * The URL `farm build` requests the not-found page at, and the file it writes. Vercel serves
 * that file, with status 404, to a request no route of the server could answer.
 */
export const FARM_STATIC_NOT_FOUND_PATH = "/404.html";

/**
 * The type of the answer the server gives the build's request for the not-found page when that
 * page can't be a file. Its body says why. Only the build's prerender worker ever gets it.
 */
export const FARM_STATIC_NOT_FOUND_REFUSAL_TYPE = "application/x-farm-static-not-found-refusal";

export interface FarmVercelStaticNotFoundInput {
  basePath?: string;
  /** Route patterns the server answers, in file-route syntax: app pages and metadata routes. */
  routePatterns: readonly string[];
  /** Route patterns the server answers along with every path below them, such as `/api`. */
  prefixPatterns: readonly string[];
  /** Exact paths the server answers, such as framework and plugin endpoints. */
  paths: readonly string[];
  /**
   * Redirect, rewrite, middleware matcher and integration route sources. Every path a source
   * could match reaches the server; see {@link getFarmMatcherSourceAlternative}.
   */
  matcherSources: readonly string[];
  /** The app runs server actions, which the not-found page posts to the missing URL. */
  serverActions?: boolean;
}

/**
 * The routes that replace "send everything else to the server" on Vercel. Requests for a path
 * the server could answer still go to it; every other path gets the not-found page the build
 * wrote, as Next.js serves its 404 page. Some requests keep the server's answer at any path: a
 * Markdown URL (`.md`) and a request asking for Markdown, which get a Markdown 404, and the server
 * actions of the not-found page, called by JavaScript (a header) or posted by a form React rendered
 * (multipart). Other posts, such as a probe's, get the built page.
 *
 * The server answers an app path both below the base path and without it, so with a base path
 * each path reaches the server in both spellings. Vercel matches routes without regard to case,
 * so the routes can only send more requests to the server than it answers, never fewer.
 */
export function createFarmVercelStaticNotFoundRoutes(
  input: FarmVercelStaticNotFoundInput,
): FarmVercelRoute[] {
  const basePath = normalizeBasePath(input.basePath);
  const alternatives = new Set<string>();
  for (const base of new Set(["", basePath])) {
    for (const pattern of input.routePatterns) {
      alternatives.add(withOptionalTrailingSlash(farmRoutePatternToVercelSource(pattern, base)));
    }
    for (const pattern of input.prefixPatterns) {
      const source = farmRoutePatternToVercelSource(pattern, base);
      alternatives.add(source === "/" ? "/.*" : `${source}(?:/.*)?`);
    }
    for (const pathname of input.paths) {
      alternatives.add(withOptionalTrailingSlash(escapeRegExp(withBasePath(pathname, base))));
    }
    for (const source of input.matcherSources) {
      const alternative = getFarmMatcherSourceAlternative(source);
      if (alternative === null) {
        throw new Error(
          `Farm cannot serve a static 404 page: ${JSON.stringify(source)} can match any path.`,
        );
      }
      alternatives.add(`${escapeRegExp(base)}${alternative}`);
    }
    // A Markdown copy of any page: the server answers it or refuses it with a Markdown 404.
    alternatives.add(`${escapeRegExp(base)}/.*\\.md`);
  }

  return [
    ...groupFarmVercelRouteAlternatives([...alternatives], (source) => source).map((group) => ({
      src: group.src,
      dest: "/__nitro",
    })),
    {
      src: "/.*",
      has: [{ type: "header", key: "accept", value: FARM_VERCEL_MARKDOWN_ACCEPT_PATTERN }],
      dest: "/__nitro",
    },
    ...(input.serverActions
      ? [
          // FARM_FORM_ACTION_HEADER
          { type: "header" as const, key: "f-action" },
          { type: "header" as const, key: "content-type", value: "multipart/form-data.*" },
        ].map((header) => ({ src: "/.*", methods: ["POST"], has: [header], dest: "/__nitro" }))
      : []),
    { src: "/.*", dest: withBasePath(FARM_STATIC_NOT_FOUND_PATH, basePath), status: 404 },
  ];
}

/**
 * A Vercel route alternative that matches at least every path a redirect, rewrite, middleware
 * matcher or integration route source can match, without translating its pattern syntax: the
 * literal text before the source's first parameter, wildcard or group, followed by anything.
 * When that text ends a segment, the segment boundary is kept optional, since `/old/:slug?` or
 * `/files/:path*` also matches `/old` or `/files`. A source without any of them, `/` included,
 * matches its own path. `null` means the source may match any path.
 */
export function getFarmMatcherSourceAlternative(source: string): string | null {
  const normalized = source.startsWith("/") ? source : `/${source}`;
  const special = normalized.search(/[:*?()[\]{}+\\|^$]/);
  const literal = special === -1 ? normalized : normalized.slice(0, special);
  const prefix = literal.replace(/\/+$/, "");
  if (special === -1) return prefix ? `${escapeRegExp(prefix)}(?:/.*)?` : "/?";
  if (literal.endsWith("/")) return prefix ? `${escapeRegExp(prefix)}(?:/.*)?` : null;
  return `${escapeRegExp(literal)}.*`;
}

/**
 * The routes of handlers in Nitro's config beyond Farm's own, which a plugin's or an
 * integration's Nitro module adds (`@farm.js/agent` mounts its API and Vercel crons this way).
 * `null` when one may answer any path. experimental.staticNotFound sends their paths to the
 * server too.
 */
export function getFarmStaticNotFoundHandlerSources(
  handlers: ReadonlyArray<{ route?: string; handler: string }>,
  farmHandlers: ReadonlySet<string>,
): string[] | null {
  const sources: string[] = [];
  for (const handler of handlers) {
    if (farmHandlers.has(handler.handler)) continue;
    if (!handler.route || getFarmMatcherSourceAlternative(handler.route) === null) return null;
    sources.push(handler.route);
  }
  return sources;
}

// Both spellings reach the server, which redirects the one `trailingSlash` does not use.
function withOptionalTrailingSlash(source: string): string {
  return source === "/" || source.endsWith("/") ? source : `${source}/?`;
}

function withBasePath(pathname: string, basePath: string): string {
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  if (!basePath) return normalized;
  return normalized === "/" ? basePath : `${basePath}${normalized}`;
}

function normalizeBasePath(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || trimmed === "/") return "";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/g, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
