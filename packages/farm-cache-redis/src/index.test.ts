import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FarmCacheEntry } from "@farm.js/core/cache";
import { redisCache, redisRateLimitStorage, type FarmRedisClient } from "./index";

const isVersion = (version: unknown) => Number.isSafeInteger(version) && Number(version) > 0;

describe("redisCache", () => {
  it("stores entries, increments tag versions, and owns leases", async () => {
    const client = new FakeRedis();
    const adapter = redisCache({ client, prefix: "test" });
    const entry: FarmCacheEntry<{ id: string }> = {
      key: "product:1",
      value: { id: "1" },
      tags: ["products"],
      tagVersions: { products: 0 },
      createdAt: Date.now(),
    };

    await adapter.set("product:1", entry);
    await expect(adapter.get("product:1")).resolves.toEqual(entry);
    await expect(adapter.getTagVersions?.(["products"])).resolves.toEqual({
      products: 0,
    });

    await adapter.invalidateTags?.(["products"]);
    await expect(adapter.getTagVersions?.(["products"])).resolves.toEqual({
      products: expect.toSatisfy(isVersion),
    });

    const lease = await adapter.acquireLease?.("product:1", 1_000);
    expect(lease).toEqual(expect.any(String));
    await expect(adapter.acquireLease?.("product:1", 1_000)).resolves.toBeNull();

    await adapter.releaseLease?.("product:1", "not-the-owner");
    await expect(adapter.acquireLease?.("product:1", 1_000)).resolves.toBeNull();

    await adapter.releaseLease?.("product:1", lease!);
    await expect(adapter.acquireLease?.("product:1", 1_000)).resolves.toEqual(expect.any(String));
  });

  it("expires entries that carry expiresAt and keeps the rest", async () => {
    const client = new FakeRedis();
    const adapter = redisCache({ client, prefix: "test" });
    const createdAt = Date.now();
    const base = { value: "x", tags: [], createdAt };

    await adapter.set("finite", {
      ...base,
      key: "finite",
      revalidate: 30,
      expiresAt: createdAt + 90_000,
    });
    await adapter.set("forever", { ...base, key: "forever", revalidate: false });

    const finiteTtl = await client.pttl("test:finite");
    expect(finiteTtl).toBeGreaterThan(89_000);
    expect(finiteTtl).toBeLessThanOrEqual(90_000);
    await expect(client.pttl("test:forever")).resolves.toBe(-1);

    // Rewriting an entry without an expiry drops the old one.
    await adapter.set("finite", { ...base, key: "finite", revalidate: false });
    await expect(client.pttl("test:finite")).resolves.toBe(-1);
  });
});

describe("redisCache in a Redis Cluster", () => {
  it("reads the tag versions one by one once the cluster refuses them together", async () => {
    const client = new FakeRedis();
    const mget = vi.fn(async () => {
      throw new Error("CROSSSLOT Keys in request don't hash to the same slot");
    });
    const adapter = redisCache({ client: Object.assign(client, { mget }) });
    await adapter.invalidateTags!(["posts"]);
    const get = vi.spyOn(client, "get");

    for (let round = 0; round < 2; round += 1) {
      const versions = await adapter.getTagVersions!(["posts", "authors"]);
      expect(Object.keys(versions)).toEqual(["posts", "authors"]);
      expect(versions.posts).toBeGreaterThan(0);
      expect(versions.authors).toBe(0);
      expect(get.mock.calls.splice(0)).toEqual([
        ["farm-cache:tag-version:posts"],
        ["farm-cache:tag-version:authors"],
      ]);
    }
    expect(mget).toHaveBeenCalledTimes(1);
  });

  it("reports any other failure of the read", async () => {
    const mget = async () => {
      throw new Error("Connection is closed.");
    };
    const adapter = redisCache({ client: Object.assign(new FakeRedis(), { mget }) });
    await expect(adapter.getTagVersions!(["posts", "authors"])).rejects.toThrow("is closed");
  });
});

