import { pathToFileURL } from "url";
import type { ComponentType } from "react";
import type { Metadata, RouteModule } from "./types";
import {
  FARM_MARKDOWN_PAGE_CHECK_HEADER,
  _getFarmMarkdownPageCheckToken,
  _getFarmMarkdownPath,
  _isFarmMarkdownPageCheck,
  _resolveFarmMarkdownIndexAlias,
  requestAcceptsMarkdown,
  type FarmMarkdownRoutePathname,
} from "./markdown";
import { withoutFarmDeploymentCookie } from "./deployment";
import { createFarmMarkdownViewResponse } from "./markdown-view";
import { FARM_ANONYMOUS_CLIENT_ADDRESS } from "./anonymous-client-address";
import type { FarmMdxComponents, FarmMdxResolvedConfig } from "./app-markdown-config";
import type { FarmRendererServerModule } from "./renderer";

// Preserve the existing entry points while keeping response-only imports
// independent of the MDX compiler's dynamic dependency graph.
export {
  FARM_MARKDOWN_CONTENT_TYPE,
  createFarmMarkdownErrorBody,
  farmRequestWantsMarkdown,
} from "./markdown";

export interface FarmMarkdownPageSource {
  source: string;
  filePath: string;
}

export interface FarmMarkdownPageModuleInput extends FarmMarkdownPageSource {
  /**
   * The page's MDX components, or a function that loads them. The function runs once, when the
   * page first renders, so loading the route module for its metadata or rendering config does not
   * evaluate the components' module graph.
   */
  components?: FarmMdxComponents | (() => Promise<FarmMdxComponents>);
  config?: FarmMdxResolvedConfig;
  /**
   * The app's server renderer, when it isn't React. The page is built from its element
   * primitives, so the renderer only gets elements it created.
   */
  renderer?: FarmMarkdownPageRenderer;
  /**
   * Loads the page's compiled code, which the build bundles for a runtime that can't compile code
   * from a string. Without it, the page is compiled when it first renders.
   */
  compiled?: () => Promise<{ default: FarmMarkdownPageCode }>;
}

/** A page's compiled code: a function that returns the page's exports. */
type FarmMarkdownPageCode = (
  options: Record<string, unknown>,
) => Promise<{ default: ComponentType<any> }>;

export type FarmMarkdownPageRenderer = Pick<
  FarmRendererServerModule,
  "createElement" | "Fragment" | "markFunctionComponent"
>;

export function isFarmMarkdownPageFile(filePath: string): boolean {
  return /(^|[/\\])page\.mdx?$/i.test(filePath);
}

/**
 * The page a Markdown request names. With `routePathname`, `<prefix>/index.md` names the home
 * page under a `basePath` or locale prefix as `/index.md` does at the root.
 */
export function normalizeFarmMarkdownRoutePath(
  pathname: string,
  routePathname?: FarmMarkdownRoutePathname,
): string {
  const withoutExtension = pathname.replace(/\.md$/i, "");
  const normalized = withoutExtension.startsWith("/") ? withoutExtension : `/${withoutExtension}`;
  return _resolveFarmMarkdownIndexAlias(normalized.replace(/\/+$/g, "") || "/", routePathname);
}

