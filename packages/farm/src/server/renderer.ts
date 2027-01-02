import type { ReactNode } from "react";
import { createFarmDevModuleCheck, loadFarmDevModule } from "../dev-module";
import * as fs from "fs";
import * as https from "https";
import { isIP } from "net";
import * as path from "path";
import * as tls from "tls";
import type {
  FarmRequest,
  FarmResponse,
  LoadingProps,
  PageProps,
  RouteModule,
  SSGPage,
} from "../types";
import type {
  FarmRendererResolvedConfig,
  MatchedRouteSlot,
  RouteManager,
} from "../routing/route-manager";
import { logger, toPosixPath, toViteModuleId } from "../utils";
import { createFarmDevClientManifest, type FarmDevClientManifest } from "./dev-client-manifest";
import {
  collectDevStylesheets,
  type DevStyleModule,
  resolveDevGlobalStylesheetHref,
  resolveDevGlobalStylesheetId,
} from "./dev-styles";
import {
  composeFarmFullDocument,
  classifyFarmDocumentPrefix,
  createFarmStreamedDocumentTransform,
  extractFarmFullDocument,
  markFarmDocumentLayouts,
  readFarmRenderedHead,
  takeFarmHoistedHead,
  takeFarmDocumentShell,
  takeFarmNavigationOutlet,
  appendFarmHead,
  markFarmRenderedHead,
  openFarmStreamedDocument,
  removeFarmDocumentTitles,
} from "./full-document";
import { FARM_DOCUMENT_SHELL_SCRIPT } from "../client/document-shell-script";
import {
  createFarmDocsLayoutTree,
  farmDocsLayoutsWrapPage,
  placeFarmDocsLayoutRoot,
  resolveFarmDocsLayoutIslandStrategy,
} from "./docs-layout-tree";
import {
  createFarmStatusRoute,
  createFarmStatusTree,
  serializeFarmStatusError,
  type FarmStatusRoute,
} from "./status-page";
import {
  describeSuppressedAsyncHydration,
  getClientModuleMetadata,
  usesFarmServerTree,
} from "../utils/client-component";
import { Readable, Writable } from "stream";
import { StringDecoder } from "string_decoder";
import {
  _clearCurrentMiddlewareContext,
  _clearCurrentMiddlewareData,
  _runWithMiddlewareContext,
  _runWithMiddlewareData,
} from "../middleware/server";
import { farmPathGuardCoversPage } from "../middleware/may-handle";
import { getRequestContextSnapshot } from "../request-context";
import { createRouteRenderingConfigResolver, indexSSGPages } from "../ssg";
import {
  FARM_MARKDOWN_CONTENT_TYPE,
  createFarmMarkdownErrorBody,
  farmRequestWantsMarkdown,
} from "../app-markdown";
import {
  getIntegrationProviders,
  getRegisteredIntegrationAPIManifest,
  isFarmIntegrationProviderComponentReference,
} from "../integrations";
import {
  _resolveCachedFarmRequestURL,
  _getRequestCookieReadCount,
  _getRequestReadCount,
  _runWithCurrentRequest,
  _runWithFarmCspNonce,
  createWebRequestFromFarmRequest,
  getCurrentRequestOrNull,
  resolveFarmRequestURL,
} from "./request";
import { _peekCurrentRequest, _resolveCurrentCspNonce } from "./request-bridge";
import { getRouteDirectoryDepth, routeBoundaryCoversDirectory } from "../routing/route-groups";
import { _setFarmSearchPreserveRoutes } from "../client/search-preserve-routes";
import {
  createFarmCacheKey,
  getFarmDataCache,
  normalizeRevalidatePath,
  type FarmCacheSetOptions,
  type FarmCacheWrite,
} from "../cache";
import { resolveFarmNotFoundComponentPath } from "../not-found";
import { getFarmAppDirectories } from "../layers";
import { emitFarmEvent, hasActiveFarmEvents } from "../observability";
import {
  getFarmRedirectError,
  isFarmNotFoundError,
  isFarmRedirectError,
} from "../navigation-errors";
import {
  getFarmPageDataRedirect,
  type FarmPageDataRedirect,
} from "../navigation/page-data-redirect";
import { FARM_NOT_FOUND_LOCATION_SCRIPT } from "../navigation/not-found-request";
import {
  addMetadataImageReference,
  addMetadataMarkdownAlternate,
  mergeMetadata,
  mergeModuleViewport,
  renderMetadataHead,
  renderViewportHead,
  resolveFarmNotFoundMetadata,
  type FarmMetadataImageReference,
  type MetadataImageKind,
} from "../metadata";
import { resolveFarmRouteContext, withFarmRouteContext } from "../route-context";
import { createFarmSearchParams, searchParamsToObject } from "../search-params";
import { prepareDeferredData, snapshotDeferredData, type DeferredRecord } from "../deferred";
import {
  createFarmDeploymentCookie,
  createFarmDeploymentMismatchResponse,
  FARM_DEPLOYMENT_ID_HEADER,
  getFarmDeploymentMismatch,
  withoutFarmDeploymentCookie,
} from "../deployment";
import type { StaticMetadataImageInfo } from "../static-metadata-image";
import {
  _runWithFarmI18nRequest,
  getFarmI18nClientSnapshot,
  type FarmI18nClientSnapshot,
  type FarmI18nRuntime,
} from "../i18n/server";
import { createFarmLocaleCookie, getFarmLocaleVaryHeaders } from "../i18n/resolver";
import { localizeFarmHref, localizeFarmRedirectUrl } from "../i18n/routing";
import {
  renderFarmLocaleAlternateLinks,
  type FarmLocaleAlternateLinkOptions,
} from "../i18n/alternates";
import {
  createLateErrorRecovery,
  createLateNotFoundRecovery,
  createLateRedirectRecovery,
  FARM_LATE_PAGE_DIGEST,
} from "../navigation/late-navigation-recovery";
import {
  countFarmKeptLayouts,
  createFarmFlushToken,
  FARM_SHELL_MARK,
  farmFlushMarker,
  getFarmDynamicLayoutKey,
  getFarmLayoutKey,
} from "../navigation/segment-navigation";
import { sendWebResponse } from "./response";
import { createFarmNodeRequestAbortSignal, matchesFarmIfNoneMatch } from "../server-http";
import { renderFarmFontDevHead } from "../font-vite";
import { createFarmMetadataImageResponse, resolveFarmMetadataImageValue } from "../metadata-image";
import { createFarmMetadataRouteResponse } from "../metadata-route";
import { renderFarmFallbackIconLink } from "../public-favicon";
import {
  collectFarmLlmsTxtPages,
  createFarmDefaultLlmsTxt,
  createFarmLlmsMarkdownReader,
  isFarmPageNoIndex,
  readFarmLlmsMarkdownFrom,
  renderFarmLlmsFullTxt,
  resolveFarmAgentOrigin,
  resolveFarmLlmsTxtConfig,
} from "../llms-txt";
import {
  FARM_MARKDOWN_PAGE_CHECK_HEADER,
  _isFarmMarkdownPageCheck,
  getFarmMarkdownAlternatePath,
  resolveMarkdownConfig,
} from "../markdown";
import { listFarmMCPLlmsTxtLinks } from "../ai-catalog";
import { normalizeFarmAPIConfig } from "../api/config";
import { resolveFarmAPIServerBasePath } from "../api/server-path";
import { createFarmAgentRobots, resolveFarmAgentCrawlers } from "../agent-crawlers";
import { createFarmDefaultSitemap, resolveFarmAgentSitemap } from "../agent-sitemap";
import {
  collectFarmDefaultMCPPages,
  createFarmDefaultMCPServer,
  farmConfigMountsMCP,
  FARM_DEFAULT_MCP_PATH,
  isFarmDefaultMCPPathname,
  resolveFarmDefaultMCPServer,
} from "../agent-mcp";
import { loadFarmPublicAgentSkills } from "../agent-skills-fs";
import {
  resolveFarmTrailingSlashRedirect,
  setFarmTrailingSlashPreference,
} from "../trailing-slash";
import { applyFarmBasePath, setFarmBasePath } from "../base-path";
import {
  createDefaultNotFoundElement,
  DEFAULT_NOT_FOUND_STYLE_TAG,
} from "../components/default-not-found-element";
import {
  createDefaultErrorMarkup,
  getDefaultErrorStatusText,
  resolveDefaultErrorStatus,
} from "../components/error-page";
import { createFarmThemeDocumentParts } from "../theme/server-runtime";
import { getTheme as getFarmTheme } from "../theme/server";
import { FARM_VERSION } from "../version";
import type { ViteDevServer } from "vite";
import {
  assertFarmRendererStreamingRuntime,
  getFarmRendererCapabilities,
  getFarmRendererComponentExtensions,
  getFarmRendererStreamingCapabilitiesForRuntime,
  isFarmRendererDisabled,
  isReactRenderer,
  readFarmRendererWebStream,
  resolveFarmRendererAppSetup,
  resolveFarmRendererModule,
  type FarmRendererRenderOptions,
  type FarmRendererServerModule,
  resolveFarmComponentExtensions,
  assertFarmRendererServerModule,
} from "../renderer";
import { isRendererCompiledComponent } from "../integration-provider-build";
import { pathToFileURL } from "node:url";
import {
  createBootClickHoldScript,
  createPreHydrationClickQueueScript,
} from "./prehydration-hold-script";
import type { FarmIslandStrategy } from "../island";
import { createDefaultErrorDiagnostics } from "./error-diagnostics";
import {
  getFarmFormState,
  handleFarmFormActionRequest,
  renderFarmFormStateScript,
} from "../form-actions";
import { resolveFarmIslxActionsMode } from "../server-actions-mode";
import { installFarmIslandValues, uninstallFarmIslandValues } from "../client/island-values";
import { resolveServerActionsConfig } from "../server-action-security";
import { resolveFarmRouteRootStrategy } from "../island-inference";
import { canBootFarmIslandsClient } from "../islands-client-boot";
import { canFarmSkipKeptLayoutRender } from "../islands-kept-layouts";
import { resolveFarmPlatform } from "../desktop/config";
import { pauseOnDestroy } from "../pause-on-destroy";
import {
  readFarmServerComponentsConfig,
  resolveFarmServerComponentsMode,
} from "../server-components-mode";
import {
  createFarmCspNonceRewriter,
  createFarmCspNonce,
  filterFarmCspNonces,
  stampFarmCspNonce,
  getFarmSecurityHeader,
  resolveFarmSecurityConfig,
  type ResolvedFarmSecurityConfig,
} from "../security";

/**
 * `renderToReadableStream()` in the shape of `renderToPipeableStream()`, for a renderer that
 * streams only Web streams. Development streams pages through the Node shape, and production
 * streams the Web stream itself, so without this such a renderer streamed only in production.
 */
function pipeFarmRendererWebStream(
  runtime: FarmRendererServerModule,
): NonNullable<FarmRendererServerModule["renderToPipeableStream"]> {
  return (element, callbacks) => {
    let source: Readable | undefined;
    let destination: NodeJS.WritableStream | undefined;
    let aborted = false;
    let shellSettled = false;
    const settleShell = (error?: unknown) => {
      if (shellSettled) return false;
      shellSettled = true;
      if (error === undefined) callbacks.onShellReady();
      else callbacks.onShellError(error);
      return true;
    };
    Promise.resolve()
      .then(() =>
        runtime.renderToReadableStream!(element, {
          ...(callbacks.nonce ? { nonce: callbacks.nonce } : {}),
          onError: callbacks.onError,
        }),
      )
      .then(
        (stream) => {
          source = Readable.fromWeb(stream as import("node:stream/web").ReadableStream);
          if (aborted) {
            source.destroy();
            return;
          }
          // The shell is ready once the stream has output, or has ended without any.
          source.once("readable", () => settleShell());
          source.once("error", (error) => {
            if (settleShell(error)) return;
            // A stream should report a late error through `onError` and close instead. One that
            // errors anyway still ends the response rather than leaving the request open.
            callbacks.onError(error);
            destination?.end();
          });
        },
        (error) => settleShell(error),
      );
    return {
      pipe(target) {
        destination = target;
        source?.pipe(target);
      },
      abort() {
        aborted = true;
        source?.destroy();
        destination?.end();
      },
    };
  };
}

// Islands mode renders on islx, which loads React: only an islands app loads it (`initialize`).
let islands: typeof import("../client/islands-runtime") | undefined;

/** Islands mode: every render of the runtime is one islands render (`withFarmIslandsRender`). */
function withFarmIslandsRenders(
  runtime: FarmRendererServerModule,
  islandsRuntime: typeof import("../client/islands-runtime"),
): FarmRendererServerModule {
  const wrap = (element: unknown) =>
    islandsRuntime.withFarmIslandsRender(
      element as Parameters<typeof islandsRuntime.withFarmIslandsRender>[0],
    );
  const wrapped: FarmRendererServerModule = {
    ...runtime,
    renderToString: (element, ...rest) => runtime.renderToString(wrap(element), ...rest),
  };
  for (const name of [
    "renderToStringWithHead",
    "renderToPipeableStream",
    "renderToReadableStream",
  ] as const) {
    const render = runtime[name] as ((element: unknown, ...rest: unknown[]) => unknown) | undefined;
    if (render) {
      (wrapped as unknown as Record<string, unknown>)[name] = (
        element: unknown,
        ...rest: unknown[]
      ) => render(wrap(element), ...rest);
    }
  }
  return wrapped;
}

let cachedClerkProvider: { ClerkProvider: any } | null = null;

function importRuntimeModule(specifier: string): Promise<any> {
  return import(/* @vite-ignore */ specifier);
}

interface CachedSSGPage {
  html: string;
  document: boolean;
}

interface CachedPPRShell {
  html: string;
  /** The render read no cookies, so visitors with cookies get this shell too. */
  cookieIndependent?: true;
}

export function shouldServePrerenderedPage(
  nodeEnv: string | undefined,
  method: string | undefined,
): boolean {
  if (nodeEnv !== "production") return false;
  const normalizedMethod = (method || "GET").toUpperCase();
  return normalizedMethod === "GET" || normalizedMethod === "HEAD";
}

function formatSSGManifestError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseSSGManifest(content: string, manifestPath: string): SSGPage[] {
  let manifest: unknown;

  try {
    manifest = JSON.parse(content);
  } catch (error) {
    throw new Error(
      `Failed to parse SSG manifest at ${manifestPath}: ${formatSSGManifestError(error)}`,
    );
  }

  if (!Array.isArray(manifest)) {
    throw new Error(`Invalid SSG manifest at ${manifestPath}: expected an array of pages.`);
  }

  for (const [index, page] of manifest.entries()) {
    if (!page || typeof page !== "object" || Array.isArray(page)) {
      throw new Error(`Invalid SSG manifest at ${manifestPath}: page ${index} must be an object.`);
    }

    const entry = page as Record<string, unknown>;
    if (typeof entry.urlPath !== "string") {
      throw new Error(
        `Invalid SSG manifest at ${manifestPath}: page ${index} must have a string urlPath.`,
      );
    }
    if (
      !entry.params ||
      typeof entry.params !== "object" ||
      Array.isArray(entry.params) ||
      Object.values(entry.params).some((value) => typeof value !== "string")
    ) {
      throw new Error(
        `Invalid SSG manifest at ${manifestPath}: page ${index} must have string params.`,
      );
    }
    if (
      entry.revalidate !== undefined &&
      (typeof entry.revalidate !== "number" ||
        !Number.isFinite(entry.revalidate) ||
        entry.revalidate <= 0)
    ) {
      throw new Error(
        `Invalid SSG manifest at ${manifestPath}: page ${index} revalidate must be a positive number.`,
      );
    }
  }

  return manifest as SSGPage[];
}

interface PPRShellCacheOptions {
  pathname: string;
  search: string;
  /**
   * Locale the shell was rendered in, resolved once when these options are built.
   * The shell carries `lang`, `dir`, the message catalog and the alternate links, so
   * it cannot be shared across locales. It is captured rather than read at write
   * time because the shell is stored from a streaming `onComplete` callback, which
   * can run outside the request context that resolved the locale.
   */
  locale: string;
  /**
   * Origin the shell's hreflang alternates resolved against, or "" when the
   * shell emits none. Kept in the key so one host never serves another host's
   * absolute alternate URLs.
   */
  origin?: string;
  revalidate?: number;
}

export interface FarmNavigationFragmentLayout {
  pattern: string;
  serverTree?: boolean;
  module: { default?: any };
}

export interface FarmNavigationFragmentSlot {
  name: string;
  ownerPattern: string;
  /** The owning layout's pattern when route groups make it differ from `ownerPattern`. */
  ownerDirectory?: string;
  containerId: string;
  module: { default?: any };
  props: Record<string, unknown>;
  shouldHydrate?: boolean;
}

export interface FarmNavigationFragmentInput {
  PageComponent: any;
  LoadingComponent?: any;
  pageProps: Record<string, unknown>;
  params: Record<string, string>;
  layouts: FarmNavigationFragmentLayout[];
  /** First destination layout that changed compared with the active shell. */
  layoutStartIndex?: number;
  slots?: FarmNavigationFragmentSlot[];
  pageShouldHydrate: boolean;
  layoutShouldHydrate: boolean;
  islandStrategy?: FarmIslandStrategy | null;
  /** The page renders as a server tree inside its hydrating layout's root. */
  serverTree?: boolean;
  /** A refresh: also return the document that a kept layout renders (`documentShell`). */
  refresh?: boolean;
  /**
   * The browser can show the page before its slow content: return the HTML up to there, and the
   * rest as React completes it. Only for server HTML that no root of the page or a layout hydrates.
   */
  stream?: boolean;
}

export interface FarmNavigationFragment {
  html: string;
  head: string;
  documentShell?: string;
  /** What comes after `html`, a flush at a time, with `stream`. Unset when `html` has it all. */
  rest?: ReadableStream<string>;
}

const warnedSuppressedAsyncHydrationModules = new Set<string>();

function warnSuppressedAsyncHydrationOnce(modulePath: string, reason?: string): void {
  if (warnedSuppressedAsyncHydrationModules.has(modulePath)) return;
  warnedSuppressedAsyncHydrationModules.add(modulePath);
  logger.warn(describeSuppressedAsyncHydration(modulePath, reason));
}

// Routes whose layout was observed to render a full `<html>` document, for layouts that
// `rootLayoutRendersDocument` cannot check before the render.
const fullDocumentRoutes = new Set<string>();
/** Whether a root layout function returns its own `<html>` document. */
const documentLayouts = new WeakMap<object, boolean>();

/** The render error each request last reported to observability. */
const reportedRenderErrors = new WeakMap<object, unknown>();

/**
 * Emit `render.error` once per thrown error. React reports a shell error to `onError` and then to
 * `onShellError`, and the page's catch sees the same throw again; the production entry reports
 * it once, where its render fails.
 */
function emitFarmRenderError(req: object, route: string, error: unknown): void {
  if (reportedRenderErrors.has(req) && reportedRenderErrors.get(req) === error) return;
  reportedRenderErrors.set(req, error);
  if (hasActiveFarmEvents()) emitFarmEvent({ type: "render.error", route, error });
}

function serializePlainEmptyOrJson(value: Record<string, unknown>): string {
  for (const _ in value) return JSON.stringify(value);
  return "{}";
}

const EMPTY_DEV_MAP = new Map<string, any>();
const DEV_SUSPENSE_REVEAL_FALLBACK = `<script>(function(){function moveFragment(srcId,placeholderId){var src=document.getElementById(srcId),ph=document.getElementById(placeholderId);if(!src||!ph||!ph.parentNode)return false;while(src.firstChild)ph.parentNode.insertBefore(src.firstChild,ph);ph.parentNode.removeChild(ph);if(src.parentNode)src.parentNode.removeChild(src);return true}function revealBoundary(boundaryId,sectionId){var boundary=document.getElementById(boundaryId),section=document.getElementById(sectionId);if(!boundary||!section||!boundary.parentNode)return false;var start=boundary.previousSibling;if(!start||start.nodeType!==8)return false;var parent=boundary.parentNode;var node=boundary;var depth=0;while(node){if(node.nodeType===8){var data=node.data;if(data==="/$"||data==="/&"){if(depth===0)break;depth--;}else if(data==="$"||data==="$?"||data==="$~"||data==="$!"||data==="&"){depth++;}}var next=node.nextSibling;parent.removeChild(node);node=next;}while(section.firstChild)parent.insertBefore(section.firstChild,node);if(section.parentNode)section.parentNode.removeChild(section);start.data="$";return true}var tries=0;var timer=setInterval(function(){var changed=false;document.querySelectorAll('div[id^="S:"]').forEach(function(section){var suffix=section.id.slice(2);changed=moveFragment('S:'+suffix,'P:'+suffix)||changed;});document.querySelectorAll('template[id^="B:"]').forEach(function(boundary){var suffix=boundary.id.slice(2);changed=revealBoundary('B:'+suffix,'S:'+suffix)||changed;});tries++;if(tries>80||(!document.querySelector('template[id^="B:"]')&&!document.querySelector('template[id^="P:"]'))){clearInterval(timer);}},50);})();</script>`;

