import { PassThrough, Readable } from "node:stream";
import { createGzip, gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pauseOnDestroy } from "../pause-on-destroy";

const immediate = () => new Promise((resolve) => setImmediate(resolve));

describe("pauseOnDestroy", () => {
  // Node throws from a timer tick, which only this event hears of.
  const listeners = process.listeners("uncaughtException");
  const uncaught = vi.fn();
  beforeEach(() => {
    uncaught.mockClear();
    process.removeAllListeners("uncaughtException").on("uncaughtException", uncaught);
  });
  afterEach(() => {
    process.removeAllListeners("uncaughtException");
    for (const listener of listeners) process.on("uncaughtException", listener);
  });

  it.each([
    ["a plain stream", () => new PassThrough()],
    ["a compressor", () => createGzip({ level: 0 })],
  ])("lets a reader leave %s at any moment", async (_name, create) => {
    for (const reads of [0, 1, 2, 3]) {
      for (const wait of [undefined, () => null, () => new Promise(process.nextTick), immediate]) {
        const stream = pauseOnDestroy(create());
        for (let chunk = 0; chunk < 6; chunk++) stream.write(Buffer.alloc(40_000));
        // A compressor's output takes a moment.
        while (stream.readableLength < stream.readableHighWaterMark) await immediate();
        const reader = Readable.toWeb(stream).getReader();
        for (let read = 0; read < reads; read++) await reader.read();
        void reader.read().catch(() => {});
        if (wait) await wait();
        await reader.cancel();
        await immediate();
        expect(stream.destroyed).toBe(true);
      }
    }
    expect(uncaught).not.toHaveBeenCalled();
  });

  it("keeps a complete read and the reason a stream failed", async () => {
    const compressed = pauseOnDestroy(createGzip());
    compressed.end(Buffer.alloc(500_000, "farm"));
    const body = await new Response(Readable.toWeb(compressed) as ReadableStream).arrayBuffer();
    expect(gunzipSync(Buffer.from(body))).toEqual(Buffer.alloc(500_000, "farm"));

    const failing = pauseOnDestroy(new PassThrough());
    const read = Readable.toWeb(failing).getReader().read();
    failing.destroy(new Error("source failed"));
    await expect(read).rejects.toThrow("source failed");
  });
});
