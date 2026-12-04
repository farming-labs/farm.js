import { afterEach, describe, expect, it, vi } from "vitest";
import {
  configureFarmCache,
  createFarmCacheKey,
  createRouteDataCacheTag,
  defineCacheKey,
  FarmDataCache,
  getFarmDataCache,
  invalidate,
  invalidateRouteData,
  normalizeRevalidatePath,
  revalidatePath,
  revalidateTag,
  type FarmCacheAdapter,
  type FarmCacheEntry,
  unstable_cache,
  updateTag,
} from "../cache";
import {
  configureFarmObservability,
  resetFarmObservability,
  type FarmEvent,
} from "../observability";
import {
  getServerActionInvalidations,
  runWithServerActionRequest,
} from "../server-action-security";

describe("server cache primitives", () => {
  afterEach(() => {
    resetFarmObservability();
    configureFarmCache(undefined);
    getFarmDataCache().clear();
    vi.useRealTimers();
  });

  it("shares the cache across server module instances", () => {
    expect((globalThis as any)[Symbol.for("farm.dataCache")]).toBe(getFarmDataCache());
  });

  it("keeps defined cache keys runtime-compatible with structured arrays", () => {
    const productKey = defineCacheKey<{ id: string; name: string }>()(
      (id: string) => ["product", "detail", id] as const,
    );

    expect(productKey("123")).toEqual(["product", "detail", "123"]);
    expect(createFarmCacheKey(productKey("123"))).toBe(
      createFarmCacheKey(["product", "detail", "123"]),
    );
  });

  it("serializes object keys in locale-independent codepoint order", () => {
    // localeCompare would order these a, ä, b, B under an English locale and
    // a, b, B, z, ä under Swedish — the key must not depend on the host
    // locale.
    const key = createFarmCacheKey([{ b: 1, a: 2, B: 3, ä: 4 }]);
    expect(key).toBe('[{"B":number:3,"a":number:2,"b":number:1,"ä":number:4}]');
  });

  it("rejects invalid values returned by defined cache key factories", () => {
    const invalidKey = defineCacheKey<unknown>()((() => ({ scope: "product" })) as any);

    expect(() => invalidKey()).toThrow(
      "A defined cache key factory must return a string or structured array.",
    );
  });

  it("caches unstable_cache results by key parts and arguments", async () => {
    let calls = 0;
    const getProduct = unstable_cache(
      async (id: string) => {
        calls++;
        return { id, calls };
      },
      ["product"],
      { tags: ["products"], revalidate: 60 },
    );

    await expect(getProduct("a")).resolves.toEqual({ id: "a", calls: 1 });
    await expect(getProduct("a")).resolves.toEqual({ id: "a", calls: 1 });
    await expect(getProduct("b")).resolves.toEqual({ id: "b", calls: 2 });
    expect(calls).toBe(2);
  });

  it("revalidates cached entries by tag", async () => {
    let calls = 0;
    const getProducts = unstable_cache(
      async () => {
        calls++;
        return [`call-${calls}`];
      },
      ["products"],
      { tags: ["products"] },
    );

    await expect(getProducts()).resolves.toEqual(["call-1"]);
    await expect(getProducts()).resolves.toEqual(["call-1"]);

    revalidateTag("products", "max");

    await expect(getProducts()).resolves.toEqual(["call-2"]);
    expect(calls).toBe(2);
  });

  it("revalidates cached entries by path", async () => {
    let calls = 0;
    const getDashboard = unstable_cache(
      async () => {
        calls++;
        return { calls };
      },
      ["dashboard"],
      { paths: ["/dashboard/"] },
    );

    await expect(getDashboard()).resolves.toEqual({ calls: 1 });
    revalidatePath("dashboard");
    await expect(getDashboard()).resolves.toEqual({ calls: 2 });
  });

  it("revalidates PPR shell entries through the shared path cache", () => {
    const events: FarmEvent[] = [];
    configureFarmObservability({ onEvent: (event) => events.push(event) });
    const cache = getFarmDataCache();
    const key = createFarmCacheKey(["ppr", normalizeRevalidatePath("/dashboard"), ""]);

    cache.set(key, { html: "<html>dashboard</html>" }, { paths: ["/dashboard"], tags: ["ppr"] });

    expect(cache.getEntry<{ html: string }>(key)?.value.html).toContain("dashboard");

    revalidatePath("/dashboard");

    expect(cache.getEntry(key)).toBeUndefined();
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "cache.revalidatePath",
          path: "/dashboard",
          count: 1,
        }),
        expect.objectContaining({
          type: "ppr.shell.invalidated",
          route: "/dashboard",
          reason: "revalidatePath",
          count: 1,
        }),
      ]),
    );
  });

  it("keeps a shell stale when its path is revalidated while it is produced", async () => {
    // A PPR shell is rendered first and stored after. A revalidatePath() that lands during the
    // render must not be older than the shell it should have cleared.
    const shells = getFarmDataCache().pprShellCache;
    const options = { paths: ["/pricing"], tags: ["ppr"] };
    const key = createFarmCacheKey(["ppr", normalizeRevalidatePath("/pricing"), ""]);

    const raced = await shells.startWriteAsync(options);
    revalidatePath("/pricing");
    await raced.commit(key, { html: "rendered before the change" });
    expect(await shells.getEntryAsync(key)).toBeUndefined();

    const fresh = await shells.startWriteAsync(options);
    await fresh.commit(key, { html: "rendered after the change" });
    expect((await shells.getEntryAsync<{ html: string }>(key))?.value.html).toBe(
      "rendered after the change",
    );

    // A write that is released instead of committed stores nothing.
    const abandoned = await shells.startWriteAsync(options);
    abandoned.release();
    await abandoned.commit(createFarmCacheKey(["ppr", "/other", ""]), { html: "x" });
    expect(await shells.getEntryAsync(createFarmCacheKey(["ppr", "/other", ""]))).toBeUndefined();
  });

  it("supports updateTag as immediate tag invalidation", async () => {
    let calls = 0;
    const getUser = unstable_cache(
      async () => {
        calls++;
        return { calls };
      },
      ["user"],
      { tags: ["user:1"] },
    );

    await expect(getUser()).resolves.toEqual({ calls: 1 });
    updateTag("user:1");
    await expect(getUser()).resolves.toEqual({ calls: 2 });
  });

  it("invalidates route data cache entries by structured key", async () => {
    let calls = 0;
    const key = ["product", "123"] as const;
    const cacheKey = createFarmCacheKey(["route-data", key]);

    await expect(
      getFarmDataCache().getOrSet(
        cacheKey,
        async () => {
          calls++;
          return { id: "123", calls };
        },
        { tags: [createRouteDataCacheTag(key)] },
      ),
    ).resolves.toEqual({ id: "123", calls: 1 });

    await expect(
      getFarmDataCache().getOrSet(cacheKey, async () => {
        calls++;
        return { id: "123", calls };
      }),
    ).resolves.toEqual({ id: "123", calls: 1 });

    invalidate(key);

    await expect(
      getFarmDataCache().getOrSet(
        cacheKey,
        async () => {
          calls++;
          return { id: "123", calls };
        },
        { tags: [createRouteDataCacheTag(key)] },
      ),
    ).resolves.toEqual({ id: "123", calls: 2 });

    invalidateRouteData(key);

    await expect(
      getFarmDataCache().getOrSet(
        cacheKey,
        async () => {
          calls++;
          return { id: "123", calls };
        },
        { tags: [createRouteDataCacheTag(key)] },
      ),
    ).resolves.toEqual({ id: "123", calls: 3 });
  });

  it("records structured invalidations during a server action", async () => {
    const request = new Request("https://farm.test/products", { method: "POST" });

    const invalidations = await runWithServerActionRequest(request, async () => {
      invalidate(["product", "123"]);
      return getServerActionInvalidations();
    });

    expect(invalidations).toEqual([createFarmCacheKey(["product", "123"])]);
  });

  it("waits for distributed invalidation before a server action completes", async () => {
    let releaseInvalidation!: () => void;
    const invalidationGate = new Promise<void>((resolve) => {
      releaseInvalidation = resolve;
    });
    const invalidateTags = vi.fn(async () => invalidationGate);
    configureFarmCache({
      adapter: {
        get: async () => null,
        set: async () => undefined,
        delete: async () => undefined,
        getTagVersions: async () => ({}),
        invalidateTags,
      },
    });
    const request = new Request("https://farm.test/products", { method: "POST" });
    let completed = false;

    const action = runWithServerActionRequest(request, () => {
      invalidate(["product", "123"]);
      return { ok: true };
    }).then((result) => {
      completed = true;
      return result;
    });

    await Promise.resolve();
    expect(completed).toBe(false);
    expect(invalidateTags).toHaveBeenCalledOnce();

    releaseInvalidation();
    await expect(action).resolves.toEqual({ ok: true });
    expect(completed).toBe(true);
  });

  it("expires entries using revalidate seconds", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const getStats = unstable_cache(
      async () => {
        calls++;
        return { calls };
      },
      ["stats"],
      { revalidate: 1 },
    );

    await expect(getStats()).resolves.toEqual({ calls: 1 });
    await expect(getStats()).resolves.toEqual({ calls: 1 });

    vi.advanceTimersByTime(1001);

    await expect(getStats()).resolves.toEqual({ calls: 2 });
  });

  it("keeps same-named functions in separate cache entries", async () => {
    // Two different functions that happen to share the name getUser, as two
    // modules would. Before including the source in the identity, the second
    // wrapper served the first wrapper's cached data.
    const fromA = (() => {
      const getUser = async () => ({ from: "A" });
      return unstable_cache(getUser);
    })();
    const fromB = (() => {
      const getUser = async () => ({ from: "B" });
      return unstable_cache(getUser);
    })();

    await expect(fromA()).resolves.toEqual({ from: "A" });
    await expect(fromB()).resolves.toEqual({ from: "B" });
  });

  it("separates closures that capture different variables via keyParts", async () => {
    // Identity is derived from source so it stays stable across processes, which
    // means closures with identical source but different captured variables share
    // an identity. Callers disambiguate by listing the captured value in keyParts
    // (the documented contract); this keeps their entries separate.
    const makeLoader = (table: string) =>
      unstable_cache(async (id: number) => ({ table, id }), [table]);
    const users = makeLoader("users");
    const posts = makeLoader("posts");

    await expect(users(1)).resolves.toEqual({ table: "users", id: 1 });
    await expect(posts(1)).resolves.toEqual({ table: "posts", id: 1 });
  });

  it("treats revalidate: 0 as always stale", async () => {
    let calls = 0;
    const getPrices = unstable_cache(
      async () => {
        calls++;
        return { calls };
      },
      ["prices"],
      { revalidate: 0 },
    );

    await expect(getPrices()).resolves.toEqual({ calls: 1 });
    await expect(getPrices()).resolves.toEqual({ calls: 2 });
    expect(calls).toBe(2);
  });

  it("treats revalidate: 0 as always stale through a distributed adapter", async () => {
    const adapter = new TestSharedCacheAdapter();
    const cache = new FarmDataCache({ adapter, namespace: "catalog" });
    let calls = 0;
    const produce = async () => ({ calls: ++calls });

    // With an adapter configured, revalidate: 0 must still re-produce on every
    // read (same semantics as the local cache), not serve a stored entry
    // indefinitely.
    await expect(cache.getOrSet("prices", produce, { revalidate: 0 })).resolves.toEqual({
      calls: 1,
    });
    await expect(cache.getOrSet("prices", produce, { revalidate: 0 })).resolves.toEqual({
      calls: 2,
    });
    expect(calls).toBe(2);
  });

  it("rejects invalid revalidate values without conflating them with no expiry", async () => {
    const local = new FarmDataCache();
    for (const revalidate of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => local.set("invalid", { ok: true }, { revalidate })).toThrow(
        "Cache revalidate must be false or a finite, non-negative number.",
      );
    }

    expect(local.set("forever", { ok: true }, { revalidate: false }).revalidate).toBe(false);
    expect(local.set("immediate", { ok: true }, { revalidate: 0 }).revalidate).toBe(0);
    expect(local.set("ttl", { ok: true }, { revalidate: 30 }).revalidate).toBe(30);
    expect(local.set("default", { ok: true }).revalidate).toBeUndefined();

    const adapter = new TestSharedCacheAdapter();
    const distributed = new FarmDataCache({ adapter, namespace: "validation" });
    const producer = vi.fn(async () => ({ ok: true }));
    await expect(
      distributed.getOrSet("invalid", producer, { revalidate: Number.NEGATIVE_INFINITY }),
    ).rejects.toThrow("Cache revalidate must be false or a finite, non-negative number.");
    expect(producer).not.toHaveBeenCalled();
    await expect(adapter.get("validation:entry:invalid")).resolves.toBeNull();
  });

  it("bounds the default memory cache instead of retaining expired entries forever", () => {
    const cache = new FarmDataCache();
    const expiredAt = Date.now() - 60_000;

    for (let index = 0; index < 10_000; index++) {
      cache.set(`expired-${index}`, index, { createdAt: expiredAt, revalidate: 1 });
    }

    expect(cache.size).toBe(1_024);
    expect(cache.get("expired-0")).toBeUndefined();
    expect(cache.get("expired-9999", { allowStale: true })).toBe(9_999);
  });

  it("evicts the least recently used entry at a configured memory limit", () => {
    const cache = new FarmDataCache({ maxEntries: 2 });
    cache.set("first", 1);
    cache.set("second", 2);

    expect(cache.get("first")).toBe(1);
    cache.set("third", 3);

    expect(cache.get("first")).toBe(1);
    expect(cache.get("second")).toBeUndefined();
    expect(cache.get("third")).toBe(3);
  });

  it("compacts tag invalidation versions when no entry or fill needs them", async () => {
    const cache = new FarmDataCache({ maxEntries: 2 });

    for (let index = 0; index < 10_000; index++) {
      cache.revalidateTag(`unused-${index}`);
    }
    expect((cache as any).invalidatedTagVersions.size).toBe(0);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = cache.getOrSet(
      "active",
      async () => {
        await gate;
        return "old";
      },
      { tags: ["products"] },
    );
    await vi.waitFor(() => expect((cache as any).activeGenerations.size).toBe(1));

    cache.revalidateTag("products");
    expect((cache as any).invalidatedTagVersions.size).toBe(1);
    release();
    await expect(pending).resolves.toBe("old");
    expect(cache.get("active")).toBeUndefined();

    await expect(
      cache.getOrSet("active", async () => "fresh", { tags: ["products"] }),
    ).resolves.toBe("fresh");
    expect((cache as any).invalidatedTagVersions.size).toBe(0);
  });

  it("rejects invalid memory cache limits", () => {
    for (const maxEntries of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
      expect(() => new FarmDataCache({ maxEntries })).toThrow(
        "cache.maxEntries must be a positive integer.",
      );
    }
  });

  it("dedupes concurrent cache fills", async () => {
    let calls = 0;
    const getProfile = unstable_cache(async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { calls };
    }, ["profile"]);

    const [first, second] = await Promise.all([getProfile(), getProfile()]);

    expect(first).toEqual({ calls: 1 });
    expect(second).toEqual({ calls: 1 });
    expect(calls).toBe(1);
  });

  it("does not restore an in-flight cache fill after clear", async () => {
    const cache = new FarmDataCache();
    let finishFirstFill!: () => void;
    let finishSecondFill!: () => void;
    const firstFillGate = new Promise<void>((resolve) => {
      finishFirstFill = resolve;
    });
    const secondFillGate = new Promise<void>((resolve) => {
      finishSecondFill = resolve;
    });
    let calls = 0;

    const firstFill = cache.getOrSet("products", async () => {
      const value = ++calls;
      await firstFillGate;
      return { calls: value };
    });

    await vi.waitFor(() => expect(calls).toBe(1));
    cache.clear();

    const secondFill = cache.getOrSet("products", async () => {
      const value = ++calls;
      await secondFillGate;
      return { calls: value };
    });
    await vi.waitFor(() => expect(calls).toBe(2));

    finishFirstFill();
    await expect(firstFill).resolves.toEqual({ calls: 1 });
    expect(cache.get("products")).toBeUndefined();

    const dedupedFill = cache.getOrSet("products", async () => ({ calls: ++calls }));
    finishSecondFill();
    await expect(Promise.all([secondFill, dedupedFill])).resolves.toEqual([
      { calls: 2 },
      { calls: 2 },
    ]);
    expect(calls).toBe(2);
    expect(cache.get("products")).toEqual({ calls: 2 });
  });

  it("does not write an in-flight fill into a reconfigured adapter or namespace", async () => {
    const firstAdapter = new TestSharedCacheAdapter();
    const secondAdapter = new TestSharedCacheAdapter();
    const releaseLease = vi.spyOn(firstAdapter, "releaseLease");
    const cache = new FarmDataCache({ adapter: firstAdapter, namespace: "first" });
    let finishFill!: () => void;
    const fillGate = new Promise<void>((resolve) => {
      finishFill = resolve;
    });
    let started = false;

    const pending = cache.getOrSet("products", async () => {
      started = true;
      await fillGate;
      return { source: "first" };
    });

    await vi.waitFor(() => expect(started).toBe(true));
    cache.configure({ adapter: secondAdapter, namespace: "second" });
    finishFill();

    await expect(pending).resolves.toEqual({ source: "first" });
    await expect(secondAdapter.get("second:entry:products")).resolves.toBeNull();
    expect(releaseLease).toHaveBeenCalledWith("first:lease:products", "lease-1");

    await cache.getOrSet("products", async () => ({ source: "second" }));
    await expect(secondAdapter.get("second:entry:products")).resolves.toMatchObject({
      value: { source: "second" },
    });
  });

  it("reports lease release failures without replacing a successful fill", async () => {
    const events: FarmEvent[] = [];
    configureFarmObservability({ onEvent: (event) => events.push(event) });
    const adapter = new TestSharedCacheAdapter();
    const releaseError = new Error("lease release failed");
    vi.spyOn(adapter, "releaseLease").mockRejectedValue(releaseError);
    const cache = new FarmDataCache({ adapter, namespace: "release-success" });

    await expect(cache.getOrSet("products", async () => ({ ok: true }))).resolves.toEqual({
      ok: true,
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "cache.error",
        key: "products",
        operation: "set",
        error: releaseError,
      }),
    );
  });

  it("preserves the producer error when lease release also fails", async () => {
    const events: FarmEvent[] = [];
    configureFarmObservability({ onEvent: (event) => events.push(event) });
    const adapter = new TestSharedCacheAdapter();
    const producerError = new Error("producer failed");
    const releaseError = new Error("lease release failed");
    vi.spyOn(adapter, "releaseLease").mockRejectedValue(releaseError);
    const cache = new FarmDataCache({ adapter, namespace: "release-error" });

    await expect(
      cache.getOrSet("products", async () => {
        throw producerError;
      }),
    ).rejects.toBe(producerError);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "cache.error", error: releaseError }),
        expect.objectContaining({ type: "cache.error", error: producerError }),
      ]),
    );
  });

  it("does not return an entry from an adapter retired during lookup", async () => {
    const firstAdapter = new TestSharedCacheAdapter();
    const secondAdapter = new TestSharedCacheAdapter();
    let releaseLookup!: () => void;
    let markLookupStarted!: () => void;
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    const lookupStarted = new Promise<void>((resolve) => {
      markLookupStarted = resolve;
    });
    vi.spyOn(firstAdapter, "get").mockImplementation(async () => {
      markLookupStarted();
      await lookupGate;
      return {
        key: "products",
        value: { source: "first" },
        tags: [],
        createdAt: Date.now(),
      };
    });
    const cache = new FarmDataCache({ adapter: firstAdapter, namespace: "first" });
    const producer = vi.fn(async () => ({ source: "second" }));
    const pending = cache.getOrSet("products", producer);

    await lookupStarted;
    cache.configure({ adapter: secondAdapter, namespace: "second" });
    releaseLookup();

    await expect(pending).resolves.toEqual({ source: "second" });
    expect(producer).toHaveBeenCalledOnce();
    await expect(secondAdapter.get("second:entry:products")).resolves.toMatchObject({
      value: { source: "second" },
    });
  });

  it("stops waiting on a retired adapter without reacquiring its lease", async () => {
    const firstAdapter = new TestSharedCacheAdapter();
    const secondAdapter = new TestSharedCacheAdapter();
    const acquireLease = vi.spyOn(firstAdapter, "acquireLease");
    await firstAdapter.acquireLease("first:lease:products");
    let getCalls = 0;
    let releaseWaitLookup!: () => void;
    let markWaitLookupStarted!: () => void;
    const waitLookupGate = new Promise<void>((resolve) => {
      releaseWaitLookup = resolve;
    });
    const waitLookupStarted = new Promise<void>((resolve) => {
      markWaitLookupStarted = resolve;
    });
    vi.spyOn(firstAdapter, "get").mockImplementation(async () => {
      getCalls++;
      if (getCalls === 1) return null;
      markWaitLookupStarted();
      await waitLookupGate;
      return {
        key: "products",
        value: { source: "first" },
        tags: [],
        createdAt: Date.now(),
      };
    });
    const cache = new FarmDataCache({
      adapter: firstAdapter,
      namespace: "first",
      lease: { pollIntervalMs: 1, waitTimeoutMs: 100 },
    });
    const producer = vi.fn(async () => ({ source: "second" }));
    const pending = cache.getOrSet("products", producer);

    await waitLookupStarted;
    cache.configure({ adapter: secondAdapter, namespace: "second" });
    releaseWaitLookup();

    await expect(pending).resolves.toEqual({ source: "second" });
    expect(producer).toHaveBeenCalledOnce();
    expect(acquireLease).toHaveBeenCalledTimes(2);
  });

  it("does not make a local value fresh when its tag is invalidated during generation", async () => {
    const cache = new FarmDataCache();
    let finishGeneration!: () => void;
    const generationGate = new Promise<void>((resolve) => {
      finishGeneration = resolve;
    });
    let calls = 0;

    const firstGeneration = cache.getOrSet(
      "featured",
      async () => {
        calls++;
        await generationGate;
        return { calls };
      },
      { tags: ["products"] },
    );

    await vi.waitFor(() => expect(calls).toBe(1));
    cache.revalidateTag("products");
    finishGeneration();
    await expect(firstGeneration).resolves.toEqual({ calls: 1 });

    await expect(
      cache.getOrSet("featured", async () => ({ calls: ++calls }), { tags: ["products"] }),
    ).resolves.toEqual({ calls: 2 });
  });

  it("does not join an in-flight fill that started before its tag was invalidated", async () => {
    const cache = new FarmDataCache();
    let finishOldFill!: () => void;
    const oldFillGate = new Promise<void>((resolve) => {
      finishOldFill = resolve;
    });
    let started = false;

    const oldFill = cache.getOrSet(
      "featured",
      async () => {
        started = true;
        await oldFillGate;
        return "old";
      },
      { tags: ["products"] },
    );
    await vi.waitFor(() => expect(started).toBe(true));

    cache.revalidateTag("products");
    const freshRead = cache.getOrSet("featured", async () => "fresh", { tags: ["products"] });
    const dedupedRead = cache.getOrSet("featured", async () => "duplicate", {
      tags: ["products"],
    });

    await expect(freshRead).resolves.toBe("fresh");
    await expect(dedupedRead).resolves.toBe("fresh");
    finishOldFill();
    await expect(oldFill).resolves.toBe("old");
  });

  it("keeps joining an in-flight fill when an unrelated tag is invalidated", async () => {
    const cache = new FarmDataCache();
    let markStarted!: () => void;
    let finishFill!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const fillGate = new Promise<void>((resolve) => {
      finishFill = resolve;
    });
    const produce = vi.fn(async () => {
      markStarted();
      await fillGate;
      return "reviews";
    });

    const fill = cache.getOrSet("reviews", produce, { tags: ["reviews"] });
    await started;
    cache.revalidateTag("products");
    const joined = cache.getOrSet("reviews", produce, { tags: ["reviews"] });
    finishFill();

    await expect(Promise.all([fill, joined])).resolves.toEqual(["reviews", "reviews"]);
    expect(produce).toHaveBeenCalledOnce();
  });

  it("shares entries and tag invalidation through a distributed adapter", async () => {
    const adapter = new TestSharedCacheAdapter();
    const first = new FarmDataCache({ adapter, namespace: "catalog" });
    const second = new FarmDataCache({ adapter, namespace: "catalog" });
    let calls = 0;
    const produce = async () => ({ calls: ++calls });

    await expect(
      first.getOrSet("featured", produce, {
        tags: ["products"],
        revalidate: 60,
      }),
    ).resolves.toEqual({ calls: 1 });
    await expect(
      second.getOrSet("featured", produce, {
        tags: ["products"],
        revalidate: 60,
      }),
    ).resolves.toEqual({ calls: 1 });

    await first.revalidateTagAsync("products");

    await expect(
      second.getOrSet("featured", produce, {
        tags: ["products"],
        revalidate: 60,
      }),
    ).resolves.toEqual({ calls: 2 });
    expect(calls).toBe(2);
  });

  it("isolates distributed entries by cache namespace", async () => {
    const adapter = new TestSharedCacheAdapter();
    const storefront = new FarmDataCache({ adapter, namespace: "storefront" });
    const admin = new FarmDataCache({ adapter, namespace: "admin" });

    await storefront.setAsync("settings", { theme: "light" });
    await admin.setAsync("settings", { theme: "dark" });

    await expect(storefront.getEntryAsync("settings")).resolves.toMatchObject({
      value: { theme: "light" },
    });
    await expect(admin.getEntryAsync("settings")).resolves.toMatchObject({
      value: { theme: "dark" },
    });
  });

  it("deduplicates cache fills across instances with adapter leases", async () => {
    const adapter = new TestSharedCacheAdapter();
    const first = new FarmDataCache({ adapter, namespace: "catalog" });
    const second = new FarmDataCache({ adapter, namespace: "catalog" });
    let calls = 0;
    const produce = async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { calls };
    };

    const [left, right] = await Promise.all([
      first.getOrSet("popular", produce, { tags: ["products"] }),
      second.getOrSet("popular", produce, { tags: ["products"] }),
    ]);

    expect(left).toEqual({ calls: 1 });
    expect(right).toEqual({ calls: 1 });
    expect(calls).toBe(1);
  });

  it("does not make a value fresh when its tag is invalidated during generation", async () => {
    const adapter = new TestSharedCacheAdapter();
    const first = new FarmDataCache({ adapter, namespace: "catalog" });
    const second = new FarmDataCache({ adapter, namespace: "catalog" });
    let finishGeneration!: () => void;
    const generationGate = new Promise<void>((resolve) => {
      finishGeneration = resolve;
    });
    let calls = 0;

    const firstGeneration = first.getOrSet(
      "featured",
      async () => {
        calls++;
        await generationGate;
        return { calls };
      },
      { tags: ["products"] },
    );

    await vi.waitFor(() => expect(calls).toBe(1));
    await second.revalidateTagAsync("products");
    finishGeneration();
    await expect(firstGeneration).resolves.toEqual({ calls: 1 });

    await expect(
      second.getOrSet("featured", async () => ({ calls: ++calls }), { tags: ["products"] }),
    ).resolves.toEqual({ calls: 2 });
  });

  it("does not join a fill that is releasing its lease after a revalidation", async () => {
    const gate = () => {
      let open!: () => void;
      const promise = new Promise<void>((resolve) => {
        open = resolve;
      });
      return { promise, open };
    };
    const producerRead = gate();
    const finishProducer = gate();
    const lookupHeld = gate();
    const finishLookup = gate();
    const releaseStarted = gate();
    const finishRelease = gate();
    const readerDecided = gate();
    const adapter = new TestSharedCacheAdapter();
    const get = adapter.get.bind(adapter);
    const acquireLease = adapter.acquireLease.bind(adapter);
    const releaseLease = adapter.releaseLease.bind(adapter);
    let holdLookup = false;
    vi.spyOn(adapter, "get").mockImplementation(async (key) => {
      const entry = await get(key);
      if (holdLookup) {
        holdLookup = false;
        lookupHeld.open();
        await finishLookup.promise;
      }
      return entry;
    });
    vi.spyOn(adapter, "acquireLease").mockImplementation(async (key) => {
      const token = await acquireLease(key);
      if (!token) readerDecided.open();
      return token;
    });
    vi.spyOn(adapter, "releaseLease").mockImplementation(async (key, token) => {
      releaseStarted.open();
      await finishRelease.promise;
      await releaseLease(key, token);
    });
    configureFarmObservability({
      onEvent: (event) => {
        if (event.type === "cache.dedupe") readerDecided.open();
      },
    });
    const cache = new FarmDataCache({
      adapter,
      namespace: "catalog",
      lease: { pollIntervalMs: 1, waitTimeoutMs: 1 },
    });
    let data = "old";
    const produce = async () => {
      const value = data;
      producerRead.open();
      await finishProducer.promise;
      return value;
    };

    const first = cache.getOrSet("featured", produce, { tags: ["products"] });
    await producerRead.promise;
    data = "new";
    await cache.revalidateTagAsync("products");

    // The second reader misses before the first fill writes, then reaches the in-flight
    // check while the first fill is still releasing its lease.
    holdLookup = true;
    const second = cache.getOrSet("featured", produce, { tags: ["products"] });
    await lookupHeld.promise;
    finishProducer.open();
    await releaseStarted.promise;
    finishLookup.open();
    await readerDecided.promise;
    finishRelease.open();

    await expect(first).resolves.toBe("old");
    await expect(second).resolves.toBe("new");
    expect((cache as any).inflight.size).toBe(0);
    expect((cache as any).invalidatedTagVersions.size).toBe(0);
  });

  it("emits hit, miss, set, and tag revalidation observability events", async () => {
    const events: FarmEvent[] = [];
    configureFarmObservability({ onEvent: (event) => events.push(event) });
    let calls = 0;
    const getProduct = unstable_cache(
      async (id: string) => {
        calls++;
        return { id, calls };
      },
      ["observability-product"],
      { tags: ["products"], revalidate: 60 },
    );

    await getProduct("a");
    await getProduct("a");
    revalidateTag("products", "max");

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "cache.miss", level: "debug" }),
        expect.objectContaining({ type: "cache.set", tags: ["products"], revalidate: 60 }),
        expect.objectContaining({ type: "cache.hit", tags: ["products"], stale: false }),
        expect.objectContaining({ type: "cache.revalidateTag", tag: "products", count: 1 }),
      ]),
    );
    expect(events.every((event) => typeof event.timestamp === "number")).toBe(true);
  });

  it("normalizes paths and stable cache keys", () => {
    expect(normalizeRevalidatePath("https://example.com/docs/?q=1")).toBe("/docs");
    expect(normalizeRevalidatePath("HTTPS://example.com/docs?tab=api#intro")).toBe("/docs");
    expect(normalizeRevalidatePath("/docs#intro")).toBe("/docs");
    expect(normalizeRevalidatePath("docs///intro/")).toBe("/docs/intro");
    expect(normalizeRevalidatePath("/a/./products")).toBe("/a/products");
    expect(normalizeRevalidatePath("/a/../products")).toBe("/products");
    expect(normalizeRevalidatePath("../../products")).toBe("/products");
    expect(normalizeRevalidatePath("/a/%2E%2E/products")).toBe("/products");
    expect(normalizeRevalidatePath("/a/%2F/products")).toBe("/a/%2F/products");
    expect(createFarmCacheKey([{ b: 1, a: 2 }])).toBe(createFarmCacheKey([{ a: 2, b: 1 }]));
  });

  it("uses the same canonical path tag for cache writes and invalidation", () => {
    const cache = new FarmDataCache();
    cache.set("products", { ok: true }, { paths: ["/catalog/../products"] });

    expect(cache.revalidatePath("/products")).toBe(1);
    expect(cache.get("products")).toBeUndefined();
  });
});

