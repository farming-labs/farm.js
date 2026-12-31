/**
 * Farm.js Client-Side Query State Management
 *
 * Type-safe URL search parameter state management - Like useState, but stored in the URL query string.
 * Client-only hooks for managing query parameters in the browser.
 * Inspired by nuqs implementation patterns.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { FARM_HISTORY_KEY } from "../client/early-traversal";
import {
  navigateFarmURLSearch,
  notifyHistoryChange,
  subscribeHistoryChange,
  writeFarmURLSearchHistory,
} from "../client/history-sync";
import { useRenderedUrl } from "../client/use-rendered-url";
import { _peekCurrentRequestUrl } from "../server/request-bridge";
import { emitter, type KeyUpdate } from "./sync";
export { parseRouteParams, loadRouteParams, type RouteParamsInput } from "./params";

import { asString as asStringClient, asInteger as asIntegerClient, type Parser } from "./parsers";
import { parseQueryParameter } from "./values";

export {
  asString,
  asInteger,
  asFloat,
  asBoolean,
  asArrayOf,
  asJson,
  asIsoDate,
  asIsoDateTime,
  createParser,
  type ArrayParserOptions,
  type DefaultableParser,
  type Parser,
  type ParserWithDefault,
  type inferParserType,
} from "./parsers";

export type UrlUpdateType = "push" | "replace";
export type HistoryMethod = "pushState" | "replaceState";

export interface Options {
  history?: HistoryMethod;
  shallow?: boolean;
  scroll?: boolean;
  throttleMs?: number;
}

const getCurrentSearchParams = (): URLSearchParams => {
  if (typeof window !== "undefined") {
    discardDepartedURLUpdates();
    let params = new URLSearchParams(window.location.search);
    // Draft values belong to the existing throttle queue, not to a parser's
    // identity. Inline parsers and newly mounted consumers see the same draft.
    for (const pending of throttleTimers.values()) {
      if (pending.href === window.location.href) params = applyChange(params, pending.updates);
    }
    return params;
  }

  // Server rendering used to see an empty query string here, so a hook read one
  // value on the server and another in the browser. React reports that as a
  // hydration mismatch and discards the server rendered markup for the branch.
  return _peekCurrentRequestUrl()?.searchParams ?? new URLSearchParams();
};

/** The search params of the first render: those the server rendered with while a page hydrates. */
const useInitialSearchParams = (): (() => URLSearchParams) => {
  const renderedUrl = useRenderedUrl();
  return () =>
    renderedUrl
      ? new URL(renderedUrl, window.location.href).searchParams
      : getCurrentSearchParams();
};

const parseSearchParam = <T>(searchParams: URLSearchParams, key: string, parser: Parser<T>) =>
  parseQueryParameter(parser, searchParams.getAll(key));

const throttleTimers = new Map<
  string,
  {
    timer: ReturnType<typeof setTimeout>;
    updates: Record<string, string | null>;
    href: string;
  }
>();

function discardDepartedURLUpdates(): void {
  for (const [key, pending] of throttleTimers) {
    if (pending.href === window.location.href) continue;
    clearTimeout(pending.timer);
    throttleTimers.delete(key);
  }
}

function getUpdateKey(updates: Record<string, unknown>): string {
  return JSON.stringify(Object.keys(updates).sort());
}

function supersedeQueuedKeys(updates: Record<string, string | null>): void {
  const keys = Object.keys(updates);
  for (const [queueKey, pending] of throttleTimers) {
    for (const key of keys) delete pending.updates[key];
    if (Object.keys(pending.updates).length > 0) continue;
    clearTimeout(pending.timer);
    throttleTimers.delete(queueKey);
  }
}

