import { existsSync } from "node:fs";
import path from "node:path";
import type { ResolvedFarmI18nConfig } from "@farm.js/core/i18n";
import { generateNativeMCPPluginSource } from "@farm.js/core/internal/production-runtime";
import type { EntryContext } from "../types.js";
import {
  FARM_RSC_MOBILE_SHELL_CLIENT_PLACEHOLDER,
  FARM_RSC_NATIVE_STYLESHEETS_PLACEHOLDER,
} from "../mobile-client.js";
import { ERROR_PAGE_BACK_SCRIPT } from "./error-fallback.js";
import { generateThemeRuntime } from "./theme.js";

/**
 * The import query the entry globs static `opengraph-image`/`twitter-image` files with. The
 * plugin's loader answers it with the file's info and bytes (index.ts).
 */
export const FARM_METADATA_IMAGE_QUERY = "?farm-metadata-image";

/** Core's production source for the \`mcp\` plugin, so both servers merge config the same way. */
function generateMCPPluginSource(): { importSource: string; registerSource: string } {
  return generateNativeMCPPluginSource({ enabled: true });
}

/** Each locale's catalog file, where core's i18n config resolves it (resolveFarmI18nMessagePath). */
function farmI18nCatalogFiles(i18n: ResolvedFarmI18nConfig): string[] {
  return i18n.locales.map((locale) =>
    i18n.messages.includes("{locale}")
      ? i18n.messages.split("{locale}").join(locale)
      : path.join(i18n.messages, `${locale}.json`),
  );
}

/**
 * The request locale of an app with i18n, from core's runtime: each request resolves its locale
 * as in core's servers, so `getLocale()`, `t()` and `format` from `@farm.js/core/i18n/server`
 * work in server components, server actions, route handlers and middleware, and client
 * components read the same locale.
 */
function generateI18nRuntime(ctx: EntryContext, i18n: ResolvedFarmI18nConfig): string {
  const catalogs =
    ctx.development === true
      ? `// Development reads the catalogs from disk, as core's dev server does. Importing them makes an
// edited catalog reload this entry; a missing one fails initialize() with core's error.
${farmI18nCatalogFiles(i18n)
  .filter((file) => existsSync(file))
  .map((file) => `import ${JSON.stringify(`${file.replace(/\\/g, "/")}?raw`)};`)
  .join("\n")}
const farmI18nRuntime = createFarmI18nRuntime(farmRouteI18n);
await farmI18nRuntime.initialize();`
      : `// The catalogs the build read and validated, inlined as core's build inlines them.
const farmI18nRuntime = createFarmI18nRuntime(farmRouteI18n, ${JSON.stringify(ctx.i18nCatalogs ?? {})});`;
  return `import {
  _runWithFarmI18nRequest,
  _setDefaultFarmI18nRuntime,
  createFarmI18nRuntime,
  getFarmI18nClientSnapshot,
} from '@farm.js/core/i18n/server';
import { resolveFarmLocalePath } from '@farm.js/core/i18n';
import {
  createFarmLocaleCookie,
  getFarmLocaleVaryHeaders,
  localizeFarmHref,
  localizeFarmPathname,
  renderFarmLocaleAlternateLinks,
  resolveFarmWebRequestOrigin as resolveFarmI18nRequestOrigin,
} from '@farm.js/core/internal/production-runtime';
${catalogs}
// createTranslator(locale) and runWithLocale() outside a request.
_setDefaultFarmI18nRuntime(farmI18nRuntime);

/**
 * Runs a request in its locale, as core's servers do. A page GET whose URL lacks the locale the
 * visitor's cookie or Accept-Language picks is redirected to it (307), and a payload request to
 * that page's payload; a response that depends on those signals varies on them and stays out of
 * shared caches. API routes keep their URLs, as in core, and so does the image optimizer, which
 * this server answers only at its path. Core's resolver answers site-level agent files
 * (llms.txt, sitemap.xml, robots.txt) where they are asked for, without a redirect, as in core.
 */
async function runFarmLocalizedRequest(request, payloadRequested, render) {
  const { pathname } = new URL(request.url);
  const redirect =
    !isFarmAPIPathname(pathname, farmApiBasePath) &&
    !isFarmAPIPathname(pathname) &&
    pathname !== farmImagePath;
  return _runWithFarmI18nRequest(farmI18nRuntime, request, async (resolution) => {
    if (resolution.redirect && (request.method === 'GET' || request.method === 'HEAD')) {
      let location = resolution.redirect;${
        ctx.trailingSlash
          ? `
      // With trailingSlash a page answers at '/fr/about/': send the visitor there at once rather
      // than through the trailing-slash 308 that would follow (core's renderers redirect twice).
      const localized = new URL(location, request.url);
      if (matchRoute(localized.pathname)) {
        location = normalizeFarmTrailingSlashPathname(localized.pathname, true) + localized.search;
      }`
          : ""
      }
      if (payloadRequested) {
        const target = new URL(location, request.url);
        location = farmPayloadPath(target.pathname) + target.search;
      }
      return applyFarmI18nResponse(new Response(null, { status: 307, headers: { location } }), resolution);
    }
    return applyFarmI18nResponse(await render(), resolution);
  }, { redirect });
}

/**
 * redirect('/about') from a French page sends /fr/about, below the basePath, as core's servers
 * localize a redirect: pages, server actions and form submissions alike. A URL that is not
 * app-relative stays as written, and one that names a locale ('/de/about') keeps it.
 */
function localizeFarmRedirectUrl(url) {
  const snapshot = getFarmI18nClientSnapshot();
  if (!snapshot || !url.startsWith('/') || url.startsWith('//')) return url;
  const named = resolveFarmLocalePath(new URL(url, 'http://farm.local').pathname, snapshot).locale;
  return localizeFarmHref(url, named ?? snapshot.locale, snapshot);
}

/**
 * The page's \`<link rel="alternate" hreflang>\` tags, as core's servers render them: its URL in each
 * locale and x-default, absolute on the route's metadataBase, else on the request's origin (under
 * server.trustProxy). A prerendered page, which no visitor's request drives, uses metadataBase
 * only, as core's background regeneration does.
 */
function renderFarmI18nAlternateLinks(request, pathname, metadata) {
  const snapshot = getFarmI18nClientSnapshot();
  if (!snapshot) return '';
  return renderFarmLocaleAlternateLinks(pathname, snapshot, {
    metadataBase: metadata.metadataBase,
    origin: isFarmPrerenderRequest(request)
      ? undefined
      : resolveFarmI18nRequestOrigin(request, { trustProxy: ${JSON.stringify(ctx.server?.trustProxy === true)} }),
  });
}

function applyFarmI18nResponse(response, resolution) {
  const varyHeaders = getFarmLocaleVaryHeaders(farmRouteI18n, resolution);
  if (!resolution.persist && varyHeaders.length === 0) return response;
  const headers = new Headers(response.headers);
  if (resolution.persist) {
    headers.append('set-cookie', createFarmLocaleCookie(resolution.locale, farmRouteI18n));
  }
  if (varyHeaders.length > 0) {
    const vary = new Set((headers.get('vary') || '').split(',').map((entry) => entry.trim()).filter(Boolean));
    for (const header of varyHeaders) vary.add(header);
    headers.set('vary', [...vary].join(', '));
    headers.set('cache-control', 'private, no-store');
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
`;
}

/**
 * Props Farm.js sets on the `<html>` a root layout renders: the request's `lang` and `dir`,
 * replacing its own, as core's servers set them on any document, and, in development with a theme,
 * the prop that lets the theme script change `data-theme` before React hydrates the element. They go
 * on the element the layout returns, so the browser hydrates the attributes the HTML has.
 * FarmDocument renders a synchronous layout in its place, within the render, as React would.
 */
function generateDocumentPropsRuntime(i18n: boolean, theme: boolean): string {
  const locale = "lang: snapshot.locale, dir: snapshot.direction";
  const props = [
    ...(i18n ? [theme ? `...(snapshot && { ${locale} })` : locale] : []),
    ...(theme ? ["suppressHydrationWarning: true"] : []),
  ].join(", ");
  return `
function FarmDocument({ Layout, layoutProps }) {
  const element = Layout(layoutProps);
  return element && typeof element.then === 'function'
    ? element.then(withFarmDocumentProps)
    : withFarmDocumentProps(element);
}

function withFarmDocumentProps(element) {
${i18n ? `  const snapshot = getFarmI18nClientSnapshot();\n${theme ? "" : "  if (!snapshot) return element;\n"}` : ""}  if (!React.isValidElement(element)) return element;
  if (element.type === 'html') {
    return React.cloneElement(element, { ${props} });
  }
  // A layout file that imports CSS exports a wrapper around the layout, which returns a fragment of
  // the stylesheets and the layout.
  const children = element.type === React.Fragment ? element.props.children : undefined;
  const layout = Array.isArray(children) ? children[children.length - 1] : undefined;
  if (!React.isValidElement(layout)) return element;
  const isServerComponent =
    typeof layout.type === 'function' &&
    layout.type.$$typeof !== Symbol.for('react.client.reference');
  return React.cloneElement(
    element,
    null,
    ...children.slice(0, -1),
    isServerComponent
      ? React.createElement(FarmDocument, { Layout: layout.type, layoutProps: layout.props })
      : withFarmDocumentProps(layout),
  );
}
`;
}

/**
 * The config `redirects()`, `rewrites()` and `headers()` in the production server, with core's
 * matchers: sources match the path below the basePath and locale, a redirect keeps the query and
 * an internal destination stays below the basePath (in the request's locale under i18n), and a
 * rewrite keeps the query when its destination names none. A payload request ('<page>.rsc')
 * matches as its page and is sent to the destination's payload. Development gets only the check
 * for a local route, which its dev server asks before a rewrite.
 */
export function generateConfigRoutesRuntime(
  ctx: EntryContext,
  configRoutes: EntryContext["configRoutes"],
  localRouteCheck: boolean,
): string {
  if (!configRoutes && !localRouteCheck) return "";
  const llms = ctx.llmsTxt?.enabled === true;
  const localRoute = localRouteCheck
    ? `
// Whether this server answers the URL itself: a page, an API route, the image optimizer, a
// metadata route file or image, or a generated agent file. A config rewrite applies only when
// none does, as in core's servers.
function farmHasLocalRequestRoute(url) {
  const pathname = url.pathname;
  if (matchRoute(pathname)) return true;
  if (matchAPIRouteAtBasePath(apiRouteMap, pathname, farmApiBasePath)) return true;
  if (farmImageHandler && pathname === farmImagePath) return true;
  const routePathname = getFarmRoutePathname(pathname.replace(/\\/+$/, '') || '/');${
    ctx.appMetadataRoutes === true
      ? `
  if (matchFarmAppMetadataRoute(routePathname)) return true;`
      : ""
  }${
    ctx.metadataImages?.static || ctx.metadataImages?.generated
      ? `
  if (matchFarmMetadataImageRequest(routePathname)) return true;`
      : ""
  }${
    llms
      ? `
  if (routePathname === '/llms.txt' || (farmLlmsTxtConfig.full && routePathname === '/llms-full.txt')) return true;`
      : ""
  }${
    ctx.sitemap?.enabled
      ? `
  if (routePathname === '/sitemap.xml') return true;`
      : ""
  }${
    ctx.crawlers?.enabled === true
      ? `
  if (routePathname === '/robots.txt') return true;`
      : ""
  }
  return false;
}
${
  ctx.development === true
    ? `// farm dev applies config rewrites ahead of this entry, and asks it first.
export function __farmHasLocalRequestRoute(href) {
  return farmHasLocalRequestRoute(new URL(href));
}
`
    : ""
}`
    : "";
  if (!configRoutes) return localRoute;
  return `
import {
  applyConfigResponseHeaders,
  createConfigHeadersMatcher,
  createConfigRedirectMatcher,
  createConfigRewriteMatcher,
  fetchFarmExternalRewrite,
} from '@farm.js/core/internal/production-runtime';

// The config redirects(), rewrites() and headers(), resolved by the build as core resolves them.
const farmConfigRouteOptions = { i18n: farmRouteI18n, basePath: ${JSON.stringify(ctx.basePath)} };
const matchFarmConfigRedirect = createConfigRedirectMatcher(${JSON.stringify(configRoutes.redirects)}, farmConfigRouteOptions);
const matchFarmConfigRewrite = createConfigRewriteMatcher(${JSON.stringify(configRoutes.rewrites)}, farmConfigRouteOptions);
const matchFarmConfigHeaders = createConfigHeadersMatcher(${JSON.stringify(configRoutes.headers)}, farmConfigRouteOptions);
${localRoute}
/**
 * A config redirect's response, the Request a config rewrite replaces this one with (a payload
 * request's stays one), the proxied response of a rewrite to another origin, or null.
 */
async function resolveFarmConfigRoute(request, payloadRequested) {
  const url = new URL(request.url);
  const redirect = matchFarmConfigRedirect(url);
  if (redirect) {
    let location = redirect.destination;
    if (payloadRequested) {
      const target = new URL(location, url);
      if (target.origin === url.origin) location = farmPayloadPath(target.pathname) + target.search;
    }
    return new Response('Redirecting to ' + location, {
      status: redirect.statusCode,
      headers: { Location: location },
    });
  }
  const destination = matchFarmConfigRewrite(url);
  if (!destination${localRouteCheck ? " || farmHasLocalRequestRoute(url)" : ""}) return null;
  const rewritten = new Request(destination, request);
  if (destination.origin !== url.origin) return fetchFarmExternalRewrite(rewritten);
  if (payloadRequested) farmPayloadRequests.add(rewritten);
  return rewritten;
}

// A prerendered page is a file the platform serves without this server, so a page a config
// redirect or rewrite may answer stays server-rendered. So does one that config headers apply to,
// unless the build says the platform sends them with the file, as it can send all but cookies.
function farmConfigRouteMayHandlePath(pathname) {
  const url = new URL(pathname, 'http://farm.invalid');
  if (matchFarmConfigRedirect(url) || matchFarmConfigRewrite(url)) return true;
  const headers = matchFarmConfigHeaders(url).flat();
  return headers.length > 0 && (
    globalThis.process?.env?.FARM_RSC_PRERENDER_HEADERS !== '1' ||
    headers.some(({ key }) => key.toLowerCase() === 'set-cookie')
  );
}
`;
}

/**
 * Generates the terminal middleware-result handling shared by the RSC entry
 * and its executable contract tests.
 */
export function generateRscMiddlewareResultHandling(): string {
  return `
  // If middleware handled the request (e.g., redirect, auth), return the response
  if (middlewareResult.response) {
    return middlewareResult.response;
  }
  // notFound() in middleware stops the request before any route runs. It gets
  // the same 404 as a page-level notFound(), plus headers middleware set.
  if (middlewareResult.notFound) {
    return applyProductionMiddlewareHeaders(
      (await renderFarmNotFoundPage(request)) ??
        new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } }),
      middlewareResult.headers,
    );
  }
`;
}

/**
 * Generates the RSC environment entry file.
 *
 * This entry file:
 * - Auto-discovers page files using import.meta.glob
 * - Implements file-based routing by matching URL paths to page files
 * - Handles server actions if enabled (decoding arguments, executing, returning results)
 * - Renders the React tree to an RSC stream
 * - Either returns the stream directly (for client navigation) or delegates to SSR (for initial page load)
 */
