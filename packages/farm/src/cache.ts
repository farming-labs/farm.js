import { emitFarmEvent } from "./observability";
import { notifyFarmCacheInvalidation, notifyFarmCacheTask } from "./cache-invalidation";
import { getActiveFarmI18nSnapshot } from "./i18n/bridge";
import { _peekCurrentRequest, _runInSharedCacheScope } from "./server/request-bridge";
import {
  createFarmCacheKey,
  createRouteDataCacheKey,
  getFunctionCacheIdentity,
  type RouteDataCacheKey,
} from "./cache-key";
import { decodeCacheValue, encodeCacheValue } from "./cache-value";

export { applyFarmCacheInvalidations } from "./cache-invalidation";
export { createFarmCacheInvalidationStream } from "./cache-invalidation-stream";
export type { FarmCacheInvalidationStreamOptions } from "./cache-invalidation-stream";
export { createFarmCacheKey, createRouteDataCacheKey, type RouteDataCacheKey } from "./cache-key";

export type RevalidateTagProfile =
  | "max"
  | "default"
  | "seconds"
  | "minutes"
  | "hours"
  | "days"
  | "weeks"
  | "months"
  | { expire?: number };

export interface FarmCacheOptions {
  /**
   * Tag cached data so it can be invalidated with revalidateTag/updateTag.
   */
  tags?: readonly string[];
  /**
   * Path tags let revalidatePath invalidate data tied to a route.
   */
  paths?: readonly string[];
  /**
   * Time in seconds before the entry becomes stale. False means no TTL.
   */
  revalidate?: number | false;
}

/** An entry started with `startWriteAsync`, stored by `commit` or abandoned by `release`. */
export interface FarmCacheWrite {
  commit<T>(key: string, value: T): Promise<FarmCacheEntry<T> | undefined>;
  release(): void;
}

export interface FarmCacheSetOptions extends FarmCacheOptions {
  createdAt?: number;
}

export type FarmCacheInvalidationTarget =
  | { key: RouteDataCacheKey }
  | { path: string }
  | { tag: string };

/**
 * A regular Farm cache key carrying the data shape stored under that key.
 *
 * The brand exists only in TypeScript. At runtime the value remains the
 * original string or structured array, so all existing cache APIs continue to
 * accept untyped keys. `__farmDefinedCacheKeyData` is reserved for Farm's type
 * system and must not be declared by application types.
 */
export type DefinedCacheKey<TData, TKey extends RouteDataCacheKey = RouteDataCacheKey> = TKey & {
  /** @internal Reserved type-only brand shared by the ESM and CommonJS declarations. */
  readonly __farmDefinedCacheKeyData: TData;
};

export type CacheKeyFactory<
  TData,
  TArguments extends readonly unknown[],
  TKey extends RouteDataCacheKey = RouteDataCacheKey,
> = (...args: TArguments) => DefinedCacheKey<TData, TKey>;

export type InferCacheKeyData<TKey> =
  TKey extends DefinedCacheKey<infer TData, RouteDataCacheKey> ? TData : unknown;

/**
 * Optionally add a data type to an existing string/array cache-key factory.
 *
 * This helper does not introduce a new runtime key representation. Calling the
 * returned factory produces the exact key returned by `factory`.
 */
export function defineCacheKey<TData>() {
  return <const TArguments extends readonly unknown[], const TKey extends RouteDataCacheKey>(
    factory: (...args: TArguments) => TKey,
  ): CacheKeyFactory<TData, TArguments, TKey> => {
    if (typeof factory !== "function") {
      throw new TypeError("defineCacheKey expects a key factory function.");
    }

    return ((...args: TArguments) => {
      const key = factory(...args);
      if (typeof key !== "string" && !Array.isArray(key)) {
        throw new TypeError(
          "A defined cache key factory must return a string or structured array.",
        );
      }
      return key as DefinedCacheKey<TData, TKey>;
    }) as CacheKeyFactory<TData, TArguments, TKey>;
  };
}

export interface FarmCacheEntry<T = unknown> {
  key: string;
  value: T;
  tags: readonly string[];
  /**
   * Adapter tag versions captured before the cached value was produced.
   * A later version makes the entry stale across every server instance.
   */
  tagVersions?: Readonly<Record<string, number>>;
  createdAt: number;
  createdVersion?: number;
  revalidate?: number | false;
  /**
   * Epoch milliseconds after which no reader can use the entry, so shared
   * storage may drop it. Set for entries with a finite `revalidate`, and for PPR shells
   * stored through an adapter (see {@link PPR_SHELL_ADAPTER_TTL_SECONDS}).
   * Adapters with native expiry (Redis PX, unstorage `ttl`) should honor it.
   */
  expiresAt?: number;
}

interface InternalFarmCacheEntry<T = unknown> {
  key: string;
  value: T;
  tags: Set<string>;
  tagVersions?: Readonly<Record<string, number>>;
  createdAt: number;
  createdVersion: number;
  revalidate?: number | false;
}

/**
 * Asynchronous persistence contract used by distributed Farm caches.
 *
 * Implementations are responsible for serializing cache entries and making
 * tag version updates atomic when the backing service supports it.
 */
export interface FarmCacheAdapter {
  readonly name?: string;
  get<T = unknown>(key: string): Promise<FarmCacheEntry<T> | null | undefined>;
  set<T = unknown>(key: string, entry: FarmCacheEntry<T>): Promise<void>;
  delete(key: string): Promise<void>;
  /** Remove the entries whose key starts with `keyPrefix`: those of this app's namespace. */
  clear?(keyPrefix?: string): Promise<void>;
  getTagVersions?(tags: readonly string[]): Promise<Readonly<Record<string, number>>>;
  invalidateTags?(tags: readonly string[]): Promise<void>;
  /** Atomically acquire a short-lived regeneration lease. */
  acquireLease?(key: string, ttlMs: number): Promise<string | null | undefined>;
  /** Release the lease only when the supplied ownership token still matches. */
  releaseLease?(key: string, token: string): Promise<void>;
}

export interface FarmClientCacheUserConfig {
  /**
   * Module path, relative to the project root, whose default export is a
   * client cache adapter (`defineClientCacheAdapter`). The module is bundled
   * into the browser entry; the server never imports it.
   */
  adapter?: string;
  /** Extra version salt, typically a build or deploy id; entries persisted under another salt are dropped. */
  version?: string;
  /** Debounce for persisted write-behind flushes, in milliseconds. */
  flushDelayMs?: number;
}

export interface FarmCacheUserConfig {
  /** Shared cache implementation, for example a Redis-backed adapter. */
  adapter?: FarmCacheAdapter;
  /** Prefix isolating applications and deployments sharing one adapter. */
  namespace?: string;
  /** Maximum process-local entries retained in memory. @default 1024 */
  maxEntries?: number;
  /** Browser cache persistence; see the client cache adapter documentation. */
  client?: FarmClientCacheUserConfig;
  /**
   * Coordinate cache fills across processes when the adapter implements
   * acquireLease/releaseLease. Set false to disable.
   */
  lease?:
    | false
    | {
        ttlMs?: number;
        waitTimeoutMs?: number;
        pollIntervalMs?: number;
      };
}

export interface FarmCacheStorage {
  getItem<T = unknown>(key: string): Promise<T | null>;
  /** `options.ttl` is in seconds, matching unstorage drivers that support expiry. */
  setItem<T = unknown>(key: string, value: T, options?: { ttl?: number }): Promise<unknown>;
  removeItem(key: string): Promise<unknown>;
  /** Keys under `base`, as unstorage lists them; `clear` removes them one by one. */
  getKeys?(base?: string): Promise<string[]>;
  clear?(base?: string): Promise<unknown>;
}

export interface StorageFarmCacheAdapterOptions {
  /** Prefix used inside the supplied storage client. */
  base?: string;
}

