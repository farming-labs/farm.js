/**
 * Farm.js SSG (Static Site Generation) Module
 *
 * Handles collection and pre-rendering of SSG pages at build time.
 *
 * SSR is the default - pages render on each request
 * SSG is opt-in via `export const ssg = true`, Next-compatible route
 * config exports, or a top-of-file rendering directive.
 *
 * @example
 * ```tsx
 * // SSG Page
 * export const ssg = true;
 * export default function AboutPage() {
 *   return <h1>About</h1>;
 * }
 *
 * // SSG with ISR
 * export const ssg = true;
 * export const revalidate = 60;
 * export default async function ProductsPage() {
 *   const products = await fetchProducts();
 *   return <ProductList products={products} />;
 * }
 *
 * // Dynamic SSG
 * export const ssg = true;
 * export async function getStaticPaths() {
 *   const posts = await fetchPosts();
 *   return posts.map(post => ({ slug: post.slug }));
 * }
 * export default async function BlogPost({ params }) {
 *   return <article>{params.slug}</article>;
 * }
 *
 * // Next-compatible route config
 * export const dynamic = "force-static";
 * export const revalidate = 60;
 *
 * // PPR/static-shell route
 * export const experimental_ppr = true;
 * export const revalidate = 60;
 *
 * // Directive config
 * "use ssg; 60";
 * export default function DocsPage() {
 *   return <h1>Docs</h1>;
 * }
 * ```
 */

import { readFileSync } from "fs";
import { readFile } from "fs/promises";
import { matchFarmRoute } from "./router";
import { isFarmMarkdownPageFile } from "./app-markdown-runtime";
import { hasActiveFarmSourceSnapshot, readFarmSnapshotSource } from "./utils/source-snapshot";
import {
  mergeRouteRenderingDirectiveConfig,
  type DirectiveRenderingConfig,
  type RouteRenderingConfig,
  type RouteRenderingDynamic,
  type RouteRenderingOptions,
} from "./route-rendering";
import {
  getOptionalCatchAllParameterNames,
  materializeSSGRoutePath,
  normalizeStaticPathParams,
} from "./ssg-paths";
import type { RouteModule, SSGPage, SSGCollectionResult } from "./types";

interface RouteEntry {
  path: string;
  filePath: string;
  isDynamic: boolean;
  pattern: string;
}

export type {
  DirectiveRenderingConfig,
  RouteRenderingConfig,
  RouteRenderingDynamic,
  RouteRenderingOptions,
} from "./route-rendering";

export interface StaticRouteCandidateAnalysis {
  candidate: boolean;
  blockers: string[];
}

const REQUEST_API_LABELS = new Map<string, string>([
  ["cookies", "request cookies"],
  ["headers", "request headers"],
  ["getCurrentRequest", "the current Request"],
  ["useSearchParams", "URL search parameters"],
  ["auth", "request authentication"],
  ["getServerSession", "request authentication"],
  ["getSession", "request authentication"],
  ["currentUser", "request authentication"],
]);

const ROUTE_PROP_LABELS = new Map<string, string>([
  ["searchParams", "URL search parameters"],
  ["middleware", "middleware request data"],
  ["middlewareData", "middleware request data"],
  ["context", "request context"],
]);

const REQUEST_API_CANDIDATE_PATTERN = new RegExp(
  `\\b(?:${[...REQUEST_API_LABELS.keys()].join("|")})\\b`,
);
const ROUTE_PROP_CANDIDATE_PATTERN = new RegExp(
  `\\b(?:${[...ROUTE_PROP_LABELS.keys()].join("|")})\\b`,
);
const REQUEST_BOUND_CANDIDATE_PATTERN = new RegExp(
  `\\b(?:${[...REQUEST_API_LABELS.keys(), ...ROUTE_PROP_LABELS.keys()].join("|")})\\b`,
);

