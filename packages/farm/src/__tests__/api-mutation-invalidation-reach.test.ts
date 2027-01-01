// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiClients } from "../api/client";
import { createEndpoint } from "../api/endpoint";
import { _runWithAPIRequestRuntime } from "../api/server-context";
import { enableCrossTabCacheInvalidation } from "../cache-invalidation-broadcast";
import {
  decodeFarmCacheInvalidations,
  subscribeFarmCacheInvalidation,
} from "../cache-invalidation";
import { createRouteDataCacheKey } from "../cache-key";
import { getFarmClientDataCache } from "../client-cache";
import { _runWithCurrentRequest } from "../server/request";

const get = createEndpoint({ method: "GET" }, () => ({ count: 0 }));
const post = createEndpoint({ method: "POST" }, () => ({ ok: true }));
type Router = { products: { get: typeof get; post: typeof post } };
const key = ["products", "tools"];
const cache = { key, policy: "cache-first", staleTime: 60_000 } as const;
const fetchMock = vi.fn(async () => Response.json({ count: 1 }));

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("window", { location: { origin: "https://farm.test" } });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  getFarmClientDataCache().clear();
});

// Calls with cookies, which keep their reads in a cache of their own.
const createClient = () => createApiClients<Router>().apiClient;

function storeQuery() {
  const shared = getFarmClientDataCache();
  const updatedAt = Date.now();
  const stored = createRouteDataCacheKey(key);
  shared.set(stored, { data: { count: 0 }, updatedAt, staleAt: updatedAt + 60_000 });
  return () => shared.isStale(stored);
}

it("invalidates a server query and another caller's read of the same key", async () => {
  const isQueryStale = storeQuery();
  const reader = createClient();
  await reader.products.get({}, { cache });
  await reader.products.get({}, { cache });
  expect(fetchMock).toHaveBeenCalledTimes(1);

  await createClient().products.post({}, { invalidate: [key] });
  expect(isQueryStale()).toBe(true);
  await reader.products.get({}, { cache });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("leaves other caches alone when the mutation fails", async () => {
  const isQueryStale = storeQuery();
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
  await createClient().products.post({}, { invalidate: [key] });
  expect(isQueryStale()).toBe(false);
});

it("invalidates the caller's own cache once", async () => {
  const shared = getFarmClientDataCache();
  storeQuery();
  const events: unknown[] = [];
  const unsubscribe = shared.subscribe(createRouteDataCacheKey(key), (event) => events.push(event));
  const { products } = createApiClients<Router>({ credentials: "omit" }).apiClient;
  await products.post({}, { invalidate: [key] });
  unsubscribe();
  expect(events).toEqual(["invalidate"]);
});

it("tells other tabs which keys a mutation invalidated", async () => {
  const messages: string[] = [];
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      postMessage(message: string) {
        messages.push(message);
      }
      close() {}
    },
  );
  const dispose = enableCrossTabCacheInvalidation({ channelName: "reach" });
  await createClient().products.post({}, { invalidate: [key] });
  await Promise.resolve();
  dispose();
  expect(messages.map((message) => decodeFarmCacheInvalidations(message))).toEqual([
    [createRouteDataCacheKey(key)],
  ]);
});

it("keeps what a server call invalidates in its request", async () => {
  vi.stubGlobal("window", undefined);
  const keys: string[] = [];
  const unsubscribe = subscribeFarmCacheInvalidation((invalidated) => keys.push(invalidated));
  const { api, apiClient } = createApiClients<Router>({ baseURL: "https://internal.test/api" });
  await _runWithAPIRequestRuntime(
    { basePath: "/api", dispatch: async () => Response.json({ ok: true }) },
    () =>
      _runWithCurrentRequest(new Request("https://farm.test/page"), async () => {
        await api.products.post({}, { invalidate: [key] });
        await apiClient.products.post({}, { invalidate: [key] });
      }),
  );
  unsubscribe();
  expect(keys).toEqual([]);
});