const compareStructuredValues = (
  current: unknown,
  next: unknown,
  seen = new WeakMap<object, object>(),
): boolean | undefined => {
  if (Object.is(current, next)) return true;
  if (current === null || next === null || typeof current !== typeof next) return false;
  if (typeof current !== "object" || typeof next !== "object") return false;
  if (current instanceof Date || next instanceof Date) {
    return current instanceof Date && next instanceof Date && current.getTime() === next.getTime();
  }
  if (Array.isArray(current) || Array.isArray(next)) {
    if (!Array.isArray(current) || !Array.isArray(next) || current.length !== next.length) {
      return false;
    }
    const knownNext = seen.get(current);
    if (knownNext) return knownNext === next;
    seen.set(current, next);
    for (let index = 0; index < current.length; index++) {
      const equal = compareStructuredValues(current[index], next[index], seen);
      if (equal !== true) return equal;
    }
    return true;
  }

  const currentPrototype = Object.getPrototypeOf(current);
  const nextPrototype = Object.getPrototypeOf(next);
  if (currentPrototype !== nextPrototype) return false;
  if (currentPrototype !== Object.prototype && currentPrototype !== null) return undefined;

  const knownNext = seen.get(current);
  if (knownNext) return knownNext === next;
  seen.set(current, next);

  const currentKeys = Object.keys(current);
  const nextKeys = Object.keys(next);
  if (
    currentKeys.length !== nextKeys.length ||
    currentKeys.some((key) => !Object.prototype.hasOwnProperty.call(next, key))
  ) {
    return false;
  }
  for (const key of currentKeys) {
    const equal = compareStructuredValues(
      (current as Record<string, unknown>)[key],
      (next as Record<string, unknown>)[key],
      seen,
    );
    if (equal !== true) return equal;
  }
  return true;
};

const areParsedValuesEqual = <T>(parser: Parser<T>, current: T | null, next: T | null) => {
  if (Object.is(current, next)) return true;
  const structuredResult = compareStructuredValues(current, next);
  if (structuredResult === false) return false;
  if (current === null || next === null) return false;

  try {
    return parser.serialize(current) === parser.serialize(next);
  } catch {
    return structuredResult === true;
  }
};

const applyChange = (
  searchParams: URLSearchParams,
  updates: Record<string, string | null>,
  keepExisting = true,
): URLSearchParams => {
  const newParams = keepExisting ? new URLSearchParams(searchParams) : new URLSearchParams();

  Object.entries(updates).forEach(([key, value]) => {
    if (value === null || value === undefined || value === "") {
      newParams.delete(key);
    } else {
      newParams.set(key, value);
    }
  });

  return newParams;
};

const commitURLUpdate = (
  updates: Record<string, string | null>,
  options: Options,
  emitUpdate: boolean,
) => {
  const { history = "pushState", shallow = true, scroll = false } = options;
  const url = new URL(window.location.href);
  const newSearchParams = applyChange(url.searchParams, updates);
  const newSearch = newSearchParams.toString();
  const newUrl = url.pathname + (newSearch ? `?${newSearch}` : "") + url.hash;
  const currentUrl = url.pathname + url.search + url.hash;

  if (newUrl === currentUrl) return;

  const historyAction = history === "replaceState" ? "replace" : "push";
  if (!shallow) {
    // Not shallow: the server renders the page for the new URL, as a Link to it would. The hooks
    // already hold the new value; the router's history change re-syncs every reader once the page
    // is on screen, and re-reading the URL when it settles undoes a blocked or failed navigation.
    const navigation = navigateFarmURLSearch(historyAction, newUrl, scroll);
    if (navigation) {
      const resync = () => emitter.emitUpdate(getCurrentSearchParams());
      void navigation.then(resync, resync);
      return;
    }
  }
  if (!writeFarmURLSearchHistory(historyAction, newUrl)) {
    const historyState = window.history.state;
    let nextHistoryState = historyState;
    if (historyState && typeof historyState === "object" && !Array.isArray(historyState)) {
      nextHistoryState = { ...historyState };
      if ("path" in historyState) nextHistoryState.path = newUrl;
      // A pushed entry is new: it must not share the scroll position of the one it leaves.
      if (history === "pushState") delete nextHistoryState[FARM_HISTORY_KEY];
    }
    window.history[history](nextHistoryState, "", newUrl);
  }

  if (emitUpdate) {
    // Composing one queued key must not discard drafts for other keys. Only
    // carry drafts forward across this write, never across unrelated navigation.
    for (const pending of throttleTimers.values()) {
      if (pending.href === url.href) pending.href = window.location.href;
    }
    emitter.emitUpdate(getCurrentSearchParams());
  }

  if (shallow) notifyHistoryChange("url-search");

  if (scroll) {
    window.scrollTo(0, 0);
  }
};