export function parseMarkdownFrontmatter(source: string): {
  frontmatter: Record<string, string>;
  body: string;
} {
  if (!source.startsWith("---")) {
    return { frontmatter: {}, body: source };
  }

  const endIndex = source.indexOf("\n---", 3);
  if (endIndex === -1) {
    return { frontmatter: {}, body: source };
  }

  const frontmatterSource = source.slice(3, endIndex).trim();
  const closingFenceEnd = endIndex + "\n---".length;
  const bodyStart =
    source.slice(closingFenceEnd, closingFenceEnd + 2) === "\r\n"
      ? closingFenceEnd + 2
      : source[closingFenceEnd] === "\n"
        ? closingFenceEnd + 1
        : closingFenceEnd;
  const body = source.slice(bodyStart);
  const frontmatter: Record<string, string> = {};

  for (const line of frontmatterSource.split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    const value = line
      .slice(separator + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (key && value) frontmatter[key] = value;
  }

  return { frontmatter, body };
}

export function titleFromMarkdown(body: string, fallback?: string): string | undefined {
  return body.match(/^#\s+(.+)$/m)?.[1]?.trim() || fallback;
}

function createMarkdownMetadataFromParsed(
  frontmatter: Record<string, string>,
  body: string,
  filePath: string,
): (Metadata & Record<string, any>) | undefined {
  const routeTitle = titleFromMarkdown(body);
  const title = frontmatter.title || routeTitle;
  const description = frontmatter.description;

  if (!title && !description) {
    return undefined;
  }

  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    source: filePath,
  };
}

export function createMarkdownMetadata(
  source: string,
  filePath: string,
): (Metadata & Record<string, any>) | undefined {
  const { frontmatter, body } = parseMarkdownFrontmatter(source);
  return createMarkdownMetadataFromParsed(frontmatter, body, filePath);
}

/**
 * Internal: compiles a Markdown page's body (without its frontmatter) to the code a render runs.
 * The code does not depend on the page's path, which is given when it runs. The build compiles
 * the pages it prerenders with it, so the prerender pass runs what a render would compile.
 */
export async function compileFarmMarkdownPage(body: string): Promise<string> {
  const { compileMarkdownPageBody } = await import("./app-markdown-compiler");
  return compileMarkdownPageBody(body);
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
  code: string,
) => FarmMarkdownPageCode;

let reactJsxRuntimePromise: Promise<typeof import("react/jsx-runtime")> | undefined;
let reactModulePromise: Promise<Pick<FarmMarkdownPageRenderer, "createElement">> | undefined;

function getReactJsxRuntime() {
  reactJsxRuntimePromise ??= import("react/jsx-runtime");
  return reactJsxRuntimePromise;
}

function getReactModule() {
  reactModulePromise ??= import("react") as Promise<
    Pick<FarmMarkdownPageRenderer, "createElement">
  >;
  return reactModulePromise;
}

/** Runs compiled page code as `run` from @mdx-js/mdx does, without loading the compiler. */
async function runFarmMarkdownPage(
  run: FarmMarkdownPageCode,
  filePath: string,
  renderer: FarmMarkdownPageRenderer | undefined,
) {
  const { Fragment, jsx, jsxs } = renderer
    ? createFarmMarkdownJsxRuntime(renderer)
    : await getReactJsxRuntime();
  const evaluated = await run({
    Fragment,
    jsx,
    jsxs,
    baseUrl: pathToFileURL(filePath),
  });
  // The page's content component is a plain function that returns the renderer's elements.
  // Renderers that compile their own components (Vue, Svelte) call it only once it is marked.
  renderer?.markFunctionComponent?.(evaluated.default);
  return evaluated;
}

/**
 * The automatic JSX runtime MDX compiles to, on a renderer's `createElement`. Children move from
 * props to arguments, where `createElement` takes them; `jsxs` children are a static list, so each
 * one is its own argument, as in a hand-written call.
 */
function createFarmMarkdownJsxRuntime(renderer: FarmMarkdownPageRenderer) {
  const toElement =
    (staticChildren: boolean) => (type: unknown, props: Record<string, unknown>, key?: unknown) => {
      const { children, ...rest } = props;
      if (key !== undefined) rest.key = key;
      if (children === undefined) return renderer.createElement(type, rest);
      return staticChildren && Array.isArray(children)
        ? renderer.createElement(type, rest, ...children)
        : renderer.createElement(type, rest, children);
    };
  return { Fragment: renderer.Fragment, jsx: toElement(false), jsxs: toElement(true) };
}

/**
 * Internal: where the build's prerender server puts the code of the pages it prerenders, keyed by
 * page body. Only that temporary server sets it; a deployed server compiles on first render.
 */
export const FARM_MARKDOWN_PRECOMPILED_PAGES = Symbol.for("farm.markdown.precompiledPages");

function precompiledFarmMarkdownPage(body: string): string | undefined {
  const pages = (globalThis as { [FARM_MARKDOWN_PRECOMPILED_PAGES]?: Map<string, string> })[
    FARM_MARKDOWN_PRECOMPILED_PAGES
  ];
  return pages?.get(body);
}

async function evaluateMdxSource(
  body: string,
  filePath: string,
  renderer: FarmMarkdownPageRenderer | undefined,
  compiled: FarmMarkdownPageModuleInput["compiled"],
) {
  const run = compiled
    ? (await compiled()).default
    : new AsyncFunction(precompiledFarmMarkdownPage(body) ?? (await compileFarmMarkdownPage(body)));
  return runFarmMarkdownPage(run, filePath, renderer);
}

type FarmMarkdownRouteConfig = Pick<RouteModule, "dynamic" | "revalidate" | "ssg">;

const MARKDOWN_ROUTE_CONFIG_EXPORT =
  /^export\s+const\s+(dynamic|revalidate|ssg)\s*=\s*("[^"\\]*"|'[^'\\]*'|\d+(?:\.\d+)?|true|false)\s*;?\s*$/;

/**
 * The route config a Markdown page declares the way a page module does, with a literal ESM export
 * (`export const dynamic = "force-static";`). The page's MDX is evaluated only when it renders, so
 * the build, the prerender pass and the server read these from the source instead. Lines inside a
 * fenced code block are an example, not the page's config.
 */
export function readFarmMarkdownRouteConfig(body: string): FarmMarkdownRouteConfig {
  if (!body.includes("export")) return {};
  const config: Record<string, unknown> = {};
  for (const match of findFarmMarkdownRouteConfigExports(body.split("\n")).values()) {
    const literal = match[2];
    config[match[1]] =
      literal === "true"
        ? true
        : literal === "false"
          ? false
          : /^\d/.test(literal)
            ? Number(literal)
            : literal.slice(1, -1);
  }
  return config as FarmMarkdownRouteConfig;
}

/** The route config export on each line of `lines`, by index. Fenced code blocks hold examples. */
function findFarmMarkdownRouteConfigExports(
  lines: readonly string[],
): Map<number, RegExpMatchArray> {
  const exports = new Map<number, RegExpMatchArray>();
  let fence: string | undefined;
  lines.forEach((raw, index) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      return;
    }
    if (marker) {
      fence = marker;
      return;
    }
    const match = line.match(MARKDOWN_ROUTE_CONFIG_EXPORT);
    if (match) exports.set(index, match);
  });
  return exports;
}

