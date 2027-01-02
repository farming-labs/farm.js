import {
  integrationsClient,
  integrationsServer,
  type IntegrationClientOptions,
  type IntegrationClientRoot,
  type IntegrationServerClientOptions,
  type IntegrationServerClientRoot,
} from "../integration-client";
import {
  FarmClientDataCache,
  getFarmClientDataCache,
  normalizeFarmClientCacheKey,
  type FarmClientCacheEntry,
  type FarmClientCacheKey,
} from "../client-cache";
import {
  applyFarmCacheInvalidations,
  decodeFarmCacheInvalidations,
  FARM_CACHE_INVALIDATION_HEADER,
  notifyFarmCacheInvalidation,
} from "../cache-invalidation";
import type { DefinedCacheKey, InferCacheKeyData, RouteDataCacheKey } from "../cache";
import { getFarmAPIBaseURL, resolveFarmAPIRequestURL } from "./config";
import { ClientRouteManifest, type APIRouteManifest, type BoundRouteParams } from "./client-routes";
import type { RoutePathParams } from "./route";
import { _resolveCurrentRequest } from "../server/request-bridge";
import { resolveClientHeaders, type ClientHeaders } from "../client-headers";
import { createClientCancellation } from "../client-cancellation";
import { dropFarmPagesFetchedBefore } from "../client/page-router";
import { notifyClientObserver, type ClientLifecycleHooks } from "../client-observers";
import { resolveClientRetryCount, resolveClientRetryDelay } from "../client-retry";
import { resolveAPIRequestRuntime, type APIRequestRuntime } from "./server-client-bridge";
export type { APIRouteManifest } from "./client-routes";
import {
  isFarmAPIStream,
  isJSONStreamResponse,
  readJSONStream,
  type FarmAPIStream,
} from "./transport";

export const FARM_API_ROUTE_REF_SYMBOL: unique symbol = Symbol.for("farm.api.route-ref") as any;
export const FARM_API_ROUTE_META_SYMBOL: unique symbol = Symbol.for("farm.api.route-meta") as any;

export type APIRouteRefMetadata = {
  path: string;
  method: string;
  baseURL: string;
  sameOrigin: boolean;
};

export type APIClientOptions = ClientLifecycleHooks & {
  /** Generated path/method metadata required for dynamic shorthand and $params scopes. */
  routes?: APIRouteManifest;
  baseURL?: string;
  headers?: ClientHeaders;
  credentials?: RequestCredentials;
  /** Whole-call deadline in milliseconds. 0 (default) disables it. */
  timeoutMs?: number;
  /** HTTP transport only; local server dispatch does not use it. */
  fetch?: typeof globalThis.fetch;
  cacheDefaults?: CacheOptions;
  integrations?: IntegrationClientOptions;
};

export type APIClientWithoutIntegrationsOptions = Omit<APIClientOptions, "integrations"> & {
  integrations: false;
};

export type ServerAPIClientOptions = {
  integrations?: Omit<IntegrationServerClientOptions, "isServer">;
};

export type ServerAPIClientWithoutIntegrationsOptions = Omit<
  ServerAPIClientOptions,
  "integrations"
> & {
  integrations: false;
};

export type StatusPhase = "idle" | "pending" | "success" | "error" | "revalidating" | "invalidated";

export type StatusEvent<TData = unknown, TError = unknown> = {
  phase: StatusPhase;
  requestId: string;
  method: "GET" | "HEAD" | "QUERY" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";
  key: string;
  input?: unknown;
  data?: TData;
  error?: TError;
  isBackground?: boolean;
  timestamp: number;
};

export type CacheKey<TData = unknown> = string & {
  readonly __farmCacheData?: TData;
};

export type APIResult<TData = unknown, TError = Error> = {
  data: TData | undefined;
  error: TError | null;
  key: CacheKey<TData>;
};

export class APIClientError<
  TCode extends string = string,
  TData = unknown,
  TStatus extends number = number,
> extends Error {
  readonly code: TCode;
  readonly data: TData;
  readonly status: TStatus;
  readonly response?: Response;

  constructor(
    code: TCode,
    data: TData,
    options: {
      status: TStatus;
      message: string;
      response?: Response;
    },
  ) {
    super(options.message);
    this.name = "APIClientError";
    this.code = code;
    this.data = data;
    this.status = options.status;
    this.response = options.response;
  }
}

export type APIClientSystemError =
  | APIClientError<"http_error", unknown, number>
  | APIClientError<"aborted" | "timeout", unknown, 0>
  | APIClientError<"network_error", unknown, 0>;

export type RequestEvent = {
  requestId: string;
  method: StatusEvent["method"];
  key: string;
  path: string;
  input?: unknown;
  attempt: number;
  timestamp: number;
};

export type ResponseEvent<TData = unknown, TError = Error> = {
  requestId: string;
  method: StatusEvent["method"];
  key: string;
  path: string;
  input?: unknown;
  attempt: number;
  timestamp: number;
  response?: Response;
  data?: TData;
  error?: TError;
  ok?: boolean;
  status?: number;
};

export type CachePolicy = "cache-first" | "network-only" | "stale-while-revalidate";
export type CacheScope = "client" | "shared";

export type CacheOptions = {
  key?: FarmClientCacheKey;
  policy?: CachePolicy;
  /** Select client-local or public shared storage. Identity-carrying requests always stay local. */
  scope?: CacheScope;
  staleTime?: number;
  gcTime?: number;
  dedupeMs?: number;
  /** Allow the configured client cache persistence adapter to store this read. */
  persist?: boolean;
};

export type RetryAttemptContext = {
  /** Zero-based index of the attempt that just failed. */
  attempt: number;
  /** Upper-case HTTP method of the request. */
  method: string;
  /** Response status, or undefined when the request never produced a response. */
  status?: number;
  error: Error;
};

export type RetryOptions = {
  count?: number;
  delay?: number | ((attempt: number) => number);
  /**
   * Decide whether a failed attempt should be retried.
   *
   * Defaults to transient failures of idempotent requests only: replaying a
   * POST or PATCH whose response was lost duplicates the write it performed.
   * Supply this to opt a specific call in or out.
   */
  shouldRetry?: (context: RetryAttemptContext) => boolean;
};

/**
 * Methods whose replay has the same effect as a single call, so a retry cannot
 * duplicate work: the idempotent set from RFC 9110, plus QUERY, which Farm
 * supports as a read that carries a body.
 */
const FARM_IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "QUERY"]);

/** Statuses that represent a transient condition worth another attempt. */
const FARM_RETRYABLE_STATUSES = new Set([408, 425, 429]);

function isFarmRetryableFailure(context: RetryAttemptContext): boolean {
  // A non-idempotent request may already have been applied by the server even
  // when the client never saw the response, so it is never retried by default.
  if (!FARM_IDEMPOTENT_METHODS.has(context.method)) return false;
  // No response at all: a transport failure, which is the transient case retries
  // exist for.
  if (context.status === undefined) return true;
  return context.status >= 500 || FARM_RETRYABLE_STATUSES.has(context.status);
}

export type InvalidateTarget =
  | FarmClientCacheKey
  | {
      key: FarmClientCacheKey;
    }
  | {
      path: string;
      method?: "GET" | "HEAD" | "QUERY" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";
      input?: unknown;
    }
  | [CallableRouteRef<any>, unknown?];

export type InvalidateOptions =
  | InvalidateTarget[]
  | {
      targets: InvalidateTarget[];
      refetch?: boolean;
    };

export type OptimisticUpdate =
  | [CallableRouteRef<any>, unknown, (prev: any) => any]
  | [CacheKey<any> | DefinedCacheKey<any> | string, (prev: any) => any];

export type OptimisticOptions<TUpdates extends readonly unknown[] = readonly OptimisticUpdate[]> = {
  update: TUpdates & NormalizeOptimisticUpdates<TUpdates>;
  rollbackOnError?: boolean;
};

export type ClientOptions<
  TData = unknown,
  TError = unknown,
  TUpdates extends readonly unknown[] = readonly OptimisticUpdate[],
> = {
  key?: CacheKey<TData> | FarmClientCacheKey;
  signal?: AbortSignal;
  /** Override the instance deadline; 0 disables it for this call. */
  timeoutMs?: number;
  cache?: CacheOptions;
  retry?: RetryOptions;
  invalidate?: InvalidateOptions;
  optimistic?: OptimisticOptions<TUpdates>;
  onRequest?: (event: RequestEvent) => void;
  onResponse?: (
    data: TData | undefined,
    error: TError | null,
    event: ResponseEvent<TData, TError>,
  ) => void;
  onSuccess?: (data: TData) => void;
  onError?: (err: TError) => void;
  onSettled?: (data?: TData, err?: TError | null) => void;
  onStatus?: (event: StatusEvent<TData, TError>) => void;
};

type AnyRouteRef = (...args: any[]) => any;
type RouteRef<TData = any, TInput = any> = {
  readonly __farmRouteInput: TInput;
  readonly __farmRouteData: TData;
};
type CallableRouteRef<TData = any, TInput = any> = AnyRouteRef & RouteRef<TData, TInput>;

type InferRouteInput<TRoute> = TRoute extends { readonly __farmRouteInput: infer TInput }
  ? TInput
  : never;
type InferRouteData<TRoute> = TRoute extends { readonly __farmRouteData: infer TData }
  ? TData
  : never;