const updateURL = (
  updates: Record<string, string | null>,
  options: Options = {},
  emitUpdate = true,
): (() => boolean) | undefined => {
  if (typeof window === "undefined") return;

  discardDepartedURLUpdates();

  const { throttleMs } = options;
  // Latest intent owns each key, including immediate writes and URL no-ops.
  // Keep unrelated keys in an older batch scheduled with their original owner.
  supersedeQueuedKeys(updates);
  if (!throttleMs || throttleMs <= 0) {
    commitURLUpdate(updates, options, emitUpdate);
    return;
  }

  const throttleKey = getUpdateKey(updates);

  const currentUrl = new URL(window.location.href);
  const nextSearch = applyChange(currentUrl.searchParams, updates).toString();
  if (nextSearch === currentUrl.searchParams.toString()) return;

  const timeout = setTimeout(() => {
    const pending = throttleTimers.get(throttleKey);
    if (pending?.timer !== timeout) return;
    throttleTimers.delete(throttleKey);
    if (pending.href !== window.location.href) return;
    commitURLUpdate(updates, options, emitUpdate);
  }, throttleMs);

  throttleTimers.set(throttleKey, { timer: timeout, updates, href: currentUrl.href });
  return () => {
    if (throttleTimers.get(throttleKey)?.timer !== timeout) return false;
    clearTimeout(timeout);
    throttleTimers.delete(throttleKey);
    return true;
  };
};

export function useQueryState<TParser extends Parser<any>>(
  key: string,
  parser: TParser,
  options?: Options,
): [
  ReturnType<TParser["parse"]>,
  (value: NonNullable<ReturnType<TParser["parse"]>> | null) => void,
];
export function useQueryState<T>(
  key: string,
  parser: Parser<T>,
  options?: Options,
): [T | null, (value: T | null) => void];
export function useQueryState<TParser extends Parser<any>>(
  key: string,
  parser: TParser,
  options?: Options,
): [
  ReturnType<TParser["parse"]>,
  (value: NonNullable<ReturnType<TParser["parse"]>> | null) => void,
] {
  type T = NonNullable<ReturnType<TParser["parse"]>>;
  const readInitialSearchParams = useInitialSearchParams();
  const [state, setState] = useState<T | null>(() => {
    const searchParams = readInitialSearchParams();
    const parsed = parseSearchParam(searchParams, key, parser);
    return parsed;
  });

  const stateRef = useRef(state);
  const stateKeyRef = useRef(key);
  const cancelPendingUpdateRef = useRef<(() => boolean) | undefined>(undefined);
  stateRef.current = state;

  const setValue = useCallback(
    (value: T | null) => {
      // Removing a value leaves the parser's default, if it has one, as reading the URL does.
      const next = value === null ? parseQueryParameter(parser, []) : value;
      setState(next);
      stateRef.current = next;

      const serialized = value === null ? null : parser.serialize(value);

      emitter.emitKey(key, { state: next, query: serialized, source: stateRef });

      cancelPendingUpdateRef.current?.();
      cancelPendingUpdateRef.current = updateURL({ [key]: serialized }, options, true);
    },
    [key, parser, options],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    const onPopState = () => {
      const searchParams = getCurrentSearchParams();
      const parsed = parseSearchParam(searchParams, key, parser);
      const sourceChanged = stateKeyRef.current !== key;
      stateKeyRef.current = key;
      if (sourceChanged || !areParsedValuesEqual(parser, stateRef.current, parsed)) {
        setState(parsed);
        stateRef.current = parsed;
      }
    };

    const onEmitterUpdate = (searchParams: URLSearchParams) => {
      const parsed = parseSearchParam(searchParams, key, parser);
      if (!areParsedValuesEqual(parser, stateRef.current, parsed)) {
        setState(parsed);
        stateRef.current = parsed;
      }
    };

    const onKeyUpdate = (payload: KeyUpdate) => {
      // Skip only this hook's synchronous echo, never a peer's newer edit.
      // The ref identity is stable across renders and is not serialized.
      if (payload.source === stateRef) {
        return;
      }

      // Consumers may use different parsers for the same URL key.
      const parsed = parser.parse(payload.query ?? "");
      if (!areParsedValuesEqual(parser, stateRef.current, parsed)) {
        setState(parsed);
        stateRef.current = parsed;
      }
    };

    // Page-state writes with an href can change the query string without a
    // popstate, so listen through the shared history channel (real
    // back/forward events included). Self-updates no-op via the Object.is
    // comparison above.
    onPopState();
    const unsubscribeHistory = subscribeHistoryChange(onPopState);
    emitter.on("update", onEmitterUpdate);
    emitter.onKey(key, onKeyUpdate);

    return () => {
      unsubscribeHistory();
      emitter.off("update", onEmitterUpdate);
      emitter.offKey(key, onKeyUpdate);
    };
  }, [key, parser]);

  useEffect(
    () => () => {
      const canceledPendingWrite = cancelPendingUpdateRef.current?.() ?? false;
      cancelPendingUpdateRef.current = undefined;
      // A throttled write is discarded on unmount, but its value was already
      // broadcast to peers via emitKey. Peers that adopted the optimistic draft
      // get no other reconciliation signal (unmount fires no history event), so
      // tell them to re-read the URL, which no longer carries this draft.
      if (canceledPendingWrite && typeof window !== "undefined") {
        emitter.emitUpdate(getCurrentSearchParams());
      }
    },
    [key],
  );

  return [state as ReturnType<TParser["parse"]>, setValue];
}