class TestSharedCacheAdapter implements FarmCacheAdapter {
  readonly name = "test-shared";
  private entries = new Map<string, FarmCacheEntry>();
  private tagVersions = new Map<string, number>();
  private leases = new Map<string, string>();
  private version = 0;
  private leaseVersion = 0;

  async get<T>(key: string): Promise<FarmCacheEntry<T> | null> {
    return (structuredClone(this.entries.get(key)) as FarmCacheEntry<T> | undefined) ?? null;
  }

  async set<T>(key: string, entry: FarmCacheEntry<T>): Promise<void> {
    this.entries.set(key, structuredClone(entry));
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }

  async clear(): Promise<void> {
    this.entries.clear();
    this.tagVersions.clear();
    this.leases.clear();
  }

  async getTagVersions(tags: readonly string[]): Promise<Readonly<Record<string, number>>> {
    return Object.fromEntries(tags.map((tag) => [tag, this.tagVersions.get(tag) ?? 0]));
  }

  async invalidateTags(tags: readonly string[]): Promise<void> {
    const version = ++this.version;
    for (const tag of tags) {
      this.tagVersions.set(tag, version);
    }
  }

  async acquireLease(key: string): Promise<string | null> {
    if (this.leases.has(key)) return null;
    const token = `lease-${++this.leaseVersion}`;
    this.leases.set(key, token);
    return token;
  }

  async releaseLease(key: string, token: string): Promise<void> {
    if (this.leases.get(key) === token) {
      this.leases.delete(key);
    }
  }
}