type NormalizeOptimisticUpdate<TUpdate> = TUpdate extends readonly [
  infer TRoute,
  unknown,
  (prev: any) => any,
]
  ? TRoute extends RouteRef<any, any>
    ? [
        TRoute,
        InferRouteInput<TRoute> | undefined,
        (prev: InferRouteData<TRoute> | undefined) => InferRouteData<TRoute>,
      ]
    : never
  : TUpdate extends readonly [infer TKey, (prev: any) => any]
    ? TKey extends DefinedCacheKey<any, RouteDataCacheKey>
      ? [TKey, (prev: InferCacheKeyData<TKey> | undefined) => InferCacheKeyData<TKey>]
      : TKey extends CacheKey<infer TData>
        ? [TKey, (prev: TData | undefined) => TData]
        : TKey extends string
          ? [TKey, (prev: unknown) => unknown]
          : never
    : never;

type NormalizeOptimisticUpdates<TUpdates extends readonly unknown[]> = {
  [K in keyof TUpdates]: NormalizeOptimisticUpdate<TUpdates[K]>;
};

type TypedEndpointLike = {
  __types: {
    body: any;
    query: any;
    response: any;
    errors?: any;
  };
};

type Simplify<T> = {
  [K in keyof T]: T[K];
} & {};

type IsNever<T> = [T] extends [never] ? true : false;
type IsAny<T> = 0 extends 1 & T ? true : false;
type RequiredKeys<T> = T extends object
  ? {
      [K in keyof T]-?: {} extends Pick<T, K> ? never : K;
    }[keyof T]
  : never;

type BodyInputProp<TValue> =
  IsNever<TValue> extends true
    ? {}
    : IsAny<TValue> extends true
      ? { body?: TValue }
      : undefined extends TValue
        ? { body?: TValue }
        : { body: TValue };

export type APIQueryPrimitive = string | number | boolean | bigint;
export type APIQueryValue =
  | APIQueryPrimitive
  | null
  | undefined
  | readonly (APIQueryPrimitive | null | undefined)[];

type NormalizeAPIQueryValue<TValue> = TValue extends null | undefined
  ? TValue
  : TValue extends APIQueryPrimitive
    ? TValue
    : TValue extends readonly (infer TItem)[]
      ? Exclude<TItem, null | undefined> extends APIQueryPrimitive
        ? TValue
        : never
      : never;

type NormalizeAPIQueryInput<TValue> = TValue extends URLSearchParams
  ? TValue
  : TValue extends object
    ? { [TKey in keyof TValue]: NormalizeAPIQueryValue<TValue[TKey]> }
    : never;

type QueryInputProp<TValue> =
  IsNever<TValue> extends true
    ? {}
    : IsAny<TValue> extends true
      ? { query?: TValue }
      : undefined extends TValue
        ? { query?: NormalizeAPIQueryInput<TValue> }
        : RequiredKeys<TValue> extends never
          ? { query?: NormalizeAPIQueryInput<TValue> }
          : { query: NormalizeAPIQueryInput<TValue> };

type HasRequiredKeys<T> = RequiredKeys<T> extends never ? false : true;

// Type utilities to extract endpoint input/output types from TypedEndpoint
type InferEndpointBody<T> = T extends {
  __types: {
    inputBody: infer TInputBody;
  };
}
  ? TInputBody
  : T extends {
        __types: {
          body: infer TBody;
        };
      }
    ? TBody
    : never;

type InferEndpointInput<T> = T extends {
  __types: {
    query: infer TQuery;
  };
}
  ? Simplify<
      BodyInputProp<InferEndpointBody<T>> &
        QueryInputProp<T extends { __types: { inputQuery: infer I } } ? I : TQuery> &
        (T extends { __routeParams: infer P }
          ? keyof P extends never
            ? { params?: never }
            : { params: P }
          : {}) &
        (T extends { __types: { inputHeaders: infer H } }
          ? IsNever<H> extends true
            ? {}
            : RequiredKeys<H> extends never
              ? { headers?: H }
              : { headers: H }
          : {})
    >
  : T extends { __routeParams: infer P }
    ? keyof P extends never
      ? { params?: never }
      : { params: P }
    : {};

type InferEndpointOutput<T> = T extends {
  __types: {
    response: infer R;
  };
}
  ? R extends { readonly __farmStreamItem: infer TItem }
    ? FarmAPIStream<TItem>
    : R
  : any;

type InferEndpointError<T> = T extends {
  __types: {
    errors: infer TErrors;
  };
}
  ? keyof TErrors extends never
    ? Error
    :
        | {
            [TCode in keyof TErrors]: TErrors[TCode] extends {
              data: infer TData;
              status: infer TStatus extends number;
            }
              ? APIClientError<TCode & string, TData, TStatus>
              : never;
          }[keyof TErrors]
        | APIClientSystemError
  : Error;

// Type for a single endpoint method
type EndpointCall<T = any> = <TUpdates extends readonly unknown[] = readonly OptimisticUpdate[]>(
  ...args: HasRequiredKeys<InferEndpointInput<T>> extends true
    ? [
        options: InferEndpointInput<T>,
        clientOptions?: ClientOptions<InferEndpointOutput<T>, InferEndpointError<T>, TUpdates>,
      ]
    : [
        options?: InferEndpointInput<T>,
        clientOptions?: ClientOptions<InferEndpointOutput<T>, InferEndpointError<T>, TUpdates>,
      ]
) => Promise<APIResult<InferEndpointOutput<T>, InferEndpointError<T>>>;
type EndpointMethod<T = any> = EndpointCall<T> &
  RouteRef<InferEndpointOutput<T>, InferEndpointInput<T>>;

type DynamicKeys<T> = Extract<keyof T, `[${string}]`>;
type MethodKeys = "get" | "head" | "query" | "post" | "put" | "patch" | "delete" | "options";
type OwnMethodKeys<T> = {
  [K in Extract<keyof T, MethodKeys>]: T[K] extends TypedEndpointLike | ((...args: any[]) => any)
    ? K
    : never;
}[Extract<keyof T, MethodKeys>];
type WithRouteParams<T, P> = T & { __routeParams: P };
type UnionToIntersection<U> = (U extends unknown ? (v: U) => void : never) extends (
  v: infer I,
) => void
  ? I
  : never;
type ChildMethods<T> = { [K in DynamicKeys<T>]: OwnMethodKeys<T[K]> }[DynamicKeys<T>];
type MethodEndpoints<T, M extends PropertyKey, P> =
  | (M extends OwnMethodKeys<T> ? WithRouteParams<T[M], P> : never)
  | {
      [K in DynamicKeys<T>]: M extends keyof T[K]
        ? WithRouteParams<T[K][M], P & RoutePathParams<K>>
        : never;
    }[DynamicKeys<T>];
type DistributedCall<T> = T extends unknown ? EndpointCall<T> : never;
type ScopedMethod<T> = UnionToIntersection<DistributedCall<T>> &
  EndpointCall<T> &
  RouteRef<InferEndpointOutput<T>, InferEndpointInput<T>>;

// Keep bracket access for compatibility; explicit binding preserves intermediate segments.
type RouterToClient<T, P = {}> = {
  [K in Exclude<keyof T, OwnMethodKeys<T>>]: T[K] extends TypedEndpointLike
    ? EndpointMethod<WithRouteParams<T[K], P>>
    : T[K] extends Record<string, any>
      ? RouterToClient<T[K], P & (K extends string ? RoutePathParams<K> : {})>
      : EndpointMethod<WithRouteParams<T[K], P>>;
} & {
  [M in OwnMethodKeys<T> | ChildMethods<T>]: M extends ChildMethods<T>
    ? ScopedMethod<MethodEndpoints<T, M, P>>
    : M extends keyof T
      ? EndpointMethod<WithRouteParams<T[M], P>>
      : never;
} & ([DynamicKeys<T>] extends [never]
    ? {}
    : {
        $params: UnionToIntersection<
          {
            [K in DynamicKeys<T>]: (params: RoutePathParams<K>) => RouterToClient<T[K], P>;
          }[DynamicKeys<T>]
        >;
      });

export type RouteAPIClient<TRouter extends Record<string, any>> = RouterToClient<TRouter>;

export type APIClient<
  TRouter extends Record<string, any>,
  TIntegrations extends Record<string, any> = {},
> = RouteAPIClient<TRouter> & IntegrationClientRoot<TIntegrations>;

export type ServerAPIClient<
  TEndpoints extends Record<string, any>,
  TIntegrations extends Record<string, any> = {},
> = TEndpoints & IntegrationServerClientRoot<TIntegrations>;

export type ApiClients<
  TRouter extends Record<string, any>,
  TIntegrations extends Record<string, any> = {},
> = {
  api: RouteAPIClient<TRouter> & IntegrationServerClientRoot<TIntegrations>;
  apiClient: APIClient<TRouter, TIntegrations>;
};

/**
 * Define one shared pair of typed callers. Import only generated route metadata
 * here, not endpoint modules. `api` dispatches locally during a Farm request;
 * `apiClient` uses HTTP. Both return the same app-route APIResult shape.
 */
export function createApiClients<TRouter extends Record<string, any>>(
  options: APIClientWithoutIntegrationsOptions,
): { api: RouteAPIClient<TRouter>; apiClient: RouteAPIClient<TRouter> };
export function createApiClients<
  TRouter extends Record<string, any>,
  TIntegrations extends Record<string, any> = {},
