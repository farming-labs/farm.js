import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FarmDataCache, type FarmCacheAdapter, type FarmCacheEntry } from "../cache";
import { configureFarmObservability, type FarmEvent } from "../observability";
import { _runWithCurrentRequest } from "../server/request";

/** Stores text, as Redis does, so every read is a new copy. */
function jsonAdapter(
  store: Map<string, string>,
  overrides: Partial<FarmCacheAdapter> = {},
): FarmCacheAdapter {
  return {
    name: "json",
    async get<T>(key: string) {
      const text = store.get(key);
      return text === undefined ? null : (JSON.parse(text) as FarmCacheEntry<T>);
    },
    async set(key, entry) {
      store.set(key, JSON.stringify(entry));
    },
    async delete(key) {
      store.delete(key);
    },
    async clear() {
      store.clear();
    },
    ...overrides,
  };
}

function twoServers() {
  const store = new Map<string, string>();
  const server = () => new FarmDataCache({ adapter: jsonAdapter(store), namespace: "app" });
  return { first: server(), second: server() };
}

const aSecondLater = () => vi.setSystemTime(Date.now() + 1_000);

/**
 * A server keeps what it read from a shared adapter for a moment. The adapter stays the
 * authority: what another server writes, deletes or clears must not stay hidden behind the copy.
 */
describe("a cache adapter shared by two servers", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("serves a new value after the other server clears the cache", async () => {
    const { first, second } = twoServers();
    let price = 1;
    const read = (server: FarmDataCache) => server.getOrSet("price", () => price);
    expect([await read(first), await read(second), await read(second)]).toEqual([1, 1, 1]);

    price = 2;
    await first.clearAsync();
    aSecondLater();
    expect([await read(first), await read(second)]).toEqual([2, 2]);
  });

  it("asks the adapter to clear the entries of the app's namespace", async () => {
    const clear = vi.fn(async (_keyPrefix?: string) => {});
    await new FarmDataCache({
      adapter: jsonAdapter(new Map(), { clear }),
      namespace: "shop",
    }).clearAsync();
    expect(clear.mock.calls).toEqual([["shop:entry:"]]);
  });

  it("reads a value again once the store has lost the version of its tag", async () => {
    const store = new Map<string, string>();
    const server = () => new FarmDataCache({ adapter: jsonAdapter(store), namespace: "app" });
    let price = 1;
    const read = () => server().getOrSet("price", () => price, { tags: ["prices"] });

    await server().revalidateTagAsync("prices");
    expect(await read()).toBe(1);
    price = 2;
    expect(await read()).toBe(1);

    // A Redis that is full removes keys on its own. The value may be older than an invalidation.
    store.delete("app:tag:prices");
    expect(await read()).toBe(2);

    // Only once: the new value was written without a version, and the next invalidation counts.
    price = 3;
    expect(await read()).toBe(2);
    await server().revalidateTagAsync("prices");
    expect(await read()).toBe(3);
  });

  it("sees an entry the other server replaces or deletes", async () => {
    const { first, second } = twoServers();
    await first.setAsync("price", 1);
    expect((await second.getEntryAsync("price"))?.value).toBe(1);

    await first.setAsync("price", 2);
    aSecondLater();
    expect((await second.getEntryAsync("price"))?.value).toBe(2);

    await first.deleteAsync("price");
    aSecondLater();
    expect(await second.getEntryAsync("price")).toBeUndefined();
  });

  it("sees a revalidated tag while a long request runs", async () => {
    const { first, second } = twoServers();
    let stock = 1;
    const read = () => first.getOrSet("stock", () => stock, { tags: ["stock"] });

    await _runWithCurrentRequest(new Request("https://farm.test/stream"), async () => {
      expect(await read()).toBe(1);

      stock = 2;
      await second.revalidateTagAsync("stock");
      aSecondLater();
      expect(await read()).toBe(2);

      // Another request of this server: nothing to wait for.
      stock = 3;
      await _runWithCurrentRequest(new Request("https://farm.test/save"), () =>
        first.revalidateTagAsync("stock"),
      );
      expect(await read()).toBe(3);
    });
  });
});