/**
 * Resolve route rendering from Farm exports, Next-compatible exports, and
 * top-of-file directives such as `"use ssg";` or `"use ssg; 60";`.
 */
function resolveConfiguredRouteRenderingConfig(
  mod: RouteModule | null | undefined,
  source?: string,
  options?: RouteRenderingOptions,
): RouteRenderingConfig {
  return mergeRouteRenderingDirectiveConfig(parseRouteRenderingDirective(source), mod, options);
}

/**
 * Resolve the effective rendering mode. Direct request reads make an explicitly
 * static route dynamic so request-specific HTML cannot enter a shared artifact.
 */
export function resolveRouteRenderingConfig(
  mod: RouteModule | null | undefined,
  source?: string,
  options?: RouteRenderingOptions,
): RouteRenderingConfig {
  const rendering = resolveConfiguredRouteRenderingConfig(mod, source, options);
  if (!rendering.ssg || !source) {
    return rendering;
  }

  const requestBlockers = findRequestBoundSourceBlockers(source);
  if (requestBlockers.length === 0) {
    return rendering;
  }

  return {
    ...rendering,
    ssg: false,
    revalidate: undefined,
  };
}

export async function resolveRouteRenderingConfigFromFile(
  mod: RouteModule | null | undefined,
  filePath: string,
  options?: RouteRenderingOptions,
  preloadedSource?: string,
): Promise<RouteRenderingConfig> {
  const source =
    preloadedSource !== undefined
      ? preloadedSource
      : await readFile(filePath, "utf8").catch(() => undefined);
  return resolveRouteRenderingConfig(mod, source, options);
}

/**
 * `resolveRouteRenderingConfigFromFile` for a long-lived dev renderer, remembered per loaded
 * route module. An edit to the page or anything it imports makes Vite evaluate a new module
 * object, which misses the cache and reads the file again.
 */
export function createRouteRenderingConfigResolver() {
  const cache = new WeakMap<object, Map<string, RouteRenderingConfig>>();
  return async (
    mod: RouteModule | null | undefined,
    filePath: string,
    options?: RouteRenderingOptions,
  ): Promise<RouteRenderingConfig> => {
    const key = `${filePath}\0${options?.experimentalPPR === true ? "1" : "0"}`;
    const byModule = mod && typeof mod === "object" ? cache.get(mod) : undefined;
    const cached = byModule?.get(key);
    if (cached) return cached;
    const resolved = await resolveRouteRenderingConfigFromFile(mod, filePath, options);
    if (mod && typeof mod === "object") {
      if (byModule) byModule.set(key, resolved);
      else cache.set(mod, new Map([[key, resolved]]));
    }
    return resolved;
  };
}

/**
 * Conservatively identify a route that may be safe to pre-render.
 *
 * This intentionally produces a suggestion rather than changing rendering:
 * request-bound work can live in a transitive import, which source inspection
 * of the route module cannot prove safe. Explicit route config always wins.
 */
export function analyzeStaticRouteCandidate(
  mod: RouteModule | null | undefined,
  source: string | undefined,
  options: {
    isDynamic?: boolean;
    /**
     * Count `dynamic = "auto"` as no rendering config. It renders per request like no export
     * today, and experimental.staticPages reads it as "let Farm decide", as Next.js does.
     */
    dynamicAutoIsUnset?: boolean;
  } = {},
): StaticRouteCandidateAnalysis {
  const blockers: string[] = [];

  if (!source) {
    blockers.push("route source is unavailable");
  }

  // A dynamic route that lists its params can be prerendered once per entry, which
  // `force-static` does with the list.
  if (options.isDynamic && !listsStaticPaths(mod)) {
    blockers.push("the route has dynamic path segments");
  }

  if (
    hasExplicitRenderingConfig(
      options.dynamicAutoIsUnset && mod?.dynamic === "auto" ? { ...mod, dynamic: undefined } : mod,
      source,
    )
  ) {
    blockers.push("the route already has explicit rendering config");
  }

  if (source) {
    blockers.push(...findRequestBoundSourceBlockers(source));
  }

  return {
    candidate: blockers.length === 0,
    blockers,
  };
}