/**
 * Adapt a Farm/unstorage-compatible key-value client to the cache contract.
 *
 * This is a portable baseline adapter. Provider-specific adapters should use
 * their atomic increment/transaction primitives for tag invalidation.
 */
export function storageCacheAdapter(
  storage: FarmCacheStorage,
  options: StorageFarmCacheAdapterOptions = {},
): FarmCacheAdapter {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
    throw new TypeError("storageCacheAdapter expects a compatible storage client.");
  }

  const base = normalizeCacheNamespace(options.base || "farm-cache");
  const entryKey = async (key: string) => `${base}:entry:${await encodeStorageKeySegment(key)}`;
  const tagKey = async (tag: string) => `${base}:tag:${await encodeStorageKeySegment(tag)}`;

  return {
    name: "storage",
    get: async <T>(key: string) => storage.getItem<FarmCacheEntry<T>>(await entryKey(key)),
    set: async <T>(key: string, entry: FarmCacheEntry<T>) => {
      const ttlMs = getFarmCacheEntryTtlMs(entry);
      if (ttlMs === undefined) {
        await storage.setItem(await entryKey(key), entry);
      } else {
        await storage.setItem(await entryKey(key), entry, { ttl: Math.ceil(ttlMs / 1000) });
      }
    },
    delete: async (key: string) => {
      await storage.removeItem(await entryKey(key));
    },
    // unstorage's clear(base) only empties drivers mounted below `base`, so on a store whose
    // driver is mounted at the root it removed nothing. Remove the listed keys instead, as
    // Farm's namespaced stores do.
    clear: storage.getKeys
      ? async () => {
          const keys = await storage.getKeys!(base);
          await Promise.all(keys.map((key) => storage.removeItem(key)));
        }
      : storage.clear
        ? async () => {
            await storage.clear!(base);
          }
        : undefined,
    getTagVersions: async (tags) => {
      const versions = await Promise.all(
        tags.map(async (tag) => {
          const value = await storage.getItem<number>(await tagKey(tag));
          return [tag, normalizeAdapterVersion(value)] as const;
        }),
      );
      return Object.fromEntries(versions);
    },
    invalidateTags: async (tags) => {
      await Promise.all(
        tags.map(async (tag) => {
          const key = await tagKey(tag);
          const current = normalizeAdapterVersion(await storage.getItem<number>(key));
          await storage.setItem(key, Math.max(Date.now(), current + 1));
        }),
      );
    },
  };
}

/**
 * Longest encoded key segment written as-is. Longer keys are hashed so they stay
 * under driver limits such as 255-byte file names and 512-byte Cloudflare KV keys.
 */
const MAX_STORAGE_KEY_SEGMENT_LENGTH = 200;

/**
 * Turn a cache key or tag into one storage-safe key segment.
 *
 * unstorage drops everything after `?` and folds `/`, `\` and repeated `:` into
 * one separator, so raw keys for `/a?x=1` and `/a?x=2` (or `/a/b` and `/a:b`)
 * would share one stored value. Percent-encoding removes every one of those
 * characters, and the hashed form carries a `:` that an encoded key cannot
 * contain, so distinct keys never map to the same storage key.
 */
async function encodeStorageKeySegment(value: string): Promise<string> {
  let encoded: string | undefined;
  try {
    encoded = encodeURIComponent(value);
  } catch {
    // Lone surrogates cannot be percent-encoded; the hash below still keeps them distinct.
  }
  if (encoded !== undefined && encoded.length <= MAX_STORAGE_KEY_SEGMENT_LENGTH) return encoded;
  // JSON.stringify escapes lone surrogates, so TextEncoder never folds two keys together.
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  let hex = "";
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");
  return `sha256:${hex}`;
}

/**
 * How long a stale entry stays readable in shared storage: one more revalidate
 * window, and never less than this, so stale-while-revalidate readers and an
 * entry written already stale (an ISR page seeded from an old file) still find it.
 */
const MIN_STALE_RETENTION_MS = 60_000;

/**
 * How long a PPR shell without `revalidate` stays in a shared cache adapter. Every query
 * string variant stores its own shell, so without an expiry they would pile up forever.
 */
export const PPR_SHELL_ADAPTER_TTL_SECONDS = 86_400;

function getFarmCacheEntryExpiresAt(
  createdAt: number,
  revalidate: number | false | undefined,
  now = Date.now(),
): number | undefined {
  if (typeof revalidate !== "number") return undefined;
  const revalidateMs = revalidate * 1000;
  return Math.max(createdAt + revalidateMs, now) + Math.max(revalidateMs, MIN_STALE_RETENTION_MS);
}

/**
 * Remaining lifetime of an entry in shared storage, or undefined when it never
 * expires on its own. Always at least 1ms so an expiry is never sent as "no expiry".
 */
function getFarmCacheEntryTtlMs(
  entry: Pick<FarmCacheEntry, "expiresAt">,
  now = Date.now(),
): number | undefined {
  if (typeof entry.expiresAt !== "number" || !Number.isFinite(entry.expiresAt)) return undefined;
  return Math.max(1, Math.ceil(entry.expiresAt - now));
}

export interface GetFarmCacheEntryOptions {
  allowStale?: boolean;
  now?: number;
}

interface FarmCacheStaleEntry {
  tags: Iterable<string>;
  createdAt: number;
  createdVersion?: number;
  revalidate?: number | false;
}

interface FarmCacheValue<T> {
  value: T;
  createdAt: number;
}

/**
 * How long this process may reuse what it read from a shared adapter. Other servers write to
 * the adapter too, and nothing tells this one, so each copy has to be read again soon.
 */
const ADAPTER_READ_REUSE_MS = 1_000;

function isAdapterReadRecent(readAt: number): boolean {
  const age = Date.now() - readAt;
  // A clock that was set back must not keep a copy for longer.
  return age >= 0 && age < ADAPTER_READ_REUSE_MS;
}

interface RequestTagVersions {
  versions: Map<string, number>;
  epoch: number;
  readAt: number;
}

// One in-flight read per adapter tag, so parallel queries share it, then it is dropped.
// A resolved version is kept only for the current request: the next request must see
// another server's revalidateTag.
const tagVersionReads = new WeakMap<FarmCacheAdapter, Map<string, Promise<number>>>();
const tagVersionEpoch = new WeakMap<FarmCacheAdapter, number>();
const requestTagVersions = new WeakMap<Request, WeakMap<FarmCacheAdapter, RequestTagVersions>>();

/**
 * The versions this request read before. A streaming request can run for hours, so they start
 * over after a moment, and as soon as any request of this process revalidates a tag.
 */
function tagVersionsForRequest(request: Request, adapter: FarmCacheAdapter): Map<string, number> {
  let byAdapter = requestTagVersions.get(request);
  if (!byAdapter) requestTagVersions.set(request, (byAdapter = new WeakMap()));
  const epoch = tagVersionEpoch.get(adapter) ?? 0;
  const known = byAdapter.get(adapter);
  if (known && known.epoch === epoch && isAdapterReadRecent(known.readAt)) return known.versions;
  const versions = new Map<string, number>();
  byAdapter.set(adapter, { versions, epoch, readAt: Date.now() });
  return versions;
}

/** Nobody may use a version read before now: of `physicalTags`, or of any tag. */
function dropTagVersionReads(adapter: FarmCacheAdapter, physicalTags?: readonly string[]): void {
  tagVersionEpoch.set(adapter, (tagVersionEpoch.get(adapter) ?? 0) + 1);
  const inflight = tagVersionReads.get(adapter);
  if (!physicalTags) inflight?.clear();
  else for (const tag of physicalTags) inflight?.delete(tag);
}

const ADAPTER_FAILURE_LOG_INTERVAL_MS = 30_000;
let lastAdapterFailureLog = Number.NEGATIVE_INFINITY;

