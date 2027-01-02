import type { FarmCacheAdapter, FarmCacheEntry } from "@farm.js/core/cache";
import type { RateLimitStorage } from "@farm.js/core/middleware";

export interface FarmRedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  set(key: string, value: string, expiryMode: "PX", ttlMs: number): Promise<unknown>;
  set(
    key: string,
    value: string,
    expiryMode: "PX",
    ttlMs: number,
    condition: "NX",
  ): Promise<unknown>;
  del(key: string): Promise<number>;
  incr(key: string): Promise<number>;
  mget?(...keys: string[]): Promise<Array<string | null>>;
  eval(script: string, numberOfKeys: number, ...args: string[]): Promise<unknown>;
}

export interface FarmRedisRateLimitClient extends FarmRedisClient {
  pttl(key: string): Promise<number>;
}

export interface RedisCacheOptions {
  /** Existing Redis-compatible client or a lazy client factory. */
  client: FarmRedisClient | (() => FarmRedisClient | Promise<FarmRedisClient>);
  /** Prefix isolating Farm cache records from other Redis data. */
  prefix?: string;
}

export interface RedisRateLimitOptions {
  /** Existing Redis-compatible client or a lazy client factory. */
  client:
    | FarmRedisRateLimitClient
    | (() => FarmRedisRateLimitClient | Promise<FarmRedisRateLimitClient>);
  /** Prefix isolating rate-limit counters from other Redis data. */
  prefix?: string;
}

const RELEASE_LEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

// One page of keys per call, so that a large database stays responsive. The adapter's prefix is a
// key, so that a client with a prefix of its own (ioredis `keyPrefix`) adds that here, too.
const CLEAR_SCRIPT = `
local start = string.gsub(KEYS[1], "[%*%?%[%]\\\\]", "\\\\%0")
local page = redis.call("SCAN", ARGV[1], "MATCH", start .. ARGV[2], "COUNT", 1000)
for _, key in ipairs(page[2]) do
  redis.call("UNLINK", key)
end
return page[1]
`;

// A tag's version is the time of its invalidation, and always more than the version before. A plain
// count starts again at 1 once Redis evicts the key, and every entry from before looks newer then.
// The clocks of two servers may differ a little: the key would have to be evicted in between, and
// Redis evicts what was used last at the very end.
const INVALIDATE_TAG_SCRIPT = `
local current = tonumber(redis.call("GET", KEYS[1]) or "0") or 0
local version = math.max(current + 1, tonumber(ARGV[1]))
redis.call("SET", KEYS[1], string.format("%.0f", version))
return 1
`;

