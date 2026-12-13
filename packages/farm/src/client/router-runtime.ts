import type {
  FarmNavigateOptions,
  FarmNavigationBlocker,
  FarmNavigationListener,
  FarmNavigationState,
  SPARouter,
} from "./spa-router";

export const FARM_PAGE_STATE_KEY = "__farmPageState";

export const IDLE_NAVIGATION_STATE: FarmNavigationState = {
  state: "idle",
  pending: false,
  from: null,
  to: null,
  action: null,
  startedAt: null,
};

export interface FarmInstalledSPARouter {
  navigate(href: string, options?: FarmNavigateOptions): Promise<void>;
  refresh(options?: Omit<FarmNavigateOptions, "replace" | "refresh">): Promise<void>;
  prefetch(href: string): Promise<void>;
  pushState(state: unknown, href?: string): void;
  replaceState(state: unknown, href?: string): void;
  writeURLSearch?(action: "push" | "replace", href: string): void;
  getNavigationState(): FarmNavigationState;
  subscribeNavigation(listener: FarmNavigationListener): () => void;
  addBlocker(blocker: FarmNavigationBlocker, shouldBlockUnload?: () => boolean): () => void;
  registerScrollElement(key: string, element: HTMLElement): () => void;
}

interface PendingNavigationListener {
  listener: FarmNavigationListener;
  unsubscribe?: () => void;
}

interface PendingBlocker {
  blocker: FarmNavigationBlocker;
  shouldBlockUnload?: () => boolean;
  unsubscribe?: () => void;
}

interface PendingScrollElement {
  key: string;
  element: HTMLElement;
  unsubscribe?: () => void;
}

let fallbackSPARouter: FarmInstalledSPARouter | undefined;
const pendingNavigationListeners = new Set<PendingNavigationListener>();
const pendingBlockers = new Set<PendingBlocker>();
const pendingScrollElements = new Set<PendingScrollElement>();

export function getInstalledFarmSPARouter(): SPARouter | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { __FARM_SPA_ROUTER__?: SPARouter }).__FARM_SPA_ROUTER__;
}

/**
 * Returns the browser-installed SPA router (`window.__FARM_SPA_ROUTER__`), or the
 * fallback `SPARouter` singleton if `./spa-router` was explicitly instantiated.
 * Production builds install `window.__FARM_SPA_ROUTER__` and never load `./spa-router`,
 * keeping the dev router out of production client bundles.
 */
export function getActiveFarmSPARouter(): FarmInstalledSPARouter | undefined {
  if (typeof window === "undefined") return undefined;
  return getInstalledFarmSPARouter() ?? fallbackSPARouter;
}

export function attachFallbackFarmSPARouter(router: FarmInstalledSPARouter): void {
  if (fallbackSPARouter === router) return;
  if (fallbackSPARouter) {
    detachFallbackFarmSPARouter(fallbackSPARouter);
  }
  fallbackSPARouter = router;
  for (const entry of pendingNavigationListeners) {
    entry.unsubscribe = router.subscribeNavigation(entry.listener);
  }
  for (const entry of pendingBlockers) {
    entry.unsubscribe = router.addBlocker(entry.blocker, entry.shouldBlockUnload);
  }
  for (const entry of pendingScrollElements) {
    entry.unsubscribe = router.registerScrollElement(entry.key, entry.element);
  }
}

export function detachFallbackFarmSPARouter(router: FarmInstalledSPARouter): void {
  if (fallbackSPARouter !== router) return;
  fallbackSPARouter = undefined;
  for (const entry of pendingNavigationListeners) {
    entry.unsubscribe?.();
    entry.unsubscribe = undefined;
  }
  for (const entry of pendingBlockers) {
    entry.unsubscribe?.();
    entry.unsubscribe = undefined;
  }
  for (const entry of pendingScrollElements) {
    entry.unsubscribe?.();
    entry.unsubscribe = undefined;
  }
}

export function subscribeFarmNavigation(listener: FarmNavigationListener): () => void {
  const router = getActiveFarmSPARouter();
  if (router) {
    return router.subscribeNavigation(listener);
  }
  const entry: PendingNavigationListener = { listener };
  pendingNavigationListeners.add(entry);
  listener(IDLE_NAVIGATION_STATE);
  return () => {
    pendingNavigationListeners.delete(entry);
    entry.unsubscribe?.();
    entry.unsubscribe = undefined;
  };
}

export function addFarmNavigationBlocker(
  blocker: FarmNavigationBlocker,
  shouldBlockUnload?: () => boolean,
): () => void {
  const router = getActiveFarmSPARouter();
  if (router) {
    return router.addBlocker(blocker, shouldBlockUnload);
  }
  const entry: PendingBlocker = { blocker, shouldBlockUnload };
  pendingBlockers.add(entry);
  return () => {
    pendingBlockers.delete(entry);
    entry.unsubscribe?.();
    entry.unsubscribe = undefined;
  };
}

export function registerFarmScrollElement(key: string, element: HTMLElement): () => void {
  const router = getActiveFarmSPARouter();
  if (router) {
    return router.registerScrollElement(key, element);
  }
  const entry: PendingScrollElement = { key, element };
  pendingScrollElements.add(entry);
  return () => {
    pendingScrollElements.delete(entry);
    entry.unsubscribe?.();
    entry.unsubscribe = undefined;
  };
}

export function readPageState<TState = unknown>(): TState | null {
  if (typeof window === "undefined") return null;
  const state = window.history.state;
  if (!state || typeof state !== "object") return null;
  return ((state as Record<string, unknown>)[FARM_PAGE_STATE_KEY] as TState | undefined) ?? null;
}

export function writeFallbackPageState(
  action: "push" | "replace",
  pageState: unknown,
  href?: string,
): void {
  if (typeof window === "undefined") return;
  const url = href ? new URL(href, window.location.href).toString() : window.location.href;
  const parsed = new URL(url);
  const path = parsed.pathname + parsed.search + parsed.hash;
  const base =
    window.history.state && typeof window.history.state === "object"
      ? { ...(window.history.state as object) }
      : {};
  const nextState: Record<string, unknown> = {
    ...base,
    path,
    [FARM_PAGE_STATE_KEY]: pageState,
  };
  if (action === "replace") {
    window.history.replaceState(nextState, "", url);
  } else {
    window.history.pushState(nextState, "", url);
  }
}