>(options?: APIClientOptions): ApiClients<TRouter, TIntegrations>;
export function createApiClients<
  TRouter extends Record<string, any>,
  TIntegrations extends Record<string, any> = {},
>(
  options: APIClientOptions | APIClientWithoutIntegrationsOptions = {},
): ApiClients<TRouter, TIntegrations> {
  // A module-level pair is safe across requests. No cache, credentials, or
  // dispatcher from one request is retained by another request's caller.
  const localScopes = new WeakMap<APIRequestRuntime, WeakMap<Request, { request: APICall }>>();
  const routeMeta = new WeakMap<AnyRouteRef, RouteMeta>();
  const api = createNestedProxy(
    [],
    async (path: string, method: string, input: any, clientOptions?: ClientOptions<any, any>) => {
      if (typeof window !== "undefined") {
        throw new Error(
          "api is server-only. Use apiClient from createApiClients() in the browser.",
        );
      }
      const currentRequest = _resolveCurrentRequest();
      const runtime = resolveAPIRequestRuntime();
      if (!currentRequest || !runtime) {
        throw new Error(
          "api requires an active Farm server request. Call it from a server page, query, action, or API handler; use apiClient with an absolute baseURL for standalone HTTP calls.",
        );
      }
      let localClients = localScopes.get(runtime);
      if (!localClients) {
        localClients = new WeakMap();
        localScopes.set(runtime, localClients);
      }
      let local = localClients.get(currentRequest);
      if (!local) {
        const origin = new URL(currentRequest.url).origin;
        const headers = new Headers();
        // Only identity/content negotiation headers are inherited. In
        // particular, never copy the outer request's body or hop-by-hop fields.
        for (const name of ["cookie", "authorization", "accept-language"]) {
          const value = currentRequest.headers.get(name);
          if (value !== null) headers.set(name, value);
        }
        local = createAPIClientRuntime(
          {
            ...options,
            integrations: false,
            baseURL: new URL(runtime.basePath, origin).toString(),
          },
          {
            headers,
            signal: currentRequest.signal,
            cache: new FarmClientDataCache({ subscribeToInvalidation: false }),
            routeMeta,
            fetch: (url, init) => {
              if (new URL(url).origin !== origin) {
                throw new Error(
                  "api can only dispatch to this Farm app. Use apiClient for HTTP calls.",
                );
              }
              currentRequest.signal.throwIfAborted();
              return runtime.dispatch(new Request(url, init));
            },
          },
        );
        localClients.set(currentRequest, local);
      }
      return local.request(path, method, input, clientOptions);
    },
    routeMeta,
    "/api",
    true,
    options.integrations === false
      ? undefined
      : {
          integrations: integrationsServer<TIntegrations>({
            baseURL: options.baseURL,
            headers: options.headers,
            credentials: options.credentials,
            timeoutMs: options.timeoutMs,
            fetch: options.fetch,
            onRequest: options.onRequest,
            onResponse: options.onResponse,
            onError: options.onError,
            ...options.integrations,
          }),
        },
    options.routes ? new ClientRouteManifest(options.routes) : undefined,
  );
  return {
    api: api as ApiClients<TRouter, TIntegrations>["api"],
    apiClient: createAPIClient<TRouter, TIntegrations>(options as APIClientOptions),
  };
}

/**
 * Create a typed RPC client for Farm.js API routes
 *
 * Returns a nested proxy that supports:
 * - api.hello.get({ query: { name: 'World' } })
 * - api['auth/login'].post({ body: { email: '...', password: '...' } })
 * - api.users.get({ query: { limit: '10' } })
 * - api.integrations.billing.checkout({ body: { priceId: 'price_...' } })
 *
 * @example
 * ```typescript
 * import { createAPIClient } from 'farm/client';
 * import type { APIRouter } from '@/api';
 * import type { AppIntegrations } from '@/lib/integrations';
 *
 * export const api = createAPIClient<APIRouter, AppIntegrations>();
 *
 * // Use it (nested property access)
 * const result = await api.hello.get({ query: { name: 'World' } });
 * if (result.error) console.error(result.error);
 * else console.log(result.data);
 *
 * // Or with string keys for nested paths
 * const result = await api['auth/login'].post({
 *   body: { email: 'test@example.com', password: 'pass123' }
 * });
 *
 * // Integration APIs live under a reserved namespace.
 * const checkout = await api.integrations.billing.checkout({
 *   body: { priceId: 'price_123' }
 * });
 * ```
 */
export function createAPIClient<TRouter extends Record<string, any>>(
  options: APIClientWithoutIntegrationsOptions,
): RouteAPIClient<TRouter>;
export function createAPIClient<
  TRouter extends Record<string, any>,
  TIntegrations extends Record<string, any> = {},
>(options?: APIClientOptions): APIClient<TRouter, TIntegrations>;
export function createAPIClient<
  TRouter extends Record<string, any>,
  TIntegrations extends Record<string, any> = {},
>(
  options: APIClientOptions | APIClientWithoutIntegrationsOptions = {},
): RouteAPIClient<TRouter> | APIClient<TRouter, TIntegrations> {
  return createAPIClientRuntime<TRouter, TIntegrations>(options).client;
}

type APICall = (
  path: string,
  method: string,
  input?: any,
  options?: ClientOptions<any, any>,
) => Promise<APIResult<any, Error>>;

function createAPIClientRuntime<
  TRouter extends Record<string, any>,
  TIntegrations extends Record<string, any> = {},
