// @vitest-environment node

import { EventEmitter } from "node:events";
import { createServer, type Server, type ServerResponse } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendWebResponse } from "../server/response";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        }),
    ),
  );
});

function createChunkStream(chunkCount: number, chunkBytes: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= chunkCount) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(new Uint8Array(chunkBytes).fill(120));
    },
  });
}

async function listen(server: Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

describe("sendWebResponse", () => {
  it.each([1, 128])(
    "streams a %i-chunk body without racing each read against disconnect",
    async (count) => {
      const res = Object.assign(new EventEmitter(), { write: vi.fn(() => true), end: vi.fn() });
      const response = new Response(createChunkStream(count, 1));
      const race = vi.spyOn(Promise, "race");
      try {
        await sendWebResponse(res as unknown as ServerResponse, response);
        expect(res.write).toHaveBeenCalledTimes(count);
        expect(res.end).toHaveBeenCalledTimes(1);
        expect(res.eventNames()).toEqual([]);
        expect(race).toHaveBeenCalledTimes(0);
      } finally {
        race.mockRestore();
      }
    },
  );

  it("settles when the client disconnects while the body is waiting for data", async () => {
    let bodyCancelled = false;
    let settleHandler!: (result: "returned" | "threw") => void;
    const handlerSettled = new Promise<"returned" | "threw">((resolve) => {
      settleHandler = resolve;
    });
    const server = createServer((_req, res) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("ready"));
        },
        cancel() {
          bodyCancelled = true;
        },
      });

      void sendWebResponse(res, new Response(stream)).then(
        () => settleHandler("returned"),
        () => settleHandler("threw"),
      );
    });
    const port = await listen(server);

    await new Promise<void>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () => {
        socket.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n");
      });
      socket.once("data", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", reject);
    });

    await expect(handlerSettled).resolves.toBe("returned");
    expect(bodyCancelled).toBe(true);
  });

  it("settles when the client disconnects mid-stream under backpressure", async () => {
    let handlerSettled: "pending" | "returned" | "threw" = "pending";
    const server = createServer((_req, res) => {
      void sendWebResponse(
        res,
        new Response(createChunkStream(2_000, 64 * 1024), {
          headers: { "content-type": "application/octet-stream" },
        }),
      ).then(
        () => {
          handlerSettled = "returned";
        },
        () => {
          handlerSettled = "threw";
        },
      );
    });
    const port = await listen(server);

    // Read one chunk, then vanish — the closed-tab / cancelled-download case.
    await new Promise<void>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () => {
        socket.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n");
      });
      socket.once("data", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", reject);
    });

    // The old code awaited a drain that never comes and stayed pending forever.
    const deadline = Date.now() + 5_000;
    while (handlerSettled === "pending" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(handlerSettled).toBe("returned");
  });

  it("delivers complete bodies to clients that read normally", async () => {
    const chunkCount = 64;
    const chunkBytes = 16 * 1024;
    const server = createServer((_req, res) => {
      void sendWebResponse(
        res,
        new Response(createChunkStream(chunkCount, chunkBytes), {
          headers: { "content-type": "application/octet-stream" },
        }),
      );
    });
    const port = await listen(server);

    const received = await fetch(`http://127.0.0.1:${port}/`).then((response) =>
      response.arrayBuffer(),
    );
    expect(received.byteLength).toBe(chunkCount * chunkBytes);
  });
});