/**
 * A Markdown page's source without its route config exports. They tell Farm how to render the
 * page; the Markdown copy readers get is the page's content.
 */
export function withoutFarmMarkdownRouteConfig(source: string): string {
  if (!source.includes("export")) return source;
  const lines = source.split("\n");
  const exports = findFarmMarkdownRouteConfigExports(lines);
  if (exports.size === 0) return source;
  return lines.filter((_, index) => !exports.has(index)).join("\n");
}

export function createFarmMarkdownRouteModule(
  input: FarmMarkdownPageModuleInput,
): RouteModule & { source: string } {
  const { frontmatter, body } = parseMarkdownFrontmatter(input.source);
  const className = input.config?.className || "farm-markdown";
  let evaluatedPromise: Promise<{ default: ComponentType<any> }> | undefined;
  let componentsPromise: Promise<FarmMdxComponents> | undefined;

  const loadContent = async () => {
    evaluatedPromise ??= evaluateMdxSource(
      body,
      input.filePath,
      input.renderer,
      input.compiled,
    ) as Promise<{
      default: ComponentType<any>;
    }>;
    return evaluatedPromise;
  };

  const loadComponents = () => {
    const configured = input.components;
    if (typeof configured !== "function") return configured || {};
    // A failed load is retried on the next render, as a failed route module load is.
    componentsPromise ??= configured().catch((error: unknown) => {
      componentsPromise = undefined;
      throw error;
    });
    return componentsPromise;
  };

  async function FarmMarkdownPage(props: any) {
    const { createElement } = input.renderer ?? (await getReactModule());
    const [evaluated, components] = await Promise.all([loadContent(), loadComponents()]);
    const MDXContent = evaluated.default;
    return createElement(
      "article",
      { className, "data-farm-markdown-page": "" },
      createElement(MDXContent, {
        ...props,
        components: {
          ...components,
          ...props?.components,
        },
      }),
    );
  }

  return {
    ...readFarmMarkdownRouteConfig(body),
    default: FarmMarkdownPage as unknown as RouteModule["default"],
    metadata: createMarkdownMetadataFromParsed(frontmatter, body, input.filePath),
    source: input.source,
  };
}

const publicSourceResponses = new WeakSet<Response>();

/**
 * Whether a source response is the one the app served to an anonymous visitor,
 * so the caller's own middleware headers (a refreshed session cookie, say) must
 * not be added to it.
 */
export function isFarmMarkdownPublicSourceResponse(response: Response): boolean {
  return publicSourceResponses.has(response);
}

/**
 * Request headers that carry no caller identity: what browsers send on their own, conditional
 * request validators, trace context, and the proxy's description of the transport. `Cookie`,
 * `Authorization`, the client address a proxy reports (`Forwarded`, `Via`, `X-Forwarded-For`,
 * `X-Real-IP` and the like), and every custom header are left out: an IP allowlist is a guard
 * too. So is `Baggage`, which carries whatever the app propagates, a user or session ID included.
 */