>(
  options: APIClientOptions | APIClientWithoutIntegrationsOptions = {},
  transport?: {
    headers?: HeadersInit;
    signal?: AbortSignal;
    fetch(url: string, init: RequestInit): Promise<Response>;
    cache: FarmClientDataCache;
    routeMeta: WeakMap<AnyRouteRef, RouteMeta>;
  },
): { client: APIClient<TRouter, TIntegrations>; request: APICall } {
  options ??= {};
  const baseURL = options.baseURL || getFarmAPIBaseURL();
  const httpFetch = options.fetch;
  const integrationOptions =
    options.integrations === false
      ? false
      : {
          baseURL: options.baseURL,
          headers: options.headers,
          credentials: options.credentials,
          timeoutMs: options.timeoutMs,
          fetch: httpFetch,
          onRequest: options.onRequest,
          onResponse: options.onResponse,
          onError: options.onError,
          ...(typeof options.integrations === "object" ? options.integrations : {}),
        };
  const rootAliases =
    integrationOptions === false
      ? undefined
      : {
          integrations: integrationsClient<TIntegrations>(integrationOptions),
        };

  const sharedCacheState = transport?.cache ?? getFarmClientDataCache();
  const localCaches = transport ? new Set([sharedCacheState]) : undefined;
  const sharedInflightState = new Map<string, InflightEntry>();
  let scopedRequestState: ScopedRequestState | undefined;
  const routeMeta = transport?.routeMeta ?? new WeakMap<AnyRouteRef, RouteMeta>();
  let requestCounter = 0;

  // Create a simple fetch-based client (browser compatible)
  const fetchClient = async (
    path: string,
    requestOptions: any,
    defaultHeaders: Headers,
    cancellation: ReturnType<typeof createClientCancellation>,
  ) => {
    const url = resolveFarmAPIRequestURL(path, baseURL);
    const method = String(requestOptions.method || "GET").toUpperCase();

    // Handle query parameters
    if (requestOptions.query) {
      appendAPIQuery(url.searchParams, requestOptions.query);
    }

    // Prepare fetch options
    const headers = new Headers(defaultHeaders);
    new Headers(requestOptions.headers).forEach((value, key) => headers.set(key, value));
    const fetchOptions: RequestInit = {
      method,
      headers,
      credentials: options.credentials,
      signal: cancellation.signal,
    };
    if (method === "QUERY" && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }

    // Handle body
    if (requestOptions.body !== undefined) {
      if (isFormData(requestOptions.body)) {
        headers.delete("content-type");
        fetchOptions.body = requestOptions.body;
      } else {
        if (!headers.has("content-type")) headers.set("content-type", "application/json");
        fetchOptions.body = JSON.stringify(requestOptions.body);
      }
    }

    cancellation.check();
    const response = await (transport?.fetch ?? httpFetch ?? fetch)(url.toString(), fetchOptions);
    cancellation.check();
    const invalidations = decodeFarmCacheInvalidations(
      response.headers?.get?.(FARM_CACHE_INVALIDATION_HEADER),
    );
    if (transport) {
      for (const cache of localCaches!) {
        for (const key of invalidations) cache.invalidate(key);
      }
    } else {
      applyFarmCacheInvalidations(invalidations);
    }
    let data: unknown;
    try {
      data = await readAPIResponseData(response, method);
      cancellation.check();
    } catch (decodeError) {
      if (!(decodeError instanceof APIResponseDecodeError)) throw decodeError;
      if (response.ok) throw decodeError.cause;
      return { response, data: undefined, decodeError: decodeError.cause };
    }

    return { response, data };
  };

  const request = async (
    path: string,
    method: string,
    input: any = {},
    clientOptions?: ClientOptions<any, any>,
  ): Promise<APIResult<any, Error>> => {
    const maxRetries = resolveClientRetryCount(clientOptions?.retry?.count);
    if (typeof clientOptions?.retry?.delay !== "function") {
      resolveClientRetryDelay(clientOptions?.retry?.delay);
    }
    const cancellation = createClientCancellation(
      clientOptions?.signal,
      clientOptions?.timeoutMs ?? options.timeoutMs,
      transport?.signal,
    );
    const normalizeCallError = (error: unknown): Error => {
      if (!cancellation.signal?.aborted) return normalizeError(error);
      const normalized = new APIClientError(
        cancellation.timedOut ? "timeout" : "aborted",
        undefined,
        {
          status: 0,
          message: cancellation.timedOut ? "Client request timed out" : "Client request aborted",
        },
      );
      (normalized as Error & { cause?: unknown }).cause = cancellation.signal.reason;
      return normalized;
    };
    try {
      const methodUpper = method.toUpperCase() as StatusEvent["method"];
      const requestId = `${Date.now()}-${++requestCounter}`;
      const defaultHeaders = new Headers(transport?.headers);
      let requestContextError: Error | undefined;
      try {
        cancellation.check();
        const resolved = resolveClientHeaders(options.headers);
        const headers =
          resolved instanceof Headers ? resolved : await cancellation.run(() => resolved);
        cancellation.check();
        headers.forEach((value, name) => defaultHeaders.set(name, value));
      } catch (error) {
        requestContextError = normalizeCallError(error);
      }
      const cacheOptions = clientOptions?.cache
        ? {
            ...options.cacheDefaults,
            ...clientOptions.cache,
          }
        : undefined;
      const configuredCacheKey = clientOptions?.key ?? cacheOptions?.key;
      const cacheKey = normalizeFarmClientCacheKey(
        configuredCacheKey ?? buildCacheKey(methodUpper, path, input, baseURL, defaultHeaders),
      ) as CacheKey<any>;
      const now = Date.now();

      const emitStatus = (phase: StatusPhase, payload?: Partial<StatusEvent>) => {
        notifyClientObserver(
          clientOptions?.onStatus,
          [
            {
              phase,
              requestId,
              method: methodUpper,
              key: cacheKey,
              input,
              timestamp: Date.now(),
              ...payload,
            },
          ],
          "API client onStatus",
        );
      };

      const policy = cacheOptions?.policy ?? (cacheOptions ? "cache-first" : "network-only");
      const staleTime = cacheOptions?.staleTime ?? 0;
      const hasReliableDefaultCacheKey =
        methodUpper !== "QUERY" || !isFormData(input?.body) || configuredCacheKey !== undefined;
      const isCacheEnabled =
        Boolean(cacheOptions) &&
        (methodUpper === "GET" || methodUpper === "QUERY") &&
        hasReliableDefaultCacheKey;
      const needsCacheState =
        isCacheEnabled ||
        Boolean(clientOptions?.optimistic?.update?.length) ||
        Boolean(clientOptions?.invalidate);
      let requestCacheContext: string | undefined = undefined;
      if (needsCacheState && !requestContextError) {
        try {
          requestCacheContext = getRequestCacheContext(
            { headers: defaultHeaders, credentials: options.credentials },
            input,
            // Custom transports can inject an identity outside visible headers.
            // Never share their cached data with other client instances.
            httpFetch ? "client" : cacheOptions?.scope,
          );
        } catch (error) {
          requestContextError = normalizeError(error);
        }
      }

      let cacheState = sharedCacheState;
      let inflightState = sharedInflightState;
      let requestScopedState: ScopedRequestState | undefined;
      if (requestCacheContext !== undefined) {
        if (scopedRequestState && scopedRequestState.context !== requestCacheContext) {
          scopedRequestState.retired = true;
          if (scopedRequestState.inflight.size === 0) scopedRequestState.cache.dispose();
          scopedRequestState = undefined;
        }
        scopedRequestState ??= {
          context: requestCacheContext,
          cache: new FarmClientDataCache({ subscribeToInvalidation: !transport }),
          inflight: new Map(),
          retired: false,
        };
        requestScopedState = scopedRequestState;
        cacheState = requestScopedState.cache;
        localCaches?.add(cacheState);
        inflightState = requestScopedState.inflight;
      }
      const optimisticState = getOptimisticState(cacheState);

      const entry = getValidCacheEntry(cacheState, cacheKey, now);
      const isStale = entry ? isEntryStale(entry, now) : true;

      const applyOptimisticUpdates = () => {
        if (!clientOptions?.optimistic?.update?.length) return [] as OptimisticSnapshot[];

        const snapshots = new Map<string, OptimisticSnapshot>();
        for (const update of clientOptions.optimistic.update) {
          const [target, targetInput, updater] =
            update.length === 2
              ? [update[0], undefined, update[1]]
              : [update[0], update[1], update[2]];
          const requestedKey = resolveTargetKey(
            routeMeta,
            target,
            targetInput,
            baseURL,
            defaultHeaders,
            transport ? baseURL : undefined,
          );
          if (!requestedKey) continue;
          // One stack per entry, however the update names it.
          const targetKey = cacheState.resolveKey(requestedKey);

          const targetEntry = getValidCacheEntry(cacheState, targetKey, now);
          const currentEntry = cacheState.get(targetKey);
          let stack = optimisticState.get(targetKey);
          if (stack && !reconcileOptimisticInvalidation(cacheState, targetKey, stack)) {
            stack = undefined;
          }
          if (!stack) {
            stack = {
              entry: targetEntry ? { ...targetEntry } : undefined,
              layers: [],
              renderedEntry: currentEntry,
            };
            optimisticState.set(targetKey, stack);
          }

          let snapshot = snapshots.get(targetKey);
          if (!snapshot) {
            const previousEntry = stack.layers.length === 0 ? stack.entry : stack.renderedEntry;
            const layer: OptimisticLayer = {
              updaters: [],
              updatedAt: now,
              staleAt:
                targetEntry?.staleAt ??
                now + (cacheOptions?.staleTime ?? options.cacheDefaults?.staleTime ?? 0),
              gcAt:
                targetEntry?.gcAt ??
                getGcAt(now, cacheOptions?.gcTime ?? options.cacheDefaults?.gcTime),
            };
            stack.layers.push(layer);
            snapshot = {
              key: targetKey,
              stack,
              layer,
            };
            snapshots.set(targetKey, snapshot);
            snapshot.layer.updaters.push(updater);
            const nextEntry = applyOptimisticLayer(previousEntry, {
              ...snapshot.layer,
              updaters: [updater],
            });
            storeOptimisticEntry(cacheState, targetKey, stack, nextEntry);
            continue;
          }
          snapshot.layer.updaters.push(updater);
          const nextEntry = applyOptimisticLayer(stack.renderedEntry, {
            ...snapshot.layer,
            updaters: [updater],
          });
          storeOptimisticEntry(cacheState, targetKey, stack, nextEntry);
        }

        return Array.from(snapshots.values());
      };

      const rollbackOptimisticUpdates = (snapshots: OptimisticSnapshot[]) => {
        if (!clientOptions?.optimistic?.rollbackOnError) return;
        settleOptimisticUpdates(cacheState, optimisticState, snapshots, "rollback");
      };

      const invalidateUncommittedOptimisticUpdates = (snapshots: OptimisticSnapshot[]) => {
        if (clientOptions?.optimistic?.rollbackOnError) return;
        for (const key of settleOptimisticUpdates(
          cacheState,
          optimisticState,
          snapshots,
          "invalidate",
        )) {
          emitStatus("invalidated", { key });
        }
      };

      const executeNetwork = async (opts?: { isBackground?: boolean; callCallbacks?: boolean }) => {
        const release = cancellation.hold();
        let unsubscribeInvalidation: (() => void) | undefined;
        let readOwners: Map<string, object> | undefined;
        let readOwner: object | undefined;
        const resolvedCacheKey = cacheState.resolveKey(cacheKey);
        try {
          const dedupeMs = cacheOptions?.dedupeMs ?? 0;
          const inflight = inflightState.get(resolvedCacheKey);
          const allowDedupe =
            isCacheEnabled && dedupeMs > 0 && !cancellation.signal && !requestContextError;
          let joined = false;

          if (
            allowDedupe &&
            inflight &&
            !inflight.cancellable &&
            now - inflight.startedAt < dedupeMs
          ) {
            emitStatus("pending", { isBackground: opts?.isBackground, data: entry?.data });
            const result = await inflight.promise;

            if (result.error) {
              emitStatus("error", { error: result.error, isBackground: opts?.isBackground });
              notifyClientObserver(options.onError, [result.error]);
              if (opts?.callCallbacks !== false) {
                notifyClientObserver(clientOptions?.onError, [result.error], "API client onError");
              }
              return result;
            }

            // A stream has one reader, the call that started it. This call sends its own request.
            if (!isFarmAPIStream(result.data)) {
              emitStatus("success", { data: result.data, isBackground: opts?.isBackground });
              if (opts?.callCallbacks !== false) {
                notifyClientObserver(
                  clientOptions?.onSuccess,
                  [result.data],
                  "API client onSuccess",
                );
              }
              return result;
            }
            joined = true;
          }

          // Observe ordering, not wall-clock timestamps: invalidation can happen in the
          // same millisecond, or be cleared by another client's newer cache write.
          let invalidatedDuringRequest = false;
          if (isCacheEnabled) {
            // Transport deduplication is caller-local, but cache ownership must
            // span every caller writing to the same cache instance.
            readOwners = getCacheReadOwners(cacheState);
            readOwner = {};
            readOwners.set(resolvedCacheKey, readOwner);
            unsubscribeInvalidation = cacheState.subscribe(cacheKey, (event) => {
              if (event === "invalidate") invalidatedDuringRequest = true;
            });
          }
          if (!joined) {
            emitStatus(opts?.isBackground ? "revalidating" : "pending", {
              isBackground: opts?.isBackground,
            });
          }

          const promise = (async () => {
            const shouldRetryFailure = clientOptions?.retry?.shouldRetry ?? isFarmRetryableFailure;
            let attempt = 0;

            // eslint-disable-next-line no-constant-condition
            while (true) {
              if (options.onRequest || clientOptions?.onRequest) {
                const requestEvent: RequestEvent = {
                  requestId,
                  method: methodUpper,
                  key: cacheKey,
                  path,
                  input,
                  attempt,
                  timestamp: Date.now(),
                };
                notifyClientObserver(options.onRequest, [requestEvent]);
                notifyClientObserver(
                  clientOptions?.onRequest,
                  [requestEvent],
                  "API client onRequest",
                );
              }

              try {
                if (requestContextError) throw requestContextError;
                const { response, data, decodeError } = await cancellation
                  .run(() =>
                    fetchClient(
                      path,
                      {
                        ...input,
                        method: methodUpper,
                      },
                      defaultHeaders,
                      cancellation,
                    ),
                  )
                  .finally(() => dropFarmPagesFetchedBefore(methodUpper));

                const error = response.ok ? null : createResponseError(response, data, decodeError);

                const responseEvent: ResponseEvent<any, Error> = {
                  requestId,
                  method: methodUpper,
                  key: cacheKey,
                  path,
                  input,
                  attempt,
                  timestamp: Date.now(),
                  response,
                  data: response.ok ? data : undefined,
                  error: error ?? undefined,
                  ok: response.ok,
                  status: response.status,
                };

                notifyClientObserver(options.onResponse, [
                  response.ok ? data : undefined,
                  error,
                  responseEvent,
                ]);
                notifyResponseObserver(
                  clientOptions?.onResponse,
                  response.ok ? data : undefined,
                  error,
                  responseEvent,
                );

                if (!error) {
                  return { data, error: null, key: cacheKey } as APIResult<any, Error>;
                }

                if (
                  attempt >= maxRetries ||
                  !shouldRetryFailure({
                    attempt,
                    method: methodUpper,
                    status: response.status,
                    error,
                  })
                ) {
                  return { data: undefined, error, key: cacheKey } as APIResult<any, Error>;
                }
              } catch (err: any) {
                const error = normalizeCallError(err);
                const responseEvent: ResponseEvent<any, Error> = {
                  requestId,
                  method: methodUpper,
                  key: cacheKey,
                  path,
                  input,
                  attempt,
                  timestamp: Date.now(),
                  error,
                  ok: false,
                };

                notifyClientObserver(options.onResponse, [undefined, error, responseEvent]);
                notifyResponseObserver(clientOptions?.onResponse, undefined, error, responseEvent);

                if (
                  attempt >= maxRetries ||
                  requestContextError ||
                  cancellation.signal?.aborted ||
                  !shouldRetryFailure({ attempt, method: methodUpper, error })
                ) {
                  return { data: undefined, error, key: cacheKey } as APIResult<any, Error>;
                }
              }

              attempt += 1;
              const delay = resolveClientRetryDelay(
                typeof clientOptions?.retry?.delay === "function"
                  ? clientOptions.retry.delay(attempt)
                  : clientOptions?.retry?.delay,
              );

              if (delay > 0) {
                try {
                  await cancellation.delay(delay);
                } catch (error) {
                  return { data: undefined, error: normalizeCallError(error), key: cacheKey };
                }
              }
            }
          })();

          const inflightEntry = {
            promise,
            startedAt: now,
            cancellable: !!cancellation.signal || !!requestContextError,
          };
          inflightState.set(resolvedCacheKey, inflightEntry);

          try {
            const result = await promise;

            if (
              inflightState.get(resolvedCacheKey) === inflightEntry &&
              readOwners?.get(resolvedCacheKey) === readOwner &&
              !invalidatedDuringRequest &&
              !result.error &&
              isCacheEnabled &&
              !isFarmAPIStream(result.data)
            ) {
              const updatedAt = Date.now();
              const cached: CacheEntry = {
                data: result.data,
                updatedAt,
                staleAt: updatedAt + staleTime,
                gcAt: getGcAt(updatedAt, cacheOptions?.gcTime),
                invalidatedAt: undefined,
                persist: cacheOptions?.persist === true ? true : undefined,
                [API_CACHE_REFETCH]: createCacheRefetch(
                  request,
                  path,
                  method,
                  input,
                  cacheKey,
                  cacheOptions!,
                  clientOptions,
                  options.onError,
                ),
              };
              cacheState.set(cacheKey, cached);
            }

            if (result.error) {
              emitStatus("error", { error: result.error, isBackground: opts?.isBackground });
              notifyClientObserver(options.onError, [result.error]);
              if (opts?.callCallbacks !== false) {
                notifyClientObserver(clientOptions?.onError, [result.error], "API client onError");
              }
            } else {
              emitStatus("success", { data: result.data, isBackground: opts?.isBackground });
              if (opts?.callCallbacks !== false) {
                notifyClientObserver(
                  clientOptions?.onSuccess,
                  [result.data],
                  "API client onSuccess",
                );
              }
            }

            return result;
          } finally {
            if (inflightState.get(resolvedCacheKey) === inflightEntry) {
              inflightState.delete(resolvedCacheKey);
            }
            if (requestContextError && requestScopedState) {
              requestScopedState.retired = true;
              if (scopedRequestState === requestScopedState) scopedRequestState = undefined;
            }
            if (requestScopedState?.retired && requestScopedState.inflight.size === 0) {
              requestScopedState.cache.dispose();
            }
          }
        } finally {
          if (readOwner && readOwners?.get(resolvedCacheKey) === readOwner) {
            readOwners.delete(resolvedCacheKey);
          }
          unsubscribeInvalidation?.();
          release();
        }
      };

      const invalidateTargets = async () => {
        if (!clientOptions?.invalidate) return;

        const invalidateOptions = Array.isArray(clientOptions.invalidate)
          ? { targets: clientOptions.invalidate, refetch: false }
          : {
              targets: clientOptions.invalidate.targets,
              refetch: clientOptions.invalidate.refetch ?? false,
            };

        const refetches = new Set<() => void>();
        for (const target of invalidateOptions.targets) {
          const targetKey = resolveTargetKey(
            routeMeta,
            target,
            undefined,
            baseURL,
            defaultHeaders,
            transport ? baseURL : undefined,
          );
          if (!targetKey) continue;

          const existing = cacheState.get(targetKey);
          const invalidatedAt = Date.now();
          // The first read may still be in flight with no stored entry yet.
          // Notify its invalidation listener before it can cache an old result.
          cacheState.invalidate(targetKey, invalidatedAt);
          if (existing) {
            const stack = optimisticState.get(cacheState.resolveKey(targetKey));
            if (stack?.renderedEntry === existing) {
              stack.invalidatedAt = invalidatedAt;
              stack.renderedEntry = cacheState.get(targetKey);
            }
          }

          // Server queries, other callers and other tabs keep this key in caches of their own. On
          // the server, a call and what it invalidates belong to one request.
          if (!transport && typeof window !== "undefined") {
            notifyFarmCacheInvalidation(targetKey, "local", cacheState);
          }

          emitStatus("invalidated", { key: targetKey });

          const refetch = (existing as CacheEntry | undefined)?.[API_CACHE_REFETCH];
          if (invalidateOptions.refetch && refetch) {
            refetches.add(refetch);
          }
        }
        // Invalidate every alias before starting work; never replay this mutation.
        for (const refetch of refetches) refetch();
      };

      const optimisticSnapshots = requestContextError ? [] : applyOptimisticUpdates();

      if (isCacheEnabled && !requestContextError && !cancellation.signal?.aborted) {
        if (entry && !isStale && policy !== "network-only") {
          emitStatus("success", { data: entry.data });
          notifyClientObserver(clientOptions?.onSuccess, [entry.data], "API client onSuccess");
          notifyClientObserver(
            clientOptions?.onSettled,
            [entry.data, null],
            "API client onSettled",
          );
          return { data: entry.data, error: null, key: cacheKey };
        }

        if (entry && isStale && policy === "stale-while-revalidate") {
          emitStatus("success", { data: entry.data });
          notifyClientObserver(clientOptions?.onSuccess, [entry.data], "API client onSuccess");
          notifyClientObserver(
            clientOptions?.onSettled,
            [entry.data, null],
            "API client onSettled",
          );

          void executeNetwork({ isBackground: true, callCallbacks: false });
          return { data: entry.data, error: null, key: cacheKey };
        }
      }

      const result = await executeNetwork();
      if (result.error) {
        if (cancellation.signal?.aborted) {
          settleOptimisticUpdates(cacheState, optimisticState, optimisticSnapshots, "rollback");
        } else {
          rollbackOptimisticUpdates(optimisticSnapshots);
          invalidateUncommittedOptimisticUpdates(optimisticSnapshots);
        }
      } else {
        settleOptimisticUpdates(cacheState, optimisticState, optimisticSnapshots, "commit");
        await invalidateTargets();
      }
      notifyClientObserver(
        clientOptions?.onSettled,
        [result.data, result.error],
        "API client onSettled",
      );
      return result;
    } finally {
      cancellation.dispose();
    }
  };

  // Return nested proxy (starts with empty path, user adds to it)
  const client = createNestedProxy(
    [],
    request,
    routeMeta,
    baseURL,
    isSameOriginAPIBaseURL(baseURL),
    rootAliases,
    options.routes ? new ClientRouteManifest(options.routes) : undefined,
  ) as APIClient<TRouter, TIntegrations>;
  return { client, request };
}