export function findRequestBoundSourceBlockers(source: string): string[] {
  if (!REQUEST_BOUND_CANDIDATE_PATTERN.test(source)) {
    return [];
  }

  const blockers = new Set<string>();
  const code = stripCommentsAndLiteralContents(source);

  if (REQUEST_API_CANDIDATE_PATTERN.test(code) && /\bimport\b/.test(source)) {
    const importClauses = readStaticImportClauses(stripComments(source));
    for (const binding of readRequestApiImportBindings(importClauses)) {
      if (new RegExp(`\\b${escapeRegExp(binding.local)}\\s*(?:\\?\\.\\s*)?\\(`).test(code)) {
        blockers.add(`the route reads ${binding.label}`);
      }
    }

    for (const namespace of readNamespaceImportBindings(importClauses)) {
      for (const [name, label] of REQUEST_API_LABELS) {
        if (
          new RegExp(
            `\\b${escapeRegExp(namespace)}\\s*(?:\\?\\.\\s*|\\.\\s*)${name}\\s*(?:\\?\\.\\s*)?\\(`,
          ).test(code)
        ) {
          blockers.add(`the route reads ${label}`);
        }
      }
    }
  }

  if (ROUTE_PROP_CANDIDATE_PATTERN.test(code)) {
    const params = readDefaultRouteParameters(code);
    if (params) {
      for (const [name, label] of ROUTE_PROP_LABELS) {
        if (new RegExp(`\\b${name}\\b`).test(params)) {
          blockers.add(`the route reads ${label}`);
        }
      }

      const propsName = params.match(/^\s*([A-Za-z_$][\w$]*)\s*(?::|,|$)/)?.[1];
      if (propsName) {
        for (const [name, label] of ROUTE_PROP_LABELS) {
          if (new RegExp(`\\b${escapeRegExp(propsName)}\\s*\\.\\s*${name}\\b`).test(code)) {
            blockers.add(`the route reads ${label}`);
          }
          if (
            new RegExp(`\\{[^}]*\\b${name}\\b[^}]*\\}\\s*=\\s*${escapeRegExp(propsName)}\\b`).test(
              code,
            )
          ) {
            blockers.add(`the route reads ${label}`);
          }
        }
      }
    }
  }

  return [...blockers];
}

function readRequestApiImportBindings(
  importClauses: readonly string[],
): Array<{ local: string; label: string }> {
  const bindings: Array<{ local: string; label: string }> = [];
  for (const clause of importClauses) {
    const namedGroup = clause.match(/\{([\s\S]*?)\}/)?.[1];
    for (const rawSpecifier of (namedGroup ?? "").split(",")) {
      const specifier = rawSpecifier.trim().replace(/^type\s+/, "");
      const imported = specifier.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      if (!imported?.[1]) continue;
      const label = REQUEST_API_LABELS.get(imported[1]);
      if (label) bindings.push({ local: imported[2] ?? imported[1], label });
    }

    const local = clause.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/)?.[1];
    if (local) {
      const label = REQUEST_API_LABELS.get(local);
      if (label) bindings.push({ local, label });
    }
  }

  return bindings;
}

function readNamespaceImportBindings(importClauses: readonly string[]): string[] {
  return importClauses
    .map((clause) => clause.match(/\*\s*as\s*([A-Za-z_$][\w$]*)/)?.[1])
    .filter((binding): binding is string => Boolean(binding));
}

