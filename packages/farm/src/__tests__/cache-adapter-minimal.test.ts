import { describe, expect, it } from "vitest";
import { FarmDataCache, type FarmCacheAdapter, type FarmCacheEntry } from "../cache";
import { _runWithCurrentRequest } from "../server/request";

/**
 * `getTagVersions` and `invalidateTags` are optional on a cache adapter. An adapter with only
 * get/set/delete keeps tag versions as entries of its own, so revalidateTag and revalidatePath
 * reach every server sharing it. They used to be ignored silently.
 */
function minimalAdapter(store = new Map<string, FarmCacheEntry>()): FarmCacheAdapter {
  return {
    name: "minimal",
    async get<T>(key: string) {
      return (store.get(key) as FarmCacheEntry<T> | undefined) ?? null;
    },
    async set<T>(key: string, entry: FarmCacheEntry<T>) {
      store.set(key, structuredClone(entry) as FarmCacheEntry);
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

describe("a cache adapter with only get, set and delete", () => {
  it("lets revalidateTagAsync and revalidatePathAsync reach another server", async () => {
    const store = new Map<string, FarmCacheEntry>();
    const writer = new FarmDataCache({ adapter: minimalAdapter(store), namespace: "app" });
    const reader = new FarmDataCache({ adapter: minimalAdapter(store), namespace: "app" });
    let calls = 0;
    const produce = () => ++calls;

    expect(await writer.getOrSet("product", produce, { tags: ["products"] })).toBe(1);
    expect(await reader.getOrSet("product", produce, { tags: ["products"] })).toBe(1);

    await writer.revalidateTagAsync("products");
    expect(await reader.getOrSet("product", produce, { tags: ["products"] })).toBe(2);

    expect(await reader.getOrSet("pricing", produce, { paths: ["/pricing"] })).toBe(3);
    await writer.revalidatePathAsync("/pricing");
    expect(await reader.getOrSet("pricing", produce, { paths: ["/pricing"] })).toBe(4);
    expect(await reader.getOrSet("pricing", produce, { paths: ["/pricing"] })).toBe(4);
  });

  it("serves a hot entry without reading it from the adapter again", async () => {
    const store = new Map<string, FarmCacheEntry>();
    const inner = minimalAdapter(store);
    let entryReads = 0;
    const adapter: FarmCacheAdapter = {
      ...inner,
      async get<T>(key: string) {
        if (key.includes(":entry:")) entryReads += 1;
        return inner.get(key);
      },
    };
    const cache = new FarmDataCache({ adapter, namespace: "app" });
    let calls = 0;

    expect(await cache.getOrSet("product", () => ++calls, { tags: ["products"] })).toBe(1);
    const readsAfterMiss = entryReads;
    // The first hit reads what the adapter stored, and the next ones reuse it.
    expect(await cache.getOrSet("product", () => ++calls, { tags: ["products"] })).toBe(1);
    expect(entryReads).toBe(readsAfterMiss + 1);
    expect(await cache.getOrSet("product", () => ++calls, { tags: ["products"] })).toBe(1);
    expect(entryReads).toBe(readsAfterMiss + 1);
    expect(calls).toBe(1);

    await cache.revalidateTagAsync("products");
    expect(await cache.getOrSet("product", () => ++calls, { tags: ["products"] })).toBe(2);
    expect(calls).toBe(2);
  });

  it("keeps entries without a revalidated tag", async () => {
    const store = new Map<string, FarmCacheEntry>();
    const cache = new FarmDataCache({ adapter: minimalAdapter(store), namespace: "app" });
    let calls = 0;
    expect(await cache.getOrSet("a", () => ++calls, { tags: ["a"] })).toBe(1);
    expect(await cache.getOrSet("b", () => ++calls, { tags: ["b"] })).toBe(2);
    await cache.revalidateTagAsync("a");
    expect(await cache.getOrSet("b", () => ++calls, { tags: ["b"] })).toBe(2);
    expect(await cache.getOrSet("a", () => ++calls, { tags: ["a"] })).toBe(3);
  });

  it("reads a tag version once per request, then again after it ends", async () => {
    const store = new Map<string, FarmCacheEntry>();
    const inner = minimalAdapter(store);
    let tagReads = 0;
    const adapter: FarmCacheAdapter = {
      ...inner,
      async get<T>(key: string) {
        if (key.includes(":tag:")) tagReads += 1;
        return inner.get(key);
      },
    };
    const cache = new FarmDataCache({ adapter, namespace: "app" });
    let calls = 0;
    const produce = () => ++calls;

    await _runWithCurrentRequest(new Request("https://farm.test/shop"), async () => {
      const first = await Promise.all([
        cache.getOrSet("a", produce, { tags: ["products"] }),
        cache.getOrSet("b", produce, { tags: ["products"] }),
      ]);
      expect(first).toEqual([1, 2]);
      expect(tagReads).toBe(1);
      expect(await cache.getOrSet("c", produce, { tags: ["products"] })).toBe(3);
      expect(tagReads).toBe(1);
    });

    expect(await cache.getOrSet("c", produce, { tags: ["products"] })).toBe(3);
    expect(tagReads).toBe(2);

    await _runWithCurrentRequest(new Request("https://farm.test/shop-again"), async () => {
      expect(await cache.getOrSet("c", produce, { tags: ["products"] })).toBe(3);
      const seen = tagReads;
      await cache.revalidateTagAsync("products");
      expect(await cache.getOrSet("a", produce, { tags: ["products"] })).toBe(4);
      expect(tagReads).toBeGreaterThan(seen);
    });
  });
});