async function readAPIResponseData(response: Response, method: string): Promise<unknown> {
  if (
    method === "HEAD" ||
    response.status === 204 ||
    response.status === 205 ||
    response.status === 304
  ) {
    return undefined;
  }

  // Keep lightweight fetch-compatible adapters working when they expose the
  // traditional json() contract without a complete Web Response implementation.
  if (!response.headers?.get && typeof response.json === "function") {
    return readResponseJSON(response);
  }

  if (response.body === null) return undefined;

  if (isJSONStreamResponse(response)) {
    return readJSONStream(response);
  }

  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (typeof response.arrayBuffer === "function") {
    const data = await response.arrayBuffer();
    if (data.byteLength === 0) return undefined;

    if (!contentType || contentType === "application/json" || contentType.endsWith("+json")) {
      return parseResponseJSON(new TextDecoder().decode(data));
    }

    if (
      contentType.startsWith("text/") ||
      contentType === "application/xml" ||
      contentType === "application/xhtml+xml" ||
      contentType === "application/graphql"
    ) {
      return new TextDecoder().decode(data);
    }

    return data;
  }

  if (
    (!contentType || contentType === "application/json" || contentType.endsWith("+json")) &&
    typeof response.json === "function"
  ) {
    return readResponseJSON(response);
  }

  if (
    (contentType?.startsWith("text/") ||
      contentType === "application/xml" ||
      contentType === "application/xhtml+xml" ||
      contentType === "application/graphql") &&
    typeof response.text === "function"
  ) {
    return response.text();
  }

  // Some fetch-compatible adapters expose headers but still only implement
  // the traditional json() reader.
  if (typeof response.json === "function") {
    return readResponseJSON(response);
  }

  return undefined;
}

