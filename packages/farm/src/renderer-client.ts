"use client";

import { createFarmRouter, type FarmRouter, type FarmRouterRouteInput } from "./router";
import {
  getActiveFarmSPARouter,
  IDLE_NAVIGATION_STATE,
  loadFarmSPARouter,
  readPageState,
  subscribeFarmNavigation,
  writeFallbackPageState,
  type FarmInstalledSPARouter,
} from "./client/router-runtime";
import type { FarmNavigationState, FarmNavigateOptions } from "./client/spa-router";
import { notifyHistoryChange, subscribeHistoryChange } from "./client/history-sync";
import { readFarmRenderedUrl } from "./client/rendered-url";
import { _peekCurrentRequestUrl } from "./server/request-bridge";
import { getFarmClientDataCache, type FarmClientCacheStatus } from "./client-cache";
import { attachRevalidationListeners } from "./client-revalidation";
import type { ServerFn } from "./server-fn";
import type { ServerQuery } from "./server-query";
import {
  createServerQueryCallKey,
  fetchServerQuery,
  isFarmServerQueryBrowserRuntime,
  type ServerQueryFetchOptions,
} from "./server-query-runtime";
import {
  getThemeHydrationSnapshot,
  getTheme,
  setTheme,
  subscribeTheme,
  toggleTheme,
} from "./theme/runtime";
import type { FarmThemePreference, FarmThemeSnapshot } from "./theme/types";
import { createFarmLocaleCookie } from "./i18n/resolver";
import { localizeFarmHref, stripFarmLocaleFromPathname } from "./i18n/routing";
import {
  createFarmClientTranslator,
  getFarmI18nClientState,
  subscribeFarmI18n,
} from "./i18n/client-runtime";
import type { FarmI18nClientSnapshot, FarmI18nLocale, FarmTranslator } from "./i18n/types";

export type { FarmI18nClientSnapshot, FarmI18nLocale, FarmTranslator } from "./i18n/types";
export { FARM_LINK_OPTION_KEYS, resolveLinkAttributes } from "./client/link-attributes";
export { resolveImageAttributes } from "./image-attributes";
export type {
  FarmImageAttributes,
  FarmImageLoader,
  FarmImageLoaderProps,
  FarmImageOptions,
  FarmImageStyle,
  StaticImageData,
} from "./image-attributes";
export type {
  DefaultRouteHref,
  FarmLinkAttributes,
  FarmLinkOptions,
  LinkDefaultRoute,
} from "./client/link-attributes";
export type { FarmViewTransitionMode } from "./client/spa-router";
export { delegateNavigation } from "./client/navigation-delegate";
export type {
  FarmNavigationDelegate,
  FarmNavigationDelegateContext,
} from "./client/navigation-delegate";
import {
  applyFarmBasePath,
  getFarmBasePath,
  normalizeFarmBasePath,
  stripFarmBasePath,
} from "./base-path";

/**
 * The state contract every renderer binding reads: a snapshot, and a way to hear that it changed.
 * Farm's router, action, query, theme, and i18n stores implement it, and so does `createStore`.
 */
export interface FarmClientStore<TSnapshot> {
  /** Returns the current snapshot. It must return the same value until the state changes. */
  getSnapshot(): TSnapshot;
  /**
   * Returns what the server rendered, when that can differ from `getSnapshot()` in the browser. A
   * binding renders it while it hydrates the server's HTML. Once hydrated, it subscribes and moves
   * on to `getSnapshot()`, as React's `useSyncExternalStore` does.
   */
  getServerSnapshot?(): TSnapshot;
  /** Calls `listener` after the snapshot changes. Returns a function that unsubscribes. */
  subscribe(listener: () => void): () => void;
}

export { createStore } from "./store-core";
export type {
  Store,
  StoreApi,
  StoreFields,
  StoreKeyListener,
  StoreKeysListener,
  StoreListener,
  StorePatch,
  StoreState,
  StoreValueUpdater,
} from "./store-core";

export interface FarmRendererRouterOptions {
  basePath?: string;
  routes?: readonly FarmRouterRouteInput[];
}

export interface FarmRendererRouterSnapshot {
  pathname: string;
  searchParams: URLSearchParams;
  params: Record<string, string>;
  pageState: unknown;
  navigation: FarmNavigationState;
}

