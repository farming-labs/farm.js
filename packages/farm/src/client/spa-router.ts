"use client";

import { readDeferredDataResponse } from "../deferred";
import { createClientCancellation } from "../client-cancellation";
import { notifyHistoryChange, notifyRouterHistoryChange } from "./history-sync";
import {
  createFarmDeploymentMismatchError,
  createFarmDeploymentRequestHeaders,
  isFarmDeploymentMismatchResponse,
} from "../deployment";
import {
  createFarmNavigationScroll,
  type FarmNavigationScrollStage,
  getHashTargetElement,
  keepFarmPageScroll,
  scrollToFarmHash,
} from "./hash-target";
import { createFarmViewportPrefetch } from "./viewport-prefetch";
import { prefetchFarmLink } from "./link-prefetch";
import {
  isFarmBlockedNavigationURL,
  isFarmCurrentPage,
  isFarmExternalNavigationURL,
  resolveFarmNavigationURL,
} from "./navigation-url";
import { applyFarmMetadataToDocument, type NavigationMetadata } from "./metadata-reconciler";
import type { FarmClientNavigationSession, FarmClientPluginManager } from "./plugin";
import { _hydrateFarmI18n, isFarmLocaleChangeHref } from "../i18n/client-state";
import { _hydrateFarmTheme } from "../theme/navigation";
import type { FarmI18nClientSnapshot } from "../i18n/types";
import type { FarmIslandStrategy } from "../island";
import type { FarmRouteRenderPlan } from "../navigation/render-plan";
import {
  readFarmPageDataRedirect,
  type FarmPageDataRedirect,
} from "../navigation/page-data-redirect";
import { getFarmIslandValueHeaders } from "./island-value-protocol";
import { runFarmNavigationDelegates } from "./navigation-delegate";
import {
  attachFallbackFarmSPARouter,
  detachFallbackFarmSPARouter,
  FARM_PAGE_STATE_KEY,
  getInstalledFarmSPARouter,
  readPageState,
} from "./router-runtime";

export { getHashTargetElement } from "./hash-target";
export { isFarmExternalNavigationURL } from "./navigation-url";
export { getInstalledFarmSPARouter, readPageState } from "./router-runtime";

/**
 * Farm.js SPA Router
 *
 * Provides client-side navigation without full page reloads.
 * Features:
 * - Prefetch on viewport intersection
 * - Prefetch on hover
 * - Page caching
 * - History API integration
 * - Scroll restoration
 */

interface PageData {
  props: Record<string, any>;
  modulePath: string;
  loadingModulePath?: string | null;
  canonicalPath?: string;
  isClientComponent?: boolean;
  shouldHydrate?: boolean;
  islandStrategy?: FarmIslandStrategy | null;
  renderPlan?: FarmRouteRenderPlan;
  fragment?: {
    html: string;
    /** The head tags the page and its layouts render themselves, or a fetched document's head. */
    head?: string;
    layoutPatterns: string[];
    /** The key each layout's boundary carries in `html`: its pattern with the params in it. */
    layoutKeys?: string[];
    /** Whether `html` starts with the `<html>` of a root layout the page does not show. */
    opensDocument?: boolean;
    /** The document that the layouts on screen render, for a refresh (document-shell.ts). */
    documentShell?: string;
  };
  metadata?: NavigationMetadata;
  layoutModules?: string[];
  /** The patterns of the layouts that the browser rebuilds from their server trees. */
  treeLayouts?: string[];
  routeSlots?: RouteSlotPageData[];
  interception?: {
    from?: string;
    slots: string[];
  };
  i18n?: FarmI18nClientSnapshot;
  /** The theme the fragment was rendered with, in an app with the `theme` config. */
  theme?: string;
  /** Opens the rest of a page whose `fragment` has only its shell (navigation-stream-client.ts). */
  openStream?: (() => unknown) | null;
}

interface RouteSlotPageData {
  name: string;
  ownerPattern: string;
  containerId: string;
  interception: boolean;
  fallback: boolean;
  modulePath: string;
  isClientComponent: boolean;
  shouldHydrate: boolean;
  props: Record<string, any>;
}

export interface RouterOptions {
  prefetchTimeout?: number;
  cacheMaxAge?: number;
  scrollRestoration?: boolean;
  shouldUseDocumentNavigation?: (pathname: string) => boolean;
  /** Links open documents until the one on screen has arrived, which then stops loading. */
  documentNavigationWhileLoading?: boolean;
  deploymentId?: string;
  /**
   * Islands mode in `farm dev`: navigates as the production client does, by fetching the page
   * itself. Resolves the page's data once its shell arrives, or null for a navigation the page-data
   * endpoint answers instead. A prefetch (`prefetch: true`) reads the page whole, so the router
   * caches it like page data and the navigation that follows uses it. `onShell` gets the page's
   * data before, for a navigation that comes while the prefetch is loading. A page that ends with a
   * late redirect() resolves to its target.
   */
  fetchNavigationDocument?: (
    path: string,
    context: {
      signal?: AbortSignal;
      refresh: boolean;
      prefetch: boolean;
      onShell?: (data: PageData) => void;
    },
  ) => Promise<PageData | { redirect: FarmPageDataRedirect } | null>;
  /**
   * React's default engine in `farm dev`: shows a page of the page-data endpoint before its slow
   * content is there. `link` makes the signal of a request that outlives its navigation once the
   * page shows, and `read` the page data of a response that goes on with the page.
   */
  streamedPageData?: {
    link(signal?: AbortSignal): { signal: AbortSignal; release(): void };
    read(
      response: Response,
      context: {
        prefetch: boolean;
        release(): void;
        onShell(data: PageData): void;
        store(data: PageData): void;
      },
    ): Promise<PageData | { redirect: FarmPageDataRedirect }>;
  };
}

type OptionalRouterOption = "deploymentId" | "fetchNavigationDocument" | "streamedPageData";

interface CacheEntry {
  data: PageData;
  timestamp: number;
}

interface PendingPrefetch {
  data: Promise<PageData | undefined>;
  resolve: (data: PageData | undefined) => void;
  cacheable: boolean;
}

// The browser's own limit for a redirect chain.
const MAX_PAGE_DATA_REDIRECTS = 20;

/** Page data answered with a redirect: the navigation continues at its target. */
class FarmPageDataRedirectSignal extends Error {
  constructor(readonly redirect: FarmPageDataRedirect) {
    super(`Page data redirected to ${redirect.location}`);
    this.name = "FarmPageDataRedirect";
  }
}

export interface FarmNavigationBlockerContext {
  from: string;
  to: string;
  action: "push" | "replace" | "pop";
}

export type FarmNavigationBlocker = (
  context: FarmNavigationBlockerContext,
) => boolean | void | Promise<boolean | void>;

export type FarmViewTransitionMode = boolean | "auto";

export interface FarmNavigateOptions {
  replace?: boolean;
  scroll?: boolean;
  state?: unknown;
  viewTransition?: FarmViewTransitionMode;
  /** Re-fetch the current route even when its URL has not changed. */
  refresh?: boolean;
}

export interface FarmNavigationLocation {
  href: string;
  pathname: string;
  search: string;
  hash: string;
}

