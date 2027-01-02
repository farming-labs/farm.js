import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import memoryDriver from "unstorage/drivers/memory";
import { middleware } from "../middleware/chain";
import { createContext } from "../middleware/context";
import {
  _collectFarmStorageModules,
  createFarmStorage,
  createStorageClient,
  defineStorageClient,
  disposeStorage,
  getStorage,
  initStorage,
  localStorage,
  memoryStorage,
  mongodbStorage,
  mysqlStorage,
  postgresStorage,
  redisStorage,
  s3Storage,
  sqliteStorage,
  upstashStorage,
  vercelKVStorage,
  resolveStorageRuntimeClient,
} from "../storage";
import type { MiddlewareContext } from "../middleware/types";

const tempDirs = new Set<string>();
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
const supportsNodeSqlite = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 5);

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
}

async function executeChain(handlers: any[], ctx: MiddlewareContext) {
  let index = 0;

  const executeNext = async (): Promise<void> => {
    if (index < handlers.length && !ctx._handled) {
      const handler = handlers[index++];
      await handler(ctx, executeNext);
    }
  };

  await executeNext();
}

function createMockRequest(url: string, method = "GET"): IncomingMessage {
  const socket = new Socket();
  Object.defineProperty(socket, "remoteAddress", {
    configurable: true,
    value: "127.0.0.1",
  });

  const req = new IncomingMessage(socket);
  req.url = url;
  req.method = method;
  req.headers = {
    host: "localhost:3000",
  };
  return req;
}

function createMockResponse(): ServerResponse {
  const res = new ServerResponse(createMockRequest("/"));
  res.writeHead = vi.fn().mockReturnValue(res);
  res.end = vi
    .fn()
    .mockImplementation((chunk?: any, encoding?: BufferEncoding, cb?: (() => void) | undefined) => {
      if (typeof cb === "function") {
        cb();
      }
      return res;
    });
  res.setHeader = vi.fn();
  return res;
}