class APIResponseDecodeError extends Error {
  readonly cause: unknown;

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "Failed to decode JSON response");
    this.name = "APIResponseDecodeError";
    this.cause = cause;
  }
}

function parseResponseJSON(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new APIResponseDecodeError(error);
  }
}

async function readResponseJSON(response: Pick<Response, "json">): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new APIResponseDecodeError(error);
    throw error;
  }
}

/**
 * Create a nested proxy that builds up the path
 *
 * Flow:
 * 1. api.hello       -> Proxy(['hello'])
 * 2. api.hello.get   -> Proxy(['hello', 'get'])
 * 3. api.hello.get({ query: {...} })
 *    -> fetch('/api/hello', { method: 'GET', ... })
 *
 * For routes with single method:
 * 1. api.hello       -> Proxy(['hello'])
 * 2. api.hello({ query: {...} })
 *    -> fetch('/api/hello', ...)
 */
function createNestedProxy(
  path: string[],
  client: any,
  routeMeta: WeakMap<AnyRouteRef, RouteMeta>,
  baseURL: string,
  sameOrigin: boolean,
  rootAliases?: Record<string, unknown>,
  manifest?: ClientRouteManifest,
  bound: BoundRouteParams = {},
): any {
  const target = () => {};
  const proxy = new Proxy(target, {
    // When accessing a property (api.hello)
    get(_target, prop: string | symbol) {
      // Promise resolution probes arbitrary values for a callable `then`.
      // Route proxies are not promises; literal /then routes remain available
      // through the leading-slash alias.
      if (prop === "then") return undefined;
      if (prop === "$params") {
        return (params: unknown) => {
          if (!manifest)
            throw new TypeError(
              "$params requires createAPIClient({ routes: apiRoutes }) from the generated API manifest.",
            );
          const scope = manifest.bind(buildProxyRoutePath(path), params);
          return createNestedProxy(
            [...path, scope.segment],
            client,
            routeMeta,
            baseURL,
            sameOrigin,
            rootAliases,
            manifest,
            Object.freeze({ ...bound, ...scope.params }),
          );
        };
      }
      if (prop === FARM_API_ROUTE_REF_SYMBOL) {
        return path.length > 0;
      }
      if (prop === FARM_API_ROUTE_META_SYMBOL) {
        let metadata;
        try {
          metadata = resolveRouteMeta({ path, baseURL, manifest, bound });
        } catch {
          return null;
        } // An unbound/overloaded route has no single URL yet.
        const requestURL = resolveFarmAPIRequestURL(metadata.routePath, baseURL);
        return Object.freeze({
          path: `${requestURL.pathname}${requestURL.search}${requestURL.hash}`,
          method: metadata.method,
          baseURL: requestURL.origin,
          sameOrigin,
        });
      }

      if (
        path.length === 0 &&
        typeof prop === "string" &&
        rootAliases &&
        Object.prototype.hasOwnProperty.call(rootAliases, prop)
      ) {
        return rootAliases[prop];
      }

      if (typeof prop !== "string") {
        return Reflect.get(_target, prop);
      }

      // Add prop to path and return new proxy
      return createNestedProxy(
        [...path, prop],
        client,
        routeMeta,
        baseURL,
        sameOrigin,
        rootAliases,
        manifest,
        bound,
      );
    },

    // When calling as a function
    apply(_target, _thisArg, args) {
      // Check if the last part is an HTTP method
      const lastPart = path[path.length - 1];
      const httpMethods = ["get", "head", "query", "post", "put", "delete", "patch", "options"];

      if (httpMethods.includes(lastPart)) {
        // Method is explicitly called: api.users.get() or api['auth/login'].post()
        // Remove the method from path and use it as the HTTP method
        const routePath = buildProxyRoutePath(path.slice(0, -1));
        const method = lastPart.toUpperCase();

        // Extract options from arguments
        const [options, clientOptions] = args;

        // Call fetch client with explicit method
        const resolved = manifest ? manifest.resolve(routePath, method, bound, options) : routePath;
        if (!manifest && options?.params)
          throw new TypeError("Dynamic params require the generated routes manifest.");
        return client(resolved, method, options, clientOptions);
      } else {
        // Direct call without method: api.hello()
        // Use the full path and let the server determine the method (usually GET)
        const routePath = buildProxyRoutePath(path);

        // Extract options from arguments
        const [options, clientOptions] = args;

        // Call fetch client (default method will be GET)
        const method = options?.method || "GET";
        const resolved = manifest ? manifest.resolve(routePath, method, bound, options) : routePath;
        return client(resolved, method, options, clientOptions);
      }
    },
  });

  routeMeta.set(proxy, { path: [...path], baseURL, manifest, bound });
  return proxy;
}

function buildProxyRoutePath(path: string[]): string {
  return "/api/" + path.join("/").replace(/^\/+/, "");
}

export function isAPIRouteRef(value: unknown): value is CallableRouteRef {
  return (
    typeof value === "function" &&
    (value as { [FARM_API_ROUTE_REF_SYMBOL]?: unknown })[FARM_API_ROUTE_REF_SYMBOL] === true
  );
}

export function getAPIRouteRefMetadata(value: unknown): APIRouteRefMetadata | null {
  if (!isAPIRouteRef(value)) return null;
  const metadata = (value as { [FARM_API_ROUTE_META_SYMBOL]?: unknown })[
    FARM_API_ROUTE_META_SYMBOL
  ];
  if (!metadata || typeof metadata !== "object") return null;

  const candidate = metadata as Partial<APIRouteRefMetadata>;
  if (
    typeof candidate.path !== "string" ||
    typeof candidate.method !== "string" ||
    typeof candidate.baseURL !== "string" ||
    typeof candidate.sameOrigin !== "boolean"
  ) {
    return null;
  }

  return {
    path: candidate.path,
    method: candidate.method,
    baseURL: candidate.baseURL,
    sameOrigin: candidate.sameOrigin,
  };
}

/**
 * Server-side API client that calls endpoints directly as functions
 * No HTTP overhead for app endpoints, and registered integration routes can be exposed at
 * api.integrations.* where Farm can dispatch them directly to the integration handler.
 *
 * @example
 * ```typescript
 * import { createServerAPIClient } from 'farm/client';
 * import type { AppIntegrations } from '@/lib/integrations';
 *
 * export const api = createServerAPIClient<{}, AppIntegrations>({});
 *
 * const result = await api.integrations.billing.status();
 * ```
 */
export function createServerAPIClient<TEndpoints extends Record<string, any>>(
  endpoints: TEndpoints,
): TEndpoints;
export function createServerAPIClient<TEndpoints extends Record<string, any>>(
  endpoints: TEndpoints,
  options: ServerAPIClientWithoutIntegrationsOptions,
): TEndpoints;
export function createServerAPIClient<
  TEndpoints extends Record<string, any>,
  TIntegrations extends Record<string, any> = {},
>(
  endpoints: TEndpoints,
  options?: ServerAPIClientOptions,
): ServerAPIClient<TEndpoints, TIntegrations>;
export function createServerAPIClient<
  TEndpoints extends Record<string, any>,
  TIntegrations extends Record<string, any> = {},