const ANONYMOUS_REQUEST_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "connection",
  "dnt",
  "host",
  "if-match",
  "if-modified-since",
  "if-none-match",
  "if-range",
  "if-unmodified-since",
  "keep-alive",
  "origin",
  "pragma",
  "priority",
  "purpose",
  "range",
  "referer",
  "save-data",
  "sec-gpc",
  "sec-purpose",
  "sentry-trace",
  "te",
  "traceparent",
  "tracestate",
  "upgrade-insecure-requests",
  "user-agent",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
  "x-request-id",
]);

function isAnonymousRequestHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    ANONYMOUS_REQUEST_HEADERS.has(lower) ||
    lower.startsWith("sec-fetch-") ||
    lower.startsWith("sec-ch-")
  );
}

/** The page check needs the whole page, not a 304, a range or a compressed body. */
const PAGE_CHECK_DROPPED_HEADERS = new Set([
  "accept-encoding",
  "if-match",
  "if-modified-since",
  "if-none-match",
  "if-range",
  "if-unmodified-since",
  "range",
]);

/**
 * The page segment Farm wraps around the page component, inside every layout. A layout
 * that renders a sign-in prompt instead of its children never renders it.
 */
const PAGE_SEGMENT_MARKER = /<div\s[^>]*\bid=["']?__farm_page__["'\s>]/i;

/**
 * Whether this anonymous request for the page's HTML is answered with the page itself:
 * a 2xx HTML document, unredirected, rendered to the end (so a `redirect()` under a
 * loading boundary still sets the status), with the page segment in it.
 */
async function anonymousVisitorOpensPage(
  options: {
    request: Request;
    renderPage?: (request: Request) => Response | Promise<Response>;
  },
  url: URL,
  targetPathname: string,
): Promise<boolean> {
  const pageUrl = new URL(url);
  pageUrl.pathname = targetPathname;
  const headers = new Headers();
  for (const [name, value] of options.request.headers) {
    if (isAnonymousRequestHeader(name) && !PAGE_CHECK_DROPPED_HEADERS.has(name.toLowerCase())) {
      headers.append(name, value);
    }
  }
  headers.set("accept", "text/html");
  headers.set(FARM_MARKDOWN_PAGE_CHECK_HEADER, _getFarmMarkdownPageCheckToken());
  const response = await options.renderPage!(
    new Request(pageUrl, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: options.request.signal,
    }),
  );
  if (
    response.status < 200 ||
    response.status >= 300 ||
    !response.headers.get("content-type")?.toLowerCase().includes("text/html")
  ) {
    void response.body?.cancel().catch(() => {});
    return false;
  }
  return PAGE_SEGMENT_MARKER.test(await response.text());
}

function hasOnlyAnonymousHeaders(headers: Headers): boolean {
  for (const name of headers.keys()) {
    if (!isAnonymousRequestHeader(name)) return false;
  }
  return true;
}

/**
 * Internal: the client address an adapter reports for the anonymous page check, in place of the
 * caller's. It is a documentation address (RFC 5737), so no IP allowlist admits it.
 */
export const FARM_MARKDOWN_ANONYMOUS_CLIENT_ADDRESS = FARM_ANONYMOUS_CLIENT_ADDRESS;

