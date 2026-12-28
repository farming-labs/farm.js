import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { createFarmRouter, type FarmRouter, type FarmRouterRouteInput } from "../router";
import {
  addFarmNavigationBlocker,
  getActiveFarmSPARouter,
  getInstalledFarmRscRouter,
  getInstalledFarmSPARouter,
  IDLE_NAVIGATION_STATE,
  readPageState,
  registerFarmScrollElement,
  subscribeFarmNavigation,
  writeFallbackPageState,
} from "./router-runtime";
import type { FarmNavigationBlockerContext, FarmNavigationState } from "./spa-router";
import { notifyHistoryChange, subscribeHistoryChange } from "./history-sync";
import { readFarmRenderedUrl } from "./rendered-url";
import { hasFarmNavigationDelegates, runFarmNavigationDelegates } from "./navigation-delegate";
import { isFarmBlockedNavigationURL, resolveFarmNavigationURL } from "./navigation-url";
import { getFarmI18nClientState } from "../i18n/client-state";
import { _peekCurrentRequestUrl } from "../server/request-bridge";
import { stripFarmLocaleFromPathname } from "../i18n/routing";
import {
  applyFarmBasePath,
  getFarmBasePath,
  normalizeFarmBasePath,
  stripFarmBasePath,
} from "../base-path";

interface RouterState {
  pathname: string;
  searchParams: URLSearchParams;
  params: Record<string, string>;
  pageState: unknown;
}

export interface UseRouterOptions {
  basePath?: string;
  routes?: FarmRouterRouteInput[];
}

export interface UseBlockerOptions {
  when: boolean | ((context: FarmNavigationBlockerContext) => boolean);
  message?: string;
  shouldBlock?: (context: FarmNavigationBlockerContext) => boolean | Promise<boolean>;
}

export interface UseBlockerReturn {
  active: boolean;
}

function shouldBlockUnload(options: UseBlockerOptions): boolean {
  const path = window.location.pathname + window.location.search;
  const context: FarmNavigationBlockerContext = {
    from: path,
    to: path,
    action: "replace",
  };
  const when = typeof options.when === "function" ? options.when(context) : options.when;
  if (!when) return false;
  if (!options.shouldBlock) return true;

  try {
    const result = options.shouldBlock(context);
    if (typeof result === "boolean") return result;
    void result.catch(() => undefined);
    return true;
  } catch {
    return true;
  }
}

/**
 * Hook for accessing router state and navigation
 */
/**
 * Imperative navigation for useRouter. Delegates to the installed SPA router
 * so blockers run before the URL changes, history state is written by the
 * router, and the action is labelled push/replace rather than pop. Without a
 * Farm router (embedded usage) the URL is written directly and announced on
 * the shared history channel, whose no-router fallback is the nuqs-style
 * synthetic popstate this code previously hand-rolled.
 */
/** The options Next.js's router accepts on `push` and `replace`. */
export interface FarmRouterNavigateOptions {
  /** Scroll to the top, or to the URL's hash, after navigating. Defaults to true. */
  scroll?: boolean;
}

export function navigateViaRouter(
  href: string,
  basePath: string,
  replace: boolean,
  options: FarmRouterNavigateOptions = {},
): void {
  if (typeof window === "undefined") return;

  const url = applyFarmBasePath(href, basePath);
  const spaRouter = getInstalledFarmSPARouter() ?? getInstalledFarmRscRouter();
  if (spaRouter) {
    void spaRouter.navigate(url, {
      replace,
      ...(options.scroll === undefined ? {} : { scroll: options.scroll }),
    });
    return;
  }

  if (isFarmBlockedNavigationURL(resolveFarmNavigationURL(url, window.location.href))) {
    return;
  }

  // No Farm router: whatever renders the page listens to the history change below. A host's
  // navigation delegate gets the move first, as Farm's routers offer it, and taking it leaves the
  // URL as it is. Without a delegate the history write stays synchronous.
  if (hasFarmNavigationDelegates()) {
    void writeHistoryUnlessDelegated(url, replace);
    return;
  }
  writeHistory(url, replace);
}

function writeHistory(url: string, replace: boolean): void {
  if (replace) {
    window.history.replaceState(null, "", url);
  } else {
    window.history.pushState(null, "", url);
  }
  notifyHistoryChange("url-search");
}