function hasRequestHeader(req: FarmRequest, name: string): boolean {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

/**
 * The request pathname (without query/hash) used as the default canonical URL.
 * Prefers the resolved route path recorded on the request, falling back to the
 * raw request URL.
 */
function getFarmMetadataPathname(req: FarmRequest): string | undefined {
  const raw = (req as any).__FARM_ROUTE__ || req.url;
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  const boundary = raw.search(/[?#]/);
  return boundary === -1 ? raw : raw.slice(0, boundary);
}

function serializeInlineValue(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * A stylesheet link. Vite's client adds a `<style>` at the end of the head for each stylesheet a
 * browser module imports, unless a link has its id: a second copy, which would win over the
 * stylesheets linked after the first one.
 */
function renderDevStylesheetLink(href: string, id: string | undefined, end = ">"): string {
  const marker = id === undefined ? "" : ` data-vite-dev-id="${escapeHtmlAttribute(id)}"`;
  return `<link rel="stylesheet" href="${escapeHtmlAttribute(href)}"${marker}${end}`;
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function appendResponseHeader(res: FarmResponse, name: string, value: string): void {
  const current = res.getHeader(name);
  if (current === undefined) {
    res.setHeader(name, value);
  } else if (Array.isArray(current)) {
    res.setHeader(name, [...current.map(String), value]);
  } else {
    res.setHeader(name, [String(current), value]);
  }
}

/** A request header's first value. */
function requestHeader(req: FarmRequest, name: string): string | undefined {
  const value = req.headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

function appendResponseVary(res: FarmResponse, value: string): void {
  const current = res.getHeader("Vary");
  const values = new Set(
    (Array.isArray(current) ? current.join(",") : String(current || ""))
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
  );
  values.add(value);
  res.setHeader("Vary", Array.from(values).join(", "));
}

function renderI18nAlternateLinks(
  requestPath: string,
  snapshot: FarmI18nClientSnapshot,
  options: FarmLocaleAlternateLinkOptions,
): string {
  if (snapshot.routing === "none") return "";
  const url = new URL(requestPath, "http://farm.local");
  return renderFarmLocaleAlternateLinks(url.pathname, snapshot, options);
}

/**
 * Refresh a cached PPR shell's dynamic content in the background, once per
 * document. Inlined, so it stays hand-minified.
 *
 * Hydration awaits `__FARM_PPR_REFRESH_PROMISE__`, which settles after the first
 * attempt whether it succeeds or fails, so a failing refresh never delays
 * hydration. A failed attempt (rejected request, non-2xx response, or a document
 * with no #root) leaves the shell untouched and retries with backoff, at most
 * PPR_REFRESH_MAX_ATTEMPTS times; while offline it waits for the `online` event
 * instead of spending an attempt. Retries only apply before hydration starts
 * (the client sets `__FARM_PPR_HYDRATING__`), so they never replace DOM React
 * owns. When retries stop without success the latch is released, so a later
 * explicit refresh can run.
 */
export const PPR_REFRESH_MAX_ATTEMPTS = 3;

export function createPPRRefreshScript(): string {
  return `<script>(function(){if(window.__FARM_PPR_REFRESHING__)return;window.__FARM_PPR_REFRESHING__=true;var owner=document.currentScript;function applyState(doc){doc.querySelectorAll("script[data-farm-refresh-state]").forEach(function(source){var script=document.createElement("script");if(owner&&owner.nonce)script.nonce=owner.nonce;script.textContent=source.textContent||"";document.head.appendChild(script);script.remove();});}function key(node){return node.nodeType===1?node.getAttribute("id"):null}function compatible(current,next){if(current.nodeType!==next.nodeType)return false;if(current.nodeType===1&&current.tagName!==next.tagName)return false;var currentKey=key(current);var nextKey=key(next);return currentKey||nextKey?currentKey===nextKey:true}function syncAttributes(current,next){Array.from(current.attributes).forEach(function(attribute){if(!next.hasAttribute(attribute.name))current.removeAttribute(attribute.name)});Array.from(next.attributes).forEach(function(attribute){if(current.getAttribute(attribute.name)!==attribute.value)current.setAttribute(attribute.name,attribute.value)})}function syncChildren(current,next){var cursor=current.firstChild;Array.from(next.childNodes).forEach(function(nextChild){if(cursor&&compatible(cursor,nextChild)){var matched=cursor;cursor=cursor.nextSibling;syncNode(matched,nextChild);return}var candidate=cursor;while(candidate&&!compatible(candidate,nextChild))candidate=candidate.nextSibling;if(candidate){current.insertBefore(candidate,cursor);syncNode(candidate,nextChild);return}current.insertBefore(nextChild.cloneNode(true),cursor)});while(cursor){var stale=cursor;cursor=cursor.nextSibling;stale.remove()}}function syncNode(current,next){if(current.nodeType===3||current.nodeType===8){if(current.nodeValue!==next.nodeValue)current.nodeValue=next.nodeValue;return}if(current.nodeType!==1)return;var tag=current.tagName;var value=tag==="INPUT"&&current.type==="file"?null:"value" in current?current.value:null;var checked="checked" in current?current.checked:null;var selected=tag==="SELECT"?Array.from(current.options).map(function(option){return option.selected}):null;var focused=document.activeElement===current;var selection=focused&&typeof current.selectionStart==="number"?[current.selectionStart,current.selectionEnd,current.selectionDirection]:null;syncAttributes(current,next);syncChildren(current,next);if(value!==null)current.value=value;if(checked!==null)current.checked=checked;if(selected)Array.from(current.options).forEach(function(option,index){option.selected=selected[index]===true});if(selection)try{current.setSelectionRange(selection[0],selection[1],selection[2])}catch{}}function replaceRoot(html){var doc=new DOMParser().parseFromString(html,"text/html");var next=doc.getElementById("root");var current=document.getElementById("root");if(!next||!current)return false;applyState(doc);syncNode(current,next);return true}var attempts=0,settle;window.__FARM_PPR_REFRESH_PROMISE__=new Promise(function(resolve){settle=resolve;});function release(){window.__FARM_PPR_REFRESHING__=false;}function retry(){settle();if(window.__FARM_PPR_HYDRATING__||attempts>=${PPR_REFRESH_MAX_ATTEMPTS})return release();if(navigator.onLine===false){window.addEventListener("online",run,{once:true});return;}setTimeout(run,1000*Math.pow(2,attempts-1));}function run(){if(window.__FARM_PPR_HYDRATING__)return release();attempts++;fetch(window.location.href,{cache:"no-store",credentials:"same-origin",headers:{"x-farm-ppr-refresh":"1"}}).then(function(response){if(!response.ok)throw new Error("status "+response.status);return response.text();}).then(function(html){if(window.__FARM_PPR_HYDRATING__)return release();if(!replaceRoot(html))throw new Error("no root");settle();}).catch(retry);}run();})();</script>`;
}

export { createPreHydrationClickQueueScript } from "./prehydration-hold-script";

/** Options for renderer calls made while rendering a response (its CSP nonce). */
function rendererRenderOptions(): FarmRendererRenderOptions | undefined {
  const nonce = _resolveCurrentCspNonce();
  return nonce ? { nonce } : undefined;
}

/**
 * Islands mode starts the client while the body streams, as production does: an async entry
 * right after `<body>` hydrates islands as they arrive, and waits for the document otherwise.
 */
const FARM_DEV_EARLY_CLIENT_SCRIPT = `<script type="module" async src="/@farm/client.js"></script>`;
/**
 * The boot entry in its place, for a page that hydrates nothing at load (RFC 0003, section 10). A
 * root that waits is named with its strategy, as in production (section 11).
 */
function createFarmDevBootScript(root: string | null, strategy: string | undefined): string {
  const rootAttributes = root
    ? ` data-farm-root="${root}" data-farm-root-strategy="${escapeHtmlAttribute(strategy ?? "load")}"`
    : "";
  return `<script type="module" async src="/@farm/client-boot.js" data-farm-runtime="/@farm/client.js"${rootAttributes}></script>`;
}

function createDocumentFooter(options: {
  suspenseRevealFallback: string;
  refreshPPR?: boolean;
  deferredHydrationScript?: string;
  /** The client entry already started from the top of the body. */
  earlyClient?: boolean;
  /** Close Farm's #root. A streamed full document closes it only when Farm opened it. */
  closeRoot?: boolean;
}): string {
  return `${options.closeRoot === false ? "" : "</div>"}
  ${options.suspenseRevealFallback}
  ${options.refreshPPR ? createPPRRefreshScript() : ""}
  ${options.deferredHydrationScript || ""}
  ${options.earlyClient ? "" : '<script type="module" src="/@farm/client.js"></script>'}
</body>
</html>`;
}

function createDeferredHydrationScript(records: readonly DeferredRecord[]): string {
  return `<script data-farm-refresh-state>window.__FARM_DEFERRED_DATA__=${serializeInlineValue(
    snapshotDeferredData(records),
  )};</script>`;
}

function toMiddlewareMap(input: unknown): Map<string, any> {
  if (input instanceof Map) {
    return new Map(input as Map<string, any>);
  }
  if (input && typeof input === "object") {
    return new Map(Object.entries(input as Record<string, any>));
  }
  return new Map<string, any>();
}

/**
 * GETs a page from this HTTPS dev server. The connection goes to the server's
 * own socket address, while SNI and certificate verification use the hostname
 * the page was requested under, which is the name the dev certificate covers.
 */
function requestOwnHttpsServer(
  request: Request,
  address: { host: string; port: number },
): Promise<Response> {
  const url = new URL(request.url);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    const outgoing = https.request(
      {
        host: address.host,
        port: address.port,
        method: "GET",
        path: `${url.pathname}${url.search}`,
        headers: { ...Object.fromEntries(request.headers), host: url.host },
        // SNI carries names only, never IP addresses.
        ...(isIP(hostname) ? {} : { servername: hostname }),
        checkServerIdentity: (_, certificate) => tls.checkServerIdentity(hostname, certificate),
      },
      (incoming) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
            headers.append(name, item);
          }
        }
        const status = incoming.statusCode ?? 502;
        const hasBody = ![204, 205, 304].includes(status);
        if (!hasBody) incoming.resume();
        resolve(
          new Response(
            hasBody ? (Readable.toWeb(pauseOnDestroy(incoming)) as ReadableStream) : null,
            {
              status,
              headers,
            },
          ),
        );
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });
}

function isWebResponse(value: unknown): value is Response {
  return (
    typeof Response !== "undefined" &&
    value instanceof Response &&
    typeof value.arrayBuffer === "function"
  );
}

async function parseRouteModuleProps(
  routeModule: RouteModule,
  input: {
    props: PageProps;
    search: Record<string, string | string[] | undefined>;
    routePath: string;
  },
): Promise<
  PageProps & {
    search: unknown;
    data?: unknown;
    __farmCanonicalPath?: string;
    __farmRoutePropsPromise?: Promise<Record<string, unknown>>;
    __farmRoutePropsResolved?: true;
  }
> {
  const resolveRouteProps = (routeModule as any).__farmResolveRouteProps;
  if (typeof resolveRouteProps === "function") {
    // Resolve the top-level route state before starting the HTTP stream. It can
    // still return explicit defer() values for nested Suspense boundaries, but
    // redirects, notFound(), and failures must retain their real HTTP status.
    return await resolveRouteProps(input.props);
  }

  if ((routeModule as any).__farmRouteParsesProps) {
    return {
      ...input.props,
      search: input.search,
    };
  }

  const schemas = (routeModule as any).__farmRouteSchemas;
  const params = parseRouteModuleSchema(
    schemas?.params,
    input.props.params,
    "params",
    input.routePath,
  );
  const search = parseRouteModuleSchema(schemas?.search, input.search, "search", input.routePath);

  return {
    ...input.props,
    params: params as Record<string, string>,
    search,
    searchParams: createFarmSearchParams(search as Record<string, string | string[] | undefined>),
  };
}

function parseRouteModuleSchema(
  schema: { parse?: (value: unknown) => unknown } | undefined,
  value: unknown,
  label: string,
  routePath: string,
): unknown {
  if (!schema || typeof schema.parse !== "function") {
    return value;
  }

  try {
    return schema.parse(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid ${label} for route "${routePath}": ${message}`);
  }
}

/** The route's page inside its loading.tsx boundary, which marks its place in a component stack. */
function FarmRoutePage({ children }: { children?: unknown }): any {
  return children;
}

/**
 * Whether what threw left nothing between it and the route's loading.tsx: no `<Suspense>` of the
 * page's own keeps the rest of the page. React names the components from the failing one upwards;
 * without a stack (React 18) the answer is no.
 */
function failedWholeRoutePage(errorInfo: unknown): boolean {
  const stack = (errorInfo as { componentStack?: unknown } | undefined)?.componentStack;
  if (typeof stack !== "string") return false;
  const page = stack.indexOf(FarmRoutePage.name);
  return page !== -1 && !/^\s*(?:at |in )?Suspense\b/m.test(stack.slice(0, page));
}

function createRouteStateProps(input: {
  params: Record<string, string>;
  searchParamsObject: Record<string, string | string[] | undefined>;
  path: string;
  middlewareMap: Map<string, any>;
  pluginExposedContext: Map<string, any>;
}): LoadingProps {
  return {
    params: input.params,
    search: input.searchParamsObject,
    searchParams: createFarmSearchParams(input.searchParamsObject),
    path: input.path,
    middleware: input.middlewareMap.size > 0 ? { data: input.middlewareMap } : undefined,
    context: input.pluginExposedContext.size > 0 ? { data: input.pluginExposedContext } : undefined,
  };
}

/** The app's package name and version, which name the default MCP server. */
function readAppPackageIdentity(root: string | undefined): { name?: unknown; version?: unknown } {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(root || process.cwd(), "package.json"), "utf8"),
    ) as { name?: unknown; version?: unknown };
  } catch {
    return {};
  }
}

/** The page Request each Node request was given (see ServerRenderer.createPageRequest). */
const pageRequests = new WeakMap<object, Request>();

export class ServerRenderer {
  private config: FarmRendererResolvedConfig;
  private routeManager: RouteManager;
  private ssgManifest: SSGPage[] = [];
  private ssgPages = new Map<string, SSGPage>();
  private dataCache = getFarmDataCache();
  private i18nRuntime?: FarmI18nRuntime;
  private viteServer?: ViteDevServer;
  private rendererRuntime!: FarmRendererServerModule;
  private rendererServerModuleCurrent: () => boolean = () => true;
  private resolveRouteRenderingConfig = createRouteRenderingConfigResolver();
  private reactRenderer?: typeof import("../renderer/react/server");
  private appliedAppSetupModule: unknown;
  private security: ResolvedFarmSecurityConfig;
  private apiRouteExists?: (path: string) => boolean;
  private middlewareRoutes?: () => readonly { path: string }[];
  private defaultMCPServer?: ReturnType<typeof createFarmDefaultMCPServer>;
  private cachedGlobalStylesheetHref?: string | null;
  private globalStylesheetWatcherAttached = false;
  private devStyleHrefsVersion = 0;
  private devStyleHrefsWatcherAttached = false;
  /** The module ids of the stylesheets dev documents link, by URL. */
  private readonly devStyleIds = new Map<string, string>();
  private cachedDevStyleHrefs?: {
    graph: ViteDevServer["moduleGraph"];
    moduleCount: number;
    version: number;
    globalHref: string | null;
    hrefs: readonly string[];
  };

  constructor(
    config: FarmRendererResolvedConfig,
    routeManager: RouteManager,
    i18nRuntime?: FarmI18nRuntime,
    viteServer?: ViteDevServer,
  ) {
    this.config = config;
    this.routeManager = routeManager;
    this.i18nRuntime = i18nRuntime;
    this.viteServer = viteServer;
    this.security = resolveFarmSecurityConfig(config.security);
    this.loadSSGManifest();
  }

  async initialize(): Promise<void> {
    if (this.rendererRuntime && this.rendererServerModuleCurrent()) return;

    // Islands mode: boundaries this server renders address their large prop values. Without it
    // props stay plain JSON, so a dev server restarted with islands mode off stops encoding them.
    if (this.islandValues()) {
      installFarmIslandValues();
      (await import("../client/islands-server")).installFarmIslandsServer();
      islands ??= await import("../client/islands-runtime");
    } else {
      uninstallFarmIslandValues();
    }

    if (this.config.notFound?.component?.trim()) {
      resolveFarmNotFoundComponentPath(this.config, getFarmAppDirectories(this.config));
    }

    const loaded = isReactRenderer(this.config.renderer)
      ? (this.reactRenderer = await import("../renderer/react/server"))
      : isFarmRendererDisabled(this.config.renderer)
        ? await import("../renderer/none/server")
        : this.viteServer
          ? await loadFarmDevModule(this.viteServer, this.config.renderer.server)
          : await import(
              pathToFileURL(
                resolveFarmRendererModule(
                  this.config.root || process.cwd(),
                  this.config.renderer.server,
                ),
              ).href
            );
    // A renderer the module runner evaluated: after a full reload of the server graph, pages
    // import a new copy of its UI library, so render with the new copy of the renderer too.
    this.rendererServerModuleCurrent =
      this.viteServer &&
      !isReactRenderer(this.config.renderer) &&
      !isFarmRendererDisabled(this.config.renderer)
        ? createFarmDevModuleCheck(this.viteServer, loaded)
        : () => true;
    const runtime = loaded as Partial<FarmRendererServerModule>;
    assertFarmRendererServerModule(runtime, this.config.renderer);

    assertFarmRendererStreamingRuntime(
      this.config.renderer.name,
      this.config.renderer,
      runtime,
      "node",
    );

    this.rendererRuntime =
      islands && this.islandValues()
        ? withFarmIslandsRenders(runtime as FarmRendererServerModule, islands)
        : (runtime as FarmRendererServerModule);
    this.routeManager.setRendererRuntime?.(this.rendererRuntime);
    await this.applyRendererAppSetup();
  }

  /**
   * Pass the app's renderer setup module (`renderer.appSetup`) to the renderer. In development
   * the module runner returns the cached module until the file changes, so an edit is
   * re-applied on the next request without restarting.
   */
  private async applyRendererAppSetup(): Promise<void> {
    const appSetupPath = resolveFarmRendererAppSetup(
      this.config.root || process.cwd(),
      this.config.renderer,
    );
    if (!appSetupPath) return;
    const configureApp = (this.rendererRuntime as { configureApp?: unknown }).configureApp;
    if (typeof configureApp !== "function") {
      throw new Error(
        `Renderer \`${this.config.renderer.name}\` does not support \`appSetup\`: its server module must export configureApp().`,
      );
    }
    const setupModule = this.viteServer
      ? await loadFarmDevModule(this.viteServer, appSetupPath)
      : await import(pathToFileURL(appSetupPath).href);
    if (setupModule === this.appliedAppSetupModule) return;
    this.appliedAppSetupModule = setupModule;
    configureApp((setupModule as { default?: unknown }).default);
  }

  private async createPageBoundary(
    pageElement: unknown,
    options: {
      pageShouldHydrate: boolean;
      layoutShouldHydrate: boolean;
      islandStrategy?: FarmIslandStrategy | null;
    },
  ): Promise<unknown> {
    if (options.pageShouldHydrate && !options.layoutShouldHydrate) {
      pageElement = await this.wrapIslandIntegrationProviders(pageElement);
    }
    const boundary = this.rendererRuntime.createElement(
      "div",
      {
        id: "__farm_page__",
        "data-farm-segment": "page",
        "data-farm-client": options.pageShouldHydrate ? "true" : "false",
        ...(options.layoutShouldHydrate ? { "data-farm-layout-client": "true" } : {}),
        "data-farm-island": "page",
        "data-farm-island-strategy": options.islandStrategy || "load",
        // Keep the hydration target without inserting a box between the layout and the page.
        style: { display: "contents" },
      },
      pageElement,
    );
    return options.pageShouldHydrate && !options.layoutShouldHydrate && this.reactRenderer
      ? this.reactRenderer.markPagePosition(boundary)
      : boundary;
  }

  /**
   * The browser hydrates a page island or a route slot as its own root, inside the integration
   * providers, so the server renders the providers inside it too, or a provider that renders
   * markup (a Vue `<slot />` renders fragment markers) puts the root's HTML out of step. React
   * lines an island up with its tree position instead, and its providers render no markup.
   */
  private async wrapIslandIntegrationProviders(element: unknown): Promise<unknown> {
    return this.reactRenderer ? element : this.wrapWithIntegrationProviders(element);
  }

  /// The app's `<srcDir>/app/globals.css`, linked only when it exists, as the
  /// production build imports it only when it exists. An app without one gets
  /// no stylesheet link rather than a failing request.
  private devGlobalStylesheetHref(): string | null {
    if (this.cachedGlobalStylesheetHref !== undefined) {
      return this.cachedGlobalStylesheetHref;
    }
    const href =
      resolveDevGlobalStylesheetHref(this.config.root || process.cwd(), this.config.srcDir) ?? null;
    if (typeof this.viteServer?.watcher?.on === "function") {
      this.cachedGlobalStylesheetHref = href;
      if (!this.globalStylesheetWatcherAttached) {
        this.globalStylesheetWatcherAttached = true;
        const invalidate = (file: string) => {
          if (file.endsWith("globals.css")) {
            this.cachedGlobalStylesheetHref = undefined;
          }
        };
        this.viteServer.watcher.on("add", invalidate);
        this.viteServer.watcher.on("unlink", invalidate);
      }
    }
    return href;
  }

  private devGlobalStylesheetLink(
    selfClosing = false,
    href = this.devGlobalStylesheetHref(),
  ): string {
    if (!href) return "";
    const id = resolveDevGlobalStylesheetId(this.config.root || process.cwd(), this.config.srcDir);
    return renderDevStylesheetLink(href, id, selfClosing ? " />" : ">");
  }

  private devGlobalStylesheetAssets(
    href = this.devGlobalStylesheetHref(),
  ): Array<{ tag: string; attrs: Record<string, string> }> {
    return href ? [{ tag: "link", attrs: { rel: "stylesheet", href } }] : [];
  }

  /// Stylesheets the app imported through JS (fontsource packages, component
  /// CSS) that the document must link alongside globals.css — see #658.
  private collectDevStyleHrefs(globalHref = this.devGlobalStylesheetHref()): readonly string[] {
    const graph = this.viteServer?.moduleGraph;
    if (!graph) return [];
    const moduleCount = graph.idToModuleMap.size;
    if (typeof this.viteServer?.watcher?.on === "function") {
      if (!this.devStyleHrefsWatcherAttached) {
        this.devStyleHrefsWatcherAttached = true;
        const invalidate = () => {
          this.devStyleHrefsVersion++;
        };
        this.viteServer.watcher.on("add", invalidate);
        this.viteServer.watcher.on("unlink", invalidate);
        this.viteServer.watcher.on("change", invalidate);
      }
      const cached = this.cachedDevStyleHrefs;
      if (
        cached &&
        cached.graph === graph &&
        cached.moduleCount === moduleCount &&
        cached.version === this.devStyleHrefsVersion &&
        cached.globalHref === globalHref
      ) {
        return cached.hrefs;
      }
      const hrefs = this.readDevStyleHrefs(graph.idToModuleMap.values(), globalHref);
      this.cachedDevStyleHrefs = {
        graph,
        moduleCount,
        version: this.devStyleHrefsVersion,
        globalHref,
        hrefs,
      };
      return hrefs;
    }
    return this.readDevStyleHrefs(graph.idToModuleMap.values(), globalHref);
  }

  private readDevStyleHrefs(
    modules: Iterable<DevStyleModule>,
    globalHref: string | null,
  ): readonly string[] {
    const byDepth = [...this.routeManager.getLayouts().values()].sort(
      (a, b) => getRouteDirectoryDepth(a.pattern) - getRouteDirectoryDepth(b.pattern),
    );
    const notFound = resolveFarmNotFoundComponentPath(
      this.config,
      getFarmAppDirectories(this.config),
      this.getRendererNotFoundPath(),
    );
    const stylesheets = collectDevStylesheets(modules, globalHref ?? undefined, {
      cssModules: true,
      // As a production build orders them (nitro/entry-stylesheets.ts).
      routeFiles: [
        ...byDepth.map((layout) => layout.modulePath),
        ...[...this.routeManager.getRouteSlots().values()].map((slot) => slot.modulePath),
        ...[...this.routeManager.getErrors().values()].map((error) => error.modulePath),
        ...(notFound ? [notFound] : []),
        ...[...this.routeManager.getRoutes().values()].map((route) => route.modulePath),
      ].map(toPosixPath),
    });
    for (const { href, id } of stylesheets) this.devStyleIds.set(href, id);
    return stylesheets.map(({ href }) => href);
  }

  /** The stylesheets a development document links now, for a navigation that loads none. */
  getDevStylesheets(): Array<{ href: string; id?: string }> {
    return this.collectDevStyleHrefs().map((href) => ({ href, id: this.devStyleIds.get(href) }));
  }

  private collectDevStyleLinks(styleHrefs = this.collectDevStyleHrefs()): string[] {
    if (styleHrefs.length === 0) return [];
    return styleHrefs.map((href) => renderDevStylesheetLink(href, this.devStyleIds.get(href)));
  }

  /**
   * The client manifest a development document inlines: the entries its page reads before the
   * first navigation. Inlining every route made each document grow with the app (about 650 KB at
   * 1,000 routes); the client imports the whole manifest only when a navigation needs it.
   */
  private createDevBootClientManifest(
    req: FarmRequest,
    options: {
      routeManifest?: ReturnType<RouteManager["generateClientManifest"]>;
      clientRoutePattern?: string;
    },
    styles?: {
      globalHref: string | null;
      styleHrefs: readonly string[];
    },
  ): FarmDevClientManifest {
    const layouts: Array<{ pattern?: unknown }> = (req as any).__FARM_LAYOUTS__ || [];
    const globalHref = styles ? styles.globalHref : this.devGlobalStylesheetHref();
    const styleHrefs = styles ? styles.styleHrefs : this.collectDevStyleHrefs(globalHref);
    return createFarmDevClientManifest(
      options.routeManifest ?? this.routeManager.generateClientManifest(this.config.root),
      {
        sharedAssets: [
          ...this.devGlobalStylesheetAssets(globalHref),
          ...styleHrefs.map((href) => ({
            tag: "link",
            attrs: { rel: "stylesheet", href },
          })),
        ],
        boot: {
          routePattern: options.clientRoutePattern,
          layoutPatterns: layouts.flatMap((layout) =>
            typeof layout.pattern === "string" ? [layout.pattern] : [],
          ),
        },
      },
    );
  }

  /**
   * A layout's boundary. Its key is the pattern with its params, as on the production server, so
   * a navigation renders the layout again when they change; islands mode keys every boundary. A
   * layout the browser keeps is sent as its boundary alone (`kept`).
   */
  private createLayoutBoundary(
    pattern: string,
    layoutElement: unknown,
    segment?: { key: string | undefined; kept?: boolean },
  ): unknown {
    return this.rendererRuntime.createElement(
      "div",
      {
        "data-farm-layout-boundary": "true",
        "data-farm-layout-pattern": pattern,
        ...(segment?.key !== undefined ? { "data-farm-layout-key": segment.key } : {}),
        ...(segment?.kept ? { "data-farm-layout-kept": "true" } : {}),
        style: { display: "contents" },
      },
      layoutElement,
    );
  }

  private wrapClientGraph(element: unknown): unknown {
    const getIsolatedClientBoundaryModules = this.routeManager.getIsolatedClientBoundaryModules;
    if (
      !this.rendererRuntime.wrapClientGraph ||
      typeof getIsolatedClientBoundaryModules !== "function" ||
      getIsolatedClientBoundaryModules.call(this.routeManager, this.config.root).size === 0
    ) {
      return element;
    }
    // Islands mode runs on islx.
    if (islands && this.islandValues())
      return islands.wrapFarmIsolatedClientGraph(undefined as never, element as never);
    return this.rendererRuntime.wrapClientGraph(element);
  }

  /** The route root's strategy, inspecting packages with the dev server's latest plan's cache. */
  private resolveRouteRootStrategy(
    ...args: Parameters<typeof resolveFarmRouteRootStrategy>
  ): ReturnType<typeof resolveFarmRouteRootStrategy> {
    const resolve = () => resolveFarmRouteRootStrategy(...args);
    return typeof this.routeManager.inspectPackages === "function"
      ? this.routeManager.inspectPackages(resolve)
      : resolve();
  }

  /** The page a hydrating layout keeps as server HTML: islands again, or a server tree. */
  private async isolateServerPage(element: unknown, serverTree: boolean): Promise<unknown> {
    if (islands && this.islandValues()) {
      const runtime = islands;
      return serverTree
        ? runtime.renderFarmServerTreePage(undefined as never, element as never, {
            isolate: (node) => runtime.isolateFarmServerPageGraph(undefined as never, node),
          })
        : runtime.isolateFarmServerPageGraph(undefined as never, element as never);
    }
    return serverTree && this.rendererRuntime.renderServerTreePage
      ? this.rendererRuntime.renderServerTreePage(element, { values: false })
      : this.rendererRuntime.isolateServerPageGraph!(element);
  }

  /** A layout that the browser rebuilds from its server tree, around its outlets. */
  private async renderLayoutTree(
    Layout: unknown,
    props: Record<string, unknown>,
    outlets: Record<string, unknown>,
    pattern: string,
  ): Promise<unknown> {
    if (islands && this.islandValues()) {
      const elements = outlets as Record<string, ReactNode>;
      return islands.renderFarmServerTreeLayout(Layout as never, props, elements, pattern);
    }
    return this.rendererRuntime.renderServerTreeLayout
      ? this.rendererRuntime.renderServerTreeLayout(Layout, props, outlets, pattern)
      : this.rendererRuntime.createElement(Layout, { ...props, ...outlets });
  }

  /**
   * Runs the layouts that the navigating browser keeps, and throws if they fail. Content below
   * Suspense can take longer than the layouts themselves. A redirect() or notFound() in it comes
   * late on any page, so `late` resolves with what that content ends with, or null.
   */
  private async renderKeptLayouts(element: unknown): Promise<{ late: Promise<unknown> }> {
    const { renderToPipeableStream } = this.rendererRuntime;
    if (
      !renderToPipeableStream ||
      !getFarmRendererStreamingCapabilitiesForRuntime(this.config.renderer, "node").node
    ) {
      await this.renderElementToCompleteHTML(element, { rejectLateErrors: true });
      return { late: Promise.resolve(null) };
    }
    return new Promise((resolve, reject) => {
      let shellReady = false;
      let lateNavigation: unknown = null;
      const late = new Promise<unknown>((finish) => {
        renderToPipeableStream(element, {
          nonce: _resolveCurrentCspNonce(),
          formState: getFarmFormState(),
          onShellReady() {
            shellReady = true;
            resolve({ late });
          },
          onAllReady: () => finish(lateNavigation),
          onShellError: reject,
          onError(error) {
            if (!shellReady) reject(error);
            else if (isFarmRedirectError(error) || isFarmNotFoundError(error)) {
              lateNavigation ??= error;
            }
          },
        });
      });
    });
  }

  private async renderElementToCompleteHTML(
    element: unknown,
    options: {
      rejectLateNavigation?: boolean;
      rejectLateErrors?: boolean;
    } = {},
  ): Promise<string> {
    const streaming = getFarmRendererStreamingCapabilitiesForRuntime(this.config.renderer, "node");
    const renderToPipeableStream = streaming.node
      ? this.rendererRuntime.renderToPipeableStream
      : undefined;

    if (renderToPipeableStream) {
      // React streams a Suspense boundary as its fallback plus a script that reveals
      // the content later whenever the boundary is pending when output starts or is
      // bigger than the progressive chunk size (12.8 KB). Since React 19.2 that
      // reveal waits for a later frame. This HTML is buffered and then inserted into
      // a page already on screen (a navigation fragment), so the fallback would
      // paint. Start output once every boundary is done and keep them all inline:
      // the buffer resolves no later than it did when piping at shell ready.
      const inlineBoundaries = isReactRenderer(this.config.renderer);
      return await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let shellReady = false;
        let lateNavigation: unknown;
        const writable = new Writable({
          write(chunk, _encoding, callback) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            callback();
          },
        });
        writable.once("finish", () =>
          lateNavigation === undefined
            ? resolve(Buffer.concat(chunks).toString("utf8"))
            : reject(lateNavigation),
        );
        writable.once("error", reject);

        const stream = renderToPipeableStream(element, {
          nonce: _resolveCurrentCspNonce(),
          formState: getFarmFormState(),
          ...(inlineBoundaries
            ? {
                progressiveChunkSize: Number.MAX_SAFE_INTEGER,
                onAllReady() {
                  stream.pipe(writable);
                },
              }
            : {}),
          onShellReady() {
            shellReady = true;
            if (!inlineBoundaries) stream.pipe(writable);
          },
          onShellError(error) {
            reject(error);
          },
          onError(error) {
            if (!shellReady) reject(error);
            // After the shell, a failed boundary is rendered by the client instead,
            // unless it is a redirect() or notFound() that decides the status when
            // the caller needs one, as production's buffered render does.
            else if (
              lateNavigation === undefined &&
              (options.rejectLateErrors ||
                (options.rejectLateNavigation &&
                  (isFarmRedirectError(error) || isFarmNotFoundError(error))))
            ) {
              lateNavigation = error;
            }
          },
        });
      });
    }

    if (streaming.web && this.rendererRuntime.renderToReadableStream) {
      const stream = await this.rendererRuntime.renderToReadableStream(
        element,
        rendererRenderOptions(),
      );
      return await readFarmRendererWebStream(stream);
    }

    return await this.rendererRuntime.renderToString(element, rendererRenderOptions());
  }

  /**
   * The HTML of a page for a navigation up to its slow content, and the `rest` as React completes
   * it. Content that is ready with the shell is part of it. All of the page is when `fits` refuses
   * the shell. As in a document, a late redirect() or notFound() ends the page with its recovery.
   */
  private async renderElementToNavigationStream(
    element: unknown,
    pathname: string,
    fits: (shell: string) => boolean,
  ): Promise<{ html: string; rest?: ReadableStream<string> }> {
    const renderToPipeableStream = this.rendererRuntime.renderToPipeableStream!;
    const nonce = _resolveCurrentCspNonce();
    return await new Promise((resolve, reject) => {
      const decoder = new StringDecoder("utf8");
      let html = "";
      let streaming = false;
      let complete = false;
      let cancelled = false;
      let lateNavigation: unknown;
      let controller!: ReadableStreamDefaultController<string>;
      const rest = new ReadableStream<string>({
        start(created) {
          controller = created;
        },
        cancel(reason) {
          cancelled = true;
          stream.abort?.(reason);
        },
      });
      const endFlush = () => {
        if (!streaming) {
          // A redirect() or notFound() from before anything was sent still decides the response.
          if (complete || lateNavigation !== undefined || !fits(html)) return;
          streaming = true;
          resolve({ html, rest });
        } else if (html && !cancelled) controller.enqueue(html);
        html = "";
      };
      const writable = new Writable({
        write(chunk, _encoding, callback) {
          html += Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk);
          callback();
        },
        final: (callback) => {
          callback();
          if (!streaming) return resolve({ html });
          endFlush();
          if (cancelled) return;
          Promise.resolve(
            lateNavigation === undefined
              ? ""
              : this.createLateNavigationRecoveryHTML(lateNavigation, pathname, nonce || ""),
          ).then(
            (recovery) => {
              if (cancelled) return;
              if (recovery) controller.enqueue(recovery);
              controller.close();
            },
            (error) => controller.error(error),
          );
        },
      });
      // React calls it after each flush it writes.
      (writable as Writable & { flush?: () => void }).flush = endFlush;
      const stream = renderToPipeableStream(element, {
        nonce,
        formState: getFarmFormState(),
        progressiveChunkSize: Number.MAX_SAFE_INTEGER,
        onShellReady() {
          // React reports a page without slow content as complete right after.
          setImmediate(() => stream.pipe(writable));
        },
        onAllReady() {
          complete = true;
        },
        onShellError: reject,
        onError(error) {
          if (cancelled) return;
          if (isFarmRedirectError(error) || isFarmNotFoundError(error)) {
            lateNavigation ??= error;
            if (!streaming) reject(error);
          }
          // The browser renders the content that failed.
          else if (streaming) logger.error(`SSR streaming error: ${error}`);
        },
      });
    });
  }

  /**
   * Buffered render carrying document-head markup for renderers that emit it
   * during render (e.g. <svelte:head>). Other renderers return an empty head.
   */
  private async renderElementToDocumentParts(
    element: unknown,
    options: { rejectLateNavigation?: boolean } = {},
  ): Promise<{ html: string; head: string }> {
    if (this.rendererRuntime.renderToStringWithHead) {
      const rendered = await this.rendererRuntime.renderToStringWithHead(
        element,
        rendererRenderOptions(),
      );
      return { html: rendered.html, head: markFarmRenderedHead(rendered.head || "") };
    }
    // Render to completion through the streaming renderer where there is one, so a
    // component that suspends (data hooks, lazy imports) resolves instead of failing
    // React's synchronous renderToString. Production buffers the same stream.
    const { head, body } = takeFarmHoistedHead(
      await this.renderElementToCompleteHTML(element, options),
      true,
    )!;
    return { html: body, head };
  }

  /** Islands mode sends large prop values once, keyed by content (RFC 0003). */
  private islandValues(): boolean {
    return (
      resolveFarmServerComponentsMode(readFarmServerComponentsConfig(this.config)) === "islands"
    );
  }

  /**
   * The page's element. Only React renders an async component, so for any other renderer Farm
   * awaits an async page itself and hands the renderer what it returned, as the production
   * server does. A `page.md` page is one: it compiles its Markdown on first render.
   */
  private async createPageElement(PageComponent: unknown, pageProps: unknown): Promise<any> {
    const runtime = this.rendererRuntime;
    if (
      isReactRenderer(this.config.renderer) ||
      typeof PageComponent !== "function" ||
      PageComponent.constructor?.name !== "AsyncFunction"
    ) {
      return runtime.createElement(PageComponent, pageProps);
    }
    const result = await (PageComponent as (props: unknown) => Promise<unknown>)(pageProps);
    return runtime.isValidElement(result)
      ? result
      : runtime.createElement(runtime.Fragment, null, result);
  }

  /**
   * Render the route tree used by client navigation without producing a second
   * document response. Layout markers let the browser preserve the longest
   * common shell and replace only the first changed boundary.
   */
  async renderNavigationFragment(input: FarmNavigationFragmentInput): Promise<string> {
    return (await this.renderNavigationFragmentWithHead(input)).html;
  }

  /** The fragment and the head tags that the page and all its layouts render themselves. */
  async renderNavigationFragmentWithHead(
    input: FarmNavigationFragmentInput,
  ): Promise<FarmNavigationFragment> {
    await this.initialize();
    if (this.viteServer) await this.applyRendererAppSetup();
    setFarmBasePath(this.config.basePath);
    this.publishSearchPreserveRoutes();
    setFarmTrailingSlashPreference(this.config.trailingSlash);
    let element = await this.createPageElement(input.PageComponent, input.pageProps);
    // The router shows loading.tsx, and a streamed page takes its place once it has a shell.
    if (input.LoadingComponent && !input.stream) {
      element = this.rendererRuntime.createElement(
        this.rendererRuntime.Suspense,
        {
          fallback: this.rendererRuntime.createElement(input.LoadingComponent, {
            params: input.params,
            path: (input.pageProps as any).path,
          }),
        },
        element,
      );
    }
    if (input.pageShouldHydrate && !input.layoutShouldHydrate) {
      element = this.wrapClientGraph(element);
    } else if (
      input.layoutShouldHydrate &&
      !input.pageShouldHydrate &&
      this.rendererRuntime.isolateServerPageGraph
    ) {
      // As in renderPage: the layout keeps this page as server HTML, so its islands stay islands,
      // unless the page renders as a server tree the layout's root rebuilds.
      element = await this.isolateServerPage(element, input.serverTree === true);
    }
    element = await this.createPageBoundary(element, {
      pageShouldHydrate: input.pageShouldHydrate,
      layoutShouldHydrate: input.layoutShouldHydrate,
      islandStrategy: input.islandStrategy,
    });

    const sharedCount = Math.max(0, Math.min(input.layoutStartIndex ?? 0, input.layouts.length));
    // Page data names a layout chain that hydrates by its patterns, without parameter values. A
    // dynamic layout tree may have a new key.
    const dynamicTreeIndex = input.layouts.findIndex(
      (layout, index) => index < sharedCount && layout.serverTree && layout.pattern.includes("["),
    );
    const layoutStartIndex = dynamicTreeIndex === -1 ? sharedCount : dynamicTreeIndex;
    // Render the changed subtree under its actual providers, then keep only its markup.
    // A per-render tag cannot collide with markup from a layout or the page.
    const rendersEveryLayout = Boolean(
      this.reactRenderer || this.rendererRuntime.renderToStringWithHead || input.refresh,
    );
    const fragmentTag =
      rendersEveryLayout && layoutStartIndex > 0 ? "farm-fragment-" + createFarmFlushToken() : null;
    const renderFrom = rendersEveryLayout ? 0 : sharedCount;
    const slotsOf = (pattern: string) =>
      (input.slots || []).filter(
        (slot) => (slot.ownerDirectory ?? slot.ownerPattern) === pattern && slot.module.default,
      );
    const createSlot = async (slot: FarmNavigationFragmentSlot) => {
      let slotElement = this.rendererRuntime.createElement(slot.module.default, slot.props);
      if (slot.shouldHydrate !== false) {
        slotElement = this.wrapClientGraph(await this.wrapIslandIntegrationProviders(slotElement));
      } else if (input.layoutShouldHydrate && this.rendererRuntime.isolateServerPageGraph) {
        slotElement = await this.isolateServerPage(slotElement, false);
      }
      return this.rendererRuntime.createElement(
        "div",
        {
          id: slot.containerId,
          "data-farm-route-slot": slot.name,
          "data-farm-slot-owner": slot.ownerPattern,
        },
        slotElement,
      );
    };
    // The layouts the browser keeps show this page's slots, which go beside the outlet.
    const keptSlotTags: string[] = [];
    for (let index = input.layouts.length - 1; index >= renderFrom; index--) {
      if (fragmentTag && index === layoutStartIndex - 1) {
        element = this.rendererRuntime.createElement(fragmentTag, null, element);
      }
      const layout = input.layouts[index]!;
      const LayoutComponent = layout.module.default;
      if (!LayoutComponent) continue;
      const slotProps: Record<string, unknown> = {};
      for (const slot of slotsOf(layout.pattern)) {
        slotProps[slot.name] = await createSlot(slot);
        if (!fragmentTag || index >= layoutStartIndex) continue;
        const slotTag = `${fragmentTag}-slot-${keptSlotTags.length}`;
        keptSlotTags.push(slotTag);
        slotProps[slot.name] = this.rendererRuntime.createElement(
          slotTag,
          null,
          slotProps[slot.name],
        );
      }
      const outlets = { children: element, ...slotProps };
      element =
        index >= layoutStartIndex && input.layoutShouldHydrate && layout.serverTree
          ? await this.renderLayoutTree(
              LayoutComponent,
              { params: input.params },
              outlets,
              layout.pattern,
            )
          : this.rendererRuntime.createElement(LayoutComponent, {
              params: input.params,
              ...outlets,
            });
      element = this.createLayoutBoundary(
        layout.pattern,
        element,
        input.layoutShouldHydrate
          ? undefined
          : { key: getFarmDynamicLayoutKey(layout.pattern, input.params) },
      );
    }

    if (input.pageShouldHydrate && !input.layoutShouldHydrate && this.reactRenderer) {
      element = this.reactRenderer.markLayoutPosition(element);
    }
    if (input.layoutShouldHydrate) {
      element = this.wrapClientGraph(element);
    }

    element = await this.wrapWithIntegrationProviders(element);
    let html: string;
    let head: string;
    let rest: ReadableStream<string> | undefined;
    if (input.stream) {
      ({ html, rest } = await this.renderElementToNavigationStream(
        element,
        String(input.pageProps.path ?? ""),
        // A layout can show its page inside a boundary, whose content is not in the shell.
        (shell) => !fragmentTag || shell.includes(`<${fragmentTag}>`),
      ));
      head = readFarmRenderedHead(html);
    } else if (this.rendererRuntime.renderToStringWithHead) {
      ({ html, head } = await this.renderElementToDocumentParts(element));
    } else {
      html = await this.renderElementToCompleteHTML(element, { rejectLateNavigation: true });
      head = readFarmRenderedHead(html);
    }
    if (fragmentTag) {
      return {
        html: takeFarmNavigationOutlet(html, fragmentTag, keptSlotTags),
        head,
        documentShell: input.refresh
          ? takeFarmDocumentShell(html, fragmentTag, keptSlotTags)
          : undefined,
        rest,
      };
    }
    // Other renderers render no layout above the outlet, so its slots render by themselves.
    let slots = "";
    for (const layout of input.layouts.slice(0, renderFrom)) {
      for (const slot of slotsOf(layout.pattern)) {
        slots += await this.renderElementToCompleteHTML(
          await this.wrapWithIntegrationProviders(await createSlot(slot)),
          { rejectLateNavigation: true },
        );
      }
    }
    return { html: html + slots, head, rest };
  }

  /** The hydration plan an app page reads its layouts from, which production bakes in. */
  private planDocumentLayouts(
    routeManifest: ReturnType<RouteManager["generateClientManifest"]>,
    layouts: ReadonlyArray<{ pattern: string; modulePath: string }>,
  ) {
    return layouts.map((layout) => {
      const entry = routeManifest.layouts.find((candidate) => candidate.pattern === layout.pattern);
      return {
        pattern: layout.pattern,
        modulePath: layout.modulePath,
        shouldHydrate: entry?.shouldHydrate === true,
        islandStrategy: entry?.islandStrategy ?? null,
        serverTree: entry?.serverTree === true,
        islands: entry?.hasIsolatedClientBoundaries === true,
      };
    });
  }

  /** The boot data an app page has, for a document whose page is none: a docs or status page. */
  private renderDocumentBootstrap(
    routeManifest: ReturnType<RouteManager["generateClientManifest"]>,
    layouts: ReturnType<ServerRenderer["planDocumentLayouts"]>,
    page: {
      pathname: string;
      props: Record<string, unknown>;
      /** The page's module, or "" for a page that stays server HTML. */
      pageModule: string;
      pageShouldHydrate: boolean;
      islands: boolean;
      islandStrategy: string;
    },
  ): string {
    const root = this.config.root || process.cwd();
    const shouldHydrateLayout = layouts.some((layout) => layout.shouldHydrate);
    const clientLayouts = layouts.map((layout) => ({
      pattern: layout.pattern,
      modulePath: toViteModuleId(layout.modulePath, root),
      shouldHydrate: layout.shouldHydrate,
      islandStrategy: layout.islandStrategy,
      ...(layout.islands ? { hasIsolatedClientBoundaries: true } : {}),
      // The browser rebuilds this layout from its tree, not its module.
      ...(shouldHydrateLayout && layout.serverTree ? { serverTree: true } : {}),
    }));
    const globalHref = this.devGlobalStylesheetHref();
    const clientManifest = createFarmDevClientManifest(routeManifest, {
      sharedAssets: [
        ...this.devGlobalStylesheetAssets(globalHref),
        ...this.collectDevStyleHrefs(globalHref).map((href) => ({
          tag: "link",
          attrs: { rel: "stylesheet", href },
        })),
      ],
      boot: { layoutPatterns: layouts.map((layout) => layout.pattern) },
    });
    const i18nSnapshot = getFarmI18nClientSnapshot();
    return `<script>
window.__FARM_PROPS__ = ${serializeInlineValue(page.props)};
window.__FARM_ROUTE_SLOTS__ = [];
window.__FARM_DEPLOYMENT_ID__ = ${serializeInlineValue(this.getDeploymentId())};
window.__FARM_PATH__ = ${serializeInlineValue(page.pathname)};
window.__FARM_IS_CLIENT__ = ${JSON.stringify(page.pageShouldHydrate)};
window.__FARM_PAGE_SHOULD_HYDRATE__ = ${JSON.stringify(page.pageShouldHydrate)};
window.__FARM_LAYOUT_SHOULD_HYDRATE__ = ${JSON.stringify(shouldHydrateLayout)};
window.__FARM_LAYOUTS__ = ${serializeInlineValue(clientLayouts)};
window.__FARM_SHOULD_HYDRATE__ = ${JSON.stringify(page.pageShouldHydrate || shouldHydrateLayout || page.islands)};
window.__FARM_HAS_ISOLATED_CLIENT_BOUNDARIES__ = ${JSON.stringify(page.islands)};
window.__FARM_ISLAND_STRATEGY__ = ${serializeInlineValue(page.islandStrategy)};
window.__FARM_PAGE_MODULE__ = ${serializeInlineValue(page.pageModule)};
window.__FARM_LOADING_MODULE__ = null;
window.__FARM_ERROR_PAGES__ = [];
window.__FARM_MANIFEST__ = ${serializeInlineValue(clientManifest)};
window.__FARM_INTEGRATION_API_MANIFEST__ = ${serializeInlineValue(getRegisteredIntegrationAPIManifest())};
window.__FARM_I18N__ = ${i18nSnapshot ? serializeInlineValue(i18nSnapshot) : "null"};
</script>`;
  }

  /**
   * An error or not-found page inside its layouts (status-page.ts). When something in it runs in
   * the browser, it renders with an app page's boundaries, and `bootstrap` writes the boot data
   * that hydrates it. Production renders the same page (renderFarmStatusPage in
   * nitro/universal-build.ts).
   */
  private async renderStatusPage(
    element: unknown,
    page: { key: string; modulePath: string },
    layouts: ReadonlyArray<{ pattern: string; modulePath: string }>,
    params: Record<string, string>,
  ): Promise<{
    element: unknown;
    bootstrap: ((pathname: string, props: Record<string, unknown>) => string) | null;
    route: FarmStatusRoute | null;
  }> {
    const modules = await Promise.all(
      layouts.map((layout) => this.routeManager.loadLayoutModule(layout.modulePath)),
    );
    const routeManifest = this.routeManager.generateClientManifest(this.config.root);
    const plannedLayouts = this.planDocumentLayouts(routeManifest, layouts);
    const metadata = this.routeManager.getStatusPagePlan(page.modulePath, this.config.root);
    const plan = {
      key: page.key,
      shouldHydrate: metadata?.shouldHydrate === true,
      islandStrategy: metadata?.islandStrategy,
      islands: metadata?.hasIsolatedClientBoundaries === true,
      serverTree: usesFarmServerTree(metadata),
    };
    const treeLayouts = plannedLayouts.map((layout, index) => ({
      ...layout,
      Component: modules[index]?.default,
    }));
    const route = createFarmStatusRoute(plan, treeLayouts);
    if (!route) {
      for (let index = modules.length - 1; index >= 0; index--) {
        const LayoutComponent = modules[index]!.default;
        if (!LayoutComponent) continue;
        element = this.rendererRuntime.createElement(LayoutComponent, {
          children: element,
          params,
        });
      }
      return {
        element: await this.wrapWithIntegrationProviders(element),
        bootstrap: null,
        route,
      };
    }
    const islandsMode = Boolean(islands && this.islandValues());
    const { reactRenderer } = this;
    const tree = await createFarmStatusTree(
      {
        createElement: (type, props, ...children) =>
          this.rendererRuntime.createElement(type, props, ...children),
        wrapClientGraph: (node) => this.wrapClientGraph(node),
        wrapIslandProviders: (node) => this.wrapIslandIntegrationProviders(node),
        isolateServerPage: (node) =>
          this.rendererRuntime.isolateServerPageGraph ? this.isolateServerPage(node, false) : node,
        renderServerTree: (node) =>
          this.rendererRuntime.isolateServerPageGraph ? this.isolateServerPage(node, true) : node,
        markPage: reactRenderer
          ? (boundary) => reactRenderer.markPagePosition(boundary)
          : undefined,
        markLayout: reactRenderer ? (node) => reactRenderer.markLayoutPosition(node) : undefined,
      },
      {
        element,
        plan,
        route,
        params,
        layouts: treeLayouts,
        renderServerTreeLayout: (Layout, props, outlets, pattern) =>
          this.renderLayoutTree(Layout, props, outlets, pattern),
        layoutKey: (pattern) =>
          (islandsMode ? getFarmLayoutKey : getFarmDynamicLayoutKey)(pattern, params),
      },
    );
    // The clicks and submits made before it hydrates are held, as on an app page.
    const hydratesRoot = route.page || treeLayouts.some((layout) => layout.shouldHydrate);
    const holdScript = createPreHydrationClickQueueScript(
      hydratesRoot || !islandsMode ? "document" : "islands",
    );
    return {
      element: await this.wrapWithIntegrationProviders(tree),
      route,
      bootstrap: (pathname, props) =>
        holdScript +
        this.renderDocumentBootstrap(routeManifest, plannedLayouts, {
          pathname,
          props: { __farmStatus: route, ...props },
          pageModule: route.page ? toViteModuleId(page.modulePath, this.config.root) : "",
          pageShouldHydrate: route.page,
          islands: route.islands,
          islandStrategy: route.strategy,
        }),
    };
  }

  /**
   * A built-in docs runtime page (`docs.entry`, no adapter) under layouts that hydrate, or whose
   * client components are islands: the docs runtime's document with the layout chain
   * rendered around its body, and the client that hydrates it with the boot data an app page has. Production renders the same tree
   * (wrapFarmDocsResponseWithLayouts in nitro/universal-build.ts, with docs-layout-tree.ts).
   * Any other docs response is sent as it is.
   */
  async wrapDocsResponseWithLayouts(request: Request, response: Response): Promise<Response> {
    if (
      request.method === "HEAD" ||
      response.headers.has("x-farm-docs-adapter") ||
      !response.headers.get("content-type")?.toLowerCase().includes("text/html")
    ) {
      return response;
    }
    await this.initialize();
    if (this.viteServer) await this.applyRendererAppSetup();
    const pathname = new URL(request.url).pathname;
    const root = this.config.root || process.cwd();
    const matched = this.routeManager.matchRoute(pathname);
    const routeManifest = this.routeManager.generateClientManifest(this.config.root);
    const islandsMode = Boolean(islands && this.islandValues());
    const layouts = this.planDocumentLayouts(routeManifest, matched.layouts);
    if (!farmDocsLayoutsWrapPage(layouts)) return response;
    const shouldHydrateLayout = layouts.some((layout) => layout.shouldHydrate);
    const hasIsolatedClientBoundaries = layouts.some((layout) => layout.islands);
    const source = await response.text();
    const bodyMatch = /<body([^>]*)>([\s\S]*?)<\/body>/i.exec(source);
    if (!bodyMatch) {
      return new Response(source, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }

    const modules = await Promise.all(
      layouts.map((layout) => this.routeManager.loadLayoutModule(layout.modulePath)),
    );
    const treeLayouts = layouts.map((layout, index) => ({
      ...layout,
      Component: modules[index]?.default,
    }));
    const islandStrategy = resolveFarmDocsLayoutIslandStrategy(treeLayouts);
    const tree = await createFarmDocsLayoutTree(this.rendererRuntime, {
      pageHtml: bodyMatch[2]!,
      layouts: treeLayouts,
      params: matched.params,
      renderServerTreeLayout: (Layout, props, outlets, pattern) =>
        this.renderLayoutTree(Layout, props, outlets, pattern),
      layoutKey: (pattern) =>
        (islandsMode ? getFarmLayoutKey : getFarmDynamicLayoutKey)(pattern, matched.params),
    });
    // Only a layout that hydrates renders as one client root; otherwise its client components
    // render as islands, as on an app page.
    const rendered = await this.renderElementToDocumentParts(
      this.rendererRuntime.createElement(
        "div",
        { id: "root" },
        await this.wrapWithIntegrationProviders(
          shouldHydrateLayout ? this.wrapClientGraph(tree) : tree,
        ),
      ),
    );
    const rootMarkup = placeFarmDocsLayoutRoot(rendered.html);

    const styleHrefs = this.collectDevStyleHrefs(this.devGlobalStylesheetHref());
    // The docs page is no app page: the client hydrates the layouts around its HTML, or their
    // islands.
    const bootstrapScript = this.renderDocumentBootstrap(routeManifest, layouts, {
      pathname,
      props: { params: matched.params },
      pageModule: "",
      pageShouldHydrate: false,
      islands: hasIsolatedClientBoundaries,
      islandStrategy,
    });
    // Renderer-emitted head markup (<svelte:head>) goes last: the docs page's <title> comes first.
    const head = [
      ...this.collectDevStyleLinks(styleHrefs),
      `<script type="module" src="/@vite/client"></script>`,
      source.includes("window._$HY") ? "" : this.rendererRuntime.generateHydrationScript?.(),
      bootstrapScript,
    ]
      .filter(Boolean)
      .map((markup) => stampFarmCspNonce(markup!))
      .concat(rendered.head || [])
      .join("\n  ");
    // The docs runtime loads the client entry itself when it mounts search.
    const clientScript = source.includes('src="/@farm/client.js"')
      ? ""
      : `\n  ${stampFarmCspNonce(`<script type="module" src="/@farm/client.js"></script>`)}`;
    const html = source
      .replace(bodyMatch[0], () => `<body${bodyMatch[1]}>${rootMarkup}${clientScript}</body>`)
      .replace(/<\/head>/i, () => `  ${head}\n</head>`);
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("etag");
    return new Response(html, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  async runWithRequestContext<T>(request: Request, fn: () => T | Promise<T>): Promise<T> {
    return _runWithCurrentRequest(request, () =>
      this.i18nRuntime?.config.enabled
        ? _runWithFarmI18nRequest(this.i18nRuntime, request, fn, {
            redirect: false,
          })
        : fn(),
    );
  }

  async resolveRouteContext(input: {
    request: Request;
    rawRequest?: FarmRequest;
    params: Record<string, string>;
    search: Record<string, string | string[] | undefined>;
    path: string;
  }): Promise<unknown> {
    return resolveFarmRouteContext(this.config, input);
  }

  /**
   * Load SSG manifest from build output
   */
  private loadSSGManifest(): void {
    const manifestPath = path.join(this.config.root, this.config.outDir, "__ssg_manifest.json");
    let content: string;

    try {
      content = fs.readFileSync(manifestPath, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }

      throw new Error(
        `Failed to read SSG manifest at ${manifestPath}: ${formatSSGManifestError(error)}`,
      );
    }

    this.ssgManifest = parseSSGManifest(content, manifestPath);
    this.ssgPages = indexSSGPages(this.ssgManifest);
    logger.info(`Loaded SSG manifest: ${this.ssgManifest.length} pages`);
  }

  /**
   * Check if a path should be served from SSG cache
   */
  private async shouldServeSSG(pathname: string): Promise<SSGPage | null> {
    const ssgPage = this.ssgPages.get(pathname === "/" ? "/" : pathname.replace(/\/$/, ""));
    if (!ssgPage) return null;

    const cached = await this.getCachedSSGPage(pathname);
    if (cached && (await this.dataCache.isStaleAsync(cached))) {
      // Stale - needs revalidation (serve stale, regenerate in background)
      this.regenerateSSGPage(ssgPage);
    }

    return ssgPage;
  }

  private getSSGCacheKey(urlPath: string): string {
    return createFarmCacheKey(["ssg", normalizeRevalidatePath(urlPath)]);
  }

  private getPPRCacheKey(pathname: string, search = "", locale = "", origin = ""): string {
    // A shell embeds its deployment's ID, and a shared cache adapter outlives a deployment, so
    // each deployment keys its own shells, as in production.
    const key = ["ppr", locale, normalizeRevalidatePath(pathname), search, this.getDeploymentId()];
    return createFarmCacheKey(origin ? [...key, origin] : key);
  }

  private getCachedSSGPage(urlPath: string) {
    return this.dataCache.getEntryAsync<CachedSSGPage>(this.getSSGCacheKey(urlPath), {
      allowStale: true,
    });
  }

  private async cacheSSGPage(
    page: SSGPage,
    html: string,
    options: { document: boolean; createdAt?: number },
  ): Promise<void> {
    await this.dataCache.setAsync(
      this.getSSGCacheKey(page.urlPath),
      { html, document: options.document },
      {
        createdAt: options.createdAt,
        paths: [page.urlPath],
        tags: ["ssg"],
        revalidate: page.revalidate ?? false,
      },
    );
  }

  private getCachedPPRShell(pathname: string, search: string, locale = "", origin = "") {
    return this.dataCache.pprShellCache.getEntryAsync<CachedPPRShell>(
      this.getPPRCacheKey(pathname, search, locale, origin),
    );
  }

  private getPPRShellWriteOptions(options: PPRShellCacheOptions): FarmCacheSetOptions {
    return {
      // revalidatePath() takes the route path (`/pricing`), as the docs show, while the shell
      // answers the public one (`/console/fr/pricing`): either clears it, as in production.
      paths: [...new Set([options.pathname, this.routeManager.toRoutePathname(options.pathname)])],
      tags: ["ppr"],
      revalidate: options.revalidate ?? false,
    };
  }

  private async cachePPRShell(
    options: PPRShellCacheOptions,
    html: string,
    /** Started before the render, so an invalidation during it leaves the shell stale. */
    write?: FarmCacheWrite,
    cookieIndependent = false,
  ): Promise<void> {
    const key = this.getPPRCacheKey(
      options.pathname,
      options.search,
      options.locale,
      options.origin,
    );
    const stored = await (
      write ??
      (await this.dataCache.pprShellCache.startWriteAsync(this.getPPRShellWriteOptions(options)))
    ).commit(key, { html, ...(cookieIndependent ? { cookieIndependent: true } : {}) });
    if (stored && hasActiveFarmEvents()) {
      emitFarmEvent({
        type: "ppr.shell.cached",
        route: options.pathname,
        key,
        revalidate: options.revalidate,
      });
    }
  }

  private getPPRShellBypassReason(
    req: FarmRequest,
    middlewareMap: Map<string, any>,
    middlewareContext: Map<string, any>,
    pluginExposedContext: Map<string, any>,
  ): string | undefined {
    if (this.security.csp && this.security.csp.nonce) {
      return "csp-nonce";
    }

    const method = (req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return "method";
    }

    if (req.headers.authorization) {
      return "authorization";
    }

    if (hasRequestHeader(req, "x-farm-ppr-refresh")) {
      return "refresh";
    }

    if (middlewareMap.size > 0) {
      return "middleware-data";
    }

    if (middlewareContext.size > 0) {
      return "middleware-context";
    }

    if (pluginExposedContext.size > 0) {
      return "plugin-context";
    }

    return undefined;
  }

  private getPPRHeaders(status: "hit" | "miss" | "bypass", revalidate?: number) {
    const headers: Record<string, string> = {
      "X-Farm-PPR": status,
    };

    if (status === "bypass") {
      headers["Cache-Control"] = "private, no-store";
      return headers;
    }

    if (typeof revalidate === "number" && revalidate > 0) {
      headers["Cache-Control"] = `s-maxage=${revalidate}, stale-while-revalidate`;
    }

    return headers;
  }

  private serveCachedPPRShell(
    req: FarmRequest,
    res: FarmResponse,
    shell: CachedPPRShell,
    revalidate?: number,
  ): void {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    for (const [key, value] of Object.entries(this.getPPRHeaders("hit", revalidate))) {
      res.setHeader(key, value);
    }
    // A stored shell read no request state, so a visitor's cookies cannot change it, but the
    // response to a request with cookies stays out of shared caches. The deployment cookie names
    // a release, not a visitor.
    if (withoutFarmDeploymentCookie(req.headers.cookie)) {
      res.setHeader("Cache-Control", "private, no-store");
    }
    res.write(shell.html);
    res.end();
  }

  /**
   * Regenerate an SSG page in the background (ISR)
   */
  private async regenerateSSGPage(page: SSGPage): Promise<void> {
    try {
      // This runs in the background - don't await
      setImmediate(async () => {
        try {
          const mod = await this.routeManager.loadRouteModule(page.filePath);
          if (!mod?.default) return;

          const { route, layouts } = this.routeManager.matchRoute(page.urlPath);
          const layoutModules = await Promise.all(
            layouts.map((l) => this.routeManager.loadLayoutModule(l.modulePath)),
          );
          const routeManifest = this.routeManager.generateClientManifest(this.config.root);

          const PageComponent = mod.default;
          const pageProps = {
            params: page.params,
            searchParams: createFarmSearchParams({}),
            path: page.urlPath,
          };

          let pageElement: any = await this.createPageElement(PageComponent, pageProps);
          const pageMetadata = routeManifest.routes.find(
            (entry) => entry.pattern === route?.pattern,
          ) ?? {
            shouldHydrate: false,
            islandStrategy: null,
          };
          const layoutMetadata = layouts.map(
            (layout) =>
              routeManifest.layouts.find((entry) => entry.pattern === layout.pattern) ?? {
                shouldHydrate: false,
                islandStrategy: null,
              },
          );
          const layoutShouldHydrate = layoutMetadata.some((metadata) => metadata.shouldHydrate);
          pageElement = await this.createPageBoundary(pageElement, {
            pageShouldHydrate: pageMetadata.shouldHydrate,
            layoutShouldHydrate,
            islandStrategy: pageMetadata.islandStrategy,
          });

          for (let i = layoutModules.length - 1; i >= 0; i--) {
            const layoutModule = layoutModules[i];
            const LayoutComponent = layoutModule.default;
            pageElement = this.rendererRuntime.createElement(LayoutComponent, {
              children: pageElement,
              params: page.params,
            });
            pageElement = this.createLayoutBoundary(
              layouts[i]!.pattern,
              pageElement,
              layoutShouldHydrate
                ? undefined
                : { key: getFarmDynamicLayoutKey(layouts[i]!.pattern, page.params) },
            );
          }

          if (pageMetadata.shouldHydrate && !layoutShouldHydrate && this.reactRenderer) {
            pageElement = this.reactRenderer.markLayoutPosition(pageElement);
          }
          // Render as a request does, so a page the stream renders (one that suspends or has an
          // async component) regenerates, and head markup the renderer emits stays.
          const { html, head: rendererHead } = await this.renderElementToDocumentParts(
            await this.wrapWithIntegrationProviders(pageElement),
          );

          // Resolve metadata so the regenerated document keeps its title and
          // meta/OG tags instead of falling back to the framework default
          // ("Farm.js App"). Without this, a static route served from the ISR
          // cache loses its metadata after the first revalidation (issue #1018).
          const mergedMetadata = await this.resolveRouteMetadata({
            layoutModules,
            routeModule: mod,
            pageProps: pageProps as unknown as PageProps,
            pathname: page.urlPath,
          });
          const { title, tags, hasFavicon, hasExplicitTitle } = renderMetadataHead(mergedMetadata);
          // As on a request, a renderer-emitted <title> replaces the fallback title.
          const titleTag =
            !hasExplicitTitle && /<title[\s>]/i.test(rendererHead) ? "" : `<title>${title}</title>`;
          const metadataHead = `${
            hasFavicon ? "" : `${renderFarmFallbackIconLink(this.config)}\n  `
          }${titleTag}${tags}${rendererHead}`;
          // No request drives a background regeneration, so the cached document's
          // hreflang alternates resolve against metadataBase only.
          const fullDocument = this.createFullHTML(
            html,
            pageMetadata.shouldHydrate === true,
            page.urlPath,
            metadataHead,
            { metadata: mergedMetadata },
          );

          await this.cacheSSGPage(page, fullDocument, { document: true });

          logger.info(`ISR: Regenerated ${page.urlPath}`);
        } catch (error) {
          logger.error(`ISR regeneration failed for ${page.urlPath}: ${error}`);
        }
      });
    } catch (error) {
      logger.error(`ISR trigger failed: ${error}`);
    }
  }

  /**
   * Serve a pre-rendered SSG page
   */
  private async serveSSGPage(req: FarmRequest, res: FarmResponse, page: SSGPage): Promise<boolean> {
    // Check cache first (for ISR)
    const cached = await this.getCachedSSGPage(page.urlPath);
    if (cached) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("X-Farm-SSG", "cached");
      if (page.revalidate) {
        res.setHeader("Cache-Control", `s-maxage=${page.revalidate}, stale-while-revalidate`);
      }
      res.write(
        cached.value.document
          ? cached.value.html
          : this.createFullHTML(cached.value.html, false, page.urlPath, undefined, { req }),
      );
      res.end();
      return true;
    }

    // Try to read from file system (production)
    try {
      const htmlPath =
        page.urlPath === "/"
          ? path.join(this.config.root, this.config.outDir, "client", "index.html")
          : path.join(this.config.root, this.config.outDir, "client", page.urlPath + ".html");

      if (fs.existsSync(htmlPath)) {
        const stat = fs.statSync(htmlPath);
        const html = fs.readFileSync(htmlPath, "utf-8");
        await this.cacheSSGPage(page, html, {
          document: true,
          createdAt: stat.mtimeMs,
        });
        const fileCacheEntry = await this.getCachedSSGPage(page.urlPath);
        if (fileCacheEntry && (await this.dataCache.isStaleAsync(fileCacheEntry))) {
          this.regenerateSSGPage(page);
        }

        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("X-Farm-SSG", "file");
        if (page.revalidate) {
          res.setHeader("Cache-Control", `s-maxage=${page.revalidate}, stale-while-revalidate`);
        }
        res.write(html);
        res.end();
        return true;
      }
    } catch (error) {
      logger.error(`Failed to serve SSG page ${page.urlPath}: ${error}`);
    }

    return false;
  }

  /**
   * The pages with `search.preserve`, for the links this render draws (set per render, like the
   * base path, so a routes-file edit applies to the next one). A route manager without the list,
   * such as a partial test double, has none.
   */
  private publishSearchPreserveRoutes(): void {
    _setFarmSearchPreserveRoutes(this.routeManager.getSearchPreserveRoutes?.() ?? []);
  }

  async renderPage(req: FarmRequest, res: FarmResponse): Promise<void> {
    if (!this.rendererRuntime || !this.rendererServerModuleCurrent()) {
      await this.initialize();
    }
    if (this.viteServer && this.config.renderer?.appSetup) {
      await this.applyRendererAppSetup();
    }
    setFarmBasePath(this.config.basePath);
    this.publishSearchPreserveRoutes();
    setFarmTrailingSlashPreference(this.config.trailingSlash);
    const cspNonce = createFarmCspNonce(this.security);
    if (cspNonce) {
      (req as any).__FARM_CSP_NONCE__ = cspNonce;
      const header = getFarmSecurityHeader(this.security, cspNonce)!;
      res.setHeader(header.key, header.value);
    }
    const request = this.createPageRequest(req, res);
    const runtime = this.i18nRuntime;

    if (runtime?.config.enabled) {
      const resolution = runtime.resolveRequest(request);
      const varyHeaders = getFarmLocaleVaryHeaders(runtime.config, resolution);
      for (const header of varyHeaders) appendResponseVary(res, header);
      if (resolution.persist) {
        appendResponseHeader(
          res,
          "Set-Cookie",
          createFarmLocaleCookie(resolution.locale, runtime.config),
        );
      }
      if (resolution.redirect && (request.method === "GET" || request.method === "HEAD")) {
        res.statusCode = 307;
        res.setHeader("Location", resolution.redirect);
        if (varyHeaders.length > 0) res.setHeader("Cache-Control", "private, no-store");
        res.end();
        return;
      }
    }

    return _runWithFarmCspNonce(cspNonce, () =>
      this.runWithRequestContext(request, () => this.renderPageInContext(req, res)),
    );
  }

  /**
   * The Request a page, its layouts, and its server functions read. Its signal aborts when the
   * client goes away before the response finishes, as in production, so rendering that observes
   * it can stop.
   */
  private createPageRequest(req: FarmRequest, res: FarmResponse): Request {
    // One Request per Node request: its body streams from the request once. A second Request
    // over the same stream (the islands action check after a cold module load) found it
    // already disturbed and threw, so the first POST after a start or an edit answered 500.
    const existing = pageRequests.get(req as object);
    if (existing) return existing;
    const request = this.createPageRequestOnce(req, res);
    pageRequests.set(req as object, request);
    return request;
  }

  private createPageRequestOnce(req: FarmRequest, res: FarmResponse): Request {
    // A caller driving the renderer without Node streams (a test double) has no close events.
    const observable =
      typeof (req as { once?: unknown }).once === "function" &&
      typeof (res as { once?: unknown }).once === "function";
    return createWebRequestFromFarmRequest(req, {
      trustProxy: this.config.server?.trustProxy,
      signal: observable
        ? createFarmNodeRequestAbortSignal(
            req as Parameters<typeof createFarmNodeRequestAbortSignal>[0],
            res as Parameters<typeof createFarmNodeRequestAbortSignal>[1],
          )
        : undefined,
    });
  }

  private async renderPageInContext(req: FarmRequest, res: FarmResponse): Promise<void> {
    const renderStartTime = Date.now();
    let pathname = "/";
    let params: Record<string, string> = {};
    let layouts: Array<{ modulePath: string; pattern: string }> = [];
    let routeSlots: MatchedRouteSlot[] = [];
    let searchParamsObject: Record<string, string | string[] | undefined> = {};
    let middlewareMap: Map<string, any> = EMPTY_DEV_MAP;
    let middlewareContext: Map<string, any> = EMPTY_DEV_MAP;
    let pluginExposedContext: Map<string, any> = EMPTY_DEV_MAP;
    let errorBoundaries: Array<{ modulePath: string; pattern: string }> = [];
    let pprRefreshRoute: string | null = null;

    const completeRender = (status = res.statusCode || 200, route = pathname) => {
      if (hasActiveFarmEvents()) {
        emitFarmEvent({
          type: "render.complete",
          route,
          pathname,
          status,
          durationMs: Date.now() - renderStartTime,
        });
      }
    };
    // A shell started before the page reads its data: revalidatePath() during the render leaves
    // the stored shell stale (see FarmDataCache.startWriteAsync).
    let pprShellWrite: FarmCacheWrite | undefined;

    try {
      const url = _resolveCachedFarmRequestURL(req, { trustProxy: this.config.server?.trustProxy });
      pathname = url.pathname;
      if (hasActiveFarmEvents()) {
        emitFarmEvent({ type: "render.start", route: pathname, pathname });
      }
      searchParamsObject = url.search ? searchParamsToObject(url.searchParams) : {};

      const metadataRouteMatch = this.routeManager.matchMetadataRoute(pathname);
      if (metadataRouteMatch) {
        await this.renderMetadataRoute(req, res, metadataRouteMatch);
        completeRender(res.statusCode || 200, pathname);
        return;
      }

      // Generated agent files answer at the path routes see, as root llms.ts, robots.ts, and
      // sitemap.ts do and as production serves them: /console/llms.txt under basePath "/console".
      const routePathname = this.routeManager.toRoutePathname(pathname);
      const generatedLlmsKind = this.getGeneratedLlmsKind(routePathname);
      if (generatedLlmsKind) {
        await this.renderGeneratedLlmsTxt(req, res, generatedLlmsKind);
        completeRender(res.statusCode || 200, pathname);
        return;
      }

      if (routePathname === "/robots.txt" && this.getAgentCrawlers().enabled) {
        await this.renderGeneratedRobotsTxt(req, res);
        completeRender(res.statusCode || 200, pathname);
        return;
      }

      if (routePathname === "/sitemap.xml" && this.getAgentSitemap().enabled) {
        await this.renderGeneratedSitemap(req, res);
        completeRender(res.statusCode || 200, pathname);
        return;
      }

      const metadataImageMatch = this.routeManager.matchMetadataImage(pathname);
      if (metadataImageMatch) {
        await this.renderMetadataImage(req, res, {
          pathname,
          searchParamsObject,
          ...metadataImageMatch,
        });
        completeRender(res.statusCode || 200, pathname);
        return;
      }

      if (req.__FARM_NOT_FOUND__) {
        if (hasActiveFarmEvents()) emitFarmEvent({ type: "route.notFound", pathname });
        await this.render404(req, res);
        completeRender(res.statusCode);
        return;
      }

      const match = this.routeManager.matchRoute(pathname);
      // A browser holding another deployment's page is refused before an action runs or the
      // document refreshes its deployment cookie, as in production.
      const deploymentMismatch = match.route ? this.getDeploymentMismatch(req) : null;
      if (deploymentMismatch) {
        await sendWebResponse(res, createFarmDeploymentMismatchResponse(deploymentMismatch));
        completeRender(res.statusCode, match.route!.pattern);
        return;
      }
      // A miss renders the not-found page, which applies the same rules itself.
      if (match.route) this.applyDeploymentHeaders(req, res);

      if (match.route) {
        const redirectLocation = resolveFarmTrailingSlashRedirect(url, this.config.trailingSlash);
        // A rewrite keeps the URL the visitor asked for, so its destination answers at either
        // spelling, as in production.
        const requestedUrl = (req as { originalUrl?: string }).originalUrl ?? req.url ?? "/";
        if (redirectLocation && new URL(requestedUrl, url).pathname === pathname) {
          res.statusCode = 308;
          res.setHeader("Location", redirectLocation);
          res.end();
          completeRender(308, match.route.pattern);
          return;
        }
      }

      // Pre-rendered HTML only represents retrieval requests. Other methods must
      // continue through the live route so their request semantics are preserved.
      if (
        !(req as any).__FARM_CSP_NONCE__ &&
        shouldServePrerenderedPage(process.env.NODE_ENV, req.method)
      ) {
        const ssgPage = await this.shouldServeSSG(pathname);
        if (ssgPage) {
          const served = await this.serveSSGPage(req, res, ssgPage);
          if (served) {
            completeRender(res.statusCode || 200, ssgPage.urlPath);
            return;
          }
        }
      }

      // Match route
      const route = match.route;
      params = match.params;
      layouts = match.layouts;
      routeSlots = match.slots ?? [];

      if (!route) {
        // agent.mcp: no app route answered /mcp, so the default read-only server may.
        if (isFarmDefaultMCPPathname(pathname) && this.getDefaultMCPServer()) {
          await this.renderDefaultMCP(req, res);
          completeRender(res.statusCode || 200, pathname);
          return;
        }
        // The not-found page answers a URL of no route, and can post a server action to it as well.
        if (
          req.method === "POST" &&
          resolveFarmIslxActionsMode(this.config) !== null &&
          !this.getDeploymentMismatch(req)
        ) {
          this.applyDeploymentHeaders(req, res);
          await Promise.all([this.loadNotFoundModule(), this.loadNotFoundLayout()]);
          const actionResponse = await this.answerActionPost(req, this.createPageRequest(req, res));
          if (actionResponse) {
            await sendWebResponse(res, actionResponse);
            completeRender(actionResponse.status);
            return;
          }
        }
        if (hasActiveFarmEvents()) emitFarmEvent({ type: "route.notFound", pathname });
        await this.render404(req, res);
        completeRender(res.statusCode);
        return;
      }

      if (hasActiveFarmEvents()) {
        emitFarmEvent({
          type: "route.matched",
          pathname,
          route: route.pattern,
          params,
        });
      }

      // Islands mode, or a renderer other than React with server actions on: a form or client
      // component posting a server action to this page. Loading the page and its layouts registers
      // the `"use server"` modules they import, as the production server does at startup.
      let actionRequest: Request | undefined;
      if (req.method === "POST" && resolveFarmIslxActionsMode(this.config) !== null) {
        await Promise.all([
          this.routeManager.loadRouteModule(route.modulePath),
          ...layouts.map((layout) => this.routeManager.loadLayoutModule(layout.modulePath)),
        ]);
        actionRequest = this.createPageRequest(req, res);
        const actionResponse = await this.answerActionPost(req, actionRequest);
        if (actionResponse) {
          await sendWebResponse(res, actionResponse);
          completeRender(actionResponse.status, route.pattern);
          return;
        }
      }

      const loadingBoundaryEntry = this.routeManager.getMatchingLoading(pathname, route);
      errorBoundaries = this.routeManager.getMatchingErrors(pathname, route);

      middlewareMap = toMiddlewareMap((req as any).__FARM_MIDDLEWARE_DATA__);
      middlewareContext = toMiddlewareMap((req as any).__FARM_MIDDLEWARE_CONTEXT__);
      pluginExposedContext = getRequestContextSnapshot(req as object, {
        exposedOnly: true,
      });
      // The Request renderPage made for this request, whose body the action check may have read.
      const currentRequest = actionRequest ?? this.createPageRequest(req, res);
      const routeContext = await this.resolveRouteContext({
        request: currentRequest,
        rawRequest: req,
        params,
        search: searchParamsObject,
        path: pathname,
      });

      // Load route module
      const routeModule = await this.routeManager.loadRouteModule(route.modulePath);

      if (!routeModule.default) {
        throw new Error(`Route module ${route.modulePath} does not export a default component`);
      }

      // Create page props with searchParams as plain object and middleware data
      const rawPageProps: PageProps = withFarmRouteContext(
        {
          params,
          searchParams: createFarmSearchParams(searchParamsObject),
          path: pathname,
          middleware: middlewareMap.size > 0 ? { data: middlewareMap } : undefined,
          context: pluginExposedContext.size > 0 ? { data: pluginExposedContext } : undefined,
        } as PageProps & { search: unknown },
        routeContext,
      );
      const programmaticRouteComponents = (routeModule as any).__farmRouteComponents as
        | {
            error?: any;
            notFound?: any;
          }
        | undefined;
      let PageComponent = routeModule.default;
      let pageProps: PageProps & {
        search: unknown;
        data?: unknown;
        error?: unknown;
        __farmRoutePropsPromise?: Promise<Record<string, unknown>>;
        __farmRoutePropsResolved?: true;
      };
      // A rejected guard or loader renders the route's notFound/error
      // component, and the route's generateMetadata must not describe the
      // resource the caller was refused. Matches the production handler.
      let routeStateRejected = false;

      try {
        pageProps = await parseRouteModuleProps(routeModule, {
          props: rawPageProps,
          search: searchParamsObject,
          routePath: route.pattern,
        });
      } catch (error) {
        if (isFarmRedirectError(error)) throw error;

        routeStateRejected = true;
        const routeStateProps = {
          ...rawPageProps,
          search: searchParamsObject,
          searchParams: createFarmSearchParams(searchParamsObject),
          error,
        };

        if (isFarmNotFoundError(error) && programmaticRouteComponents?.notFound) {
          res.statusCode = 404;
          PageComponent = programmaticRouteComponents.notFound;
          pageProps = routeStateProps;
        } else if (programmaticRouteComponents?.error) {
          res.statusCode = 500;
          PageComponent = programmaticRouteComponents.error;
          pageProps = routeStateProps;
        } else {
          throw error;
        }
      }

      const renderingConfig = await this.resolveRouteRenderingConfig(
        routeModule,
        route.modulePath,
        { experimentalPPR: this.config.experimental?.ppr === true },
      );
      const pprBypassReason = renderingConfig.ppr
        ? this.getPPRShellBypassReason(req, middlewareMap, middlewareContext, pluginExposedContext)
        : undefined;
      // An islands navigation (F-Layouts, F-Stream) gets part of a page or flush markers: it never
      // reads or stores the cached shell, which full loads share.
      const islandsNavigationRequest = Boolean(
        islands &&
        this.islandValues() &&
        (requestHeader(req, "f-layouts") || requestHeader(req, "f-stream")),
      );
      const canCachePPRShell = renderingConfig.ppr && !pprBypassReason && !islandsNavigationRequest;
      const pprI18nSnapshot = canCachePPRShell ? getFarmI18nClientSnapshot() : undefined;
      let pprShellOptions: PPRShellCacheOptions | undefined = canCachePPRShell
        ? {
            pathname,
            search: url.search,
            locale: pprI18nSnapshot?.locale ?? "",
            origin: pprI18nSnapshot && pprI18nSnapshot.routing !== "none" ? url.origin : "",
            revalidate: renderingConfig.revalidate,
          }
        : undefined;

      if (renderingConfig.ppr && pprBypassReason) {
        if (hasActiveFarmEvents()) {
          emitFarmEvent({
            type: "ppr.shell.bypass",
            route: pathname,
            reason: pprBypassReason,
          });
          emitFarmEvent({
            type: "cache.bypass",
            route: pathname,
            reason: pprBypassReason,
          });
        }

        if (pprBypassReason === "refresh") {
          pprRefreshRoute = pathname;
          if (hasActiveFarmEvents()) emitFarmEvent({ type: "ppr.refresh.start", route: pathname });
        }
      }

      // The deployment cookie names a release, not a visitor.
      const pprVisitorCookies = Boolean(withoutFarmDeploymentCookie(req.headers.cookie));
      if (pprShellOptions) {
        // Same locale for the lookup and the later store, so the two cannot diverge.
        const pprCacheKey = this.getPPRCacheKey(
          pathname,
          url.search,
          pprShellOptions.locale,
          pprShellOptions.origin,
        );
        const cachedPPRShell = await this.getCachedPPRShell(
          pathname,
          url.search,
          pprShellOptions.locale,
          pprShellOptions.origin,
        );
        if (cachedPPRShell && pprVisitorCookies && !cachedPPRShell.value.cookieIndependent) {
          // The shell's render read cookies (the theme, an auth helper), so it is what a visitor
          // without them sees: this visitor's page renders on its own and is not stored.
          pprShellOptions = undefined;
          if (hasActiveFarmEvents()) {
            emitFarmEvent({ type: "ppr.shell.bypass", route: pathname, reason: "cookie" });
            emitFarmEvent({ type: "cache.bypass", route: pathname, reason: "cookie" });
          }
        } else if (cachedPPRShell) {
          if (hasActiveFarmEvents()) {
            emitFarmEvent({
              type: "ppr.shell.hit",
              route: pathname,
              key: pprCacheKey,
            });
          }
          this.serveCachedPPRShell(req, res, cachedPPRShell.value, renderingConfig.revalidate);
          completeRender(res.statusCode || 200, pathname);
          return;
        } else {
          if (hasActiveFarmEvents()) {
            emitFarmEvent({
              type: "ppr.shell.miss",
              route: pathname,
              key: pprCacheKey,
            });
          }
          if (req.method !== "HEAD") {
            pprShellWrite = await this.dataCache.pprShellCache.startWriteAsync(
              this.getPPRShellWriteOptions(pprShellOptions),
            );
          }
        }
      }

      // Metadata runs in the outer request scope and the page in its own, so
      // count reads on both: a render that read the request is per-visitor.
      const outerRequest = _peekCurrentRequest();
      const countRequestReads = () =>
        (outerRequest ? _getRequestReadCount(outerRequest) : 0) +
        _getRequestReadCount(currentRequest);
      const requestReadsBeforeRender = countRequestReads();
      const countRequestCookieReads = () =>
        (outerRequest ? _getRequestCookieReadCount(outerRequest) : 0) +
        _getRequestCookieReadCount(currentRequest);
      const requestCookieReadsBeforeRender = countRequestCookieReads();

      let LoadingFallbackComponent: any = null;
      if (loadingBoundaryEntry) {
        const loadingModule = await this.routeManager.loadRouteModule(
          loadingBoundaryEntry.modulePath,
        );
        if (loadingModule.default) {
          LoadingFallbackComponent = loadingModule.default;
        }
      }

      // Hydration decisions are compiled into a manifest and reused on requests.
      // Development HMR invalidates this cache when a route module changes.
      const routeManifest = this.routeManager.generateClientManifest(this.config.root);
      const routeManifestEntry = routeManifest.routes.find(
        (entry) => entry.pattern === route.pattern,
      );
      const moduleMetadata =
        routeManifestEntry || getClientModuleMetadata(route.modulePath, this.config.root);
      const isClientComponent = moduleMetadata.isClientComponent;
      const renderedRouteSlots = await Promise.all(
        routeSlots.map(async (slot) => {
          const slotModule = await this.routeManager.loadRouteModule(slot.route.modulePath);
          if (!slotModule.default) {
            throw new Error(
              `Route slot "${slot.name}" module ${slot.route.modulePath} does not export a default component`,
            );
          }

          const slotContext = await this.resolveRouteContext({
            request: currentRequest,
            rawRequest: req,
            params: slot.params,
            search: searchParamsObject,
            path: pathname,
          });
          const rawSlotProps = withFarmRouteContext(
            {
              params: slot.params,
              searchParams: createFarmSearchParams(searchParamsObject),
              path: pathname,
              middleware: middlewareMap.size > 0 ? { data: middlewareMap } : undefined,
              context: pluginExposedContext.size > 0 ? { data: pluginExposedContext } : undefined,
            } as PageProps & { search: unknown },
            slotContext,
          );
          const slotProps = await parseRouteModuleProps(slotModule, {
            props: rawSlotProps,
            search: searchParamsObject,
            routePath: slot.route.pattern,
          });
          const metadata = routeManifest.slots.find(
            (entry) =>
              entry.name === slot.name &&
              entry.ownerPattern === slot.ownerPattern &&
              entry.pattern === slot.route.pattern,
          ) ?? {
            isClientComponent: false,
            shouldHydrate: false,
          };

          return {
            ...slot,
            module: slotModule,
            props: slotProps,
            isClientComponent: metadata.isClientComponent,
            shouldHydrate: metadata.shouldHydrate,
          };
        }),
      );
      const shouldHydrate = moduleMetadata.shouldHydrate;
      if (moduleMetadata.suppressedAsyncHydration) {
        warnSuppressedAsyncHydrationOnce(
          route.modulePath,
          routeManifestEntry?.suppressedAsyncHydrationReason,
        );
      }
      const layoutHydrationMetadata = layouts.map((layout) => {
        const manifestEntry = routeManifest.layouts.find(
          (entry) => entry.pattern === layout.pattern,
        ) as
          | {
              isClientComponent?: boolean;
              shouldHydrate?: boolean;
              islandStrategy?: "load" | "interaction" | "visible" | "idle" | null;
              hasIsolatedClientBoundaries?: boolean;
              suppressedAsyncHydration?: true;
              suppressedAsyncHydrationReason?: string;
              serverTree?: true;
            }
          | undefined;
        if (manifestEntry?.suppressedAsyncHydration) {
          warnSuppressedAsyncHydrationOnce(
            layout.modulePath,
            manifestEntry.suppressedAsyncHydrationReason,
          );
        }
        if (typeof manifestEntry?.shouldHydrate === "boolean") {
          return {
            isClientComponent: manifestEntry.isClientComponent === true,
            shouldHydrate: manifestEntry.shouldHydrate,
            islandStrategy: manifestEntry.islandStrategy ?? null,
            ...(manifestEntry.hasIsolatedClientBoundaries === true
              ? { hasIsolatedClientBoundaries: true }
              : {}),
            ...(manifestEntry.serverTree === true ? { serverTree: true } : {}),
          };
        }
        return {
          isClientComponent: false,
          shouldHydrate: false,
          islandStrategy: null,
        };
      });
      const shouldHydrateLayout = layoutHydrationMetadata.some(
        (metadata) => metadata.shouldHydrate,
      );
      const clientLayouts = layouts.map((layout, index) => ({
        pattern: layout.pattern,
        modulePath: toViteModuleId(layout.modulePath, this.config.root),
        shouldHydrate: layoutHydrationMetadata[index]?.shouldHydrate === true,
        islandStrategy: layoutHydrationMetadata[index]?.islandStrategy ?? null,
        ...(layoutHydrationMetadata[index]?.hasIsolatedClientBoundaries === true
          ? { hasIsolatedClientBoundaries: true }
          : {}),
        // The browser rebuilds this layout from its tree, not its module.
        ...(shouldHydrateLayout && layoutHydrationMetadata[index]?.serverTree === true
          ? { serverTree: true }
          : {}),
      }));
      const hydrationStrategies = [
        ...(shouldHydrate && moduleMetadata.islandStrategy ? [moduleMetadata.islandStrategy] : []),
        ...layoutHydrationMetadata.flatMap((metadata) =>
          metadata.shouldHydrate && metadata.islandStrategy ? [metadata.islandStrategy] : [],
        ),
      ];
      // Islands mode resolves the root's strategy as production does: declared, or inferred when
      // every client component in the root can wait for an interaction (RFC 0003, section 11).
      const hydrationIslandStrategy = this.islandValues()
        ? this.resolveRouteRootStrategy(
            route,
            { shouldHydrate, islandStrategy: moduleMetadata.islandStrategy ?? null },
            layouts.map((layout, index) => ({
              pattern: layout.pattern,
              modulePath: layout.modulePath,
              shouldHydrate: layoutHydrationMetadata[index]?.shouldHydrate === true,
              hasIsolatedClientBoundaries:
                layoutHydrationMetadata[index]?.hasIsolatedClientBoundaries === true,
              islandStrategy: layoutHydrationMetadata[index]?.islandStrategy ?? null,
            })),
            this.config.root || process.cwd(),
            true,
          )
        : hydrationStrategies.every((strategy) => strategy === hydrationStrategies[0])
          ? (hydrationStrategies[0] ?? "load")
          : "load";
      const hasHydratableRouteSlots = renderedRouteSlots.some(
        (slot) => slot.isClientComponent || slot.shouldHydrate,
      );
      const hasIsolatedClientBoundaries =
        routeManifestEntry?.hasIsolatedClientBoundaries === true ||
        layoutHydrationMetadata.some((metadata) => metadata.hasIsolatedClientBoundaries === true);

      (req as any).__FARM_PAGE_PATH__ = route.modulePath;
      (req as any).__FARM_ROUTE__ = pathname;
      // The outermost layout, which renders the document when one does: a route group's own root
      // layout (`app/(admin)/layout.tsx`) when the app has no `app/layout.tsx`.
      (req as any).__FARM_ROOT_LAYOUT_PATH__ = layouts[0]?.modulePath;
      (req as any).__FARM_IS_CLIENT_COMPONENT__ = isClientComponent;
      (req as any).__FARM_PAGE_SHOULD_HYDRATE__ = shouldHydrate;
      (req as any).__FARM_LAYOUT_SHOULD_HYDRATE__ = shouldHydrateLayout;
      (req as any).__FARM_LAYOUTS__ = clientLayouts;
      if (hasIsolatedClientBoundaries) {
        (req as any).__FARM_HAS_ISOLATED_CLIENT_BOUNDARIES__ = true;
      }
      (req as any).__FARM_PAGE_HAS_ISLANDS_OUTSIDE_TREE__ =
        routeManifestEntry?.hasIsolatedClientBoundaries === true &&
        routeManifestEntry.serverTree !== true;
      (req as any).__FARM_SHOULD_HYDRATE__ =
        shouldHydrate || shouldHydrateLayout || hasIsolatedClientBoundaries;
      (req as any).__FARM_ISLAND_STRATEGY__ = hydrationIslandStrategy;
      (req as any).__FARM_HAS_HYDRATABLE_ROUTE_SLOTS__ = hasHydratableRouteSlots;
      (req as any).__FARM_LOADING_MODULE_PATH__ = loadingBoundaryEntry?.modulePath
        ? toViteModuleId(loadingBoundaryEntry.modulePath, this.config.root)
        : null;
      (req as any).__FARM_ERROR_PAGES__ = this.routeManager.getClientErrorPages(
        pathname,
        route,
        this.config.root,
      );
      (req as any).__FARM_ROUTE_SLOTS__ = renderedRouteSlots.map((slot) => ({
        name: slot.name,
        ownerPattern: slot.ownerPattern,
        ...(slot.ownerDirectory ? { ownerDirectory: slot.ownerDirectory } : {}),
        containerId: slot.containerId,
        interception: slot.interception,
        fallback: slot.fallback,
        modulePath: slot.route.modulePath,
        isClientComponent: slot.isClientComponent,
        shouldHydrate: slot.shouldHydrate,
        props: {
          params: slot.props.params,
          search: (slot.props as any).search,
          searchParams: (slot.props as any).search,
          ...("data" in slot.props ? { data: (slot.props as any).data } : {}),
          ...((slot.props as any).__farmCanonicalPath
            ? { __farmCanonicalPath: (slot.props as any).__farmCanonicalPath }
            : {}),
          ...((slot.props as any).__farmRoutePropsResolved
            ? { __farmRoutePropsResolved: true }
            : {}),
          path: pathname,
        },
      }));
      (req as any).__FARM_LAYOUT_PARAMS__ = params;
      // Store pageProps for client-side hydration (serializable version - no Promises)
      (req as any).__FARM_PROPS__ = {
        params: pageProps.params,
        search: (pageProps as any).search,
        searchParams: (pageProps as any).search,
        ...("data" in pageProps ? { data: (pageProps as any).data } : {}),
        ...((pageProps as any).__farmCanonicalPath
          ? { __farmCanonicalPath: (pageProps as any).__farmCanonicalPath }
          : {}),
        ...((pageProps as any).__farmRoutePropsResolved ? { __farmRoutePropsResolved: true } : {}),
        path: pathname,
        middleware:
          middlewareMap.size > 0
            ? {
                data: Object.fromEntries(middlewareMap),
              }
            : undefined,
        context:
          pluginExposedContext.size > 0
            ? {
                data: Object.fromEntries(pluginExposedContext),
              }
            : undefined,
      };

      // Load layout modules
      const layoutModules = await Promise.all(
        layouts.map((layout) => this.routeManager.loadLayoutModule(layout.modulePath)),
      );

      const mergedMetadata = await this.resolveRouteMetadata({
        layoutModules,
        routeModule,
        pageProps,
        pathname,
        skipGeneratedRouteMetadata: routeStateRejected,
      });

      // Store metadata on request for renderWithSSR
      (req as any).__FARM_METADATA__ = mergedMetadata;

      // Get middleware data for AsyncLocalStorage
      const middlewareDataForContext = middlewareMap;

      await _runWithMiddlewareData(middlewareDataForContext, async () => {
        await _runWithMiddlewareContext(middlewareContext, async () => {
          await _runWithCurrentRequest(currentRequest, async () => {
            let pageElement: any = await this.createPageElement(PageComponent, pageProps);

            // An islands navigation is swapped into a page already on screen, where a fallback
            // would paint, so it arrives without loading.tsx, as on the production server.
            if (LoadingFallbackComponent && !islandsNavigationRequest) {
              const loadingFallback = this.rendererRuntime.createElement(LoadingFallbackComponent, {
                ...createRouteStateProps({
                  params,
                  searchParamsObject,
                  path: pathname,
                  middlewareMap,
                  pluginExposedContext,
                }),
              });

              pageElement = this.rendererRuntime.createElement(
                this.rendererRuntime.Suspense,
                { fallback: loadingFallback },
                isReactRenderer(this.config.renderer)
                  ? this.rendererRuntime.createElement(FarmRoutePage, null, pageElement)
                  : pageElement,
              );
            }

            // A route-wide page owns every compiled client component beneath
            // its React root. Keep shared leaf modules as ordinary components
            // here even when an isolated layout also imports the same module.
            if ((isClientComponent || shouldHydrate) && !shouldHydrateLayout) {
              pageElement = this.wrapClientGraph(pageElement);
            } else if (
              shouldHydrateLayout &&
              !(isClientComponent || shouldHydrate) &&
              this.rendererRuntime.isolateServerPageGraph
            ) {
              // The hydrating layout keeps this page as server HTML, so its client components
              // render as their own islands instead of joining the layout's React tree. A
              // server-tree page instead joins it: the browser rebuilds the resolved tree there.
              pageElement = await this.isolateServerPage(
                pageElement,
                routeManifestEntry?.serverTree === true,
              );
            }

            // Every route gets a stable HTML boundary. Server-only pages keep
            // native markup with no React root; interactive pages hydrate this
            // exact boundary.
            pageElement = await this.createPageBoundary(pageElement, {
              pageShouldHydrate: isClientComponent || shouldHydrate,
              layoutShouldHydrate: shouldHydrateLayout,
              islandStrategy: hydrationIslandStrategy,
            });

            // Islands mode: the layouts the navigating browser keeps (F-Layouts), as on the
            // production server. A static page, a layout that hydrates as a root, or a route
            // slot always renders whole, and the root layout always renders: it may own the
            // document, so keeping one layout keeps nothing.
            const islandsSegments = Boolean(islands && this.islandValues());
            const keptLayoutCount =
              islandsSegments &&
              !renderingConfig.ssg &&
              !shouldHydrateLayout &&
              renderedRouteSlots.length === 0
                ? countFarmKeptLayouts(requestHeader(req, "f-layouts"), layouts, params)
                : 0;
            let keptLayouts = keptLayoutCount > 1 ? keptLayoutCount : 0;
            // The browser chooses which layouts it says it keeps, so a kept layout still runs: a
            // guard in it decides this request. Only its markup is left out. A layout that fails
            // here renders whole, so notFound() and redirect() answer as on any other request.
            // RFC 0007: layouts the analysis proves cannot throw or read the request skip it.
            const keptRoot = this.config.root || process.cwd();
            let keptLate: Promise<unknown> | undefined;
            if (
              keptLayouts > 0 &&
              !layouts
                .slice(0, keptLayouts)
                .every((layout) => canFarmSkipKeptLayoutRender(layout.modulePath, keptRoot))
            ) {
              let keptElement: unknown = null;
              for (let i = keptLayouts - 1; i >= 0; i--) {
                const KeptLayout = layoutModules[i]?.default;
                if (KeptLayout) {
                  keptElement = this.rendererRuntime.createElement(KeptLayout, {
                    children: keptElement,
                    params,
                  });
                }
              }
              try {
                // The markup is thrown away, so client components render as plain components:
                // their props are not encoded for a browser that never receives them.
                const { late } = await this.renderKeptLayouts(
                  await this.wrapWithIntegrationProviders(this.wrapClientGraph(keptElement)),
                );
                // Only a navigation that streams can show the page before these layouts are done.
                if (requestHeader(req, "f-stream") === "flush") keptLate = late;
                else if (await late) keptLayouts = 0;
              } catch {
                keptLayouts = 0;
              }
            }
            let wrappedElement: any = pageElement;
            for (let i = layoutModules.length - 1; i >= 0; i--) {
              const layoutModule = layoutModules[i];
              const layoutEntry = layouts[i];
              const LayoutComponent = layoutModule.default;
              // A layout chain that hydrates is rendered by React in the browser
              // (document-layout-client.ts), which draws its boundaries without a key, as
              // the production server leaves them.
              const segment = shouldHydrateLayout
                ? undefined
                : {
                    key: (islandsSegments ? getFarmLayoutKey : getFarmDynamicLayoutKey)(
                      layoutEntry.pattern,
                      params,
                    ),
                  };
              if (LayoutComponent && i > 0 && i < keptLayouts) {
                wrappedElement = this.createLayoutBoundary(layoutEntry.pattern, wrappedElement, {
                  key: segment!.key,
                  kept: true,
                });
                continue;
              }
              const slotProps: Record<string, any> = {};
              for (const slot of renderedRouteSlots) {
                if ((slot.ownerDirectory ?? slot.ownerPattern) !== layoutEntry.pattern) continue;

                let slotElement = this.rendererRuntime.createElement(
                  slot.module.default,
                  slot.props,
                );
                if (slot.shouldHydrate) {
                  slotElement = this.wrapClientGraph(
                    await this.wrapIslandIntegrationProviders(slotElement),
                  );
                } else if (shouldHydrateLayout && this.rendererRuntime.isolateServerPageGraph) {
                  // As a server page below a hydrating layout: its client components are islands.
                  slotElement = await this.isolateServerPage(slotElement, false);
                }
                slotElement = this.rendererRuntime.createElement(
                  "div",
                  {
                    id: slot.containerId,
                    "data-farm-route-slot": slot.name,
                    "data-farm-slot-owner": slot.ownerPattern,
                  },
                  slotElement,
                );
                slotProps[slot.name] = slotElement;
              }
              wrappedElement =
                shouldHydrateLayout && layoutHydrationMetadata[i]?.serverTree === true
                  ? await this.renderLayoutTree(
                      LayoutComponent,
                      { params },
                      { children: wrappedElement, ...slotProps },
                      layoutEntry.pattern,
                    )
                  : this.rendererRuntime.createElement(LayoutComponent, {
                      children: wrappedElement,
                      params,
                      ...slotProps,
                    });
              wrappedElement = this.createLayoutBoundary(
                layoutEntry.pattern,
                wrappedElement,
                segment,
              );
            }

            if (shouldHydrateLayout) {
              wrappedElement = this.wrapClientGraph(wrappedElement);
            }

            if (
              (isClientComponent || shouldHydrate) &&
              !shouldHydrateLayout &&
              this.reactRenderer
            ) {
              wrappedElement = this.reactRenderer.markLayoutPosition(wrappedElement);
            }
            const integratedElement = await this.wrapWithIntegrationProviders(wrappedElement);
            const pprHeaders = renderingConfig.ppr
              ? this.getPPRHeaders(pprShellOptions ? "miss" : "bypass", renderingConfig.revalidate)
              : undefined;
            // A page rendered for a visitor with cookies stays out of shared caches, as a hit does.
            if (pprHeaders && pprShellOptions && pprVisitorCookies) {
              pprHeaders["Cache-Control"] = "private, no-store";
            }

            // Render with middleware data available
            await this.renderWithSSR(
              integratedElement,
              req,
              res,
              () => {
                _clearCurrentMiddlewareData();
                _clearCurrentMiddlewareContext();
              },
              {
                renderLateError: (error) =>
                  _runWithMiddlewareData(middlewareDataForContext, () =>
                    _runWithMiddlewareContext(middlewareContext, () =>
                      this.renderLateErrorPage(req, error, errorBoundaries, {
                        params,
                        searchParamsObject,
                        path: pathname,
                        middlewareMap,
                        pluginExposedContext,
                      }),
                    ),
                  ),
                keptLayouts: keptLate,
                responseHeaders: pprHeaders,
                routeManifest,
                clientRoutePattern: route.pattern,
                captureStaticShell: Boolean(pprShellOptions),
                observabilityRoute: pathname,
                onSuspenseHoleDetected: pprShellOptions
                  ? () => {
                      if (hasActiveFarmEvents()) {
                        emitFarmEvent({
                          type: "ppr.suspense.holeDetected",
                          route: pathname,
                        });
                      }
                    }
                  : undefined,
                onComplete:
                  pprShellOptions && req.method !== "HEAD"
                    ? (html) => {
                        if (countRequestReads() !== requestReadsBeforeRender) {
                          if (hasActiveFarmEvents()) {
                            emitFarmEvent({
                              type: "ppr.shell.bypass",
                              route: pathname,
                              reason: "request-read",
                            });
                            emitFarmEvent({
                              type: "cache.bypass",
                              route: pathname,
                              reason: "request-read",
                            });
                          }
                          return;
                        }
                        // A render that read cookies stores what a visitor without them sees,
                        // and only from such a visitor.
                        const renderReadCookies =
                          countRequestCookieReads() !== requestCookieReadsBeforeRender;
                        if (renderReadCookies && pprVisitorCookies) {
                          if (hasActiveFarmEvents()) {
                            emitFarmEvent({
                              type: "ppr.shell.bypass",
                              route: pathname,
                              reason: "cookie",
                            });
                            emitFarmEvent({
                              type: "cache.bypass",
                              route: pathname,
                              reason: "cookie",
                            });
                          }
                          return;
                        }
                        return this.cachePPRShell(
                          pprShellOptions,
                          html,
                          pprShellWrite,
                          !renderReadCookies,
                        );
                      }
                    : undefined,
              },
            );
            if (pprRefreshRoute && hasActiveFarmEvents()) {
              emitFarmEvent({
                type: "ppr.refresh.complete",
                route: pprRefreshRoute,
                durationMs: Date.now() - renderStartTime,
              });
            }
            completeRender(res.statusCode || 200, pathname);
          });
        });
      });
    } catch (caughtError) {
      let error = caughtError;

      if (isWebResponse(error)) {
        if (!res.headersSent && !(res as any).writableEnded) {
          await sendWebResponse(res, error);
        } else if (!(res as any).writableEnded) {
          res.end();
        }
        completeRender(error.status, pathname);
        return;
      }

      if (isFarmRedirectError(error)) {
        const redirect = getFarmRedirectError(error)!;
        const redirectUrl = this.localizeRedirectUrl(redirect.url);
        if (hasActiveFarmEvents()) {
          emitFarmEvent({
            type: "route.redirect",
            from: pathname,
            to: redirectUrl,
            status: redirect.status,
          });
        }
        if (!res.headersSent && !(res as any).writableEnded) {
          res.statusCode = redirect.status;
          res.setHeader("Location", redirectUrl);
          res.end();
        } else if (!(res as any).writableEnded) {
          res.end();
        }
        completeRender(redirect.status, pathname);
        return;
      }

      if (isFarmNotFoundError(error)) {
        if (hasActiveFarmEvents()) emitFarmEvent({ type: "route.notFound", pathname });
        if (!res.headersSent && !(res as any).writableEnded) {
          try {
            await this.render404(req, res);
            completeRender(404, pathname);
            return;
          } catch (notFoundRenderError) {
            error = notFoundRenderError;
          }
        } else {
          if (!(res as any).writableEnded) {
            res.end();
          }
          completeRender(404, pathname);
          return;
        }
      }

      emitFarmRenderError(req, pathname, error);
      const errorStatus = resolveDefaultErrorStatus(error);
      if (pprRefreshRoute && hasActiveFarmEvents()) {
        emitFarmEvent({
          type: "ppr.refresh.error",
          route: pprRefreshRoute,
          error,
        });
      }
      logger.error(`Error rendering page: ${error}`);

      if (res.headersSent || (res as any).writableEnded) {
        if (!(res as any).writableEnded) {
          res.end();
        }
        return;
      }

      // A boundary fails when one of its layouts is what threw, or by itself: the next one above
      // renders then.
      for (const boundary of errorBoundaries) {
        const rendered = await this.renderRouteErrorBoundary(req, res, {
          pathname,
          params,
          layouts,
          searchParamsObject,
          middlewareMap,
          middlewareContext,
          pluginExposedContext,
          error,
          statusCode: errorStatus,
          errorModulePath: boundary.modulePath,
          errorPattern: boundary.pattern,
        });

        if (rendered) {
          return;
        }
      }

      await this.renderError(req, res, error, errorStatus);
    } finally {
      pprShellWrite?.release();
    }
  }

  private async wrapWithIntegrationProviders(element: any): Promise<any> {
    const providers = getIntegrationProviders(this.config.integrations);
    let wrapped = element;

    for (let i = providers.length - 1; i >= 0; i--) {
      const provider = providers[i];
      if (provider.component || provider.type === "clerk") {
        // Production gates on the same capability (nitro/universal-build.ts).
        // A renderer identity check here left every non-React renderer that
        // can host function components throwing in development while its
        // build worked, and named the provider kind rather than the
        // integration in the message.
        const rendererCapabilities = getFarmRendererCapabilities(this.config.renderer);
        if (!rendererCapabilities.functionComponents) {
          throw new Error(
            `Integration provider \`${provider.name}\` requires a renderer that can host ` +
              `function components; \`${this.config.renderer?.name ?? "the configured renderer"}\` cannot.`,
          );
        }
        if (provider.type === "clerk" && !isReactRenderer(this.config.renderer)) {
          throw new Error(
            `Integration provider \`${provider.name}\` uses Clerk's React components, which ` +
              "require the React renderer.",
          );
        }
        let ProviderComponent;
        let providerSourceModule: string | undefined;
        if (isFarmIntegrationProviderComponentReference(provider.component)) {
          providerSourceModule = provider.component.module;
          const providerModuleId = provider.component.module.startsWith(".")
            ? toViteModuleId(
                path.resolve(this.config.root, provider.component.module),
                this.config.root,
              )
            : provider.component.module;
          const providerModule = this.viteServer
            ? await loadFarmDevModule(this.viteServer, providerModuleId)
            : await importRuntimeModule(
                provider.component.module.startsWith(".")
                  ? pathToFileURL(path.resolve(this.config.root, provider.component.module)).href
                  : provider.component.module,
              );
          ProviderComponent = providerModule[provider.component.export || "default"];
        } else if (typeof provider.component === "function") {
          ProviderComponent = provider.component;
        } else if (provider.type === "clerk") {
          if (!cachedClerkProvider) {
            cachedClerkProvider = await importRuntimeModule("@clerk/react");
          }
          ProviderComponent = cachedClerkProvider!.ClerkProvider;
        } else {
          throw new Error(
            `Integration provider \`${provider.name}\` has an invalid component reference.`,
          );
        }
        if (!ProviderComponent) {
          throw new Error(
            `Integration provider \`${provider.name}\` did not export its configured component.`,
          );
        }

        // A renderer that compiles its own components cannot tell a plain
        // function component from one of its own, so the build marks the ones
        // Farm wires up (integration-provider-build.ts). Development resolves
        // the module itself and must mark it the same way, or the compat root
        // tries to instantiate a function as a compiled component.
        if (
          provider.type !== "clerk" &&
          typeof this.rendererRuntime.markFunctionComponent === "function" &&
          !isRendererCompiledComponent(
            providerSourceModule ?? "",
            resolveFarmComponentExtensions(this.config.renderer?.componentExtensions),
          )
        ) {
          ProviderComponent = this.rendererRuntime.markFunctionComponent(ProviderComponent);
        }

        wrapped = this.rendererRuntime.createElement(
          ProviderComponent,
          provider.props || {},
          wrapped,
        );
      }
    }

    return wrapped;
  }

  private async resolveRouteMetadata(options: {
    layoutModules: Array<Record<string, any>>;
    routeModule: RouteModule;
    pageProps: PageProps;
    pathname: string;
    skipGeneratedRouteMetadata?: boolean;
  }): Promise<Record<string, any>> {
    let metadata: Record<string, any> = {};

    for (const layoutModule of options.layoutModules) {
      metadata = mergeMetadata(metadata, layoutModule.metadata);
      if (typeof layoutModule.generateMetadata === "function") {
        metadata = mergeMetadata(
          metadata,
          await layoutModule.generateMetadata({
            params: options.pageProps.params,
          }),
        );
      }
      metadata = await mergeModuleViewport(metadata, layoutModule, {
        params: options.pageProps.params,
      });
    }

    metadata = mergeMetadata(metadata, (options.routeModule as any).metadata);
    if (
      !options.skipGeneratedRouteMetadata &&
      typeof (options.routeModule as any).generateMetadata === "function"
    ) {
      metadata = mergeMetadata(
        metadata,
        await (options.routeModule as any).generateMetadata(options.pageProps),
      );
    }
    metadata = await mergeModuleViewport(
      metadata,
      options.skipGeneratedRouteMetadata
        ? { viewport: (options.routeModule as any).viewport }
        : (options.routeModule as any),
      options.pageProps,
    );

    if (!metadata.manifest) {
      const manifestMatch = this.routeManager.getMatchingMetadataRoute(
        options.pathname,
        "manifest",
      );
      if (manifestMatch) {
        const rawHref = this.routeManager.resolveMetadataRoutePath(
          manifestMatch.metadata,
          manifestMatch.params,
        );
        const snapshot = getFarmI18nClientSnapshot();
        const localizedHref = snapshot
          ? localizeFarmHref(rawHref, snapshot.locale, snapshot)
          : rawHref;
        metadata.manifest = applyFarmBasePath(localizedHref, this.config.basePath);
      }
    }

    for (const kind of ["opengraph", "twitter"] as const) {
      const reference = await this.resolveMetadataImageReference(kind, options.pathname);
      if (reference) {
        metadata = addMetadataImageReference(metadata, reference);
      }
    }

    // Advertise the Markdown mirror in the head as well as the Link header,
    // using the public path the .md request will be resolved against.
    const snapshot = getFarmI18nClientSnapshot();
    const publicPathname = applyFarmBasePath(
      snapshot ? localizeFarmHref(options.pathname, snapshot.locale, snapshot) : options.pathname,
      this.config.basePath,
    );
    metadata = addMetadataMarkdownAlternate(
      metadata,
      getFarmMarkdownAlternatePath(resolveMarkdownConfig(this.config.md as any), publicPathname, {
        routePathname: (pathname) => this.routeManager.toRoutePathname(pathname),
      }),
    );

    return metadata;
  }

  private async resolveMetadataImageReference(
    kind: MetadataImageKind,
    pathname: string,
  ): Promise<FarmMetadataImageReference | null> {
    const match = this.routeManager.getMatchingMetadataImage(pathname, kind);
    if (!match) return null;

    const rawHref = this.routeManager.resolveMetadataImagePath(match.image, match.params);
    const snapshot = getFarmI18nClientSnapshot();
    const localizedHref = snapshot ? localizeFarmHref(rawHref, snapshot.locale, snapshot) : rawHref;
    const href = applyFarmBasePath(localizedHref, this.config.basePath);
    const reference: FarmMetadataImageReference = {
      kind,
      href,
    };

    if (match.image.sourceType === "static" && match.image.staticInfo) {
      return {
        ...reference,
        width: match.image.staticInfo.width,
        height: match.image.staticInfo.height,
        alt: match.image.staticInfo.alt,
        contentType: match.image.staticInfo.contentType,
      };
    }

    try {
      const imageModule = await this.routeManager.loadRouteModule(match.image.modulePath);
      const size = (imageModule as any).size;
      if (size && typeof size === "object") {
        reference.width = typeof size.width === "number" ? size.width : undefined;
        reference.height = typeof size.height === "number" ? size.height : undefined;
      }
      if (typeof (imageModule as any).alt === "string") {
        reference.alt = (imageModule as any).alt;
      }
      if (typeof (imageModule as any).contentType === "string") {
        reference.contentType = (imageModule as any).contentType;
      }
    } catch (error) {
      logger.warn(`Failed to read ${kind} image metadata for ${pathname}: ${error}`);
    }

    return reference;
  }

  private async renderMetadataRoute(
    req: FarmRequest,
    res: FarmResponse,
    match: NonNullable<ReturnType<RouteManager["matchMetadataRoute"]>>,
  ): Promise<void> {
    const method = (req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.statusCode = 405;
      res.setHeader("Allow", "GET, HEAD");
      res.end();
      return;
    }

    try {
      const routeModule = await this.routeManager.loadRouteModule(match.metadata.modulePath);
      if (routeModule.default === undefined) {
        throw new Error(
          `Metadata route module ${match.metadata.modulePath} does not export a default value or handler`,
        );
      }

      const request = createWebRequestFromFarmRequest(req, {
        trustProxy: this.config.server?.trustProxy,
      });
      const url = new URL(request.url);
      const llmsContext: Partial<Awaited<ReturnType<ServerRenderer["createLlmsTxtContext"]>>> =
        match.metadata.kind === "llms" || match.metadata.kind === "llms-full"
          ? await this.createLlmsTxtContext(request, {
              full: match.metadata.kind === "llms-full",
              req,
            })
          : {};
      const value =
        typeof routeModule.default === "function"
          ? await (routeModule.default as any)({
              request,
              params: match.params,
              searchParams: url.searchParams,
              path: match.routePath,
              ...llmsContext,
            })
          : routeModule.default;
      // llms-full objects need each page's Markdown, which only this side can fetch.
      const body =
        match.metadata.kind === "llms-full" && !(value instanceof Response)
          ? await renderFarmLlmsFullTxt(value, {
              origin: await this.getAgentOrigin(request),
              readMarkdown: llmsContext.markdown!,
            })
          : value;
      const response = createFarmMetadataRouteResponse(match.metadata.kind, body, routeModule, {
        method,
        request,
      });
      await sendWebResponse(res as any, response);
    } catch (error) {
      logger.error(`Metadata route render failed for ${match.metadata.modulePath}: ${error}`);
      await sendWebResponse(
        res as any,
        new Response("Internal Server Error", {
          status: 500,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      );
    }
  }

  /** `/llms.txt` and `/llms-full.txt` from `agent.llmsTxt` when no file route owns them. */
  private getGeneratedLlmsKind(pathname: string): "llms" | "llms-full" | null {
    const config = resolveFarmLlmsTxtConfig(this.config.agent?.llmsTxt);
    if (!config.enabled) return null;
    if (pathname === "/llms.txt") return "llms";
    return pathname === "/llms-full.txt" && config.full ? "llms-full" : null;
  }

  private async renderGeneratedLlmsTxt(
    req: FarmRequest,
    res: FarmResponse,
    kind: "llms" | "llms-full",
  ): Promise<void> {
    try {
      const request = createWebRequestFromFarmRequest(req, {
        trustProxy: this.config.server?.trustProxy,
      });
      const config = resolveFarmLlmsTxtConfig(this.config.agent?.llmsTxt);
      const context = await this.createLlmsTxtContext(request, { full: kind === "llms-full", req });
      const body =
        kind === "llms-full"
          ? await renderFarmLlmsFullTxt(context.defaults, {
              origin: await this.getAgentOrigin(request),
              readMarkdown: context.markdown!,
            })
          : context.defaults;
      await sendWebResponse(
        res as any,
        createFarmMetadataRouteResponse(
          kind,
          body,
          { revalidate: config.revalidate },
          { method: req.method, request },
        ),
      );
    } catch (error) {
      logger.error(`Generated ${kind}.txt failed: ${error}`);
      await sendWebResponse(
        res as any,
        new Response("Internal Server Error", {
          status: 500,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      );
    }
  }

  private getAgentCrawlers() {
    return resolveFarmAgentCrawlers(this.config.agent?.crawlers);
  }

  /** `/robots.txt` from `agent.crawlers` when no robots.ts owns it. */
  private async renderGeneratedRobotsTxt(req: FarmRequest, res: FarmResponse): Promise<void> {
    try {
      const sitemapPath =
        this.routeManager.matchMetadataRoute("/sitemap.xml")?.metadata.kind === "sitemap" ||
        this.getAgentSitemap().enabled
          ? "/sitemap.xml"
          : undefined;
      const rootLayout = this.routeManager.getLayouts().get("/");
      const rootMetadata =
        sitemapPath && rootLayout
          ? (await this.routeManager.loadLayoutModule(rootLayout.modulePath)).metadata
          : undefined;
      const robots = createFarmAgentRobots({
        crawlers: this.getAgentCrawlers(),
        sitemapPath,
        metadataBase: (rootMetadata as { metadataBase?: unknown } | undefined)?.metadataBase,
        basePath: this.config.basePath,
      });
      await sendWebResponse(
        res as any,
        createFarmMetadataRouteResponse("robots", robots, {}, { method: req.method }),
      );
    } catch (error) {
      logger.error(`Generated robots.txt failed: ${error}`);
      await sendWebResponse(
        res as any,
        new Response("Internal Server Error", {
          status: 500,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      );
    }
  }

  private getAgentSitemap() {
    return resolveFarmAgentSitemap(this.config.agent?.sitemap);
  }

  /** `/sitemap.xml` from `agent.sitemap` when no sitemap.ts owns it. */
  private async renderGeneratedSitemap(req: FarmRequest, res: FarmResponse): Promise<void> {
    try {
      const request = createWebRequestFromFarmRequest(req, {
        trustProxy: this.config.server?.trustProxy,
      });
      const sources = await Promise.all(
        this.getAgentListedRoutes().map(async ([pattern, route]) => {
          const [module, stat] = await Promise.all([
            this.routeManager.loadRouteModule(route.modulePath).catch((error: unknown) => {
              // The page itself will surface this error; list it without its metadata.
              logger.warn(`Could not read metadata for ${pattern} in sitemap.xml: ${error}`);
              return undefined;
            }),
            fs.promises.stat(route.modulePath).catch(() => undefined),
          ]);
          if (await this.isAgentPageNoIndex(pattern, module?.metadata)) return null;
          return { pattern, module, lastModified: stat?.mtime.toISOString() };
        }),
      );
      const rootLayout = this.routeManager.getLayouts().get("/");
      const rootMetadata = rootLayout
        ? (await this.routeManager.loadLayoutModule(rootLayout.modulePath)).metadata
        : undefined;
      const sitemap = createFarmDefaultSitemap(
        sources.filter((source) => source !== null),
        {
          origin: new URL(request.url).origin,
          config: this.getAgentSitemap(),
          metadataBase: (rootMetadata as { metadataBase?: unknown } | undefined)?.metadataBase,
          basePath: this.config.basePath,
          trailingSlash: this.config.trailingSlash,
          i18n: this.i18nRuntime?.config,
        },
      );
      await sendWebResponse(
        res as any,
        createFarmMetadataRouteResponse("sitemap", sitemap, {}, { method: req.method }),
      );
    } catch (error) {
      logger.error(`Generated sitemap.xml failed: ${error}`);
      await sendWebResponse(
        res as any,
        new Response("Internal Server Error", {
          status: 500,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      );
    }
  }

  /** Lets the default MCP server see the app's API routes, which the dev server owns. */
  setAPIRouteLookup(exists: (path: string) => boolean): void {
    this.apiRouteExists = exists;
  }

  /** The dev server's file middleware, so public page listings can leave guarded pages out. */
  setMiddlewareRouteLookup(routes: () => readonly { path: string }[]): void {
    this.middlewareRoutes = routes;
  }

  /**
   * The static pages sitemap.xml, llms.txt and the default MCP server may list: not one a
   * path-specific guard (non-root middleware.ts, a config or integration middleware
   * matcher) covers, as the production build decides.
   */
  private getAgentListedRoutes() {
    const guards = { config: this.config, middlewareRoutes: this.middlewareRoutes?.() ?? [] };
    return [...this.routeManager.getRoutes()].filter(
      ([pattern]) => !pattern.includes("[") && !farmPathGuardCoversPage(guards, pattern),
    );
  }

  /**
   * Whether a listed page renders noindex: its own `robots`, else its nearest layout's, as
   * the production server decides. A layout that fails to load is surfaced by the page.
   */
  private async isAgentPageNoIndex(pattern: string, metadata: unknown): Promise<boolean> {
    const layoutMetadata = await Promise.all(
      this.routeManager.getRouteLayouts(pattern).map((layout) =>
        this.routeManager.loadLayoutModule(layout.modulePath).then(
          (module) => module.metadata as unknown,
          () => undefined,
        ),
      ),
    );
    return isFarmPageNoIndex(metadata, layoutMetadata);
  }

  /**
   * The default read-only MCP server (`agent.mcp`), or undefined when the app has an MCP
   * server of its own: a route that answers /mcp, an API route at /api/mcp, `@farm.js/mcp`,
   * or a registered server such as the docs engine's. Production applies the same rules.
   */
  getDefaultMCPServer(): ReturnType<typeof createFarmDefaultMCPServer> | undefined {
    if (this.config.agent?.mcp !== true || farmConfigMountsMCP(this.config)) return undefined;
    if (this.apiRouteExists?.("/api/mcp")) return undefined;
    if (this.routeManager.matchRoute(FARM_DEFAULT_MCP_PATH).route) return undefined;
    this.defaultMCPServer ??= createFarmDefaultMCPServer(
      readAppPackageIdentity(this.config.root),
      FARM_VERSION,
    );
    return resolveFarmDefaultMCPServer(this.defaultMCPServer);
  }

  private async renderDefaultMCP(req: FarmRequest, res: FarmResponse): Promise<void> {
    const server = this.getDefaultMCPServer()!;
    // renderPage already wrapped the body in the current request; read it from there.
    const request =
      getCurrentRequestOrNull() ??
      createWebRequestFromFarmRequest(req, { trustProxy: this.config.server?.trustProxy });
    try {
      const { handleFarmDefaultMCPRequest } = await import("../agent-mcp-handler");
      const origin = new URL(request.url).origin;
      const i18n = this.i18nRuntime?.config;
      // Pages are linked on metadataBase, as sitemap.xml and llms.txt link them.
      const metadataBase = await this.getRootMetadataBase();
      const response = await handleFarmDefaultMCPRequest(request, {
        server,
        basePath: this.config.basePath,
        i18n,
        metadataBase,
        listPages: async () => {
          const sources = await Promise.all(
            this.getAgentListedRoutes().map(async ([pattern, route]) => {
              // The page itself surfaces a load error. Without its module a guard cannot
              // be ruled out, so the page is left out.
              const module = await this.routeManager
                .loadRouteModule(route.modulePath)
                .catch(() => ({ __farmRouteGuard: true }) as const);
              const metadata = (module as { metadata?: unknown }).metadata;
              return (await this.isAgentPageNoIndex(pattern, metadata))
                ? null
                : { pattern, module };
            }),
          );
          return collectFarmDefaultMCPPages(
            sources.filter((source) => source !== null),
            {
              origin,
              metadataBase,
              basePath: this.config.basePath,
              markdown: resolveMarkdownConfig(this.config.md as any),
              trailingSlash: this.config.trailingSlash,
              i18n,
            },
          );
        },
        // Pages are read through this server's own socket, with no cookies, as llms-full.txt does.
        readMarkdown: this.createDevMarkdownReader(req),
        listSkills: () => loadFarmPublicAgentSkills(this.config.root),
      });
      await sendWebResponse(res as any, response);
    } catch (error) {
      logger.error(`Default MCP server failed: ${error}`);
      await sendWebResponse(
        res as any,
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32603, message: "Internal error." },
          }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
  }

  /** Same inputs the production server gives llms.txt: static pages and root metadata. */
  private async createLlmsTxtContext(
    request: Request,
    options: { full?: boolean; req?: FarmRequest } = {},
  ): Promise<{
    pages: ReturnType<typeof collectFarmLlmsTxtPages>;
    defaults: ReturnType<typeof createFarmDefaultLlmsTxt>;
    markdown?: (url: string) => Promise<string | null>;
  }> {
    const config = resolveFarmLlmsTxtConfig(this.config.agent?.llmsTxt);
    const origin = await this.getAgentOrigin(request);
    const sources = await Promise.all(
      this.getAgentListedRoutes().map(async ([pattern, route]) => {
        try {
          const module = await this.routeManager.loadRouteModule(route.modulePath);
          // A route guard decides per request who may see the page, as for the sitemap.
          if ((module as { __farmRouteGuard?: unknown }).__farmRouteGuard) return null;
          if (await this.isAgentPageNoIndex(pattern, module.metadata)) return null;
          return { pattern, metadata: module.metadata as unknown };
        } catch (error) {
          // The page itself will surface this error; list it with its fallback title.
          logger.warn(`Could not read metadata for ${pattern} in llms.txt: ${error}`);
          return { pattern };
        }
      }),
    );

    const rootLayout = this.routeManager.getLayouts().get("/");
    const rootMetadata = rootLayout
      ? (await this.routeManager.loadLayoutModule(rootLayout.modulePath)).metadata
      : undefined;
    const pages = collectFarmLlmsTxtPages(
      sources.filter((source) => source !== null),
      {
        origin,
        basePath: this.config.basePath,
        markdown: resolveMarkdownConfig(this.config.md as any),
        include: config.include,
        exclude: config.exclude,
        trailingSlash: this.config.trailingSlash,
        i18n: this.i18nRuntime?.config,
      },
    );
    return {
      pages,
      defaults: createFarmDefaultLlmsTxt({
        origin,
        pages,
        config,
        rootMetadata,
        mcp:
          this.config.agent?.aiCatalog === false
            ? []
            : listFarmMCPLlmsTxtLinks(origin, {
                basePath: this.config.basePath,
                apiServerBasePath: resolveFarmAPIServerBasePath(
                  normalizeFarmAPIConfig(
                    this.config.api as { baseURL?: string; basePath?: string },
                  ),
                ),
                defaultMCP: () => this.getDefaultMCPServer(),
              }),
      }),
      ...(options.full
        ? {
            markdown: readFarmLlmsMarkdownFrom(
              new URL(request.url).origin,
              origin,
              this.createDevMarkdownReader(options.req),
            ),
          }
        : {}),
    };
  }

  /**
   * The origin llms.txt, llms-full.txt and list_pages link to: the root layout's
   * `metadataBase`, else the request's origin, as for the sitemap and the production server.
   */
  private async getAgentOrigin(request: Request): Promise<string> {
    return resolveFarmAgentOrigin(await this.getRootMetadataBase(), new URL(request.url).origin);
  }

  /** The root layout's `metadataBase`, which generated agent files and list_pages link to. */
  private async getRootMetadataBase(): Promise<unknown> {
    const rootLayout = this.routeManager.getLayouts().get("/");
    const rootMetadata = rootLayout
      ? (await this.routeManager.loadLayoutModule(rootLayout.modulePath)).metadata
      : undefined;
    return (rootMetadata as { metadataBase?: unknown } | undefined)?.metadataBase;
  }

  /**
   * Reads page mirrors back through this dev server, the way its .md handler
   * renders pages, so Markdown sources and agent overrides are included. Requests
   * go to the server's own socket address: the page URLs carry the Host header,
   * which a client controls, and fetching them would let anyone who can reach a
   * network-exposed dev server point it at other hosts. Over HTTPS the certificate
   * is still checked against the requested hostname. HEAD reads nothing, since its
   * body is discarded.
   */
  private createDevMarkdownReader(req?: FarmRequest): (url: string) => Promise<string | null> {
    const socket = req?.socket as
      | { localAddress?: string; localPort?: number; encrypted?: boolean }
      | undefined;
    if (req?.method?.toUpperCase() === "HEAD" || !socket?.localAddress || !socket.localPort) {
      return async () => null;
    }
    if (socket.encrypted) {
      const address = { host: socket.localAddress, port: socket.localPort };
      return createFarmLlmsMarkdownReader((page) => requestOwnHttpsServer(page, address));
    }
    const host = socket.localAddress.includes(":")
      ? `[${socket.localAddress}]`
      : socket.localAddress;
    const localOrigin = `http://${host}:${socket.localPort}`;
    const read = createFarmLlmsMarkdownReader((page) => fetch(page));
    return (url) => {
      const target = new URL(url);
      return read(`${localOrigin}${target.pathname}${target.search}`);
    };
  }

  private async renderMetadataImage(
    req: FarmRequest,
    res: FarmResponse,
    options: {
      pathname: string;
      pagePath: string;
      params: Record<string, string>;
      searchParamsObject: Record<string, string | string[] | undefined>;
      image: {
        modulePath: string;
        kind: MetadataImageKind;
        sourceType?: "module" | "static";
        staticInfo?: StaticMetadataImageInfo;
      };
    },
  ): Promise<void> {
    const method = (req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.statusCode = 405;
      res.setHeader("Allow", "GET, HEAD");
      res.end();
      return;
    }

    if (options.image.sourceType === "static") {
      if (!options.image.staticInfo) {
        throw new Error(`Static metadata image ${options.image.modulePath} is missing file info`);
      }
      await this.writeStaticMetadataImageResponse(req, res, {
        modulePath: options.image.modulePath,
        staticInfo: options.image.staticInfo,
      });
      return;
    }

    const imageModule = await this.routeManager.loadRouteModule(options.image.modulePath);
    if (!imageModule.default) {
      throw new Error(
        `Metadata image module ${options.image.modulePath} does not export a default component or handler`,
      );
    }

    const imageProps: PageProps = {
      params: options.params,
      searchParams: createFarmSearchParams(options.searchParamsObject),
      path: options.pagePath,
    };
    const handlerResult = await resolveFarmMetadataImageValue(imageModule, imageProps, {
      renderer: this.getMetadataImageRenderer(),
      component: isRendererCompiledComponent(
        options.image.modulePath,
        this.config.renderer?.componentExtensions ?? [],
      ),
    });

    await this.writeMetadataImageResponse(req, res, handlerResult, imageModule);
  }

  private async writeMetadataImageResponse(
    req: FarmRequest,
    res: FarmResponse,
    value: unknown,
    imageModule: RouteModule,
  ): Promise<void> {
    const ifNoneMatch = req.headers["if-none-match"];
    const response = await createFarmMetadataImageResponse(value, imageModule, {
      method: req.method,
      ifNoneMatch: Array.isArray(ifNoneMatch) ? ifNoneMatch[0] : ifNoneMatch,
      renderer: this.getMetadataImageRenderer(),
    });
    await sendWebResponse(res as any, response);
  }

  /** The renderer that draws a metadata image: none for React, whose elements Satori reads directly. */
  private getMetadataImageRenderer() {
    return isReactRenderer(this.config.renderer) ? undefined : this.rendererRuntime;
  }

  private async writeStaticMetadataImageResponse(
    req: FarmRequest,
    res: FarmResponse,
    image: { modulePath: string; staticInfo: StaticMetadataImageInfo },
  ): Promise<void> {
    const method = (req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.statusCode = 405;
      res.setHeader("Allow", "GET, HEAD");
      res.end();
      return;
    }

    const etag = `"${image.staticInfo.hash}"`;
    const requestUrl = resolveFarmRequestURL(req, {
      trustProxy: this.config.server?.trustProxy,
    });
    const isVersioned = requestUrl.searchParams.get("v") === image.staticInfo.hash;

    res.setHeader("Content-Type", image.staticInfo.contentType);
    res.setHeader("Content-Length", image.staticInfo.byteLength);
    res.setHeader("ETag", etag);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Cache-Control",
      isVersioned ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate",
    );

    if (matchesFarmIfNoneMatch(req.headers["if-none-match"], etag)) {
      res.statusCode = 304;
      res.end();
      return;
    }

    res.statusCode = res.statusCode || 200;
    if (method === "HEAD") {
      res.end();
      return;
    }

    res.write(await fs.promises.readFile(image.modulePath));
    res.end();
  }

  private async renderRouteErrorBoundary(
    req: FarmRequest,
    res: FarmResponse,
    options: {
      pathname: string;
      params: Record<string, string>;
      layouts: Array<{ pattern: string; modulePath: string }>;
      searchParamsObject: Record<string, string | string[] | undefined>;
      middlewareMap: Map<string, any>;
      middlewareContext: Map<string, any>;
      pluginExposedContext: Map<string, any>;
      error: unknown;
      statusCode: number;
      errorModulePath: string;
      /** The boundary's directory pattern: it renders inside the layouts that cover it. */
      errorPattern?: string;
    },
  ): Promise<boolean> {
    try {
      if (res.headersSent || (res as any).writableEnded) {
        if (!(res as any).writableEnded) {
          res.end();
        }
        return true;
      }

      const errorModule = await this.routeManager.loadRouteModule(options.errorModulePath);
      if (!errorModule.default) {
        return false;
      }

      const ErrorComponent = errorModule.default;
      const errorElement = this.rendererRuntime.createElement(ErrorComponent, {
        ...createRouteStateProps({
          params: options.params,
          searchParamsObject: options.searchParamsObject,
          path: options.pathname,
          middlewareMap: options.middlewareMap,
          pluginExposedContext: options.pluginExposedContext,
        }),
        error: options.error,
        reset: () => {},
      });

      // The boundary renders inside its own segment's layouts and those above it, never inside a
      // deeper layout: a layout below the boundary that throws would throw again inside it.
      const boundaryLayouts =
        options.errorPattern === undefined
          ? options.layouts
          : options.layouts.filter((layout) =>
              routeBoundaryCoversDirectory(layout.pattern, options.errorPattern!),
            );
      const page = await this.renderStatusPage(
        errorElement,
        { key: `error:${options.errorPattern ?? "/"}`, modulePath: options.errorModulePath },
        boundaryLayouts,
        options.params,
      );

      // The error document goes out whole: wait for the layouts' Suspense boundaries.
      const html = await _runWithMiddlewareData(options.middlewareMap, () =>
        _runWithMiddlewareContext(options.middlewareContext, () =>
          this.renderElementToCompleteHTML(page.element),
        ),
      );
      res.statusCode = options.statusCode;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      // A PPR shell failure leaves the "miss" caching headers (s-maxage,
      // stale-while-revalidate, X-Farm-PPR) on res. Error responses must not be
      // cached by shared/CDN caches, so clear them here, matching renderError.
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (typeof res.removeHeader === "function") {
        res.removeHeader("X-Farm-PPR");
      }
      res.write(
        this.secureDocumentHTML(
          req,
          this.createFullHTML(html, page.bootstrap !== null, options.pathname, undefined, {
            req,
            bootstrapScript: page.bootstrap?.(options.pathname, {
              params: options.params,
              search: options.searchParamsObject,
              searchParams: options.searchParamsObject,
              path: options.pathname,
              ...(page.route?.page ? { error: serializeFarmStatusError(options.error, null) } : {}),
              ...(page.route?.page && options.middlewareMap.size > 0
                ? { middleware: { data: Object.fromEntries(options.middlewareMap) } }
                : {}),
            }),
          }),
        ),
      );
      res.end();
      return true;
    } catch (renderError) {
      logger.warn(`Failed to render route-level error boundary: ${renderError}`);
      return false;
    }
  }

  /**
   * A page whose route hydrates nothing as a root hydrates only islands, which hold their own
   * clicks, so nothing else on it is held, as in production. In the default engine a page has
   * islands when it is `async`, or renders something that is.
   */
  private isIslandsOnlyPage(req: FarmRequest): boolean {
    return (
      (this.islandValues() ||
        (isReactRenderer(this.config.renderer) &&
          (req as any).__FARM_HAS_ISOLATED_CLIENT_BOUNDARIES__ === true &&
          (req as any).__FARM_IS_CLIENT_COMPONENT__ !== true)) &&
      (req as any).__FARM_PAGE_SHOULD_HYDRATE__ !== true &&
      (req as any).__FARM_LAYOUT_SHOULD_HYDRATE__ !== true &&
      (req as any).__FARM_HAS_HYDRATABLE_ROUTE_SLOTS__ !== true
    );
  }

  /**
   * Whether the client starts while the body streams, so islands that arrive early hydrate before
   * slow Suspense content resolves. In islands mode it always does, and waits for the document by
   * itself where it has to; else on a page of React islands. Production decides the same.
   */
  private startsClientEarly(req: FarmRequest, capturesStaticShell: boolean): boolean {
    if (this.islandValues()) return true;
    const slots = (req as any).__FARM_ROUTE_SLOTS__;
    return (
      this.isIslandsOnlyPage(req) &&
      !capturesStaticShell &&
      !(Array.isArray(slots) && slots.length > 0)
    );
  }

  /**
   * Whether the layouts of a page that the server renders hydrate where the shell ends, before its
   * slow content arrives. Islands that such a page has without a tree hydrate at the end, as do route
   * slots. Production decides the same.
   */
  private hydratesAtShell(req: FarmRequest): boolean {
    const slots = (req as any).__FARM_ROUTE_SLOTS__;
    return (
      !this.islandValues() &&
      isReactRenderer(this.config.renderer) &&
      (req as any).__FARM_LAYOUT_SHOULD_HYDRATE__ === true &&
      (req as any).__FARM_PAGE_SHOULD_HYDRATE__ !== true &&
      (req as any).__FARM_IS_CLIENT_COMPONENT__ !== true &&
      (req as any).__FARM_PAGE_HAS_ISLANDS_OUTSIDE_TREE__ !== true &&
      !(Array.isArray(slots) && slots.length > 0)
    );
  }

  /**
   * The head script that holds a page's clicks and submits until it hydrates, which the client
   * replays once it has. Production writes it into the same pages, streamed or buffered.
   */
  private renderPreHydrationHold(req: FarmRequest): string {
    const hydrates =
      (req as any).__FARM_IS_CLIENT_COMPONENT__ === true ||
      (req as any).__FARM_SHOULD_HYDRATE__ === true ||
      (req as any).__FARM_HAS_HYDRATABLE_ROUTE_SLOTS__ === true;
    if (!hydrates) return "";
    return createPreHydrationClickQueueScript(this.isIslandsOnlyPage(req) ? "islands" : "document");
  }

  private async renderBufferedSSR(
    element: unknown,
    req: FarmRequest,
    res: FarmResponse,
    clearMiddlewareData?: () => void,
    options: {
      responseHeaders?: Record<string, string> | undefined;
      routeManifest?: ReturnType<RouteManager["generateClientManifest"]>;
      /** The rendered route, whose entry the document inlines for the client to boot with. */
      clientRoutePattern?: string;
      onComplete?: (html: string) => void | Promise<void>;
      captureStaticShell?: boolean;
      observabilityRoute?: string;
      onSuspenseHoleDetected?: () => void;
    } = {},
  ): Promise<void> {
    const startedAt = Date.now();
    const route = options.observabilityRoute || (req as any).__FARM_ROUTE__ || req.url || "/";
    if (hasActiveFarmEvents()) emitFarmEvent({ type: "render.stream.start", route });
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    for (const [key, value] of Object.entries(options.responseHeaders || {})) {
      res.setHeader(key, value);
    }

    try {
      const globalHref = this.devGlobalStylesheetHref();
      const styleHrefs = this.collectDevStyleHrefs(globalHref);
      const clientManifest = this.createDevBootClientManifest(req, options, {
        globalHref,
        styleHrefs,
      });

      const rawRouteSlots = (req as any).__FARM_ROUTE_SLOTS__;
      const routeSlots =
        Array.isArray(rawRouteSlots) && rawRouteSlots.length > 0
          ? rawRouteSlots.map((slot: Record<string, any>) => ({
              ...slot,
              modulePath:
                typeof slot.modulePath === "string"
                  ? toViteModuleId(slot.modulePath, this.config.root)
                  : slot.modulePath,
            }))
          : [];
      const deferredProps = prepareDeferredData({
        page: (req as any).__FARM_PROPS__ || {},
        slots: routeSlots,
      });
      const pagePath = (req as any).__FARM_PAGE_PATH__;
      const relativePath = pagePath
        ? toViteModuleId(pagePath, this.config.root)
        : "/src/app/page.tsx";
      const deploymentId = this.getDeploymentId();
      const i18nSnapshot = getFarmI18nClientSnapshot();
      const serializedI18n = i18nSnapshot ? serializeInlineValue(i18nSnapshot) : "null";
      const farmScripts = (markup: string) => this.stampFarmScripts(req, markup);
      const bootstrapScript = farmScripts(`<script data-farm-refresh-state>
window.__FARM_PROPS__ = ${serializeInlineValue((deferredProps.data as any).page)};
window.__FARM_ROUTE_SLOTS__ = ${serializeInlineValue((deferredProps.data as any).slots)};
window.__FARM_DEPLOYMENT_ID__ = ${serializeInlineValue(deploymentId)};
window.__FARM_PATH__ = ${JSON.stringify((req as any).__FARM_ROUTE__ || req.url || "/")};
window.__FARM_IS_CLIENT__ = ${(req as any).__FARM_IS_CLIENT_COMPONENT__ === true ? "true" : "false"};
window.__FARM_PAGE_SHOULD_HYDRATE__ = ${(req as any).__FARM_PAGE_SHOULD_HYDRATE__ === true ? "true" : "false"};
window.__FARM_LAYOUT_SHOULD_HYDRATE__ = ${(req as any).__FARM_LAYOUT_SHOULD_HYDRATE__ === true ? "true" : "false"};
window.__FARM_LAYOUTS__ = ${JSON.stringify((req as any).__FARM_LAYOUTS__ || [])};
window.__FARM_SHOULD_HYDRATE__ = ${(req as any).__FARM_SHOULD_HYDRATE__ === true ? "true" : "false"};
window.__FARM_HAS_ISOLATED_CLIENT_BOUNDARIES__ = ${
        (req as any).__FARM_HAS_ISOLATED_CLIENT_BOUNDARIES__ === true ? "true" : "false"
      };
window.__FARM_ISLAND_STRATEGY__ = ${JSON.stringify((req as any).__FARM_ISLAND_STRATEGY__ || "load")};
window.__FARM_PAGE_MODULE__ = ${JSON.stringify(relativePath)};
window.__FARM_LOADING_MODULE__ = ${JSON.stringify((req as any).__FARM_LOADING_MODULE_PATH__ || null)};
window.__FARM_ERROR_PAGES__ = ${JSON.stringify((req as any).__FARM_ERROR_PAGES__ || [])};
window.__FARM_MANIFEST__ = ${JSON.stringify(clientManifest)};
window.__FARM_INTEGRATION_API_MANIFEST__ = ${serializePlainEmptyOrJson(getRegisteredIntegrationAPIManifest())};
window.__FARM_I18N__ = ${serializedI18n};
</script>`);
      const deferredScript = farmScripts(createDeferredHydrationScript(deferredProps.records));
      const rendererHydrationScript = farmScripts(
        this.rendererRuntime.generateHydrationScript?.() || "",
      );
      const viteClientScript = farmScripts(`<script type="module" src="/@vite/client"></script>`);
      const farmClientScript = farmScripts(
        `<script type="module" src="/@farm/client.js"></script>`,
      );
      // This document always starts with the full client entry, never the islands boot.
      const holdScript = farmScripts(this.renderPreHydrationHold(req));
      const { html: content, head: rendererHead } = await this.renderElementToDocumentParts(
        element,
        {
          rejectLateNavigation: _isFarmMarkdownPageCheck(
            req.headers?.[FARM_MARKDOWN_PAGE_CHECK_HEADER],
          ),
        },
      );
      const {
        title,
        tags: metaTags,
        hasFavicon,
        hasExplicitTitle,
        viewport: viewportTags,
      } = renderMetadataHead((req as any).__FARM_METADATA__, {
        pathname: getFarmMetadataPathname(req),
        jsonLd: this.config.agent?.jsonLd,
      });
      const fallbackIcon = hasFavicon ? "" : renderFarmFallbackIconLink(this.config);
      // A renderer-emitted <title> (e.g. <svelte:head>) must take effect: the
      // first <title> in a document wins, so the fallback framework title is
      // suppressed when the renderer supplies one. Explicit metadata titles
      // still come first and win.
      const documentTitleTag =
        !hasExplicitTitle && /<title[\s>]/i.test(rendererHead) ? "" : `<title>${title}</title>`;
      const rendererHasTitle = /<title[\s>]/i.test(rendererHead);
      const alternateTags = i18nSnapshot
        ? renderI18nAlternateLinks(
            (req as any).__FARM_ROUTE__ || req.url || "/",
            i18nSnapshot,
            this.getI18nAlternateOptions(req, (req as any).__FARM_METADATA__),
          )
        : "";
      const themeDocument = createFarmThemeDocumentParts(
        this.config.theme,
        this.config.basePath,
        getFarmTheme(),
      );
      themeDocument.head = farmScripts(themeDocument.head);

      // A layout that returns its own full `<html>` document is composed as the
      // document (Farm assets merged in) rather than nested inside the shell,
      // matching the production build and avoiding invalid nested documents.
      const fullDocument = extractFarmFullDocument(
        markFarmDocumentLayouts(content, (req as any).__FARM_LAYOUT_PARAMS__),
      );
      let html: string;
      const globalStylesheetLink = this.devGlobalStylesheetLink(false, globalHref);
      const devStyleLinks = this.collectDevStyleLinks(styleHrefs);
      if (fullDocument) {
        const shouldReplaceLayoutTitle = hasExplicitTitle || rendererHasTitle;
        const documentHtml = shouldReplaceLayoutTitle
          ? removeFarmDocumentTitles(fullDocument)
          : fullDocument;
        const effectiveRendererHead = hasExplicitTitle
          ? removeFarmDocumentTitles(rendererHead)
          : rendererHead;
        html = composeFarmFullDocument(documentHtml, {
          fallbackIcon,
          viewport: viewportTags,
          htmlAttributes: `${
            i18nSnapshot
              ? ` lang="${escapeHtmlAttribute(i18nSnapshot.locale)}" dir="${escapeHtmlAttribute(i18nSnapshot.direction)}"`
              : ""
          }${themeDocument.attributes}`,
          replaceHtmlAttributes: [
            ...(i18nSnapshot ? ["lang", "dir"] : []),
            ...(themeDocument.attributes ? ["data-theme"] : []),
          ],
          stylesheets: [globalStylesheetLink, ...devStyleLinks].filter(Boolean).join("\n  "),
          headAssets: [
            themeDocument.head,
            `<meta name="farm-deployment-id" content="${escapeHtmlAttribute(deploymentId)}">`,
            hasExplicitTitle ? documentTitleTag : "",
            metaTags,
            alternateTags,
            effectiveRendererHead,
            renderFarmFontDevHead(this.config.root || process.cwd()),
            viteClientScript,
            rendererHydrationScript,
            bootstrapScript,
            holdScript,
            (req as any).__FARM_LAYOUT_SHOULD_HYDRATE__ ? "" : FARM_DOCUMENT_SHELL_SCRIPT,
          ]
            .filter(Boolean)
            .join("\n  "),
          bodyFooter: [deferredScript, farmClientScript].filter(Boolean).join("\n  "),
        });
      } else {
        html = `<!DOCTYPE html>
<html lang="${escapeHtmlAttribute(i18nSnapshot?.locale || "en")}"${
          i18nSnapshot ? ` dir="${i18nSnapshot.direction}"` : ""
        }${themeDocument.attributes}>
<head>
  ${themeDocument.head}
  <meta charset="utf-8">
  ${viewportTags}
  <meta name="farm-deployment-id" content="${escapeHtmlAttribute(deploymentId)}">
  ${fallbackIcon}
  ${documentTitleTag}${metaTags}${alternateTags}
  ${renderFarmFontDevHead(this.config.root || process.cwd())}
  ${globalStylesheetLink}${
    devStyleLinks.length > 0 ? devStyleLinks.map((l) => `\n  ${l}`).join("") : ""
  }${rendererHead ? `\n  ${rendererHead}` : ""}
  ${viteClientScript}
  ${rendererHydrationScript}
  ${bootstrapScript}${holdScript ? `\n  ${holdScript}` : ""}
</head>
<body class="">
  <div id="root">${content}</div>
  ${deferredScript}
  ${farmClientScript}
</body>
</html>`;
      }

      if (hasActiveFarmEvents()) {
        emitFarmEvent({
          type: "render.stream.shellReady",
          route,
          durationMs: Date.now() - startedAt,
        });
      }
      const securedHtml = this.secureDocumentHTML(req, html);
      if ((req.method || "GET").toUpperCase() !== "HEAD") res.write(securedHtml);
      res.end();
      // The buffered document is rendered per request and never split at a
      // static boundary, so a shell capture must not store it: caching it
      // would serve this visitor's data to everyone until revalidation.
      if (!options.captureStaticShell) await options.onComplete?.(securedHtml);
      if (hasActiveFarmEvents()) {
        emitFarmEvent({
          type: "render.stream.complete",
          route,
          durationMs: Date.now() - startedAt,
        });
      }
    } catch (error) {
      // A thrown Response, redirect() or notFound() answers the request (the page's catch sends
      // it), as on the streaming path and in production: none of them is a render error.
      if (!isWebResponse(error) && !isFarmRedirectError(error) && !isFarmNotFoundError(error)) {
        emitFarmRenderError(req, route, error);
      }
      throw error;
    } finally {
      clearMiddlewareData?.();
    }
  }

  /**
   * Whether the root layout returns its own `<html>` document, checked as the client's layout
   * boundary checks it: call a plain synchronous layout and look at what it returns. Knowing
   * this up front keeps a static-shell capture on the buffered path from the first request; a
   * layout this cannot call (async, a class, or one using hooks) is recognized from the first
   * chunk of its render.
   */
  private async rootLayoutRendersDocument(req: FarmRequest): Promise<boolean> {
    const modulePath =
      ((req as any).__FARM_ROOT_LAYOUT_PATH__ as string | undefined) ??
      (typeof this.routeManager.getLayouts === "function"
        ? this.routeManager.getLayouts().get("/")?.modulePath
        : undefined);
    if (!modulePath) return false;
    try {
      const Layout = (await this.routeManager.loadLayoutModule(modulePath)).default;
      if (
        typeof Layout !== "function" ||
        Layout.prototype?.isReactComponent ||
        Layout.constructor?.name === "AsyncFunction"
      ) {
        return false;
      }
      const cached = documentLayouts.get(Layout);
      if (cached !== undefined) return cached;
      let rendersDocument = false;
      try {
        const rendered = (Layout as (props: { children: null; params: object }) => unknown)({
          children: null,
          params: {},
        });
        rendersDocument =
          this.rendererRuntime.isValidElement(rendered) &&
          (rendered as { type?: unknown }).type === "html";
      } catch {
        rendersDocument = false;
      }
      documentLayouts.set(Layout, rendersDocument);
      return rendersDocument;
    } catch {
      return false;
    }
  }

  private async renderWithSSR(
    element: any,
    req: FarmRequest,
    res: FarmResponse,
    clearMiddlewareData?: () => void,
    options: {
      responseHeaders?: Record<string, string> | undefined;
      routeManifest?: ReturnType<RouteManager["generateClientManifest"]>;
      /** The rendered route, whose entry the document inlines for the client to boot with. */
      clientRoutePattern?: string;
      onComplete?: (html: string) => void | Promise<void>;
      captureStaticShell?: boolean;
      observabilityRoute?: string;
      onSuspenseHoleDetected?: () => void;
      /** The error page's markup, for a page that failed below its loading.tsx after the shell. */
      renderLateError?: (error: unknown) => Promise<string>;
      /** The late redirect() or notFound() of the layouts that the browser keeps, or null. */
      keptLayouts?: Promise<unknown>;
    } = {},
  ): Promise<void> {
    const runtime = this.rendererRuntime;
    const renderToPipeableStream =
      runtime.renderToPipeableStream ??
      (getFarmRendererStreamingCapabilitiesForRuntime(this.config.renderer, "node").web &&
      runtime.renderToReadableStream
        ? pipeFarmRendererWebStream(runtime)
        : undefined);
    const fullDocumentRouteKey =
      options.observabilityRoute || (req as any).__FARM_ROUTE__ || req.url || "/";
    // A route known to render a full-document layout streams that document, on any renderer
    // that streams: the renderer's output is held until its <body>, so Farm's head assets go
    // into the layout's head, as production does. A static-shell capture takes the buffered
    // path, which composes the whole document. So does the anonymous check behind a page's
    // Markdown source, where a late redirect() must still set the status.
    const streamDocument =
      fullDocumentRoutes.has(fullDocumentRouteKey) || (await this.rootLayoutRendersDocument(req));
    if (
      !renderToPipeableStream ||
      _isFarmMarkdownPageCheck(req.headers?.[FARM_MARKDOWN_PAGE_CHECK_HEADER]) ||
      (streamDocument && options.captureStaticShell)
    ) {
      return this.renderBufferedSSR(element, req, res, clearMiddlewareData, options);
    }

    return new Promise((resolve, reject) => {
      const streamStartTime = Date.now();
      const observabilityRoute =
        options.observabilityRoute || (req as any).__FARM_ROUTE__ || req.url || "/";
      const deploymentId = this.getDeploymentId();
      if (hasActiveFarmEvents()) {
        emitFarmEvent({ type: "render.stream.start", route: observabilityRoute });
      }
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      for (const [key, value] of Object.entries(options.responseHeaders || {})) {
        res.setHeader(key, value);
      }
      // Islands mode answers navigations as the production server does: a navigation the
      // browser streams (F-Stream: flush) gets a marker after each React flush, with the random
      // token sent in F-Flush, so page content cannot forge one.
      const islandsMode = Boolean(islands && this.islandValues());
      const flushToken =
        islandsMode && requestHeader(req, "f-stream") === "flush" ? createFarmFlushToken() : "";
      const flushMarker = flushToken ? Buffer.from(farmFlushMarker(flushToken)) : undefined;
      if (islandsMode) {
        for (const name of ["F-Values", "F-Layouts", "F-Render", "F-Stream"]) {
          appendResponseVary(res, name);
        }
        if (requestHeader(req, "f-layouts") || flushToken) {
          res.setHeader("Cache-Control", "private, no-store");
        }
        if (flushToken) res.setHeader("F-Flush", flushToken);
      }
      const htmlParts: string[] = [];
      // Splitting a static shell out of the stream requires knowing where the
      // first dynamic boundary is, and only the renderer that emitted the
      // markers can say. Without that, every chunk would look static and a
      // per-request response would be cached as a shared shell, so skip the
      // shell entirely rather than guess.
      const findStaticShellBoundary = this.rendererRuntime.findStaticShellBoundary;
      let staticShellParts: string[] | undefined =
        options.captureStaticShell && findStaticShellBoundary ? [] : undefined;
      let staticShellClosed = false;
      let suspenseHoleEmitted = false;
      let didError = false;
      // redirect() and notFound() thrown while React renders the shell's first
      // pass (a synchronous page under a loading boundary) still decide the
      // response, because nothing has been sent. One thrown after the shell
      // went out can only be recovered in the document.
      let shellFlushed = false;
      let pendingNavigationError: unknown = null;
      let lateNavigationError: unknown = null;
      // An error that takes the whole page with it, not only its loading.tsx: without that file it
      // fails the shell. Production renders none, so there it always answers with the error page.
      let pendingPageError: { error: unknown } | null = null;
      let latePageError: { error: unknown } | null = null;

      // Get the page path for client-side hydration
      const pagePath = (req as any).__FARM_PAGE_PATH__;
      const isClientComponent = (req as any).__FARM_IS_CLIENT_COMPONENT__ === true;
      const relativePath = pagePath
        ? toViteModuleId(pagePath, this.config.root)
        : "/src/app/page.tsx";

      // The route entries this page boots with; the client imports the rest from
      // the manifest module when a navigation first needs another route.
      const globalHref = this.devGlobalStylesheetHref();
      const styleHrefs = this.collectDevStyleHrefs(globalHref);
      const clientManifest = this.createDevBootClientManifest(req, options, {
        globalHref,
        styleHrefs,
      });

      // Inject page props, component info, and the boot manifest for client-side SPA
      const rawRouteSlots = (req as any).__FARM_ROUTE_SLOTS__;
      const routeSlotPayload =
        Array.isArray(rawRouteSlots) && rawRouteSlots.length > 0
          ? rawRouteSlots.map((slot: Record<string, any>) => ({
              ...slot,
              modulePath:
                typeof slot.modulePath === "string"
                  ? toViteModuleId(slot.modulePath, this.config.root)
                  : slot.modulePath,
            }))
          : [];
      const deferredProps = prepareDeferredData({
        page: (req as any).__FARM_PROPS__ || {},
        slots: routeSlotPayload,
      });
      const i18nSnapshot = getFarmI18nClientSnapshot();
      const serializedI18n = i18nSnapshot ? serializeInlineValue(i18nSnapshot) : "null";
      const propsScript = `<script data-farm-refresh-state>
window.__FARM_PROPS__ = ${serializeInlineValue((deferredProps.data as any).page)};
window.__FARM_ROUTE_SLOTS__ = ${serializeInlineValue((deferredProps.data as any).slots)};
window.__FARM_DEPLOYMENT_ID__ = ${serializeInlineValue(deploymentId)};
window.__FARM_PATH__ = ${JSON.stringify((req as any).__FARM_ROUTE__ || req.url || "/")};
window.__FARM_IS_CLIENT__ = ${isClientComponent ? "true" : "false"};
window.__FARM_PAGE_SHOULD_HYDRATE__ = ${
        (req as any).__FARM_PAGE_SHOULD_HYDRATE__ === true ? "true" : "false"
      };
window.__FARM_LAYOUT_SHOULD_HYDRATE__ = ${
        (req as any).__FARM_LAYOUT_SHOULD_HYDRATE__ === true ? "true" : "false"
      };
window.__FARM_LAYOUTS__ = ${JSON.stringify((req as any).__FARM_LAYOUTS__ || [])};
window.__FARM_SHOULD_HYDRATE__ = ${(req as any).__FARM_SHOULD_HYDRATE__ === true ? "true" : "false"};
window.__FARM_HAS_ISOLATED_CLIENT_BOUNDARIES__ = ${
        (req as any).__FARM_HAS_ISOLATED_CLIENT_BOUNDARIES__ === true ? "true" : "false"
      };
window.__FARM_ISLAND_STRATEGY__ = ${JSON.stringify((req as any).__FARM_ISLAND_STRATEGY__ || "load")};
window.__FARM_PAGE_MODULE__ = ${JSON.stringify(relativePath)};
window.__FARM_LOADING_MODULE__ = ${JSON.stringify(
        (req as any).__FARM_LOADING_MODULE_PATH__ || null,
      )};
window.__FARM_ERROR_PAGES__ = ${JSON.stringify((req as any).__FARM_ERROR_PAGES__ || [])};
window.__FARM_MANIFEST__ = ${JSON.stringify(clientManifest)};
window.__FARM_INTEGRATION_API_MANIFEST__ = ${serializePlainEmptyOrJson(getRegisteredIntegrationAPIManifest())};
window.__FARM_I18N__ = ${serializedI18n};
</script>${renderFarmFormStateScript()}`;
      // An islands-only page starts with the boot entry, as in production, unless the app runs
      // client code at load (RFC 0003, section 10).
      const islandsOnlyPage = this.isIslandsOnlyPage(req);
      // A page whose route hydrates as one root that waits starts with it too, naming that root.
      const rootStrategy = (req as any).__FARM_ISLAND_STRATEGY__ as string | undefined;
      const waitingRoot =
        this.islandValues() &&
        !islandsOnlyPage &&
        (req as any).__FARM_HAS_HYDRATABLE_ROUTE_SLOTS__ !== true &&
        rootStrategy !== undefined &&
        rootStrategy !== "load"
          ? (req as any).__FARM_LAYOUT_SHOULD_HYDRATE__ === true
            ? "root"
            : "__farm_page__"
          : null;
      // Under `farm dev --mobile` every page is a shell's screen, which needs the client at once
      // (for navigation and the shell's ready signal), not when the page first needs it.
      const bootClient =
        (islandsOnlyPage || waitingRoot !== null) &&
        !staticShellParts &&
        resolveFarmPlatform() !== "mobile" &&
        canBootFarmIslandsClient(this.config);
      const hydrationClickQueueScript = bootClient
        ? createBootClickHoldScript(waitingRoot ?? "")
        : this.renderPreHydrationHold(req);
      // What a renderer needs before it hydrates, such as Solid's hydration globals. The buffered
      // document and production write it too.
      const rendererHydrationScript = this.rendererRuntime.generateHydrationScript?.() || "";

      const {
        title,
        tags: metaTags,
        hasFavicon,
        hasExplicitTitle,
        viewport: viewportTags,
      } = renderMetadataHead((req as any).__FARM_METADATA__, {
        pathname: getFarmMetadataPathname(req),
        jsonLd: this.config.agent?.jsonLd,
      });
      const fallbackIcon = hasFavicon ? "" : renderFarmFallbackIconLink(this.config);
      const i18nAlternateTags = i18nSnapshot
        ? renderI18nAlternateLinks(
            (req as any).__FARM_ROUTE__ || req.url || "/",
            i18nSnapshot,
            this.getI18nAlternateOptions(req, (req as any).__FARM_METADATA__),
          )
        : "";
      const fontHead = renderFarmFontDevHead(this.config.root || process.cwd());
      const themeDocument = createFarmThemeDocumentParts(
        this.config.theme,
        this.config.basePath,
        getFarmTheme(),
      );

      // React 19: ensure root is a single DOM node so streaming starts early (avoids Fragment delay).
      // A hydrating layout tree already starts with its layout boundary, and the client hydrates
      // #root with exactly that tree (as production renders it), so it must not gain a wrapper.
      const streamRoot =
        (req as any).__FARM_LAYOUT_SHOULD_HYDRATE__ === true
          ? element
          : this.rendererRuntime.createElement("div", { style: { display: "contents" } }, element);
      const devStyleLinks = this.collectDevStyleLinks(styleHrefs);
      const globalStylesheetLink = this.devGlobalStylesheetLink(true, globalHref);
      const cspNonce = this.getCspNonce(req);
      // The shell and footer are Farm's own markup. Renderer chunks and the
      // late not-found recovery hold app output, so they only keep nonces
      // the renderer or the app was given.
      const stampDocumentHTML = (html: string) => stampFarmCspNonce(html, cspNonce || "");
      const filterDocumentHTML = (html: string) =>
        cspNonce ? filterFarmCspNonces(html, cspNonce) : html;
      const createLateRecovery = async () =>
        latePageError
          ? createLateErrorRecovery(
              await options.renderLateError!(latePageError.error),
              cspNonce || "",
            )
          : this.createLateNavigationRecoveryHTML(
              lateNavigationError,
              resolveFarmRequestURL(req, { trustProxy: this.config.server?.trustProxy }).pathname,
              cspNonce || "",
            );
      const marksShell =
        !staticShellParts && deferredProps.records.length === 0 && this.hydratesAtShell(req);
      const mark = marksShell ? Buffer.from(FARM_SHELL_MARK) : flushMarker;
      const earlyClient = marksShell || this.startsClientEarly(req, Boolean(staticShellParts));
      const earlyClientScript = bootClient
        ? createFarmDevBootScript(waitingRoot, rootStrategy)
        : FARM_DEV_EARLY_CLIENT_SCRIPT;
      const { pipe, abort } = renderToPipeableStream(streamRoot, {
        nonce: cspNonce,
        formState: getFarmFormState(),
        onShellReady() {
          const pendingError = pendingNavigationError ?? pendingPageError?.error;
          if (pendingNavigationError || pendingPageError) {
            abort?.(pendingError);
            if (clearMiddlewareData) {
              clearMiddlewareData();
            }
            reject(pendingError);
            return;
          }
          shellFlushed = true;
          const shellReadyMs = Date.now() - streamStartTime;
          if (hasActiveFarmEvents()) {
            emitFarmEvent({
              type: "render.stream.shellReady",
              route: observabilityRoute,
              durationMs: shellReadyMs,
            });
          }
          if (process.env.FARM_VERBOSE) {
            console.log(`[FARM STREAM] onShellReady at ${shellReadyMs}ms`);
          }
          const shell = `<!DOCTYPE html>
<html lang="${escapeHtmlAttribute(i18nSnapshot?.locale || "en")}"${
            i18nSnapshot ? ` dir="${i18nSnapshot.direction}"` : ""
          }${themeDocument.attributes}>
<head>
  ${themeDocument.head}
  <meta charset="utf-8">
  ${viewportTags}
  <meta name="farm-deployment-id" content="${escapeHtmlAttribute(deploymentId)}">
  ${fallbackIcon}
  <title>${title}</title>${metaTags}${i18nAlternateTags}
  ${fontHead}
  ${globalStylesheetLink}${
    devStyleLinks.length > 0 ? devStyleLinks.map((l) => `\n  ${l}`).join("") : ""
  }
  <script type="module" src="/@vite/client"></script>${rendererHydrationScript ? `\n  ${rendererHydrationScript}` : ""}
  ${propsScript}
  ${hydrationClickQueueScript}
</head>
<body class="">${earlyClient ? `\n  ${earlyClientScript}` : ""}
  <div id="root">`;
          // A full document opens from React's own <html> instead (documentTransform).
          // Farm's shell waits for React's first chunk: the head elements React writes first
          // (a component's <meta> or <title>) go into its head.
          let pendingShell = streamDocument ? "" : stampDocumentHTML(shell);
          let heldHead = "";
          const releaseShell = (complete: boolean): string | null => {
            const split = takeFarmHoistedHead(heldHead, complete);
            if (!split) return null;
            // As in the buffered document, a component's <title> replaces the fallback one.
            const shellHead =
              !hasExplicitTitle && /<title[\s>]/i.test(split.head)
                ? removeFarmDocumentTitles(pendingShell)
                : pendingShell;
            const opened = appendFarmHead(shellHead, split.head);
            pendingShell = "";
            heldHead = "";
            htmlParts.push(opened);
            staticShellParts?.push(opened);
            res.write(opened);
            return split.body;
          };

          // A full document: its head gets the assets the buffered path composes in. They are
          // Farm's own markup, so they carry the nonce; the layout's markup kept only the nonces
          // the renderer or the app gave it (cspNonceRewriter).
          // The early client entry goes right after the layout's own <body>.
          const withEarlyClient = (document: { html: string; rootOpened: boolean }) =>
            earlyClient
              ? {
                  ...document,
                  html: document.html.replace(
                    /<body\b[^>]*>/i,
                    (open) => `${open}\n  ${stampDocumentHTML(earlyClientScript)}`,
                  ),
                }
              : document;
          const createDocumentTransform = () =>
            createFarmStreamedDocumentTransform(
              (opening) =>
                withEarlyClient(
                  openFarmStreamedDocument(
                    markFarmDocumentLayouts(
                      hasExplicitTitle ? removeFarmDocumentTitles(opening) : opening,
                      (req as any).__FARM_LAYOUT_PARAMS__,
                    ),
                    {
                      fallbackIcon,
                      viewport: viewportTags,
                      htmlAttributes: `${
                        i18nSnapshot
                          ? ` lang="${escapeHtmlAttribute(i18nSnapshot.locale)}" dir="${escapeHtmlAttribute(i18nSnapshot.direction)}"`
                          : ""
                      }${themeDocument.attributes}`,
                      replaceHtmlAttributes: [
                        ...(i18nSnapshot ? ["lang", "dir"] : []),
                        ...(themeDocument.attributes ? ["data-theme"] : []),
                      ],
                      stylesheets: stampDocumentHTML(
                        [globalStylesheetLink, ...devStyleLinks].filter(Boolean).join("\n  "),
                      ),
                      headAssets: stampDocumentHTML(
                        [
                          themeDocument.head,
                          `<meta name="farm-deployment-id" content="${escapeHtmlAttribute(deploymentId)}">`,
                          hasExplicitTitle ? `<title>${title}</title>` : "",
                          metaTags,
                          i18nAlternateTags,
                          fontHead,
                          `<script type="module" src="/@vite/client"></script>`,
                          rendererHydrationScript,
                          propsScript,
                          hydrationClickQueueScript,
                          (req as any).__FARM_LAYOUT_SHOULD_HYDRATE__
                            ? ""
                            : FARM_DOCUMENT_SHELL_SCRIPT,
                        ]
                          .filter(Boolean)
                          .join("\n  "),
                      ),
                      // The footer follows the streamed body.
                      bodyFooter: "",
                    },
                  ),
                ),
              stampDocumentHTML(shell),
            );
          let documentTransform = streamDocument ? createDocumentTransform() : undefined;

          let firstChunk = true;
          let checkedFullDocument = false;
          let documentPrefix = "";
          const cspNonceRewriter = cspNonce ? createFarmCspNonceRewriter(cspNonce) : undefined;
          const cspStreamDecoder = cspNonceRewriter ? new TextDecoder() : undefined;
          // `renderedText` is React's output, which tells whether the route renders a document;
          // `chunkText` is what the response sends.
          const recordRenderedChunk = (chunkText: string, renderedText = chunkText) => {
            if (!checkedFullDocument && renderedText) {
              documentPrefix += renderedText;
              const prefix = classifyFarmDocumentPrefix(documentPrefix);
              if (prefix !== "pending") {
                checkedFullDocument = true;
                documentPrefix = "";
                if (prefix === "document") fullDocumentRoutes.add(fullDocumentRouteKey);
                // A route that no longer renders one streams in Farm's shell again.
                else fullDocumentRoutes.delete(fullDocumentRouteKey);
              }
            }
            if (!chunkText) return;
            htmlParts.push(chunkText);

            if (staticShellParts && findStaticShellBoundary && !staticShellClosed) {
              const dynamicIndex = findStaticShellBoundary(chunkText);
              if (dynamicIndex >= 0) {
                if (dynamicIndex > 0) {
                  staticShellParts.push(chunkText.slice(0, dynamicIndex));
                }
                staticShellClosed = true;
                if (!suspenseHoleEmitted) {
                  suspenseHoleEmitted = true;
                  options.onSuspenseHoleDetected?.();
                }
              } else {
                staticShellParts.push(chunkText);
              }
            }
          };
          const writableStream = new Writable({
            write(chunk, encoding, callback) {
              // A flush marker goes out in order with React's chunks, and stays out of what is
              // recorded (the PPR shell, the document check).
              if (mark && chunk === mark) {
                if (pendingShell) releaseShell(true);
                const marker = documentTransform ? documentTransform.write(mark.toString()) : mark;
                res.write(marker, () => {
                  if (typeof (res as any).flush === "function") (res as any).flush();
                  callback();
                });
                return;
              }
              if (firstChunk && process.env.FARM_VERBOSE) {
                console.log(`[FARM STREAM] first pipe chunk at ${Date.now() - streamStartTime}ms`);
                firstChunk = false;
              }
              const chunkText = Buffer.isBuffer(chunk)
                ? cspStreamDecoder
                  ? cspStreamDecoder.decode(chunk, { stream: true })
                  : chunk.toString()
                : String(chunk);
              let securedChunkText = cspNonceRewriter
                ? cspNonceRewriter.write(chunkText)
                : chunkText;
              let held = false;
              if (pendingShell) {
                heldHead += securedChunkText;
                if (classifyFarmDocumentPrefix(heldHead) === "document") {
                  // A document that rootLayoutRendersDocument() could not foresee, on its route's
                  // first request. Farm's shell has not gone out, so the document replaces it.
                  // A document has no static shell to capture.
                  documentTransform = createDocumentTransform();
                  staticShellParts = undefined;
                  securedChunkText = heldHead;
                  pendingShell = "";
                  heldHead = "";
                } else {
                  const body = releaseShell(false);
                  if (body === null) {
                    callback();
                    return;
                  }
                  securedChunkText = body;
                  held = true;
                }
              }
              const outputText = documentTransform
                ? documentTransform.write(securedChunkText)
                : securedChunkText;
              // Record a route that renders a document, so later requests know it from the start.
              recordRenderedChunk(outputText, securedChunkText);

              const onWrite = () => {
                if (typeof (res as any).flush === "function") (res as any).flush();
                callback();
              };
              if (documentTransform) {
                if (outputText) res.write(outputText, onWrite);
                else callback();
              } else if (cspNonceRewriter || held) res.write(securedChunkText, onWrite);
              else res.write(chunk, encoding, onWrite);
            },
            final: (callback) => {
              if (!options.keptLayouts) return endStream(callback);
              // A late redirect() or notFound() in a layout that stays ends the page as its own.
              void options.keptLayouts.then((error) => {
                lateNavigationError ??= error;
                endStream(callback);
              });
            },
          });
          const endStream = (callback: (error?: Error | null) => void) => {
            // React ended before the shell went out: what it held is all there is.
            if (pendingShell) {
              const body = releaseShell(true);
              if (body) {
                htmlParts.push(body);
                staticShellParts?.push(body);
                res.write(body);
              }
            }
            if (lateNavigationError || latePageError) {
              const recovering = createLateRecovery();
              lateNavigationError = null;
              latePageError = null;
              recovering.then(
                (recovery: string) => {
                  const filtered = filterDocumentHTML(recovery);
                  const secured = documentTransform ? documentTransform.write(filtered) : filtered;
                  htmlParts.push(secured);
                  res.write(secured);
                  finishStream(callback);
                },
                (error: unknown) => {
                  logger.error(`Could not recover from a late error: ${error}`);
                  finishStream(callback);
                },
              );
              return;
            }
            finishStream(callback);
          };
          const finishStream = (callback: (error?: Error | null) => void) => {
            if (cspNonceRewriter) {
              const rewritten = cspNonceRewriter.write(cspStreamDecoder!.decode(), true);
              const tail = documentTransform ? documentTransform.write(rewritten) : rewritten;
              recordRenderedChunk(tail, rewritten);
              if (tail) res.write(tail);
            }
            const documentEnd = documentTransform?.end();
            if (documentEnd?.text) {
              recordRenderedChunk(documentEnd.text, "");
              res.write(documentEnd.text);
            }
            const footer = stampDocumentHTML(
              createDocumentFooter({
                suspenseRevealFallback: DEV_SUSPENSE_REVEAL_FALLBACK,
                deferredHydrationScript: createDeferredHydrationScript(deferredProps.records),
                earlyClient,
                // A full document: Farm's #root closes only where Farm opened it.
                ...(documentEnd?.document ? { closeRoot: documentEnd.rootOpened } : {}),
              }),
            );
            htmlParts.push(footer);
            res.write(footer);
            res.end();
            callback();
            if (clearMiddlewareData) {
              clearMiddlewareData();
            }
            // A shell capture without a renderer-owned boundary detector has
            // nothing safe to store: falling back to the full streamed
            // response would cache one visitor's rendered data as the shared
            // shell. Cache only what was actually split out as static.
            if (
              !didError &&
              options.onComplete &&
              (!options.captureStaticShell || staticShellParts)
            ) {
              if (staticShellParts) {
                staticShellParts.push(
                  createDocumentFooter({
                    suspenseRevealFallback: DEV_SUSPENSE_REVEAL_FALLBACK,
                    refreshPPR: staticShellClosed,
                    earlyClient,
                  }),
                );
              }

              const cachedHtml = staticShellParts ? staticShellParts.join("") : htmlParts.join("");
              Promise.resolve(options.onComplete(cachedHtml)).catch((error) => {
                logger.warn(`Failed to cache PPR shell: ${error}`);
              });
            }
            if (hasActiveFarmEvents()) {
              emitFarmEvent({
                type: "render.stream.complete",
                route: observabilityRoute,
                durationMs: Date.now() - streamStartTime,
              });
            }
            resolve();
          };

          // The shell goes out with React's first chunk (releaseShell), without waiting for a
          // write callback, which can delay the fallback until the whole response is ready under
          // some dev-server wrappers.
          if (typeof (res as any).flush === "function") {
            (res as any).flush();
          }
          // React calls flush() on its destination after each flush it writes.
          if (mark) {
            (writableStream as any).flush = () => {
              writableStream.write(mark);
              // Only the first one ends the shell.
              if (marksShell) (writableStream as any).flush = () => {};
            };
          }
          pipe(writableStream);
        },
        onShellError(error) {
          didError = true;
          if (!isWebResponse(error) && !isFarmRedirectError(error) && !isFarmNotFoundError(error)) {
            logger.error(`SSR shell error: ${error}`);
            emitFarmRenderError(req, observabilityRoute, error);
          }

          if (clearMiddlewareData) {
            clearMiddlewareData();
          }

          reject(error);
        },
        onError(error, errorInfo) {
          didError = true;
          if (isFarmRedirectError(error) || isFarmNotFoundError(error)) {
            if (!shellFlushed) pendingNavigationError ??= error;
            else lateNavigationError ??= error;
            return FARM_LATE_PAGE_DIGEST;
          }
          if (options.renderLateError && failedWholeRoutePage(errorInfo)) {
            // The page's own catch reports the error it answers with.
            if (!shellFlushed) {
              pendingPageError ??= { error };
              return;
            }
            latePageError ??= { error };
          }
          if (!isWebResponse(error)) {
            logger.error(`SSR streaming error: ${error}`);
            emitFarmRenderError(req, observabilityRoute, error);
          }
          if (latePageError?.error === error) return FARM_LATE_PAGE_DIGEST;
        },
      });
    });
  }

  /**
   * Answer a redirect() or notFound() thrown by middleware, before anything was
   * sent. Returns false for any other error.
   */
  async respondToNavigationError(
    req: FarmRequest,
    res: FarmResponse,
    error: unknown,
  ): Promise<boolean> {
    if (isFarmRedirectError(error)) {
      const redirect = getFarmRedirectError(error)!;
      res.statusCode = redirect.status;
      // Middleware runs before locale routing; like ctx.redirect(), the target
      // goes out as written (the production runner does the same).
      res.setHeader("Location", redirect.url);
      res.end();
      return true;
    }
    if (isFarmNotFoundError(error)) {
      await this.render404(req, res);
      return true;
    }
    return false;
  }

  /**
   * The redirect a page-data request for `request` ended with. A `redirect()`
   * target is localized as a document render localizes it; a thrown 3xx
   * Response keeps its Location as written, as a document render sends it.
   */
  async resolvePageDataRedirect(
    request: Request,
    error: unknown,
  ): Promise<FarmPageDataRedirect | null> {
    const redirect = getFarmPageDataRedirect(error);
    if (!redirect || !isFarmRedirectError(error)) return redirect;
    return {
      status: redirect.status,
      location: await this.runWithRequestContext(request, () =>
        this.localizeRedirectUrl(redirect.location),
      ),
    };
  }

  private localizeRedirectUrl(url: string): string {
    const snapshot = getFarmI18nClientSnapshot();
    return snapshot ? localizeFarmRedirectUrl(url, snapshot.locale, snapshot) : url;
  }

  /**
   * The not-found page the renderer's `routes()` mapped, or undefined when the renderer has no route
   * rules and the not-found lookup scans `src/app` as before.
   */
  private getRendererNotFoundPath(): string | null | undefined {
    return this.config.renderer?.routes ? this.routeManager.getRendererNotFoundPath() : undefined;
  }

  /**
   * Runs the server action a form or a client component posted to a page, whose modules are loaded.
   * Null for any other request.
   */
  private answerActionPost(req: FarmRequest, actionRequest: Request): Promise<Response | null> {
    // Route middleware has run by now: an action reads its context as the page does.
    return _runWithMiddlewareData(toMiddlewareMap((req as any).__FARM_MIDDLEWARE_DATA__), () =>
      _runWithMiddlewareContext(toMiddlewareMap((req as any).__FARM_MIDDLEWARE_CONTEXT__), () =>
        handleFarmFormActionRequest(
          actionRequest,
          resolveServerActionsConfig(this.config.serverActions),
          // Before a rewrite, the URL the browser posted to.
          new URL(
            (req as { originalUrl?: string }).originalUrl ?? req.url ?? "/",
            actionRequest.url,
          ).href,
          { localizeRedirect: (url) => this.localizeRedirectUrl(url) },
        ),
      ),
    );
  }

  /** The root layout the not-found page renders in, or undefined in an app without one. */
  private async loadNotFoundLayout(): Promise<
    { module: Record<string, any>; modulePath: string } | undefined
  > {
    // A renderer's route rules can put the root layout anywhere; the route table has it.
    const rendererRootLayout = this.config.renderer?.routes
      ? this.routeManager.getLayouts().get("/")?.modulePath
      : undefined;
    const appDir = path.join(this.config.root, this.config.srcDir, "app");
    const modulePath = (
      rendererRootLayout
        ? [rendererRootLayout]
        : getFarmRendererComponentExtensions(this.config.renderer).map((extension) =>
            path.join(appDir, `layout${extension}`),
          )
    ).find((layoutPath) => fs.existsSync(layoutPath));
    if (!modulePath) return undefined;
    const module = (await this.routeManager.loadLayoutModule(modulePath)) as Record<string, any>;
    return { module, modulePath };
  }

  /** The app's not-found component, or null when it relies on the built-in page. */
  private async loadNotFoundModule(): Promise<Record<string, any> | null> {
    const notFoundPath = resolveFarmNotFoundComponentPath(
      this.config,
      getFarmAppDirectories(this.config),
      this.getRendererNotFoundPath(),
    );
    if (!notFoundPath) return null;
    return (await this.routeManager.loadRouteModule(notFoundPath)) as Record<string, any>;
  }

  private async loadNotFoundComponent(): Promise<unknown> {
    return (await this.loadNotFoundModule())?.default ?? null;
  }

  /** The not-found document's head: layout and not-found metadata, as production renders it. */
  private async notFoundMetadataHead(
    req: FarmRequest,
    layoutModule: Record<string, any> | null,
    notFoundModule: Record<string, any> | null,
  ): Promise<{ head: string; metadata: Record<string, any> }> {
    const metadata = await resolveFarmNotFoundMetadata([layoutModule], notFoundModule);
    const { title, tags, hasFavicon } = renderMetadataHead(metadata);
    const location = req.__FARM_NOT_FOUND__
      ? this.stampFarmScripts(req, FARM_NOT_FOUND_LOCATION_SCRIPT)
      : "";
    return {
      head: `${hasFavicon ? "" : `${renderFarmFallbackIconLink(this.config)}\n  `}<title>${title}</title>${tags}${location}`,
      metadata,
    };
  }

  private createDefaultNotFoundElement(): unknown {
    return createDefaultNotFoundElement(
      this.rendererRuntime,
      applyFarmBasePath("/", this.config.basePath),
    );
  }

  /**
   * A redirect() or notFound() thrown after the shell was sent can no longer
   * change the status. Like Next.js, finish the document so it recovers:
   * redirect in the browser, or swap the page for the not-found UI and mark
   * the document noindex.
   */
  private async createLateNavigationRecoveryHTML(
    error: unknown,
    pathname: string,
    nonce: string,
  ): Promise<string> {
    if (isFarmRedirectError(error)) {
      return createLateRedirectRecovery(
        this.localizeRedirectUrl(getFarmRedirectError(error)!.url),
        nonce,
      );
    }
    // The layouts are already in the streamed shell, so only the page area is
    // replaced. A not-found page that needs context from its layout cannot
    // render on its own; recover with the built-in page instead.
    let content: string | undefined;
    const NotFoundComponent = await this.loadNotFoundComponent();
    if (NotFoundComponent) {
      try {
        content = await this.renderElementToCompleteHTML(
          await this.wrapWithIntegrationProviders(
            this.rendererRuntime.createElement(NotFoundComponent, { pathname }),
          ),
        );
      } catch (error) {
        logger.warn(`not-found page could not render outside its layout, using Farm's: ${error}`);
      }
    }
    content ??=
      DEFAULT_NOT_FOUND_STYLE_TAG +
      (await this.renderElementToCompleteHTML(this.createDefaultNotFoundElement()));
    return createLateNotFoundRecovery(content, nonce);
  }

  /**
   * The error page for a page that failed after its loading state was sent: the nearest error.tsx
   * that renders without its layouts, which are in the streamed shell, or the default error page.
   */
  private async renderLateErrorPage(
    req: FarmRequest,
    error: unknown,
    boundaries: ReadonlyArray<{ modulePath: string }>,
    routeState: Parameters<typeof createRouteStateProps>[0],
  ): Promise<string> {
    for (const boundary of boundaries) {
      try {
        const errorModule = await this.routeManager.loadRouteModule(boundary.modulePath);
        if (!errorModule.default) continue;
        return await this.renderElementToCompleteHTML(
          await this.wrapWithIntegrationProviders(
            this.rendererRuntime.createElement(errorModule.default, {
              ...createRouteStateProps(routeState),
              error,
              reset: () => {},
            }),
          ),
        );
      } catch (renderError) {
        logger.warn(`Failed to render route-level error boundary: ${renderError}`);
      }
    }
    return this.createDefaultErrorContent(req, error, resolveDefaultErrorStatus(error));
  }

  private async render404(req: FarmRequest, res: FarmResponse): Promise<void> {
    res.statusCode = 404;

    const pathname = resolveFarmRequestURL(req, {
      trustProxy: this.config.server?.trustProxy,
    }).pathname;

    // `renderer: false` has no pages to render; a miss answers like an API miss, as in production.
    if (isFarmRendererDisabled(this.config.renderer)) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Not found", pathname }));
      return;
    }

    // The not-found page is a page document: it names this deployment, and a navigation from
    // another deployment's page is refused, as for an app page. A page that threw notFound()
    // has already passed that check and named it.
    if (res.getHeader(FARM_DEPLOYMENT_ID_HEADER) === undefined) {
      const deploymentMismatch = this.getDeploymentMismatch(req);
      if (deploymentMismatch) {
        await sendWebResponse(res, createFarmDeploymentMismatchResponse(deploymentMismatch));
        return;
      }
      this.applyDeploymentHeaders(req, res);
    }

    // Agents that navigate in Markdown (a `.md` URL or `Accept: text/markdown`)
    // get a Markdown error body instead of the HTML not-found shell.
    const acceptHeader = req.headers.accept;
    const accept = Array.isArray(acceptHeader) ? acceptHeader.join(",") : acceptHeader;
    if (farmRequestWantsMarkdown(pathname, accept)) {
      res.setHeader("Content-Type", FARM_MARKDOWN_CONTENT_TYPE);
      res.setHeader("X-Farm-Markdown-Error", "404");
      res.setHeader("Cache-Control", "no-store");
      res.end(createFarmMarkdownErrorBody(404, pathname, this.config.basePath || "/"));
      return;
    }

    try {
      // The root layout's metadata applies to the 404 page whether or not the app has its own.
      const layout = await this.loadNotFoundLayout();

      // The app's not-found page, or the built-in one.
      const notFoundPath = resolveFarmNotFoundComponentPath(
        this.config,
        getFarmAppDirectories(this.config),
        this.getRendererNotFoundPath(),
      );

      const notFoundModule = notFoundPath ? await this.loadNotFoundModule() : null;
      const NotFoundComponent = notFoundModule?.default ?? null;
      const page = await this.renderStatusPage(
        NotFoundComponent
          ? this.rendererRuntime.createElement(NotFoundComponent, { pathname })
          : this.createDefaultNotFoundElement(),
        { key: "not-found", modulePath: (NotFoundComponent && notFoundPath) || "" },
        layout ? [{ pattern: "/", modulePath: layout.modulePath }] : [],
        {},
      );

      // The not-found document goes out whole, with its 404: renderToString would throw
      // on a layout that suspends (a lazy component or a use() read), so wait for every
      // Suspense boundary as a buffered page render does.
      const content = await this.renderElementToCompleteHTML(page.element);

      const { head, metadata } = await this.notFoundMetadataHead(
        req,
        layout?.module ?? null,
        notFoundModule,
      );
      const html = this.createFullHTML(
        content,
        page.bootstrap !== null,
        pathname,
        NotFoundComponent ? head : head + DEFAULT_NOT_FOUND_STYLE_TAG,
        {
          req,
          metadata,
          bootstrapScript: page.bootstrap?.(pathname, { params: {}, path: pathname, pathname }),
        },
      );
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.write(this.secureDocumentHTML(req, html));
      res.end();
    } catch (error) {
      throw new Error(`Failed to render the 404 page: ${error}`);
    }
  }

  /** Farm's own error page, with the error's details in development. */
  private createDefaultErrorContent(req: FarmRequest, error: unknown, statusCode: number): string {
    const isDev = process.env.NODE_ENV === "development";
    const requestUrl = resolveFarmRequestURL(req, {
      trustProxy: this.config.server?.trustProxy,
    });
    const diagnostics = isDev
      ? createDefaultErrorDiagnostics(error, this.config.root || process.cwd())
      : undefined;
    const statusText = getDefaultErrorStatusText(statusCode);
    return this.stampFarmScripts(
      req,
      createDefaultErrorMarkup({
        statusCode,
        statusText,
        requestPath: requestUrl.pathname,
        method: req.method || "GET",
        message: diagnostics?.message,
        errorName: diagnostics?.name,
        stack: diagnostics?.stack,
        sourceFrame: diagnostics?.sourceFrame,
        development: isDev,
        farmVersion: FARM_VERSION,
        nodeVersion: process.version,
        mode: isDev ? "development" : "production",
      }),
    );
  }

  private async renderError(
    req: FarmRequest,
    res: FarmResponse,
    error: unknown,
    statusCode = 500,
  ): Promise<void> {
    if (res.headersSent || (res as any).writableEnded) {
      if (!(res as any).writableEnded) {
        res.end();
      }
      return;
    }

    res.statusCode = statusCode;
    const statusText = getDefaultErrorStatusText(statusCode);
    const html = this.createFullHTML(
      this.createDefaultErrorContent(req, error, statusCode),
      false,
      resolveFarmRequestURL(req, { trustProxy: this.config.server?.trustProxy }).pathname,
      `${renderFarmFallbackIconLink(this.config)}\n  <title>${statusCode} - ${statusText}</title>`,
      { req },
    );

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.write(this.secureDocumentHTML(req, html));
    res.end();
  }

  /**
   * Where i18n hreflang alternates resolve to absolute URLs: the route's
   * metadataBase, otherwise the request origin under the same trustProxy rule
   * as every other request URL.
   */
  private getI18nAlternateOptions(
    req: FarmRequest | undefined,
    metadata: unknown,
  ): FarmLocaleAlternateLinkOptions {
    return {
      metadataBase: (metadata as { metadataBase?: unknown } | undefined)?.metadataBase,
      origin: req
        ? resolveFarmRequestURL(req, { trustProxy: this.config.server?.trustProxy }).origin
        : undefined,
      languages: (metadata as { alternates?: { languages?: unknown } } | undefined)?.alternates
        ?.languages,
    };
  }

  private createFullHTML(
    content: string,
    isClientComponent = false,
    requestPath = "/",
    metadataHead?: string,
    alternates: { req?: FarmRequest; metadata?: unknown; bootstrapScript?: string } = {},
  ): string {
    const i18nSnapshot = getFarmI18nClientSnapshot();
    const farmScripts = (html: string) => this.stampFarmScripts(alternates.req, html);
    const clientScript = isClientComponent
      ? `  ${farmScripts(`<script type="module" src="/@farm/client.js"></script>`)}`
      : "";
    const viteClientScript = farmScripts(`<script type="module" src="/@vite/client"></script>`);
    const integrationManifestScript = farmScripts(`<script>
window.__FARM_DEPLOYMENT_ID__ = ${serializeInlineValue(this.getDeploymentId())};
window.__FARM_INTEGRATION_API_MANIFEST__ = ${JSON.stringify(getRegisteredIntegrationAPIManifest())};
${i18nSnapshot ? `window.__FARM_I18N__ = ${serializeInlineValue(i18nSnapshot)};` : ""}
</script>`);
    const bootstrapScript = alternates.bootstrapScript
      ? farmScripts(alternates.bootstrapScript)
      : "";
    const alternateLinks = i18nSnapshot
      ? renderI18nAlternateLinks(
          requestPath,
          i18nSnapshot,
          this.getI18nAlternateOptions(alternates.req, alternates.metadata),
        )
      : "";
    const fontHead = renderFarmFontDevHead(this.config.root || process.cwd());
    const themeDocument = createFarmThemeDocumentParts(
      this.config.theme,
      this.config.basePath,
      getFarmTheme(),
    );
    themeDocument.head = farmScripts(themeDocument.head);
    const rendererHydrationScript = farmScripts(
      this.rendererRuntime.generateHydrationScript?.() || "",
    );
    // The route metadata, when the caller has it, also carries the merged `viewport` exports.
    const viewportTags = renderViewportHead((alternates.metadata as Record<string, any>)?.viewport);

    const globalHref = this.devGlobalStylesheetHref();
    const globalStylesheetLink = this.devGlobalStylesheetLink(true, globalHref);
    const devStyleLinks = this.collectDevStyleLinks(this.collectDevStyleHrefs(globalHref));
    // A layout that returns its own full `<html>` document must not be nested
    // inside this shell (that yields invalid nested `<html>`/`<head>`/`<body>`).
    // Compose Farm's managed assets into the layout's document instead, matching
    // the production build's `hasFullDocument` path.
    const fullDocument = extractFarmFullDocument(markFarmDocumentLayouts(content));
    if (fullDocument) {
      return composeFarmFullDocument(
        metadataHead ? removeFarmDocumentTitles(fullDocument) : fullDocument,
        {
          fallbackIcon: metadataHead ? undefined : renderFarmFallbackIconLink(this.config),
          viewport: viewportTags,
          htmlAttributes: `${
            i18nSnapshot
              ? ` lang="${escapeHtmlAttribute(i18nSnapshot.locale)}" dir="${escapeHtmlAttribute(i18nSnapshot.direction)}"`
              : ""
          }${themeDocument.attributes}`,
          replaceHtmlAttributes: [
            ...(i18nSnapshot ? ["lang", "dir"] : []),
            ...(themeDocument.attributes ? ["data-theme"] : []),
          ],
          stylesheets: [globalStylesheetLink, ...devStyleLinks].filter(Boolean).join("\n  "),
          headAssets: [
            themeDocument.head,
            `<meta name="farm-deployment-id" content="${escapeHtmlAttribute(this.getDeploymentId())}">`,
            metadataHead,
            alternateLinks,
            fontHead,
            viteClientScript,
            rendererHydrationScript,
            integrationManifestScript,
            bootstrapScript,
          ]
            .filter(Boolean)
            .join("\n  "),
          bodyFooter: clientScript.trim(),
        },
      );
    }

    return `<!DOCTYPE html>
<html lang="${escapeHtmlAttribute(i18nSnapshot?.locale || "en")}"${
      i18nSnapshot ? ` dir="${i18nSnapshot.direction}"` : ""
    }${themeDocument.attributes}>
<head>
  ${themeDocument.head}
  <meta charset="utf-8">
  ${viewportTags}
  <meta name="farm-deployment-id" content="${escapeHtmlAttribute(this.getDeploymentId())}">
  ${metadataHead ?? `${renderFarmFallbackIconLink(this.config)}\n  <title>Farm.js App</title>`}${alternateLinks}
  ${fontHead}
  ${globalStylesheetLink}${
    devStyleLinks.length > 0 ? devStyleLinks.map((l) => `\n  ${l}`).join("") : ""
  }
  ${viteClientScript}
  ${rendererHydrationScript}
  ${integrationManifestScript}
  ${bootstrapScript}
</head>
<body class="">
  <div id="root">${content}</div>
${clientScript}
</body>
</html>`;
  }

  private getCspNonce(req: FarmRequest): string | undefined {
    const value = (req as any).__FARM_CSP_NONCE__;
    return typeof value === "string" ? value : undefined;
  }

  /** Stamp the response nonce on markup Farm generates (never on rendered app output). */
  private stampFarmScripts(req: FarmRequest | undefined, html: string): string {
    // Explicit: a background render (ISR regeneration) must not pick up the
    // nonce of the request that scheduled it.
    return stampFarmCspNonce(html, (req && this.getCspNonce(req)) || "");
  }

  /**
   * The last pass over a document that holds rendered app output: scripts
   * keep the response nonce only when Farm or the app (through getCspNonce())
   * gave it to them.
   */
  private secureDocumentHTML(req: FarmRequest, html: string): string {
    const nonce = this.getCspNonce(req);
    return nonce ? filterFarmCspNonces(html, nonce) : html;
  }

  private applyDeploymentHeaders(req: FarmRequest, res: FarmResponse): void {
    const deploymentId = this.getDeploymentId();
    res.setHeader(FARM_DEPLOYMENT_ID_HEADER, deploymentId);
    if ((req.method || "GET").toUpperCase() !== "GET") return;

    // A client-sent X-Forwarded-Proto counts only behind a trusted proxy, as in production.
    const isSecure =
      _resolveCachedFarmRequestURL(req, { trustProxy: this.config.server?.trustProxy }).protocol ===
      "https:";
    const cookie = createFarmDeploymentCookie(deploymentId, this.config.basePath || "/", isSecure);
    const existing = res.getHeader("Set-Cookie");

    if (Array.isArray(existing)) {
      res.setHeader("Set-Cookie", [...existing, cookie]);
    } else if (existing) {
      res.setHeader("Set-Cookie", [String(existing), cookie]);
    } else {
      res.setHeader("Set-Cookie", cookie);
    }
  }

  private getDeploymentMismatch(req: FarmRequest) {
    const headerVal = req.headers[FARM_DEPLOYMENT_ID_HEADER];
    const cookieVal = req.headers.cookie;
    if (!headerVal && !cookieVal) return null;
    const headers = new Headers();
    if (headerVal)
      headers.set(
        FARM_DEPLOYMENT_ID_HEADER,
        Array.isArray(headerVal) ? headerVal.join("; ") : headerVal,
      );
    if (cookieVal)
      headers.set("cookie", Array.isArray(cookieVal) ? cookieVal.join("; ") : cookieVal);
    return getFarmDeploymentMismatch(
      { method: req.method || "GET", headers },
      this.getDeploymentId(),
    );
  }

  private getDeploymentId(): string {
    return this.config.deploymentId || "development";
  }
}