/** One line now and then: a store that is down fails every request. */
function logAdapterFailure(name: string | undefined, error: unknown): void {
  const now = Date.now();
  if (Math.abs(now - lastAdapterFailureLog) < ADAPTER_FAILURE_LOG_INTERVAL_MS) return;
  lastAdapterFailureLog = now;
  console.error(
    `[Farm.js] The cache adapter${name ? ` "${name}"` : ""} failed. Values are computed again and not stored until it answers.`,
    error,
  );
}

/** Whether JSON takes a value. It leaves out functions and `undefined`, as a working store does. */
function isJsonValue(value: unknown): boolean {
  try {
    JSON.stringify(encodeCacheValue(value));
    return true;
  } catch {
    return false;
  }
}

export class FarmDataCache {
  private entries = new Map<string, InternalFarmCacheEntry>();
  /** Fills new readers may join; invalidating one of a fill's tags removes it. */
  private inflight = new Map<
    string,
    { promise: Promise<FarmCacheValue<unknown>>; tags: readonly string[] }
  >();
  /** Local entries by tag, so tag counts and pruning never scan unrelated entries. */
  private entriesByTag = new Map<string, Set<InternalFarmCacheEntry>>();
  private invalidatedTagVersions = new Map<string, number>();
  private activeGenerations = new Set<{ tags: ReadonlySet<string>; createdVersion: number }>();
  /**
   * Adapter entries this process read a moment ago. A hit still checks tag versions, so another
   * server's revalidateTag is visible at once; an entry it deleted or replaced is read again
   * after ADAPTER_READ_REUSE_MS. Entries this process writes are not kept: the adapter may store
   * them in another form (a class instance as plain data), and every read has to answer the same.
   */
  private adapterMemory = new Map<string, { entry: FarmCacheEntry; readAt: number }>();
  /** Counts writes, so a read that started before one is not remembered after it. */
  private adapterWrites = 0;
  private version = 0;
  private generation = 0;
  private adapter?: FarmCacheAdapter;
  private namespace = "farm";
  private local = true;
  private maxEntries = 1_024;
  private config: FarmCacheUserConfig = {};
  /** PPR shells, kept apart so query-string variants never evict app entries. */
  private shells?: FarmDataCache;
  private isShellCache = false;
  private lease = {
    enabled: true,
    ttlMs: 10_000,
    waitTimeoutMs: 10_000,
    pollIntervalMs: 25,
  };

  constructor(config: FarmCacheUserConfig = {}) {
    this.configure(config);
  }

  configure(config: FarmCacheUserConfig = {}): void {
    this.config = config;
    this.shells?.configure(config);
    this.generation++;
    this.entries.clear();
    this.entriesByTag.clear();
    this.adapterMemory.clear();
    this.inflight.clear();
    this.invalidatedTagVersions.clear();
    this.activeGenerations.clear();
    this.version = 0;
    this.adapter = config.adapter;
    this.namespace = normalizeCacheNamespace(config.namespace || "farm");
    this.local = !config.adapter;
    this.maxEntries = normalizePositiveInteger(config.maxEntries, 1_024, "cache.maxEntries");
    this.lease =
      config.lease === false
        ? { ...this.lease, enabled: false }
        : {
            enabled: true,
            ttlMs: normalizePositiveDuration(config.lease?.ttlMs, 10_000, "cache.lease.ttlMs"),
            waitTimeoutMs: normalizePositiveDuration(
              config.lease?.waitTimeoutMs,
              10_000,
              "cache.lease.waitTimeoutMs",
            ),
            pollIntervalMs: normalizePositiveDuration(
              config.lease?.pollIntervalMs,
              25,
              "cache.lease.pollIntervalMs",
            ),
          };
  }

  /**
   * Where PPR shells live: the same adapter and namespace, so path and tag invalidation
   * reaches them, but their own in-memory LRU of `maxEntries`.
   * @internal
   */
  get pprShellCache(): FarmDataCache {
    if (this.isShellCache) return this;
    if (!this.shells) {
      this.shells = new FarmDataCache(this.config);
      this.shells.isShellCache = true;
    }
    return this.shells;
  }

  get adapterName(): string {
    return this.adapter?.name || (this.adapter ? "custom" : "memory");
  }

  get hasAdapter(): boolean {
    return this.adapter !== undefined;
  }

  get size(): number {
    return this.entries.size;
  }

  get<T>(key: string, options: GetFarmCacheEntryOptions = {}): T | undefined {
    return this.getEntry<T>(key, options)?.value;
  }

  getEntry<T = unknown>(
    key: string,
    options: GetFarmCacheEntryOptions = {},
  ): FarmCacheEntry<T> | undefined {
    const entry = this.entries.get(key) as InternalFarmCacheEntry<T> | undefined;
    if (!entry) {
      emitFarmEvent({ type: "cache.miss", key });
      return undefined;
    }

    const stale = this.isStale(entry, options.now);
    if (stale) {
      emitFarmEvent({
        type: "cache.stale",
        key,
        tags: Array.from(entry.tags),
        revalidate: entry.revalidate,
      });
    }

    if (!options.allowStale && stale) {
      emitFarmEvent({ type: "cache.miss", key, reason: "stale" });
      return undefined;
    }

    this.touchEntry(key, entry);

    emitFarmEvent({
      type: "cache.hit",
      key,
      tags: Array.from(entry.tags),
      revalidate: entry.revalidate,
      stale,
    });

    return this.toPublicEntry(entry);
  }

  async getEntryAsync<T = unknown>(
    key: string,
    options: GetFarmCacheEntryOptions = {},
  ): Promise<FarmCacheEntry<T> | undefined> {
    return (await this.lookUpEntry<T>(key, options)).entry;
  }

  /**
   * An entry, or whether the adapter failed to answer. That counts as a miss: a store that is
   * down makes the app compute its values again, and does not take it down as well.
   */
  private async lookUpEntry<T>(
    key: string,
    options: GetFarmCacheEntryOptions = {},
  ): Promise<{ entry?: FarmCacheEntry<T>; adapterFailed?: boolean }> {
    if (this.local) {
      const localEntry = this.getEntry<T>(key, options);
      if (localEntry) return { entry: localEntry };
    }

    if (!this.adapter) {
      return this.local ? {} : { entry: this.getEntry<T>(key, options) };
    }

    try {
      return { entry: await this.readAdapterEntry<T>(this.adapter, key, options) };
    } catch (error) {
      this.reportAdapterFailure("get", key, error);
      return { adapterFailed: true };
    }
  }

  private async readAdapterEntry<T>(
    adapter: FarmCacheAdapter,
    key: string,
    options: GetFarmCacheEntryOptions,
  ): Promise<FarmCacheEntry<T> | undefined> {
    const remembered = await this.matchAdapterMemory<T>(key, options);
    if (remembered) return remembered;

    const generation = this.generation;
    const namespace = this.namespace;
    const writes = this.adapterWrites;
    // From the start: what a slow adapter answers can be as old as the request for it.
    const readAt = Date.now();
    const entry = await adapter.get<T>(`${namespace}:entry:${key}`);
    if (generation !== this.generation) return undefined;
    if (!entry || isForeignAdapterEntry(entry, key)) {
      this.adapterMemory.delete(key);
      emitFarmEvent({ type: "cache.miss", key, ...(entry ? { reason: "key-mismatch" } : {}) });
      return undefined;
    }

    assertFarmCacheEntry(entry, key);
    if (typeof entry.expiresAt === "number" && entry.expiresAt <= (options.now ?? Date.now())) {
      // Adapters without native expiry keep expired entries until something removes them.
      this.adapterMemory.delete(key);
      emitFarmEvent({ type: "cache.miss", key, reason: "expired" });
      try {
        await adapter.delete(`${namespace}:entry:${key}`);
      } catch (error) {
        emitFarmEvent({ type: "cache.error", key, operation: "delete", error });
      }
      return undefined;
    }
    const stale = await this.isAdapterEntryStale(entry, options.now, adapter, namespace);
    if (generation !== this.generation) return undefined;
    if (stale) {
      emitFarmEvent({
        type: "cache.stale",
        key,
        tags: [...entry.tags],
        revalidate: entry.revalidate,
      });
      if (!options.allowStale) {
        emitFarmEvent({ type: "cache.miss", key, reason: "stale" });
        return undefined;
      }
    }

    emitFarmEvent({
      type: "cache.hit",
      key,
      tags: [...entry.tags],
      revalidate: entry.revalidate,
      stale,
    });

    const read = { ...entry, key, value: decodeCacheValue(entry.value) };
    if (this.local && !stale) {
      this.hydrateLocalEntry(read);
    }
    if (!stale && writes === this.adapterWrites) {
      this.rememberAdapterEntry(read, readAt);
    }
    return { ...read };
  }

