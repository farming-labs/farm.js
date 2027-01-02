"use client";

import { createFarmCacheKey } from "./cache-key";
import {
  createStoredServerQueryCall,
  getFarmClientDataCache,
  trackFarmClientCacheInvalidations,
} from "./client-cache";
import type { ServerQuery } from "./server-query";
import {
  FARM_SERVER_QUERY_CLIENT_STATE,
  beginFarmServerQueryAction,
  type FarmServerQueryActionInvocation,
} from "./server-query-call";
import { isFarmServerQueryResult, type FarmServerQueryResult } from "./server-query-protocol";

export { beginFarmServerQueryAction, type FarmServerQueryActionInvocation };

export type ServerQueryFetchOptions = {
  /** Used only when a non-Farm transport returns plain data. Farm transports use the declaration. */
  staleTime?: number | false;
  /** Return stale data immediately while refreshing it in the background. Default true. */
  swr?: boolean;
  /** Always wait for a new result. */
  force?: boolean;
};

type ActiveServerQueryInvocation = {
  provisionalKey: string;
  owner: object;
};

type ServerQueryOwner = {
  invalidations: ReturnType<typeof trackFarmClientCacheInvalidations>;
  supersededKeys: Set<string>;
};

type ServerQueryClientState = {
  functionIds: WeakMap<Function, number>;
  nextFunctionId: number;
  active: ActiveServerQueryInvocation[];
  latestOwners: Map<string, object>;
  owners: Set<ServerQueryOwner>;
  called(provisionalKey: string, actionId: string, args: readonly unknown[]): void;
};

/**
 * Names a call in a way that the next load of the page knows, too. An entry that the device kept for
 * this call shows from here on, until the answer comes.
 */
function nameStoredCall(provisionalKey: string, actionId: string, args: readonly unknown[]): void {
  const cache = getFarmClientDataCache();
  if (!cache.persists) return;
  const fetching = cache.get(provisionalKey)?.fetching;
  cache.alias(provisionalKey, createStoredServerQueryCall(actionId, args));
  const entry = cache.get(provisionalKey);
  if (fetching && entry && !entry.fetching) {
    cache.set(provisionalKey, { ...entry, status: "pending", fetching: true });
  }
}

function getServerQueryClientState(): ServerQueryClientState {
  const serverQueryClientGlobal = globalThis as typeof globalThis & {
    [FARM_SERVER_QUERY_CLIENT_STATE]?: ServerQueryClientState;
  };
  const state = (serverQueryClientGlobal[FARM_SERVER_QUERY_CLIENT_STATE] ??= {
    functionIds: new WeakMap(),
    nextFunctionId: 0,
    active: [],
    latestOwners: new Map(),
    owners: new Set(),
    called: nameStoredCall,
  });
  state.functionIds ??= new WeakMap();
  state.nextFunctionId ??= 0;
  state.active ??= [];
  state.latestOwners ??= new Map();
  state.owners ??= new Set();
  state.called ??= nameStoredCall;
  return state;
}

function isServerQueryOwnerSuperseded(owner: ServerQueryOwner, key: string): boolean {
  const cache = getFarmClientDataCache();
  const resolved = cache.resolveKey(key);
  for (const superseded of owner.supersededKeys ?? []) {
    if (cache.resolveKey(superseded) === resolved) return true;
  }
  return false;
}

function claimServerQueryKey(owner: ServerQueryOwner, key: string): boolean {
  if (isServerQueryOwnerSuperseded(owner, key)) return false;
  const resolved = getFarmClientDataCache().resolveKey(key);
  // Set iteration follows request start order, not response timestamps. Record
  // the claim on older live requests so it survives this owner's completion,
  // even when an older reference only learns its canonical key afterward.
  for (const older of getServerQueryClientState().owners) {
    if (older === owner) break;
    older.supersededKeys.add(resolved);
  }
  return true;
}

// Global symbol registry key set on raw server query implementations by
// createServerQuery. Referenced via Symbol.for instead of importing
// server-query.ts, which would pull the server handler pipeline into the
// client bundle.
const RAW_SERVER_QUERY_SYMBOL = Symbol.for("farm.server-query");

/**
 * The browser query cache is one module-level store. On the server that store
 * is shared by every request in the process, so a result cached for one
 * visitor would be served to the next. Server reads bypass it and call the
 * query directly; the query's own server cache honors its declared key.
 */