describe("redisCache tag versions", () => {
  const versionOf = async (adapter: ReturnType<typeof redisCache>) =>
    (await adapter.getTagVersions!(["posts"])).posts!;

  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("grow with every invalidation, also within one millisecond", async () => {
    const adapter = redisCache({ client: new FakeRedis() });
    const versions: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      await adapter.invalidateTags!(["posts"]);
      versions.push(await versionOf(adapter));
    }
    expect(versions).toEqual([Date.now(), Date.now() + 1, Date.now() + 2]);
  });

  it("stay above the versions from before Redis evicted the key", async () => {
    const client = new FakeRedis();
    const adapter = redisCache({ client });
    for (let round = 0; round < 5; round += 1) await adapter.invalidateTags!(["posts"]);
    const before = await versionOf(adapter);

    await client.del("farm-cache:tag-version:posts");
    vi.setSystemTime(Date.now() + 1_000);
    await adapter.invalidateTags!(["posts"]);

    expect(await versionOf(adapter)).toBeGreaterThan(before);
  });

  it("continue from a count that an earlier release stored", async () => {
    const client = new FakeRedis();
    const adapter = redisCache({ client });
    await client.set("farm-cache:tag-version:posts", "5");
    await adapter.invalidateTags!(["posts"]);
    expect(await versionOf(adapter)).toBeGreaterThan(5);
  });
});

describe("redisCache clear", () => {
  const entry = (key: string) => ({ key, value: 1, tags: [], createdAt: 1 });

  it("removes the entries of a namespace, and nothing else", async () => {
    const client = new FakeRedis();
    const adapter = redisCache({ client, prefix: "test" });
    const removed = Array.from({ length: 5 }, (_, index) => `shop:entry:/p/${index}`);
    const kept = ["shop2:entry:a", "blog:entry:a"];
    for (const key of [...removed, ...kept]) await adapter.set(key, entry(key));
    await adapter.invalidateTags?.(["shop:tag:products"]);
    await client.set("session:1", "other data");

    await adapter.clear?.("shop:entry:");

    for (const key of removed) await expect(adapter.get(key)).resolves.toBeNull();
    for (const key of kept) await expect(adapter.get(key)).resolves.toEqual(entry(key));
    await expect(adapter.getTagVersions?.(["shop:tag:products"])).resolves.toEqual({
      "shop:tag:products": expect.toSatisfy(isVersion),
    });
    await expect(client.get("session:1")).resolves.toBe("other data");
  });

  it("removes the entries of every namespace when it gets no prefix", async () => {
    const client = new FakeRedis();
    const adapter = redisCache({ client, prefix: "test" });
    await adapter.set("shop:entry:a", entry("shop:entry:a"));
    await adapter.set("blog:entry:a", entry("blog:entry:a"));
    await adapter.invalidateTags?.(["shop:tag:products"]);

    await adapter.clear?.();

    await expect(adapter.get("shop:entry:a")).resolves.toBeNull();
    await expect(adapter.get("blog:entry:a")).resolves.toBeNull();
    await expect(adapter.getTagVersions?.(["shop:tag:products"])).resolves.toEqual({
      "shop:tag:products": expect.toSatisfy(isVersion),
    });
  });

  it("takes the characters of a pattern literally", async () => {
    const client = new FakeRedis();
    const adapter = redisCache({ client, prefix: "te[s]t*" });
    await adapter.set("sh?p:entry:a", entry("sh?p:entry:a"));
    await adapter.set("shop:entry:a", entry("shop:entry:a"));

    await adapter.clear?.("sh?p:entry:");

    await expect(adapter.get("sh?p:entry:a")).resolves.toBeNull();
    await expect(adapter.get("shop:entry:a")).resolves.toMatchObject({ value: 1 });
  });
});

describe("redisRateLimitStorage", () => {
  it("increments and initializes expiry in one Redis script operation", async () => {
    const client = new FakeRedis();
    const storage = redisRateLimitStorage({ client, prefix: "limits" });

    await expect(storage.increment("account:42", 60_000)).resolves.toMatchObject({ count: 1 });
    await expect(storage.increment("account:42", 60_000)).resolves.toMatchObject({ count: 2 });

    expect(client.evalCalls).toHaveLength(2);
    expect(client.evalCalls[0]).toMatchObject({
      numberOfKeys: 1,
      args: ["limits:account:42", "60000"],
    });
    expect(client.evalCalls[0].script).toContain('redis.call("INCR", KEYS[1])');
    expect(client.evalCalls[0].script).toContain("ttl <= 0");
    await expect(storage.get?.("account:42")).resolves.toMatchObject({ count: 2 });
  });
});