export interface FarmRendererRouter extends FarmClientStore<FarmRendererRouterSnapshot> {
  push(href: string, options?: Omit<FarmNavigateOptions, "replace">): Promise<void>;
  replace(href: string, options?: Omit<FarmNavigateOptions, "replace">): Promise<void>;
  refresh(options?: Omit<FarmNavigateOptions, "replace" | "refresh">): Promise<void>;
  prefetch(href: string): Promise<void>;
  back(): void;
  forward(): void;
  pushState<TState>(state: TState, href?: string): void;
  replaceState<TState>(state: TState, href?: string): void;
}

/** Run `use` on the page's router, loading the SPA router first when the page installed none. */
function withRouter(use: (router: FarmInstalledSPARouter) => Promise<void>): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  const router = getActiveFarmSPARouter();
  return router ? use(router) : loadFarmSPARouter().then(use);
}

export function createRendererRouter(options: FarmRendererRouterOptions = {}): FarmRendererRouter {
  const basePath =
    options.basePath === undefined ? getFarmBasePath() : normalizeFarmBasePath(options.basePath);
  const matcher = options.routes?.length ? createFarmRouter([...options.routes]) : null;
  const readNavigationState = () =>
    getActiveFarmSPARouter()?.getNavigationState() ?? IDLE_NAVIGATION_STATE;
  let snapshot = readRendererRouterSnapshot(basePath, matcher, readNavigationState());

  const read = () => {
    snapshot = readRendererRouterSnapshot(basePath, matcher, readNavigationState());
    return snapshot;
  };

  let serverSnapshot: FarmRendererRouterSnapshot | undefined;

  return {
    getSnapshot: () => snapshot,
    // The server rendered a rewritten page at its own URL, and it never sees page state.
    getServerSnapshot: () =>
      (serverSnapshot ??=
        typeof window === "undefined"
          ? snapshot
          : {
              ...readRendererRouterSnapshot(
                basePath,
                matcher,
                IDLE_NAVIGATION_STATE,
                readFarmRenderedUrl(),
              ),
              pageState: null,
            }),
    subscribe(listener) {
      if (typeof window === "undefined") return () => {};
      const notify = () => {
        read();
        listener();
      };
      const unsubscribeNavigation = subscribeFarmNavigation(notify);
      const unsubscribeHistory = subscribeHistoryChange(notify);
      read();
      return () => {
        unsubscribeNavigation();
        unsubscribeHistory();
      };
    },
    push(href, navigateOptions) {
      const target = resolveRendererHref(href, basePath);
      return withRouter((router) => router.navigate(target, navigateOptions));
    },
    replace(href, navigateOptions) {
      const target = resolveRendererHref(href, basePath);
      return withRouter((router) => router.navigate(target, { ...navigateOptions, replace: true }));
    },
    refresh: (refreshOptions) => withRouter((router) => router.refresh(refreshOptions)),
    prefetch: (href) => {
      const target = resolveRendererHref(href, basePath);
      return withRouter((router) => router.prefetch(target));
    },
    back() {
      if (typeof window !== "undefined") window.history.back();
    },
    forward() {
      if (typeof window !== "undefined") window.history.forward();
    },
    pushState(state, href) {
      if (typeof window !== "undefined") {
        const resolvedHref = href && resolveRendererHref(href, basePath);
        const router = getActiveFarmSPARouter();
        if (router) {
          router.pushState(state, resolvedHref);
        } else {
          writeFallbackPageState("push", state, resolvedHref);
          notifyHistoryChange("page-state");
        }
        read();
      }
    },
    replaceState(state, href) {
      if (typeof window !== "undefined") {
        const resolvedHref = href && resolveRendererHref(href, basePath);
        const router = getActiveFarmSPARouter();
        if (router) {
          router.replaceState(state, resolvedHref);
        } else {
          writeFallbackPageState("replace", state, resolvedHref);
          notifyHistoryChange("page-state");
        }
        read();
      }
    },
  };
}

export type FarmActionStatus = "idle" | "pending" | "success" | "error";

export interface FarmActionSnapshot<TResult, TError extends Error = Error> {
  pending: boolean;
  status: FarmActionStatus;
  data: TResult | null;
  error: TError | null;
}

