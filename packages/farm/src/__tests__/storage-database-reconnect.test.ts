// @vitest-environment node

import { EventEmitter, once } from "node:events";
import type { AddressInfo } from "node:net";
import { createServer, type Connection as ServerConnection } from "mysql2";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "db0";
import { mysqlStorage } from "../storage";
import { createReconnectingDatabaseDriver } from "../storage/database-driver";

const cleanup: (() => unknown)[] = [];

afterEach(async () => {
  for (const clean of cleanup.splice(0).reverse()) await clean();
});

const VALUE_COLUMN = {
  catalog: "def",
  schema: "kv",
  table: "unstorage",
  orgTable: "unstorage",
  name: "value",
  orgName: "value",
  characterSet: 33,
  columnLength: 255,
  columnType: 253,
  flags: 0,
  decimals: 0,
};

/** A MySQL server, from the package that the storage driver connects with. */
async function startMysqlServer(port = 0) {
  const server = createServer() as any;
  const connections: any[] = [];
  const state = { closeOnNextQuery: false };
  server.on("connection", (connection: ServerConnection & any) => {
    connections.push(connection);
    connection.on("error", () => {});
    connection.serverHandshake({
      protocolVersion: 10,
      serverVersion: "8.0.0",
      connectionId: connections.length,
      statusFlags: 2,
      characterSet: 33,
      capabilityFlags: 0xffffff,
      authCallback: (_: unknown, done: (error: null) => void) => done(null),
    });
    connection.on("query", (sql: string) => {
      if (state.closeOnNextQuery) {
        state.closeOnNextQuery = false;
        connection.stream.destroy();
        return;
      }
      connection.sequenceId = 1;
      if (/^select/i.test(sql)) connection.writeTextResult([{ value: "stored" }], [VALUE_COLUMN]);
      else connection.writeOk();
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const stop = async () => {
    for (const connection of connections) connection.stream.destroy();
    await new Promise<void>((resolve) => server._server.close(() => resolve()));
  };
  return { connections, state, stop, port: (server._server.address() as AddressInfo).port };
}

function connectTo(port: number) {
  const storage = mysqlStorage({ host: "127.0.0.1", port, user: "farm", database: "kv" });
  cleanup.push(() => storage.dispose().catch(() => {}));
  return storage;
}

describe("storage in a database whose connection closes", () => {
  it("connects again after the server closed an idle connection", async () => {
    const server = await startMysqlServer();
    cleanup.push(server.stop);
    const storage = connectTo(server.port);
    expect(await storage.getItem("a")).toBe("stored");

    const driver = await storage.resolveDriver();
    const client = (await (driver.getInstance!() as Database).getInstance()) as EventEmitter;
    const closed = once(client, "end");
    server.connections[0].stream.destroy();
    await closed;

    expect(await storage.getItem("a")).toBe("stored");
    expect(server.connections).toHaveLength(2);
  });

  it("runs an operation again when its connection closes under it", async () => {
    const server = await startMysqlServer();
    cleanup.push(server.stop);
    const storage = connectTo(server.port);
    expect(await storage.getItem("a")).toBe("stored");

    server.state.closeOnNextQuery = true;
    expect(await Promise.all([storage.getItem("a"), storage.getItem("b")])).toEqual([
      "stored",
      "stored",
    ]);
    expect(server.connections).toHaveLength(2);
  });

  it("connects once the server is up, after a first connection that failed", async () => {
    const first = await startMysqlServer();
    await first.stop();
    const storage = connectTo(first.port);
    await expect(storage.getItem("a")).rejects.toThrow("ECONNREFUSED");

    const server = await startMysqlServer(first.port);
    cleanup.push(server.stop);
    expect(await storage.getItem("a")).toBe("stored");
  });

  describe("with a client like the one of Postgres", () => {
    function createFixture() {
      const opened: { client: EventEmitter; dispose: ReturnType<typeof vi.fn>; get: any }[] = [];
      const driver = createReconnectingDatabaseDriver(() => {
        const client = new EventEmitter();
        const dispose = vi.fn(async () => {});
        const get = vi.fn(async (key: string) => `${key} from ${opened.length}`);
        opened.push({ client, dispose, get });
        return {
          database: { getInstance: async () => client, dispose } as any,
          driver: { name: "db0", getItem: (key: string) => get(key) } as any,
        };
      });
      return { opened, read: (key: string) => driver.getItem!(key, {}) };
    }

    it("listens to the error event, which would end the process", async () => {
      const { opened, read } = createFixture();
      expect(await read("a")).toBe("a from 1");

      // An `error` event without a listener throws.
      opened[0].client.emit("error", new Error("Connection terminated unexpectedly"));
      expect(await read("a")).toBe("a from 2");
      expect(opened[0].dispose).toHaveBeenCalledOnce();
      expect(opened[1].dispose).not.toHaveBeenCalled();
    });

    it("connects again after the client reports the end of its connection", async () => {
      const { opened, read } = createFixture();
      expect(await read("a")).toBe("a from 1");

      opened[0].client.emit("end");
      expect(await read("a")).toBe("a from 2");
    });

    it("runs an operation again when the server ends the session under it", async () => {
      const { opened, read } = createFixture();
      expect(await read("a")).toBe("a from 1");

      const terminated = Object.assign(new Error("terminating connection"), { code: "57P01" });
      opened[0].get.mockRejectedValueOnce(terminated);
      expect(await read("a")).toBe("a from 2");
    });

    it("keeps the connection when a query fails", async () => {
      const { opened, read } = createFixture();
      expect(await read("a")).toBe("a from 1");

      const tooLong = Object.assign(new Error("value too long"), { code: "22001" });
      opened[0].get.mockRejectedValueOnce(tooLong);
      await expect(read("a")).rejects.toBe(tooLong);
      expect(opened[0].get).toHaveBeenCalledTimes(2);
      expect(await read("a")).toBe("a from 1");
    });

    it("lets operations end before it closes the connection they run on", async () => {
      const { opened, read } = createFixture();
      let finish!: (value: string) => void;
      opened[0].get
        .mockImplementationOnce(() => new Promise<string>((resolve) => (finish = resolve)))
        .mockRejectedValueOnce(new Error("permission denied for table unstorage"));

      const slow = read("slow");
      await expect(read("a")).rejects.toThrow("permission denied");
      expect(opened[0].dispose).not.toHaveBeenCalled();

      finish("slow value");
      expect(await slow).toBe("slow value");
      await vi.waitFor(() => expect(opened[0].dispose).toHaveBeenCalledOnce());
      expect(await read("a")).toBe("a from 2");
    });
  });
});