describe.each([
  { name: "redisCache", create: redisCache },
  { name: "redisRateLimitStorage", create: redisRateLimitStorage },
])("$name client factory", ({ create }) => {
  it("shares each connection attempt and retries after a rejection", async () => {
    let attempts = 0;
    const adapter = create({
      client: async () => {
        if (++attempts === 1) throw new Error("Redis offline");
        return new FakeRedis();
      },
    });
    const read = () => adapter.get!("key");
    const first = await Promise.allSettled([read(), read()]);
    expect(first.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(attempts).toBe(1);

    await expect(Promise.all([read(), read()])).resolves.toEqual([null, null]);
    await expect(read()).resolves.toBeNull();
    expect(attempts).toBe(2);
  });
});

class FakeRedis implements FarmRedisClient {
  readonly evalCalls: Array<{ script: string; numberOfKeys: number; args: string[] }> = [];
  private values = new Map<string, string>();
  private expiresAt = new Map<string, number>();

  private read(key: string): string | null {
    const expiry = this.expiresAt.get(key);
    if (expiry !== undefined && expiry <= Date.now()) {
      this.values.delete(key);
      this.expiresAt.delete(key);
    }
    return this.values.get(key) ?? null;
  }

  async get(key: string): Promise<string | null> {
    return this.read(key);
  }

  async set(key: string, value: string, ...args: unknown[]): Promise<unknown> {
    if (args.includes("NX") && this.read(key) !== null) return null;
    this.values.set(key, value);
    // Like Redis, a SET without an expiry clears any previous one.
    this.expiresAt.delete(key);
    const pxIndex = args.indexOf("PX");
    if (pxIndex >= 0 && typeof args[pxIndex + 1] === "number") {
      this.expiresAt.set(key, Date.now() + Number(args[pxIndex + 1]));
    }
    return "OK";
  }

  async del(key: string): Promise<number> {
    this.expiresAt.delete(key);
    return this.values.delete(key) ? 1 : 0;
  }

  async incr(key: string): Promise<number> {
    const next = Number(this.read(key) ?? 0) + 1;
    this.values.set(key, String(next));
    return next;
  }

  async pttl(key: string): Promise<number> {
    if (this.read(key) === null) return -2;
    const expiry = this.expiresAt.get(key);
    return expiry === undefined ? -1 : Math.max(0, expiry - Date.now());
  }

  async mget(...keys: string[]): Promise<Array<string | null>> {
    return Promise.all(keys.map((key) => this.get(key)));
  }

  async eval(script: string, numberOfKeys: number, ...args: string[]): Promise<unknown> {
    this.evalCalls.push({ script, numberOfKeys, args });
    const [key, arg] = args;
    if (script.includes('redis.call("SCAN"')) {
      // Two keys a page. As in Redis, a backslash makes the next character of a pattern literal.
      const pattern = key.replace(/[*?[\]\\]/g, "\\$&") + args[2];
      const matcher = new RegExp(
        `^${pattern.replace(/\\.|[\s\S]/g, (part) =>
          part === "*" ? "[\\s\\S]*" : `\\u{${part.slice(-1).codePointAt(0)!.toString(16)}}`,
        )}$`,
        "u",
      );
      const matches = [...this.values.keys()].filter((candidate) => matcher.test(candidate));
      for (const match of matches.slice(0, 2)) await this.del(match);
      return matches.length > 2 ? "7" : "0";
    }

    if (script.includes("math.max(current + 1")) {
      this.values.set(key, String(Math.max(Number(this.read(key) ?? 0) + 1, Number(arg))));
      return 1;
    }

    if (script.includes('redis.call("INCR"')) {
      const count = Number(this.read(key) ?? 0) + 1;
      this.values.set(key, String(count));
      const expiry = this.expiresAt.get(key);
      let ttl = expiry === undefined ? -1 : Math.max(0, expiry - Date.now());
      if (count === 1 || ttl <= 0) {
        ttl = Number(arg);
        this.expiresAt.set(key, Date.now() + ttl);
      }
      return [count, ttl];
    }

    if (this.read(key) !== arg) return 0;
    return this.del(key);
  }
}
