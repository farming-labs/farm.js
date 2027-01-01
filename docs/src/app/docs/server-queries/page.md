---
title: "Server Queries"
description: "Define typed server reads once, deduplicate requests, prefetch browser data, use stale-while-revalidate, and invalidate route, API, and query consumers with one key."
section: "Data and APIs"
---

# Server Queries

`createServerQuery` defines a typed server read with one structured cache key. The same
declaration works during server rendering, through a generated browser server reference, with
browser prefetch, and in `useServerQuery`.

The browser lifecycle is intentionally familiar to React Query and TanStack Query users: request
deduplication, prefetching, `staleTime`, stale-while-revalidate, focus and reconnect refresh, shared
invalidation, and optimistic cache writes. Farm.js implements this behavior in its own cache and
generated server references; it does not install or wrap TanStack Query.

> **Browser usage requires the server-function transform**
>
> The generated browser server references need `experimental.serverActions: true` in
> `farm.config.ts`. What else they need depends on the app:
>
> - **React in islands mode, Preact, Solid, Vue, Svelte, and custom renderers** run server
>   functions on the same actions islands mode uses, so the flag is enough.
> - **React outside islands mode** also needs the `@farm.js/plugin/rsc` plugin.
>
> Without them, a query module stays on the server. Importing it from `"use client"` code would
> bundle the server handler into the browser, so Farm.js fails the build with a
> `CLIENT_SERVER_FUNCTION` boundary error instead.
>
> In those apps, call queries from server code, or expose an API route and use
> [`apiClient` from `createApiClients()`](/docs/api-client) from client components.

## Declare a query

**src/features/products/queries.ts**

```ts
import { createServerQuery } from "@farm.js/core/server-query";
import { z } from "zod";

const Product = z.object({
  id: z.string(),
  name: z.string(),
  price: z.number(),
});

export const productQuery = createServerQuery({
  input: z.object({ id: z.string() }),
  output: Product,
  key: ({ input }) => ["product", input.id],
  staleTime: "30s",

  async handler({ input, request, signal, context }) {
    return db.product.findUniqueOrThrow({
      where: { id: input.id },
    });
  },
});
```

Farm.js adds the server-module boundary during compilation. Keep exported `createServerQuery`
declarations out of files with `"use client"`, just like `createServerFn` declarations.

The `input`, `output`, and middleware contracts are the same as `createServerFn`:

- **Input** is validated before the key and handler run.
- **Output** is validated before it enters either the server or browser cache.
- **Values other producers cached** under the same key, such as route data, also pass the query's
  `output` schema before the query returns them, so a narrow schema keeps out fields another
  producer stored.

## Call on the server

```tsx
import { productQuery } from "@/features/products/queries";

export default async function ProductPage({ params }: { params: { id: string } }) {
  const product = await productQuery({ id: params.id });
  return <h1>{product.name}</h1>;
}
```

Matching calls in one render request share the same in-flight promise. The handler runs once and
every caller receives the validated result.

## Prefetch in the browser

```tsx
"use client";

import { prefetchServerQuery } from "@farm.js/core/server-query/client";
import { productQuery } from "@/features/products/queries";

export function ProductLink({ id }: { id: string }) {
  return (
    <a href={`/products/${id}`} onPointerEnter={() => prefetchServerQuery(productQuery, { id })}>
      Open product
    </a>
  );
}
```

Concurrent prefetches and mounted consumers use one browser request. A successful prefetch is
immediately available to `useServerQuery`.

## Read with browser SWR

```tsx
"use client";

import { useServerQuery } from "@farm.js/core/server-query/client";
import { productQuery } from "@/features/products/queries";

export function ProductPrice({ id }: { id: string }) {
  const product = useServerQuery(productQuery, { id });

  if (product.pending) return <ProductPriceSkeleton />;
  if (product.error && !product.data) return <p>{product.error.message}</p>;

  return (
    <div aria-busy={product.fetching}>
      <strong>{product.data?.price}</strong>
      <button type="button" onClick={() => product.refetch()}>
        Refresh
      </button>
    </div>
  );
}
```

The hook returns `data`, `error`, `status`, `pending`, `fetching`, `stale`, and `refetch`. Stale
data remains visible while Farm.js refreshes it in the background. Stale queries also refresh on
window focus and reconnect unless those options are disabled.

Reading with `useServerQuery`, `fetchServerQuery` or `prefetchServerQuery` updates the components
that show the query, not the page around them. With
[experimental server components](/docs/server-rendering), calling a server function, or the query
itself as a function, also renders the page again.

### The browser cache during server rendering

