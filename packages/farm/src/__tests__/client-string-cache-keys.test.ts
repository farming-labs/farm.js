// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  applyServerFnOptimisticUpdates,
  createApiClients,
  resolveServerFnInvalidateTargets,
  settleServerFnOptimisticUpdates,
} from "../api/client";
import { createEndpoint } from "../api/endpoint";
import { createRouteDataCacheKey, invalidate } from "../cache";
import { notifyFarmCacheInvalidation } from "../cache-invalidation";
import { getFarmClientDataCache } from "../client-cache";

const get = createEndpoint({ method: "GET" }, () => ({ count: 0 }));
const post = createEndpoint({ method: "POST" }, () => ({ ok: true }));
type Router = { products: { get: typeof get; post: typeof post } };
const fresh = { policy: "cache-first", staleTime: 60_000 } as const;

let count = 0;
const fetchMock = vi.fn(async () => Response.json({ count: ++count }));

beforeEach(() => {
  count = 0;
  fetchMock.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  getFarmClientDataCache().clear();
});

const createClient = (baseURL = "https://farm.test/api") =>
  createApiClients<Router>({ baseURL, credentials: "omit", fetch: fetchMock }).apiClient;

it("refreshes a read with a string key after the server invalidates that key", async () => {
  const api = createClient();
  const read = () => api.products.get({}, { cache: { ...fresh, key: "products" } });

  expect((await read()).data).toEqual({ count: 1 });
  expect((await read()).data).toEqual({ count: 1 });
  await invalidate("products");
  expect((await read()).data).toEqual({ count: 2 });
  await invalidate(["products"]);
  expect((await read()).data).toEqual({ count: 3 });
  await invalidate("other");
  expect((await read()).data).toEqual({ count: 3 });
});

it("names one entry with a string key and its array form", async () => {
  const api = createClient();
  await api.products.get({}, { cache: { ...fresh, key: "products" } });
  expect((await api.products.get({}, { cache: { ...fresh, key: ["products"] } })).data).toEqual({
    count: 1,
  });
  await api.products.post({}, { invalidate: [["products"]] });
  expect((await api.products.get({}, { cache: { ...fresh, key: "products" } })).data).toEqual({
    count: 3,
  });
});

it("applies a server function's targets to data the server stored under a string key", () => {
  const cache = getFarmClientDataCache();
  const key = createRouteDataCacheKey("products");
  const updatedAt = Date.now();
  cache.set(key, { data: { count: 1 }, updatedAt, staleAt: updatedAt + 60_000 });

  const snapshots = applyServerFnOptimisticUpdates([
    ["products", (current) => ({ count: current.count + 1 })],
  ]);
  expect(cache.get(key)?.data).toEqual({ count: 2 });
  settleServerFnOptimisticUpdates(snapshots, "rollback");
  expect(cache.get(key)?.data).toEqual({ count: 1 });

  for (const target of ["products", { key: "products" }]) {
    cache.set(key, { data: { count: 1 }, updatedAt, staleAt: updatedAt + 60_000 });
    for (const invalidated of resolveServerFnInvalidateTargets([target])) {
      notifyFarmCacheInvalidation(invalidated);
    }
    expect(cache.isStale(key)).toBe(true);
  }
});

it("joins two reads that name the entry differently", async () => {
  const api = createClient();
  const cache = { ...fresh, dedupeMs: 60_000 };
  const results = await Promise.all([
    api.products.get({}, { cache: { ...cache, key: "products" } }),
    api.products.get({}, { cache: { ...cache, key: ["products"] } }),
  ]);
  expect(results.map((result) => result.data)).toEqual([{ count: 1 }, { count: 1 }]);
  expect(fetchMock).toHaveBeenCalledOnce();
});

it("rolls back one of two updates that name the entry differently", async () => {
  const cache = getFarmClientDataCache();
  const updatedAt = Date.now();
  cache.set("products", { data: ["saved"], updatedAt, staleAt: updatedAt + 60_000 });
  const settle: Array<(response: Response) => void> = [];
  // A client with its own `fetch` keeps a private cache. This one shares the page's.
  vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => settle.push(resolve)));
  const { products } = createApiClients<Router>({
    baseURL: "https://farm.test/api",
    credentials: "omit",
  }).apiClient;
  const add = (key: string | string[], item: string) =>
    products.post(
      {},
      {
        optimistic: {
          update: [[key as string, (current: string[]) => [...current, item]]],
          rollbackOnError: true,
        },
      },
    );

  const failing = add("products", "first");
  const saving = add(["products"], "second");
  await vi.waitFor(() => expect(settle).toHaveLength(2));
  expect(cache.get("products")?.data).toEqual(["saved", "first", "second"]);
  settle[0](new Response(null, { status: 500 }));
  await failing;
  expect(cache.get("products")?.data).toEqual(["saved", "second"]);
  settle[1](Response.json({}));
  await saving;
  expect(cache.get("products")?.data).toEqual(["saved", "second"]);
});

it.each(["https://farm.test/api", "app://farm/api"])(
  "accepts the key of an earlier result for %s",
  async (baseURL) => {
    const api = createClient(baseURL);
    const first = await api.products.get({}, { cache: fresh });

    await api.products.post(
      {},
      { optimistic: { update: [[first.key, () => ({ count: 10 })]] }, invalidate: [] },
    );
    expect((await api.products.get({}, { cache: fresh })).data).toEqual({ count: 10 });
    await api.products.post({}, { invalidate: [first.key] });
    expect((await api.products.get({}, { cache: fresh })).data).toEqual({ count: 4 });
  },
);

it("gives a string key written to the cache itself one entry", () => {
  const cache = getFarmClientDataCache();
  const events: unknown[] = [];
  const unsubscribe = cache.subscribe("products", (event) => events.push(event));

  cache.set("products", { data: 1, updatedAt: 1, staleAt: Infinity });
  expect(cache.get(createRouteDataCacheKey(["products"]))?.data).toBe(1);
  cache.invalidate(createRouteDataCacheKey("products"));
  expect(cache.isStale("products")).toBe(true);
  expect(events).toEqual([undefined, "invalidate"]);
  unsubscribe();
  cache.set("products", { data: 2, updatedAt: 2, staleAt: Infinity });
  expect(events).toHaveLength(2);
});

it.each(["products", "org:acme:orders", "a b", "ünï 1,2", 'size 5"', "a\\b\nc"])(
  "has one entry for %j",
  (name) => {
    const cache = getFarmClientDataCache();
    cache.set(createRouteDataCacheKey(name), { data: 1, updatedAt: 1, staleAt: Infinity });
    expect(cache.get(name)?.data).toBe(1);
  },
);

it.each([["product", "1"], ["a", "b"], ["[1]"], [""], [1], []])(
  "keeps the array key %j apart from strings",
  (...parts) => {
    const key = createRouteDataCacheKey(parts);
    expect(getFarmClientDataCache().resolveKey(key)).toBe(key);
  },
);
