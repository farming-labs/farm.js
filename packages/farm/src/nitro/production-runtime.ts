export { markPagePosition, markLayoutPosition } from "../renderer/react/page-position";
export { _runWithAfterRequest } from "../after";
export { createFarmAppManifestResponse } from "../app-manifest";
export {
  appMiddlewareMayHandlePath,
  configMiddlewareMayHandlePath,
  farmPathGuardCoversEndpoint,
  farmPathGuardCoversPage,
} from "../middleware/may-handle";
export { farmSecretsMatch } from "../secret-compare";
export { createFarmLayoutSelector } from "../routing/layout-selector";
export { getFarmDynamicLayoutKey } from "../navigation/segment-navigation";
export {
  createFarmDocsLayoutTree,
  createFarmLayoutBoundary,
  farmDocsLayoutsWrapPage,
  placeFarmDocsLayoutRoot,
} from "../server/docs-layout-tree";
export {
  createFarmStatusRoute,
  createFarmStatusTree,
  serializeFarmStatusError,
} from "../server/status-page";
export {
  isInRouteFolderScope as isInFarmRouteFolderScope,
  routeBoundaryCoversDirectory,
} from "../routing/route-groups";
export {
  mergeRouteRenderingDirectiveConfig,
  resolveRouteSharedCacheControl,
} from "../route-rendering";
export { materializeSSGRoutePath } from "../ssg-paths";
export { mergeFarmLayerConfigs } from "../layer-config";
export type { FarmServerConfig } from "../server-http";
export {
  bufferFarmRequestBody,
  cloneFarmRequestWithContext,
  createFarmNodeRequestAbortSignal,
  createFarmRequestBodyErrorResponse,
  matchesFarmIfNoneMatch,
  readFarmRequestBody,
  readNodeRequestBody,
  resolveFarmServerConfig,
} from "../server-http";
export { createFarmProductionLifecycle } from "../production-lifecycle";
export {
  _registerFarmStorageModules,
  disposeStorage as disposeFarmStorage,
  initStorage as initFarmStorage,
} from "../storage";
export { resolveFarmPreviewDeployment } from "../deployment-environment";
export { applyFarmPreviewRobotsTag } from "../preview-noindex";
export {
  createLateNotFoundRecovery,
  createLateRedirectRecovery,
} from "../navigation/late-navigation-recovery";
export {
  FARM_NOT_FOUND_LOCATION_SCRIPT,
  readFarmNotFoundPathname,
} from "../navigation/not-found-request";
export {
  resolveFarmDocsEngineRouteLabel,
  resolveFarmDocsRouteLabel,
  resolveFarmMarkdownRouteLabel,
  resolveFarmMCPRouteLabel,
  setFarmRouteLabel,
} from "../route-label";
export {
  _getRequestCookieReadCount,
  _getRequestReadCount,
  _runWithCurrentRequest,
  _runWithFarmCspNonce,
  _withFarmTrustedProxyOrigin,
  getCurrentRequest,
  resolveFarmWebRequestOrigin,
} from "../server/request";
export {
  _countRequestQueryReads,
  _getRequestQueryReadCount,
  _resolveCurrentCspNonce,
} from "../server/request-bridge";
export {
  createBootClickHoldScript,
  createDocumentClickHoldScript,
  createPreHydrationClickQueueScript,
} from "../server/prehydration-hold-script";
export { _setFarmSearchPreserveRoutes } from "../client/search-preserve-routes";
export { createFarmNativeTreeResponse } from "../mobile/native-tree";
export { fetchFarmExternalRewrite } from "../server/response";
export { _runWithAPIRequestRuntime } from "../api/server-context";
export { resolveFarmAPIConfig } from "../api/config";
export { FARM_INTERNAL_SERVER_ERROR_BODY, isFarmAPIPathname } from "../api/runtime";
export { resolveFarmAPIServerBasePath } from "../api/server-path";
export {
  configureFarmCache,
  createFarmCacheKey,
  getFarmDataCache,
  normalizeRevalidatePath,
} from "../cache";
// Server-only, unlike `@farm.js/core/i18n`: `../i18n/config` imports `node:path`
// and the generated client hydration entry imports that public entry.
export { resolveFarmI18nConfig } from "../i18n/config";
export {
  _farmPathDetectsLocale,
  createFarmLocaleCookie,
  getFarmLocaleVaryHeaders,
} from "../i18n/resolver";
export {
  localizeFarmHref,
  localizeFarmPathname,
  localizeFarmRedirectUrl,
  stripFarmLocaleFromPathname,
} from "../i18n/routing";
export { renderFarmLocaleAlternateLinks } from "../i18n/alternates";
export {
  addMetadataImageReference,
  addMetadataMarkdownAlternate,
  mergeMetadata,
  mergeModuleViewport,
  renderMetadataHead,
  renderViewportHead,
  resolveFarmNotFoundMetadata,
  resolveMetadataTitle,
} from "../metadata";
export {
  pendingFarmDocumentPrefix,
  ensureFarmDocumentMeta,
  markFarmRenderedHead,
} from "../server/full-document";
export { FARM_DOCUMENT_SHELL_SCRIPT } from "../client/document-shell-script";
export { createFarmMetadataRouteResponse } from "../metadata-route";
export { generateNativeMCPPluginSource } from "./native-mcp-source";
export {
  _isFarmOwnedResponse,
  _markFarmOwnedResponse,
  _withFarmResponseHeaders,
} from "../owned-response";
export type { FarmAgentJsonLd } from "../agent-config";
export {
  createFarmAgentRobots,
  resolveFarmAgentCrawlers,
  type FarmAgentCrawlers,
  type ResolvedFarmAgentCrawlers,
} from "../agent-crawlers";
export {
  createFarmDefaultSitemap,
  resolveFarmAgentSitemap,
  type FarmAgentSitemapUserConfig,
  type ResolvedFarmAgentSitemap,
} from "../agent-sitemap";
export { collectFarmDefaultMCPPages, resolveFarmDefaultMCPServer } from "../agent-mcp";
export { handleFarmDefaultMCPRequest } from "../agent-mcp-handler";
export { createFarmAiCatalogResponse, listFarmMCPLlmsTxtLinks } from "../ai-catalog";
export { registerFarmMCPServer } from "../mcp-catalog";
export {
  _listFarmRegisteredMCPServerTools,
  _observeFarmRegisteredMCPResponse,
  _readFarmRegisteredMCPCalls,
} from "../registered-mcp";
export { createFarmApiCatalogResponse } from "../api-catalog";
export {
  collectFarmLlmsTxtPages,
  createFarmDefaultLlmsTxt,
  createFarmLlmsMarkdownReader,
  isFarmPageNoIndex,
  readFarmLlmsMarkdownFrom,
  renderFarmLlmsFullTxt,
  resolveFarmAgentOrigin,
  createFarmLlmsFullRenderer,
  resolveFarmLlmsTxtConfig,
  type FarmLlmsTxtUserConfig,
  type ResolvedFarmLlmsTxtConfig,
} from "../llms-txt";
export {
  applyProductionMiddlewareHeaders,
  createProductionMiddlewareRunner,
  _hasPrivateFarmRequestHeaders,
  _withFarmDeploymentCookie,
  _withFarmGuardedResponseCache,
} from "../middleware/production-runtime";
export {
  createFarmDeploymentMismatchResponse,
  FARM_DEPLOYMENT_ID_HEADER,
  getFarmDeploymentMismatch,
  withoutFarmDeploymentCookie,
} from "../deployment";
export { _farmPluginsKeepResponsesPrivate } from "../plugin-runtime-endpoint";
export { normalizeFarmUserPlugins } from "../plugin-config";
export { _runWithMiddlewareContext, _runWithMiddlewareData } from "../middleware/server";
export {
  getFarmRedirectError,
  isFarmNotFoundError,
  isFarmRedirectError,
} from "../navigation-errors";
export {
  configureFarmObservability,
  emitFarmEvent,
  hasActiveFarmEvents,
  runWithFarmRequestSpan,
} from "../observability";
export {
  createFarmInstrumentationLifecycle,
  resolveFarmInstrumentationRuntime,
} from "../instrumentation-runtime";
export { resolveFarmRouteContext, withFarmRouteContext } from "../route-context";
export { _setDefaultFarmThemeConfig, getTheme } from "../theme/server";
export { applyFarmThemeDocument, createFarmThemeDocumentParts } from "../theme/server-runtime";
export {
  createDefaultErrorMarkup,
  getDefaultErrorStatusText,
  resolveDefaultErrorStatus,
} from "../components/error-page";
export {
  createDefaultNotFoundElement,
  DEFAULT_NOT_FOUND_STYLE_TAG,
} from "../components/default-not-found-element";
export { DEFAULT_NOT_FOUND_STYLES } from "../components/not-found-styles";
export {
  hasFarmHtmlPreloadToken,
  manageFarmDocumentPreloads,
  manageFarmHtmlPreloads,
  manageFarmLinkHeaderPreloads,
  reportFarmPreloadWarnings,
} from "../preload";
export { createFarmSearchParams, searchParamsToObject } from "../search-params";
export { parseRoutePath, matchRoute as matchFarmPageRoute } from "../utils";
export { compareRouteSpecificity, getRoutePatternSpecificity } from "../routing/specificity";
export { createFarmLegacyRequest } from "./legacy-request";
export {
  renderFarmLegacyErrorHtml,
  renderFarmLegacyHtml,
  serializeFarmInlineValue,
} from "./legacy-runtime";
export {
  normalizeFarmTrailingSlashPathname,
  resolveFarmTrailingSlashRedirect,
  setFarmTrailingSlashPreference,
  toFarmTrailingSlashPageRequest,
} from "../trailing-slash";
export { applyFarmBasePath, setFarmBasePath, stripFarmBasePath } from "../base-path";
export { appendFarmRedirectQuery } from "../redirect-query";
export {
  applyConfigResponseHeaders,
  createConfigHeadersMatcher,
  createConfigRedirectMatcher,
  createConfigRewriteMatcher,
} from "../plugins/config-routes";
export { isDeferred, prepareDeferredData, snapshotDeferredData } from "../deferred";
export {
  applyFarmCspNonceToResponse,
  createFarmCspNonce,
  filterFarmCspNonces,
  getFarmSecurityHeader,
  resolveFarmSecurityConfig,
  stampFarmCspNonce,
} from "../security";
export { _applyFarmMobileShellClient } from "../mobile/shell-response";
export {
  _checkFarmMobileShellRoute,
  _isFarmMobileShellRenderRequest,
} from "../mobile/shell-render";

export function appendFarmLinkHeader(headers: Headers, value: string): void {
  const current = headers.get("Link");
  if (!current) {
    headers.set("Link", value);
    return;
  }
  if (current !== value && !current.endsWith(`, ${value}`)) {
    headers.set("Link", `${current}, ${value}`);
  }
}
export {
  getFarmFormState,
  handleFarmFormActionRequest,
  renderFarmFormStateScript,
} from "../form-actions";
export { ignoreFarmHeldValues, installFarmIslandValues } from "../client/island-values";
export { getSharedLayoutPrefixLength, parseFarmLayoutChainHeader } from "../navigation/render-plan";
export { createFarmMobileSessionPlugin } from "../mobile/session";
export { createFarmNativeServerFnPlugin } from "../mobile/native-server-fn-handler";