export interface FarmNavigationState {
  state: "idle" | "loading";
  pending: boolean;
  from: string | null;
  to: FarmNavigationLocation | null;
  action: FarmNavigationBlockerContext["action"] | null;
  startedAt: number | null;
}

export type FarmNavigationListener = (state: FarmNavigationState) => void;

const FARM_INTERCEPT_FROM_KEY = "__farmInterceptFrom";
const FARM_HISTORY_INDEX_KEY = "__farmHistoryIndex";
const FARM_HISTORY_KEY = "__farmHistoryKey";

function readHistoryIndex(state: unknown): number | null {
  if (!state || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[FARM_HISTORY_INDEX_KEY];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readHistoryKey(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[FARM_HISTORY_KEY];
  return typeof value === "string" && value.length > 0 && value.length <= 64 ? value : null;
}

/** A key for a new history entry. The time keeps keys unique across the reloads and documents
 * that share a tab's sessionStorage. */
function createHistoryKey(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
const IDLE_NAVIGATION_STATE: FarmNavigationState = {
  state: "idle",
  pending: false,
  from: null,
  to: null,
  action: null,
  startedAt: null,
};

/** The layouts the server may leave out. A refresh renders each one again but the document's own. */
function getActiveLayoutChainHeader(refresh = false): string | undefined {
  if (typeof document === "undefined") return undefined;
  const boundaries = refresh
    ? []
    : Array.from(document.querySelectorAll<HTMLElement>('[data-farm-layout-boundary="true"]'));
  const keys = [
    // A layout that renders the document itself has no boundary element: the document names it.
    ...readDocumentLayoutKeys(),
    ...boundaries
      .map((element) => element.dataset.farmLayoutKey || element.dataset.farmLayoutPattern)
      .filter((key): key is string => Boolean(key)),
  ];
  return keys.length > 0 ? JSON.stringify(keys) : undefined;
}

function readDocumentLayoutKeys(): string[] {
  try {
    const keys: unknown = JSON.parse(
      document.documentElement.getAttribute("data-farm-document-layouts") || "[]",
    );
    return Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

// Global router instance
let routerInstance: SPARouter | null = null;

/** What a navigation handler learns about the navigation besides its data. */
export interface FarmNavigationRenderInfo {
  /** A refresh of the page on screen (`router.refresh()`, or after a server action). */
  refresh?: boolean;
  /** The page's URL, when the address names another one: the page below a modal, as Back restores it. */
  path?: string;
  /** Called as the page takes the place of the one on screen, before it hydrates. */
  onShown?(): void;
  /** Called when content that streams after the page goes into its place. */
  onArrived?(): void;
}

/** Renders a page. Resolves to true when the page on screen stays, below a modal or as one closes. */
type FarmNavigationHandler = (
  data: PageData,
  info?: FarmNavigationRenderInfo,
) => Promise<boolean | void>;

export class SPARouter {
  private cache: Map<string, CacheEntry> = new Map();
  private prefetchingUrls: Set<string> = new Set();
  private pendingPrefetches: Map<string, PendingPrefetch> = new Map();
  private cacheGeneration = 0;
  /** How often a refresh has dropped page data. */
  private refreshCount = 0;
  private viewportPrefetch?: ReturnType<typeof createFarmViewportPrefetch>;
  private destroyed = false;
  private blockers: Set<FarmNavigationBlocker> = new Set();
  private unloadBlockers: Map<FarmNavigationBlocker, () => boolean> = new Map();
  private navigationListeners: Set<FarmNavigationListener> = new Set();
  private navigationState: FarmNavigationState = IDLE_NAVIGATION_STATE;
  private currentHistoryPath: string | null = null;
  private currentHistoryHash = "";
  private currentInterceptFrom: unknown;
  private currentHistoryIndex: number | null = null;
  private currentHistoryKey: string | null = null;
  private suppressNextPopState = false;
  private navigationSequence = 0;
  private activeNavigation?: {
    id: number;
    controller: AbortController;
  };
  /** The navigation whose page is on screen and still loads its code or its late content. */
  private shownNavigation?: { id: number; controller: AbortController };
  /** Back or Forward moved the address, and the page on screen is still the one before it. */
  private awaitsTraversedPage = false;
  /** The page on screen, which a modal over it leaves there. */
  private shownPath = "";
  /**
   * The plugin session of the navigation `activeNavigation` is running, if
   * one was started. `cancelActiveNavigation` aborts it alongside the
   * router's own controller, so a plugin waiting in `navigation.loaded`
   * (view transitions hold their update callback there) is released instead
   * of hanging: the universal router already does this, the SPA router did
   * not. Cleared when the navigation resolves, fails, or is superseded, so
   * a cancel after the commit never aborts a session whose `rendered` hook
   * is still due (scroll restoration restores there).
   */
  private activeClientNavigation?: FarmClientNavigationSession;
  private scrollElements: Map<string, HTMLElement> = new Map();
  private options: Required<Omit<RouterOptions, OptionalRouterOption>> &
    Pick<RouterOptions, OptionalRouterOption>;
  private onNavigate?: FarmNavigationHandler;
  private clientPlugins?: Pick<
    FarmClientPluginManager,
    | "beginNavigation"
    | "markNavigationLoaded"
    | "resolveNavigation"
    | "scheduleNavigationRendered"
    | "failNavigation"
    | "cancelNavigation"
  >;

  private readonly onPopState = (event: PopStateEvent) => {
    void this.handlePopState(event);
  };

  private readonly onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (this.shouldBlockUnload()) {
      event.preventDefault();
      event.returnValue = "";
    }
    this.saveScrollPosition(this.currentScrollKey());
  };

  constructor(options: RouterOptions = {}) {
    this.options = {
      prefetchTimeout: options.prefetchTimeout ?? 100,
      cacheMaxAge: options.cacheMaxAge ?? 30000, // 30 seconds
      scrollRestoration: options.scrollRestoration ?? true,
      shouldUseDocumentNavigation: options.shouldUseDocumentNavigation ?? (() => false),
      documentNavigationWhileLoading: options.documentNavigationWhileLoading ?? false,
      deploymentId: options.deploymentId ?? readBrowserDeploymentId(),
      fetchNavigationDocument: options.fetchNavigationDocument,
      streamedPageData: options.streamedPageData,
    };

    if (typeof window !== "undefined") {
      // Listen for popstate (back/forward navigation)
      window.addEventListener("popstate", this.onPopState);

      // Save scroll position before unload
      window.addEventListener("beforeunload", this.onBeforeUnload);

      // Track the rendered location and its position in the history stack so
      // popstate can report a real `from` and revert blocked traversals.
      this.currentHistoryPath = window.location.pathname + window.location.search;
      this.shownPath = this.currentHistoryPath;
      this.currentHistoryHash = window.location.hash;
      const existingIndex = readHistoryIndex(window.history.state);
      const existingKey = readHistoryKey(window.history.state);
      // A document load renders the page, so a reloaded entry that was opened as an
      // interception is a page now, and Back or Forward to it must not intercept.
      const intercepted = window.history.state?.[FARM_INTERCEPT_FROM_KEY] !== undefined;
      if (existingIndex == null || existingKey == null || intercepted) {
        const historyKey = existingKey ?? createHistoryKey();
        try {
          const initialState: Record<string, unknown> = {
            ...((window.history.state as object | null) ?? {}),
            [FARM_HISTORY_INDEX_KEY]: existingIndex ?? 0,
            [FARM_HISTORY_KEY]: historyKey,
          };
          delete initialState[FARM_INTERCEPT_FROM_KEY];
          window.history.replaceState(initialState, "", window.location.href);
          this.currentHistoryIndex = existingIndex ?? 0;
          this.currentHistoryKey = historyKey;
        } catch {
          this.currentHistoryIndex = existingIndex;
          this.currentHistoryKey = existingKey;
        }
      } else {
        this.currentHistoryIndex = existingIndex;
        this.currentHistoryKey = existingKey;
      }
    }
  }

  /** Remove global listeners. Intended for tests and teardown. */
  destroy(): void {
    if (typeof window === "undefined") return;
    this.destroyed = true;
    this.cancelActiveNavigation();
    this.shownNavigation?.controller.abort("superseded");
    this.clearCache();
    this.viewportPrefetch?.disconnect();
    this.viewportPrefetch = undefined;
    window.removeEventListener("popstate", this.onPopState);
    window.removeEventListener("beforeunload", this.onBeforeUnload);
    detachFallbackFarmSPARouter(this);
  }

  /**
   * Set the navigation handler that updates React
   */
  setNavigationHandler(handler: FarmNavigationHandler) {
    this.onNavigate = handler;
  }

  /**
   * Connect Farm's browser plugin lifecycle to SPA navigation.
   */
  setClientPluginManager(manager: FarmClientPluginManager) {
    this.clientPlugins = manager;
  }

  /**
   * Navigate to a new URL
   */
  navigate(href: string, options: FarmNavigateOptions = {}): Promise<void> {
    return this.runNavigation(href, options, 0);
  }

  private async runNavigation(
    href: string,
    options: FarmNavigateOptions,
    redirectCount: number,
  ): Promise<void> {
    const {
      replace = false,
      scroll = true,
      state,
      viewTransition = false,
      refresh = false,
    } = options;

    // Relative targets resolve against the current document, not the origin.
    const url = resolveFarmNavigationURL(href, window.location.href);
    // Every document navigation below, including the error fallback, uses this URL.
    if (isFarmBlockedNavigationURL(url)) return;
    const pathname = url.pathname;
    const search = url.search;
    const fullPath = pathname + search;

    if (
      isFarmExternalNavigationURL(url, window.location.origin) ||
      isFarmLocaleChangeHref(url.toString()) ||
      this.options.shouldUseDocumentNavigation(pathname)
    ) {
      this.cancelActiveNavigation();
      if (replace) window.location.replace(url.toString());
      else window.location.assign(url.toString());
      return;
    }

    // Same page navigation - update fragment history without fetching route data.
    if (!refresh && !this.awaitsTraversedPage && isFarmCurrentPage(url, window.location)) {
      this.cancelActiveNavigation();
      const moves = url.hash !== window.location.hash;
      if (moves) {
        this.writePageState(
          replace ? "replace" : "push",
          state === undefined ? readPageState() : state,
          url.toString(),
        );
      }
      // The hash getter is empty for a trailing "#", which still scrolls to the top.
      if (scroll && (moves || url.href.includes("#"))) scrollToFarmHash(url.hash);
      return;
    }

    if (
      !refresh &&
      this.options.documentNavigationWhileLoading &&
      document.readyState === "loading"
    ) {
      this.cancelActiveNavigation();
      if (replace) window.location.replace(url.toString());
      else window.location.assign(url.toString());
      return;
    }

    const from = window.location.pathname + window.location.search;
    const action = replace ? "replace" : "push";
    // A redirect continues a navigation that already passed blockers, delegates
    // and saved the scroll position of the page it leaves.
    if (redirectCount === 0) {
      if (await this.shouldBlockNavigation({ from, to: fullPath, action })) {
        return;
      }
      // A refresh re-renders the page on screen; only a move to another page is offered.
      if (
        !(refresh && fullPath === from) &&
        (await runFarmNavigationDelegates({ url: url.href, from, to: fullPath, action }))
      ) {
        this.cancelActiveNavigation();
        return;
      }

      // Save current scroll position
      if (this.options.scrollRestoration && !this.awaitsTraversedPage) {
        this.saveScrollPosition(this.currentScrollKey());
      }
    }

    const navigation = this.startNavigation({
      from,
      to: createNavigationLocation(url),
      action: replace ? "replace" : "push",
    });

    let clientNavigation: FarmClientNavigationSession | undefined;
    try {
      clientNavigation = await this.clientPlugins?.beginNavigation({
        from,
        to: url,
        action: replace ? "replace" : "push",
        // A redirect fetches fresh data too, but only a refresh of the page on screen is one.
        refresh: refresh && fullPath === from,
        viewTransition,
      });
      if (!this.isCurrentNavigation(navigation, clientNavigation)) {
        this.cancelBegunNavigation(clientNavigation);
        return;
      }
      this.activeClientNavigation = clientNavigation;

      // Fetch page data (from cache or server). Islands mode in dev fetches the page itself. A
      // refresh renders the entry on screen as it was opened: a modal from the page it was opened
      // over, as Back and Forward do, and a page as a page.
      const interceptFrom =
        refresh && fullPath === from
          ? typeof this.currentInterceptFrom === "string"
            ? this.currentInterceptFrom
            : undefined
          : this.pageOnScreen();
      const pageData = await this.fetchPageData(
        fullPath,
        true,
        interceptFrom,
        refresh,
        navigation.controller.signal,
        true,
      );
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      if (clientNavigation) {
        await this.clientPlugins?.markNavigationLoaded(clientNavigation, pageData);
      }
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;

      await this.runViewTransition(viewTransition, () =>
        this.isCurrentNavigation(navigation, clientNavigation)
          ? this.commitNavigation(navigation, {
              fullPath,
              pageData,
              pathname,
              replace,
              scroll,
              state,
              url,
              refresh,
            })
          : Promise.resolve(),
      );
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;

      if (clientNavigation) {
        await this.clientPlugins?.resolveNavigation(clientNavigation);
        void this.clientPlugins?.scheduleNavigationRendered(clientNavigation);
      }
      this.finishNavigation(navigation);
    } catch (error) {
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      if (error instanceof FarmPageDataRedirectSignal) {
        await this.followPageDataRedirect(
          error.redirect,
          url,
          options,
          redirectCount,
          clientNavigation,
        );
        return;
      }
      if (clientNavigation) {
        await this.clientPlugins?.failNavigation(clientNavigation, error);
      }
      this.finishNavigation(navigation);
      console.error("[Farm.js] Navigation error:", error);
      // Fall back to full page navigation
      window.location.href = href;
    }
  }

  /**
   * Continue a navigation whose page data redirected, as a document load
   * follows a server redirect: the target takes the history entry the
   * redirecting URL would have had, inherits its fragment when the target has
   * none, and leaves the app when it is cross-origin.
   */
  private followPageDataRedirect(
    redirect: FarmPageDataRedirect,
    from: URL,
    options: FarmNavigateOptions,
    redirectCount: number,
    clientNavigation: FarmClientNavigationSession | undefined,
  ): Promise<void> {
    if (clientNavigation) this.clientPlugins?.cancelNavigation?.(clientNavigation, "superseded");
    const target = resolvePageDataRedirectTarget(redirect.location, from);
    // Landing on the current URL replaces its entry, as the browser does.
    const replace =
      options.replace === true ||
      (target !== null &&
        target.pathname + target.search === window.location.pathname + window.location.search);
    if (!target || redirectCount >= MAX_PAGE_DATA_REDIRECTS) {
      // A redirect loop or an unusable Location: let the browser follow, and
      // report, the redirect as a document load.
      this.cancelActiveNavigation();
      const documentURL = (target ?? from).href;
      if (replace) window.location.replace(documentURL);
      else window.location.assign(documentURL);
      return Promise.resolve();
    }
    return this.runNavigation(
      target.href,
      { ...options, replace, refresh: true },
      redirectCount + 1,
    );
  }

  /**
   * Re-render the active route and its layouts from the server while preserving the document,
   * client runtime, and browser history entry. What changed may show on other pages too, so the
   * ones fetched ahead go.
   */
  refresh(options: Omit<FarmNavigateOptions, "replace" | "refresh"> = {}): Promise<void> {
    this.clearCache();
    return this.navigate(window.location.href, {
      ...options,
      replace: true,
      refresh: true,
      scroll: options.scroll ?? false,
    });
  }

  /**
   * Prefetch a URL
   */
  async prefetch(href: string): Promise<void> {
    if (this.destroyed) return;
    // A prefetch made while a navigation swaps the page (an intent timer after the click, the
    // incoming page's links) would ask for it as the outgoing page shows it. It waits, and then
    // skips the page the navigation landed on.
    const waited = Boolean(this.activeNavigation);
    if (waited) {
      await this.whenNavigationSettles();
      if (this.destroyed) return;
    }
    if (isFarmLocaleChangeHref(href)) return;
    const url = resolveFarmNavigationURL(href, window.location.href);
    if (isFarmExternalNavigationURL(url, window.location.origin)) return;
    if (url.href.includes("#") && isFarmCurrentPage(url, window.location)) return;
    if (this.options.shouldUseDocumentNavigation(url.pathname)) return;
    const fullPath = url.pathname + url.search;
    if (waited && fullPath === window.location.pathname + window.location.search) return;
    const interceptFrom = this.pageOnScreen();

    // Skip if already prefetching or cached
    if (this.prefetchingUrls.has(fullPath)) return;
    if (this.isCached(fullPath, interceptFrom)) return;

    this.prefetchingUrls.add(fullPath);

    try {
      await this.fetchPageData(fullPath, false, interceptFrom, false, undefined, true);
    } catch (error) {
      // A redirect is not page data: the navigation that follows it fetches the target.
      if (!(error instanceof FarmPageDataRedirectSignal)) {
        console.warn("[Farm.js] Prefetch failed:", href, error);
      }
    } finally {
      this.prefetchingUrls.delete(fullPath);
    }
  }

  /**
   * Observe an element for viewport intersection (prefetch when visible)
   */
  observeForPrefetch(element: HTMLAnchorElement): void {
    if (this.destroyed || typeof IntersectionObserver === "undefined") return;
    this.viewportPrefetch ??= createFarmViewportPrefetch(
      (href) => prefetchFarmLink(this, href),
      this.options.prefetchTimeout,
    );
    this.viewportPrefetch.observe(element);
  }

  unobserveForPrefetch(element: HTMLAnchorElement): void {
    this.viewportPrefetch?.unobserve(element);
  }

  addBlocker(blocker: FarmNavigationBlocker, shouldBlockUnload?: () => boolean): () => void {
    this.blockers.add(blocker);
    this.unloadBlockers.set(
      blocker,
      shouldBlockUnload ?? (() => this.evaluateBlockerForUnload(blocker)),
    );
    return () => {
      this.blockers.delete(blocker);
      this.unloadBlockers.delete(blocker);
    };
  }

  getNavigationState(): FarmNavigationState {
    return this.navigationState;
  }

  subscribeNavigation(listener: FarmNavigationListener): () => void {
    this.navigationListeners.add(listener);
    listener(this.navigationState);
    return () => {
      this.navigationListeners.delete(listener);
    };
  }

  registerScrollElement(key: string, element: HTMLElement): () => void {
    this.scrollElements.set(key, element);
    this.restoreScrollElement(this.currentScrollKey(), key, element);
    return () => {
      if (this.scrollElements.get(key) === element) {
        this.scrollElements.delete(key);
      }
    };
  }

  pushState(state: unknown, href?: string): void {
    this.writePageState("push", state, href);
  }

  replaceState(state: unknown, href?: string): void {
    this.writePageState("replace", state, href);
  }

  /** @internal Keep shallow URL-search writes inside the router's history bookkeeping. */
  writeURLSearch(action: "push" | "replace", href: string): void {
    this.writePageState(action, readPageState(), href, false);
  }

  /**
   * A page goes on loading until another page takes its place. Another navigation can be
   * cancelled, or open a modal over it.
   */
  private showNavigation(
    navigation: { id: number; controller: AbortController },
    pageData: PageData,
  ): void {
    this.awaitsTraversedPage = false;
    if (pageData.interception) return;
    if (this.shownNavigation !== navigation) this.shownNavigation?.controller.abort("superseded");
    this.shownNavigation = navigation;
  }

  /** Where a modal opens: a link in one opens the next one over the same page. */
  private pageOnScreen(): string {
    return typeof this.currentInterceptFrom === "string" || this.awaitsTraversedPage
      ? this.shownPath
      : window.location.pathname + window.location.search;
  }

  private abortActiveNavigation(): void {
    if (this.activeNavigation === this.shownNavigation) return;
    this.activeNavigation?.controller.abort("superseded");
  }

  private async commitNavigation(
    navigation: { id: number; controller: AbortController },
    options: {
      fullPath: string;
      pageData: PageData;
      pathname: string;
      replace: boolean;
      scroll: boolean;
      state: unknown;
      url: URL;
      refresh?: boolean;
    },
  ): Promise<void> {
    // The reader can have scrolled while this page loaded. While Back loads, the entry's page is
    // not the one on screen.
    if (this.options.scrollRestoration && !this.awaitsTraversedPage) {
      this.saveScrollPosition(this.currentScrollKey());
    }
    this.showNavigation(navigation, options.pageData);
    const historyUrl = resolveFarmNavigationURL(
      options.pageData.canonicalPath || options.fullPath,
      window.location.href,
    );
    historyUrl.hash = options.url.hash;
    const historyPath = historyUrl.pathname + historyUrl.search + historyUrl.hash;
    const historyState = createHistoryState(
      historyPath,
      options.state,
      options.replace ? window.history.state : undefined,
      options.pageData.interception?.from ?? null,
    ) as Record<string, unknown>;
    const nextHistoryIndex =
      this.currentHistoryIndex == null
        ? null
        : options.replace
          ? this.currentHistoryIndex
          : this.currentHistoryIndex + 1;
    if (nextHistoryIndex != null) {
      historyState[FARM_HISTORY_INDEX_KEY] = nextHistoryIndex;
    }
    const historyKey = (options.replace && readHistoryKey(historyState)) || createHistoryKey();
    historyState[FARM_HISTORY_KEY] = historyKey;
    if (options.replace) {
      window.history.replaceState(historyState, "", historyPath);
    } else {
      window.history.pushState(historyState, "", historyPath);
    }
    this.currentHistoryIndex = nextHistoryIndex;
    this.currentHistoryKey = historyKey;
    const resolvedHistoryUrl = resolveFarmNavigationURL(historyPath, window.location.href);
    this.currentHistoryPath = resolvedHistoryUrl.pathname + resolvedHistoryUrl.search;
    this.currentHistoryHash = resolvedHistoryUrl.hash;
    this.currentInterceptFrom = historyState[FARM_INTERCEPT_FROM_KEY];
    this.shownPath = options.pageData.interception?.from ?? this.currentHistoryPath;
    notifyRouterHistoryChange();

    this.updateDocumentMetadata(options.pageData);

    _hydrateFarmI18n(options.pageData.i18n);
    _hydrateFarmTheme(options.pageData.theme);

    const scroll = createFarmNavigationScroll((stage) => {
      if (options.scroll) scrollToFarmHash(options.url.hash, true);
      else this.restoreScroll(this.currentScrollKey(), stage);
    });
    const keepsPage = await this.onNavigate?.(options.pageData, {
      refresh: options.refresh === true,
      onShown: scroll.shown,
      onArrived: scroll.loaded,
    });
    // A modal opens and closes over a page that stays where it is.
    if (!keepsPage || !options.scroll) scroll.loaded();
    else if (options.url.href.includes("#")) scrollToFarmHash(options.url.hash);
  }

  private async runViewTransition(
    mode: FarmViewTransitionMode,
    callback: () => Promise<void>,
  ): Promise<void> {
    if (!mode || typeof document === "undefined") {
      await callback();
      return;
    }

    const startViewTransition = (document as any).startViewTransition;
    if (typeof startViewTransition !== "function") {
      await callback();
      return;
    }

    const transition = startViewTransition.call(document, () => callback());
    const updateDone = transition?.updateCallbackDone || transition?.ready;
    if (updateDone && typeof updateDone.then === "function") {
      await updateDone;
    }
    transition?.finished?.catch?.(() => undefined);
  }

  /**
   * Fetch page data from cache or server
   */
  private async fetchPageData(
    path: string,
    recover = true,
    interceptFrom?: string,
    fresh = false,
    signal?: AbortSignal,
    readDocument = false,
  ): Promise<PageData> {
    // The active layout chain lets the server omit shared shell HTML from the fragment without
    // inspecting component source. The fragment then fits only pages that show those layouts.
    const activeLayoutChain = getActiveLayoutChainHeader(fresh);
    const cacheKey = getPageDataCacheKey(path, interceptFrom, activeLayoutChain);
    // An explicit refresh must not reuse, or later be overwritten by, old work.
    if (fresh) this.discardPageData(path);
    // Check cache first
    const cached = fresh ? undefined : this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < this.options.cacheMaxAge) {
      return cached.data;
    }

    // Fetch from server.
    let generation = this.cacheGeneration;
    const pending = this.pendingPrefetches.get(cacheKey);
    if (pending && recover) {
      // Cancelling this navigation must not cancel the background prefetch.
      const cancellation = createClientCancellation(signal);
      try {
        const data = await cancellation.run(() => pending.data);
        cancellation.check();
        if (data && pending.cacheable && generation === this.cacheGeneration) return data;
      } finally {
        cancellation.dispose();
      }
    }

    // A cleared cache releases a waiter into a new, independently cacheable request.
    generation = this.cacheGeneration;
    let prefetch: PendingPrefetch | undefined;
    if (!recover) {
      let resolve!: PendingPrefetch["resolve"];
      const data = new Promise<PageData | undefined>((done) => {
        resolve = done;
      });
      prefetch = { data, resolve, cacheable: true };
      this.pendingPrefetches.set(cacheKey, prefetch);
    }
    const cacheData = (data: PageData) => {
      if (!this.destroyed && generation === this.cacheGeneration && prefetch?.cacheable !== false) {
        this.cachePageData(cacheKey, data);
      }
    };
    try {
      const documentData =
        readDocument && this.options.fetchNavigationDocument
          ? await this.options.fetchNavigationDocument(path, {
              signal,
              refresh: fresh,
              prefetch: !recover,
              onShell: prefetch?.resolve,
            })
          : null;
      if (documentData && "redirect" in documentData) {
        throw new FarmPageDataRedirectSignal(documentData.redirect);
      }
      if (documentData) {
        // A navigation's document streams in after its shell; only a prefetched one is whole.
        if (!recover) cacheData(documentData);
        prefetch?.resolve(documentData);
        return documentData;
      }
      return await this.requestPageData(
        path,
        recover,
        interceptFrom,
        activeLayoutChain,
        signal,
        cacheData,
        prefetch?.resolve,
        fresh,
      );
    } finally {
      // Release joiners on failure too: navigation retries through its own recovery path.
      prefetch?.resolve(undefined);
      if (prefetch && this.pendingPrefetches.get(cacheKey) === prefetch) {
        this.pendingPrefetches.delete(cacheKey);
      }
    }
  }

  private async requestPageData(
    path: string,
    recover: boolean,
    interceptFrom: string | undefined,
    activeLayoutChain: string | undefined,
    signal: AbortSignal | undefined,
    cacheData: (data: PageData) => void,
    resolvePrefetch?: PendingPrefetch["resolve"],
    refresh = false,
  ): Promise<PageData> {
    // A refresh arrives whole, like a transition: the islands it keeps are all in it.
    const streamed = refresh ? undefined : this.options.streamedPageData;
    const link = streamed?.link(signal);
    const response = await fetch(`/__farm/page-data?path=${encodeURIComponent(path)}`, {
      signal: link?.signal ?? signal,
      headers: createFarmDeploymentRequestHeaders(this.options.deploymentId, {
        Accept: "application/x-farm-deferred+json, application/json",
        "X-Farm-SPA": "1",
        ...(activeLayoutChain ? { "X-Farm-Layout-Chain": activeLayoutChain } : {}),
        ...(interceptFrom ? { "X-Farm-Intercept-From": interceptFrom } : {}),
        ...(refresh ? { "X-Farm-Refresh": "1" } : {}),
        ...(streamed ? { "F-Stream": "flush" } : {}),
        // Islands mode: the server leaves out island values this browser holds.
        ...getFarmIslandValueHeaders(),
      }),
    });

    if (isFarmDeploymentMismatchResponse(response, this.options.deploymentId)) {
      const error = createFarmDeploymentMismatchError(
        response,
        this.options.deploymentId || "unknown",
      );
      dispatchDeploymentMismatch(error);
      if (recover) {
        window.location.assign(path);
      }
      throw error;
    }

    const redirect = await readFarmPageDataRedirect(response);
    if (redirect) throw new FarmPageDataRedirectSignal(redirect);

    if (!response.ok) {
      throw new Error(`Failed to fetch page data: ${response.status}`);
    }

    if (streamed && link && response.headers.has("F-Flush")) {
      const refreshCount = this.refreshCount;
      const data = await streamed.read(response, {
        prefetch: !recover,
        release: link.release,
        onShell: (shell) => resolvePrefetch?.(shell),
        // The page is whole later. A refresh since then has newer data.
        store: (page) => {
          if (refreshCount === this.refreshCount) cacheData(page);
        },
      });
      if ("redirect" in data) throw new FarmPageDataRedirectSignal(data.redirect);
      if (!recover) cacheData(data);
      return data;
    }

    const isDeferredResponse = (response.headers.get("Content-Type") || "")
      .toLowerCase()
      .startsWith("application/x-farm-deferred+json");

    if (!isDeferredResponse) {
      const data = await readDeferredDataResponse<PageData>(response);
      cacheData(data);
      resolvePrefetch?.(data);
      return data;
    }

    // Deferred streams keep independent ownership and abort behavior. Release
    // navigation at the response headers; do not wait for deferred values.
    resolvePrefetch?.(undefined);
    // The first deferred stream line is available before its promises settle.
    // Do not cache that object until the stream closes normally: an aborted
    // navigation otherwise leaves rejected deferreds in the page-data cache.
    let data: PageData | undefined;
    let streamCompleted = false;
    const markStreamComplete = () => {
      streamCompleted = true;
      if (data) cacheData(data);
    };
    data = await readDeferredDataResponse<PageData>(response, {
      onComplete: markStreamComplete,
    });
    if (streamCompleted) cacheData(data);

    return data;
  }

  /** Drop what was fetched for a path, for whichever layouts, and what is still on its way. */
  private discardPageData(path: string): void {
    this.refreshCount += 1;
    const isForPath = (key: string) => key === path || key.startsWith(`${path}\n`);
    for (const key of this.cache.keys()) if (isForPath(key)) this.cache.delete(key);
    for (const [key, pending] of this.pendingPrefetches) {
      if (!isForPath(key)) continue;
      pending.cacheable = false;
      pending.resolve(undefined);
      this.pendingPrefetches.delete(key);
    }
  }

  private cachePageData(cacheKey: string, data: PageData): void {
    // Expiry was previously only consulted on read, so a long-lived tab that
    // navigates or prefetches many distinct routes grew this map without
    // bound; sweeping on write bounds it to entries touched within the
    // cacheMaxAge window.
    const now = Date.now();
    for (const [key, entry] of this.cache) {
      if (now - entry.timestamp >= this.options.cacheMaxAge) this.cache.delete(key);
    }
    this.cache.set(cacheKey, { data, timestamp: now });
  }

  /**
   * Put the browser URL back on the rendered page after a blocked pop. When
   * both entries carry a Farm history index the traversal is reversed
   * exactly; otherwise the current path is pushed again, which restores the
   * address bar at the cost of one extra history entry.
   */
  private revertBlockedPopState(event: PopStateEvent, from: string): void {
    const eventIndex = readHistoryIndex(event.state);
    if (eventIndex != null && this.currentHistoryIndex != null) {
      const delta = eventIndex - this.currentHistoryIndex;
      if (delta !== 0) {
        this.suppressNextPopState = true;
        window.history.go(-delta);
        return;
      }
    }

    try {
      const restoredState: Record<string, unknown> = {
        path: from,
      };
      if (this.currentHistoryKey != null) {
        restoredState[FARM_HISTORY_KEY] = this.currentHistoryKey;
      }
      if (this.currentHistoryIndex != null && eventIndex != null) {
        restoredState[FARM_HISTORY_INDEX_KEY] = eventIndex + 1;
        this.currentHistoryIndex = eventIndex + 1;
      }
      window.history.pushState(restoredState, "", from);
    } catch {
      // Leave the URL as-is if the history API rejects the write; the
      // rendered page is still the blocked-from page.
    }
  }

  /**
   * Handle browser back/forward navigation
   */
  private async handlePopState(event: PopStateEvent): Promise<void> {
    if (document.documentElement.dataset.farmDocsRuntime === "true") return;

    if (this.suppressNextPopState) {
      // This traversal is our own revert of a blocked pop; the rendered page
      // never changed.
      this.suppressNextPopState = false;
      return;
    }

    keepFarmPageScroll(() => window.location.pathname + window.location.search !== this.shownPath);
    const path = window.location.pathname + window.location.search;
    // The browser has already moved to the destination entry, so its state
    // describes `to`; the page still rendered is the tracked current path.
    const from = this.currentHistoryPath ?? path;

    // Native fragment links and their Back/Forward entries also emit popstate.
    // They stay in the current document: let the browser own anchor scrolling
    // and history subscribers update local UI without refetching the route.
    // A changed interception context still needs a route render.
    if (
      path === from &&
      window.location.hash !== this.currentHistoryHash &&
      event.state?.[FARM_INTERCEPT_FROM_KEY] === this.currentInterceptFrom
    ) {
      this.cancelActiveNavigation();
      this.currentHistoryHash = window.location.hash;
      this.currentHistoryIndex = readHistoryIndex(event.state);
      this.currentHistoryKey = readHistoryKey(event.state);
      return;
    }

    if (
      await this.shouldBlockNavigation({
        from,
        to: path,
        action: "pop",
      })
    ) {
      this.revertBlockedPopState(event, from);
      return;
    }

    // Save the entry still on screen before tracking the destination.
    if (this.options.scrollRestoration && !this.awaitsTraversedPage) {
      this.saveScrollPosition(this.currentScrollKey());
    }

    this.awaitsTraversedPage = true;
    this.currentHistoryPath = path;
    this.currentHistoryHash = window.location.hash;
    this.currentInterceptFrom = event.state?.[FARM_INTERCEPT_FROM_KEY];
    this.currentHistoryIndex = readHistoryIndex(event.state);
    this.currentHistoryKey = readHistoryKey(event.state);
    const destinationScrollKey = this.currentScrollKey();

    const navigation = this.startNavigation({
      from,
      to: createNavigationLocation(new URL(window.location.href)),
      action: "pop",
    });

    let clientNavigation: FarmClientNavigationSession | undefined;
    try {
      clientNavigation = await this.clientPlugins?.beginNavigation({
        from: null,
        to: window.location.href,
        action: "pop",
      });
      if (!this.isCurrentNavigation(navigation, clientNavigation)) {
        this.cancelBegunNavigation(clientNavigation);
        return;
      }
      this.activeClientNavigation = clientNavigation;
      const interceptFrom =
        typeof event.state?.[FARM_INTERCEPT_FROM_KEY] === "string"
          ? event.state[FARM_INTERCEPT_FROM_KEY]
          : undefined;
      const { signal } = navigation.controller;
      // From another page: the one the modal was opened from comes with it.
      const [pageData, below] = await Promise.all([
        this.fetchPageData(path, true, interceptFrom, false, signal),
        interceptFrom !== undefined && interceptFrom !== this.shownPath
          ? this.fetchPageData(interceptFrom, true, undefined, false, signal)
          : undefined,
      ]);
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      if (clientNavigation) {
        await this.clientPlugins?.markNavigationLoaded(clientNavigation, pageData);
      }
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;

      // A fragment in the destination URL is an explicit scroll target for the
      // window and takes precedence over the saved *window* scroll position,
      // matching forward navigation and native browser back/forward. Element
      // scroll positions are keyed without the hash (see
      // getScrollElementStorageKey), so registered scroll containers are
      // restored regardless of whether a fragment is present, even when the
      // anchor resolves, so a persistent-layout scroll element is not left at
      // the prior route's offset on a hash-destination popstate.
      const scroll = createFarmNavigationScroll((stage) => {
        const target = getHashTargetElement(window.location.hash);
        target?.scrollIntoView({ behavior: "instant" });
        this.restoreScroll(destinationScrollKey, stage, !target);
      });

      if (below && pageData.interception) {
        this.showNavigation(navigation, below);
        this.shownPath = interceptFrom!;
        await this.onNavigate?.(below, { path: interceptFrom, onShown: scroll.shown });
        if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      }
      this.showNavigation(navigation, pageData);
      if (!pageData.interception) this.shownPath = path;
      this.updateDocumentMetadata(pageData);

      _hydrateFarmI18n(pageData.i18n);
      _hydrateFarmTheme(pageData.theme);

      // Call the navigation handler to update React
      if (this.onNavigate) {
        await this.onNavigate(pageData, { onShown: scroll.shown, onArrived: scroll.loaded });
      }
      scroll.loaded();

      if (clientNavigation) {
        await this.clientPlugins?.resolveNavigation(clientNavigation);
        void this.clientPlugins?.scheduleNavigationRendered(clientNavigation);
      }
      this.finishNavigation(navigation);
    } catch (error) {
      if (!this.isCurrentNavigation(navigation, clientNavigation)) return;
      if (error instanceof FarmPageDataRedirectSignal) {
        // The browser already moved to this entry: the target replaces it.
        await this.followPageDataRedirect(
          error.redirect,
          new URL(window.location.href),
          { replace: true },
          0,
          clientNavigation,
        );
        return;
      }
      if (clientNavigation) {
        await this.clientPlugins?.failNavigation(clientNavigation, error);
      }
      this.finishNavigation(navigation);
      console.error("[Farm.js] Popstate navigation error:", error);
      // Reload the page as fallback
      window.location.reload();
    }
  }

  /**
   * Check if URL is cached
   */
  private isCached(path: string, interceptFrom?: string): boolean {
    const cached = this.cache.get(
      getPageDataCacheKey(path, interceptFrom, getActiveLayoutChainHeader()),
    );
    return cached !== undefined && Date.now() - cached.timestamp < this.options.cacheMaxAge;
  }

  private async shouldBlockNavigation(context: FarmNavigationBlockerContext): Promise<boolean> {
    for (const blocker of this.blockers) {
      if (await blocker(context)) {
        return true;
      }
    }
    return false;
  }

  private evaluateBlockerForUnload(blocker: FarmNavigationBlocker): boolean {
    const path = window.location.pathname + window.location.search;
    const result = blocker({ from: path, to: path, action: "replace" });
    if (result && typeof result !== "boolean") {
      void result.catch(() => undefined);
      return true;
    }
    return result === true;
  }

  private shouldBlockUnload(): boolean {
    for (const blocker of this.blockers) {
      try {
        if (this.unloadBlockers.get(blocker)?.()) return true;
      } catch {
        return true;
      }
    }
    return false;
  }

  private updateDocumentMetadata({ metadata, fragment }: PageData): void {
    // Both call sites run after the history entry is committed, so the current
    // pathname is the navigated-to page and drives the default canonical.
    applyFarmMetadataToDocument(metadata, window.location.pathname, fragment?.head);
  }

  private startNavigation(options: {
    from: string;
    to: FarmNavigationLocation;
    action: FarmNavigationBlockerContext["action"];
  }): { id: number; controller: AbortController } {
    this.abortActiveNavigation();
    const navigation = {
      id: ++this.navigationSequence,
      controller: new AbortController(),
    };
    this.activeNavigation = navigation;
    this.setNavigationState({
      state: "loading",
      pending: true,
      from: options.from,
      to: options.to,
      action: options.action,
      startedAt: Date.now(),
    });
    return navigation;
  }

  private isCurrentNavigation(
    navigation: { id: number; controller: AbortController },
    clientNavigation?: FarmClientNavigationSession,
  ): boolean {
    return (
      this.activeNavigation?.id === navigation.id &&
      !navigation.controller.signal.aborted &&
      !clientNavigation?.signal.aborted
    );
  }

  private whenNavigationSettles(): Promise<void> {
    return new Promise((resolve) => {
      const listener = (state: FarmNavigationState) => {
        if (state.state !== "idle") return;
        this.navigationListeners.delete(listener);
        resolve();
      };
      this.navigationListeners.add(listener);
    });
  }

  private finishNavigation(navigation: { id: number; controller: AbortController }): void {
    if (this.shownNavigation === navigation) this.shownNavigation = undefined;
    if (this.activeNavigation?.id !== navigation.id) return;
    this.activeNavigation = undefined;
    this.activeClientNavigation = undefined;
    this.setNavigationState(IDLE_NAVIGATION_STATE);
  }

  /**
   * End a plugin session whose navigation was cancelled while plugins began it. A hash link
   * clicked during an async `navigation.before` cancels before the router holds the session,
   * so nothing else would abort it and a progress bar would stay up. The manager ignores a
   * session a newer navigation already superseded.
   */
  private cancelBegunNavigation(clientNavigation: FarmClientNavigationSession | undefined): void {
    if (clientNavigation) this.clientPlugins?.cancelNavigation(clientNavigation, "superseded");
  }

  private cancelActiveNavigation(): void {
    // Abort the plugin session first: a plugin may be waiting in
    // `navigation.loaded` for its update callback (view transitions), and
    // the router's own abort alone leaves that callback pending — a hash
    // link clicked mid-navigation used to hang it. The manager ignores a
    // session that is no longer current, so cancelling after the commit is a
    // no-op for plugins whose `rendered` hook is still due.
    const clientNavigation = this.activeClientNavigation;
    this.activeClientNavigation = undefined;
    if (clientNavigation) {
      this.clientPlugins?.cancelNavigation(clientNavigation, "superseded");
    }
    if (!this.activeNavigation) return;
    this.abortActiveNavigation();
    this.activeNavigation = undefined;
    this.setNavigationState(IDLE_NAVIGATION_STATE);
  }

  private setNavigationState(state: FarmNavigationState): void {
    this.navigationState = state;
    for (const listener of this.navigationListeners) {
      listener(state);
    }
  }

  private writePageState(
    action: "push" | "replace",
    state: unknown,
    href?: string,
    notify = true,
  ): void {
    if (typeof window === "undefined") return;

    const url = href
      ? resolveFarmNavigationURL(href, window.location.href).toString()
      : window.location.href;
    const parsedUrl = new URL(url);
    const nextPath = parsedUrl.pathname + parsedUrl.search;
    const historyPath = nextPath + parsedUrl.hash;
    const nextState = createHistoryState(historyPath, state, window.history.state) as Record<
      string,
      unknown
    >;

    // A push is a new entry; createHistoryState copied the current entry's key into it.
    const historyKey = (action === "replace" && readHistoryKey(nextState)) || createHistoryKey();
    nextState[FARM_HISTORY_KEY] = historyKey;
    if (action === "replace") {
      window.history.replaceState(nextState, "", url);
    } else {
      if (this.currentHistoryIndex != null) {
        nextState[FARM_HISTORY_INDEX_KEY] = this.currentHistoryIndex + 1;
      }
      window.history.pushState(nextState, "", url);
      this.currentHistoryIndex =
        this.currentHistoryIndex == null ? null : this.currentHistoryIndex + 1;
    }
    this.currentHistoryKey = historyKey;
    this.currentHistoryPath = nextPath;
    this.currentHistoryHash = parsedUrl.hash;
    this.currentInterceptFrom = nextState[FARM_INTERCEPT_FROM_KEY];
    if (!this.awaitsTraversedPage && this.currentInterceptFrom === undefined) {
      this.shownPath = nextPath;
    }

    if (notify) notifyHistoryChange("page-state");
  }

  /**
   * The key the history entry on screen saves its scroll positions under: its history key, so
   * the same URL twice in history keeps two positions, or its path for an entry Farm did not write.
   */
  private currentScrollKey(): string {
    return (
      this.currentHistoryKey ??
      this.currentHistoryPath ??
      window.location.pathname + window.location.search
    );
  }

  /**
   * Save the window and registered element scroll positions under a scroll key.
   */
  private saveScrollPosition(scrollKey: string): void {
    try {
      sessionStorage.setItem(
        `farm-scroll-${scrollKey}`,
        JSON.stringify({ x: window.scrollX, y: window.scrollY }),
      );
      for (const [key, element] of this.scrollElements) {
        sessionStorage.setItem(
          getScrollElementStorageKey(scrollKey, key),
          JSON.stringify({ x: element.scrollLeft, y: element.scrollTop }),
        );
      }
    } catch {
      // Ignore storage errors
    }
  }

  /**
   * Restore the saved scroll position of the window (unless a fragment names its place) and of
   * every registered scroll element. A page that is in the document scrolls at once, before it
   * paints. Its elements do so only then: one that its code adds is restored as it registers.
   */
  private restoreScroll(scrollKey: string, stage: FarmNavigationScrollStage, window = true): void {
    if (!this.options.scrollRestoration) return;
    if (window) {
      restoreScrollPosition(
        `farm-scroll-${scrollKey}`,
        ({ x, y }) => globalThis.scrollTo({ left: x, top: y, behavior: "instant" }),
        stage,
      );
    }
    if (stage === "again") return;
    for (const [key, element] of this.scrollElements) {
      this.restoreScrollElement(scrollKey, key, element, stage);
    }
  }

  /** Keys are hash-stripped (see getScrollElementStorageKey). */
  private restoreScrollElement(
    scrollKey: string,
    key: string,
    element: HTMLElement,
    stage: FarmNavigationScrollStage = "loaded",
  ): void {
    restoreScrollPosition(
      getScrollElementStorageKey(scrollKey, key),
      ({ x, y }) => {
        element.scrollLeft = x;
        element.scrollTop = y;
      },
      stage,
    );
  }

  /** Drops the pages fetched ahead or visited, and what is still on its way. */
  clearCache(): void {
    this.cacheGeneration += 1;
    this.cache.clear();
    this.prefetchingUrls.clear();
    for (const pending of this.pendingPrefetches.values()) {
      pending.cacheable = false;
      pending.resolve(undefined);
    }
    this.pendingPrefetches.clear();
  }
}

function readBrowserDeploymentId(): string | undefined {
  if (typeof window === "undefined") return undefined;

  const runtimeId = (window as Window & { __FARM_DEPLOYMENT_ID__?: unknown })
    .__FARM_DEPLOYMENT_ID__;
  if (typeof runtimeId === "string" && runtimeId) return runtimeId;

  return document.querySelector<HTMLMetaElement>('meta[name="farm-deployment-id"]')?.content;
}

function dispatchDeploymentMismatch(error: Error): void {
  if (typeof window === "undefined" || typeof CustomEvent === "undefined") return;
  window.dispatchEvent(new CustomEvent("farm:deployment-mismatch", { detail: error }));
}

/**
 * Get or create the global router instance
 */
export function getRouter(): SPARouter {
  if (typeof window === "undefined") {
    // Return a no-op router for SSR
    return new SPARouter();
  }

  const installedRouter = getInstalledFarmSPARouter();
  if (installedRouter) {
    routerInstance = installedRouter;
    return installedRouter;
  }

  if (!routerInstance) {
    routerInstance = new SPARouter();
  }
  attachFallbackFarmSPARouter(routerInstance);

  return routerInstance;
}

/**
 * Navigate to a URL using the SPA router
 */
export function navigateTo(href: string, options?: FarmNavigateOptions): Promise<void> {
  return getRouter().navigate(href, options);
}

/**
 * Prefetch a URL
 */
export function prefetch(href: string): Promise<void> {
  return getRouter().prefetch(href);
}

export function pushState(state: unknown, href?: string): void {
  getRouter().pushState(state, href);
}

export function replaceState(state: unknown, href?: string): void {
  getRouter().replaceState(state, href);
}

function createHistoryState(
  path: string,
  pageState: unknown,
  currentState?: unknown,
  interceptFrom?: string | null,
) {
  const base =
    currentState && typeof currentState === "object" ? { ...(currentState as object) } : {};
  const nextState: Record<string, unknown> = {
    ...base,
    path,
    [FARM_PAGE_STATE_KEY]: pageState,
  };
  if (interceptFrom === null) {
    delete nextState[FARM_INTERCEPT_FROM_KEY];
  } else if (interceptFrom) {
    nextState[FARM_INTERCEPT_FROM_KEY] = interceptFrom;
  }
  return nextState;
}

/** A redirect Location resolved against the URL it redirects, inheriting its fragment. */
function resolvePageDataRedirectTarget(location: string, from: URL): URL | null {
  let target: URL;
  try {
    target = new URL(location, from);
  } catch {
    return null;
  }
  if (!target.hash && from.hash) target.hash = from.hash;
  return target;
}

function getPageDataCacheKey(
  path: string,
  interceptFrom: string | undefined,
  activeLayoutChain: string | undefined,
): string {
  let key = path;
  if (interceptFrom) key += `\nintercept:${interceptFrom}`;
  if (activeLayoutChain) key += `\nlayouts:${activeLayoutChain}`;
  return key;
}

function createNavigationLocation(url: URL): FarmNavigationLocation {
  return {
    href: url.href,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
  };
}

function restoreScrollPosition(
  storageKey: string,
  scroll: (position: { x: number; y: number }) => void,
  stage: FarmNavigationScrollStage,
): void {
  try {
    const saved = sessionStorage.getItem(storageKey);
    if (!saved) return;
    const position = JSON.parse(saved);
    if (stage === "shown") scroll(position);
    else setTimeout(() => scroll(position), 0);
  } catch {
    // Ignore storage errors
  }
}

function getScrollElementStorageKey(scrollKey: string, key: string): string {
  return `farm-scroll-${scrollKey}:${key}`;
}