async function writeHistoryUnlessDelegated(url: string, replace: boolean): Promise<void> {
  const target = new URL(url, window.location.href);
  const from = window.location.pathname + window.location.search;
  const to = target.pathname + target.search;
  // Same page (a hash or nothing changes) and other origins are never offered.
  if (
    target.origin === window.location.origin &&
    to !== from &&
    (await runFarmNavigationDelegates({
      url: target.href,
      from,
      to,
      action: replace ? "replace" : "push",
    }))
  ) {
    return;
  }
  writeHistory(url, replace);
}

export function useRouter(options: UseRouterOptions = {}) {
  const basePath =
    options.basePath === undefined ? getFarmBasePath() : normalizeFarmBasePath(options.basePath);
  const routes = options.routes;
  const routeKey =
    routes?.map((route) => (typeof route === "string" ? route : route.path)).join("\n") || "";
  const routeMatcher = useMemo(
    () => (routeKey ? createFarmRouter(routeKey.split("\n")) : null),
    [routeKey],
  );
  const renderedUrl = useRenderedUrl();
  const withoutPageState = useRenderedWithoutPageState();
  const [state, setState] = useState<RouterState>(() => {
    const initial = readRouterState(basePath, routeMatcher, renderedUrl);
    return withoutPageState ? { ...initial, pageState: null } : initial;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handlePopState = () => {
      setState(readRouterState(basePath, routeMatcher));
    };

    handlePopState();
    const unsubscribe = subscribeHistoryChange(handlePopState);
    return unsubscribe;
  }, [basePath, routeMatcher]);

  const push = (href: string, navigateOptions?: FarmRouterNavigateOptions) => {
    navigateViaRouter(href, basePath, false, navigateOptions);
  };

  const replace = (href: string, navigateOptions?: FarmRouterNavigateOptions) => {
    navigateViaRouter(href, basePath, true, navigateOptions);
  };

  const pushState = <TState>(pageState: TState, href?: string) => {
    if (typeof window === "undefined") return;
    const resolvedHref = resolveClientHref(href, basePath);
    const activeRouter = getActiveFarmSPARouter();
    if (activeRouter) {
      activeRouter.pushState(pageState, resolvedHref);
      return;
    }
    writeFallbackPageState("push", pageState, resolvedHref);
    notifyHistoryChange("page-state");
  };

  const replaceState = <TState>(pageState: TState, href?: string) => {
    if (typeof window === "undefined") return;
    const resolvedHref = resolveClientHref(href, basePath);
    const activeRouter = getActiveFarmSPARouter();
    if (activeRouter) {
      activeRouter.replaceState(pageState, resolvedHref);
      return;
    }
    writeFallbackPageState("replace", pageState, resolvedHref);
    notifyHistoryChange("page-state");
  };

  const back = () => {
    if (typeof window !== "undefined") {
      window.history.back();
    }
  };

  const forward = () => {
    if (typeof window !== "undefined") {
      window.history.forward();
    }
  };

  return {
    ...state,
    push,
    replace,
    pushState,
    replaceState,
    back,
    forward,
  };
}

export function usePageState<TState = unknown>(): TState | null {
  const withoutPageState = useRenderedWithoutPageState();
  const [state, setState] = useState<TState | null>(() =>
    withoutPageState ? null : readPageState<TState>(),
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handlePopState = () => {
      setState(readPageState<TState>());
    };

    handlePopState();
    return subscribeHistoryChange(handlePopState);
  }, []);

  return state;
}

export function usePathname(): string {
  const basePath = getFarmBasePath();
  const renderedUrl = useRenderedUrl();
  const [pathname, setPathname] = useState<string>(() =>
    readCurrentPathname(basePath, renderedUrl),
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleChange = () => {
      setPathname(readCurrentPathname(basePath));
    };

    handleChange();
    return subscribeHistoryChange(handleChange);
  }, [basePath]);

  return pathname;
}

export function useSearchParams(): URLSearchParams {
  const renderedUrl = useRenderedUrl();
  const [searchParams, setSearchParams] = useState<URLSearchParams>(() =>
    readCurrentSearchParams(renderedUrl),
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleChange = () => {
      setSearchParams(readCurrentSearchParams());
    };

    handleChange();
    return subscribeHistoryChange(handleChange);
  }, []);

  return searchParams;
}