  set<T>(key: string, value: T, options: FarmCacheSetOptions = {}): FarmCacheEntry<T> {
    const revalidate = normalizeRevalidate(options.revalidate);
    const tags = new Set<string>();
    for (const tag of options.tags ?? []) {
      tags.add(normalizeCacheTag(tag));
    }
    for (const routePath of options.paths ?? []) {
      tags.add(createPathCacheTag(routePath));
    }

    const entry: InternalFarmCacheEntry<T> = {
      key,
      value,
      tags,
      tagVersions: undefined,
      createdAt: options.createdAt ?? Date.now(),
      createdVersion: ++this.version,
      revalidate,
    };

    this.storeLocalEntry(entry);
    emitFarmEvent({
      type: "cache.set",
      key,
      tags: Array.from(tags),
      revalidate: entry.revalidate,
    });
    return this.toPublicEntry(entry);
  }

  async setAsync<T>(
    key: string,
    value: T,
    options: FarmCacheSetOptions = {},
    tagVersions?: Readonly<Record<string, number>>,
  ): Promise<FarmCacheEntry<T>> {
    // Without `bestEffort`, a write either stores the entry or rejects.
    return (await this.writeAsync(key, value, options, tagVersions))!;
  }

  /**
   * Start an entry whose value is produced outside the cache, such as a rendered PPR shell.
   * As for a `getOrSet` producer, an invalidation of its tags or paths between now and `commit`
   * leaves the stored entry stale, so the next read regenerates it instead of serving a value
   * read before the change. Call `release()` on every path that does not commit (it is safe to
   * call after `commit`). When the adapter fails, nothing is stored and `commit` returns undefined.
   */
  async startWriteAsync(options: FarmCacheSetOptions = {}): Promise<FarmCacheWrite> {
    const tags = Array.from(normalizeCacheOptionsTags(options));
    const generation = this.generation;
    const activeGeneration = { tags: new Set(tags), createdVersion: this.version };
    this.activeGenerations.add(activeGeneration);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeGenerations.delete(activeGeneration);
      this.pruneInvalidatedTagVersions(activeGeneration.tags);
    };
    let tagVersions: Readonly<Record<string, number>> | undefined;
    try {
      tagVersions = await this.getAdapterTagVersions(tags);
    } catch (error) {
      release();
      this.reportAdapterFailure("get", undefined, error);
    }
    return {
      commit: async <T>(key: string, value: T) => {
        try {
          if (released || generation !== this.generation) return undefined;
          return await this.writeAsync(
            key,
            value,
            options,
            tagVersions,
            activeGeneration.createdVersion,
            true,
          );
        } finally {
          release();
        }
      },
      release,
    };
  }

  /**
   * Store an entry. With `bestEffort`, for a value that is served either way, an adapter that
   * fails is reported and the result is undefined. A value that JSON cannot hold still rejects:
   * that is a mistake in the app, and no store would take it.
   */
  private async writeAsync<T>(
    key: string,
    value: T,
    options: FarmCacheSetOptions,
    tagVersions?: Readonly<Record<string, number>>,
    createdVersion?: number,
    bestEffort = false,
  ): Promise<FarmCacheEntry<T> | undefined> {
    const revalidate = normalizeRevalidate(options.revalidate);
    const tags = normalizeCacheOptionsTags(options);
    const capturedVersions =
      tagVersions ?? (await this.getAdapterTagVersions(Array.from(tags.values())));
    const createdAt = options.createdAt ?? Date.now();
    const expiresAt =
      getFarmCacheEntryExpiresAt(createdAt, revalidate) ??
      (this.isShellCache && this.adapter
        ? createdAt + PPR_SHELL_ADAPTER_TTL_SECONDS * 1000
        : undefined);
    const entry: FarmCacheEntry<T> = {
      key,
      value,
      tags: Array.from(tags),
      tagVersions: capturedVersions,
      createdAt,
      createdVersion: createdVersion ?? ++this.version,
      revalidate,
      ...(expiresAt === undefined ? {} : { expiresAt }),
    };

    if (this.local) {
      this.hydrateLocalEntry(entry);
    }
    if (this.adapter) {
      this.forgetAdapterEntry(key);
      try {
        await this.adapter.set(this.createAdapterKey(key), {
          ...entry,
          value: encodeCacheValue(value),
        });
      } catch (error) {
        if (!bestEffort || !isJsonValue(value)) throw error;
        this.reportAdapterFailure("set", key, error);
        return undefined;
      } finally {
        this.forgetAdapterEntry(key);
      }
    }

    emitFarmEvent({
      type: "cache.set",
      key,
      tags: [...entry.tags],
      revalidate: entry.revalidate,
    });
    return entry;
  }

  delete(key: string): boolean {
    const deleted = this.deleteLocalEntry(key);
    this.forgetAdapterEntry(key);
    emitFarmEvent({ type: "cache.delete", key, deleted });
    return deleted;
  }

  async deleteAsync(key: string): Promise<boolean> {
    const deleted = this.deleteLocalEntry(key);
    this.forgetAdapterEntry(key);
    if (this.adapter) {
      try {
        await this.adapter.delete(this.createAdapterKey(key));
      } finally {
        this.forgetAdapterEntry(key);
      }
    }
    emitFarmEvent({ type: "cache.delete", key, deleted: this.adapter ? true : deleted });
    return this.adapter ? true : deleted;
  }

  clear(): void {
    const count = this.entries.size + (this.shells?.resetLocal() ?? 0);
    this.resetLocal();
    emitFarmEvent({ type: "cache.clear", count });
  }

  private resetLocal(): number {
    const count = this.entries.size;
    this.generation++;
    this.entries.clear();
    this.entriesByTag.clear();
    this.adapterMemory.clear();
    this.inflight.clear();
    this.invalidatedTagVersions.clear();
    this.activeGenerations.clear();
    this.version = 0;
    return count;
  }

  async clearAsync(): Promise<void> {
    this.clear();
    const adapter = this.adapter;
    if (!adapter?.clear) return;
    try {
      await adapter.clear(`${this.namespace}:entry:`);
    } finally {
      // Entries and tag versions read while the adapter was being cleared.
      this.forgetAdapterReads();
      this.shells?.forgetAdapterReads();
      dropTagVersionReads(adapter);
    }
  }

  isStale(entry: FarmCacheStaleEntry, now = Date.now()): boolean {
    if (
      typeof entry.revalidate === "number" &&
      entry.revalidate >= 0 &&
      now - entry.createdAt >= entry.revalidate * 1000
    ) {
      return true;
    }

    for (const tag of entry.tags) {
      const invalidatedVersion = this.invalidatedTagVersions.get(normalizeCacheTag(tag));
      if (
        typeof invalidatedVersion === "number" &&
        typeof entry.createdVersion === "number" &&
        invalidatedVersion > entry.createdVersion
      ) {
        return true;
      }
    }

    return false;
  }

  async isStaleAsync(entry: FarmCacheEntry, now = Date.now()): Promise<boolean> {
    if (this.adapter) {
      return this.isAdapterEntryStale(entry, now);
    }
    return this.isStale(entry, now);
  }

  revalidateTag(
    tag: string,
    options: { source?: "revalidateTag" | "updateTag"; profile?: RevalidateTagProfile } = {},
  ): number {
    const normalized = normalizeCacheTag(tag);
    const count = this.invalidateTag(normalized) + (this.shells?.invalidateTag(normalized) ?? 0);
    emitFarmEvent(
      options.source === "updateTag"
        ? { type: "cache.updateTag", tag: normalized, count }
        : { type: "cache.revalidateTag", tag: normalized, profile: options.profile, count },
    );
    return count;
  }

  async revalidateTagAsync(
    tag: string,
    options: { source?: "revalidateTag" | "updateTag"; profile?: RevalidateTagProfile } = {},
  ): Promise<number> {
    const normalized = normalizeCacheTag(tag);
    const count = this.invalidateTag(normalized) + (this.shells?.invalidateTag(normalized) ?? 0);
    await this.invalidateAdapterTags([this.createAdapterTag(normalized)]);
    emitFarmEvent(
      options.source === "updateTag"
        ? { type: "cache.updateTag", tag: normalized, count }
        : { type: "cache.revalidateTag", tag: normalized, profile: options.profile, count },
    );
    return count;
  }

  revalidatePath(routePath: string): number {
    const normalizedPath = normalizeRevalidatePath(routePath);
    const pathTag = createPathCacheTag(normalizedPath);
    const pprCount =
      this.countEntriesForTags([pathTag, "ppr"]) +
      (this.shells?.countEntriesForTags([pathTag, "ppr"]) ?? 0);
    const count = this.invalidateTag(pathTag) + (this.shells?.invalidateTag(pathTag) ?? 0);
    emitFarmEvent({ type: "cache.revalidatePath", path: normalizedPath, count });

    if (pprCount > 0) {
      emitFarmEvent({
        type: "ppr.shell.invalidated",
        route: normalizedPath,
        reason: "revalidatePath",
        count: pprCount,
      });
    }

    return count;
  }

  async revalidatePathAsync(routePath: string): Promise<number> {
    const normalizedPath = normalizeRevalidatePath(routePath);
    const pathTag = createPathCacheTag(normalizedPath);
    const pprCount =
      this.countEntriesForTags([pathTag, "ppr"]) +
      (this.shells?.countEntriesForTags([pathTag, "ppr"]) ?? 0);
    const count = this.invalidateTag(pathTag) + (this.shells?.invalidateTag(pathTag) ?? 0);
    await this.invalidateAdapterTags([this.createAdapterTag(pathTag)]);
    emitFarmEvent({ type: "cache.revalidatePath", path: normalizedPath, count });

    if (pprCount > 0) {
      emitFarmEvent({
        type: "ppr.shell.invalidated",
        route: normalizedPath,
        reason: "revalidatePath",
        count: pprCount,
      });
    }

    return count;
  }

  async getOrSet<T>(
    key: string,
    producer: () => Promise<T> | T,
    options: FarmCacheOptions = {},
  ): Promise<T> {
    return (await this.getOrSetResult(key, producer, options)).value;
  }

  /**
   * `getOrSet`, plus the timestamp of the entry that served the value.
   * Callers used to load the entry again only for `createdAt`.
   */
  async getOrSetResult<T>(
    key: string,
    producer: () => Promise<T> | T,
    options: FarmCacheOptions = {},
  ): Promise<FarmCacheValue<T>> {
    normalizeRevalidate(options.revalidate);
    const { entry: cached, adapterFailed } = await this.lookUpEntry<T>(key);
    if (cached) {
      return { value: cached.value, createdAt: cached.createdAt };
    }

    const inflight = this.inflight.get(key);
    if (inflight) {
      emitFarmEvent({ type: "cache.dedupe", key });
      return inflight.promise as Promise<FarmCacheValue<T>>;
    }

    const tags = Array.from(normalizeCacheOptionsTags(options));
    const generation = this.generation;
    // Without an answer to the read, do not wait for the adapter three more times.
    const promise = (
      adapterFailed
        ? Promise.resolve()
            .then(producer)
            .then((value) => ({ value, createdAt: Date.now() }))
        : this.fillCacheEntry(key, producer, options, tags, generation)
    )
      .catch((error) => {
        emitFarmEvent({ type: "cache.error", key, operation: "set", error });
        throw error;
      })
      .finally(() => {
        if (this.inflight.get(key)?.promise === promise) {
          this.inflight.delete(key);
        }
      });

    this.inflight.set(key, { promise, tags });
    return promise;
  }

  private async fillCacheEntry<T>(
    key: string,
    producer: () => Promise<T> | T,
    options: FarmCacheOptions,
    tags: readonly string[],
    generation: number,
  ): Promise<FarmCacheValue<T>> {
    const adapter = this.adapter;
    const namespace = this.namespace;
    const lease = { ...this.lease };
    const leaseKey = `${namespace}:lease:${key}`;
    let leaseToken: string | null | undefined;
    let adapterFailed = false;

    if (adapter?.acquireLease && adapter.releaseLease && lease.enabled) {
      try {
        leaseToken = await adapter.acquireLease(leaseKey, lease.ttlMs);
        if (!leaseToken) {
          const shared = await this.waitForAdapterEntry<T>(
            key,
            adapter,
            namespace,
            lease,
            generation,
          );
          if (shared) {
            emitFarmEvent({ type: "cache.dedupe", key });
            return { value: shared.value, createdAt: shared.createdAt };
          }
          if (generation === this.generation) {
            leaseToken = await adapter.acquireLease(leaseKey, lease.ttlMs);
          }
        }
      } catch (error) {
        adapterFailed = true;
        this.reportAdapterFailure("get", key, error);
      }
    }

    const initialCreatedVersion = this.version;
    const activeGeneration = {
      tags: new Set(tags),
      createdVersion: initialCreatedVersion,
    };
    this.activeGenerations.add(activeGeneration);

    try {
      let initialTagVersions: Readonly<Record<string, number>> = {};
      if (!adapterFailed) {
        try {
          initialTagVersions = await this.getAdapterTagVersions(tags, adapter, namespace);
        } catch (error) {
          adapterFailed = true;
          this.reportAdapterFailure("get", key, error);
        }
      }
      const value = await producer();
      // Without the versions from before, an entry could hide an invalidation, so none is stored.
      if (adapterFailed) return { value, createdAt: Date.now() };
      let createdAt: number | undefined;
      if (generation === this.generation) {
        const stored = await this.writeAsync(
          key,
          value,
          options,
          initialTagVersions,
          initialCreatedVersion,
          true,
        );
        createdAt = stored?.createdAt ?? Date.now();
      }
      // The cache was reconfigured while the value was produced, so this result was not stored.
      // A stale entry left behind still owns the timestamp, matching a follow-up allowStale read.
      if (createdAt === undefined) {
        createdAt =
          (await this.getEntryAsync<T>(key, { allowStale: true }))?.createdAt ?? Date.now();
      }
      return { value, createdAt };
    } finally {
      this.activeGenerations.delete(activeGeneration);
      this.pruneInvalidatedTagVersions(activeGeneration.tags);
      if (leaseToken && adapter?.releaseLease) {
        try {
          await adapter.releaseLease(leaseKey, leaseToken);
        } catch (error) {
          emitFarmEvent({ type: "cache.error", key, operation: "set", error });
        }
      }
    }
  }

  private async waitForAdapterEntry<T>(
    key: string,
    adapter: FarmCacheAdapter,
    namespace: string,
    lease: typeof this.lease,
    generation: number,
  ): Promise<FarmCacheEntry<T> | undefined> {
    const deadline = Date.now() + lease.waitTimeoutMs;
    while (Date.now() < deadline) {
      await delay(lease.pollIntervalMs);
      if (generation !== this.generation) return undefined;
      const entry = await adapter.get<T>(`${namespace}:entry:${key}`);
      if (generation !== this.generation) return undefined;
      if (!entry || isForeignAdapterEntry(entry, key)) {
        emitFarmEvent({ type: "cache.miss", key, ...(entry ? { reason: "key-mismatch" } : {}) });
        continue;
      }
      assertFarmCacheEntry(entry, key);
      const stale = await this.isAdapterEntryStale(entry, Date.now(), adapter, namespace);
      if (generation !== this.generation) return undefined;
      if (stale) {
        emitFarmEvent({
          type: "cache.stale",
          key,
          tags: [...entry.tags],
          revalidate: entry.revalidate,
        });
        emitFarmEvent({ type: "cache.miss", key, reason: "stale" });
      } else {
        emitFarmEvent({
          type: "cache.hit",
          key,
          tags: [...entry.tags],
          revalidate: entry.revalidate,
          stale: false,
        });
        return { ...entry, key, value: decodeCacheValue(entry.value) };
      }
    }
    return undefined;
  }

  private countEntriesForTags(tags: readonly [string, ...string[]]): number {
    let count = 0;
    for (const entry of this.entriesByTag.get(tags[0]) ?? []) {
      if (tags.every((tag) => entry.tags.has(tag))) {
        count++;
      }
    }
    return count;
  }

  private invalidateTag(normalizedTag: string): number {
    const count = this.entriesByTag.get(normalizedTag)?.size ?? 0;
    this.invalidatedTagVersions.delete(normalizedTag);
    this.invalidatedTagVersions.set(normalizedTag, ++this.version);
    this.forgetAdapterMemoryTag(normalizedTag);
    this.pruneInvalidatedTagVersions([normalizedTag]);
    // A running fill may have read the old data, so no later reader may join it. Remove it now:
    // the version set above can be pruned while the fill still awaits its lease release.
    for (const [key, fill] of this.inflight) {
      if (fill.tags.includes(normalizedTag)) this.inflight.delete(key);
    }
    return count;
  }

  private toPublicEntry<T>(entry: InternalFarmCacheEntry<T>): FarmCacheEntry<T> {
    return {
      key: entry.key,
      value: entry.value,
      tags: Array.from(entry.tags),
      tagVersions: entry.tagVersions,
      createdAt: entry.createdAt,
      createdVersion: entry.createdVersion,
      revalidate: entry.revalidate,
    };
  }

  private hydrateLocalEntry<T>(entry: FarmCacheEntry<T>): void {
    this.storeLocalEntry({
      key: entry.key,
      value: entry.value,
      tags: new Set(entry.tags.map(normalizeCacheTag)),
      tagVersions: entry.tagVersions,
      createdAt: entry.createdAt,
      createdVersion: entry.createdVersion ?? ++this.version,
      revalidate: normalizeRevalidate(entry.revalidate),
    });
  }

  private touchEntry(key: string, entry: InternalFarmCacheEntry): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  private storeLocalEntry(entry: InternalFarmCacheEntry): void {
    const removed: InternalFarmCacheEntry[] = [];
    const replaced = this.detachLocalEntry(entry.key);
    if (replaced) removed.push(replaced);
    this.entries.set(entry.key, entry);
    for (const tag of entry.tags) {
      let tagged = this.entriesByTag.get(tag);
      if (!tagged) this.entriesByTag.set(tag, (tagged = new Set()));
      tagged.add(entry);
    }

    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      removed.push(this.detachLocalEntry(oldestKey)!);
    }
    // Only tags of entries that left the cache can lose their last stale dependent.
    for (const removedEntry of removed) this.pruneInvalidatedTagVersions(removedEntry.tags);
  }

  private deleteLocalEntry(key: string): boolean {
    const entry = this.detachLocalEntry(key);
    if (!entry) return false;
    this.pruneInvalidatedTagVersions(entry.tags);
    return true;
  }

  private detachLocalEntry(key: string): InternalFarmCacheEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    for (const tag of entry.tags) {
      const tagged = this.entriesByTag.get(tag);
      if (!tagged) continue;
      tagged.delete(entry);
      if (tagged.size === 0) this.entriesByTag.delete(tag);
    }
    return entry;
  }

  /**
   * Drop invalidation versions that no local entry or active fill can be stale against.
   * Callers pass only the tags whose dependents just changed, so the cost is bounded by
   * the entries sharing those tags rather than by the whole cache.
   */
  private pruneInvalidatedTagVersions(tags: Iterable<string>): void {
    tags: for (const tag of tags) {
      const invalidatedVersion = this.invalidatedTagVersions.get(tag);
      if (invalidatedVersion === undefined) continue;
      for (const entry of this.entriesByTag.get(tag) ?? []) {
        if (entry.createdVersion < invalidatedVersion) continue tags;
      }
      for (const generation of this.activeGenerations) {
        if (generation.tags.has(tag) && generation.createdVersion < invalidatedVersion)
          continue tags;
      }
      this.invalidatedTagVersions.delete(tag);
    }
  }

  private reportAdapterFailure(
    operation: "get" | "set",
    key: string | undefined,
    error: unknown,
  ): void {
    emitFarmEvent({ type: "cache.error", key, operation, error });
    logAdapterFailure(this.adapter?.name, error);
  }

  private createAdapterKey(key: string): string {
    return `${this.namespace}:entry:${key}`;
  }

  private rememberAdapterEntry(entry: FarmCacheEntry, readAt: number): void {
    this.adapterMemory.delete(entry.key);
    this.adapterMemory.set(entry.key, { entry, readAt });
    while (this.adapterMemory.size > this.maxEntries) {
      const oldest = this.adapterMemory.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.adapterMemory.delete(oldest);
    }
  }

  /** Called before and after a write: a read can start while the write is on its way. */
  private forgetAdapterEntry(key: string): void {
    this.adapterWrites++;
    this.adapterMemory.delete(key);
  }

  private forgetAdapterReads(): void {
    this.adapterWrites++;
    this.adapterMemory.clear();
  }

  private forgetAdapterMemoryTag(tag: string): void {
    if (this.adapterMemory.size === 0) return;
    for (const [key, { entry }] of this.adapterMemory) {
      if (entry.tags.includes(tag)) this.adapterMemory.delete(key);
    }
  }

  /**
   * A fresh entry this process read a moment ago. Tag versions are still read, so a shared
   * adapter stays the source of truth for invalidation. An older, stale or expired copy is
   * dropped and the caller reads the adapter, which may have a newer value from another server.
   */
  private async matchAdapterMemory<T>(
    key: string,
    options: GetFarmCacheEntryOptions,
  ): Promise<FarmCacheEntry<T> | undefined> {
    const remembered = this.adapterMemory.get(key);
    if (!remembered) return undefined;
    const hot = remembered.entry as FarmCacheEntry<T>;
    const now = options.now ?? Date.now();
    if (
      !isAdapterReadRecent(remembered.readAt) ||
      (typeof hot.expiresAt === "number" && hot.expiresAt <= now)
    ) {
      this.adapterMemory.delete(key);
      return undefined;
    }
    const stale = await this.isAdapterEntryStale(hot, now);
    // Cleared, deleted or replaced meanwhile.
    if (this.adapterMemory.get(key) !== remembered) return undefined;
    this.adapterMemory.delete(key);
    if (stale) return undefined;
    this.adapterMemory.set(key, remembered);
    emitFarmEvent({
      type: "cache.hit",
      key,
      tags: [...hot.tags],
      revalidate: hot.revalidate,
      stale: false,
    });
    return { ...hot, key };
  }

  private createAdapterTag(tag: string): string {
    return `${this.namespace}:tag:${tag}`;
  }

  /**
   * Bump the shared versions of these tags, so an entry captured with an older version is stale
   * on every server. An adapter without `invalidateTags` keeps each tag's version as an entry of
   * its own, through `get` and `set`.
   */
  private async invalidateAdapterTags(physicalTags: readonly string[]): Promise<void> {
    const adapter = this.adapter;
    if (!adapter) return;
    // Drop this request's snapshot before the bump is visible, so a read that starts now
    // cannot join a fetch from before the invalidation or reuse the old version.
    dropTagVersionReads(adapter, physicalTags);
    if (adapter.invalidateTags) {
      await adapter.invalidateTags(physicalTags);
      return;
    }
    await Promise.all(
      physicalTags.map(async (tag) => {
        const current = normalizeAdapterVersion((await adapter.get<number>(tag))?.value);
        const createdAt = Date.now();
        await adapter.set<number>(tag, {
          key: tag,
          value: Math.max(createdAt, current + 1),
          tags: [],
          createdAt,
          revalidate: false,
        });
      }),
    );
  }

  private async fetchAdapterTagVersions(
    adapter: FarmCacheAdapter,
    physicalTags: readonly string[],
  ): Promise<Readonly<Record<string, unknown>>> {
    if (adapter.getTagVersions) return adapter.getTagVersions(physicalTags);
    return Object.fromEntries(
      await Promise.all(
        physicalTags.map(async (tag) => [tag, (await adapter.get<number>(tag))?.value] as const),
      ),
    );
  }

  private async getAdapterTagVersions(
    tags: readonly string[],
    adapter = this.adapter,
    namespace = this.namespace,
  ): Promise<Readonly<Record<string, number>>> {
    if (!adapter || tags.length === 0) return {};

    const normalized = tags.map(normalizeCacheTag);
    const physicalTags = normalized.map((tag) => `${namespace}:tag:${tag}`);
    const request = _peekCurrentRequest();
    const remembered = request ? tagVersionsForRequest(request, adapter) : undefined;
    const epoch = tagVersionEpoch.get(adapter) ?? 0;
    let inflight = tagVersionReads.get(adapter);
    if (!inflight) tagVersionReads.set(adapter, (inflight = new Map()));

    const resolved = new Array<number>(physicalTags.length);
    const pending: Promise<void>[] = [];
    const missing: string[] = [];

    for (let index = 0; index < physicalTags.length; index++) {
      const physical = physicalTags[index]!;
      const cached = remembered?.get(physical);
      if (cached !== undefined) {
        resolved[index] = cached;
        continue;
      }
      const reading = inflight.get(physical);
      if (reading) {
        const at = index;
        pending.push(
          reading.then((version) => {
            resolved[at] = version;
          }),
        );
        continue;
      }
      missing.push(physical);
    }

    if (missing.length > 0) {
      const loading = this.fetchAdapterTagVersions(adapter, missing).then((versions) => {
        const values = new Map<string, number>();
        for (const physical of missing) {
          values.set(physical, normalizeAdapterVersion(versions[physical]));
        }
        return values;
      });
      for (const physical of missing) {
        const one = loading.then((versions) => versions.get(physical) ?? 0);
        inflight.set(physical, one);
        const drop = () => {
          if (inflight.get(physical) === one) inflight.delete(physical);
        };
        // The readers get a failure from `one`; this chain must not report it a second time.
        void one.then(drop, drop);
      }
      pending.push(
        loading.then((versions) => {
          for (let index = 0; index < physicalTags.length; index++) {
            const version = versions.get(physicalTags[index]!);
            if (version !== undefined) resolved[index] = version;
          }
        }),
      );
    }

    await Promise.all(pending);
    if (remembered && (tagVersionEpoch.get(adapter) ?? 0) === epoch) {
      for (let index = 0; index < physicalTags.length; index++) {
        const version = resolved[index];
        if (version !== undefined) remembered.set(physicalTags[index]!, version);
      }
    }
    return Object.fromEntries(normalized.map((tag, index) => [tag, resolved[index] ?? 0]));
  }

  private async isAdapterEntryStale(
    entry: FarmCacheEntry,
    now = Date.now(),
    adapter = this.adapter,
    namespace = this.namespace,
  ): Promise<boolean> {
    if (
      typeof entry.revalidate === "number" &&
      entry.revalidate >= 0 &&
      now - entry.createdAt >= entry.revalidate * 1000
    ) {
      return true;
    }

    const currentVersions = await this.getAdapterTagVersions(entry.tags, adapter, namespace);
    for (const tag of entry.tags) {
      const current = normalizeAdapterVersion(currentVersions[tag]);
      const captured = normalizeAdapterVersion(entry.tagVersions?.[tag]);
      if (current > captured) return true;
      // The store lost the version, as a Redis that evicts keys does. Nobody can say any more
      // whether the tag was invalidated after this entry was written.
      if (current === 0 && captured > 0) return true;
    }
    return false;
  }
}