describe("a read from a cache adapter", () => {
  it.each(["deleteAsync", "setAsync", "clearAsync"] as const)(
    "is not kept when %s runs at the same time",
    async (write) => {
      const store = new Map<string, string>();
      let answer = Promise.resolve();
      let asked = () => {};
      const json = jsonAdapter(store);
      const cache = new FarmDataCache({
        namespace: "app",
        adapter: jsonAdapter(store, {
          async get<T>(key: string) {
            const entry = await json.get<T>(key);
            asked();
            await answer;
            return entry;
          },
        }),
      });
      await new FarmDataCache({ adapter: json, namespace: "app" }).setAsync("price", "old");

      let release = () => {};
      answer = new Promise((resolve) => (release = resolve));
      const reading = new Promise<void>((resolve) => (asked = resolve));
      const slow = cache.getEntryAsync("price");
      await reading;
      await (write === "setAsync" ? cache.setAsync("price", "new") : cache[write]("price"));
      release();
      await slow;

      expect((await cache.getEntryAsync("price"))?.value).toBe(
        write === "setAsync" ? "new" : undefined,
      );
    },
  );

  it("is not kept when it starts while the adapter is being cleared", async () => {
    const store = new Map<string, string>();
    let clear = () => {};
    const cache = new FarmDataCache({
      namespace: "app",
      adapter: jsonAdapter(store, {
        clear: () =>
          new Promise((resolve) => {
            clear = () => {
              store.clear();
              resolve();
            };
          }),
      }),
    });
    await cache.setAsync("price", "old");

    const clearing = cache.clearAsync();
    expect((await cache.getEntryAsync("price"))?.value).toBe("old");
    clear();
    await clearing;
    expect(await cache.getEntryAsync("price")).toBeUndefined();
  });

  it("of a tag version is not shared after the adapter was cleared", async () => {
    let version = 5;
    let answer = Promise.resolve();
    const getTagVersions = vi.fn(async (tags: readonly string[]) => {
      const versions = Object.fromEntries(tags.map((tag) => [tag, version]));
      await answer;
      return versions;
    });
    const cache = new FarmDataCache({
      namespace: "app",
      adapter: jsonAdapter(new Map(), {
        getTagVersions,
        invalidateTags: async () => {},
        async clear() {
          version = 0;
        },
      }),
    });

    let release = () => {};
    answer = new Promise((resolve) => (release = resolve));
    const before = cache.setAsync("before", 1, { tags: ["price"] });
    await cache.clearAsync();
    answer = Promise.resolve();
    const after = cache.setAsync("after", 1, { tags: ["price"] });
    release();
    await before;
    expect((await after).tagVersions).toEqual({ price: 0 });
  });

  it("gives a value in the same form on the server that stored it", async () => {
    const { first, second } = twoServers();
    class Money {
      constructor(readonly cents: number) {}
      toJSON() {
        return (this.cents / 100).toFixed(2);
      }
    }
    const produce = () => ({ price: new Money(999) as Money | string });
    await first.getOrSet("product", produce);
    expect(await first.getOrSet("product", produce)).toEqual({ price: "9.99" });
    expect(await second.getOrSet("product", produce)).toEqual({ price: "9.99" });
  });
});