export async function createFarmMarkdownSourceResponse(options: {
  request: Request;
  config?: FarmMdxResolvedConfig;
  resolveSource: (
    pathname: string,
  ) => Promise<FarmMarkdownPageSource | null> | FarmMarkdownPageSource | null;
  /**
   * A request pathname as routes see it, without the `basePath` and locale prefix, so
   * `<prefix>/index.md` names that prefix's home page as `/index.md` does.
   */
  routePathname?: FarmMarkdownRoutePathname;
  /**
   * Runs a request through the app's full pipeline, guards and page rendering
   * included, without following redirects. With it, a page's source is only
   * served when an anonymous visitor's request for the page's HTML succeeds.
   * The request is that visitor's, so its client address must not be the caller's
   * (see FARM_MARKDOWN_ANONYMOUS_CLIENT_ADDRESS).
   */
  renderPage?: (request: Request) => Response | Promise<Response>;
  /**
   * The caller's client address as the server adapter reports it. A known address
   * other than the anonymous one is part of the caller's identity, so the page is
   * checked as an anonymous visitor even for a request with only standard headers.
   */
  clientAddress?: string;
}): Promise<Response | null> {
  if (options.request.method !== "GET" && options.request.method !== "HEAD") {
    return null;
  }
  if (options.config?.markdownRoutes === false) {
    return null;
  }

  const url = new URL(options.request.url);
  const hasMarkdownExtension = url.pathname.toLowerCase().endsWith(".md");
  if (!hasMarkdownExtension && !requestAcceptsMarkdown(options.request.headers.get("accept"))) {
    return null;
  }

  const targetPathname = normalizeFarmMarkdownRoutePath(url.pathname, options.routePathname);
  const source = await options.resolveSource(targetPathname);
  if (!source) {
    return null;
  }

  // `/page.md` is matched by guards as `/page.md`, not `/page`, and a signed-in
  // caller passes them. Either way the source would be served without the
  // page's protection, under a public cache. A page has a Markdown source only
  // when an anonymous visitor may open it, so ask the app as one: its
  // middleware, integration guards and route rules see the page's own path.
  // Any header a browser does not send on its own (an API key, a custom session
  // header, a client certificate from the proxy) may be what a guard trusts, so
  // only the standard request headers come along.
  //
  // That request carries this process's page-check token. `farm dev` sends it over HTTP,
  // where tracing instrumentation adds headers of its own (`baggage`, a vendor's trace IDs);
  // checked as a caller with credentials, it would ask again, without end. The token vouches
  // for the headers only, not the client address, and only anonymous headers reach the page.
  const anonymous =
    (hasOnlyAnonymousHeaders(options.request.headers) ||
      _isFarmMarkdownPageCheck(options.request.headers.get(FARM_MARKDOWN_PAGE_CHECK_HEADER))) &&
    (!options.clientAddress || options.clientAddress === FARM_MARKDOWN_ANONYMOUS_CLIENT_ADDRESS);
  if (options.renderPage && (hasMarkdownExtension || !anonymous)) {
    const publicUrl = new URL(url);
    publicUrl.pathname = targetPathname;
    const publicHeaders = new Headers();
    for (const [name, value] of options.request.headers) {
      if (isAnonymousRequestHeader(name)) publicHeaders.append(name, value);
    }
    publicHeaders.set("accept", "text/markdown");
    publicHeaders.set(FARM_MARKDOWN_PAGE_CHECK_HEADER, _getFarmMarkdownPageCheckToken());
    const publicResponse = await options.renderPage(
      new Request(publicUrl, {
        method: options.request.method,
        headers: publicHeaders,
        signal: options.request.signal,
      }),
    );
    // Only the source itself counts: a Markdown mirror of the guard's redirect or
    // refusal carries the route header too.
    if (
      publicResponse.headers.get("X-Farm-Markdown-Route") === targetPathname &&
      publicResponse.headers.has("X-Farm-Markdown-Source")
    ) {
      // The body is the anonymous visitor's, but a shared cache never learns from a
      // request with credentials. A client address or proxy header is not one: proxies
      // add those to every request.
      let response = publicResponse;
      if (
        withoutFarmDeploymentCookie(options.request.headers.get("cookie")) ||
        options.request.headers.has("authorization")
      ) {
        const headers = new Headers(publicResponse.headers);
        headers.set("Cache-Control", "private, no-store");
        response = new Response(publicResponse.body, {
          status: publicResponse.status,
          statusText: publicResponse.statusText,
          headers,
        });
      }
      publicSourceResponses.add(response);
      return response;
    }
    await publicResponse.body?.cancel();
    // The page is behind a guard. A credentialed caller asking for the page
    // itself still gets its HTML; `/page.md` has nothing to serve.
    if (!hasMarkdownExtension) return null;
    return new Response(`No public Markdown version of ${targetPathname}.\n`, {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
      },
    });
  }

  // The anonymous visitor's own request. Middleware and integration guards have
  // already passed it, but a guard in page.tsx or layout.tsx (a
  // `redirect("/sign-in")` when a cookie is missing) only runs when the page
  // renders, so render the page's HTML as this visitor first.
  if (options.renderPage && !(await anonymousVisitorOpensPage(options, url, targetPathname))) {
    return null;
  }

  const headers = new Headers({
    "Content-Type": "text/markdown; charset=utf-8",
    "Content-Location": _getFarmMarkdownPath(
      targetPathname,
      options.routePathname?.(targetPathname),
    ),
    "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
    "X-Farm-Markdown-Route": targetPathname,
    "X-Farm-Markdown-Source": source.filePath,
  });
  if (!hasMarkdownExtension) {
    headers.set("Vary", "Accept");
  }

  return createFarmMarkdownViewResponse({
    request: options.request,
    requestUrl: url,
    markdown: withoutFarmMarkdownRouteConfig(source.source),
    status: 200,
    headers,
    markdownPath: headers.get("Content-Location")!,
  });
}