const FARM_DATA_CACHE_SYMBOL = Symbol.for("farm.dataCache");
const farmDataCacheGlobal = globalThis as typeof globalThis & {
  [FARM_DATA_CACHE_SYMBOL]?: FarmDataCache;
};
const sharedFarmDataCache = (farmDataCacheGlobal[FARM_DATA_CACHE_SYMBOL] ??= new FarmDataCache());

export function getFarmDataCache(): FarmDataCache {
  return sharedFarmDataCache;
}

export function configureFarmCache(config: FarmCacheUserConfig | undefined): void {
  sharedFarmDataCache.configure(config);
}

/**
 * Wrap an async function so its results are cached and shared across requests,
 * processes, and restarts.
 *
 * The cache key is built from the wrapped function's identity (its name and a
 * hash of its source), the active locale, `keyParts`, and the call arguments.
 * Deriving identity from the source — rather than the closure instance — is
 * deliberate: it keeps the key stable across processes and restarts so a
 * distributed cache adapter can share entries between server instances.
 *
 * The consequence is that two closures with **identical source text but
 * different captured variables** produce the same identity. Pass those captured
 * values in `keyParts` so they take part in the key; otherwise the closures
 * share a cache entry and return each other's data:
 *
 * ```ts
 * // Collides: both closures have identical source, and `table` is captured,
 * // not an argument, so it never reaches the key.
 * const makeLoader = (table: string) =>
 *   unstable_cache(async (id: number) => db.get(table, id));
 *
 * // Correct: the captured value disambiguates the two closures.
 * const makeLoader = (table: string) =>
 *   unstable_cache(async (id: number) => db.get(table, id), [table]);
 * ```
 *
 * Values passed as call arguments already participate in the key and do not
 * need to be repeated in `keyParts`.
 *
 * The result is shared by every request, so the function cannot read the
 * request: `cookies()`, `headers()`, `getCspNonce()`, and `getCurrentRequest()`
 * throw inside it. Read them outside and pass what you need as an argument.
 *
 * @param fn The async function to memoize.
 * @param keyParts Extra values that identify this call site. Include every
 *   variable the function closes over that is not one of its arguments.
 * @param options Tags, paths, and revalidation settings for the cached entry.
 */
