/// <reference lib="es2021.weakref" />
import { createFarmCacheKey, createRouteDataCacheKey, type RouteDataCacheKey } from "./cache-key";
import { subscribeFarmCacheInvalidation } from "./cache-invalidation";

export type FarmClientCacheKey = RouteDataCacheKey;

export type FarmClientCacheStatus = "idle" | "pending" | "success" | "error";

export type FarmClientCacheEntry<TData = unknown> = {
  data: TData;
  updatedAt: number;
  staleAt: number;
  gcAt?: number;
  invalidatedAt?: number;
  status?: FarmClientCacheStatus;
  error?: Error | null;
  fetching?: boolean;
  /** Marks an entry the persistence layer may write to its adapter. */
  persist?: boolean;
};

/** @internal Observation seam for the client cache persistence engine. */
export type FarmClientCachePersistenceSink = {
  onSet(key: string, entry: FarmClientCacheEntry): void;
  onDelete(key: string): void;
  onClear(): void;
};

type FarmClientCacheListener = (event?: "invalidate") => void;

const invalidationTrackers = new WeakMap<FarmClientDataCache, Set<Set<string>>>();

/** Internal request-lifetime tracking, including keys learned only from a response. */
export function trackFarmClientCacheInvalidations(cache: FarmClientDataCache) {
  let trackers = invalidationTrackers.get(cache);
  if (!trackers) {
    trackers = new Set();
    invalidationTrackers.set(cache, trackers);
  }
  const keys = new Set<string>();
  trackers.add(keys);
  return {
    has(key: string) {
      const resolved = cache.resolveKey(key);
      for (const invalidated of keys) {
        if (cache.resolveKey(invalidated) === resolved) return true;
      }
      return false;
    },
    dispose() {
      if (!trackers.delete(keys)) return;
      keys.clear();
      if (trackers.size === 0) invalidationTrackers.delete(cache);
    },
  };
}

let cacheFinalizer: FinalizationRegistry<() => void> | null | undefined;

function getCacheFinalizer(): FinalizationRegistry<() => void> | undefined {
  if (cacheFinalizer === undefined) {
    cacheFinalizer =
      typeof FinalizationRegistry === "function"
        ? new FinalizationRegistry<() => void>((unsubscribe) => unsubscribe())
        : null;
  }
  return cacheFinalizer ?? undefined;
}

const DEFAULT_GC_SWEEP_INTERVAL_MS = 30_000;

/**
 * Starts the alias that names a server query call by its action and arguments. The key of a query is
 * known only from an answer. This name is the same on every load of the page, so a stored entry keeps
 * the calls that it answers.
 */
const SERVER_QUERY_CALL = "server-query";
const SERVER_QUERY_CALL_START = `["${SERVER_QUERY_CALL}",`;
/** How many calls a stored entry keeps, for a key that does not depend on the input. */
const MAX_STORED_CALLS = 20;

export function createStoredServerQueryCall(actionId: string, args: readonly unknown[]): string {
  return createFarmCacheKey([SERVER_QUERY_CALL, actionId, ...args]);
}

// `["products"]`, the form in which the server sends the string key `"products"`. A string that
// starts with `[` stays in it: alone, it would read as a serialized array.
const STRING_KEY = /^\["(?!\[)(?:[^"\\]|\\.)+"\]$/;

/** A string and an array of it alone are one key, as on the server. Both are stored as the string. */
function toStoredKey(key: string): string {
  if (!STRING_KEY.test(key)) return key;
  try {
    return (JSON.parse(key) as [string])[0];
  } catch {
    // Not a serialized key after all, but a string of the app's own.
    return key;
  }
}

export class FarmClientDataCache {
  private entries = new Map<string, FarmClientCacheEntry>();
  private aliases = new Map<string, string>();
  private aliasesByTarget = new Map<string, Set<string>>();
  private invalidatedAt = new Map<string, number>();
  private listeners = new Map<string, Set<FarmClientCacheListener>>();
  private inflight = new Map<string, Promise<unknown>>();
  private pendingMetadataSweeps = new Set<string>();
  private unsubscribeInvalidation: (() => void) | undefined;
  private gcTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly gcSweepIntervalMs: number | false;
  private persistence: FarmClientCachePersistenceSink | undefined;

