# @farm.js/cache-redis

Redis-backed distributed cache for Farm.js applications. It provides shared cache entries,
atomic tag invalidation, and ownership-safe regeneration leases across server instances.

## Install

```bash
pnpm add @farm.js/cache-redis ioredis
```

## Configure

```ts
import { redisCache } from "@farm.js/cache-redis";
import { defineConfig } from "@farm.js/core";
import Redis from "ioredis";

export default defineConfig({
  cache: {
    adapter: redisCache({
      client: () => new Redis(process.env.REDIS_URL!),
    }),
    namespace: process.env.FARM_CACHE_NAMESPACE || "storefront",
  },
});
```

For a Redis Cluster, return the cluster client:

```ts
redisCache({
  client: () =>
    new Redis.Cluster([{ host: process.env.REDIS_HOST!, port: 6379 }], {
      redisOptions: { password: process.env.REDIS_PASSWORD },
    }),
});
```

Add `tls: {}` to `redisOptions` if the cluster requires TLS.

Farm uses the shared adapter for cached queries, ISR and PPR output, and tag/path invalidation.
Application code keeps using the cache APIs from `@farm.js/core/cache`.

Both Redis adapters share one pending client factory call. If it rejects, the waiting operations
receive the error and the next operation tries the factory again.

Entries with a finite `revalidate` are written with a Redis `PX` expiry that covers the fresh window
plus one more `revalidate` window of stale serving (at least 60 seconds). Entries without a
`revalidate` have no expiry and stay until they are replaced or invalidated.

`await getFarmDataCache().clearAsync()` removes all entries of the configured `namespace` from Redis.
Entries of other namespaces and other data in the same database stay. In a Redis Cluster, it reaches
only the entries on one node.

Redis may remove keys on its own when it is full (`maxmemory-policy allkeys-lru`), the version of a
tag included. Entries that were written with a version are then regenerated, and the next
invalidation still reaches every entry from before. One case stays open: if Redis removes the
version of a tag after its very first invalidation, entries from before that invalidation look
fresh again. With `volatile-lru`, Redis never removes a version, but also keeps every entry that has
no `revalidate`.

Use a distinct namespace for each application or deployment environment. Do not put
user-specific values in shared keys unless the key includes the user or tenant identity.

## Atomic rate limits

KV `get()` followed by `set()` is not safe for enforcing a request limit across concurrent
instances. Use the dedicated adapter, which increments and expires the counter in one Redis Lua
operation:

```ts
import { redisRateLimitStorage } from "@farm.js/cache-redis";
import { middleware } from "@farm.js/core/middleware";
import Redis from "ioredis";

const rateLimits = redisRateLimitStorage({
  client: () => new Redis(process.env.REDIS_URL!),
  prefix: "storefront-ratelimit",
});

export default middleware().rateLimit({
  requests: 100,
  window: "1m",
  storage: rateLimits,
});
```