export function unstable_cache<Args extends unknown[], Result>(
  fn: (...args: Args) => Result | Promise<Result>,
  keyParts: readonly unknown[] = [],
  options: FarmCacheOptions = {},
): (...args: Args) => Promise<Result> {
  return async (...args: Args): Promise<Result> => {
    const locale = getActiveFarmI18nSnapshot()?.locale;
    const key = createFarmCacheKey([
      "unstable_cache",
      getFunctionCacheIdentity(fn),
      locale ? ["locale", locale] : null,
      keyParts,
      args,
    ]);
    return getFarmDataCache().getOrSet<Result>(
      key,
      () => _runInSharedCacheScope("unstable_cache()", () => fn(...args)),
      options,
    );
  };
}

/**
 * Invalidate every cache entry carrying `tag`.
 *
 * Observability note: the `count` on the emitted `cache.revalidateTag` event is
 * derived from Farm's process-local entry tracking. With a shared `cache.adapter`
 * configured, entries live in the adapter rather than in local memory, so the
 * count can read as `0` even though the invalidation is still propagated to the
 * adapter and applied. Treat it as a best-effort signal, not a distributed count.
 */
export function revalidateTag(_tag: string, _profile?: RevalidateTagProfile): void | Promise<void> {
  const cache = getFarmDataCache();
  if (cache.hasAdapter) {
    const task = cache
      .revalidateTagAsync(_tag, {
        source: "revalidateTag",
        profile: _profile,
      })
      .then(() => undefined);
    notifyFarmCacheTask(task);
    return task;
  }
  cache.revalidateTag(_tag, {
    source: "revalidateTag",
    profile: _profile,
  });
}