  constructor(
    options: { subscribeToInvalidation?: boolean; gcSweepIntervalMs?: number | false } = {},
  ) {
    this.gcSweepIntervalMs = options.gcSweepIntervalMs ?? DEFAULT_GC_SWEEP_INTERVAL_MS;
    if (options.subscribeToInvalidation !== false) {
      if (typeof WeakRef === "function") {
        const reference = new WeakRef(this);
        const unsubscribe = FarmClientDataCache.subscribeWeakCache(reference);
        getCacheFinalizer()?.register(this, unsubscribe, reference);
        this.unsubscribeInvalidation = unsubscribe;
      } else {
        // Keep invalidation working on older runtimes without weak references.
        this.unsubscribeInvalidation = subscribeFarmCacheInvalidation((key, _source, appliedBy) => {
          if (appliedBy !== this) this.applyInvalidation(key, Date.now(), false);
        });
      }
    }
  }

  // This closure must only capture a weak reference, never the cache itself.
  private static subscribeWeakCache(reference: WeakRef<FarmClientDataCache>): () => void {
    const unsubscribe = subscribeFarmCacheInvalidation((key, _source, appliedBy) => {
      const cache = reference.deref();
      if (!cache) dispose();
      else if (appliedBy !== cache) cache.applyInvalidation(key, Date.now(), false);
    });
    function dispose() {
      unsubscribe();
      getCacheFinalizer()?.unregister(reference);
    }
    return dispose;
  }

  get size(): number {
    return this.entries.size;
  }

  /** @internal Attach or detach the persistence engine's observation sink. */
  attachPersistence(sink: FarmClientCachePersistenceSink | undefined): void {
    this.persistence = sink;
  }

  /** @internal Whether entries can outlive the page. */
  get persists(): boolean {
    return this.persistence !== undefined;
  }

  /** @internal The server query calls that the entry of `key` answers. */
  storedCalls(key: string): string[] {
    return Array.from(this.aliasesByTarget.get(this.resolveKey(key)) ?? [])
      .filter((alias) => alias.startsWith(SERVER_QUERY_CALL_START))
      .slice(-MAX_STORED_CALLS);
  }

  /**
   * @internal Like `alias`, for a call that can have its request under way: the stored entry of
   * `key` shows in the meantime, as one that is being fetched.
   */
  aliasCall(call: string, key: string): void {
    const fetching = this.get(call)?.fetching;
    this.alias(call, key);
    const entry = this.get(call);
    if (fetching && entry && !entry.fetching) {
      this.set(call, { ...entry, status: "pending", fetching: true });
    }
  }

  resolveKey(key: string): string {
    let resolved = toStoredKey(key);
    const seen = new Set<string>();

    while (this.aliases.has(resolved) && !seen.has(resolved)) {
      seen.add(resolved);
      resolved = this.aliases.get(resolved)!;
    }

    return resolved;
  }

  get<TData = unknown>(key: string, now = Date.now()): FarmClientCacheEntry<TData> | undefined {
    const resolved = this.resolveKey(key);
    const entry = this.entries.get(resolved) as FarmClientCacheEntry<TData> | undefined;
    if (!entry) return undefined;

    if (entry.gcAt !== undefined && now >= entry.gcAt) {
      // Match the scheduled sweep: fetching entries still own live work and
      // are replaced when that work settles. Do not return their expired data.
      if (entry.fetching) return undefined;
      this.entries.delete(resolved);
      this.persistence?.onDelete(resolved);
      this.sweepEntryMetadata(new Set([resolved]));
      this.emit(resolved);
      return undefined;
    }

    return entry;
  }

  set<TData>(key: string, entry: FarmClientCacheEntry<TData>): this {
    const resolved = this.resolveKey(key);
    const invalidatedAt = this.invalidatedAt.get(resolved);
    const nextEntry =
      invalidatedAt !== undefined && invalidatedAt > entry.updatedAt
        ? { ...entry, staleAt: 0, invalidatedAt }
        : { ...entry, invalidatedAt: undefined };

    if (invalidatedAt === undefined || entry.updatedAt >= invalidatedAt) {
      this.invalidatedAt.delete(resolved);
    }

    this.entries.set(resolved, nextEntry);
    this.pendingMetadataSweeps.delete(resolved);
    if (nextEntry.gcAt !== undefined) this.scheduleGcSweep();
    this.persistence?.onSet(resolved, nextEntry);
    this.emit(resolved);
    return this;
  }