export function generateRscEntry(ctx: EntryContext): string {
  // A root-mounted app without i18n matches pages on the path as received, with no extra work.
  const hasBasePath = !["", "/"].includes(ctx.basePath.trim());
  const i18n = ctx.i18n?.enabled === true ? ctx.i18n : undefined;
  const theme = ctx.theme?.enabled === true ? ctx.theme : undefined;
  // Only React's development build compares attributes the props don't name.
  const setsDocumentProps = Boolean(i18n || (theme && ctx.development));
  const themeOption = theme ? "theme: getFarmThemeDocument(request)" : "";
  const routesBelowPrefix = hasBasePath || i18n !== undefined;
  const fallbackIcon = JSON.stringify(ctx.publicFavicon ?? "data:,");
  // The config redirects(), rewrites() and headers(). This server applies them in production; in
  // development the dev server does, ahead of Vite and the API routes, as core's dev server does.
  const configRoutes = ctx.development === true ? undefined : ctx.configRoutes;
  const configHeaders = (configRoutes?.headers.length ?? 0) > 0;
  // A static or revalidating page gets core's shared Cache-Control in production. farm dev keeps
  // pages out of shared caches, as core's dev server never sends an s-maxage.
  const sharedPageCache = ctx.development !== true;
  // In development, marks the payload of an error.tsx or not-found.tsx shown in place of a page.
  const standsIn = ctx.development === true ? "\n    standsIn: true," : "";
  const pageCacheArg = sharedPageCache ? ", farmPageCacheControl" : "";
  // The client modules a render refers to, which the HTML render waits for (loadClientModules in
  // ssr.ts). In development their styles come another way (__FARM_RSC_DEV_CLIENT_STYLES__).
  const waitsForClientModules = ctx.development !== true;
  const clientModulesInit = waitsForClientModules ? "const clientModules = [];\n    " : "";
  const clientModulesHook = waitsForClientModules
    ? ", { onClientReference: ({ id }) => clientModules.push(id) }"
    : "";
  const clientModulesOption = waitsForClientModules ? ", clientModules" : "";
  const localRouteCheck = (ctx.configRoutes?.rewrites.length ?? 0) > 0;
  // Build the glob pattern for discovering routes (Farm convention: src/app when routesDir unset)
  const appSegment = ctx.routesDir === undefined ? "app" : ctx.routesDir.trim();
  const glob = appSegment ? `/${ctx.srcDir}/${appSegment}` : `/${ctx.srcDir}`;
  const routeRoots = ctx.routeRoots?.length
    ? ctx.routeRoots
    : [{ name: "project", base: glob, glob }];
  const routeSourceRoots = routeRoots.map((root) => {
    const routeSuffix = appSegment ? `/${appSegment}` : "";
    const sourceGlob =
      routeSuffix && root.glob.endsWith(routeSuffix)
        ? root.glob.slice(0, -routeSuffix.length)
        : root.glob;
    return { ...root, sourceGlob };
  });

  const debugLog = `// Debug disabled`;
  const middlewareConfigImports = (ctx.middlewareConfigPaths ?? [])
    .map(
      (configPath, index) =>
        `import * as FarmMiddlewareConfigModule${index} from ${JSON.stringify(
          configPath.replace(/\\/g, "/"),
        )};`,
    )
    .join("\n");
  const mcpConfigImports = (ctx.mcpConfigPaths ?? [])
    .map(
      (configPath, index) =>
        `import * as FarmMCPConfigModule${index} from ${JSON.stringify(
          configPath.replace(/\\/g, "/"),
        )};`,
    )
    .join("\n");
  // Imported for their factories, which register what a plugin's server functions use.
  const pluginsConfigImports = (ctx.pluginsConfigPaths ?? [])
    .map((configPath) => `import ${JSON.stringify(configPath.replace(/\\/g, "/"))};`)
    .join("\n");
  const mcpSource = ctx.mcpConfigPaths?.length ? generateMCPPluginSource() : null;
  const middlewareConfigValues = (ctx.middlewareConfigPaths ?? []).map(
    (_configPath, index) =>
      `(FarmMiddlewareConfigModule${index}.default || FarmMiddlewareConfigModule${index})`,
  );
  let code = `
import React from 'react';
import ServerErrorFallback from '/.farm/rsc-entries/error-fallback.tsx';
${middlewareConfigImports}
${mcpConfigImports}
${pluginsConfigImports}
${mcpSource ? `${mcpSource.importSource}\nimport { mergePluginAPIRoutes } from '@farm.js/core/api/runtime';` : ""}
import { registerAPIRouteShape } from '@farm.js/core/api/runtime';
import {
  renderToReadableStream,
`;
  if (ctx.actionsEnabled) {
    code += `
  decodeReply,
  loadServerAction,
  decodeAction,
  decodeFormState,
  createTemporaryReferenceSet,
`;
  }
  code += `} from '@vitejs/plugin-rsc/rsc';
import {
  createFarmDeploymentMismatchResponse,
  getFarmDeploymentMismatch,
} from '@farm.js/core/deployment';
import {
  _runWithMiddlewareContext,
  _runWithMiddlewareData,
  applyProductionMiddlewareHeaders,
  createProductionMiddlewareRunner,
} from '@farm.js/core/middleware';
import { _withFarmDeploymentCookie, _withFarmGuardedResponseCache } from '@farm.js/core/internal/production-runtime';
${ctx.compress ? "import { compressFarmResponse } from '@farm.js/core/internal/compression-runtime';\n" : ""}${ctx.mobileClient === "entry" ? "import { _applyFarmMobileShellClient, createFarmNativeTreeResponse, resolveFarmWebRequestOrigin } from '@farm.js/core/internal/production-runtime';\n" : ctx.mobileClient === "inline" ? "import { createFarmNativeTreeResponse, resolveFarmWebRequestOrigin } from '@farm.js/core/internal/production-runtime';\n" : ""}import {
  getAllowedAPIRouteMethods,
  invokeAPIRouteEndpoint,
  isFarmAPIPathname,
  matchAPIRouteAtBasePath,
} from '@farm.js/core/api/runtime';
import { _runWithAfterRequest } from '@farm.js/core/after';
import { _runWithAPIRequestRuntime, _runWithCurrentRequest, cloneFarmRequestWithContext, searchParamsToObject } from '@farm.js/core/internal/production-runtime';
import { DEFAULT_NOT_FOUND_STYLES, getFarmRedirectError, isFarmNotFoundError } from '@farm.js/core/internal/production-runtime';
${ctx.development === true ? "" : "import { createDefaultErrorMarkup } from '@farm.js/core/internal/production-runtime';\n"}import {
  parseRoutePath,
  matchFarmPageRoute,
  compareRouteSpecificity,
  getRoutePatternSpecificity,
} from '@farm.js/core/internal/production-runtime';
import {
  appMiddlewareMayHandlePath,
  configMiddlewareMayHandlePath,
  materializeSSGRoutePath,
  mergeMetadata,
  mergeModuleViewport,
  mergeRouteRenderingDirectiveConfig,
  renderMetadataHead,
  resolveFarmNotFoundMetadata,
  resolveMetadataTitle,
} from '@farm.js/core/internal/production-runtime';
${
  sharedPageCache
    ? `import {
  _getRequestReadCount,
  _hasPrivateFarmRequestHeaders,
  resolveRouteSharedCacheControl,
} from '@farm.js/core/internal/production-runtime';
${i18n ? "import { getLocaleSource } from '@farm.js/core/i18n/server';\n" : ""}`
    : ""
}
import {
  FARM_MARKDOWN_CONTENT_TYPE,
  applyMarkdownNegotiationHeaders,
  createFarmMarkdownErrorBody,
  createMarkdownMirrorResponse,
  farmRequestWantsMarkdown,
} from '@farm.js/core/markdown';
${
  ctx.markdown?.enabled
    ? `import { getFarmMarkdownAlternatePath } from '@farm.js/core/markdown';
import { addMetadataMarkdownAlternate } from '@farm.js/core/internal/production-runtime';
`
    : ""
}import { stripFarmBasePath, stripFarmLocaleFromPathname } from '@farm.js/core/internal/production-runtime';
import { resolveFarmTrailingSlashRedirect } from '@farm.js/core/internal/production-runtime';
${
  ctx.trailingSlash
    ? `import { normalizeFarmTrailingSlashPathname, setFarmTrailingSlashPreference } from '@farm.js/core/internal/production-runtime';

// trailingSlash: <Link href="/about"> renders /about/, as in core's renderers. Client components
// render in the SSR environment, which shares this process; the browser entry sets it too.
setFarmTrailingSlashPreference(true);
`
    : ""
}
${
  hasBasePath
    ? `import { applyFarmBasePath, setFarmBasePath } from '@farm.js/core/internal/production-runtime';

// <Link href="/about"> renders /console/about, as in core's renderers. Client components render in
// the SSR environment, which shares this process; the browser entry sets it for hydration.
setFarmBasePath(${JSON.stringify(ctx.basePath)});
`
    : ""
}
${
  ctx.images && ctx.images.runtime !== "none"
    ? `import { createCloudflareImageTransformer, createFarmImageHandler } from '@farm.js/core/image/server';
${
  ctx.images.runtime === "node"
    ? "import { createNodeImageFetcher, createNodeImageUrlValidator, createSharpImageTransformer } from '@farm.js/core/image/sharp';"
    : ""
}
const farmImageConfig = ${JSON.stringify(ctx.images.config)};
const farmImageHandler = createFarmImageHandler(farmImageConfig, ${
        ctx.images.runtime === "cloudflare"
          ? `{
  transform: createCloudflareImageTransformer(),
  onError(error) { console.error('[Farm Image]', error); },
}`
          : `{
  transform: createSharpImageTransformer(),
  fetchRemote: createNodeImageFetcher(farmImageConfig),
  validateRemoteUrl: createNodeImageUrlValidator(farmImageConfig),
  onError(error) { console.error('[Farm Image]', error); },
}`
      });`
    : "const farmImageHandler = null;"
}
const farmImagePath = ${JSON.stringify(ctx.images?.path ?? "/_farm/image")};
${
  ctx.images
    ? `// <Image> reads this when @farm.js/core/image is not bundled (dev, or an external dependency),
// where the __FARM_IMAGE_CONFIG__ define never reaches it. The SSR environment shares the process.
globalThis.__FARM_IMAGE_CONFIG__ = ${JSON.stringify(ctx.images.public)};`
    : ""
}
const farmDeploymentId = ${JSON.stringify(ctx.deploymentId)};
const farmApiBasePath = ${JSON.stringify(ctx.apiBasePath ?? "/api")};
const farmMarkdownConfig = ${JSON.stringify(ctx.markdown ?? { enabled: false, expose: [], cache: false, includeMetadata: true })};
const farmRouteI18n = ${JSON.stringify(ctx.i18n ?? { enabled: false, basePath: ctx.basePath })};

/**
 * A request path without the app's basePath and locale prefix, as core's servers and the
 * middleware runner read it: '/console/fr/about' is '/about'. Pages match it (matchRoute), and
 * Markdown names a home page '<prefix>/index.md' and matches md.expose on it.
 */
function getFarmRoutePathname(pathname) {
  return farmRouteI18n.enabled
    ? stripFarmLocaleFromPathname(pathname, farmRouteI18n)
    : stripFarmBasePath(pathname, farmRouteI18n.basePath);
}
${i18n ? generateI18nRuntime(ctx, i18n) : ""}${theme ? generateThemeRuntime(theme) : ""}${
    setsDocumentProps
      ? generateDocumentPropsRuntime(Boolean(i18n), Boolean(theme && ctx.development))
      : ""
  }`;
  // sitemap.ts, robots.ts, llms.ts and llms-full.ts route files, served as core serves them. An
  // llms.ts receives the pages and defaults the generated llms.txt would list.
  const servesAppMetadataRoutes = ctx.appMetadataRoutes === true;
  const buildsLlmsTxt = ctx.llmsTxt?.enabled === true || servesAppMetadataRoutes;
  // The generated agent files list the app's static pages.
  const listsAgentPages =
    ctx.llmsTxt?.enabled === true || ctx.sitemap?.enabled === true || servesAppMetadataRoutes;
  // agent.crawlers: a generated robots.txt, as core serves it.
  const servesAgentRobots = ctx.crawlers?.enabled === true;
  // opengraph-image and twitter-image files: static images and generated modules, served and
  // added to the page head as core does.
  const staticMetadataImages = ctx.metadataImages?.static === true;
  const generatedMetadataImages = ctx.metadataImages?.generated === true;
  const servesMetadataImages = staticMetadataImages || generatedMetadataImages;
  if (servesMetadataImages) {
    code += `import { addMetadataImageReference, matchesFarmIfNoneMatch } from '@farm.js/core/internal/production-runtime';
`;
  }
  if (generatedMetadataImages) {
    // Loads @vercel/og only when a generated image renders, as in core's servers.
    code += `import { createFarmSearchParams } from '@farm.js/core/internal/production-runtime';
import { createFarmMetadataImageResponse } from '@farm.js/core/internal/metadata-image-runtime';
`;
  }
  if (listsAgentPages || servesAgentRobots) {
    code += `import { createFarmMetadataRouteResponse } from '@farm.js/core/internal/production-runtime';
`;
  }
  if (servesAgentRobots) {
    code += `import { createFarmAgentRobots } from '@farm.js/core/internal/production-runtime';

const farmAgentCrawlers = ${JSON.stringify(ctx.crawlers)};
`;
  }
  if (listsAgentPages) {
    code += `import {
  farmPathGuardCoversPage,
  isFarmPageNoIndex,
  resolveFarmAgentOrigin,
} from '@farm.js/core/internal/production-runtime';
`;
  }
  if (buildsLlmsTxt) {
    code += `import {
  collectFarmLlmsTxtPages,
  createFarmDefaultLlmsTxt,
  createFarmLlmsFullRenderer,
  createFarmLlmsMarkdownReader,
  renderFarmLlmsFullTxt,
} from '@farm.js/core/internal/production-runtime';
import { FARM_MARKDOWN_ANONYMOUS_CLIENT_ADDRESS } from '@farm.js/core/internal/app-markdown-runtime';

const farmLlmsTxtConfig = ${JSON.stringify(ctx.llmsTxt ?? { enabled: false, include: [], exclude: [], full: false })};
const farmLlmsFullRenderer = createFarmLlmsFullRenderer({ revalidate: farmLlmsTxtConfig.revalidate });
`;
  }
  if (ctx.sitemap?.enabled) {
    code += `import { createFarmDefaultSitemap } from '@farm.js/core/internal/production-runtime';

const farmAgentSitemapConfig = ${JSON.stringify(ctx.sitemap)};
// Each page file's last change, read by the build (by farm dev when it starts).
const farmPageLastModified = ${JSON.stringify(ctx.pageLastModified ?? {})};
`;
  }
  if (ctx.actionsEnabled) {
    code += `import {
  createServerActionRequestErrorResponse,
  getServerActionInvalidations,
  prepareServerActionRequest,
  runWithServerActionRequest,
  sanitizeServerActionError,
  validateServerActionRequest,
} from '@farm.js/core/server-action-security';

const serverActionSecurity = ${JSON.stringify(ctx.serverActions)};
// Under server.trustProxy, a proxy's forwarded origin is the origin a same-origin action posts from.
const serverActionRequestOptions = { trustProxy: ${JSON.stringify(ctx.server?.trustProxy === true)} };
`;
  }

  // In development, a page, layout, loading, error or not-found file that fails to load
  // fails only the routes that use it. Eager globs would fail the whole entry,
  // so every route returned the same error until the file was fixed. The
  // modules still load once, in order, before the first request. Middleware
  // and API routes stay eager: skipping a broken auth middleware would leave
  // its routes unprotected. Production keeps eager globs, where a broken
  // import already fails the build.
  const isolateRouteModules = ctx.development === true;
  const uiRouteGlob = (pattern: string) =>
    isolateRouteModules
      ? `await loadFarmDevRouteModules(import.meta.glob(${JSON.stringify(pattern)}))`
      : `import.meta.glob(${JSON.stringify(pattern)}, { eager: true })`;
  if (isolateRouteModules) {
    code += `
const farmRouteLoadErrors = new Map();

async function loadFarmDevRouteModules(loaders) {
  const modules = {};
  for (const [filePath, load] of Object.entries(loaders)) {
    try {
      modules[filePath] = await load();
    } catch (error) {
      console.error('[Farm.js] Could not load ' + filePath + ':', error);
      const failed = {
        default: function FarmRouteLoadFailure() {
          throw error;
        },
      };
      farmRouteLoadErrors.set(failed, error);
      modules[filePath] = failed;
    }
  }
  return modules;
}

/** The load error of a module the matched route renders with, if any. */
function findFarmRouteLoadError(matched) {
  if (farmRouteLoadErrors.size === 0) return undefined;
  const routeModules = [
    pages[matched.pattern],
    ...getRouteModules(matched.pattern, layouts, 'layout'),
    ...getRouteModules(matched.pattern, loadings, 'loading'),
    ...getRouteModules(matched.pattern, errors, 'error'),
  ];
  for (const module of routeModules) {
    if (farmRouteLoadErrors.has(module)) return farmRouteLoadErrors.get(module);
  }
  return undefined;
}
`;
  }

  // The stylesheet every page gets, linked before any other, so a layout, page or component can
  // override it. A build puts what the server modules import into one stylesheet, in import order:
  // globals.css comes first, and importing it here gives it to pages whose layouts don't. In
  // development each file has its own link, and this one is the one Vite's client updates.
  const globalCssPath = ctx.globalCssPath && JSON.stringify(ctx.globalCssPath);
  let farmGlobalStyles = "const farmGlobalStyles = null;";
  if (!ctx.development) {
    farmGlobalStyles = `${
      globalCssPath ? `import.meta.glob(${globalCssPath}, { eager: true });\n` : ""
    }const farmGlobalStyles = import.meta.viteRsc.loadCss();`;
  } else if (globalCssPath) {
    farmGlobalStyles = `const farmGlobalStyles = React.createElement('link', {
  key: 'farm-global-styles',
  rel: 'stylesheet',
  href: ${globalCssPath},
  precedence: 'vite-rsc/importer-resources',
});`;
  }

  // Layouts come before pages, and a build imports them from the root down: its stylesheet has
  // their CSS in that order, so a page can override its layouts, as development's links let it.
  // One glob would sort `/blog/layout.tsx` before `/layout.tsx`.
  const layoutGlobs = (glob: string) => {
    const layoutFile = "layout.{tsx,jsx,ts,js}";
    if (ctx.development || !ctx.layoutDepth) return uiRouteGlob(`${glob}/**/${layoutFile}`);
    const depths = Array.from({ length: ctx.layoutDepth + 1 }, (_, depth) =>
      uiRouteGlob(`${glob}/${"*/".repeat(depth)}${layoutFile}`),
    );
    return `{ ...${depths.join(", ...")} }`;
  };

  // Auto-discover pages, layouts, and middleware using Vite's glob import
  code += `
// Debug logging helper
function debug(...args) {
  ${debugLog}
}

/**
 * Store the deployment ID in the deployment cookie on a page document a browser loads, so a form
 * posted from it before JavaScript runs names its deployment. Core's _withFarmDeploymentCookie
 * decides, as on its production server: only a GET page response that names this deployment and
 * stays out of shared caches carries it, and a request naming another deployment keeps its cookie.
 * A Flight payload is fetched by the client router, which names its deployment in a header, so it
 * never carries the cookie.
 */
function withFarmDeploymentCookie(request, response) {
  if ((request.headers.get('accept') || '').includes('text/x-component')) return response;
  return _withFarmDeploymentCookie(request, response, farmDeploymentId, ${JSON.stringify(ctx.basePath)});
}

function applyActionResponseHeaders(headers, request, pageCacheControl) {
  // The same page URL serves HTML or Flight depending on Accept.
  const vary = (headers.get('vary') || '').split(',').map(value => value.trim().toLowerCase());
  if (!vary.includes('*') && !vary.includes('accept')) headers.append('vary', 'Accept');
  // handler() sets the deployment cookie once the response's cache policy is final.
  headers.set('x-farm-deployment-id', farmDeploymentId);
  // A static or revalidating page's own policy (getFarmPageCacheControl) wins over a Cache-Control
  // middleware set, as a page's own headers do in core's server.
  if (pageCacheControl) headers.set('cache-control', pageCacheControl);
  if (${ctx.actionsEnabled ? "true" : "false"} && request.method === 'POST') {
    headers.set('cache-control', 'no-store');
    headers.set('x-content-type-options', 'nosniff');
  }
  // A page renders per request (cookies, headers, client address), so a shared
  // cache must not keep its HTML or Flight payload unless middleware chose a
  // policy. Core's server defaults pages the same way.
  if (!headers.has('cache-control')) headers.set('cache-control', 'private, no-store');
}

// Auto-discover all route modules. Every glob remains a literal so Vite can analyze it.
${farmGlobalStyles}
${routeSourceRoots.map((root, index) => `const layouts${index} = ${layoutGlobs(root.glob)};`).join("\n")}
${routeSourceRoots
  .map(
    (root, index) => `const pages${index} = ${uiRouteGlob(`${root.glob}/**/page.{tsx,jsx,ts,js}`)};
const loadings${index} = ${uiRouteGlob(`${root.glob}/**/loading.{tsx,jsx,ts,js}`)};
const errors${index} = ${uiRouteGlob(`${root.glob}/**/error.{tsx,jsx,ts,js}`)};
const notFounds${index} = ${uiRouteGlob(`${root.glob}/not-found.{tsx,jsx,ts,js}`)};
const middlewares${index} = import.meta.glob(${JSON.stringify(`${root.glob}/**/middleware.{tsx,jsx,ts,js}`)}, { eager: true });
const apiRouteModules${index} = import.meta.glob(${JSON.stringify(`${root.glob}/api/**/route.{tsx,jsx,ts,js}`)}, { eager: true });
const routeDefinitionModules${index} = import.meta.glob(${JSON.stringify(
      root.sourceGlob === root.glob
        ? `${root.sourceGlob}/{farm.route,farm.routes,routes}.{tsx,jsx,ts,js}`
        : [
            `${root.sourceGlob}/{farm.route,farm.routes,routes}.{tsx,jsx,ts,js}`,
            `${root.glob}/{farm.route,farm.routes,routes}.{tsx,jsx,ts,js}`,
          ],
    )}, { eager: true });${
      servesAppMetadataRoutes
        ? `\nconst appMetadataRoutes${index} = ${uiRouteGlob(`${root.glob}/**/{sitemap,robots,manifest,llms,llms-full}.{ts,js}`)};`
        : ""
    }${
      generatedMetadataImages
        ? `\nconst metadataImageModules${index} = ${uiRouteGlob(`${root.glob}/**/{opengraph-image,twitter-image}.{tsx,jsx,ts,js}`)};`
        : ""
    }${
      staticMetadataImages
        ? // Each file's dimensions, alt text, hash and bytes, read by the plugin's loader as core's
          // router reads them (and inlined by a build, as core's build inlines them).
          `\nconst metadataImageFiles${index} = import.meta.glob(${JSON.stringify(`${root.glob}/**/{opengraph-image,twitter-image}.{png,jpg,jpeg,gif,webp}`)}, { query: ${JSON.stringify(FARM_METADATA_IMAGE_QUERY)}, import: 'default', eager: true });`
        : ""
    }`,
  )
  .join("\n")}

function mergeRouteModules(sources) {
  const merged = {};
  for (const source of sources) {
    const baseValue = source.base.replace(/\\\\/g, '/').replace(/^\\.\\//, '');
    const normalizedBase = baseValue.endsWith('/') ? baseValue.slice(0, -1) : baseValue;
    for (const [filePath, module] of Object.entries(source.modules)) {
      const normalizedFile = filePath.replace(/\\\\/g, '/').replace(/^\\.\\//, '');
      const baseIndex = normalizedFile.indexOf(normalizedBase);
      let relative = baseIndex === -1
        ? normalizedFile
        : normalizedFile.slice(baseIndex + normalizedBase.length);
      if (!relative.startsWith('/')) relative = '/' + relative;
      merged[relative] = module;
    }
  }
  return merged;
}

function collectRouteModuleEntries(sources) {
  const entries = [];
  for (const [sourceIndex, source] of sources.entries()) {
    const baseValue = source.base.replace(/\\\\/g, '/').replace(/^\\.\\//, '');
    const normalizedBase = baseValue.endsWith('/') ? baseValue.slice(0, -1) : baseValue;
    for (const [filePath, module] of Object.entries(source.modules)) {
      const normalizedFile = filePath.replace(/\\\\/g, '/').replace(/^\\.\\//, '');
      const baseIndex = normalizedFile.indexOf(normalizedBase);
      let relativePath = baseIndex === -1
        ? normalizedFile
        : normalizedFile.slice(baseIndex + normalizedBase.length);
      if (!relativePath.startsWith('/')) relativePath = '/' + relativePath;
      entries.push({ sourceIndex, sourceName: source.name, filePath: normalizedFile, relativePath, module });
    }
  }
  return entries;
}

const pages = mergeRouteModules([${routeRoots
    .map((root, index) => `{ base: ${JSON.stringify(root.base)}, modules: pages${index} }`)
    .join(", ")}]);
const layouts = mergeRouteModules([${routeRoots
    .map((root, index) => `{ base: ${JSON.stringify(root.base)}, modules: layouts${index} }`)
    .join(", ")}]);
// Root layouts that render <html> themselves own the document, as in Next.js.
const farmDocumentLayoutKeys = new Set(${JSON.stringify(ctx.documentLayouts ?? [])});
const farmDocumentLayoutModules = new Set(
  Object.entries(layouts)
    .filter(([key]) => farmDocumentLayoutKeys.has(key))
    .map(([, module]) => module),
);
const farmLayoutFiles = new Map(Object.entries(layouts).map(([key, module]) => [module, key]));

// The browser gets what server components rendered, not which component rendered it. Without a key,
// React takes the next page for the one on screen wherever the two have the same shape, and its
// client components keep their state. So a page and its layouts carry their file as a key. The same
// page with other params updates in place. The root document is the same on every page it renders.
function keyFarmSegment(file, content) {
  return React.createElement(React.Fragment, { key: file }, content);
}

function keyFarmLayout(module, index, content) {
  return index === 0 && farmDocumentLayoutModules.has(module)
    ? content
    : keyFarmSegment(farmLayoutFiles.get(module), content);
}

const loadings = mergeRouteModules([${routeRoots
    .map((root, index) => `{ base: ${JSON.stringify(root.base)}, modules: loadings${index} }`)
    .join(", ")}]);
const errors = mergeRouteModules([${routeRoots
    .map((root, index) => `{ base: ${JSON.stringify(root.base)}, modules: errors${index} }`)
    .join(", ")}]);
// Only the root not-found file applies, as in core's servers.
const notFounds = mergeRouteModules([${routeRoots
    .map((root, index) => `{ base: ${JSON.stringify(root.base)}, modules: notFounds${index} }`)
    .join(", ")}]);
const middlewares = mergeRouteModules([${routeRoots
    .map((root, index) => `{ base: ${JSON.stringify(root.base)}, modules: middlewares${index} }`)
    .join(", ")}]);
const apiRouteModules = collectRouteModuleEntries([${routeSourceRoots
    .map(
      (root, index) =>
        `{ name: ${JSON.stringify(root.name)}, base: ${JSON.stringify(root.base)}, modules: apiRouteModules${index} }`,
    )
    .join(", ")}]);
const routeDefinitionModules = collectRouteModuleEntries([${routeSourceRoots
    .map(
      (root, index) =>
        `{ name: ${JSON.stringify(root.name)}, base: ${JSON.stringify(root.sourceGlob)}, modules: routeDefinitionModules${index} }`,
    )
    .join(", ")}]);

const apiRouteMethods = ['GET', 'HEAD', 'QUERY', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];
const apiRouteMap = new Map();
const apiRouteShapes = new Map();

function registerApiEndpoint(routePath, filePath, method, endpoint, sourceIndex) {
  if (!routePath || typeof endpoint !== 'function') return;
  const replacedPath = registerAPIRouteShape(apiRouteShapes, routePath, filePath, sourceIndex);
  if (replacedPath) apiRouteMap.delete(replacedPath);
  const normalizedMethod = String(method || 'GET').toUpperCase();
  let route = apiRouteMap.get(routePath);
  if (!route) {
    route = { path: routePath, methods: [], handlers: {}, files: {}, sources: {} };
    apiRouteMap.set(routePath, route);
  }
  if (route.sources[normalizedMethod] === sourceIndex) {
    throw new Error(
      'Duplicate API route for ' + normalizedMethod + ' ' + routePath + ': ' +
      route.files[normalizedMethod] + ' conflicts with ' + filePath
    );
  }
  if (!route.methods.includes(normalizedMethod)) route.methods.push(normalizedMethod);
  route.handlers[normalizedMethod] = endpoint;
  route.files[normalizedMethod] = filePath;
  route.sources[normalizedMethod] = sourceIndex;
}

function getProgrammaticApiRoutes(routeModule) {
  const candidates = [routeModule?.default, routeModule?.routes, routeModule?.Route];
  for (const candidate of candidates) {
    if (candidate?.__farmRoutes === true && Array.isArray(candidate.routes)) {
      return candidate.routes.filter((route) => route?.kind === 'api');
    }
    if (candidate?.kind === 'api') return [candidate];
    if (Array.isArray(candidate)) {
      return candidate.filter((route) => route?.kind === 'api');
    }
  }
  return Object.values(routeModule || {}).filter((route) => route?.kind === 'api');
}

function registerApiRouteSources(fileModules, definitionModules, sourceCount) {
  // Process both discovery styles for each source before advancing from layers
  // to the project. A later project source therefore wins regardless of whether
  // either endpoint came from app/api/**/route or a routes definition file.
  for (let sourceIndex = 0; sourceIndex < sourceCount; sourceIndex++) {
    for (const entry of fileModules) {
      if (entry.sourceIndex !== sourceIndex) continue;
      const { filePath, relativePath, module: routeModule } = entry;
      const routePath = relativePath.replace(/\\/route\\.[tj]sx?$/i, '') || '/api';
      for (const method of apiRouteMethods) {
        if (typeof routeModule?.[method] === 'function') {
          registerApiEndpoint(routePath, filePath, method, routeModule[method], sourceIndex);
        }
      }
    }

    for (const entry of definitionModules) {
      if (entry.sourceIndex !== sourceIndex) continue;
      const { filePath, module: routeModule } = entry;
      for (const endpoint of Object.values(routeModule)) {
        if (typeof endpoint === 'function' && endpoint.__path) {
          registerApiEndpoint(endpoint.__path, filePath, endpoint.__method || 'GET', endpoint, sourceIndex);
        }
      }

      for (const route of getProgrammaticApiRoutes(routeModule)) {
        for (const [method, endpoint] of Object.entries(route.methods || {})) {
          registerApiEndpoint(route.path, filePath, method, endpoint, sourceIndex);
        }
      }
    }
  }
}

registerApiRouteSources(apiRouteModules, routeDefinitionModules, ${routeSourceRoots.length});
${
  mcpSource
    ? `
// mcp: the same plugin core's production server mounts, built from the mcp
// config read from each config file, layers first.
const farmNativeMCPPlugin = (() => {
  const farmRuntimeConfigs = [${(ctx.mcpConfigPaths ?? [])
    .map((_path, index) => `(FarmMCPConfigModule${index}.default || FarmMCPConfigModule${index})`)
    .join(", ")}];
  ${mcpSource.registerSource}
  return farmNativeMCPPlugin;
})();
if (farmNativeMCPPlugin) {
  const mountedRoutes = [...apiRouteMap.values()].map((route) => ({
    path: route.path,
    methods: [...route.methods],
    endpoints: { ...route.handlers },
  }));
  // Rejects a plugin route that would replace an app endpoint. An MCP tool calls its
  // endpoint through handler(), so the middleware guarding that path runs for it.
  for (const route of mergePluginAPIRoutes(mountedRoutes, [farmNativeMCPPlugin], undefined, {
    dispatch: (request) => handler(request),
  })) {
    for (const method of route.pluginMethods ?? []) {
      let target = apiRouteMap.get(route.path);
      if (!target) {
        target = { path: route.path, methods: [], handlers: {}, files: {}, sources: {} };
        apiRouteMap.set(route.path, target);
      }
      target.methods.push(method);
      target.handlers[method] = route.endpoints[method];
      target.files[method] = 'plugin:' + farmNativeMCPPlugin.name;
    }
  }
}
`
    : ""
}
${
  ctx.development === true
    ? `// farm dev asks before it reads a POST body: a server action has rules an API route doesn't.
export function __farmHasAPIRoute(pathname) {
  return Boolean(matchAPIRouteAtBasePath(apiRouteMap, pathname, farmApiBasePath));
}
`
    : ""
}async function handleAPIRequest(request, match) {
  const method = request.method.toUpperCase();
  const endpoint = match.route.handlers[method] ??
    (method === 'HEAD' ? match.route.handlers.GET : undefined);
  if (!endpoint) {
    return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
      status: 405,
      headers: {
        'Allow': getAllowedAPIRouteMethods(match.route).join(', '),
        'Content-Type': 'application/json',
      },
    });
  }

  try {
    return await invokeAPIRouteEndpoint(endpoint, request, match.params);
  } catch (error) {
    console.error('[API Error] ' + new URL(request.url).pathname + ':', error);
    return new Response(JSON.stringify({
      error: 'Internal Server Error',
    }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
const farmRuntimeConfigs = [${middlewareConfigValues.join(", ")}].filter(Boolean);
const farmConfigMiddleware = farmRuntimeConfigs.flatMap((config) => {
  const middleware = config.middleware;
  if (!middleware) return [];
  return Array.isArray(middleware) ? middleware : [middleware];
});
const farmMiddlewareRunner = createProductionMiddlewareRunner({
  config: farmConfigMiddleware,
  modules: Object.entries(middlewares)
    .map(([filePath, module]) => ({
      path: middlewarePathToRoute(filePath),
      filePath,
      module,
    }))
    .filter((entry) => entry.path !== null)
    // Root first, as core runs them: a nested guard can rely on what its
    // parent middleware set, and glob order is alphabetical, not by depth.
    // Route groups share a URL path; the shallower file runs first, so
    // '/middleware.ts' precedes '/(app)/middleware.ts'.
    .sort(
      (left, right) =>
        middlewareRouteDepth(left.path) - middlewareRouteDepth(right.path) ||
        left.path.localeCompare(right.path) ||
        middlewareRouteDepth(left.filePath) - middlewareRouteDepth(right.filePath) ||
        left.filePath.localeCompare(right.filePath),
    ),
  i18n: ${JSON.stringify(ctx.i18n) ?? "undefined"},
  server: ${JSON.stringify(ctx.server) ?? "undefined"},
  apiBasePath: farmApiBasePath,
  // matchRoute() can select a page by the path as received (a page under app/<basePath>/ or
  // app/[lang]/) as well as by the route path, so middleware guards both.
  rawPathRouting: true,
});

debug('Discovered pages:', Object.keys(pages));
debug('Discovered layouts:', Object.keys(layouts));
debug('Discovered loadings:', Object.keys(loadings));
debug('Discovered errors:', Object.keys(errors));
debug('Discovered middlewares:', Object.keys(middlewares));
debug('Discovered API routes:', Array.from(apiRouteMap.keys()));

/**
 * Convert an app-relative middleware file path to the route it guards, with the
 * same rules as core's middleware discovery: a route group such as
 * '(protected)' or a parallel route slot such as '@team' adds no URL segment,
 * an intercepting folder guards the URL it intercepts, a '_private' folder
 * routes its pages so its middleware guards them, and a dot-prefixed folder
 * holds no routes, so its middleware never runs (null).
 * e.g., '/middleware.ts' -> '/'
 * e.g., '/(protected)/dashboard/middleware.ts' -> '/dashboard'
 * e.g., '/dashboard/@team/middleware.ts' -> '/dashboard'
 * e.g., '/feed/@modal/(.)photo/middleware.ts' -> '/feed/photo'
 */
function middlewarePathToRoute(filePath) {
  const segments = filePath
    .replace(/\\/middleware\\.[tj]sx?$/, '')
    .split('/')
    .filter(Boolean);
  if (segments.some((segment) => segment.startsWith('.'))) {
    return null;
  }
  const routeSegments = [];
  for (const segment of segments) {
    const marker = /^((?:\\(\\.\\.\\))+|\\(\\.\\.\\.\\)|\\(\\.\\))(.*)$/.exec(segment);
    if (marker) {
      if (marker[1] === '(...)') routeSegments.length = 0;
      else if (marker[1] !== '(.)') routeSegments.splice(-(marker[1].length / 4));
      if (marker[2]) routeSegments.push(marker[2]);
      continue;
    }
    if ((segment.startsWith('(') && segment.endsWith(')')) || /^@[A-Za-z][A-Za-z0-9_-]*$/.test(segment)) {
      continue;
    }
    routeSegments.push(segment);
  }
  return routeSegments.length === 0 ? '/' : '/' + routeSegments.join('/');
}

function middlewareRouteDepth(route) {
  return route === '/' ? 0 : route.split('/').length - 1;
}

/**
 * Execute middleware chain for a request
 */
async function executeMiddleware(request, context) {
  // The Request was rebuilt by the Nitro handler and has no socket; the
  // handler passes the connection's address alongside it.
  return farmMiddlewareRunner(request, { clientAddress: context?.clientAddress });
}

/**
 * Convert file path to route pattern
 * e.g., '/src/about/page.tsx' -> '/about'
 * e.g., '/blog/[slug]/page.tsx' -> '/blog/[slug]'
 */
function filePathToRoute(filePath) {
  let route = filePath
    .replace('', '')
    .replace(/\\/page\\.[tj]sx?$/, '')
    .replace(/\\/page$/, '') || '/';
  
  return route;
}

/**
 * Route-level error boundary (React class component for getDerivedStateFromError)
 * Next.js-style: error.tsx receives { error, reset }.
 */
const RouteErrorBoundary = React.Component
  ? class RouteErrorBoundary extends React.Component {
      static getDerivedStateFromError(error) {
        return { hasError: true, error };
      }
      constructor(props) {
        super(props);
        this.state = { hasError: false, error: null };
      }
      render() {
        if (this.state.hasError) {
          const Fallback = this.props.Fallback;
          const reset = () => this.setState({ hasError: false, error: null });
          return React.createElement(Fallback, { ...this.props.fallbackProps, error: this.state.error, reset });
        }
        return this.props.children;
      }
    }
  : function ServerPassthroughBoundary({ children }) {
      return children;
    };

// Parse and rank once per entry initialization, not on every request. Use the
// same validation, decoding and specificity rules as Farm's ordinary router.
// RSC renders no parallel route slots, so a page inside '@modal/...' would otherwise
// answer at its literal folder path ('/feed/@modal/(.)photo/1'), past the middleware
// that guards the URL it intercepts.
const pageRoutes = Object.entries(pages)
  .filter(([filePath]) => !filePath.split('/').some((segment) => /^@[A-Za-z][A-Za-z0-9_-]*$/.test(segment)))
  .map(([filePath, module]) => ({
  filePath,
  module,
  segments: parseRoutePath(filePath).segments,
  specificity: getRoutePatternSpecificity(filePathToRoute(filePath)),
})).sort((left, right) => compareRouteSpecificity(left.specificity, right.specificity));

/**
 * Simple file-based router
 * Converts URL pathname to matching page component
 */
${
  routesBelowPrefix
    ? `function matchRoute(pathname) {
  const normalized = pathname.replace(/\\/$/, '') || '/';
  const routePathname = getFarmRoutePathname(normalized);
  if (routePathname === normalized) return matchFarmPagePath(normalized);
  // Pages answer at their route path, as in core's renderers: app/about/page.tsx at
  // '/console/about' under basePath "/console", and at '/console/fr/about' with an 'fr' locale.
  // A page whose folders spell out the prefix the request carries (app/console/about, or
  // app/[lang]/about for the locale) keeps the URL it had when RSC matched the path as received,
  // and any other page matching only that path still answers there. Middleware runs for both
  // paths (rawPathRouting), so the page that renders keeps its guards.
  const asReceived = matchFarmPagePath(normalized);
  if (asReceived && farmPageSpellsRoutePrefix(asReceived.segments, normalized, routePathname)) {
    return asReceived;
  }
  return matchFarmPagePath(routePathname) ?? asReceived;
}

/**
 * Whether a page matched on the path as received takes the prefix with its own folders: a static
 * folder for each basePath segment, then any folder but a catch-all for the locale. A catch-all
 * or dynamic folder that merely absorbs the basePath ('[...slug]' at the root) does not.
 */
function farmPageSpellsRoutePrefix(segments, pathname, routePathname) {
  const count = (path) => path.split('/').filter(Boolean).length;
  const prefixLength = count(pathname) - count(routePathname);
  const basePathLength = count(pathname) - count(stripFarmBasePath(pathname, farmRouteI18n.basePath));
  for (let index = 0; index < prefixLength; index++) {
    const segment = segments[index];
    if (!segment || segment.isCatchAll || (index < basePathLength && segment.isDynamic)) return false;
  }
  return true;
}
`
    : `function matchRoute(pathname) {
  return matchFarmPagePath(pathname.replace(/\\/$/, '') || '/');
}
`
}
function matchFarmPagePath(normalized) {
  for (const { filePath, module, segments } of pageRoutes) {
    const match = matchFarmPageRoute(normalized, segments);

    if (match.matches) {
      debug('Matched route:', filePath, 'for path:', normalized);
      return {
        Page: module.default,
        pattern: filePath,
        params: match.params,
        module,
        segments,
      };
    }
  }

  debug('No route matched for:', normalized);
  return null;
}

// Each page's parsed rendering directive and whether its source reads request state, baked by
// the build because module exports cannot tell.
const farmPageRenderingDirectives = ${JSON.stringify(ctx.pageRenderingDirectives ?? {})};
${
  sharedPageCache
    ? `
/**
 * The Cache-Control of a page a shared cache may store (\`revalidate\`, or a static page this server
 * renders), as core's production server decides it: core's policy for the route, or
 * \`private, no-store\` when this render is one visitor's (a cookie other than the deployment
 * cookie, \`Authorization\`, middleware request data, or a request read since \`readsBefore\`).
 * Null for any other page, which keeps the default. Decided before the page streams, so its HTML
 * and its Flight payload get the same policy; middleware that let the request through makes it
 * private afterwards, as in core.
 */
function getFarmPageCacheControl(request, matched, readsBefore, middlewareData, middlewareContext) {
  const shared = resolveRouteSharedCacheControl(
    mergeRouteRenderingDirectiveConfig(farmPageRenderingDirectives[matched.pattern], matched.module),
  );
  if (!shared) return null;
  const method = request.method.toUpperCase();
  const perRequest =
    (method !== 'GET' && method !== 'HEAD') ||
    _hasPrivateFarmRequestHeaders(request${
      i18n
        ? `, getLocaleSource() === 'url'
      ? { name: farmRouteI18n.cookie.name, locales: farmRouteI18n.locales }
      : undefined`
        : ""
    }) ||
    middlewareData.size > 0 ||
    middlewareContext.size > 0 ||
    _getRequestReadCount(request) !== readsBefore;
  return perRequest ? 'private, no-store' : shared;
}
`
    : ""
}
/**
 * The URL paths the build prerenders, by core's SSG rules: a page asks to be static
 * (dynamic = "force-static", generateStaticParams, "use ssg"), does not read request
 * state, and does not revalidate. A prerendered page is a static file the server never sees, so a
 * path any middleware may handle stays server-rendered.
 */
async function collectFarmStaticPages() {
  ${
    i18n?.routing === "none"
      ? `// As in core's SSG: one URL serves every locale, by the visitor's cookie or Accept-Language.
  console.info('[Farm.js] Prerendering is off: with i18n routing "none" one URL serves every locale.');
  return [];`
      : ""
  }
  const middlewareRoutes = Object.keys(middlewares)
    .map((filePath) => ({ path: middlewarePathToRoute(filePath) }))
    .filter((route) => route.path !== null);
  const paths = new Set();
  for (const { filePath, module, segments } of pageRoutes) {
    const rendering = mergeRouteRenderingDirectiveConfig(farmPageRenderingDirectives[filePath], module);
    if (!rendering.ssg || rendering.revalidate !== undefined) continue;
    const pattern = '/' + segments
      .map((part) => part.isCatchAll
        ? (part.isOptional ? '[[...' + part.segment + ']]' : '[...' + part.segment + ']')
        : part.isDynamic ? '[' + part.segment + ']' : part.segment)
      .join('/');
    let pagePaths;
    try {
      if (!segments.some((part) => part.isDynamic)) {
        pagePaths = [pattern];
      } else {
        const getStaticPaths = module.getStaticPaths || module.generateStaticParams;
        if (typeof getStaticPaths !== 'function') {
          throw new Error('a static route with dynamic segments needs generateStaticParams()');
        }
        pagePaths = (await getStaticPaths()).map((params) => materializeSSGRoutePath(pattern, params));
      }
    } catch (error) {
      console.error('[Farm.js] Rendering ' + filePath + ' on each request: could not list its static paths.', error);
      continue;
    }
    for (const pagePath of pagePaths) {
      if (
        appMiddlewareMayHandlePath(middlewareRoutes, pagePath) ||
        configMiddlewareMayHandlePath(farmConfigMiddleware, pagePath)
      ) {
        continue;
      }
      ${
        i18n
          ? `for (const publicPath of farmLocalizedStaticPaths(pagePath)) {
        // Only where the server would render this page, and no middleware may handle the URL.
        const routePath = getFarmRoutePathname(publicPath);
        if (
          matchRoute(publicPath)?.pattern !== filePath ||
          appMiddlewareMayHandlePath(middlewareRoutes, routePath) ||
          configMiddlewareMayHandlePath(farmConfigMiddleware, routePath) ||
          appMiddlewareMayHandlePath(middlewareRoutes, publicPath) ||
          configMiddlewareMayHandlePath(farmConfigMiddleware, publicPath)
        ) {
          continue;
        }
        paths.add(publicPath);
      }`
          : hasBasePath
            ? `// The platform serves a prerendered file only at the URL it was written for, below the
      // basePath, as core's build writes it. A page nested under app/<basePath>/ already is.
      const publicPath = applyFarmBasePath(pagePath, ${JSON.stringify(ctx.basePath)});
      paths.add(${
        ctx.trailingSlash
          ? "normalizeFarmTrailingSlashPathname(publicPath, true)"
          : "publicPath.length > 1 ? publicPath.replace(/\\/$/, '') : publicPath"
      });`
            : ctx.trailingSlash
              ? // With trailingSlash the page's URL is '/about/', which Nitro writes as about/index.html.
                "paths.add(normalizeFarmTrailingSlashPathname(pagePath, true));"
              : "paths.add(pagePath);"
      }
    }
  }
  return [...paths]${configRoutes ? ".filter((path) => !farmConfigRouteMayHandlePath(path))" : ""}.flatMap(toFarmPrerenderPath);
}
/**
 * The page's URL as Nitro's prerenderer must be given it, or none for a page it can't write. Nitro
 * decodes a URL with decodeURI and encodes it again, so an escape decodeURI keeps, such as the
 * '%2B' of 'c++', would be escaped twice and render the page for another param. Without the
 * escape, which '+' doesn't need in a URL, it is the same page. '#', '?', '/' and '%' do need
 * theirs, and Windows allows no file named with the others below. Those pages render on each
 * request, as does one whose name is too long for a file system.
 */
function toFarmPrerenderPath(pathname) {
  let reason;
  const names = pathname.split('/').map((segment) => {
    let name = '%';
    try {
      name = decodeURIComponent(segment);
    } catch {
      // A folder named with a '%'.
    }
    if (/[#?%/\\\\<>:"|*\\x00-\\x1f]/.test(name)) reason = 'an escaped character in its URL';
    // With room for the payload's '.rsc'.
    else if (new TextEncoder().encode(name).length > 250) reason = 'its URL is too long for a file name';
    return name;
  });
  if (!reason) return [encodeURI(names.join('/'))];
  console.info('[Farm.js] Rendering ' + pathname + ' on each request: ' + reason + '.');
  return [];
}
${
  i18n
    ? `/**
 * The URLs a static page prerenders at with i18n, as core's SSG lists them: the page at each
 * locale's URL below the basePath (localizeFarmPathname). A page whose folders name the locale
 * (app/[lang]/...) listed its URLs itself; one the server redirects to its canonical URL (the
 * default locale's prefix under "prefix-except-default") is left out. A URL without a locale (the
 * default locale's, under "prefix-except-default") answers by the visitor's cookie or
 * Accept-Language and redirects those that pick another locale, so it stays server-rendered while
 * the app detects either.
 */
function farmLocalizedStaticPaths(pagePath) {
  const namesLocale = (pathname) =>
    stripFarmLocaleFromPathname(pathname, farmRouteI18n) !==
    stripFarmBasePath(pathname, farmRouteI18n.basePath);
  const canonical = (pathname) =>
    farmRouteI18n.locales.some(
      (locale) => localizeFarmPathname(pathname, locale, farmRouteI18n) === pathname,
    );
  const detects = farmRouteI18n.detection.some((signal) => signal !== 'url');
  const urls = namesLocale(pagePath)
    ? [${hasBasePath ? `applyFarmBasePath(pagePath, ${JSON.stringify(ctx.basePath)})` : "pagePath"}]
    : farmRouteI18n.locales.map((locale) => localizeFarmPathname(pagePath, locale, farmRouteI18n));
  return urls
    .map((url) => (url.length > 1 ? url.replace(/\\/$/, '') : url))
    .filter((url) => canonical(url) && (namesLocale(url) || !detects))${
      ctx.trailingSlash
        ? `
    // With trailingSlash the page's URL is '/fr/about/', which Nitro writes as fr/about/index.html.
    .map((url) => normalizeFarmTrailingSlashPathname(url, true))`
        : ""
    };
}

`
    : ""
}
// The route's metadata as core's server resolves it: layouts root to leaf, then the page, each
// module's \`metadata\`, \`generateMetadata()\` and viewport exports merged in order.
async function resolveFarmRouteMetadata(layoutModules, pageModule, pageProps) {
  let metadata = {};
  for (const layoutModule of layoutModules) {
    metadata = mergeMetadata(metadata, layoutModule.metadata);
    if (typeof layoutModule.generateMetadata === 'function') {
      metadata = mergeMetadata(metadata, await layoutModule.generateMetadata({ params: pageProps.params }));
    }
    metadata = await mergeModuleViewport(metadata, layoutModule, { params: pageProps.params });
  }
  metadata = mergeMetadata(metadata, pageModule?.metadata);
  if (typeof pageModule?.generateMetadata === 'function') {
    metadata = mergeMetadata(metadata, await pageModule.generateMetadata(pageProps));
  }
  return mergeModuleViewport(metadata, pageModule ?? {}, pageProps);
}

/**
 * Find modules along the selected page's actual file ancestry, root to leaf.
 * Keep route groups and catch-all folders; matching URL prefixes can pick
 * boundaries from a sibling page that the router did not select.
 */
function getRouteModules(pageFilePath, modules, kind) {
  return getRouteModulesByDepth(pageFilePath, modules, kind).filter(Boolean);
}

// The same with a place for every folder, the app folder first, null where one has no such file.
function getRouteModulesByDepth(pageFilePath, modules, kind) {
  const tryKeys = (...keys) => {
    for (const k of keys) {
      if (modules[k]?.default) return modules[k];
    }
    return null;
  };
  const dir = pageFilePath.replace(/\\/page\\.[tj]sx?$/i, '');
  const extensions = ['tsx', 'jsx', 'ts', 'js'];
  const parts = dir.split('/').filter(Boolean);
  const matches = [];

  for (let depth = 0; depth <= parts.length; depth++) {
    const relativeDir = parts.slice(0, depth).join('/');
    const absoluteDir = relativeDir ? '/' + relativeDir : '';
    let matchedModule = null;
    for (const ext of extensions) {
      matchedModule = tryKeys(
        absoluteDir + '/' + kind + '.' + ext,
        relativeDir ? relativeDir + '/' + kind + '.' + ext : kind + '.' + ext,
      );
      if (matchedModule) break;
    }
    matches.push(matchedModule);
  }

  return matches;
}

function getLayoutModules(pageFilePath) {
  return getRouteModules(pageFilePath, layouts, 'layout');
}

// Flight keeps only the digest onError returns for a server error. A notFound() or redirect() keeps
// its own, so the request handler still answers 404 or the redirect; other errors are logged as
// React's default handler logs them.
function farmRscOnError(error) {
  if (getFarmRedirectError(error) || isFarmNotFoundError(error)) return error.digest;
  console.error(error);
}

function getMatchingBoundary(pageFilePath, modules, kind) {
  // Before page selection (for example, middleware failure), only the root
  // boundary applies. Do not guess a route from a partially processed URL.
  const matches = getRouteModules(pageFilePath ?? '/page.tsx', modules, kind);
  return matches.at(-1)?.default ?? null;
}

// The page's error.tsx files, nearest first, each with the layouts it renders inside: those of its
// own folder and above, as in core's servers.
function getErrorBoundaries(pageFilePath) {
  const layoutModules = getRouteModulesByDepth(pageFilePath ?? '/page.tsx', layouts, 'layout');
  return getRouteModulesByDepth(pageFilePath ?? '/page.tsx', errors, 'error')
    .map((module, depth) => module && {
      ErrorComponent: module.default,
      layoutModules: layoutModules.slice(0, depth + 1).filter(Boolean),
    })
    .filter(Boolean)
    .reverse();
}

/**
 * Main request handler - entry point for both dev and production (Nitro).
 * Exported as { fetch: handler } for the RSC/Nitro contract (see vite-plugin-rsc-deploy-example).
 *
 * Middleware that let a request through may have been a guard: an IP allowlist, an API key
 * header, a VPN header. A CDN keys its copy by URL and never runs the guard on a hit, so
 * whatever such a request answers stays out of shared caches, as in core's server. Only
 * middleware declaring cache: "public" leaves the policy alone.
 */
async function handleFarmRequest(request, context) {
  const farmCacheGuard = { guarded: false };
  const response = await resolveFarmRequest(farmCacheGuard, request, context);${
    configHeaders
      ? `
  // Tells handler(), whose config headers() must not make this response shareable again.
  if (farmCacheGuard.guarded) context?.onGuardedResponse?.();`
      : ""
  }
  return farmCacheGuard.guarded ? _withFarmGuardedResponseCache(response) : response;
}

async function resolveFarmRequest(farmCacheGuard, request, context${configRoutes ? ", farmConfigRewritten = false" : ""}) {
  let url = new URL(request.url);
  const isFarmPayloadRequest = farmPayloadRequests.has(request);
  let matchedPage = null;
  let isInitialApiRequest = false;
  let errorData = new Map();
  let errorContext = new Map();
  let errorHeaders = new Headers();${ctx.development === true ? "\n  const farmRenderErrors = [];" : ""}${
    ctx.actionsEnabled
      ? `
  // Set once a server function called from the browser has run: its answer, without the page.
  let answerActionCall;
  // Whether a form posted before JavaScript loaded has run its server function.
  let formActionRan = false;`
      : ""
  }
  try {
  debug('Handling request:', request.method, url.pathname);
${
  configRoutes
    ? `
  // Config redirects() answer before any route or middleware, and a config rewrite applies when
  // no route of this server answers the URL, once: its destination runs through middleware and
  // routing again, as in core's servers.
  if (!farmConfigRewritten) {
    const configRoute = await resolveFarmConfigRoute(request, isFarmPayloadRequest);
    if (configRoute instanceof Response) return configRoute;
    if (configRoute) {
      return await _runWithCurrentRequest(configRoute, () =>
        resolveFarmRequest(farmCacheGuard, configRoute, context, true)
      );
    }
  }
`
    : ""
}
  const deploymentMismatch = getFarmDeploymentMismatch(request, farmDeploymentId);
  if (deploymentMismatch) {
    return createFarmDeploymentMismatchResponse(deploymentMismatch);
  }

  const initialPathname = url.pathname;
  const initialApiMatch = matchAPIRouteAtBasePath(apiRouteMap, initialPathname, farmApiBasePath);
  isInitialApiRequest = Boolean(initialApiMatch) ||
    isFarmAPIPathname(initialPathname, farmApiBasePath) || isFarmAPIPathname(initialPathname);

  ${
    ctx.actionsEnabled
      ? `if (request.method === 'POST' && !isInitialApiRequest) {
    try {
      validateServerActionRequest(request, serverActionSecurity, serverActionRequestOptions);
    } catch (error) {
      const rejection = createServerActionRequestErrorResponse(error);
      if (rejection) return rejection;
      return new Response('Bad Request', {
        status: 400,
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
  }`
      : ""
  }

  // Execute middleware first
  const middlewareResult = await executeMiddleware(request, context);
  ${generateRscMiddlewareResultHandling()}
  if (middlewareResult.guarded) farmCacheGuard.guarded = true;

  request = middlewareResult.request;
  url = new URL(request.url);

  // Extract middleware data and headers for page rendering
  const middlewareData = Object.fromEntries(middlewareResult.data);
  const middlewareContext = middlewareResult.context;
  const middlewareHeaders = new Headers(middlewareResult.headers);
  errorData = middlewareResult.data;
  errorContext = middlewareContext;
  errorHeaders = middlewareHeaders;
  if (middlewareResult.data.size || middlewareContext.size) {
    middlewareHeaders.set('cache-control', 'private, no-store');
  }

  // A rewrite replaces the Request. Re-enter request context so downstream
  // APIs and server components observe the rewritten URL.
  return await _runWithCurrentRequest(request, () =>
    _runWithMiddlewareData(middlewareResult.data, () =>
      _runWithMiddlewareContext(middlewareContext, async () => {
  const glob = '';

  if (farmImageHandler && url.pathname === farmImagePath) {
    const imageResponse = await farmImageHandler(request);
    if (imageResponse) return imageResponse;
  }

  // Reuse hits and misses unless middleware rewrote the path. Cloning a miss would tee an action's body.
  const apiMatch = url.pathname === initialPathname
    ? initialApiMatch
    : matchAPIRouteAtBasePath(apiRouteMap, url.pathname, farmApiBasePath);
  if (apiMatch) {
    const apiResponse = await handleAPIRequest(cloneFarmRequestWithContext(request), apiMatch);
    return applyProductionMiddlewareHeaders(apiResponse, middlewareHeaders);
  }
  ${
    servesMetadataImages
      ? `// opengraph-image and twitter-image: answered after middleware, as in core's servers.
  const metadataImageResponse = await handleFarmMetadataImageRequest(request);
  if (metadataImageResponse) return applyProductionMiddlewareHeaders(metadataImageResponse, middlewareHeaders);
  `
      : ""
  }${
    servesAppMetadataRoutes
      ? `// sitemap.ts, robots.ts, manifest.ts, llms.ts and llms-full.ts: answered after middleware, as
  // in core's servers, and before the generated files they replace.
  const appMetadataResponse = await handleFarmAppMetadataRoute(request, context);
  if (appMetadataResponse) return applyProductionMiddlewareHeaders(appMetadataResponse, middlewareHeaders);
  `
      : ""
  }${
    ctx.llmsTxt?.enabled
      ? `// agent.llmsTxt: answered after middleware, so its redirects and headers apply.
  const llmsResponse = await handleFarmLlmsTxtRequest(request, context);
  if (llmsResponse) return applyProductionMiddlewareHeaders(llmsResponse, middlewareHeaders);
  `
      : ""
  }${
    ctx.sitemap?.enabled
      ? `// agent.sitemap: answered after middleware, as in core's servers.
  if (getFarmRoutePathname(url.pathname.replace(/\\/+$/, '') || '/') === '/sitemap.xml') {
    return applyProductionMiddlewareHeaders(createFarmAgentSitemapResponse(request), middlewareHeaders);
  }
  `
      : ""
  }${
    servesAgentRobots
      ? `// agent.crawlers: answered after middleware, as in core's servers.
  if (getFarmRoutePathname(url.pathname.replace(/\\/+$/, '') || '/') === '/robots.txt') {
    return applyProductionMiddlewareHeaders(createFarmAgentRobotsResponse(request), middlewareHeaders);
  }
  `
      : ""
  }if (isFarmAPIPathname(url.pathname, farmApiBasePath) || isFarmAPIPathname(url.pathname)) {
    return applyProductionMiddlewareHeaders(new Response(
      JSON.stringify({ error: 'API route not found', pathname: url.pathname }),
      { status: 404, headers: { 'Content-Type': 'application/json' } },
    ), middlewareHeaders);
  }

  // A page answers at one spelling of its URL, as in core's servers: '/about/' with trailingSlash,
  // '/about' without. Any other spelling gets a 308 to it, before a server action runs, and a
  // '<page>.rsc' request is sent to the payload URL of that page. A rewrite keeps the URL the
  // visitor asked for, so its destination answers at either spelling.
  const trailingSlashLocation = resolveFarmTrailingSlashRedirect(url, ${JSON.stringify(ctx.trailingSlash === true)});
  if (trailingSlashLocation && ${
    // farm dev applies the config rewrites before this entry.
    configRoutes
      ? "!farmConfigRewritten && "
      : ctx.development === true
        ? "!context?.configRewritten && "
        : ""
  }url.pathname === initialPathname && matchRoute(url.pathname)) {
    const target = new URL(trailingSlashLocation, url);
    return applyProductionMiddlewareHeaders(new Response(null, {
      status: 308,
      headers: {
        location: isFarmPayloadRequest ? farmPayloadPath(target.pathname) + target.search : trailingSlashLocation,
      },
    }), middlewareHeaders);
  }
`;

  // If actions enabled, add action handling before rendering
  if (ctx.actionsEnabled) {
    code += `
  // Variables to hold action results
  let returnValue, formState, temporaryReferences;

  // Handle POST requests (server actions)
  if (request.method === 'POST') {
    const actionId = request.headers.get('x-farm-action-id');
    let preparedActionRequest;

    try {
      preparedActionRequest = await prepareServerActionRequest(
        request,
        serverActionSecurity,
        actionId ? 'javascript' : 'form',
        actionId,
        serverActionRequestOptions,
      );
    } catch (error) {
      if (request.signal.aborted) {
        return new Response(null, { status: 499, headers: { 'Cache-Control': 'no-store' } });
      }
      const rejection = createServerActionRequestErrorResponse(error);
      if (rejection) return rejection;
      console.error('[Farm.js] Failed to read server action request:', error);
      return new Response('Bad Request', {
        status: 400,
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    
    if (actionId) {
      // Action called via JavaScript (after hydration)
      debug('Executing server action:', actionId);
      temporaryReferences = createTemporaryReferenceSet();
      let args, action;

      try {
        args = await decodeReply(preparedActionRequest.body, { temporaryReferences });
        action = await loadServerAction(actionId);
      } catch (error) {
        console.error('[Farm.js] Invalid server action request:', error);
        return new Response('Bad Request', {
          status: 400,
          headers: {
            'Cache-Control': 'no-store',
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      try {
        const result = await runWithServerActionRequest(request, async () => {
          const data = await action.apply(null, args);
          return { data, invalidations: getServerActionInvalidations() };
        });
        returnValue = { ok: true, data: result.data, invalidations: result.invalidations };
        debug('Server action succeeded:', actionId);
      } catch (e) {
        if (request.signal.aborted) {
          return new Response(null, { status: 499, headers: { 'Cache-Control': 'no-store' } });
        }
        // redirect() unwinds by throwing, so it arrives here looking like a
        // failure. It is control flow, not an error: carry it to the client as
        // data so the router can navigate. Everything else still goes through
        // sanitizeServerActionError untouched.
        const actionRedirect = getFarmRedirectError(e);
        if (actionRedirect) {
          returnValue = { ok: false, redirect: { url: ${i18n ? "localizeFarmRedirectUrl(actionRedirect.url)" : "actionRedirect.url"}, status: actionRedirect.status } };
          debug('Server action redirected:', actionId, actionRedirect.url);
        } else {
          const actionError = sanitizeServerActionError(e);
          if (actionError.name === 'ServerActionError') {
            console.error('[Farm.js] Server action failed:', e);
          }
          returnValue = { ok: false, data: actionError };
          debug('Server action failed:', actionId, e);
        }
      }
      answerActionCall = () => {
        const responseHeaders = new Headers(middlewareHeaders);
        responseHeaders.set('content-type', 'text/x-component');
        applyActionResponseHeaders(responseHeaders, request);
        return new Response(
          renderToReadableStream({ returnValue }, { onError: farmRscOnError, temporaryReferences }),
          { headers: responseHeaders },
        );
      };
      // A server query only reads, so its page has nothing new to show: the answer is the data.
      if (request.headers.get('x-farm-server-query') === '1') return answerActionCall();
    } else {
      // Progressive enhancement (form submitted before JS loaded)
      debug('Handling progressive enhancement form submission');
      const formData = preparedActionRequest.body;
      let decoded;

      try {
        decoded = await decodeAction(formData);
        if (typeof decoded !== 'function') throw new Error('Missing form action');
      } catch (error) {
        console.error('[Farm.js] Invalid form action request:', error);
        return new Response('Bad Request', {
          status: 400,
          headers: {
            'Cache-Control': 'no-store',
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      
      try {
        const result = await runWithServerActionRequest(request, () => decoded());
        formActionRan = true;
        formState = await decodeFormState(result, formData);
      } catch (e) {
        if (request.signal.aborted) {
          return new Response(null, { status: 499, headers: { 'Cache-Control': 'no-store' } });
        }
        // No client router here, so the redirect has to be a real HTTP
        // redirect the browser follows on its own. 303 makes it a GET, as islands mode
        // answers: a 307 or 308 would post the form again to the target.
        const formRedirect = getFarmRedirectError(e);
        if (formRedirect) {
          debug('Form action redirected:', formRedirect.url);
          return new Response(null, {
            status: 303,
            headers: { location: ${i18n ? "localizeFarmRedirectUrl(formRedirect.url)" : "formRedirect.url"}, 'Cache-Control': 'no-store' },
          });
        }
        // notFound() is control flow too: the plain 404 a page that calls it gets, not a crash.
        if (isFarmNotFoundError(e)) {
          debug('Form action not found');
          const notFoundPage = await renderFarmNotFoundPage(request);
          if (notFoundPage) return notFoundPage;
          return new Response('Not Found', {
            status: 404,
            headers: {
              'Cache-Control': 'no-store',
              'Content-Type': 'text/plain; charset=utf-8',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        }
        const actionError = sanitizeServerActionError(e);
        if (actionError.name === 'ServerActionError') {
          console.error('[Farm.js] Form action failed:', e);
        }
        debug('Form action failed:', actionError);
        return new Response(actionError.message, {
          status: actionError.name === 'ServerFnFailure' ? actionError.status : 500,
          headers: {
            'Cache-Control': 'no-store',
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
    }
  }
`;
  }

  // The nearest manifest.ts and metadata images join the route's metadata, as in core's servers.
  const routeMetadata =
    servesAppMetadataRoutes || servesMetadataImages
      ? "addFarmMetadataFileReferences(await resolveFarmRouteMetadata(LayoutModules, pageModule, pageProps), url.pathname)"
      : "await resolveFarmRouteMetadata(LayoutModules, pageModule, pageProps)";
  // Route matching and rendering
  code += `
  // The browser asks for the not-found page when the page it shows called notFound() after its
  // shell streamed. Middleware has run for the URL, as for the page.
  if (request.headers.get('x-farm-not-found') === '1') {
    const notFoundPage = await renderFarmNotFoundPage(request, { late: true });
    if (notFoundPage) return applyProductionMiddlewareHeaders(notFoundPage, middlewareHeaders);
  }

  // Match the URL to a page component
  const matched = matchRoute(url.pathname);
  matchedPage = matched;
  
  if (!matched) {
    debug('404 - No route found for:', url.pathname);${ctx.actionsEnabled ? "\n    if (answerActionCall) return answerActionCall();" : ""}
    // Agents that read in Markdown get a Markdown 404, as in core's server.
    if (farmMarkdownConfig.enabled && farmRequestWantsMarkdown(url.pathname, request.headers.get('accept'))) {
      return new Response(createFarmMarkdownErrorBody(404, url.pathname), {
        status: 404,
        headers: {
          'Content-Type': FARM_MARKDOWN_CONTENT_TYPE,
          'X-Farm-Markdown-Error': '404',
          'Cache-Control': 'no-store',
        },
      });
    }
    const notFoundPage = await renderFarmNotFoundPage(request);
    if (notFoundPage) return applyProductionMiddlewareHeaders(notFoundPage, middlewareHeaders);
    return new Response('Not Found', { status: 404 });
  }

  // The browser asks for the error page when the page it shows failed there: in a client component,
  // or in a part that streamed after the 200 shell. Its error is logged where it was thrown.
  if (request.headers.get('x-farm-error') === '1') {
    const errorPage = await renderFarmNearestErrorPage(request, {
      matchedPage,
      err: new Error('Internal Server Error'),
      errorData,
      errorContext,
      errorHeaders,
    });
    return errorPage ?? new Response(null, { status: 500, headers: { 'cache-control': 'private, no-store' } });
  }
  
  const { Page, pattern, params, module: pageModule } = matched;
  ${
    isolateRouteModules
      ? `const routeLoadError = findFarmRouteLoadError(matched);
  if (routeLoadError) throw routeLoadError;
  `
      : ""
  }if (!Page) throw new Error('Route module ' + pattern + ' does not export a default component');
  const LayoutModules = getLayoutModules(pattern);
  const configuredRoutesDir = ${ctx.routesDir === undefined ? "undefined" : JSON.stringify(ctx.routesDir)};
  const routesDir = configuredRoutesDir === undefined ? 'app' : configuredRoutesDir.trim();
  const routesPath = routesDir ? '/' + routesDir : '';
  const globalsCssPath = '/${ctx.srcDir}' + routesPath + '/globals.css';
  
  // Parse search params
  // Collect repeated keys into arrays, matching the searchParams prop shape
  // every non-RSC environment produces (see core's search-params.ts).
  const searchParams = searchParamsToObject(url.searchParams);
  
  ${
    sharedPageCache
      ? `// A request read from here on (metadata, the page, its layouts) makes the render one visitor's,
  // as in core's server; reads in middleware do not count.
  const farmReadsBeforeRender = _getRequestReadCount(request);
  `
      : ""
  }// The props core's servers pass a page and its generateMetadata(), plus middlewareData, the
  // middleware's data as a plain object.
  const routeMiddleware = middlewareResult.data.size > 0 ? { data: middlewareResult.data } : undefined;
  const routeProps = { params, search: searchParams, searchParams, path: url.pathname };
  const pageProps = { ...routeProps, middleware: routeMiddleware, middlewareData };
  ${
    ctx.markdown?.enabled
      ? `// The head advertises the page's Markdown mirror as the Link header does, as in core's servers.
  const metadata = addMetadataMarkdownAlternate(
    ${routeMetadata},
    getFarmMarkdownAlternatePath(farmMarkdownConfig, url.pathname, { routePathname: getFarmRoutePathname }),
  );`
      : `const metadata = ${routeMetadata};`
  }
  const renderedHead = renderMetadataHead(metadata, { pathname: url.pathname, jsonLd: ${JSON.stringify(ctx.jsonLd ?? false)} });
  // Injected into <head> by the SSR entry (React renders only the charset), and swapped in by the
  // browser entry on client navigation.
  const metadataHead =
    (renderedHead.hasExplicitTitle ? '<title>' + renderedHead.title + '</title>' : '') +
    renderedHead.viewport +
    renderedHead.tags${i18n ? " + renderFarmI18nAlternateLinks(request, url.pathname, metadata)" : ""};
  const metadataTitle = resolveMetadataTitle(metadata.title);
  
  debug('Rendering page:', pattern, 'with props:', pageProps);
  
  // Helper to create elements without JSX
  const h = React.createElement;
  
  // Render page content - only native async functions need direct awaiting.
  // Synchronous components must retain React's hook dispatcher. Source text
  // containing the word async does not change how a component executes.
  let pageContent;
  if (Page.constructor.name === 'AsyncFunction') {
    pageContent = await Page(pageProps);
  } else {
    pageContent = h(Page, pageProps);
  }
  
  // Route-level loading boundary: wrap in Suspense so async content shows fallback
  const LoadingComponent = getMatchingBoundary(pattern, loadings, 'loading');
  if (LoadingComponent) {
    // Middleware data can hold values the browser can't receive, so only a server component gets it.
    const loadingFallback = h(
      LoadingComponent,
      LoadingComponent.$$typeof === Symbol.for('react.client.reference')
        ? routeProps
        : { ...routeProps, middleware: routeMiddleware },
    );
    pageContent = h(React.Suspense, { fallback: loadingFallback }, pageContent);
  }
  
  // Route-level error boundary (Next.js error.tsx): catches render errors in this segment
  const ErrorComponent = getMatchingBoundary(pattern, errors, 'error');
  if (ErrorComponent) {
    pageContent = h(RouteErrorBoundary, {
      Fallback: ErrorComponent,
      fallbackProps: routeProps,
      children: pageContent,
    });
  }
  
  // A native-tier screen reads only the page (RFC 0004): mark it, for the server's own render of
  // the tree only (the handler strips this header from every other request).
  if (request.headers.get('x-farm-native-tree') === '1') {
    pageContent = h('div', { id: '__farm_page__', 'data-farm-segment': 'page' }, pageContent);
  }

  // Render layouts inside out so every ancestor wraps its descendants.
  let layoutContent = keyFarmSegment(pattern, pageContent);
  for (let index = LayoutModules.length - 1; index >= 0; index--) {
    const Layout = LayoutModules[index].default;
    const layoutProps = { params: pageProps.params, children: layoutContent };
    if (Layout.constructor.name === 'AsyncFunction') {
      layoutContent = await Layout(layoutProps);${
        setsDocumentProps
          ? `
      if (index === 0 && farmDocumentLayoutModules.has(LayoutModules[0])) {
        layoutContent = withFarmDocumentProps(layoutContent);
      }`
          : ""
      }
    } else {
      layoutContent = ${
        setsDocumentProps
          ? `index === 0 &&
        farmDocumentLayoutModules.has(LayoutModules[0]) &&
        Layout.$$typeof !== Symbol.for('react.client.reference')
        ? h(FarmDocument, { Layout, layoutProps })
        : `
          : ""
      }h(Layout, layoutProps);
    }
    layoutContent = keyFarmLayout(LayoutModules[index], index, layoutContent);
  }
  
  // A root layout that renders <html> owns the document, as in Next.js: the head elements below
  // are hoisted into its <head> by React, and the browser hydrates the whole document.
  const ownsDocument =
    LayoutModules.length > 0 && farmDocumentLayoutModules.has(LayoutModules[0]);
  // Otherwise a single wrapper, so #root has exactly one child (avoids a duplicate block in the DOM).
  const rootInner = ownsDocument
    ? h(
        React.Fragment,
        null,
        h('meta', { charSet: 'utf-8' }),
        farmGlobalStyles,
        layoutContent,
      )
    : h('div', { 'data-farm-root': 'true' }, layoutContent);
  ${
    i18n
      ? `// The request's locale, as core's renderers serialize it for hydration: client components
  // (Link, useLocale(), useTranslations()) read it in the browser as they did during SSR.
  const farmI18nSnapshot = getFarmI18nClientSnapshot() ?? null;
  `
      : ""
  }// Build the full page. root = full document (for SSR). rootContent = what the browser hydrates.
  const payload = {
    ownsDocument,
    root: ownsDocument ? rootInner : h('html', ${i18n ? "farmI18nSnapshot && { lang: farmI18nSnapshot.locale, dir: farmI18nSnapshot.direction }" : "null"},
        h('head', null,
          h('meta', { charSet: 'utf-8' }),
          renderedHead.hasFavicon ? null : h('link', { rel: 'icon', href: ${fallbackIcon} }),
          farmGlobalStyles,
        ),
      h('body', null,
        h('div', { id: 'root' }, rootInner)
      )
    ),
    rootContent: rootInner,
    // Behind a rewrite, not the URL the address bar shows (rememberFarmRenderedUrl).
    url: url.pathname + url.search,
    metadataHead,
    metadata: { title: metadataTitle },
${i18n ? "    i18n: farmI18nSnapshot,\n" : ""}`;

  // Include action results in payload if actions are enabled
  if (ctx.actionsEnabled) {
    code += `    returnValue,
    formState,
`;
  }

  code += `  };

  // Check if this is a client-side navigation request
  // Client sends Accept: text/x-component header for RSC requests
  const acceptHeader = request.headers.get('accept') || '';
  ${
    sharedPageCache
      ? `const farmPageCacheControl = getFarmPageCacheControl(
    request,
    matched,
    farmReadsBeforeRender,
    middlewareResult.data,
    middlewareContext,
  );
  `
      : ""
  }
  if (renderToReadableStream) {
    // Full RSC mode with streaming
    debug('Using RSC streaming mode');
    
    ${clientModulesInit}const rscStream = renderToReadableStream(payload, { onError: ${
      ctx.development === true
        ? "(error) => (farmRenderErrors.push(error), farmRscOnError(error))"
        : "farmRscOnError"
    }${ctx.actionsEnabled ? ", temporaryReferences" : ""} }${clientModulesHook});
    
    if (acceptHeader.includes('text/x-component')) {
      debug('Returning RSC stream for client navigation');
      // Merge middleware headers with response headers
      const responseHeaders = new Headers(middlewareHeaders);
      responseHeaders.set('content-type', 'text/x-component');
      applyActionResponseHeaders(responseHeaders, request${pageCacheArg});
      return new Response(rscStream, { headers: responseHeaders });
    }

    // For initial page load, delegate to SSR to produce HTML
    let ssr;
    if (typeof import.meta.viteRsc?.loadModule === 'function') {
      debug('Delegating to SSR for initial HTML render');
      ssr = await import.meta.viteRsc.loadModule('ssr', 'index');
    } else if (typeof globalThis.__VITE_RSC_LOAD_SSR__ === 'function') {
      // Production serverless (e.g. Vercel): wrapper sets this before loading the handler
      debug('Delegating to SSR (runtime loader)');
      ssr = await globalThis.__VITE_RSC_LOAD_SSR__();
    }
    if (ssr) {
      // Pass payload so SSR can stream the tree (Suspense fallback first, then content)
      const html = await ssr.renderHTML({ payload, rscStream${clientModulesOption} }${
        ctx.actionsEnabled || theme
          ? `, { ${[...(ctx.actionsEnabled ? ["formState"] : []), ...(theme ? [themeOption] : [])].join(", ")} }`
          : ""
      });
      // Merge middleware headers with response headers
      const responseHeaders = new Headers(middlewareHeaders);
      responseHeaders.set('content-type', 'text/html');
      applyActionResponseHeaders(responseHeaders, request${pageCacheArg});
      return new Response(html, { headers: responseHeaders });
    }
  }
  
  // Fallback only when renderToReadableStream is not available (should not happen in RSC build)
  debug('Using fallback SSR mode (react-dom/server)');
  const pageWithScript = h('html', null,
    h('head', null,
      h('meta', { charSet: 'utf-8' }),
      h('meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }),
      h('link', { rel: 'icon', href: ${fallbackIcon} }),
      metadataTitle ? h('title', null, metadataTitle) : null,
      typeof metadata.description === 'string' ? h('meta', { name: 'description', content: metadata.description }) : null,
      h('link', { rel: 'stylesheet', href: globalsCssPath, as: 'style', precedence: 'default' }),
      h('script', { type: 'module', src: '/@vite/client' })
    ),
    h('body', null,
      h('div', { id: 'root' }, layoutContent)
    )
  );
  const renderToString = (await import('react-dom/server')).renderToString;
  const html = '<!DOCTYPE html>' + renderToString(pageWithScript);
  // Merge middleware headers with response headers
  const responseHeaders = new Headers(middlewareHeaders);
  responseHeaders.set('content-type', 'text/html');
  applyActionResponseHeaders(responseHeaders, request${pageCacheArg});
  return new Response(html, { headers: responseHeaders });
      })
    )
  );
  } catch (err) {
    ${
      isolateRouteModules
        ? `// A file that failed to load: show the dev error page, not error.tsx.
    if ([...farmRouteLoadErrors.values()].includes(err)) throw err;
    `
        : ""
    }const redirect = getFarmRedirectError(err);
    ${
      ctx.actionsEnabled
        ? `// The page cannot come with the answer: what the function changed may have removed it, or may
    // send the visitor elsewhere. The function has run all the same, and the browser loads the page.
    if (answerActionCall && !request.signal.aborted) {
      if (!redirect && !isFarmNotFoundError(err)) console.error('[RSC] Handler error:', err);
      return answerActionCall();
    }
    `
        : ""
    }${ctx.actionsEnabled ? "// A 307 or 308 would have the browser post the form, and run its function, again at the target.\n    " : ""}if (redirect) return new Response(null, { status: ${ctx.actionsEnabled ? "formActionRan ? 303 : " : ""}redirect.status, headers: { location: ${i18n ? "localizeFarmRedirectUrl(redirect.url)" : "redirect.url"}, 'cache-control': 'no-store' } });
    if (isFarmNotFoundError(err)) {
      const notFoundPage = await _runWithCurrentRequest(request, () =>
        _runWithMiddlewareData(errorData, () =>
          _runWithMiddlewareContext(errorContext, () => renderFarmNotFoundPage(request))
        )
      );
      if (notFoundPage) return applyProductionMiddlewareHeaders(notFoundPage, errorHeaders);
      return new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } });
    }
    // Middleware failed an API request: its client gets the JSON a throwing API route answers.
    if (isInitialApiRequest) {
      console.error('[API Error] ' + url.pathname + ':', err);
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' };
      return new Response(JSON.stringify({ error: 'Internal Server Error' }), { status: 500, headers });
    }${
      ctx.development === true
        ? `
    // A server component's error arrives as React's copy, whose stack Vite's source maps moved to
    // other lines: use the error that was thrown.
    err = farmRenderErrors.find((error) => error?.message === err?.message) ?? err;
    // Without an error.tsx, the dev server logs the error and shows it on its error page.
    if (request.method !== 'POST' && !getMatchingBoundary(matchedPage?.pattern, errors, 'error')) {
      throw err;
    }`
        : ""
    }
    console.error('[RSC] Handler error:', err);
    if (request.method === 'POST') {
      if (request.signal.aborted) {
        return new Response(null, { status: 499, headers: { 'Cache-Control': 'no-store' } });
      }
      ${ctx.actionsEnabled ? "// After a form's function, it is the page that failed, and it gets its error page.\n      if (!formActionRan) " : ""}return new Response('Server function failed', {
        status: 500,
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    const errorPage = await renderFarmNearestErrorPage(request, { matchedPage, err, errorData, errorContext, errorHeaders });
    if (errorPage) return errorPage;
${
  ctx.development === true
    ? "    throw err;"
    : `    // A browser gets the page core's servers answer; any other client keeps the JSON.
    if ((request.headers.get('accept') || '').includes('text/html')) {
      const headers = new Headers(errorHeaders);
      headers.set('cache-control', 'private, no-store');
      headers.set('content-type', 'text/html; charset=utf-8');
      headers.set('x-content-type-options', 'nosniff');
      applyActionResponseHeaders(headers, request);
${theme ? "      const themeDocument = getFarmThemeDocument(request);\n" : ""}      return new Response(
        '<!DOCTYPE html><html lang="en"${theme ? "' + themeDocument.attributes + '" : ""}><head><meta charset="utf-8">' +
          '<meta name="viewport" content="width=device-width, initial-scale=1">' +
          '<link rel="icon" href=${fallbackIcon}><title>500 - Internal Server Error</title>${theme ? "' + themeDocument.head + '" : ""}${ERROR_PAGE_BACK_SCRIPT}</head><body>' +
          createDefaultErrorMarkup({ statusCode: 500, method: request.method, requestPath: url.pathname }) +
          '</body></html>',
        { status: 500, headers },
      );
    }
    const message = 'Internal Server Error';
    return new Response(JSON.stringify({ error: true, url: request.url, status: 500, message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
    });`
}
  }
}

// Farm.js's not-found page, for an app without not-found.tsx, as core's servers render it.
const farmBuiltInNotFoundModule = {
  default: () => {
    const h = React.createElement;
    return h(React.Fragment, null,
      h('style', null, DEFAULT_NOT_FOUND_STYLES),
      h('main', {
        className: 'farm-default-not-found',
        'aria-labelledby': 'farm-default-not-found-title',
        'aria-describedby': 'farm-default-not-found-description',
      },
        h('div', { className: 'farm-default-not-found__content' },
          h('h1', { id: 'farm-default-not-found-title', className: 'farm-default-not-found__code' }, '404'),
          h('p', { id: 'farm-default-not-found-description', className: 'farm-default-not-found__description' }, 'Not found'),
          h('a', { className: 'farm-default-not-found__home', href: ${hasBasePath ? `applyFarmBasePath('/', ${JSON.stringify(ctx.basePath)})` : "'/'"} }, 'GO HOME'),
        ),
      ),
    );
  },
};

/**
 * A page Farm.js renders in place of the route's, inside these layouts (root first), as the
 * payload's document and what the browser hydrates of it.
 */
function createFarmStandInDocument(key, content, layoutModules, { params, head }) {
  const h = React.createElement;
  content = keyFarmSegment(key, content);
  // A root layout that renders <html> owns the document, as on a page.
  const ownsDocument = layoutModules.length > 0 && farmDocumentLayoutModules.has(layoutModules[0]);
  for (let index = layoutModules.length - 1; index >= 0; index--) {
    const Layout = layoutModules[index].default;
    const layoutProps = { params, children: content };
    content = ${
      setsDocumentProps
        ? `index === 0 && ownsDocument && Layout.$$typeof !== Symbol.for('react.client.reference')
      ? h(FarmDocument, { Layout, layoutProps })
      : `
        : ""
    }h(Layout, layoutProps);
    content = keyFarmLayout(layoutModules[index], index, content);
  }
  const rootInner = ownsDocument
    ? h(React.Fragment, null, h('meta', { charSet: 'utf-8' }), farmGlobalStyles, content)
    : h('div', { 'data-farm-root': 'true' }, content);
  ${i18n ? "const farmI18nSnapshot = getFarmI18nClientSnapshot() ?? null;\n  " : ""}return {
    ownsDocument,
    root: ownsDocument ? rootInner : h('html', ${i18n ? "farmI18nSnapshot && { lang: farmI18nSnapshot.locale, dir: farmI18nSnapshot.direction }" : "null"},
      h('head', null,
        h('meta', { charSet: 'utf-8' }),
        head.hasFavicon ? null : h('link', { rel: 'icon', href: ${fallbackIcon} }),
        farmGlobalStyles,
      ),
      h('body', null, h('div', { id: 'root' }, rootInner)),
    ),
    rootContent: rootInner,${standsIn}${i18n ? "\n    i18n: farmI18nSnapshot," : ""}
  };
}

/**
 * The page's error.tsx, inside its layouts. One of them can be what failed: an error.tsx further up
 * renders then, and without one the nearest, outside every layout. Null when none can render.
 */
async function renderFarmNearestErrorPage(request, { matchedPage, err, errorData, errorContext, errorHeaders }) {
  const boundaries = getErrorBoundaries(matchedPage?.pattern);
  if (boundaries[0]?.layoutModules.length > 0) boundaries.push({ ...boundaries[0], layoutModules: [] });
  for (const boundary of boundaries) {
    try {
      return await _runWithCurrentRequest(request, () =>
        _runWithMiddlewareData(errorData, () =>
          _runWithMiddlewareContext(errorContext, () =>
            renderFarmErrorPage(request, { ...boundary, err, errorData, errorHeaders, params: matchedPage?.params ?? {} })
          )
        )
      );
    } catch (fallbackError) {
      console.error('[RSC] Error boundary render failed:', fallbackError);
    }
  }
  return null;
}

/**
 * error.tsx for a page that failed, with status 500, inside these layouts. Throws when it, or one of
 * the layouts, cannot render.
 */
async function renderFarmErrorPage(request, { ErrorComponent, layoutModules, err, errorData, errorHeaders, params }) {
  const h = React.createElement;
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\\/$/, '') || '/';
  const errSearchParams = searchParamsToObject(url.searchParams);
  const fallbackProps = {
    params,
    path: pathname,
    search: errSearchParams,
    searchParams: errSearchParams,
    middleware: errorData.size > 0 ? { data: errorData } : undefined,
    middlewareData: Object.fromEntries(errorData),
  };
  // Preserve the original failure in logs, not production payloads.
  const message = ${ctx.development === true ? "true" : "false"} && err instanceof Error
    ? err.message : 'Internal Server Error';
  const isClientBoundary = ErrorComponent.$$typeof === Symbol.for('react.client.reference');
  const errorElement = isClientBoundary
    ? h(ServerErrorFallback, { Fallback: ErrorComponent, message, fallbackProps })
    : h(ErrorComponent, { ...fallbackProps, error: new Error(message), reset: () => {} });
  const head = renderMetadataHead({ title: 'Error' }, { pathname });
  const payload = {
    ...createFarmStandInDocument('error', errorElement, layoutModules, { params, head }),
    metadataHead: '<title>' + head.title + '</title>' + head.viewport + head.tags,
    metadata: { title: 'Error' },
  };
  let failure;
  ${clientModulesInit}const rscStream = renderToReadableStream(payload, {
    onError(error) {
      failure ??= { error };
      return farmRscOnError(error);
    },
  }${clientModulesHook});
  const headers = new Headers(errorHeaders);
  headers.set('cache-control', 'private, no-store');
  headers.set('x-content-type-options', 'nosniff');
  applyActionResponseHeaders(headers, request);
  if ((request.headers.get('accept') || '').includes('text/x-component')) {
    // Read whole: a layout that fails is only known once it has rendered.
    const body = await new Response(rscStream).arrayBuffer();
    if (failure) throw failure.error;
    headers.set('content-type', 'text/x-component');
    return new Response(body, { status: 500, headers });
  }
  let ssr;
  if (typeof import.meta.viteRsc?.loadModule === 'function') {
    ssr = await import.meta.viteRsc.loadModule('ssr', 'index');
  } else if (typeof globalThis.__VITE_RSC_LOAD_SSR__ === 'function') {
    ssr = await globalThis.__VITE_RSC_LOAD_SSR__();
  }
  if (!ssr) {
    void rscStream.cancel().catch(() => {});
    throw new Error('SSR environment unavailable');
  }
  const html = await ssr.renderHTML({ payload, rscStream${clientModulesOption} }${theme ? `, { ${themeOption} }` : ""});
  headers.set('content-type', 'text/html; charset=utf-8');
  return new Response(html, { status: 500, headers });
}

/**
 * The not-found page for a URL no route answers and for notFound(): the app's root not-found file,
 * or Farm.js's page, inside the root layout, titled as core's servers title it, with status 404. A
 * client navigation gets it as a payload, which the browser renders in place, as it renders any
 * page. Null for a client that shows no page (an image, a script, a plain fetch()) when the app has
 * no not-found file, so the caller answers its plain 404.
 *
 * { late: true } answers the browser's request for the not-found page after the page it shows
 * called notFound() once its shell streamed, when the status was already 200. That payload marks the
 * document noindex, as core's late not-found recovery does.
 */
async function renderFarmNotFoundPage(request, { late = false } = {}) {
  const accept = request.headers.get('accept') || '';
  const asPayload = late || accept.includes('text/x-component');
  const notFoundModule =
    getRouteModules('/page.tsx', notFounds, 'not-found')[0] ??
    (asPayload || accept.includes('text/html') ? farmBuiltInNotFoundModule : undefined);
  if (!notFoundModule) return null;
  try {
    const pathname = new URL(request.url).pathname;
    const layoutModule = getLayoutModules('/page.tsx')[0] ?? null;
    const notFoundMetadata = await resolveFarmNotFoundMetadata([layoutModule], notFoundModule);
    const notFoundHead = renderMetadataHead(notFoundMetadata, { pathname });
    const payload = {
      ...createFarmStandInDocument(
        'not-found',
        React.createElement(notFoundModule.default, { pathname }),
        layoutModule ? [layoutModule] : [],
        { params: {}, head: notFoundHead },
      ),
      metadataHead:
        '<title>' + notFoundHead.title + '</title>' + notFoundHead.viewport + notFoundHead.tags +
        (late ? '<meta name="robots" content="noindex">' : ''),
      metadata: { title: resolveMetadataTitle(notFoundMetadata.title) },
    };
    ${clientModulesInit}const rscStream = renderToReadableStream(payload, { onError: farmRscOnError }${clientModulesHook});
    if (asPayload) {
      return new Response(rscStream, {
        status: 404,
        headers: { 'content-type': 'text/x-component', 'cache-control': 'no-store' },
      });
    }
    let ssr;
    if (typeof import.meta.viteRsc?.loadModule === 'function') {
      ssr = await import.meta.viteRsc.loadModule('ssr', 'index');
    } else if (typeof globalThis.__VITE_RSC_LOAD_SSR__ === 'function') {
      ssr = await globalThis.__VITE_RSC_LOAD_SSR__();
    }
    if (!ssr) {
      void rscStream.cancel().catch(() => {});
      return null;
    }
    const html = await ssr.renderHTML({ payload, rscStream${clientModulesOption} }${theme ? `, { ${themeOption} }` : ""});
    return new Response(html, {
      status: 404,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    });
  } catch (error) {
    console.error('[RSC] The not-found page failed to render:', error);
    return null;
  }
}

${
  buildsLlmsTxt
    ? `/**
 * agent.llmsTxt, built the same way as core's production server: /llms.txt
 * lists the app's static pages and links to their Markdown mirrors, and
 * /llms-full.txt inlines each mirror.
 */
function createFarmLlmsTxtContext(request, context, full) {
  const origin = getFarmAgentOrigin(request);
  // Each page links to its public URL below the basePath ('/console/index.md' for the home page),
  // and include and exclude match its route path, as in core's servers.
  const pages = collectFarmLlmsTxtPages(
    getFarmAgentListedPages().map(({ pattern, module }) => ({
      pattern,
      metadata: module && module.metadata,
    })),
    {
      origin,
      basePath: ${JSON.stringify(ctx.basePath)},
      markdown: farmMarkdownConfig,
      include: farmLlmsTxtConfig.include,
      exclude: farmLlmsTxtConfig.exclude,${ctx.trailingSlash ? "\n      // A page without a mirror is linked at the URL it answers at ('/console/about/').\n      trailingSlash: true," : ""}
      // With i18n, in the default locale's URL ('/en/about.md' under routing "prefix-always").
      i18n: farmRouteI18n,
    },
  );
  const rootLayout = getRouteModules('/page.tsx', layouts, 'layout')[0];
  return {
    origin,
    pages,
    defaults: createFarmDefaultLlmsTxt({
      origin,
      pages,
      config: farmLlmsTxtConfig,
      rootMetadata: rootLayout && rootLayout.metadata,
    }),
    // Pages are read in-process through the full handler as an anonymous
    // visitor: a fresh request, so the caller's cookies never shape the file,
    // and a neutral client address, so an IP allowlist never admits the read.
    // The body is shared across callers. HEAD reads nothing.
    markdown: full && request.method.toUpperCase() !== 'HEAD'
      ? createFarmLlmsMarkdownReader((page) =>
          handler(page, {
            waitUntil: context && context.waitUntil,
            clientAddress: FARM_MARKDOWN_ANONYMOUS_CLIENT_ADDRESS,
            readPrerenderedPage: context && context.readPrerenderedPage,
          }),
          origin,
        )
      : async () => null,
  };
}

async function handleFarmLlmsTxtRequest(request, context) {
  const { origin, pathname } = new URL(request.url);
  // Served at the path routes see, as core serves it: /console/llms.txt under basePath "/console".
  const routePathname = getFarmRoutePathname(pathname.replace(/\\/+$/, '') || '/');
  const kind = routePathname === '/llms.txt'
    ? 'llms'
    : farmLlmsTxtConfig.full && routePathname === '/llms-full.txt' ? 'llms-full' : null;
  if (!kind) return null;
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const llmsContext = createFarmLlmsTxtContext(request, context, kind === 'llms-full');
  // A page that times out is left out, and that response is neither reused nor cached.
  let complete = true;
  const renderFull = (shared) =>
    renderFarmLlmsFullTxt(llmsContext.defaults, {
      origin: llmsContext.origin,
      readMarkdown: llmsContext.markdown,
      onIncomplete: () => {
        complete = false;
        if (shared) shared.incomplete();
      },
    });
  // HEAD reads no pages, so it neither waits for nor fills the shared render.
  const body = kind === 'llms'
    ? llmsContext.defaults
    : method === 'HEAD'
      ? await renderFull()
      : await farmLlmsFullRenderer(origin, renderFull, (settled) => {
          complete = settled;
        });
  const response = createFarmMetadataRouteResponse(
    kind,
    body,
    { revalidate: complete ? farmLlmsTxtConfig.revalidate : 0 },
    { method, request },
  );
  if (!complete) response.headers.set('cache-control', 'no-store');
  return response;
}

`
    : ""
}${
    listsAgentPages
      ? `/**
 * The static pages the generated agent files list, as core's servers pick them: each at its route
 * path, below the basePath and locale, leaving out a page a path-specific guard (a non-root
 * middleware.ts, a config middleware matcher naming the path) or a route guard covers, and one
 * that renders noindex through its own robots or, without one, its nearest layout's.
 */
function getFarmAgentListedPages() {
  const guard = {
    config: { middleware: farmConfigMiddleware },
    // With its module, so a root middleware.ts's own config.matcher names the pages it guards.
    middlewareRoutes: Object.keys(middlewares)
      .map((filePath) => ({ path: middlewarePathToRoute(filePath), module: middlewares[filePath] }))
      .filter((route) => route.path !== null),
  };
  const listed = new Map();
  for (const { filePath, module, segments } of pageRoutes) {
    // Dynamic routes have no single URL.
    if (segments.some((part) => part.isDynamic)) continue;
    const filePattern = '/' + segments.map((part) => part.segment).join('/');
    ${
      routesBelowPrefix
        ? `// A page nested under app/<basePath>/ answers at the path without it, and wins there, as
    // matchRoute() selects it.
    const routePathname = getFarmRoutePathname(filePattern);
    const nested = routePathname !== filePattern &&
      farmPageSpellsRoutePrefix(segments, filePattern, routePathname);
    const pattern = nested ? routePathname : filePattern;
    const current = listed.get(pattern);
    if (current && (current.nested || !nested)) continue;`
        : `const pattern = filePattern;
    const nested = false;
    if (listed.has(pattern)) continue;`
    }
    listed.set(pattern, { filePath, filePattern, pattern, module, nested });
  }
  // Middleware runs for both the path as received and the route path, so either may guard it.
  return [...listed.values()].filter(({ filePath, filePattern, pattern, module }) =>
    !farmPathGuardCoversPage(guard, filePattern) &&
    !farmPathGuardCoversPage(guard, pattern) &&
    !(module && module.__farmRouteGuard) &&
    !isFarmPageNoIndex(
      module && module.metadata,
      getRouteModules(filePath, layouts, 'layout').map((layout) => layout.metadata),
    ),
  );
}

${
  ctx.sitemap?.enabled
    ? `/**
 * agent.sitemap, built the same way as core's servers build it: the pages llms.txt lists, each at
 * its URL below the basePath, on the root layout's metadataBase or the request's origin.
 */
function createFarmAgentSitemapResponse(request) {
  const rootLayout = getRouteModules('/page.tsx', layouts, 'layout')[0];
  return createFarmMetadataRouteResponse(
    'sitemap',
    createFarmDefaultSitemap(
      getFarmAgentListedPages().map(({ filePath, pattern, module }) => ({
        pattern,
        module,
        lastModified: farmPageLastModified[filePath],
      })),
      {
        origin: new URL(request.url).origin,
        config: farmAgentSitemapConfig,
        metadataBase: rootLayout && rootLayout.metadata ? rootLayout.metadata.metadataBase : undefined,
        basePath: ${JSON.stringify(ctx.basePath)},${ctx.trailingSlash ? "\n        // Each page at the URL it answers at: '/console/about/'.\n        trailingSlash: true," : ""}
        i18n: farmRouteI18n,
      },
    ),
    {},
    { method: request.method },
  );
}

`
    : ""
}// Agent files link to the root layout's metadataBase when it is an absolute URL, else to the
// request's origin, as in core's servers.
function getFarmAgentOrigin(request) {
  const rootLayout = getRouteModules('/page.tsx', layouts, 'layout')[0];
  return resolveFarmAgentOrigin(
    rootLayout && rootLayout.metadata ? rootLayout.metadata.metadataBase : undefined,
    new URL(request.url).origin,
  );
}

`
      : ""
  }${
    servesAgentRobots
      ? `/**
 * agent.crawlers, built the same way as core's servers build it: rules for AI search and training
 * crawlers, and a Sitemap line for the app's sitemap.xml below the basePath when the root layout
 * has a metadataBase (the request's host is not trusted in a file crawlers and CDNs cache).
 */
function createFarmAgentRobotsResponse(request) {
  const rootLayout = getRouteModules('/page.tsx', layouts, 'layout')[0];
  return createFarmMetadataRouteResponse(
    'robots',
    createFarmAgentRobots({
      crawlers: farmAgentCrawlers,
      sitemapPath: ${
        ctx.sitemap?.enabled
          ? "'/sitemap.xml'"
          : servesAppMetadataRoutes
            ? "farmAppMetadataRoutes.some((route) => route.kind === 'sitemap' && route.segments.length === 0)\n        ? '/sitemap.xml'\n        : undefined"
            : "undefined"
      },
      metadataBase: rootLayout && rootLayout.metadata ? rootLayout.metadata.metadataBase : undefined,
      basePath: ${JSON.stringify(ctx.basePath)},
    }),
    {},
    { method: request.method },
  );
}

`
      : ""
  }${
    servesAppMetadataRoutes
      ? `const FARM_APP_METADATA_OUTPUTS = {
  sitemap: 'sitemap.xml',
  robots: 'robots.txt',
  manifest: 'manifest.webmanifest',
  llms: 'llms.txt',
  'llms-full': 'llms-full.txt',
};

// The app's metadata route files, most specific first, as core's router ranks them.
const farmAppMetadataRoutes = Object.entries(
  mergeRouteModules([${routeRoots
    .map(
      (root, index) => `{ base: ${JSON.stringify(root.base)}, modules: appMetadataRoutes${index} }`,
    )
    .join(", ")}]),
)
  .map(([filePath, module]) => {
    const fileName = filePath.slice(filePath.lastIndexOf('/') + 1);
    const kind = fileName.slice(0, fileName.lastIndexOf('.'));
    return {
      filePath,
      module,
      kind,
      outputName: FARM_APP_METADATA_OUTPUTS[kind],
      segments: parseRoutePath(filePath).segments,
      specificity: getRoutePatternSpecificity(filePath.slice(0, filePath.lastIndexOf('/')) || '/'),
    };
  })
  .sort((left, right) => compareRouteSpecificity(left.specificity, right.specificity));

/**
 * A sitemap.ts, robots.ts, manifest.ts, llms.ts or llms-full.ts route file, served as core
 * serves it: at '<segment>/<file>' on the route path (below the basePath and locale), from its
 * default export, a value or a function given the request, params, search params and the
 * segment's path. llms.ts and llms-full.ts also receive the pages and defaults the generated llms.txt would use, and
 * llms-full.ts the Markdown reader; an llms-full.ts object inlines each page's Markdown.
 */
async function handleFarmAppMetadataRoute(request, context) {
  const url = new URL(request.url);
  const matched = matchFarmAppMetadataRoute(
    getFarmRoutePathname(url.pathname.replace(/\\/+$/, '') || '/'),
  );
  if (matched) {
    const { route, routePath, match } = matched;
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    try {
      const routeModule = route.module;
      if (!routeModule || routeModule.default === undefined) {
        throw new Error('Metadata route module does not export a default value or handler');
      }
      const full = route.kind === 'llms-full';
      const llms = route.kind === 'llms' || full
        ? createFarmLlmsTxtContext(request, context, full)
        : undefined;
      const value = typeof routeModule.default === 'function'
        ? await routeModule.default({
            request,
            params: match.params,
            searchParams: url.searchParams,
            path: routePath,
            ...(llms ? { pages: llms.pages, defaults: llms.defaults } : {}),
            ...(full ? { markdown: llms.markdown } : {}),
          })
        : routeModule.default;
      const body = full && !(value instanceof Response)
        ? await renderFarmLlmsFullTxt(value, { origin: llms.origin, readMarkdown: llms.markdown })
        : value;
      return createFarmMetadataRouteResponse(route.kind, body, routeModule, { method, request });
    } catch (error) {
      console.error('[Farm.js] Metadata route ' + route.filePath + ' failed:', error);
      return new Response('Internal Server Error', {
        status: 500,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  }
  return null;
}

/** The route file that answers a route path ('<segment>/<file>'), most specific first, or null. */
function matchFarmAppMetadataRoute(pathname) {
  for (const route of farmAppMetadataRoutes) {
    const suffix = '/' + route.outputName;
    if (pathname !== suffix && !pathname.endsWith(suffix)) continue;
    const routePath = pathname.slice(0, -suffix.length) || '/';
    const match = matchFarmPageRoute(routePath, route.segments);
    if (match.matches) return { route, routePath, match };
  }
  return null;
}

`
      : ""
  }${
    servesMetadataImages
      ? `const FARM_METADATA_IMAGE_KINDS = { 'opengraph-image': 'opengraph', 'twitter-image': 'twitter' };

/** A metadata image route from its file path ('/products/[id]/opengraph-image.png'). */
function createFarmMetadataImageRoute(filePath, image) {
  const directory = filePath.slice(0, filePath.lastIndexOf('/'));
  const baseName = filePath.slice(directory.length + 1);
  const fileName = baseName.slice(0, baseName.indexOf('.'));
  return {
    ...image,
    filePath,
    kind: FARM_METADATA_IMAGE_KINDS[fileName],
    fileName,
    segments: parseRoutePath(filePath).segments,
    specificity: getRoutePatternSpecificity(directory || '/'),
  };
}

// The app's opengraph-image and twitter-image files, most specific first: generated modules and
// static images, whose dimensions, alt text and hash were read as core's router reads them.
const farmMetadataImages = [${
          generatedMetadataImages
            ? `
  ...Object.entries(mergeRouteModules([${routeRoots
    .map(
      (root, index) =>
        `{ base: ${JSON.stringify(root.base)}, modules: metadataImageModules${index} }`,
    )
    .join(
      ", ",
    )}])).map(([filePath, module]) => createFarmMetadataImageRoute(filePath, { sourceType: 'module', module })),`
            : ""
        }${
          staticMetadataImages
            ? `
  ...Object.entries(mergeRouteModules([${routeRoots
    .map(
      (root, index) =>
        `{ base: ${JSON.stringify(root.base)}, modules: metadataImageFiles${index} }`,
    )
    .join(
      ", ",
    )}])).map(([filePath, file]) => createFarmMetadataImageRoute(filePath, { sourceType: 'static', staticInfo: file.info, data: file.data })),`
            : ""
        }
].sort((left, right) => compareRouteSpecificity(left.specificity, right.specificity));

/**
 * An opengraph-image or twitter-image request, served as core serves it: at '<segment>/<file>' on
 * the route path (below the basePath and locale), GET and HEAD only. A static image answers with
 * its bytes, an ETag, and immutable caching when the URL names its hash (the head's
 * '?v=<hash>'); a generated module renders through core's metadata image response, given the
 * segment's params, search params and path.
 */
async function handleFarmMetadataImageRequest(request) {
  const url = new URL(request.url);
  const matched = matchFarmMetadataImageRequest(
    getFarmRoutePathname(url.pathname.replace(/\\/+$/, '') || '/'),
  );
  if (matched) {
    const { image, match, pagePath } = matched;
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    if (image.sourceType === 'static') {
      const etag = '"' + image.staticInfo.hash + '"';
      const headers = new Headers({
        'Content-Type': image.staticInfo.contentType,
        'Content-Length': String(image.staticInfo.byteLength),
        'Cache-Control': url.searchParams.get('v') === image.staticInfo.hash
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=0, must-revalidate',
        ETag: etag,
        'X-Content-Type-Options': 'nosniff',
      });
      if (matchesFarmIfNoneMatch(request.headers.get('if-none-match'), etag)) {
        return new Response(null, { status: 304, headers });
      }
      if (!image.bytes) image.bytes = Uint8Array.from(atob(image.data), (char) => char.charCodeAt(0));
      return new Response(method === 'HEAD' ? null : image.bytes, { status: 200, headers });
    }
    ${
      generatedMetadataImages
        ? `try {
      const imageModule = image.module;
      if (!imageModule || !imageModule.default) {
        throw new Error('Metadata image module does not export a default component or handler');
      }
      const value = typeof imageModule.default === 'function'
        ? await imageModule.default({
            params: match.params,
            searchParams: createFarmSearchParams(searchParamsToObject(url.searchParams)),
            path: pagePath,
          })
        : imageModule.default;
      return await createFarmMetadataImageResponse(value, imageModule, {
        method,
        ifNoneMatch: request.headers.get('if-none-match'),
      });
    } catch (error) {
      console.error('[Farm.js] Metadata image ' + image.filePath + ' failed:', error);
      return new Response('Internal Server Error', {
        status: 500,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }`
        : ""
    }
  }
  return null;
}

/** The image that answers a route path ('<segment>/opengraph-image'), most specific first, or null. */
function matchFarmMetadataImageRequest(pathname) {
  const fileName = ['opengraph-image', 'twitter-image'].find(
    (candidate) => pathname === '/' + candidate || pathname.endsWith('/' + candidate),
  );
  if (!fileName) return null;
  const pagePath = pathname.slice(0, -fileName.length - 1) || '/';
  for (const image of farmMetadataImages) {
    if (image.fileName !== fileName) continue;
    const match = matchFarmPageRoute(pagePath, image.segments);
    if (match.matches) return { image, match, pagePath };
  }
  return null;
}

`
      : ""
  }${
    servesAppMetadataRoutes || servesMetadataImages
      ? `/**
 * The nearest file of a kind for a route path, as core's servers pick it for the head: the deepest
 * segment whose path prefixes the route path, with that prefix's params.
 */
function findFarmNearestMetadataFile(files, routePathname) {
  const segments = routePathname.split('/').filter(Boolean);
  let nearest = null;
  for (const file of files) {
    const depth = file.segments.length;
    if (depth > segments.length) continue;
    const routePath = depth === 0 ? '/' : '/' + segments.slice(0, depth).join('/');
    if (!matchFarmPageRoute(routePath, file.segments).matches) continue;
    if (!nearest || depth > nearest.file.segments.length) nearest = { file, routePath };
  }
  return nearest;
}

/** A metadata file's URL in the head: below its segment, in the request's locale and basePath. */
function farmMetadataFileHref(routePath, file) {
  const href = (routePath === '/' ? '' : routePath) + '/' + file;${
    i18n
      ? `
  const snapshot = getFarmI18nClientSnapshot();
  const localized = snapshot ? localizeFarmHref(href, snapshot.locale, snapshot) : href;`
      : `
  const localized = href;`
  }
  return ${hasBasePath ? `applyFarmBasePath(localized, ${JSON.stringify(ctx.basePath)})` : "localized"};
}

/**
 * The route's metadata with the nearest manifest.ts as its manifest and the nearest
 * opengraph-image and twitter-image as Open Graph and Twitter images, unless the metadata sets
 * them, as core's servers add them.
 */
function addFarmMetadataFileReferences(metadata, pathname) {
  const routePathname = getFarmRoutePathname(pathname.replace(/\\/+$/, '') || '/');${
    servesAppMetadataRoutes
      ? `
  if (!metadata.manifest) {
    const manifest = findFarmNearestMetadataFile(
      farmAppMetadataRoutes.filter((route) => route.kind === 'manifest'),
      routePathname,
    );
    if (manifest) {
      metadata = { ...metadata, manifest: farmMetadataFileHref(manifest.routePath, 'manifest.webmanifest') };
    }
  }`
      : ""
  }${
    servesMetadataImages
      ? `
  for (const kind of ['opengraph', 'twitter']) {
    const nearest = findFarmNearestMetadataFile(
      farmMetadataImages.filter((image) => image.kind === kind),
      routePathname,
    );
    if (!nearest) continue;
    const image = nearest.file;
    const info = image.sourceType === 'static' ? image.staticInfo : image.module;
    const version = image.sourceType === 'static' ? '?v=' + image.staticInfo.hash : '';
    metadata = addMetadataImageReference(metadata, {
      kind,
      href: farmMetadataFileHref(nearest.routePath, image.fileName + version),
      width: info?.width ?? info?.size?.width,
      height: info?.height ?? info?.size?.height,
      alt: info?.alt,
      contentType: info?.contentType,
    });
  }`
      : ""
  }
  return metadata;
}

`
      : ""
  }/**
 * Serves a page's Markdown mirror (\`/page.md\` or \`Accept: text/markdown\`) by
 * rendering the page through the normal request path, so middleware and sign-in
 * gates apply; every other request renders as usual, and HTML pages advertise
 * their mirror with a Link header.
 */
async function handleFarmPageOrMarkdown(request, context) {
  if (!farmMarkdownConfig.enabled) return handleFarmRequest(request, context);
  const markdown = await createMarkdownMirrorResponse({
    request,
    config: farmMarkdownConfig,
    routePathname: getFarmRoutePathname,
    // The page the render below selects for the mirrored URL, below the basePath and locale.
    routeExists: (pathname) => Boolean(matchRoute(pathname)),
    renderPage: (pageRequest) => renderFarmMarkdownPage(${ctx.trailingSlash ? "toFarmTrailingSlashPageRequest(pageRequest)" : "pageRequest"}, context),
    apiServerBasePath: farmApiBasePath,
  });
  if (markdown) return markdown;
  const response = await handleFarmRequest(request, context);
  return applyMarkdownNegotiationHeaders(response, {
    config: farmMarkdownConfig,
    pathname: new URL(request.url).pathname,
    routePathname: getFarmRoutePathname,
  });
}

/**
 * The page a Markdown mirror converts. For a prerendered page that is the file the build wrote,
 * which visitors get: rendering it again can fail here, because it may read files that only the
 * build machine has. No guard is skipped: the build prerenders no page that middleware or a config
 * redirect may handle.
 */
async function renderFarmMarkdownPage(request, context) {
  const html = await context?.readPrerenderedPage?.(new URL(request.url).pathname);
  if (html == null) return handleFarmRequest(request, context);
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}
${
  ctx.trailingSlash
    ? `
// The mirror reads the page at its canonical URL ('/about/'), so the trailing-slash redirect never
// answers in its place.
function toFarmTrailingSlashPageRequest(request) {
  const url = new URL(request.url);
  const pathname = normalizeFarmTrailingSlashPathname(url.pathname, true);
  if (pathname === url.pathname) return request;
  url.pathname = pathname;
  return new Request(url, request);
}
`
    : ""
}
// Client navigation addresses a page's RSC payload as '<page>.rsc' ('<dir>/index.rsc' for a
// trailing slash), so a prerendered page can be a static HTML file next to a static payload file.
// 'Accept: text/x-component' on the page URL keeps working.
function farmPayloadPath(pathname) {
  return pathname.endsWith('/') ? pathname + 'index.rsc' : pathname + '.rsc';
}

// The requests made from a '<page>.rsc' URL, whose redirects name a payload URL too.
const farmPayloadRequests = new WeakSet();

function toFarmPayloadRequest(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return request;
  const url = new URL(request.url);
  if (!url.pathname.endsWith('.rsc')) return request;
  if (isFarmAPIPathname(url.pathname, farmApiBasePath) || isFarmAPIPathname(url.pathname)) return request;
  const page = url.pathname.slice(0, -'.rsc'.length);
  url.pathname = page.endsWith('/index') ? page.slice(0, -'index'.length) : page;
  const headers = new Headers(request.headers);
  // The browser asks for the error or not-found page of the page it shows (farmShowStandInRef).
  const standIn = /^(.*)\\/__farm_(error|not_found)(\\/?)$/.exec(url.pathname);
  if (standIn) {
    url.pathname = standIn[1] + standIn[3];
    headers.set(standIn[2] === 'error' ? 'x-farm-error' : 'x-farm-not-found', '1');
  }
  headers.set('accept', 'text/x-component');
  const payloadRequest = new Request(url, { method: request.method, headers, signal: request.signal });
  farmPayloadRequests.add(payloadRequest);
  return payloadRequest;
}
${generateConfigRoutesRuntime(ctx, configRoutes, localRouteCheck)}
// The build's prerender pass (Nitro) runs this server with FARM_RSC_PRERENDER set. It seeds one
// route that lists the static pages, and each prerendered page queues its payload, both through
// Nitro's x-nitro-prerender response header. Production servers never answer either.
const FARM_PRERENDER_ROUTES_PATH = '/__farm/rsc-prerender-routes';
function isFarmPrerenderRequest(request) {
  return globalThis.process?.env?.FARM_RSC_PRERENDER === '1' && request.headers.has('x-nitro-prerender');
}

${
  ctx.mobileClient
    ? `// The server's own renders of a page for a native-tree answer: only these mark the page.
const farmNativeTreeRenders = new WeakSet();
`
    : ""
}async function handler(request, context) {${
    ctx.mobileClient
      ? `
  if (request.headers.has('x-farm-native-tree') && !farmNativeTreeRenders.has(request)) {
    const headers = new Headers(request.headers);
    headers.delete('x-farm-native-tree');
    request = new Request(request, { headers });
  }`
      : ""
  }
  const prerendering = isFarmPrerenderRequest(request);
  if (prerendering && new URL(request.url).pathname === FARM_PRERENDER_ROUTES_PATH) {
    const pages = await collectFarmStaticPages();
    // The build sends each page's file with the headers of a rendered page, which it reads here:
    // the URL of its Markdown, for the Link header, and the config headers that apply to it.
    const listed = {};
    for (const page of pages) {
      const url = new URL(page, request.url);
      listed[url.pathname] = {
        markdown: ${
          ctx.markdown?.enabled
            ? `getFarmMarkdownAlternatePath(farmMarkdownConfig, url.pathname, {
          routePathname: getFarmRoutePathname,
        })`
            : "null"
        },
        headers: ${configHeaders ? "matchFarmConfigHeaders(url).flat()" : "[]"},
      };
    }
    // A header value must not end the comment.
    const list = JSON.stringify(listed).replaceAll('>', '\\u003e');
    return new Response('<!doctype html><!--' + list + '-->', {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'x-nitro-prerender': pages.map(encodeURIComponent).join(','),
      },
    });
  }
${
  ctx.mobileClient
    ? `  // A native-tier screen of the mobile app (RFC 0004): the page, rendered as for a browser,
  // read into a tree of native views. A POST is a form the screen submitted, such as a server
  // action's: it runs as the browser's no-JavaScript submission would.
  if (
    (request.method === 'GET' || request.method === 'HEAD' || request.method === 'POST') &&
    (request.headers.get('accept') || '').includes('application/vnd.farm.native+json')
  ) {
    return createFarmNativeTreeResponse({
      request,
      renderPage: (target) => {
        farmNativeTreeRenders.add(target);
        return handler(target, context);
      },
      // Behind a proxy that terminates TLS, links and server-action forms use the forwarded
      // origin (under server.trustProxy), so the shell posts to https:// as the browser does.
      origin: resolveFarmWebRequestOrigin(request, {
        trustProxy: ${JSON.stringify(ctx.server?.trustProxy === true)},
      }),
      loadStylesheet: ${
        ctx.mobileClient === "entry"
          ? "(href) => farmNativeStylesheets[href]"
          : `async (href) => {
        // farm dev: Vite serves the CSS, so ask this dev server for it over loopback.
        const url = new URL(href, request.url);
        url.hostname = '127.0.0.1';
        const response = await fetch(url, { headers: { accept: 'text/css,*/*;q=0.1' } }).catch(() => null);
        return response?.ok && (response.headers.get('content-type') || '').includes('text/css')
          ? response.text()
          : undefined;
      }`
      },
    });
  }
`
    : ""
}  const pageRequest = toFarmPayloadRequest(request);${
    configHeaders
      ? `
  // Config headers() apply to whatever answers the URL as requested (a payload's page), redirects
  // included, after middleware let it through, so a guarded response stays private.
  const farmConfigHeaders = matchFarmConfigHeaders(new URL(pageRequest.url));
  let farmGuardedResponse = false;
  if (farmConfigHeaders.length > 0) {
    const adapterContext = context;
    context = {
      ...adapterContext,
      onGuardedResponse() {
        farmGuardedResponse = true;
        adapterContext?.onGuardedResponse?.();
      },
    };
  }`
      : ""
  }
  ${configHeaders ? "let" : "const"} response = await handleFarmRequestWithRuntime(pageRequest, context${i18n ? ", pageRequest !== request" : ""});${
    configHeaders
      ? `
  if (farmConfigHeaders.length > 0) {
    response = applyConfigResponseHeaders(response, farmConfigHeaders);
    if (farmGuardedResponse) response = _withFarmGuardedResponseCache(response);
  }`
      : ""
  }
  if (
    prerendering &&
    pageRequest === request &&
    response.status === 200 &&
    (response.headers.get('content-type') || '').includes('text/html')
  ) {
    const headers = new Headers(response.headers);
    headers.set('x-nitro-prerender', encodeURIComponent(farmPayloadPath(new URL(request.url).pathname)));
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
  const finalResponse = ${ctx.mobileClient === "entry" ? "_applyFarmMobileShellClient(request, response, farmMobileShellClient)" : "response"};
  // A prerendered page is a file served to every visitor, so it never sets the cookie.
  return prerendering ? finalResponse : withFarmDeploymentCookie(pageRequest, finalResponse);
}
${
  ctx.mobileClient === "entry"
    ? `
// The mobile client (RFC 0004): the documents a mobile shell asks for (X-Farm-Shell) load its
// entry instead of the web one, privately, and every HTML response varies on the header. The
// Nitro build fills this in once the client is built; null leaves responses as they are.
function readFarmMobileShellClient() {
  try {
    return JSON.parse("${FARM_RSC_MOBILE_SHELL_CLIENT_PLACEHOLDER}");
  } catch {
    return null;
  }
}
const farmMobileShellClient = readFarmMobileShellClient();
// The client CSS by href, embedded by the build for native-tier screens.
const farmNativeStylesheets = (() => {
  try {
    return JSON.parse("${FARM_RSC_NATIVE_STYLESHEETS_PLACEHOLDER}");
  } catch {
    return {};
  }
})();
`
    : ""
}

${
  i18n
    ? `async function handleFarmRequestWithRuntime(request, context, payloadRequested) {
  // Outermost, so middleware, after() callbacks and local API calls read the locale too.
  return runFarmLocalizedRequest(request, payloadRequested, () => _runWithAPIRequestRuntime({`
    : `async function handleFarmRequestWithRuntime(request, context) {
  return _runWithAPIRequestRuntime({`
}
    basePath: farmApiBasePath,
    dispatch: async (localRequest) => {
      const match = matchAPIRouteAtBasePath(apiRouteMap, new URL(localRequest.url).pathname, farmApiBasePath);
      if (!match) return Response.json({ error: 'Not Found' }, { status: 404 });
      return handleAPIRequest(localRequest, match);
    },
  }, () => _runWithCurrentRequest(request, () =>
    _runWithAfterRequest(request, () => handleFarmPageOrMarkdown(request, context), context)
  ))${i18n ? ")" : ""};
}

${
  ctx.compress
    ? `// Brotli or gzip, as Accept-Encoding asks, as core's production servers answer. Only what this
// server sends is compressed: its own calls to handler() (local API requests, native trees) read
// plain bodies.
export default {
  async fetch(request, context) {
    return compressFarmResponse(request, await handler(request, context));
  },
};`
    : "export default { fetch: handler };"
}

// Enable HMR - when server files change, accept the update
if (import.meta.hot) {
  import.meta.hot.accept();
}
`;

  return code;
}
