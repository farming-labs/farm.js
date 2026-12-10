import { injectRSCPayload } from "rsc-html-stream/server";
import { describe, expect, it } from "vitest";

// The SSR entry (entries/ssr.ts) pipes React's HTML through `injectRSCPayload` into the response.
// A response that goes away mid-stream, from a closed connection or a dev server restart, cancels
// that stream. The injector flushes the HTML it buffered from a timer: that flush must not throw,
// since nothing catches it there and the error ends the server process.
describe("RSC payload injection into the HTML stream", () => {
  it("leaves the process running when the response is cancelled before a flush", async () => {
    const errors: unknown[] = [];
    const record = (error: unknown) => errors.push(error);
    process.on("unhandledRejection", record);
    process.on("uncaughtException", record);
    try {
      let html!: ReadableStreamDefaultController<Uint8Array>;
      const htmlStream = new ReadableStream<Uint8Array>({
        start: (controller) => void (html = controller),
      });
      // The RSC payload is still streaming.
      const rscStream = new ReadableStream<Uint8Array>();
      const reader = htmlStream.pipeThrough(injectRSCPayload(rscStream)).getReader();

      // The response reads; React writes a chunk, which the injector buffers until its timer.
      const read = reader.read().catch(() => undefined);
      html.enqueue(new TextEncoder().encode("<html><body><p>first</p>"));
      for (let turn = 0; turn < 10; turn++) await Promise.resolve();
      // The connection closes before that timer runs.
      await reader.cancel(new Error("The connection closed."));
      await read;

      // The injector's timer, then the rejections it left unhandled, if any.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setImmediate(resolve));
      expect(errors).toEqual([]);
    } finally {
      process.off("unhandledRejection", record);
      process.off("uncaughtException", record);
    }
  });
});