  delete(key: string): boolean {
    const resolved = this.resolveKey(key);
    const deleted = this.entries.delete(resolved);
    this.inflight.delete(resolved);
    if (deleted) this.persistence?.onDelete(resolved);
    // Match expiry cleanup, retaining aliases/marks only while a live owner
    // needs them. A no-op delete must preserve invalidation before first set.
    if (deleted || this.pendingMetadataSweeps.has(resolved)) {
      this.sweepEntryMetadata(new Set([resolved]));
    }
    this.emit(resolved);
    return deleted;
  }

  clear(): void {
    const keys = new Set([...this.entries.keys(), ...this.listeners.keys()]);
    this.entries.clear();
    this.aliases.clear();
    this.aliasesByTarget.clear();
    this.invalidatedAt.clear();
    this.inflight.clear();
    this.pendingMetadataSweeps.clear();
    this.persistence?.onClear();
    for (const key of keys) this.emit(key);
  }

  dispose(): void {
    this.unsubscribeInvalidation?.();
    this.unsubscribeInvalidation = undefined;
    if (this.gcTimer !== undefined) {
      clearTimeout(this.gcTimer);
      this.gcTimer = undefined;
    }
    this.clear();
  }

  isStale(key: string, now = Date.now()): boolean {
    const entry = this.get(key, now);
    return !entry || entry.invalidatedAt !== undefined || now >= entry.staleAt;
  }

  invalidate(key: string, now = Date.now()): void {
    // Explicit invalidation can precede a set/alias; preserve that contract.
    this.applyInvalidation(key, now, true);
  }

  private applyInvalidation(key: string, now: number, retainUnowned: boolean): void {
    const resolved = this.resolveKey(key);
    for (const keys of invalidationTrackers.get(this) ?? []) keys.add(resolved);
    const entry = this.entries.get(resolved);
    const alreadyRetained = this.invalidatedAt.has(resolved);
    // Broadcasts reach every cache, including caches which have never used the
    // key. Late-discovered response keys are already tracked per request above.
    // Retain shared timestamps only while the cache actually owns the key.
    if (retainUnowned || entry || alreadyRetained || this.hasMetadataOwner(resolved)) {
      this.invalidatedAt.set(resolved, now);
      if (!entry && !retainUnowned && !alreadyRetained) this.pendingMetadataSweeps.add(resolved);
    }
    if (entry) {
      this.entries.set(resolved, {
        ...entry,
        staleAt: 0,
        invalidatedAt: now,
      });
    }

    this.emit(resolved, "invalidate");
  }

  private hasMetadataOwner(key: string): boolean {
    const related = new Set([key]);
    for (const target of related) {
      if (this.listeners.has(target) || this.inflight.has(target)) return true;
      for (const alias of this.aliasesByTarget.get(target) ?? []) related.add(alias);
    }
    return false;
  }