export function updateTag(tag: string): void | Promise<void> {
  const cache = getFarmDataCache();
  if (cache.hasAdapter) {
    const task = cache.revalidateTagAsync(tag, { source: "updateTag" }).then(() => undefined);
    notifyFarmCacheTask(task);
    return task;
  }
  cache.revalidateTag(tag, { source: "updateTag" });
}

/**
 * Invalidate cached data for a route path (and its PPR shell, if any).
 *
 * Observability note: the `count` on the emitted `cache.revalidatePath` event and
 * the `ppr.shell.invalidated` event are derived from process-local entry tracking.
 * With a shared `cache.adapter`, PPR shells live in the adapter rather than in
 * local memory, so the count can read as `0` and `ppr.shell.invalidated` may not
 * be emitted even though the invalidation is still propagated to the adapter and
 * applied.
 */
export function revalidatePath(routePath: string): void | Promise<void> {
  const cache = getFarmDataCache();
  if (cache.hasAdapter) {
    const task = cache.revalidatePathAsync(routePath).then(() => undefined);
    notifyFarmCacheTask(task);
    return task;
  }
  cache.revalidatePath(routePath);
}

export function invalidate(key: RouteDataCacheKey): void | Promise<void> {
  const clientKey = createRouteDataCacheKey(key);
  const task = updateTag(createRouteDataCacheTag(key));
  notifyFarmCacheInvalidation(clientKey);
  return task;
}