>(
  endpoints: TEndpoints,
  options: ServerAPIClientOptions | ServerAPIClientWithoutIntegrationsOptions = {},
): TEndpoints | ServerAPIClient<TEndpoints, TIntegrations> {
  if (
    options.integrations === false ||
    Object.prototype.hasOwnProperty.call(endpoints, "integrations")
  ) {
    return endpoints;
  }

  Object.defineProperty(endpoints, "integrations", {
    get() {
      return integrationsServer<TIntegrations>(
        typeof options.integrations === "object" ? options.integrations : {},
      );
    },
    enumerable: false,
    configurable: true,
  });

  return endpoints as ServerAPIClient<TEndpoints, TIntegrations>;
}

const API_CACHE_REFETCH = Symbol.for("farm.api.cache-refetch");
type CacheEntry = FarmClientCacheEntry<any> & {
  [API_CACHE_REFETCH]?: () => void;
};

// Keep the read recipe on its cache entry, so deletion/GC also releases it.
// This separate closure must not retain the original request's entry or signal.
function createCacheRefetch(
  request: APICall,
  path: string,
  method: string,
  input: unknown,
  key: string,
  cache: CacheOptions,
  options: ClientOptions<any, any> | undefined,
  onError: APIClientOptions["onError"],
): () => void {
  const readOptions: ClientOptions<any, any> = {
    cache: { ...cache, key, policy: "network-only", dedupeMs: 0 },
    retry: options?.retry,
    timeoutMs: options?.timeoutMs,
  };
  return () => {
    // A new call resolves current defaults and owns a fresh deadline. Do not
    // retain prior signals, mutation options, or per-call completion callbacks.
    void request(path, method, input, readOptions).catch((error) => {
      notifyClientObserver(onError, [normalizeError(error)]);
    });
  };
}

type InflightEntry = {
  cancellable?: boolean;
  promise: Promise<APIResult<any, Error>>;
  startedAt: number;
};

type ScopedRequestState = {
  context: string;
  cache: FarmClientDataCache;
  inflight: Map<string, InflightEntry>;
  retired: boolean;
};

type RouteMeta = {
  path: string[];
  baseURL: string;
  manifest?: ClientRouteManifest;
  bound?: BoundRouteParams;
};

type OptimisticSnapshot = {
  key: string;
  stack: OptimisticStack;
  layer: OptimisticLayer;
};

type OptimisticStack = {
  entry?: CacheEntry;
  layers: OptimisticLayer[];
  renderedEntry?: CacheEntry;
  invalidatedAt?: number;
};

type OptimisticLayer = {
  updaters: Array<(prev: any) => any>;
  updatedAt: number;
  staleAt: number;
  gcAt?: number;
  committed?: boolean;
};

const optimisticStates = new WeakMap<FarmClientDataCache, Map<string, OptimisticStack>>();
const cacheReadOwners = new WeakMap<FarmClientDataCache, Map<string, object>>();

function getCacheReadOwners(cache: FarmClientDataCache): Map<string, object> {
  let owners = cacheReadOwners.get(cache);
  if (!owners) {
    owners = new Map();
    cacheReadOwners.set(cache, owners);
  }
  return owners;
}

function getOptimisticState(cache: FarmClientDataCache): Map<string, OptimisticStack> {
  let state = optimisticStates.get(cache);
  if (!state) {
    state = new Map();
    optimisticStates.set(cache, state);
  }
  return state;
}

function applyOptimisticLayer(entry: CacheEntry | undefined, layer: OptimisticLayer): CacheEntry {
  let data = entry?.data;
  for (const updater of layer.updaters) data = updater(data);

  return {
    data,
    updatedAt: layer.updatedAt,
    staleAt: entry?.staleAt ?? layer.staleAt,
    gcAt: entry?.gcAt ?? layer.gcAt,
    invalidatedAt: entry?.invalidatedAt,
    [API_CACHE_REFETCH]: entry?.[API_CACHE_REFETCH],
  };
}

function storeOptimisticEntry(
  cacheState: FarmClientDataCache,
  key: string,
  stack: OptimisticStack,
  entry: CacheEntry | undefined,
): void {
  if (!entry) {
    cacheState.delete(key);
    stack.renderedEntry = undefined;
    return;
  }

  cacheState.set(key, entry);
  if (stack.invalidatedAt !== undefined) {
    cacheState.invalidate(key, stack.invalidatedAt);
  }
  stack.renderedEntry = cacheState.get(key);
}

function reconcileOptimisticInvalidation(
  cacheState: FarmClientDataCache,
  key: string,
  stack: OptimisticStack,
): boolean {
  const current = cacheState.get(key);
  const rendered = stack.renderedEntry;
  if (current === rendered) return true;
  if (
    !current ||
    !rendered ||
    current.data !== rendered.data ||
    current.updatedAt !== rendered.updatedAt ||
    current.gcAt !== rendered.gcAt ||
    current.status !== rendered.status ||
    current.error !== rendered.error ||
    current.fetching !== rendered.fetching ||
    current.staleAt !== 0 ||
    current.invalidatedAt === undefined
  ) {
    return false;
  }

  stack.invalidatedAt = current.invalidatedAt;
  stack.renderedEntry = current;
  return true;
}

function renderOptimisticStack(
  cacheState: FarmClientDataCache,
  key: string,
  stack: OptimisticStack,
): void {
  let entry = stack.entry ? { ...stack.entry } : undefined;
  for (const layer of stack.layers) entry = applyOptimisticLayer(entry, layer);
  storeOptimisticEntry(cacheState, key, stack, entry);
}

function settleOptimisticUpdates(
  cacheState: FarmClientDataCache,
  optimisticState: Map<string, OptimisticStack>,
  snapshots: OptimisticSnapshot[],
  outcome: "commit" | "rollback" | "invalidate",
): string[] {
  const settledKeys: string[] = [];
  for (const snapshot of snapshots) {
    const stack = optimisticState.get(snapshot.key);
    if (stack !== snapshot.stack) continue;
    if (!reconcileOptimisticInvalidation(cacheState, snapshot.key, stack)) {
      optimisticState.delete(snapshot.key);
      continue;
    }

    if (outcome === "rollback") {
      stack.layers = stack.layers.filter((layer) => layer !== snapshot.layer);
    } else {
      snapshot.layer.committed = true;
      if (outcome === "invalidate") stack.invalidatedAt = Date.now();
    }

    while (stack.layers[0]?.committed) {
      stack.entry = applyOptimisticLayer(stack.entry, stack.layers.shift()!);
    }

    renderOptimisticStack(cacheState, snapshot.key, stack);
    if (stack.layers.length === 0) optimisticState.delete(snapshot.key);
    settledKeys.push(snapshot.key);
  }
  return settledKeys;
}

/**
 * @internal Apply key-targeted optimistic updates to the shared client cache
 * for a server-function mutation. Route-reference update tuples need an API
 * caller's route metadata and are skipped here; use structured cache keys.
 */
export function applyServerFnOptimisticUpdates(
  updates: readonly OptimisticUpdate[],
  now = Date.now(),
): OptimisticSnapshot[] {
  const cacheState = getFarmClientDataCache();
  const optimisticState = getOptimisticState(cacheState);
  const snapshots = new Map<string, OptimisticSnapshot>();

  for (const update of updates) {
    if (update.length !== 2) continue;
    const [target, updater] = update;
    if (typeof updater !== "function") continue;
    const targetKey =
      typeof target === "string" || Array.isArray(target)
        ? cacheState.resolveKey(normalizeFarmClientCacheKey(target as FarmClientCacheKey))
        : null;
    if (!targetKey) continue;

    const targetEntry = getValidCacheEntry(cacheState, targetKey, now);
    const currentEntry = cacheState.get(targetKey);
    let stack = optimisticState.get(targetKey);
    if (stack && !reconcileOptimisticInvalidation(cacheState, targetKey, stack)) {
      stack = undefined;
    }
    if (!stack) {
      stack = {
        entry: targetEntry ? { ...targetEntry } : undefined,
        layers: [],
        renderedEntry: currentEntry,
      };
      optimisticState.set(targetKey, stack);
    }

    let snapshot = snapshots.get(targetKey);
    if (!snapshot) {
      const previousEntry = stack.layers.length === 0 ? stack.entry : stack.renderedEntry;
      const layer: OptimisticLayer = {
        updaters: [],
        updatedAt: now,
        // A server function has no cache policy of its own; preserve the
        // target read's freshness metadata when it exists.
        staleAt: targetEntry?.staleAt ?? now,
        gcAt: targetEntry?.gcAt,
      };
      stack.layers.push(layer);
      snapshot = { key: targetKey, stack, layer };
      snapshots.set(targetKey, snapshot);
      snapshot.layer.updaters.push(updater);
      const nextEntry = applyOptimisticLayer(previousEntry, {
        ...snapshot.layer,
        updaters: [updater],
      });
      storeOptimisticEntry(cacheState, targetKey, stack, nextEntry);
      continue;
    }
    snapshot.layer.updaters.push(updater);
    const nextEntry = applyOptimisticLayer(stack.renderedEntry, {
      ...snapshot.layer,
      updaters: [updater],
    });
    storeOptimisticEntry(cacheState, targetKey, stack, nextEntry);
  }

  return Array.from(snapshots.values());
}