The browser cache lives only in the browser. During server rendering:

- **`useServerQuery`** (and the Solid, Vue, and Svelte bindings) returns an idle snapshot and starts
  no read; the browser loads the query after hydration.
- **`fetchServerQuery` and `prefetchServerQuery`** called on the server run the query directly for
  that request, so the query's own `key` and `staleTime` decide what is shared between requests.

One visitor's result never reaches another visitor through the browser cache.

### Pause automatic reads

Set `enabled: false` to pause automatic reads, invalidation refetches, and focus/reconnect refresh.
An already-running read is not cancelled. Explicit `refetch()` remains available while automatic
reads are disabled.

Switching back to `enabled: true` checks the cache again: missing or stale data refreshes, fresh
data is reused, and pending work is deduplicated. This does not add polling or continuously refetch
when `staleTime` is zero.

### Imperative reads

Use `fetchServerQuery(productQuery, input)` for an imperative browser read that should participate
in deduplication and SWR. Calling the generated `productQuery(input)` reference directly still
returns plain typed data, but the fetch helper supplies the browser cache lifecycle.

With SWR enabled (the default), every imperative reader receives the existing stale value
immediately while one shared refresh runs, including readers arriving after that refresh starts.
An initial read without cached data still waits. Set `swr: false` to wait for the in-flight
result, or `force: true` to start and await a new request instead of joining it.

### Refetch and pending reads

`refetch()` always starts fresh work. If an older request finishes afterward, its result is
returned to its original caller but cannot replace the newer cached value.

Invalidating a query while its read is pending keeps that response stale, even if the response
timestamp is newer than the invalidation or its canonical key is learned only on arrival:

- **The original caller** still receives its result.
- **Enabled mounted consumers** refresh after the old work settles.
- **An imperative read with `swr: false`** waits for fresh data on the next call.

How far an invalidation reaches:

- Unrelated invalidations and invalidations before a read starts do not invalidate that read.
- Broadcast invalidations for keys a client cache does not own are retained only by active
  request-lifetime trackers, not indefinitely by every cache.
- Cached, subscribed, and pending keys still receive invalidations, including keys reached through
  provisional aliases.

## Invalidate after a mutation

```ts
import { createServerFn } from "@farm.js/core/server-fn";
import { z } from "zod";

export const updateProduct = createServerFn({
  input: z.object({
    id: z.string(),
    name: z.string().min(1),
  }),

  invalidates: ({ input }) => [{ key: ["product", input.id] }],

  async handler({ input }) {
    await db.product.update({
      where: { id: input.id },
      data: { name: input.name },
    });

    return { ok: true };
  },
});
```

During a browser server-action call, Farm.js carries structured invalidations back with the action
response. Mounted stale queries refetch automatically, and concurrent consumers still produce one
request.

If invalidation arrives while a query is still resolving its canonical server key, the invalidation
follows that key and the older response cannot make the entry fresh again.

If an automatic refresh fails, `useServerQuery` keeps the previous data stale and exposes the
error without repeatedly retrying the same invalidation. Call `refetch()` to retry, or let a new
invalidation, focus/reconnect event, or re-enabled query trigger another read. Concurrent mounted
consumers continue to share that read.

## Share keys with routes and APIs

Server queries use the existing route-data cache namespace and tag. They do not create a separate
server cache.

For a key used in several features, keep its factory in a module that is safe to import from both
the browser and server. Plain string and array keys remain the default and require no helper:

```ts
export const productKey = (id: string) => ["product", id] as const;
```

Use `defineCacheKey` only when you want TypeScript to carry the value stored under that key into
optimistic cache updaters:

```ts
import { defineCacheKey } from "@farm.js/core/cache";
import type { Product } from "./types";

export const productKey = defineCacheKey<Product>()((id: string) => ["product", id] as const);
```

The helper adds no wrapper object or runtime cache format. `productKey("123")` is still the raw
`["product", "123"]` array, so typed and untyped keys interoperate and existing applications do
not need to migrate.

Use the same structured key in programmatic route data:

```ts
data: {
  key: ({ params }) => ["product", params.id],
  staleTime: "30s",
  async main({ params }) {
    return getProduct(params.id);
  },
}
```

Use it in an API client cache when the API response has the same data contract:

```ts
const result = await api.products.get(
  { query: { id } },
  {
    cache: {
      key: ["product", id],
      policy: "stale-while-revalidate",
      staleTime: 30_000,
    },
  },
);
```

The route, API caller, and server query now invalidate the same canonical key. Default API keys
remain isolated by request origin; only an explicit structured key opts into cross-feature sharing.