export function useNavigation(): FarmNavigationState {
  const [state, setState] = useState<FarmNavigationState>(
    () => getActiveFarmSPARouter()?.getNavigationState() ?? IDLE_NAVIGATION_STATE,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    return subscribeFarmNavigation(setState);
  }, []);

  return state;
}

export function useBlocker(options: UseBlockerOptions): UseBlockerReturn {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const active = Boolean(options.when);

  useEffect(() => {
    if (typeof window === "undefined" || !active) {
      return;
    }

    return addFarmNavigationBlocker(
      async (context) => {
        const current = optionsRef.current;
        const when = typeof current.when === "function" ? current.when(context) : current.when;

        if (!when) return false;

        if (current.shouldBlock && !(await current.shouldBlock(context))) {
          return false;
        }

        if (current.message && typeof window.confirm === "function") {
          return !window.confirm(current.message);
        }

        return true;
      },
      () => shouldBlockUnload(optionsRef.current),
    );
  }, [active]);

  return { active };
}

export function useScrollRestoration<TElement extends HTMLElement = HTMLElement>(
  key: string,
): RefObject<TElement | null> {
  const ref = useRef<TElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return registerFarmScrollElement(key, element);
  }, [key]);

  return ref;
}

const subscribeNever = () => () => {};
const readNoRenderedUrl = () => null;

/**
 * While a component hydrates, the URL the server rendered it with, if a rewrite shows the page at
 * another one. A hook starts with it, so the first render matches the HTML, and moves on to the
 * address bar's in its effect. Null in any other render.
 */
function useRenderedUrl(): string | null {
  return useSyncExternalStore(subscribeNever, readNoRenderedUrl, readFarmRenderedUrl);
}

const readFalse = () => false;
const hasPageState = () => readPageState() !== null;

/**
 * True while a component hydrates and the history entry has page state, as after a reload. Only the
 * browser has that state, so the first render leaves it out, as the server's did.
 */
function useRenderedWithoutPageState(): boolean {
  return useSyncExternalStore(subscribeNever, readFalse, hasPageState);
}

function readCurrentPathname(basePath: string, renderedUrl?: string | null): string {
  const url = readCurrentUrl(renderedUrl);
  if (!url) return "/";
  return normalizeClientPathname(url.pathname, basePath);
}

function readCurrentSearchParams(renderedUrl?: string | null): URLSearchParams {
  return readCurrentUrl(renderedUrl)?.searchParams ?? new URLSearchParams();
}

function readRouterState(
  basePath: string,
  routeMatcher: FarmRouter | null,
  renderedUrl?: string | null,
): RouterState {
  const url = readCurrentUrl(renderedUrl);
  if (!url) {
    return {
      pathname: "/",
      searchParams: new URLSearchParams(),
      params: {},
      pageState: null,
    };
  }

  const pathname = normalizeClientPathname(url.pathname, basePath);
  const i18n = getFarmI18nClientState();
  // `pathname` is already basePath-relative; the snapshot's basePath must not
  // strip a second time, or `/console/console/x` matches the `/x` route.
  const routePathname = i18n
    ? stripFarmLocaleFromPathname(pathname, { ...i18n, basePath: "/" })
    : pathname;
  return {
    pathname,
    searchParams: url.searchParams,
    params: routeMatcher?.match(routePathname)?.params || {},
    pageState: typeof window === "undefined" ? null : readPageState(),
  };
}

/**
 * The URL being rendered, on either side of hydration.
 *
 * On the server this came back as `/` with no search params, so a component
 * reading the path or the query string rendered one thing on the server and
 * another in the browser, which React reports as a hydration mismatch and
 * leaves the route without useful server rendered markup.
 */
function readCurrentUrl(renderedUrl?: string | null): URL | undefined {
  if (typeof window !== "undefined") {
    try {
      return new URL(renderedUrl ?? window.location.href, window.location.href);
    } catch {
      return undefined;
    }
  }

  return _peekCurrentRequestUrl();
}

function normalizeClientPathname(pathname: string, basePath: string) {
  return stripFarmBasePath(pathname, basePath);
}

function resolveClientHref(href: string | undefined, basePath: string): string | undefined {
  if (!href) return undefined;
  return applyFarmBasePath(href, basePath);
}