const INCREMENT_RATE_LIMIT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
local ttl = redis.call("PTTL", KEYS[1])
if count == 1 or ttl <= 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { count, ttl }
`;

function lazyRedisClient<T extends FarmRedisClient>(source: T | (() => T | Promise<T>)) {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= Promise.resolve()
      .then(() => (typeof source === "function" ? source() : source))
      .catch((error) => {
        pending = undefined;
        throw error;
      });
    return pending;
  };
}

/**
 * Create a Redis-backed Farm cache with atomic tag versions and regeneration
 * leases.
 */
export function redisCache(options: RedisCacheOptions): FarmCacheAdapter {
  if (!options?.client) {
    throw new TypeError("redisCache requires a Redis-compatible client.");
  }

  const prefix = normalizePrefix(options.prefix || "farm-cache", "redisCache");
  const getClient = lazyRedisClient(options.client);
  const key = (value: string) => `${prefix}:${value}`;
  let readsOneByOne = false;

  return {
    name: "redis",
    async get<T>(cacheKey: string): Promise<FarmCacheEntry<T> | null> {
      const serialized = await (await getClient()).get(key(cacheKey));
      if (serialized === null) return null;

      try {
        return JSON.parse(serialized) as FarmCacheEntry<T>;
      } catch (error) {
        throw new Error(`Redis cache entry ${JSON.stringify(cacheKey)} is not valid JSON.`, {
          cause: error,
        });
      }
    },
    async set<T>(cacheKey: string, entry: FarmCacheEntry<T>): Promise<void> {
      let serialized: string;
      try {
        serialized = JSON.stringify(entry);
      } catch (error) {
        throw new TypeError(
          `Redis cache entry ${JSON.stringify(cacheKey)} is not JSON serializable.`,
          { cause: error },
        );
      }
      const client = await getClient();
      // Entries with a finite revalidate carry expiresAt; without PX every distinct
      // key (a query string, a server query input) would stay in Redis forever.
      const ttlMs =
        typeof entry.expiresAt === "number" && Number.isFinite(entry.expiresAt)
          ? Math.max(1, Math.ceil(entry.expiresAt - Date.now()))
          : undefined;
      if (ttlMs === undefined) {
        await client.set(key(cacheKey), serialized);
      } else {
        await client.set(key(cacheKey), serialized, "PX", ttlMs);
      }
    },
    async delete(cacheKey: string): Promise<void> {
      await (await getClient()).del(key(cacheKey));
    },
    // The tag versions stay: without them, an entry that is being written right now would be read as
    // stale once.
    async clear(keyPrefix?: string): Promise<void> {
      const client = await getClient();
      const entries = keyPrefix === undefined ? "*:entry:*" : `${escapeGlob(keyPrefix)}*`;
      let cursor = "0";
      do {
        cursor = String(await client.eval(CLEAR_SCRIPT, 1, key(""), cursor, entries));
      } while (cursor !== "0");
    },
    async getTagVersions(tags: readonly string[]) {
      if (tags.length === 0) return {};
      const client = await getClient();
      const keys = tags.map((tag) => key(`tag-version:${tag}`));
      let values: Array<string | null> | undefined;
      if (client.mget && !readsOneByOne) {
        try {
          values = await client.mget(...keys);
        } catch (error) {
          // A Redis Cluster takes several keys in one command only if they share a hash slot.
          if (!isCrossSlotError(error)) throw error;
          readsOneByOne = true;
        }
      }
      values ??= await Promise.all(keys.map((tagKey) => client.get(tagKey)));
      return Object.fromEntries(tags.map((tag, index) => [tag, normalizeVersion(values[index])]));
    },
    async invalidateTags(tags: readonly string[]): Promise<void> {
      const client = await getClient();
      const now = String(Date.now());
      await Promise.all(
        tags.map((tag) => client.eval(INVALIDATE_TAG_SCRIPT, 1, key(`tag-version:${tag}`), now)),
      );
    },
    async acquireLease(leaseKey: string, ttlMs: number): Promise<string | null> {
      const token = createLeaseToken();
      const result = await (
        await getClient()
      ).set(key(`lease:${leaseKey}`), token, "PX", ttlMs, "NX");
      return result === "OK" ? token : null;
    },
    async releaseLease(leaseKey: string, token: string): Promise<void> {
      await (await getClient()).eval(RELEASE_LEASE_SCRIPT, 1, key(`lease:${leaseKey}`), token);
    },
  };
}

/** Create a Redis-backed atomic fixed-window rate-limit store. */
export function redisRateLimitStorage(options: RedisRateLimitOptions): RateLimitStorage {
  if (!options?.client) {
    throw new TypeError("redisRateLimitStorage requires a Redis-compatible client.");
  }

  const prefix = normalizePrefix(options.prefix || "farm-ratelimit", "redisRateLimitStorage");
  const getClient = lazyRedisClient(options.client);
  const key = (value: string) => `${prefix}:${value}`;

  return {
    async increment(rateLimitKey, windowMs) {
      if (!Number.isSafeInteger(windowMs) || windowMs <= 0) {
        throw new TypeError("Rate-limit windowMs must be a positive safe integer.");
      }

      const result = await (
        await getClient()
      ).eval(INCREMENT_RATE_LIMIT_SCRIPT, 1, key(rateLimitKey), String(windowMs));
      if (!Array.isArray(result) || result.length < 2) {
        throw new Error("Redis returned an invalid atomic rate-limit result.");
      }

      const count = Number(result[0]);
      const ttlMs = Number(result[1]);
      if (!Number.isSafeInteger(count) || count <= 0 || !Number.isFinite(ttlMs) || ttlMs <= 0) {
        throw new Error("Redis returned an invalid atomic rate-limit count or expiry.");
      }

      return { count, resetAt: Date.now() + ttlMs };
    },
    async get(rateLimitKey) {
      const client = await getClient();
      const redisKey = key(rateLimitKey);
      const [serializedCount, ttlMs] = await Promise.all([
        client.get(redisKey),
        client.pttl(redisKey),
      ]);
      if (serializedCount === null || ttlMs <= 0) return null;

      const count = Number(serializedCount);
      if (!Number.isSafeInteger(count) || count <= 0) {
        throw new Error(`Redis rate-limit counter ${JSON.stringify(rateLimitKey)} is invalid.`);
      }
      return { count, resetAt: Date.now() + ttlMs };
    },
  };
}

function normalizePrefix(value: string, owner: string): string {
  const prefix = value.trim().replace(/:+$/g, "");
  if (!prefix) throw new TypeError(`${owner} prefix cannot be empty.`);
  return prefix;
}

function isCrossSlotError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("CROSSSLOT");
}

function escapeGlob(value: string): string {
  return value.replace(/[*?[\]\\]/g, "\\$&");
}

function normalizeVersion(value: string | null | undefined): number {
  if (!value) return 0;
  const version = Number(value);
  return Number.isSafeInteger(version) && version > 0 ? version : 0;
}

function createLeaseToken(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
