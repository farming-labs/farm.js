"use client";

/**
 * `@farm.js/core/client` for an app whose renderer isn't React. That entry also exports `Link` and
 * React hooks, so it imports React, which such an app doesn't install. Farm resolves imports of it
 * here instead (`farmRendererNeutralEntriesPlugin`), its own browser entry's included: everything
 * that runs without React, and a `Link` and hooks that say where to find the renderer's own.
 *
 * `root-neutral.test.ts` compares the exports with `client.ts`. Add a new client export to both.
 */
import { reactApi } from "./react-api";

export {
  APIClientError,
  createApiClients,
  createAPIClient,
  createServerAPIClient,
} from "./api/client";
export {
  enableCrossTabCacheInvalidation,
  FARM_CACHE_INVALIDATION_CHANNEL,
} from "./cache-invalidation-broadcast";
export { enableLiveCacheInvalidation } from "./cache-invalidation-event-source";
export {
  clearPersistedCache,
  defineClientCacheAdapter,
  FARM_CLIENT_CACHE_PERSIST_VERSION,
  initConfiguredClientCachePersistence,
  initPersistedClientCache,
  storageClientCacheAdapter,
} from "./client-cache-persistence";
export { getFarmClientDataCache, normalizeFarmClientCacheKey } from "./client-cache";
export {
  createIntegrationApi,
  createIntegrationClient,
  createIntegrationClients,
  createIntegrations,
  createIntegrationServerClient,
  getIntegrationAPIManifest,
  IntegrationClientError,
  integrationClients,
  integrationsClient,
  integrationsServer,
} from "./integration-client";
export {
  api,
  endpoint,
  defineIntegrationAPI,
  defineIntegrationAPIOperation,
} from "./integration-api";
export { fetchServerQuery, prefetchServerQuery } from "./server-query-runtime";
export { createStore } from "./store-core";
export { getTheme, setTheme, toggleTheme } from "./theme/runtime";
export {
  SPARouter,
  getRouter,
  navigateTo,
  prefetch,
  pushState,
  readPageState,
  replaceState,
} from "./client/spa-router";
export { delegateNavigation } from "./client/navigation-delegate";
export { installChunkErrorRecovery, isChunkLoadError } from "./client/chunk-recovery";
export { createClientPluginManager, FarmClientPluginManager } from "./client/plugin";

export const Link = /* @__PURE__ */ reactApi("Link");
export const useAction = /* @__PURE__ */ reactApi("useAction()");
export const useBlocker = /* @__PURE__ */ reactApi("useBlocker()");
export const useFetcher = /* @__PURE__ */ reactApi("useFetcher()");
export const useMutation = /* @__PURE__ */ reactApi("useMutation()");
export const useNavigation = /* @__PURE__ */ reactApi("useNavigation()");
export const usePageState = /* @__PURE__ */ reactApi("usePageState()");
export const useRouter = /* @__PURE__ */ reactApi("useRouter()");
export const useScrollRestoration = /* @__PURE__ */ reactApi("useScrollRestoration()");
export const useServerQuery = /* @__PURE__ */ reactApi("useServerQuery()");
export const useTheme = /* @__PURE__ */ reactApi("useTheme()");
