import { describe, expect, it } from "vitest";
import { z } from "zod";
import { configureFarmCache, FarmDataCache, type FarmCacheAdapter } from "../cache";
import { createServerQuery } from "../server-query";

/** Stores text, as Redis and the storage drivers do. */
function textAdapter(store = new Map<string, string>()) {
  const adapter: FarmCacheAdapter = {
    name: "text",
    async get(key) {
      const text = store.get(key);
      return text === undefined ? null : JSON.parse(text);
    },
    async set(key, entry) {
      store.set(key, JSON.stringify(entry));
    },
    async delete(key) {
      store.delete(key);
    },
  };
  return { adapter, store };
}

/** What a second server reads after the first one stored `value`. */
async function stored<T>(value: T): Promise<unknown> {
  const { adapter } = textAdapter();
  const server = () => new FarmDataCache({ adapter, namespace: "app" });
  await server().getOrSet("value", () => value);
  return server().getOrSet("value", () => {
    throw new Error("The value is in the cache");
  });
}

describe("values in a shared cache", () => {
  it.each([
    ["dates in rows", [{ id: 1, createdAt: new Date("2026-12-31T23:59:59.999Z"), title: "A" }]],
    ["a date", new Date(0)],
    ["a big integer", { views: 12345678901234567890n }],
    ["a map", new Map([["a", { at: new Date(1) }]])],
    ["a set", { tags: new Set(["a", "b"]) }],
    ["a URL", { home: new URL("https://farm.test/a?b=c") }],
    ["bytes", { file: new Uint8Array([0, 127, 255]) }],
    ["numbers that JSON has no text for", [Number.NaN, Infinity, -Infinity, -0]],
    ["undefined in a list", [1, undefined, 2]],
    ["an object whose keys look like a tag", { $: "D", v: "2026", at: new Date(2) }],
    ["an object whose key looks like the wrapper", { "$farm.value": { $: "D", v: "2026" } }],
  ])("keep %s", async (_name, value) => {
    expect(await stored(value)).toStrictEqual(value);
  });

  it("are stored as they are when JSON keeps them", async () => {
    const { adapter, store } = textAdapter();
    const cache = new FarmDataCache({ adapter, namespace: "app" });
    const value = { title: "A", tags: ["a"], price: 1.5, note: null, missing: undefined };
    await cache.setAsync("value", value);
    expect(JSON.parse(store.get("app:entry:value")!).value).toEqual({
      title: "A",
      tags: ["a"],
      price: 1.5,
      note: null,
    });
  });

  it("read an entry from before this encoding", async () => {
    const { adapter, store } = textAdapter();
    const value = { at: "1970-01-01T00:00:00.000Z", $: "D" };
    store.set("app:entry:value", JSON.stringify({ key: "value", value, tags: [], createdAt: 0 }));
    const cache = new FarmDataCache({ adapter, namespace: "app" });
    expect((await cache.getEntryAsync("value"))?.value).toEqual(value);
  });

  it("use the toJSON of a class instance", async () => {
    class Decimal {
      constructor(readonly digits: string) {}
      toJSON() {
        return this.digits;
      }
    }
    expect(await stored({ price: new Decimal("9.99"), at: new Date(0) })).toEqual({
      price: "9.99",
      at: new Date(0),
    });
  });

  it("use the toJSON of a plain object, which finds its values unchanged", async () => {
    const event = { at: new Date(0), toJSON: () => ({ year: event.at.getUTCFullYear() }) };
    const self = {
      at: new Date(0),
      toJSON() {
        return { year: this.at.getUTCFullYear() };
      },
    };
    expect(await stored({ event, self })).toEqual({ event: { year: 1970 }, self: { year: 1970 } });
  });

  it("do not change the value that the caller has", async () => {
    const value = { at: new Date(0), list: [undefined, 1n], nested: { tags: new Set(["a"]) } };
    await stored(value);
    expect(value).toStrictEqual({
      at: new Date(0),
      list: [undefined, 1n],
      nested: { tags: new Set(["a"]) },
    });
  });

  it("keep a __proto__ key as a key", async () => {
    const value = JSON.parse('{"__proto__": {"admin": true}}') as Record<string, unknown>;
    Object.defineProperty(value, "__proto__", { value: { at: new Date(0) } });
    const read = (await stored({ value })) as { value: object };
    expect(Object.getPrototypeOf(read.value)).toBe(Object.prototype);
    expect(Object.keys(read.value)).toEqual(["__proto__"]);
  });

  it("leave a circular value to the adapter", async () => {
    const value: Record<string, unknown> = { at: new Date(0) };
    value.self = value;
    await expect(stored(value)).rejects.toThrow(/circular/i);
  });

  it("pass the output schema of a server query on every read", async () => {
    configureFarmCache({ adapter: textAdapter().adapter, namespace: "app" });
    try {
      const posts = createServerQuery({
        key: () => ["cache-adapter-values"],
        staleTime: "1m",
        output: z.array(z.object({ createdAt: z.date() })),
        handler: () => {
          runs++;
          return [{ createdAt: new Date(0) }];
        },
      });
      let runs = 0;
      expect(await posts()).toEqual([{ createdAt: new Date(0) }]);
      expect(await posts()).toEqual([{ createdAt: new Date(0) }]);
      expect(runs).toBe(1);
    } finally {
      configureFarmCache(undefined);
    }
  });
});