function readStaticImportClauses(source: string): string[] {
  return [...source.matchAll(/\bimport\s+(?!\()([\s\S]*?)\s+from\s*["'][^"']+["']/g)]
    .map((match) => match[1])
    .filter((clause): clause is string => Boolean(clause));
}

function readDefaultRouteParameters(code: string): string | undefined {
  const inlineParams =
    code.match(/\bexport\s+default\s+(?:async\s+)?function\b[^(]*\(([^)]*)\)/)?.[1] ??
    code.match(/\bexport\s+default\s+(?:async\s+)?\(([^)]*)\)\s*=>/)?.[1];
  if (inlineParams !== undefined) return inlineParams;

  const binding =
    code.match(/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;?/)?.[1] ??
    code.match(/\bexport\s*\{\s*([A-Za-z_$][\w$]*)\s+as\s+default\s*\}/)?.[1];
  if (!binding) return undefined;
  const escapedBinding = escapeRegExp(binding);

  return (
    code.match(new RegExp(`\\bfunction\\s+${escapedBinding}\\s*\\(([^)]*)\\)`))?.[1] ??
    code.match(
      new RegExp(
        `\\b(?:const|let|var)\\s+${escapedBinding}\\s*=\\s*(?:async\\s+)?\\(([^)]*)\\)\\s*=>`,
      ),
    )?.[1] ??
    code.match(
      new RegExp(`\\b(?:const|let|var)\\s+${escapedBinding}\\s*=\\s*function\\s*\\(([^)]*)\\)`),
    )?.[1]
  );
}

function stripCommentsAndLiteralContents(source: string): string {
  return sanitizeSource(source, true);
}

function stripComments(source: string): string {
  return sanitizeSource(source, false);
}

