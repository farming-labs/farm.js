type CurrentRequestResolver = () => Request | undefined;
type AppRequestView = (request: Request) => Request;

// Integrations (@farm.js/auth, integration server clients) read the request
// through this global, so it refuses inside a shared cache function.
const CURRENT_REQUEST_RESOLVER_KEY = Symbol.for("farm.currentRequestResolver");
const CURRENT_REQUEST_PEEK_KEY = Symbol.for("farm.currentRequestPeek");
const APP_REQUEST_VIEW_KEY = Symbol.for("farm.appRequestView");
// experimental.staticPages: how many times each render read its request's query string through
// the URL Farm.js hands app code. Only the build's prerender counts, since a page it writes as a
// file answers every query string; a server that answers visitors leaves this unset.
const REQUEST_QUERY_READS_KEY = Symbol.for("farm.requestQueryReads");

type GlobalWithCurrentRequestResolver = typeof globalThis & {
  [CURRENT_REQUEST_RESOLVER_KEY]?: CurrentRequestResolver;
  [CURRENT_REQUEST_PEEK_KEY]?: CurrentRequestResolver;
  [APP_REQUEST_VIEW_KEY]?: AppRequestView;
  [REQUEST_QUERY_READS_KEY]?: WeakMap<Request, number>;
};

function getGlobalState(): GlobalWithCurrentRequestResolver {
  return globalThis as GlobalWithCurrentRequestResolver;
}

/**
 * `resolver` is what callers that may read the visitor's identity get; it
 * throws inside a shared cache function. `peek` skips that check, for the
 * framework's own reads that never touch identity.
 */
export function _setCurrentRequestResolver(
  resolver: CurrentRequestResolver | undefined,
  peek: CurrentRequestResolver | undefined = resolver,
): void {
  const state = getGlobalState();
  state[CURRENT_REQUEST_RESOLVER_KEY] = resolver;
  state[CURRENT_REQUEST_PEEK_KEY] = peek;
}

/** The current request, refused inside a shared cache function such as `unstable_cache`. */
export function _resolveCurrentRequest(): Request | undefined {
  return getGlobalState()[CURRENT_REQUEST_RESOLVER_KEY]?.();
}

/**
 * The current request without the shared cache check. Only for reads that
 * never depend on the visitor: the URL, or framework bookkeeping. Anything
 * that reads headers or cookies uses `_resolveCurrentRequest()`.
 */
export function _peekCurrentRequest(): Request | undefined {
  const state = getGlobalState();
  return (state[CURRENT_REQUEST_PEEK_KEY] ?? state[CURRENT_REQUEST_RESOLVER_KEY])?.();
}

/** @internal Counts query string reads from now on; see `_getRequestQueryReadCount()`. */
export function _countRequestQueryReads(): void {
  getGlobalState()[REQUEST_QUERY_READS_KEY] ??= new WeakMap();
}

/**
 * @internal How many times app code read the query string of `request` (default: the current
 * request) through `_peekCurrentRequestUrl()`. Compare two readings to learn whether a render did.
 */
export function _getRequestQueryReadCount(
  request: Request | undefined = _peekCurrentRequest(),
): number {
  return (request && getGlobalState()[REQUEST_QUERY_READS_KEY]?.get(request)) || 0;
}

/**
 * The current request's URL, as the server render of a router hook or link reads it, or
 * undefined outside a request. While query reads are counted, reading its `searchParams` counts.
 */
export function _peekCurrentRequestUrl(): URL | undefined {
  const request = _peekCurrentRequest();
  if (!request) return undefined;
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return undefined;
  }
  const reads = getGlobalState()[REQUEST_QUERY_READS_KEY];
  if (!reads) return url;
  const watched = new Proxy(url.searchParams, {
    get(target, key) {
      // A lookup of then or toJSON (awaiting, serializing) reads nothing of the query.
      if (key !== "then" && key !== "toJSON") reads.set(request, (reads.get(request) ?? 0) + 1);
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  Object.defineProperty(url, "searchParams", { configurable: true, value: watched });
  return url;
}

export function _setAppRequestView(view: AppRequestView | undefined): void {
  getGlobalState()[APP_REQUEST_VIEW_KEY] = view;
}

/**
 * The current request as app code receives it, such as a server function's or
 * server query's `request` during a render. Reading its headers counts as a
 * request read, as `headers()` does, so a PPR or ISR render that depends on
 * them is never shared between visitors.
 */
export function _resolveCurrentRequestForApp(): Request | undefined {
  // The view refuses header reads inside a shared cache function itself, so
  // handing it over there is fine.
  const request = _peekCurrentRequest();
  return request && _toAppRequestView(request);
}

/** `request` as app code receives it; see `_resolveCurrentRequestForApp()`. */
export function _toAppRequestView(request: Request): Request {
  const view = getGlobalState()[APP_REQUEST_VIEW_KEY];
  return view ? view(request) : request;
}

type CspNonceResolver = () => string | undefined;

const CSP_NONCE_RESOLVER_KEY = Symbol.for("farm.cspNonceResolver");

export function _setCspNonceResolver(resolver: CspNonceResolver | undefined): void {
  (globalThis as typeof globalThis & Record<symbol, unknown>)[CSP_NONCE_RESOLVER_KEY] = resolver;
}

/** The CSP nonce of the response being rendered, when `security.csp.nonce` is on. */
export function _resolveCurrentCspNonce(): string | undefined {
  const resolver = (globalThis as typeof globalThis & Record<symbol, unknown>)[
    CSP_NONCE_RESOLVER_KEY
  ] as CspNonceResolver | undefined;
  return resolver?.();
}

type SharedCacheScopeRunner = <T>(label: string, fn: () => T) => T;

const SHARED_CACHE_SCOPE_RUNNER_KEY = Symbol.for("farm.sharedCacheScopeRunner");

export function _setSharedCacheScopeRunner(runner: SharedCacheScopeRunner | undefined): void {
  (globalThis as typeof globalThis & Record<symbol, unknown>)[SHARED_CACHE_SCOPE_RUNNER_KEY] =
    runner;
}

/**
 * Run `fn` as the body of a cache entry every request shares, such as an
 * `unstable_cache` function. Reading the request inside it throws: the value
 * would be cached for one visitor and served to the rest.
 */
export function _runInSharedCacheScope<T>(label: string, fn: () => T): T {
  const runner = (globalThis as typeof globalThis & Record<symbol, unknown>)[
    SHARED_CACHE_SCOPE_RUNNER_KEY
  ] as SharedCacheScopeRunner | undefined;
  return runner ? runner(label, fn) : fn();
}