export function isFarmServerQueryBrowserRuntime(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

/**
 * A query reaching the browser should be a transformed server reference. The
 * raw implementation carries the server query symbol; executing it here would
 * run the server handler in the browser (#408). During SSR the raw
 * implementation is expected and runs directly.
 */
function assertNotRawServerQueryInBrowser(query: unknown): void {
  if (!isFarmServerQueryBrowserRuntime()) return;
  if (!(query as Record<symbol, unknown> | null)?.[RAW_SERVER_QUERY_SYMBOL]) return;
  throw new Error(
    [
      "useServerQuery received a raw server query implementation in the browser.",
      "Server query handlers run only on the server. Enable the server-function transform (add @farm.js/plugin/rsc and set experimental.serverActions: true in farm.config.ts) so client imports become server references,",
      "or call the query from server code / an API route (createAPIClient) instead.",
    ].join("\n"),
  );
}

export function completeFarmServerQueryAction<TData>(
  invocation: FarmServerQueryActionInvocation,
  value: TData | FarmServerQueryResult<TData>,
): TData {
  if (!isFarmServerQueryResult(value)) return value as TData;

  const cache = getFarmClientDataCache();
  const metadata = value.__farmServerQuery;
  if (!shouldApplyFarmServerQueryActionResult(invocation)) {
    return value.data as TData;
  }
  if (invocation.provisionalKey) {
    if (cache.persists) {
      const call = createStoredServerQueryCall(invocation.actionId, invocation.args);
      cache.alias(call, metadata.key);
    }
    cache.alias(invocation.provisionalKey, metadata.key);
  }
  const owner = invocation.owner as ServerQueryOwner | undefined;
  if (
    owner &&
    getServerQueryClientState().owners.has(owner) &&
    !claimServerQueryKey(owner, metadata.key)
  ) {
    return value.data as TData;
  }
  const invalidated = (invocation.owner as ServerQueryOwner | undefined)?.invalidations?.has(
    metadata.key,
  );

  cache.set(metadata.key, {
    data: value.data,
    updatedAt: metadata.updatedAt,
    staleAt: invalidated
      ? 0
      : metadata.staleTime === false
        ? Number.POSITIVE_INFINITY
        : metadata.updatedAt + metadata.staleTime,
    status: "success",
    error: null,
    fetching: false,
    persist: metadata.persist === true ? true : undefined,
  });

  return value.data as TData;
}

export function shouldApplyFarmServerQueryActionResult(
  invocation: FarmServerQueryActionInvocation,
): boolean {
  if (!invocation.provisionalKey || !invocation.owner) return true;
  return isCurrentServerQueryOwner(invocation.provisionalKey, invocation.owner);
}

function isCurrentServerQueryOwner(provisionalKey: string, owner: object): boolean {
  return (
    getServerQueryClientState().latestOwners.get(provisionalKey) === owner &&
    !isServerQueryOwnerSuperseded(owner as ServerQueryOwner, provisionalKey)
  );
}

export function createServerQueryCallKey<TInput, TData>(
  query: ServerQuery<TInput, TData>,
  input: TInput,
): string {
  const state = getServerQueryClientState();
  let id = state.functionIds.get(query);
  if (!id) {
    id = ++state.nextFunctionId;
    state.functionIds.set(query, id);
  }
  return createFarmCacheKey(["server-query-call", id, input]);
}

export async function fetchServerQuery<TInput, TData>(
  query: ServerQuery<TInput, TData>,
  input: TInput,
  options: ServerQueryFetchOptions = {},
): Promise<TData> {
  if (!isFarmServerQueryBrowserRuntime()) return query(input);
  const cache = getFarmClientDataCache();
  const provisionalKey = createServerQueryCallKey(query, input);
  const entry = cache.get<TData>(provisionalKey);
  const stale = cache.isStale(provisionalKey);
  const inflight = cache.getInflight<TData>(provisionalKey);

  if (
    !options.force &&
    entry &&
    stale &&
    (entry.status !== "pending" || entry.updatedAt !== 0) &&
    entry.status !== "error" &&
    (options.swr ?? true)
  ) {
    // Every SWR reader can use the previous value, including while another
    // reader owns the refresh. Initial pending reads still wait below.
    if (!inflight) {
      void executeServerQuery(query, input, provisionalKey, options).catch(() => undefined);
    }
    return entry.data;
  }

  if (inflight && !options.force) return inflight;
  if (!options.force && entry && !stale && entry.status !== "error") return entry.data;

  return executeServerQuery(query, input, provisionalKey, options);
}

export function prefetchServerQuery<TInput, TData>(
  query: ServerQuery<TInput, TData>,
  input: TInput,
  options: Omit<ServerQueryFetchOptions, "force"> = {},
): Promise<TData> {
  return fetchServerQuery(query, input, options);
}

async function executeServerQuery<TInput, TData>(
  query: ServerQuery<TInput, TData>,
  input: TInput,
  provisionalKey: string,
  options: ServerQueryFetchOptions,
): Promise<TData> {
  assertNotRawServerQueryInBrowser(query);
  const cache = getFarmClientDataCache();
  const inflight = cache.getInflight<TData>(provisionalKey);
  if (inflight && !options.force) return inflight;

  const owner: ServerQueryOwner = {
    invalidations: trackFarmClientCacheInvalidations(cache),
    supersededKeys: new Set(),
  };
  const clientState = getServerQueryClientState();
  clientState.latestOwners.set(provisionalKey, owner);
  clientState.owners.add(owner);
  claimServerQueryKey(owner, provisionalKey);

  const previous = cache.get<TData>(provisionalKey);
  cache.set(provisionalKey, {
    data: previous?.data as TData,
    updatedAt: previous?.updatedAt ?? 0,
    staleAt: previous?.staleAt ?? 0,
    gcAt: previous?.gcAt,
    invalidatedAt: previous?.invalidatedAt,
    status: "pending",
    error: null,
    fetching: true,
  });

  let promise!: Promise<TData>;
  promise = (async () => {
    // Let the promise be assigned and registered before a query implementation
    // can throw synchronously and enter the cleanup path.
    await Promise.resolve();
    try {
      clientState.active.push({ provisionalKey, owner });
      let pending: Promise<TData>;
      try {
        pending = query(input);
      } finally {
        clientState.active.pop();
      }

      const data = await pending;
      const transported = cache.get<TData>(provisionalKey);
      if (
        isCurrentServerQueryOwner(provisionalKey, owner) &&
        (!transported || transported.fetching)
      ) {
        const updatedAt = Date.now();
        cache.set(provisionalKey, {
          data,
          updatedAt,
          staleAt: owner.invalidations.has(provisionalKey)
            ? 0
            : options.staleTime === false
              ? Number.POSITIVE_INFINITY
              : updatedAt + (options.staleTime ?? 0),
          status: "success",
          error: null,
          fetching: false,
        });
      }
      return data;
    } catch (cause) {
      const error = normalizeServerQueryError(cause);
      if (isCurrentServerQueryOwner(provisionalKey, owner)) {
        const current = cache.get<TData>(provisionalKey);
        cache.set(provisionalKey, {
          data: current?.data as TData,
          updatedAt: current?.updatedAt ?? 0,
          staleAt: current?.staleAt ?? 0,
          gcAt: current?.gcAt,
          invalidatedAt: current?.invalidatedAt,
          status: "error",
          error,
          fetching: false,
        });
      }
      throw error;
    } finally {
      const invalidated =
        isCurrentServerQueryOwner(provisionalKey, owner) && owner.invalidations.has(provisionalKey);
      owner.invalidations.dispose();
      clientState.owners.delete(owner);
      owner.supersededKeys.clear();
      if (cache.getInflight(provisionalKey) === promise) {
        cache.deleteInflight(provisionalKey);
      }
      if (clientState.latestOwners.get(provisionalKey) === owner) {
        clientState.latestOwners.delete(provisionalKey);
      }
      // Notify only after retiring old work: mounted consumers must start a new
      // read, not rejoin the promise whose result has just been invalidated.
      if (invalidated) cache.invalidate(provisionalKey);
    }
  })();

  cache.setInflight(provisionalKey, promise);
  return promise;
}

function normalizeServerQueryError(cause: unknown): Error {
  if (cause instanceof Error) return cause;
  const error = new Error(typeof cause === "string" ? cause : "Server query failed");
  (error as Error & { cause?: unknown }).cause = cause;
  return error;
}