They share the cached value too when the API caller is public: created with `credentials: "omit"`,
without custom headers or a `fetch` of its own, and not set to `cache.scope: "client"`. Any other
caller, such as one that sends cookies, keeps its responses in
[a cache of its own](/docs/api-client#private-and-shared-scope).

### Share optimistic updates

A public API caller can optimistically update data watched by `useServerQuery` when both features use
the same structured key and the same data shape:

```ts
const { apiClient: api } = createApiClients<APIRouter>({ credentials: "omit" });

const products = await api.products.get(
  { query: { category } },
  {
    cache: {
      key: ["products", category],
      policy: "stale-while-revalidate",
      staleTime: 30_000,
    },
  },
);

await api.products.post(
  { body: draft },
  {
    optimistic: {
      update: [
        [
          products.key,
          (current) => ({
            ...current,
            products: [{ ...draft, id: "optimistic" }, ...(current?.products ?? [])],
          }),
        ],
      ],
      rollbackOnError: true,
    },
    invalidate: [products.key],
  },
);
```

This works through the shared Farm.js client cache; `useServerQuery` does not expose a separate
optimistic option. Keep the API response and server-query result contracts identical whenever they
share a key.

Use a server function when the data belongs to the signed-in user. Its mutations reach the same
shared cache through `useMutation`: pass key-targeted `request.optimistic` updates and
`request.invalidate` targets, as described in
[Track mutations in React](/docs/api-client#track-mutations-in-react).

### Overlapping requests and expired entries

When overlapping server-query requests use different function references but resolve to the same
canonical key:

- A late older response cannot replace a newer request's cached result. Each caller still receives
  its own result.
- Once both references' keys are known, newer pending and error states are protected too.
- A key cannot be associated with a previously unknown reference until a Farm.js transport returns
  its cache metadata; plain-data transports remain scoped to the function and input.

Expired shared-cache entries keep their aliases and invalidation marks while a related subscription
or request is active. Releasing an owner rechecks that key without scanning unrelated pending
entries. Retargeting an alias also releases the previous target's metadata once it has no owner.

## Cache lifetime

| `staleTime`                         | Server behavior                                                     | Browser behavior                                                   |
| ----------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| omitted or `0`                      | Deduplicate within the current request without retaining the result | Treat a result as immediately stale and refresh it when read again |
| duration such as `"30s"` or `30000` | Store in the shared route-data cache until stale                    | Return fresh data until the duration expires, then use SWR         |
| `false`                             | Store until explicit invalidation                                   | Keep fresh until explicit invalidation                             |

Numbers are milliseconds. Duration strings support `ms`, `s`, `m`, and `h`. Failed handlers and
invalid output are never cached.

When the app configures a [client cache adapter](/docs/api-client#persist-the-client-cache),
declare `persist: true` on a query to allow its results to be stored on the device and rendered
stale-but-visible on the next cold start. Nothing persists without the flag; treat it as part of
the query's security review, since persisted results outlive the session.

## Middleware and cancellation

Queries accept the same composable middleware as server functions:

```ts
export const accountQuery = createServerQuery({
  middleware: [requireSession],
  input: z.object({ accountId: z.string() }),
  key: ({ input, context }) => ["account", context.user.id, input.accountId],
  async handler({ input, context, signal }) {
    return getAccount(input.accountId, context.user.id, { signal });
  },
});
```

Authentication middleware still runs for every query invocation, including cache hits. The request
signal aborts when the underlying server-action request is cancelled.

## Security practices

- Treat a server-query reference as transport, not authorization. Verify authentication, role,
  tenant, and resource ownership on the server.
- Include every identity that changes the result in a persistent key. For private data, use keys
  such as `["account", context.user.id, accountId]`, not only `["account", accountId]`.
- Prefer request-only caching by omitting `staleTime` when a safe shared persistent key is not
  available.
- Keep output schemas narrow so private database fields cannot enter the browser cache
  accidentally.
- Never place secrets, tokens, or raw session objects in keys; keys can appear in diagnostics and
  invalidation metadata.
- Use API routes instead of server queries for intentionally cross-origin or public HTTP contracts.

## Production practices

- Keep keys small, deterministic, and serializable.
- Use one key for one data shape. Route data, API responses, and queries should share a key only
  when their cached value contracts match.
- Prefetch on strong intent such as pointer focus, viewport proximity, or an immediately likely
  next step.
- Render stale data with a quiet `fetching` state instead of replacing useful content with a full
  loading screen.
- Invalidate immediately after the database transaction succeeds.
- Return typed expected states such as `notFound` or `forbidden`; reserve thrown errors for
  unexpected failures.