function sanitizeSource(source: string, maskLiterals: boolean): string {
  // Masked [start, end) UTF-16 ranges, in source order. Indexing code units keeps masks aligned
  // with `source[index]` when the file contains characters outside the BMP, such as emoji.
  const ranges: number[] = [];
  const mask = (start: number, end: number) => {
    end = Math.min(end, source.length);
    if (end <= start) return;
    if (ranges[ranges.length - 1] === start) ranges[ranges.length - 1] = end;
    else ranges.push(start, end);
  };

  const scanQuoted = (start: number, quote: "'" | '"'): number => {
    let index = start + 1;
    while (index < source.length) {
      if (source[index] === "\\") {
        index += 2;
        continue;
      }
      const character = source[index];
      index += 1;
      if (character === quote) break;
    }
    if (maskLiterals) mask(start, index);
    return index;
  };

  const scanCode = (start: number, stopAtTemplateBrace: boolean): number => {
    let index = start;
    let braceDepth = 0;
    while (index < source.length) {
      const character = source[index];
      const next = source[index + 1];
      if (character === "/" && next === "/") {
        let end = index;
        while (end < source.length && source[end] !== "\n" && source[end] !== "\r") end += 1;
        mask(index, end);
        index = end;
        continue;
      }
      if (character === "/" && next === "*") {
        const close = source.indexOf("*/", index + 2);
        const end = close === -1 ? source.length : close + 2;
        mask(index, end);
        index = end;
        continue;
      }
      if (character === "'" || character === '"') {
        index = scanQuoted(index, character);
        continue;
      }
      if (character === "`") {
        let segmentStart = index;
        index += 1;
        while (index < source.length) {
          if (source[index] === "\\") {
            index += 2;
          } else if (source[index] === "`") {
            index += 1;
            break;
          } else if (source[index] === "$" && source[index + 1] === "{") {
            if (maskLiterals) mask(segmentStart, index + 2);
            index = scanCode(index + 2, true);
            segmentStart = index;
          } else {
            index += 1;
          }
        }
        if (maskLiterals) mask(segmentStart, index);
        continue;
      }
      if (character === "{") {
        braceDepth += 1;
      } else if (character === "}") {
        if (stopAtTemplateBrace && braceDepth === 0) {
          if (maskLiterals) mask(index, index + 1);
          return index + 1;
        }
        braceDepth = Math.max(0, braceDepth - 1);
      }
      index += 1;
    }
    return index;
  };

  scanCode(0, false);
  let output = "";
  let cursor = 0;
  for (let index = 0; index < ranges.length; index += 2) {
    const start = ranges[index]!;
    const end = ranges[index + 1]!;
    output +=
      source.slice(cursor, start) +
      source.slice(start, end).replace(/[^\r\n]+/g, (run) => " ".repeat(run.length));
    cursor = end;
  }
  return output + source.slice(cursor);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether a route module exports the list of params it can be prerendered with. */
function listsStaticPaths(mod: RouteModule | null | undefined): boolean {
  return (
    typeof mod?.getStaticPaths === "function" || typeof mod?.generateStaticParams === "function"
  );
}

function hasExplicitRenderingConfig(
  mod: RouteModule | null | undefined,
  source: string | undefined,
): boolean {
  return (
    typeof mod?.ssg === "boolean" ||
    typeof mod?.ppr === "boolean" ||
    typeof mod?.experimental_ppr === "boolean" ||
    typeof mod?.revalidate !== "undefined" ||
    typeof mod?.dynamic !== "undefined" ||
    typeof parseRouteRenderingDirective(source) !== "undefined"
  );
}

export function parseRouteRenderingDirective(
  source: string | undefined,
): DirectiveRenderingConfig | undefined {
  if (!source) {
    return undefined;
  }

  for (const directive of readDirectivePrologue(source)) {
    const config = parseKnownRenderingDirective(directive);
    if (config) {
      return config;
    }
  }

  return undefined;
}

/**
 * A route's rendering directive as the production runtime needs it: the parsed directive plus
 * whether its source reads request state. The runtime only sees module exports, so the build
 * decides `requestBound` here and bakes it into the generated server entry, where
 * `mergeRouteRenderingDirectiveConfig` combines it with the module's exports.
 */
export function readRouteRenderingDirectiveFromFile(
  modulePath: string,
  preloadedSource?: string,
): DirectiveRenderingConfig | undefined {
  try {
    const source =
      preloadedSource ??
      (hasActiveFarmSourceSnapshot() ? readFarmSnapshotSource(modulePath) : null) ??
      readFileSync(modulePath, "utf8");
    const directive = parseRouteRenderingDirective(source);
    // Without requestBound the runtime merge happily resolves ssg for a route the build already
    // demoted to per-request rendering, and stamps a shared cache-control on it.
    if (findRequestBoundSourceBlockers(source).length === 0) return directive;
    return { ...(directive ?? { ssg: false, ppr: false, directive: "" }), requestBound: true };
  } catch {
    return undefined;
  }
}

function parseKnownRenderingDirective(directive: string): DirectiveRenderingConfig | undefined {
  const normalized = directive.trim().toLowerCase();
  const match = normalized.match(
    /^use\s+(ssg|static|isr|ssr|dynamic|ppr)(?:\s*[;:]\s*(\d+))?\s*;?$/,
  );

  if (!match?.[1]) {
    return undefined;
  }

  const mode = match[1];
  const revalidate = match[2] ? Number(match[2]) : undefined;

  if (mode === "ssr" || mode === "dynamic") {
    return {
      ssg: false,
      ppr: false,
      dynamic: "force-dynamic",
      directive,
    };
  }

  if (mode === "ppr") {
    return {
      ssg: false,
      ppr: true,
      revalidate: typeof revalidate === "number" && revalidate > 0 ? revalidate : undefined,
      directive,
    };
  }

  return {
    ssg: true,
    ppr: false,
    dynamic: "force-static",
    revalidate: typeof revalidate === "number" && revalidate > 0 ? revalidate : undefined,
    directive,
  };
}

function readDirectivePrologue(source: string): string[] {
  const directives: string[] = [];
  let index = skipTrivia(source, 0);

  while (index < source.length) {
    const parsed = readStringStatement(source, index);
    if (!parsed) {
      break;
    }

    directives.push(parsed.value);
    index = skipTrivia(source, parsed.end);
  }

  return directives;
}

function skipTrivia(source: string, start: number): number {
  let index = start;

  while (index < source.length) {
    const char = source[index];

    if (char && /\s/.test(char)) {
      index += 1;
      continue;
    }

    if (source.startsWith("//", index)) {
      const nextLine = source.indexOf("\n", index + 2);
      index = nextLine === -1 ? source.length : nextLine + 1;
      continue;
    }

    if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      index = end === -1 ? source.length : end + 2;
      continue;
    }

    break;
  }

  return index;
}