/**
 * @internal Settle a server-function mutation's optimistic snapshots with the
 * API client's semantics: commit on success, rollback on failure with
 * `rollbackOnError`, and mark-stale on failure without it.
 */
export function settleServerFnOptimisticUpdates(
  snapshots: OptimisticSnapshot[],
  outcome: "commit" | "rollback" | "invalidate",
): void {
  if (snapshots.length === 0) return;
  const cacheState = getFarmClientDataCache();
  settleOptimisticUpdates(cacheState, getOptimisticState(cacheState), snapshots, outcome);
}

/**
 * @internal Resolve a server-function mutation's invalidate targets to cache
 * keys. Route-reference and path targets need an API caller's identity and are
 * skipped; use structured cache keys. Keys are applied through the shared
 * invalidation bus, matching server-declared `invalidates`.
 */
export function resolveServerFnInvalidateTargets(invalidate: InvalidateOptions): string[] {
  const targets = Array.isArray(invalidate) ? invalidate : invalidate.targets;
  const keys: string[] = [];
  for (const target of targets) {
    if (typeof target === "string" || Array.isArray(target)) {
      if (Array.isArray(target) && typeof target[0] === "function") continue;
      keys.push(normalizeFarmClientCacheKey(target as FarmClientCacheKey));
    } else if (target && typeof target === "object" && "key" in target) {
      keys.push(normalizeFarmClientCacheKey(target.key));
    }
  }
  return keys;
}

function buildCacheKey(
  method: string,
  path: string,
  input: any,
  baseURL: string,
  defaultHeaders?: HeadersInit,
): string {
  const keyInput =
    input && typeof input === "object"
      ? {
          query: input.query,
          body: input.body,
          ...(method === "QUERY"
            ? {
                contentType:
                  getHeader(input.headers, "content-type") ??
                  getHeader(defaultHeaders, "content-type") ??
                  "application/json",
                contentEncoding:
                  getHeader(input.headers, "content-encoding") ??
                  getHeader(defaultHeaders, "content-encoding"),
              }
            : {}),
        }
      : input;
  const url = resolveFarmAPIRequestURL(path, baseURL);
  return `${method}:${url.origin}${url.pathname}:${stableStringify(keyInput ?? {})}`;
}

function isSameOriginAPIBaseURL(baseURL: string): boolean {
  // React Native has a `window` but no `location`.
  if (typeof window === "undefined" || !window.location) return baseURL.startsWith("/");
  return resolveFarmAPIRequestURL("/api", baseURL).origin === window.location.origin;
}

function stableStringify(value: any): string {
  if (value === null || value === undefined) return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return `bigint:${value.toString()}`;
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  if (value instanceof URLSearchParams) {
    return `urlsearchparams:${stableStringify(Array.from(value.entries()))}`;
  }

  const keys = Object.keys(value).sort();
  const entries = keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
  return `{${entries.join(",")}}`;
}

function getHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;

  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }

  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
  return entry?.[1] === undefined ? undefined : String(entry[1]);
}

function getRequestCacheContext(
  options: { headers?: HeadersInit; credentials?: RequestCredentials },
  input: unknown,
  scope: CacheScope | undefined,
): string | undefined {
  const credentials = options.credentials ?? "same-origin";
  const headers = new Headers(options.headers);
  const requestHeaders =
    input && typeof input === "object" && "headers" in input ? input.headers : undefined;

  if (requestHeaders) {
    new Headers(requestHeaders as HeadersInit).forEach((value, key) => headers.set(key, value));
  }

  const carriesBrowserIdentity = credentials !== "omit" || [...headers].length > 0;
  if (scope !== "client" && !carriesBrowserIdentity) return undefined;

  return stableStringify({
    credentials,
    headers: [...headers].sort(([left], [right]) => left.localeCompare(right)),
  });
}

function getGcAt(now: number, gcTime?: number): number | undefined {
  if (gcTime === undefined) return undefined;
  if (!Number.isFinite(gcTime) || gcTime <= 0) return now;
  return now + gcTime;
}

function getValidCacheEntry(
  cacheState: FarmClientDataCache,
  key: string,
  now: number,
): CacheEntry | undefined {
  const entry = cacheState.get(key);
  if (!entry) return undefined;

  if (entry.gcAt !== undefined && now >= entry.gcAt) {
    cacheState.delete(key);
    return undefined;
  }

  return entry;
}

function isEntryStale(entry: CacheEntry, now: number): boolean {
  if (entry.invalidatedAt !== undefined) return true;
  return now >= entry.staleAt;
}

function resolveTargetKey(
  routeMeta: WeakMap<AnyRouteRef, RouteMeta>,
  target: InvalidateTarget | AnyRouteRef,
  input?: unknown,
  baseURL = "http://localhost:3000",
  defaultHeaders?: HeadersInit,
  localBaseURL?: string,
): string | null {
  if (!target) return null;

  if (typeof target === "string") return target;

  if (typeof target === "function") {
    const meta = routeMeta.get(target);
    if (!meta) return null;

    const { method, routePath } = resolveRouteMeta(meta, input);
    return buildCacheKey(
      method,
      routePath,
      input ?? {},
      localBaseURL ?? meta.baseURL,
      defaultHeaders,
    );
  }

  if (Array.isArray(target)) {
    const [route, routeInput] = target;
    if (typeof route === "function") {
      return resolveTargetKey(routeMeta, route, routeInput, baseURL, defaultHeaders, localBaseURL);
    }
    return normalizeFarmClientCacheKey(target);
  }

  if ("key" in target) return normalizeFarmClientCacheKey(target.key);

  if ("path" in target) {
    const method = target.method ?? "GET";
    return buildCacheKey(method, target.path, target.input ?? {}, baseURL, defaultHeaders);
  }

  return null;
}

function resolveRouteMeta(meta: RouteMeta, input?: any): { routePath: string; method: string } {
  const httpMethods = ["get", "head", "query", "post", "put", "delete", "patch", "options"];
  const lastPart = meta.path[meta.path.length - 1];
  if (lastPart && httpMethods.includes(lastPart)) {
    return {
      routePath: meta.manifest
        ? meta.manifest.resolve(
            buildProxyRoutePath(meta.path.slice(0, -1)),
            lastPart.toUpperCase(),
            meta.bound ?? {},
            input,
          )
        : buildProxyRoutePath(meta.path.slice(0, -1)),
      method: lastPart.toUpperCase(),
    };
  }

  return {
    routePath: meta.manifest
      ? meta.manifest.resolve(buildProxyRoutePath(meta.path), "GET", meta.bound ?? {}, input)
      : buildProxyRoutePath(meta.path),
    method: "GET",
  };
}

function normalizeError(error: unknown): Error {
  if (error instanceof APIClientError) return error;

  const normalized = new APIClientError("network_error", undefined, {
    status: 0,
    message:
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "Network request failed",
  });
  (normalized as Error & { cause?: unknown }).cause = error;
  return normalized;
}

function notifyResponseObserver(
  observer: ClientOptions<any, any>["onResponse"],
  data: unknown,
  error: unknown,
  event: ResponseEvent<any, any>,
): void {
  notifyClientObserver(observer, [data, error, event], "API client onResponse");
}

function isFormData(value: unknown): value is FormData {
  return (
    typeof value === "object" &&
    value !== null &&
    ((typeof FormData !== "undefined" && value instanceof FormData) ||
      (Object.prototype.toString.call(value) === "[object FormData]" &&
        typeof (value as { entries?: unknown }).entries === "function"))
  );
}

function appendAPIQuery(searchParams: URLSearchParams, query: unknown): void {
  if (query instanceof URLSearchParams) {
    const keys = new Set(query.keys());
    for (const key of keys) searchParams.delete(key);
    query.forEach((value, key) => searchParams.append(key, value));
    return;
  }
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("API query input must be an object or URLSearchParams.");
  }

  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    searchParams.delete(key);
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      if (item === undefined || item === null) continue;
      if (!isAPIQueryPrimitive(item)) {
        throw new TypeError(
          `API query parameter "${key}" must be a string, number, boolean, bigint, or an array of those values.`,
        );
      }
      searchParams.append(key, String(item));
    }
  }
}

function isAPIQueryPrimitive(value: unknown): value is APIQueryPrimitive {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  );
}

function createResponseError(response: Response, data: any, cause?: unknown): Error {
  const expected = readEndpointErrorEnvelope(data);
  if (expected) {
    return new APIClientError(expected.code, expected.data, {
      status: response.status,
      message: expected.message,
      response,
    });
  }

  const error = new APIClientError("http_error", data, {
    status: response.status,
    // HTTP/2 and HTTP/3 have no status text, and a handler's own `Response` leaves it empty.
    message: response.statusText
      ? `HTTP ${response.status}: ${response.statusText}`
      : `HTTP ${response.status}`,
    response,
  });
  if (cause !== undefined) (error as Error & { cause?: unknown }).cause = cause;
  return error;
}

function readEndpointErrorEnvelope(data: unknown): {
  code: string;
  message: string;
  data: unknown;
} | null {
  if (!data || typeof data !== "object") return null;
  const error = (data as { error?: unknown }).error;
  if (!error || typeof error !== "object") return null;

  const code = (error as { code?: unknown }).code;
  const message = (error as { message?: unknown }).message;
  if (typeof code !== "string" || typeof message !== "string") return null;

  return {
    code,
    message,
    data: (error as { data?: unknown }).data,
  };
}