export interface FarmActionOptions<TInput, TResult, TError extends Error = Error> {
  initialResult?: TResult | null;
  resetOnSubmit?: boolean;
  optimistic?: (context: {
    input: TInput | FormData | undefined;
    formData?: FormData;
    current: TResult | null;
  }) => TResult | null | undefined;
  rollbackOnError?: boolean;
  onSuccess?: (result: TResult) => void;
  onError?: (error: TError) => void;
  onSettled?: (result: TResult | null, error: TError | null) => void;
}

export type FarmActionSubmit<TInput, TResult> = [unknown] extends [TInput]
  ? (input?: TInput | FormData) => Promise<TResult>
  : (input: TInput | FormData) => Promise<TResult>;

export type FarmAction<TInput, TResult, TError extends Error = Error> = FarmClientStore<
  FarmActionSnapshot<TResult, TError>
> & {
  submit: FarmActionSubmit<TInput, TResult>;
  reset(): void;
};

export type FarmRouteActionTarget<TServerFn extends ServerFn<any, any, any>> = {
  readonly action: TServerFn;
};

export function createRendererAction<TInput, TResult, TError extends Error = Error>(
  target:
    | ServerFn<TInput, TResult, TError>
    | FarmRouteActionTarget<ServerFn<TInput, TResult, TError>>,
  options: FarmActionOptions<TInput, TResult, TError> = {},
): FarmAction<TInput, TResult, TError> {
  const serverFn = resolveRendererServerFn(target);
  const listeners = new Set<() => void>();
  const initialResult = options.initialResult ?? null;
  let requestId = 0;
  let pendingCount = 0;
  let latestSettledStatus: FarmActionSnapshot<TResult, TError>["status"] = "idle";
  let snapshot: FarmActionSnapshot<TResult, TError> = {
    pending: false,
    status: "idle",
    data: initialResult,
    error: null,
  };

  const update = (next: FarmActionSnapshot<TResult, TError>) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async submit(input?: TInput | FormData) {
      const currentRequest = ++requestId;
      const previous = snapshot.data;
      const formData = isRendererFormData(input) ? input : undefined;
      const optimistic = options.optimistic?.({ input, formData, current: previous });
      const hasOptimistic = optimistic !== undefined;
      pendingCount += 1;
      update({
        pending: true,
        status: "pending",
        data: hasOptimistic ? optimistic : options.resetOnSubmit === false ? previous : null,
        error: null,
      });

      try {
        const result = await serverFn(input as TInput | FormData);
        pendingCount = Math.max(0, pendingCount - 1);
        if (currentRequest === requestId) {
          latestSettledStatus = "success";
          update({
            pending: pendingCount > 0,
            status: pendingCount > 0 ? "pending" : "success",
            data: result,
            error: null,
          });
          options.onSuccess?.(result);
          options.onSettled?.(result, null);
        } else if (pendingCount === 0) {
          update({ ...snapshot, pending: false, status: latestSettledStatus });
        }
        return result;
      } catch (cause) {
        pendingCount = Math.max(0, pendingCount - 1);
        const error = normalizeRendererClientError(cause) as TError;
        if (currentRequest === requestId) {
          latestSettledStatus = "error";
          update({
            pending: pendingCount > 0,
            status: pendingCount > 0 ? "pending" : "error",
            data:
              hasOptimistic && options.rollbackOnError
                ? previous
                : options.resetOnSubmit === false
                  ? snapshot.data
                  : null,
            error,
          });
          options.onError?.(error);
          options.onSettled?.(null, error);
        } else if (pendingCount === 0) {
          update({ ...snapshot, pending: false, status: latestSettledStatus });
        }
        throw error;
      }
    },
    reset() {
      requestId += 1;
      pendingCount = 0;
      latestSettledStatus = "idle";
      update({ pending: false, status: "idle", data: initialResult, error: null });
    },
  } as FarmAction<TInput, TResult, TError>;
}

/**
 * Submits a form through an action, as React's `useAction().Form` does: the browser's own
 * submission is cancelled, the form's fields and the button that submitted it become the action's
 * `FormData`, a failure stays in the action's `error`, and a successful submission resets the
 * form. Solid's and Vue's `Form` components and Svelte's `enhance` action call it from their
 * `submit` listener. A listener that already cancelled the submission keeps it cancelled.
 */