function readStringStatement(
  source: string,
  start: number,
): { value: string; end: number } | undefined {
  const quote = source[start];
  if (quote !== '"' && quote !== "'") {
    return undefined;
  }

  let value = "";
  let index = start + 1;

  while (index < source.length) {
    const char = source[index];
    if (char === "\\") {
      value += source.slice(index, index + 2);
      index += 2;
      continue;
    }

    if (char === quote) {
      index += 1;
      const semicolonIndex = skipHorizontalWhitespace(source, index);
      const end = source[semicolonIndex] === ";" ? semicolonIndex + 1 : index;
      return { value, end };
    }

    value += char ?? "";
    index += 1;
  }

  return undefined;
}

function skipHorizontalWhitespace(source: string, start: number): number {
  let index = start;
  while (source[index] === " " || source[index] === "\t" || source[index] === "\r") {
    index += 1;
  }
  return index;
}

/**
 * Collect SSG pages from route modules
 *
 * Scans all routes and categorizes them into:
 * - SSG pages: Pre-rendered at build time
 * - SSR routes: Rendered on each request
 *
 * @param routes - Array of route entries
 * @param loadModule - Function to load a route module
 * @returns SSG pages and SSR routes
 */
export async function collectSSGPages(
  routes: RouteEntry[],
  loadModule: (filePath: string, route: RouteEntry) => Promise<RouteModule>,
  options: {
    suggestStaticRendering?: boolean;
    /**
     * Routes a docs adapter renders, which ignore route config: a static candidate among them
     * is pointed at `docs.prerender` instead of `force-static`, or not at all once it is set.
     */
    docsAdapterRoutes?: { owns: (routePath: string) => boolean; prerender: boolean };
    /**
     * Also list the pages that set no rendering mode and pass {@link analyzeStaticRouteCandidate},
     * one entry per URL: all of them (experimental.staticPages), or those a route rule prerenders.
     * The build renders each once and writes only those whose render read no request state. They
     * take the hint's place.
     */
    staticCandidates?: boolean | PrerenderRuleSelection;
    /** Optional cached source reader to avoid re-reading route files from disk. */
    readSource?: (filePath: string) => Promise<string | undefined>;
  } = {},
): Promise<SSGCollectionResult> {
  const ssgPages: SSGPage[] = [];
  const ssrRoutes: string[] = [];
  const staticCandidates: SSGPage[] = [];
  const staticCandidateRoutes: string[] = [];
  let staticCandidateDocsPages = 0;

  for (const route of routes) {
    try {
      const mod = await loadModule(route.filePath, route);

      if (!mod) {
        ssrRoutes.push(route.path);
        continue;
      }

      const source = options.readSource
        ? await options.readSource(route.filePath)
        : await readFile(route.filePath, "utf8").catch(() => undefined);
      // The docs runtime answers its Markdown pages before any page route, so their route config
      // does not apply to them: `docs.prerender` decides whether they are written as files.
      if (options.docsAdapterRoutes?.owns(route.path) && isFarmMarkdownPageFile(route.filePath)) {
        ssrRoutes.push(route.path);
        if (
          options.suggestStaticRendering !== false &&
          analyzeStaticRouteCandidate(null, source, { isDynamic: route.isDynamic }).candidate
        ) {
          staticCandidateDocsPages += 1;
        }
        continue;
      }
      const configuredRendering = resolveConfiguredRouteRenderingConfig(mod, source);
      let rendering = configuredRendering;
      if (configuredRendering.ssg && source) {
        const blockers = findRequestBoundSourceBlockers(source);
        if (blockers.length > 0) {
          rendering = {
            ...configuredRendering,
            ssg: false,
            revalidate: undefined,
          };
          console.warn(
            `[Farm.js] Static rendering disabled for "${route.path}" because ${blockers.join(
              " and ",
            )}. Farm will render this route on each request instead.`,
          );
        }
      }

      // Check if page is marked for SSG
      if (rendering.ssg) {
        if (route.isDynamic) {
          // Dynamic SSG route requires getStaticPaths
          const getStaticPaths = mod.getStaticPaths || mod.generateStaticParams;

          if (!getStaticPaths) {
            throw new Error(
              `Dynamic SSG route "${route.path}" requires getStaticPaths export. ` +
                `Add: export function getStaticPaths() { return [{ paramName: 'value' }]; }`,
            );
          }

          // Get all paths to pre-render
          const paths = await getStaticPaths();

          // Materialize every path before adding any of them. If one entry is
          // invalid, the outer error handler can safely fall the whole route
          // back to SSR without leaving a partial SSG manifest behind.
          const optionalCatchAllParams = getOptionalCatchAllParameterNames(route.path);
          const materializedPages = paths.map((params) => ({
            urlPath: materializeSSGRoutePath(route.path, params),
            filePath: route.filePath,
            params: normalizeStaticPathParams(params, optionalCatchAllParams),
            revalidate: rendering.revalidate,
          }));

          ssgPages.push(...materializedPages);
        } else {
          // Static SSG page
          ssgPages.push({
            urlPath: route.path,
            filePath: route.filePath,
            params: {},
            revalidate: rendering.revalidate,
          });
        }
      } else {
        // SSR route (default)
        ssrRoutes.push(route.path);

        if (
          options.staticCandidates &&
          !options.docsAdapterRoutes?.owns(route.path) &&
          ruleMayPrerenderRoute(options.staticCandidates, route.path) &&
          analyzeStaticRouteCandidate(mod, source, {
            isDynamic: route.isDynamic,
            dynamicAutoIsUnset: true,
          }).candidate
        ) {
          const pages = await listStaticCandidatePages(route, mod);
          const { staticCandidates: selection } = options;
          staticCandidates.push(
            ...(selection === true
              ? pages
              : pages.filter((page) => selection.includes(page.urlPath))),
          );
        } else if (
          options.suggestStaticRendering !== false &&
          analyzeStaticRouteCandidate(mod, source, { isDynamic: route.isDynamic }).candidate
        ) {
          if (options.docsAdapterRoutes?.owns(route.path)) staticCandidateDocsPages += 1;
          else staticCandidateRoutes.push(route.path);
        }
      }
    } catch (error) {
      console.error(`Error processing route ${route.path}:`, error);
      // Fall back to SSR for problematic routes
      ssrRoutes.push(route.path);
    }
  }

  if (staticCandidateRoutes.length > 0) {
    const visibleRoutes = staticCandidateRoutes.slice(0, 10);
    const remainingCount = staticCandidateRoutes.length - visibleRoutes.length;
    const remainingSuffix = remainingCount > 0 ? `\n  …and ${remainingCount} more` : "";

    console.warn(
      `[Farm.js] ${staticCandidateRoutes.length} route${
        staticCandidateRoutes.length === 1 ? " appears" : "s appear"
      } eligible for static rendering:\n  ${visibleRoutes.join("\n  ")}${remainingSuffix}\n` +
        `Add \`export const dynamic = "force-static";\` after verifying that imported code ` +
        `does not read cookies, headers, authentication, or other request data.`,
    );
  }

  if (staticCandidateDocsPages > 0 && !options.docsAdapterRoutes?.prerender) {
    console.warn(
      `[Farm.js] ${staticCandidateDocsPages} docs page${
        staticCandidateDocsPages === 1 ? " renders" : "s render"
      } on each request. Set \`docs.prerender: true\` in farm.config.ts to prerender docs ` +
        `pages on Node and serverless targets.`,
    );
  }

  return {
    ssg: ssgPages,
    ssr: ssrRoutes,
    ...(options.staticCandidates ? { staticCandidates } : {}),
  };
}