export function useQueryStates<T extends Record<string, Parser<any>>>(
  parsers: T,
  options: Options = {},
): [
  { [K in keyof T]: ReturnType<T[K]["parse"]> },
  (updates: Partial<{ [K in keyof T]: ReturnType<T[K]["parse"]> | null }>) => void,
] {
  const keys = Object.keys(parsers);
  const watchKeys = JSON.stringify(keys);

  const readInitialSearchParams = useInitialSearchParams();
  const [state, setState] = useState<{ [K in keyof T]: ReturnType<T[K]["parse"]> }>(() => {
    const searchParams = readInitialSearchParams();
    const result = {} as { [K in keyof T]: ReturnType<T[K]["parse"]> };

    Object.entries(parsers).forEach(([key, parser]) => {
      result[key as keyof T] = parseSearchParam(searchParams, key, parser);
    });

    return result;
  });

  const stateRef = useRef(state);
  const pendingUpdatesRef = useRef(new Map<string, () => boolean>());
  stateRef.current = state;

  const setValues = useCallback(
    (updates: Partial<{ [K in keyof T]: ReturnType<T[K]["parse"]> | null }>) => {
      const newState = { ...stateRef.current, ...updates };
      for (const key of Object.keys(updates)) {
        // As in useQueryState, removing a value leaves the parser's default.
        if (updates[key] === null && parsers[key]) {
          newState[key as keyof T] = parseQueryParameter(parsers[key], []);
        }
      }
      setState(newState);
      stateRef.current = newState;

      Object.entries(updates).forEach(([key, value]) => {
        const parser = parsers[key];
        if (parser) {
          const serialized = value === null ? null : parser.serialize(value);
          emitter.emitKey(key, { state: value, query: serialized, source: stateRef });
        }
      });

      const urlUpdates: Record<string, string | null> = {};
      Object.entries(updates).forEach(([key, value]) => {
        const parser = parsers[key];
        if (parser) {
          const serialized = value === null ? null : parser.serialize(value);
          urlUpdates[key] = serialized;
        }
      });

      const updateKey = getUpdateKey(urlUpdates);
      pendingUpdatesRef.current.get(updateKey)?.();
      const cancelPendingUpdate = updateURL(urlUpdates, options, true);
      if (cancelPendingUpdate) {
        pendingUpdatesRef.current.set(updateKey, cancelPendingUpdate);
      } else {
        pendingUpdatesRef.current.delete(updateKey);
      }
    },
    [parsers, options],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    const applyChange = (searchParams: URLSearchParams) => {
      const result = {} as { [K in keyof T]: ReturnType<T[K]["parse"]> };
      const currentKeys = Object.keys(stateRef.current);
      let hasChanged =
        currentKeys.length !== keys.length ||
        currentKeys.some((key) => !Object.prototype.hasOwnProperty.call(parsers, key));

      Object.entries(parsers).forEach(([key, parser]) => {
        const parsed = parseSearchParam(searchParams, key, parser);
        const currentValue = stateRef.current[key as keyof T];

        if (!areParsedValuesEqual(parser, currentValue, parsed)) {
          hasChanged = true;
        }
        result[key as keyof T] = parsed;
      });

      if (hasChanged) {
        setState(result);
        stateRef.current = result;
      }
    };

    const onPopState = () => {
      const searchParams = getCurrentSearchParams();
      applyChange(searchParams);
    };

    const onEmitterUpdate = (searchParams: URLSearchParams) => {
      applyChange(searchParams);
    };

    applyChange(getCurrentSearchParams());
    const unsubscribeHistory = subscribeHistoryChange(onPopState);
    emitter.on("update", onEmitterUpdate);
    const unsubscribeKeys = Object.entries(parsers).map(([key, parser]) => {
      const onKeyUpdate = (payload: KeyUpdate) => {
        if (payload.source === stateRef) return;
        const parsed = parser.parse(payload.query ?? "");
        if (areParsedValuesEqual(parser, stateRef.current[key as keyof T], parsed)) return;

        // Update only this key, preserving local drafts for the other fields.
        const next = { ...stateRef.current, [key]: parsed };
        stateRef.current = next;
        setState(next);
      };
      emitter.onKey(key, onKeyUpdate);
      return () => emitter.offKey(key, onKeyUpdate);
    });

    return () => {
      unsubscribeHistory();
      emitter.off("update", onEmitterUpdate);
      for (const unsubscribe of unsubscribeKeys) unsubscribe();
    };
  }, [watchKeys, parsers]);

  useEffect(
    () => () => {
      let canceledPendingWrite = false;
      for (const cancelPendingUpdate of pendingUpdatesRef.current.values()) {
        if (cancelPendingUpdate()) canceledPendingWrite = true;
      }
      pendingUpdatesRef.current.clear();
      // Discarded throttled writes were already broadcast to peers via emitKey;
      // reconcile any peer that adopted a now-cancelled draft (see useQueryState).
      if (canceledPendingWrite && typeof window !== "undefined") {
        emitter.emitUpdate(getCurrentSearchParams());
      }
    },
    [watchKeys],
  );

  return [state, setValues];
}