  alias(aliasKey: string, key: string): void {
    const alias = toStoredKey(aliasKey);
    const resolved = this.resolveKey(key);
    if (alias === resolved) return;

    const aliasEntry = this.entries.get(alias);
    const aliasInvalidatedAt = this.invalidatedAt.get(alias) ?? aliasEntry?.invalidatedAt;
    const resolvedInvalidatedAt = this.invalidatedAt.get(resolved);
    if (aliasEntry && !this.entries.has(resolved)) {
      this.entries.set(resolved, aliasEntry);
      this.persistence?.onSet(resolved, aliasEntry);
    }

    if (this.entries.delete(alias)) this.persistence?.onDelete(alias);
    this.invalidatedAt.delete(alias);
    const invalidatedAt = [aliasInvalidatedAt, resolvedInvalidatedAt].reduce<number | undefined>(
      (latest, value) =>
        value === undefined ? latest : latest === undefined ? value : Math.max(latest, value),
      undefined,
    );
    const resolvedEntry = this.entries.get(resolved);
    if (
      invalidatedAt !== undefined &&
      (!resolvedEntry || invalidatedAt > resolvedEntry.updatedAt)
    ) {
      this.invalidatedAt.set(resolved, invalidatedAt);
      if (resolvedEntry) {
        this.entries.set(resolved, {
          ...resolvedEntry,
          staleAt: 0,
          invalidatedAt,
        });
      }
    } else if (invalidatedAt !== undefined) {
      this.invalidatedAt.delete(resolved);
      if (resolvedEntry?.invalidatedAt !== undefined) {
        this.entries.set(resolved, { ...resolvedEntry, invalidatedAt: undefined });
      }
    }

    const aliasInflight = this.inflight.get(alias);
    if (aliasInflight && !this.inflight.has(resolved)) {
      this.inflight.set(resolved, aliasInflight);
    }
    this.inflight.delete(alias);
    if (this.pendingMetadataSweeps.delete(alias) && !this.entries.has(resolved)) {
      this.pendingMetadataSweeps.add(resolved);
    }
    const previousTarget = this.aliases.get(alias);
    if (previousTarget !== resolved) {
      const previousResolved =
        previousTarget !== undefined && this.pendingMetadataSweeps.size > 0
          ? this.resolveKey(alias)
          : undefined;
      this.removeAlias(alias);
      this.aliases.set(alias, resolved);
      let aliases = this.aliasesByTarget.get(resolved);
      if (!aliases) this.aliasesByTarget.set(resolved, (aliases = new Set()));
      aliases.add(alias);
      // Retargeting can release the last owner of a previously expired target.
      if (previousResolved !== undefined) this.sweepPendingEntryMetadata(previousResolved);
    }
    this.emit(alias);
    this.emit(resolved, this.invalidatedAt.has(resolved) ? "invalidate" : undefined);
  }

  subscribe(subscribedKey: string, listener: FarmClientCacheListener): () => void {
    const key = toStoredKey(subscribedKey);
    let listeners = this.listeners.get(key);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(key, listeners);
    }