/**
 * One page per URL of a static candidate. Listing a dynamic route's params runs app code, so a
 * list that fails keeps the route server-handled with a warning instead of failing the build: the
 * page asked for nothing.
 */
/** The pages route rules prerender, for a build that doesn't try every page. */
export interface PrerenderRuleSelection {
  /** Whether the rules for this page path prerender it. */
  includes: (urlPath: string) => boolean;
  /** The rules' own paths that name a single page. */
  paths: readonly string[];
}

function ruleMayPrerenderRoute(
  selection: true | PrerenderRuleSelection,
  routePath: string,
): boolean {
  if (selection === true || selection.includes(routePath)) return true;
  return selection.paths.some((pathname) => matchFarmRoute(routePath, pathname) !== null);
}

async function listStaticCandidatePages(
  route: { path: string; filePath: string; isDynamic?: boolean },
  mod: RouteModule,
): Promise<SSGPage[]> {
  if (!route.isDynamic) return [{ urlPath: route.path, filePath: route.filePath, params: {} }];
  try {
    const getStaticPaths = mod.getStaticPaths || mod.generateStaticParams;
    const paths = getStaticPaths ? await getStaticPaths() : [];
    const optionalCatchAllParams = getOptionalCatchAllParameterNames(route.path);
    return paths.map((params) => ({
      urlPath: materializeSSGRoutePath(route.path, params),
      filePath: route.filePath,
      params: normalizeStaticPathParams(params, optionalCatchAllParams),
    }));
  } catch (error) {
    console.warn(
      `[Farm.js] Keeping "${route.path}" server-handled because ` +
        `listing its params failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}

/**
 * Check if a route module is SSG
 */
export function isSSGModule(mod: RouteModule | null | undefined): boolean {
  return resolveRouteRenderingConfig(mod).ssg;
}

/**
 * Check if a route module has ISR (Incremental Static Regeneration)
 */
export function hasISR(mod: RouteModule | null | undefined): boolean {
  const rendering = resolveRouteRenderingConfig(mod);
  return rendering.ssg && typeof rendering.revalidate === "number" && rendering.revalidate > 0;
}

/**
 * Get revalidation interval for a module
 */
export function getRevalidateInterval(mod: RouteModule | null | undefined): number | undefined {
  return resolveRouteRenderingConfig(mod).revalidate;
}

/**
 * Check if a route module has PPR/static-shell caching enabled.
 */
export function hasPPR(
  mod: RouteModule | null | undefined,
  options?: RouteRenderingOptions,
): boolean {
  return resolveRouteRenderingConfig(mod, undefined, options).ppr;
}

/**
 * Generate SSG manifest for production builds
 */
export function generateSSGManifest(pages: SSGPage[]): string {
  return JSON.stringify(
    pages.map((page) => ({
      urlPath: page.urlPath,
      params: page.params,
      revalidate: page.revalidate,
    })),
    null,
    2,
  );
}

/**
 * Check if a URL path matches an SSG page
 */
export function matchSSGPage(urlPath: string, ssgPages: SSGPage[]): SSGPage | undefined {
  const normalizedPath = urlPath === "/" ? "/" : urlPath.replace(/\/$/, "");
  return ssgPages.find((page) => page.urlPath === normalizedPath);
}

/** One lookup per request instead of a scan of every prerendered page. */
export function indexSSGPages(pages: readonly SSGPage[]): Map<string, SSGPage> {
  const index = new Map<string, SSGPage>();
  for (const page of pages) index.set(page.urlPath, page);
  return index;
}