export function invalidateRouteData(key: RouteDataCacheKey): void | Promise<void> {
  return invalidate(key);
}

/**
 * Apply a normalized set of invalidation targets and return browser cache keys
 * that should be carried with an action/endpoint response.
 */
export async function applyFarmCacheInvalidationTargets(
  targets: readonly FarmCacheInvalidationTarget[],
): Promise<readonly string[]> {
  if (!Array.isArray(targets)) {
    throw new TypeError("Cache invalidations must resolve to an array of targets.");
  }

  const clientKeys: string[] = [];
  for (const target of targets) {
    assertFarmCacheInvalidationTarget(target);
    if ("key" in target) {
      await invalidate(target.key);
      clientKeys.push(createRouteDataCacheKey(target.key));
    } else if ("path" in target) {
      await revalidatePath(target.path);
    } else {
      await updateTag(target.tag);
    }
  }
  return Array.from(new Set(clientKeys));
}

export function createPathCacheTag(routePath: string): string {
  return `path:${normalizeRevalidatePath(routePath)}`;
}

export function createRouteDataCacheTag(key: RouteDataCacheKey): string {
  return `route-data:${createRouteDataCacheKey(key)}`;
}

export function normalizeRevalidatePath(routePath: string): string {
  if (typeof routePath !== "string") {
    throw new TypeError("revalidatePath expects a path string.");
  }

  let normalized = routePath.trim();
  if (!normalized) {
    throw new Error("revalidatePath expects a non-empty path.");
  }

  try {
    if (/^https?:\/\//i.test(normalized)) {
      normalized = new URL(normalized).pathname;
    }
  } catch {
    // Keep the original path if URL parsing fails.
  }

  normalized = normalized.split(/[?#]/, 1)[0] ?? normalized;
  normalized = normalized.startsWith("/") ? normalized : `/${normalized}`;
  normalized = normalized.replace(/\/{2,}/g, "/");
  normalized = new URL(normalized, "http://farm.invalid").pathname;
  if (normalized.length > 1) {
    normalized = normalized.replace(/\/+$/, "");
  }
  return normalized || "/";
}

function normalizeRevalidate(revalidate: number | false | undefined): number | false | undefined {
  if (revalidate === false || revalidate === undefined) {
    return revalidate;
  }
  if (!Number.isFinite(revalidate) || revalidate < 0) {
    throw new TypeError("Cache revalidate must be false or a finite, non-negative number.");
  }
  // 0 is meaningful: the entry is stale immediately, i.e. always re-produced.
  return revalidate;
}

function normalizeCacheTag(tag: string): string {
  if (typeof tag !== "string") {
    throw new TypeError("Cache tags must be strings.");
  }
  const normalized = tag.trim();
  if (!normalized) {
    throw new Error("Cache tags cannot be empty.");
  }
  return normalized;
}

function normalizeCacheNamespace(namespace: string): string {
  if (typeof namespace !== "string") {
    throw new TypeError("Cache namespace must be a string.");
  }
  const normalized = namespace.trim().replace(/:+$/g, "");
  if (!normalized) {
    throw new Error("Cache namespace cannot be empty.");
  }
  return normalized;
}

function normalizeAdapterVersion(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function normalizePositiveDuration(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive number of milliseconds.`);
  }
  return Math.floor(value);
}

function normalizePositiveInteger(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive integer.`);
  }
  return value;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeCacheOptionsTags(options: FarmCacheOptions): Set<string> {
  const tags = new Set<string>();
  for (const tag of options.tags ?? []) {
    tags.add(normalizeCacheTag(tag));
  }
  for (const routePath of options.paths ?? []) {
    tags.add(createPathCacheTag(routePath));
  }
  return tags;
}

/**
 * A well-formed entry stored under another logical key, for example one written
 * through a storage client that folded two keys together. It answers a
 * different request, so the read is a miss rather than an error that would
 * fail every request mapping to that storage key until the entry is replaced.
 */
function isForeignAdapterEntry(entry: FarmCacheEntry, expectedKey: string): boolean {
  return (
    typeof entry === "object" &&
    entry !== null &&
    typeof entry.key === "string" &&
    entry.key !== expectedKey
  );
}

function assertFarmCacheEntry(
  entry: FarmCacheEntry,
  expectedKey: string,
): asserts entry is FarmCacheEntry {
  if (
    !entry ||
    typeof entry !== "object" ||
    entry.key !== expectedKey ||
    !Array.isArray(entry.tags) ||
    typeof entry.createdAt !== "number"
  ) {
    throw new TypeError(
      `Cache adapter returned an invalid entry for ${JSON.stringify(expectedKey)}.`,
    );
  }
}

function assertFarmCacheInvalidationTarget(
  target: unknown,
): asserts target is FarmCacheInvalidationTarget {
  if (!target || typeof target !== "object") {
    throw new TypeError("Cache invalidation targets must be { key }, { path }, or { tag }.");
  }

  if ("key" in target) {
    const key = (target as { key?: unknown }).key;
    if (typeof key === "string" || Array.isArray(key)) return;
  } else if ("path" in target && typeof (target as { path?: unknown }).path === "string") {
    return;
  } else if ("tag" in target && typeof (target as { tag?: unknown }).tag === "string") {
    return;
  }

  throw new TypeError("Cache invalidation targets must contain a string/array key, path, or tag.");
}