    listeners.add(listener);
    return () => {
      listeners!.delete(listener);
      // Only drop the map entry if it still holds this exact set. A repeated or
      // stale unsubscribe (called after the key was drained and resubscribed)
      // must not evict a newer subscriber's live listener set.
      if (listeners!.size === 0 && this.listeners.get(key) === listeners) {
        this.listeners.delete(key);
        this.sweepPendingEntryMetadata(key);
      }
    };
  }

  getInflight<TData>(key: string): Promise<TData> | undefined {
    return this.inflight.get(this.resolveKey(key)) as Promise<TData> | undefined;
  }

  setInflight<TData>(key: string, promise: Promise<TData>): void {
    this.inflight.set(this.resolveKey(key), promise);
  }

  deleteInflight(key: string): void {
    const resolved = this.resolveKey(key);
    if (this.inflight.delete(resolved)) this.sweepPendingEntryMetadata(resolved);
  }

  private scheduleGcSweep(): void {
    if (this.gcSweepIntervalMs === false || this.gcTimer !== undefined) return;
    const timer = setTimeout(() => {
      this.gcTimer = undefined;
      this.sweepExpiredEntries();
    }, this.gcSweepIntervalMs);
    // Cache cleanup must never keep a Node.js process (SSR, tests) alive.
    (timer as unknown as { unref?: () => void }).unref?.();
    this.gcTimer = timer;
  }

  private sweepExpiredEntries(now = Date.now()): void {
    const watched = new Set<string>();
    for (const key of this.listeners.keys()) watched.add(this.resolveKey(key));

    let remaining = false;
    const swept = new Set<string>();
    for (const [key, entry] of this.entries) {
      if (entry.gcAt === undefined) continue;
      if (now < entry.gcAt || entry.fetching || this.inflight.has(key) || watched.has(key)) {
        remaining = true;
        continue;
      }
      // Only unwatched entries are swept, so eviction is unobservable: a read
      // of this key would already evict it lazily before returning data.
      this.entries.delete(key);
      this.persistence?.onDelete(key);
      swept.add(key);
    }

    if (swept.size > 0) this.sweepEntryMetadata(swept);
    if (remaining) this.scheduleGcSweep();
  }

  /**
   * Entry eviction alone leaves the per-key metadata behind. `invalidatedAt`
   * marks and provisional aliases are created per query invocation, so with
   * dynamic keys they accumulate for the lifetime of the page even though the
   * entries they describe are long gone.
   */
  private sweepEntryMetadata(swept: Set<string>): void {
    const protectedKeys = new Set<string>();
    // A lazy read usually evicts one key. Do not rescan every unrelated live
    // subscription/request for each expired entry; follow its reverse aliases.
    for (const key of swept) if (this.hasMetadataOwner(key)) protectedKeys.add(key);

    for (const key of swept) {
      if (this.entries.has(key)) {
        this.pendingMetadataSweeps.delete(key);
      } else if (protectedKeys.has(key)) {
        this.pendingMetadataSweeps.add(key);
      } else {
        this.pendingMetadataSweeps.delete(key);
        this.invalidatedAt.delete(key);
      }
    }

    // Walk only the reverse edges owned by swept targets, including aliases
    // of aliases. Discover the complete chain before deleting any edge.
    const related = new Set<string>();
    const targets = new Set(swept);
    for (const target of targets) {
      for (const alias of this.aliasesByTarget.get(target) ?? []) {
        related.add(alias);
        targets.add(alias);
      }
    }
    const removable: string[] = [];
    for (const alias of related) {
      // Keep any alias that is still addressable: one that has its own entry,
      // that something is subscribed to, that owns in-flight work, or whose
      // target is still live.
      if (this.entries.has(alias) || this.listeners.has(alias) || this.inflight.has(alias))
        continue;
      const resolved = this.resolveKey(alias);
      if (!swept.has(resolved)) continue;
      if (this.entries.has(resolved) || protectedKeys.has(resolved)) continue;
      removable.push(alias);
    }
    for (const alias of removable) {
      this.removeAlias(alias);
      this.invalidatedAt.delete(alias);
    }
  }

  private removeAlias(alias: string): void {
    const target = this.aliases.get(alias);
    if (target === undefined) return;
    this.aliases.delete(alias);
    const aliases = this.aliasesByTarget.get(target);
    aliases?.delete(alias);
    if (aliases?.size === 0) this.aliasesByTarget.delete(target);
  }

  private sweepPendingEntryMetadata(key?: string): void {
    if (this.pendingMetadataSweeps.size === 0) return;
    // Owner releases affect one canonical key, not every pending eviction.
    if (key !== undefined) {
      const resolved = this.resolveKey(key);
      if (this.pendingMetadataSweeps.has(resolved)) {
        this.sweepEntryMetadata(new Set([resolved]));
      }
      return;
    }
    this.sweepEntryMetadata(new Set(this.pendingMetadataSweeps));
  }

  private emit(key: string, event?: "invalidate"): void {
    this.notifyListeners(key, event);
    if (this.listeners.size === 0) return;
    for (const [alias, target] of this.aliases) {
      // Check live subscriptions in alias order: earlier listeners may add or
      // remove subscribers while notification is in progress.
      if (!this.listeners.has(alias)) continue;
      if (this.resolveKey(target) === key) {
        this.notifyListeners(alias, event);
      }
    }
  }

  private notifyListeners(key: string, event?: "invalidate"): void {
    for (const listener of this.listeners.get(key) ?? []) {
      // One subscriber must not be able to break the others, or to make an
      // ordinary cache write or invalidation throw in its caller. This matches
      // the isolation the global invalidation bus already provides.
      try {
        listener(event);
      } catch (error) {
        const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
        console.warn(`[farm:client-cache] cache listener failed: ${detail}`);
      }
    }
  }
}

const FARM_CLIENT_DATA_CACHE = Symbol.for("farm.clientDataCache");
const clientCacheGlobal = globalThis as typeof globalThis & {
  [FARM_CLIENT_DATA_CACHE]?: FarmClientDataCache;
};
const sharedFarmClientDataCache = (clientCacheGlobal[FARM_CLIENT_DATA_CACHE] ??=
  new FarmClientDataCache());

export function getFarmClientDataCache(): FarmClientDataCache {
  return sharedFarmClientDataCache;
}

export function normalizeFarmClientCacheKey(key: FarmClientCacheKey): string {
  return typeof key === "string" ? key : createRouteDataCacheKey(key);
}