describe("a cache adapter that is down", () => {
  const down = () => Promise.reject(new Error("The store is down"));

  function outage() {
    const store = new Map<string, string>();
    const calls: string[] = [];
    let isDown = true;
    const json = jsonAdapter(store);
    const answer =
      <TArgs extends unknown[], TResult>(
        name: string,
        work: (...args: TArgs) => Promise<TResult>,
      ) =>
      (...args: TArgs): Promise<TResult> => {
        calls.push(name);
        return isDown ? down() : work(...args);
      };
    const cache = new FarmDataCache({
      namespace: "app",
      adapter: {
        get: answer("get", json.get) as FarmCacheAdapter["get"],
        set: answer("set", json.set),
        delete: answer("delete", json.delete),
        clear: answer("clear", async () => store.clear()),
        getTagVersions: answer("getTagVersions", async (tags: readonly string[]) =>
          Object.fromEntries(tags.map((tag) => [tag, 0])),
        ),
        invalidateTags: answer("invalidateTags", async () => {}),
        acquireLease: answer("acquireLease", async () => "token"),
        releaseLease: answer("releaseLease", async () => {}),
      },
    });
    return { cache, calls, store, setDown: (value: boolean) => void (isDown = value) };
  }

  let logged: ReturnType<typeof vi.spyOn>;
  let errors: FarmEvent[];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Away from the previous test: the message is written once in a while only.
    vi.setSystemTime(Date.now() + Math.random() * 1e12);
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
    errors = [];
    configureFarmObservability({
      onEvent: (event) => {
        if (event.type === "cache.error") errors.push(event);
      },
    });
  });
  afterEach(() => {
    configureFarmObservability(undefined);
    logged.mockRestore();
    vi.useRealTimers();
  });

  it("computes the value, and stores it again once the adapter answers", async () => {
    const { cache, calls, setDown } = outage();
    let runs = 0;
    const read = () => cache.getOrSet("price", () => ++runs, { tags: ["price"] });

    expect([await read(), await read()]).toEqual([1, 2]);
    // One failed read each. It does not wait for a lease, a tag version or a write as well.
    expect(calls).toEqual(["get", "get"]);
    expect(errors).toEqual([
      expect.objectContaining({ key: "price", operation: "get" }),
      expect.objectContaining({ key: "price", operation: "get" }),
    ]);
    expect(logged).toHaveBeenCalledTimes(1);

    setDown(false);
    expect([await read(), await read()]).toEqual([3, 3]);
  });

  it.each(["acquireLease", "getTagVersions", "set"])(
    "answers when only %s fails, and keeps nothing",
    async (method) => {
      const unhandled: unknown[] = [];
      const listener = (reason: unknown) => void unhandled.push(reason);
      process.on("unhandledRejection", listener);
      try {
        const { cache, setDown, store } = outage();
        setDown(false);
        vi.spyOn((cache as any).adapter, method).mockImplementation(down);
        let runs = 0;
        const read = () => cache.getOrSet("price", () => ++runs, { tags: ["price"] });

        expect([await read(), await read()]).toEqual([1, 2]);
        expect(store.size).toBe(0);
        expect(errors).toHaveLength(2);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", listener);
      }
    },
  );

  it("does not store an entry that it starts before its value is known", async () => {
    const { cache, store, setDown } = outage();
    const write = await cache.startWriteAsync({ tags: ["ppr"] });
    setDown(false);
    expect(await write.commit("shell", "<p>1</p>")).toBeUndefined();

    const next = await cache.startWriteAsync({ tags: ["ppr"] });
    setDown(true);
    expect(await next.commit("shell", "<p>2</p>")).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it("still rejects a mistake in the options or the value of an entry", async () => {
    const { cache, setDown } = outage();
    setDown(false);
    const write = await cache.startWriteAsync({ tags: ["ppr"], revalidate: -1 });
    await expect(write.commit("shell", "<p></p>")).rejects.toThrow(/revalidate/i);

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(cache.getOrSet("circular", () => circular)).rejects.toThrow(/circular/i);
    expect(logged).not.toHaveBeenCalled();
  });

  it("still fails what has to reach the adapter", async () => {
    const { cache } = outage();
    for (const change of [
      () => cache.revalidateTagAsync("price"),
      () => cache.revalidateTagAsync("price", { source: "updateTag" }),
      () => cache.revalidatePathAsync("/price"),
      () => cache.setAsync("price", 1),
      () => cache.deleteAsync("price"),
      () => cache.clearAsync(),
    ]) {
      await expect(change()).rejects.toThrow("The store is down");
    }
  });
});