describe("Storage", () => {
  beforeEach(async () => {
    await disposeStorage();
  });

  afterEach(async () => {
    await disposeStorage();

    await Promise.all(
      [...tempDirs].map(async (dir) => {
        await rm(dir, { recursive: true, force: true });
        tempDirs.delete(dir);
      }),
    );
  });

  it("creates an in-memory storage by default", async () => {
    const storage = await createFarmStorage();

    await storage.setItem("greeting", { hello: "world" });

    expect(await storage.getItem("greeting")).toEqual({ hello: "world" });

    await storage.dispose();
  });

  it("disposes initialized drivers when a later mount fails", async () => {
    const rootDriver = memoryDriver();
    const mountedDriver = memoryDriver();
    const disposeRoot = vi.fn();
    const disposeMount = vi.fn();
    rootDriver.dispose = disposeRoot;
    mountedDriver.dispose = disposeMount;

    await expect(
      createFarmStorage({
        driver: rootDriver,
        mounts: {
          ready: { driver: mountedDriver },
          failed: {
            driver: async () => {
              throw new Error("mount failed");
            },
          },
        },
      }),
    ).rejects.toThrow("mount failed");

    expect(disposeRoot).toHaveBeenCalledOnce();
    expect(disposeMount).toHaveBeenCalledOnce();
  });

  it("re-creates the driver after dispose instead of reviving the disposed one", async () => {
    const created: Array<{ isDisposed: () => boolean }> = [];

    function createScriptedDriver() {
      const data = new Map<string, string>();
      let disposed = false;
      const assertOpen = () => {
        if (disposed) throw new Error("driver used after dispose");
      };
      return {
        isDisposed: () => disposed,
        driver: {
          name: "scripted",
          hasItem: (key: string) => {
            assertOpen();
            return data.has(key);
          },
          getItem: (key: string) => {
            assertOpen();
            return data.get(key) ?? null;
          },
          setItem: (key: string, value: string) => {
            assertOpen();
            data.set(key, value);
          },
          removeItem: (key: string) => {
            assertOpen();
            data.delete(key);
          },
          getKeys: () => {
            assertOpen();
            return [...data.keys()];
          },
          dispose: () => {
            disposed = true;
          },
        },
      };
    }

    const client = defineStorageClient(() => {
      const scripted = createScriptedDriver();
      created.push(scripted);
      return scripted.driver as never;
    });

    await client.setItem("greeting", "hello");
    expect(created).toHaveLength(1);

    await client.dispose();
    expect(created[0].isDisposed()).toBe(true);

    // A fresh driver must back post-dispose usage, not the disposed one.
    await client.setItem("farewell", "goodbye");
    expect(created).toHaveLength(2);
    await expect(client.getItem("farewell")).resolves.toBe("goodbye");
  });

  it("retries initialization after a driver factory failure", async () => {
    const data = new Map<string, string>();
    let attempts = 0;
    const client = defineStorageClient(() => {
      attempts++;
      if (attempts === 1) throw new Error("temporary storage failure");

      return {
        name: "retryable",
        hasItem: (key: string) => data.has(key),
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => {
          data.set(key, value);
        },
        removeItem: (key: string) => {
          data.delete(key);
        },
        getKeys: () => [...data.keys()],
      } as never;
    });

    const firstAttempts = await Promise.allSettled([client.ready(), client.ready()]);
    expect(firstAttempts.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(attempts).toBe(1);

    await client.setItem("status", "ready");

    expect(attempts).toBe(2);
    await expect(client.getItem("status")).resolves.toBe("ready");
  });

  it("supports mounted local namespaces with shorthand options", async () => {
    const dir = await createTempDir("farm-storage-local-");
    const cacheClient = localStorage({ base: dir });

    await initStorage({
      mounts: {
        cache: cacheClient,
      },
    });

    const cache = getStorage("cache");
    await cache.setItem("users", { total: 1 });

    expect(await cache.getItem("users")).toEqual({ total: 1 });
    expect(await readdir(dir)).not.toHaveLength(0);
  });

  // A name that normalizes to nothing used to return the root store, which
  // holds every other namespace's keys.
  it("refuses a namespace that names nothing", async () => {
    await initStorage({});
    await getStorage("tenantA").setItem("secret", "A-data");

    for (const namespace of [" ", "/", "::", ":/\\"]) {
      expect(() => getStorage(namespace)).toThrow(/names no namespace/);
    }
    expect(await getStorage().getKeys()).toEqual(["tenantA:secret"]);
    expect(await getStorage("").getKeys()).toEqual(["tenantA:secret"]);
    expect(await getStorage("/tenantA/").getItem("secret")).toBe("A-data");
  });

  it("lists the driver modules a config loads by name, for a production bundle", () => {
    expect(
      _collectFarmStorageModules({
        driver: "redis",
        mounts: {
          files: localStorage({ base: "/tmp/files" }),
          notes: { driver: "fs-lite", base: "/tmp/notes" },
          db: sqliteStorage({ path: "/tmp/app.db" }),
          own: defineStorageClient(() => memoryDriver()),
        },
      }).sort(),
    ).toEqual(
      [
        "db0",
        "db0/connectors/node-sqlite",
        "unstorage/drivers/db0",
        "unstorage/drivers/fs-lite",
        "unstorage/drivers/redis",
      ].sort(),
    );
    expect(_collectFarmStorageModules(localStorage())).toEqual(["unstorage/drivers/fs-lite"]);
    // Memory is core's static default, never loaded by name.
    expect(
      _collectFarmStorageModules({ driver: "memory", mounts: { cache: memoryStorage() } }),
    ).toEqual([]);
    expect(_collectFarmStorageModules(undefined)).toEqual([]);
  });

  it("stores the active storage instance on globalThis", async () => {
    const key = Symbol.for("farmjs.storage.global");
    const storage = await initStorage({});
    expect((globalThis as Record<PropertyKey, unknown>)[key]).toBe(storage);
  });

  it("clears mounted namespaces without wiping unrelated storage", async () => {
    const dir = await createTempDir("farm-storage-mounted-clear-");

    await initStorage({
      mounts: {
        cache: localStorage({ base: dir }),
      },
    });

    await getStorage().setItem("root", { ok: true });
    const cache = getStorage("cache");
    await cache.setItem("users", { total: 1 });
    await cache.setItem("posts", { total: 2 });

    await cache.clear();

    expect(await cache.getKeys()).toEqual([]);
    expect(await getStorage().getItem("root")).toEqual({ ok: true });
  });

  it("clears only the requested base within a namespace", async () => {
    const dir = await createTempDir("farm-storage-scoped-clear-");

    await initStorage({
      mounts: {
        cache: localStorage({ base: dir }),
      },
    });

    const cache = getStorage("cache");
    await cache.setItem("sessions:a", { id: "a" });
    await cache.setItem("profiles:b", { id: "b" });

    await cache.clear("sessions");

    expect(await cache.getItem("sessions:a")).toBeNull();
    expect(await cache.getItem("profiles:b")).toEqual({ id: "b" });
  });

  it("does not let a namespaced handle dispose or observe the whole store", async () => {
    await initStorage({
      mounts: {
        nsA: { driver: memoryDriver() },
        nsB: { driver: memoryDriver() },
      },
    });

    await getStorage("nsB").setItem("secret", "vb");

    // watch on nsA must only see nsA's writes, and with the namespace stripped.
    const nsA = getStorage("nsA");
    const seen: string[] = [];
    const unwatch = await nsA.watch((_event, key) => seen.push(key));
    await getStorage("nsB").setItem("leak", "x");
    await getStorage("nsA").setItem("own", "y");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await unwatch();
    expect(seen).toEqual(["own"]);

    // getMounts on nsA must not enumerate other namespaces.
    expect(
      getStorage("nsA")
        .getMounts()
        .every((mount) => !mount.base.startsWith("nsB")),
    ).toBe(true);

    // dispose on a namespaced handle must not tear down the global store.
    await getStorage("nsA").dispose();
    expect(await getStorage("nsB").getItem("secret")).toBe("vb");
  });

  it.skipIf(!supportsNodeSqlite)(
    "supports sqlite storage with a simple path-based config",
    async () => {
      const dir = await createTempDir("farm-storage-sqlite-");
      const dbPath = path.join(dir, "app.sqlite");
      const sqliteClient = sqliteStorage({
        path: dbPath,
        tableName: "farm_storage_test",
      });

      const storage = await createFarmStorage(sqliteClient);

      await storage.setItem("user", { name: "Ada", role: "admin" });

      expect(await storage.getItem("user")).toEqual({
        name: "Ada",
        role: "admin",
      });

      await storage.dispose();
      expect(await readdir(dir)).not.toHaveLength(0);
    },
  );

  it.skipIf(!supportsNodeSqlite)(
    "lets helper-created clients act like ready storage instances",
    async () => {
      const dir = await createTempDir("farm-storage-ready-");
      const sqlite = sqliteStorage({
        path: path.join(dir, "ready.sqlite"),
        tableName: "ready_store",
      });

      await sqlite.setItem("project", { name: "farm" });

      expect(await sqlite.getItem("project")).toEqual({ name: "farm" });

      await sqlite.dispose();
    },
  );

  it("preserves storage.client for helper-created Farm storage clients", async () => {
    const backing = createStorageClient({
      driver: "memory",
    });
    await backing.setItem("project", { name: "farm" });

    const storage = await createFarmStorage({
      client: backing,
    });

    expect(await storage.getItem("project")).toEqual({ name: "farm" });

    await storage.dispose();
  });

  it("treats non-Farm storage.client values as runtime clients", async () => {
    const runtimeClient = {
      prepare() {},
      exec() {},
    };
    const storage = await createFarmStorage({
      driver: "memory",
      client: runtimeClient,
    });

    await storage.setItem("key", "value");

    expect(await storage.getItem("key")).toBe("value");
    expect(await resolveStorageRuntimeClient({ client: runtimeClient })).toBe(runtimeClient);

    await storage.dispose();
  });

  it.skipIf(!supportsNodeSqlite)(
    "persists sqlite data across recreated instances and supports delete/clear",
    async () => {
      const dir = await createTempDir("farm-storage-persist-");
      const dbPath = path.join(dir, "persist.sqlite");

      const first = sqliteStorage({
        path: dbPath,
        tableName: "persist_store",
      });

      await first.setItems([
        { key: "item:1", value: { label: "one" } },
        { key: "item:2", value: { label: "two" } },
      ]);
      await first.dispose();

      const second = sqliteStorage({
        path: dbPath,
        tableName: "persist_store",
      });

      expect(await second.getItem("item:1")).toEqual({ label: "one" });
      expect(await second.getItem("item:2")).toEqual({ label: "two" });

      await second.removeItem("item:1");
      expect(await second.getItem("item:1")).toBeNull();

      await second.clear();
      expect(await second.getKeys()).toEqual([]);

      await second.dispose();
    },
  );

  it("does not use a non-atomic KV mount for rate limiting", async () => {
    const dir = await createTempDir("farm-storage-ratelimit-");

    await initStorage({
      mounts: {
        ratelimit: {
          driver: "local",
          base: dir,
        },
      },
    });

    const chain = middleware().rateLimit({
      window: "1m",
      requests: 1,
    });
    const { handlers } = chain.build();

    const firstReq = createMockRequest("/limited");
    const firstRes = createMockResponse();
    await executeChain(handlers, createContext(firstReq, firstRes));

    const secondReq = createMockRequest("/limited");
    const secondRes = createMockResponse();
    await executeChain(handlers, createContext(secondReq, secondRes));

    expect(secondRes.writeHead).toHaveBeenCalledWith(429, expect.any(Object));
    expect(await getStorage("ratelimit").getKeys()).toHaveLength(0);
  });

  it.skipIf(!supportsNodeSqlite)(
    "supports reusable created clients in config mounts and root client config",
    async () => {
      const rootDir = await createTempDir("farm-storage-root-");
      const sessionDir = await createTempDir("farm-storage-session-");

      const rootClient = sqliteStorage({
        path: path.join(rootDir, "root.sqlite"),
        tableName: "root_store",
      });
      const sessionClient = createStorageClient({
        driver: "local",
        base: sessionDir,
      });

      await initStorage({
        client: rootClient,
        mounts: {
          sessions: sessionClient,
        },
      });

      await getStorage().setItem("app", { healthy: true });
      await getStorage("sessions").setItem("user:1", { id: 1 });

      expect(await getStorage().getItem("app")).toEqual({ healthy: true });
      expect(await getStorage("sessions").getItem("user:1")).toEqual({ id: 1 });
      expect(await readdir(rootDir)).not.toHaveLength(0);
      expect(await readdir(sessionDir)).not.toHaveLength(0);
    },
  );

  it("creates ready helper clients for common remote backends", async () => {
    const redis = redisStorage({ url: "redis://localhost:6379" });
    const postgres = postgresStorage({
      url: "postgres://localhost:5432/app",
      tableName: "app_store",
    });
    const mysql = mysqlStorage({
      host: "localhost",
      user: "root",
      password: "secret",
      database: "app",
      tableName: "app_store",
    });
    const mongo = mongodbStorage({
      connectionString: "mongodb://localhost:27017",
      databaseName: "app",
      collectionName: "storage",
    });
    const s3 = s3Storage({
      bucket: "demo-bucket",
      region: "us-east-1",
      accessKeyId: "key",
      secretAccessKey: "secret",
    });
    const upstash = upstashStorage({
      url: "https://example.upstash.io",
      token: "token",
    });
    const vercelKV = vercelKVStorage({});

    expect(redis.kind).toBe("farm-storage-client");
    expect(postgres.kind).toBe("farm-storage-client");
    expect(mysql.kind).toBe("farm-storage-client");
    expect(mongo.kind).toBe("farm-storage-client");
    expect(s3.kind).toBe("farm-storage-client");
    expect(upstash.kind).toBe("farm-storage-client");
    expect(vercelKV.kind).toBe("farm-storage-client");

    expect(typeof redis.setItem).toBe("function");
    expect(typeof postgres.getItem).toBe("function");
    expect(typeof mysql.setItems).toBe("function");
    expect(typeof mongo.getKeys).toBe("function");
    expect(typeof s3.removeItem).toBe("function");
    expect(typeof upstash.clear).toBe("function");
    expect(typeof vercelKV.hasItem).toBe("function");
  });

  const postgresTestUrl = process.env.FARM_TEST_POSTGRES_URL;
  if (process.env.FARM_REQUIRE_TEST_POSTGRES === "1" && !postgresTestUrl) {
    throw new Error("FARM_TEST_POSTGRES_URL is required for the Postgres storage test job.");
  }
  const itWithPostgres = postgresTestUrl ? it : it.skip;

  itWithPostgres(
    "supports postgres storage against a real database",
    async () => {
      const tableName = `farm_pg_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
      const pg = postgresStorage({
        url: postgresTestUrl!,
        tableName,
      });

      await pg.setItem("user:1", { id: 1, name: "Ada" });
      await pg.setItems([
        { key: "user:2", value: { id: 2, name: "Grace" } },
        { key: "user:3", value: { id: 3, name: "Linus" } },
      ]);

      expect(await pg.getItem("user:1")).toEqual({ id: 1, name: "Ada" });
      expect(await pg.getItem("user:2")).toEqual({ id: 2, name: "Grace" });

      await pg.removeItem("user:2");
      expect(await pg.getItem("user:2")).toBeNull();

      await pg.clear();
      expect(await pg.getKeys()).toEqual([]);

      await pg.dispose();
    },
    30_000,
  );

  itWithPostgres(
    "keeps working after the server ended its postgres session",
    async () => {
      const tableName = `farm_pg_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
      const storage = postgresStorage({ url: postgresTestUrl!, tableName });
      const { default: pg } = await import("pg");
      const admin = new pg.Client(postgresTestUrl);
      await admin.connect();
      const endSession = () =>
        admin.query(
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND query LIKE $1",
          [`%${tableName}%`],
        );

      try {
        await storage.setItem("user:1", { id: 1 });

        const ended = [{ pg_terminate_backend: true }];
        expect((await endSession()).rows).toEqual(ended);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(await storage.getItem("user:1")).toEqual({ id: 1 });

        // Read at once, before the client can notice that its session ended.
        const ending = endSession();
        expect(await storage.getItem("user:1")).toEqual({ id: 1 });
        expect((await ending).rows).toEqual(ended);
        expect(await storage.getItem("user:1")).toEqual({ id: 1 });
      } finally {
        await storage.dispose();
        await admin.query(`DROP TABLE IF EXISTS ${tableName}`);
        await admin.end();
      }
    },
    30_000,
  );
});
