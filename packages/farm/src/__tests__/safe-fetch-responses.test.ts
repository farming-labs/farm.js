// @vitest-environment node
import { createServer, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import v8 from "node:v8";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSafeFetch, SafeFetchError } from "../safe-fetch";

v8.setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

// Answers with exact bytes, so a test can send what `node:http` wouldn't.
let server: Server;
let origin: string;
let answer: (socket: Socket) => void;
const sockets = new Set<Socket>();

beforeAll(async () => {
  server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    socket.once("data", () => answer(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const fetchSafely = createSafeFetch({ dangerouslyAllowAddresses: ["127.0.0.1"] });

const head = (...lines: string[]) => `${lines.join("\r\n")}\r\n\r\n`;

/** Whether `promise` settles; a hang fails its assertion instead of the test's time limit. */
function settle<T>(promise: Promise<T>): Promise<T | "hangs"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<"hangs">((resolve) => {
      timer = setTimeout(() => resolve("hangs"), 3_000);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function refusalCode(promise: Promise<unknown>): Promise<unknown> {
  const error = await settle(promise).catch((reason: unknown) => reason);
  return error instanceof SafeFetchError ? error.code : error;
}

describe("safeFetch with a server that answers badly", () => {
  // An error outside the caller's promise ends an app's process, so the tests collect them.
  const uncaught = vi.fn();
  let listeners: NodeJS.UncaughtExceptionListener[] = [];
  beforeEach(() => {
    uncaught.mockReset();
    listeners = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException").on("uncaughtException", uncaught);
  });
  afterEach(() => {
    process.removeAllListeners("uncaughtException");
    for (const listener of listeners) process.on("uncaughtException", listener);
  });

  it.each([
    ["GET", 204],
    ["GET", 304],
    ["HEAD", 200],
  ])(
    "takes a %s response with status %i that names an encoding but has no body",
    async (...test) => {
      const [method, status] = test;
      for (const encoding of ["gzip", "deflate", "br"]) {
        answer = (socket) =>
          socket.end(head(`HTTP/1.1 ${status} Fine`, `content-encoding: ${encoding}`));
        const response = await fetchSafely(origin, { method });
        expect(response.status).toBe(status);
        expect(response.body).toBeNull();
        // The decoder reports its error once the connection has ended.
        await vi.waitFor(() => expect(sockets.size).toBe(0));
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(uncaught).not.toHaveBeenCalled();
    },
  );

  it("refuses a response that can't be read", async () => {
    answer = (socket) => socket.end(`${head("HTTP/1.1 200 a\u0001b", "content-length: 2")}ok`);
    expect(await refusalCode(fetchSafely(origin))).toBe("INVALID_RESPONSE");
    expect(uncaught).not.toHaveBeenCalled();
  });

  it("refuses a switch to another protocol", async () => {
    answer = (socket) => {
      socket.write(head("HTTP/1.1 101 Switching", "connection: upgrade", "upgrade: other"));
    };
    expect(await refusalCode(fetchSafely(origin))).toBe("INVALID_RESPONSE");
    await vi.waitFor(() => expect(sockets.size).toBe(0));
  });

  it.each([
    ["with a length", "content-length: 10"],
    // Without a length the body ends when the connection does, so a cut looks complete.
    ["without a length", "connection: close"],
  ])("ends a slow body %s with the signal's reason", async (_name, header) => {
    answer = (socket) => {
      socket.write(`${head("HTTP/1.1 200 OK", header)}part`);
    };
    const reason = new Error("too slow");
    const controller = new AbortController();
    const response = await fetchSafely(origin, { signal: controller.signal });
    const text = response.text();
    // Garbage collection must not cut the caller's signal off from the body.
    text.catch(() => {});
    await new Promise((resolve) => setImmediate(resolve));
    collectGarbage();
    await new Promise((resolve) => setTimeout(resolve, 20));
    collectGarbage();
    controller.abort(reason);
    await expect(settle(text)).rejects.toBe(reason);
    await vi.waitFor(() => expect(sockets.size).toBe(0));
  });

  it("closes the connection when a compressed body is cancelled", async () => {
    const body = gzipSync(Buffer.alloc(4_000_000, "abc"), { level: 0 });
    answer = (socket) => {
      socket.write(
        head("HTTP/1.1 200 OK", "content-encoding: gzip", `content-length: ${body.length}`),
      );
      socket.write(body);
    };
    const response = await fetchSafely(origin);
    await response.body!.cancel();
    await vi.waitFor(() => expect(sockets.size).toBe(0));
  });
});