export async function submitRendererActionForm(
  action: Pick<FarmAction<any, any, any>, "submit">,
  event: Event,
): Promise<void> {
  const form = event.target;
  if (event.defaultPrevented || !isFormElement(form)) return;
  event.preventDefault();
  const submitter = (event as SubmitEvent).submitter ?? null;
  try {
    await action.submit(createSubmittedFormData(form, submitter));
  } catch {
    // The action's snapshot keeps the error, as React's form action does.
    return;
  }
  form.reset();
}

function isFormElement(value: EventTarget | null): value is HTMLFormElement {
  return typeof HTMLFormElement !== "undefined" && value instanceof HTMLFormElement;
}

function createSubmittedFormData(form: HTMLFormElement, submitter: HTMLElement | null): FormData {
  if (submitter) {
    try {
      const data = new FormData(form, submitter);
      const name = submitter.getAttribute("name");
      // An engine that ignores the submitter argument leaves the button out.
      if (!name || data.has(name)) return data;
    } catch {
      // Not one of this form's submit buttons: submit the fields alone.
      return new FormData(form);
    }
    const data = new FormData(form);
    data.append(submitter.getAttribute("name")!, submitter.getAttribute("value") ?? "");
    return data;
  }
  return new FormData(form);
}

export interface FarmRendererQueryOptions extends ServerQueryFetchOptions {
  enabled?: boolean;
  refetchOnWindowFocus?: boolean;
  refetchOnReconnect?: boolean;
}

export interface FarmRendererQuerySnapshot<TData> {
  data: TData | undefined;
  error: Error | null;
  status: FarmClientCacheStatus;
  pending: boolean;
  fetching: boolean;
  stale: boolean;
}

export interface FarmRendererQuery<TData> extends FarmClientStore<
  FarmRendererQuerySnapshot<TData>
> {
  refetch(): Promise<TData>;
  dispose(): void;
}

export function createRendererQuery<TInput, TData>(
  query: ServerQuery<TInput, TData>,
  input: TInput,
  options: FarmRendererQueryOptions = {},
): FarmRendererQuery<TData> {
  // Vue, Solid, and Svelte run setup (and subscribe) during server rendering.
  // Like React's server snapshot, a server render never reads or fills the
  // process-wide browser cache: it renders idle and the browser fetches.
  const serverSnapshot: FarmRendererQuerySnapshot<TData> = {
    data: undefined,
    error: null,
    status: "idle",
    pending: false,
    fetching: false,
    stale: true,
  };
  if (!isFarmServerQueryBrowserRuntime()) {
    return {
      getSnapshot: () => serverSnapshot,
      subscribe: () => () => {},
      refetch: () => fetchServerQuery(query, input),
      dispose() {},
    };
  }

  const cache = getFarmClientDataCache();
  const key = createServerQueryCallKey(query, input);
  const listeners = new Set<() => void>();
  let unsubscribeCache: (() => void) | undefined;
  let cleanupBrowser: (() => void) | undefined;

  const run = (force = false) => fetchServerQuery(query, input, { ...options, force });
  let pendingInvalidation = false;
  const ensureStarted = () => {
    if (options.enabled === false || unsubscribeCache) return;
    unsubscribeCache = cache.subscribe(key, (event) => {
      // As React's useServerQuery does: a query something still observes reads again once the
      // keys an action invalidated reach it, after any read already in flight.
      const entry = cache.get(key);
      if (event === "invalidate") pendingInvalidation = true;
      else if (entry?.fetching) pendingInvalidation = false;
      if (pendingInvalidation && entry?.invalidatedAt !== undefined && !entry.fetching) {
        pendingInvalidation = false;
        void run().catch(() => undefined);
      }
      for (const listener of listeners) listener();
    });
    if (!cache.get(key) || cache.isStale(key)) void run().catch(() => undefined);

    cleanupBrowser = attachRevalidationListeners(
      () => {
        if (cache.isStale(key)) void run().catch(() => undefined);
      },
      {
        refetchOnWindowFocus: options.refetchOnWindowFocus,
        refetchOnReconnect: options.refetchOnReconnect,
      },
    );
  };

  return {
    getSnapshot() {
      const entry = cache.get<TData>(key);
      const status = entry?.status ?? (entry ? "success" : "idle");
      return {
        data: entry?.data,
        error: entry?.error ?? null,
        status,
        pending: status === "pending" && (entry?.updatedAt ?? 0) === 0,
        fetching: entry?.fetching ?? false,
        stale: cache.isStale(key),
      };
    },
    getServerSnapshot: () => serverSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      ensureStarted();
      return () => listeners.delete(listener);
    },
    refetch: () => run(true),
    dispose() {
      unsubscribeCache?.();
      cleanupBrowser?.();
      unsubscribeCache = undefined;
      cleanupBrowser = undefined;
      listeners.clear();
    },
  };
}