export function usePagination(options?: {
  defaultPage?: number;
  defaultLimit?: number;
  pageKey?: string;
  limitKey?: string;
}) {
  const {
    defaultPage = 1,
    defaultLimit = 10,
    pageKey = "page",
    limitKey = "limit",
  } = options || {};

  const [page, setPage] = useQueryState(pageKey, asIntegerClient.withDefault(defaultPage));
  const [limit, setLimit] = useQueryState(limitKey, asIntegerClient.withDefault(defaultLimit));

  // Match createPaginationMeta: a zero, negative, or unsafe URL value must not reach a data call.
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 ? limit : defaultLimit;
  const safePage =
    Number.isSafeInteger(page) && page >= 1 && Number.isSafeInteger((page - 1) * safeLimit)
      ? page
      : 1;

  return {
    page: safePage,
    setPage,
    limit: safeLimit,
    setLimit,
    offset: (safePage - 1) * safeLimit,
    resetPagination: () => {
      setPage(defaultPage);
      setLimit(defaultLimit);
    },
  };
}

export function useSearchFilters<T extends Record<string, any>>(options?: {
  searchKey?: string;
  defaultFilters?: T;
  filterKeys?: (keyof T)[];
}) {
  const {
    searchKey = "search",
    defaultFilters = {} as T,
    filterKeys = Object.keys(defaultFilters) as (keyof T)[],
  } = options || {};

  const [search, setSearch] = useQueryState(searchKey, asStringClient);

  const filterParsers = filterKeys.reduce(
    (acc, key) => {
      acc[key as string] = asStringClient;
      return acc;
    },
    {} as Record<string, Parser<string>>,
  );

  const [filters, setFilters] = useQueryStates(filterParsers);

  const clearFilters = () => {
    setSearch(null);
    const clearedFilters = filterKeys.reduce(
      (acc, key) => {
        acc[key as string] = null;
        return acc;
      },
      {} as Record<string, null>,
    );
    setFilters(clearedFilters);
  };

  return {
    search,
    setSearch,
    filters: filters as T,
    setFilters,
    clearFilters,
  };
}