export interface FarmRendererTheme extends FarmClientStore<FarmThemeSnapshot> {
  setTheme(theme: FarmThemePreference): void;
  toggleTheme(): FarmThemeSnapshot["resolvedTheme"];
}

export function createRendererTheme(): FarmRendererTheme {
  return {
    // On the server this is the request's theme, which the page's `<html>` has too.
    getSnapshot: typeof window === "undefined" ? getThemeHydrationSnapshot : getTheme,
    getServerSnapshot: getThemeHydrationSnapshot,
    subscribe: subscribeTheme,
    setTheme,
    toggleTheme,
  };
}

export interface FarmRendererI18n extends FarmClientStore<FarmI18nClientSnapshot | undefined> {
  readonly t: FarmTranslator;
  setLocale(locale: FarmI18nLocale): void;
}

export function createRendererI18n(): FarmRendererI18n {
  return {
    getSnapshot: getFarmI18nClientState,
    subscribe: subscribeFarmI18n,
    t: createFarmClientTranslator(),
    setLocale(locale) {
      const snapshot = getFarmI18nClientState();
      if (!snapshot) throw new Error("Farm i18n is not configured or has not been hydrated.");
      if (!snapshot.locales.includes(locale)) {
        throw new Error(`Unsupported Farm i18n locale "${locale}".`);
      }
      if (typeof window === "undefined") return;
      document.cookie = createFarmLocaleCookie(locale, { cookie: snapshot.cookie });
      const href = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      window.location.assign(localizeFarmHref(href, locale, snapshot));
    },
  };
}

function readRendererRouterSnapshot(
  basePath: string,
  matcher: FarmRouter | null,
  navigation: FarmNavigationState,
  renderedUrl?: string | null,
): FarmRendererRouterSnapshot {
  const url = readRendererCurrentUrl(renderedUrl);
  if (!url) {
    return {
      pathname: "/",
      searchParams: new URLSearchParams(),
      params: {},
      pageState: null,
      navigation,
    };
  }

  const pathname = stripFarmBasePath(url.pathname, basePath);
  const i18n = getFarmI18nClientState();
  // `pathname` is already basePath-relative; the snapshot's basePath must not
  // strip a second time, or `/console/console/x` matches the `/x` route.
  const routePathname = i18n
    ? stripFarmLocaleFromPathname(pathname, { ...i18n, basePath: "/" })
    : pathname;

  return {
    pathname,
    searchParams: url.searchParams,
    params: matcher?.match(routePathname)?.params || {},
    pageState: typeof window === "undefined" ? null : readPageState(),
    navigation,
  };
}

/**
 * The URL being rendered, on either side of hydration. On the server it's the request's, as for
 * React's `useRouter()`, so a component renders the same path there as in the browser instead of
 * the site root, which hydration would then disagree with.
 */
function readRendererCurrentUrl(renderedUrl?: string | null): URL | undefined {
  if (typeof window !== "undefined") {
    return new URL(renderedUrl ?? window.location.href, window.location.href);
  }
  return _peekCurrentRequestUrl();
}

function resolveRendererHref(href: string, basePath: string): string {
  return applyFarmBasePath(href, basePath);
}

function resolveRendererServerFn<TInput, TResult, TError extends Error>(
  target:
    | ServerFn<TInput, TResult, TError>
    | FarmRouteActionTarget<ServerFn<TInput, TResult, TError>>,
): ServerFn<TInput, TResult, TError> {
  if (typeof target === "function") return target;
  if (target && typeof target.action === "function") return target.action;
  throw new TypeError(
    "createRendererAction requires a server function or a route with a declared action",
  );
}

function normalizeRendererClientError(cause: unknown): Error {
  if (cause instanceof Error) return cause;
  const error = new Error(typeof cause === "string" ? cause : "FARMJS client operation failed");
  (error as Error & { cause?: unknown }).cause = cause;
  return error;
}

function isRendererFormData(value: unknown): value is FormData {
  return typeof FormData !== "undefined" && value instanceof FormData;
}
