import { randomBytes } from "node:crypto";
import * as zlib from "node:zlib";
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants,
  createBrotliCompress,
  gunzipSync,
} from "node:zlib";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PluginManager } from "../plugin";
import {
  _setZstdCompressionSupportedForTests,
  compressFarmResponse,
  createCompressionPlugin,
  isZstdCompressionSupported,
} from "../plugins/compression";

function createManager() {
  const manager = new PluginManager({
    config: {},
    isDev: false,
    isProd: true,
  });
  manager.addPlugin(createCompressionPlugin());
  return manager;
}

describe("compression plugin", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("compresses response bytes and removes the identity content length", async () => {
    const body = "farm-response-".repeat(128);
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/", { headers: { "accept-encoding": "gzip" } }),
      () =>
        new Response(body, {
          headers: {
            "content-type": "text/plain",
            "content-length": String(Buffer.byteLength(body)),
            etag: '"identity"',
          },
        }),
    );

    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("vary")).toBe("Accept-Encoding");
    expect(response.headers.get("etag")).toBe('W/"identity"');
    expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
  });

  it("compresses a complete body in one call with bounded Brotli effort", async () => {
    const body = "dynamic-response-".repeat(128);
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/", { headers: { "accept-encoding": "br" } }),
      () => new Response(body, { headers: { "content-type": "text/html" } }),
    );

    expect(Buffer.from(await response.arrayBuffer())).toEqual(
      brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
    );
  });

  it("uses bounded Brotli effort while retaining streaming flushes", async () => {
    const body = "dynamic-response-".repeat(128);
    let closeSource!: () => void;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        closeSource = () => controller.close();
      },
    });
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/", { headers: { "accept-encoding": "br" } }),
      () => new Response(source, { headers: { "content-type": "text/html" } }),
    );
    // The source was still open when the response was chosen, so it streams.
    closeSource();

    const actual = Buffer.from(await response.arrayBuffer());
    const reference = Readable.from([body]).pipe(
      createBrotliCompress({
        flush: constants.BROTLI_OPERATION_FLUSH,
        params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_LGWIN]: 20 },
      }),
    );
    const expected: Buffer[] = [];
    for await (const chunk of reference) expected.push(Buffer.from(chunk));

    expect(brotliDecompressSync(actual).toString()).toBe(body);
    // Compare against the same Node version's real streaming encoder, avoiding
    // a timing assertion or a compressed-byte snapshot tied to a zlib release.
    expect(actual).toEqual(Buffer.concat(expected));
  });

  it("compresses a page in one call when all of it comes a few turns later", async () => {
    // As a React Server Components page does. Only `setTimeout` is held back, so the wait for the
    // first chunk cannot run out on a slow machine.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const parts = ["<html>", "server-component-".repeat(128), "</html>"];
    const response = await createManager().runRuntimeRequest(
      new Request("https://farm.test/", { headers: { "accept-encoding": "br" } }),
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            async start(controller) {
              for (let turn = 0; turn < 3; turn++) await new Promise((r) => setImmediate(r));
              for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/html" } },
        ),
    );

    expect(Buffer.from(await response.arrayBuffer())).toEqual(
      brotliCompressSync(parts.join(""), { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
    );
    // The wait ended with the first chunk.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers before a slow stream sends its first chunk", async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const response = await createManager().runRuntimeRequest(
      new Request("https://farm.test/", { headers: { "accept-encoding": "br" } }),
      () =>
        new Response(new ReadableStream<Uint8Array>({ start: (c) => void (source = c) }), {
          headers: { "content-type": "application/x-ndjson" },
        }),
    );
    expect(response.headers.get("content-encoding")).toBe("br");

    // The first chunk reaches the client while the stream is open.
    const reader = response.body!.getReader();
    source.enqueue(new TextEncoder().encode('{"row":1}\n'));
    const first = await reader.read();
    expect(first.done).toBe(false);
    source.close();
    const rest: Uint8Array[] = [first.value!];
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      rest.push(part.value);
    }
    expect(brotliDecompressSync(Buffer.concat(rest)).toString()).toBe('{"row":1}\n');
  });

  it("streams Brotli with a 1 MB window, enough for text a large page repeats", async () => {
    // Text that shrinks only where the window reaches its first copy, as hydration data does.
    const text = randomBytes(450_000).toString("base64");
    const response = await createManager().runRuntimeRequest(
      new Request("https://farm.test/", { headers: { "accept-encoding": "br" } }),
      () =>
        new Response(Readable.toWeb(Readable.from([text, text])) as ReadableStream, {
          headers: { "content-type": "text/html" },
        }),
    );
    const actual = Buffer.from(await response.arrayBuffer());

    // The stream starts with its window size (RFC 7932, section 9.1): 0111 is 20 bits. Node holds
    // twice the window for each response, and collects its heap when streams hold too much.
    expect(actual[0]! & 0b1111).toBe(0b0111);
    expect(actual.byteLength).toBeLessThan(500_000);
    expect(brotliDecompressSync(actual).toString() === text + text).toBe(true);
  });

  it("honors encoding quality values and never selects a disabled encoding", async () => {
    const body = "quality-negotiation".repeat(64);
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/", {
        headers: { "accept-encoding": "gzip;q=0, br;q=0.8" },
      }),
      () => new Response(body),
    );

    expect(response.headers.get("content-encoding")).toBe("br");
    expect(brotliDecompressSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
  });

  it("varies eligible identity responses by Accept-Encoding", async () => {
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/", {
        headers: { "accept-encoding": "br;q=0, gzip;q=0" },
      }),
      () =>
        new Response("identity", {
          headers: { vary: "Accept-Language" },
        }),
    );

    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("vary")).toBe("Accept-Language, Accept-Encoding");
    expect(await response.text()).toBe("identity");
  });

  it("preserves a wildcard Vary value", async () => {
    const body = "wildcard ".repeat(128);
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/", {
        headers: { "accept-encoding": "gzip" },
      }),
      () => new Response(body, { headers: { vary: "*" } }),
    );

    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("vary")).toBe("*");
    expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
  });

  it.each([
    ["br", 1023, null],
    ["br", 1024, "br"],
    ["gzip", 1023, null],
    ["gzip", 1024, "gzip"],
  ] as const)(
    "with %s, sends a complete %i-byte body encoded as %s",
    async (encoding, size, expected) => {
      // A small JSON answer costs more to compress than it saves.
      const body = JSON.stringify({ ok: "x".repeat(size - 9) });
      expect(Buffer.byteLength(body)).toBe(size);
      const manager = createManager();
      const response = await manager.runRuntimeRequest(
        new Request("https://farm.test/api/health", { headers: { "accept-encoding": encoding } }),
        () => Response.json(JSON.parse(body), { headers: { etag: '"health"' } }),
      );

      const bytes = Buffer.from(await response.arrayBuffer());
      expect(response.headers.get("content-encoding")).toBe(expected);
      expect(response.headers.get("vary")).toBe("Accept-Encoding");
      if (expected === null) {
        expect(response.headers.get("content-length")).toBe(String(size));
        expect(response.headers.get("etag")).toBe('"health"');
        expect(bytes.toString()).toBe(body);
      } else {
        expect(response.headers.get("content-length")).toBeNull();
        expect(response.headers.get("etag")).toBe('W/"health"');
        const decoded = expected === "br" ? brotliDecompressSync(bytes) : gunzipSync(bytes);
        expect(decoded.toString()).toBe(body);
      }
    },
  );

  it("keeps the status and headers of a small body it sends as it is", async () => {
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/api/items", { headers: { "accept-encoding": "br" } }),
      () =>
        new Response('{"created":true}', {
          status: 201,
          statusText: "Created",
          headers: { "content-type": "application/json", "x-request-id": "abc" },
        }),
    );

    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Created");
    expect(response.headers.get("x-request-id")).toBe("abc");
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe('{"created":true}');
  });

  it("varies eligible HEAD responses without compressing them", async () => {
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/", {
        method: "HEAD",
        headers: { "accept-encoding": "gzip" },
      }),
      () =>
        new Response(null, {
          headers: {
            "content-type": "text/plain",
            vary: "Accept-Language",
          },
        }),
    );

    expect(response.body).toBeNull();
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("vary")).toBe("Accept-Language, Accept-Encoding");
  });

  it("leaves existing encodings and streaming event responses untouched", async () => {
    const manager = createManager();
    const encoded = await manager.runRuntimeRequest(
      new Request("https://farm.test/", { headers: { "accept-encoding": "br, gzip" } }),
      () =>
        new Response("already encoded", {
          headers: { "content-encoding": "custom" },
        }),
    );
    const eventStream = await manager.runRuntimeRequest(
      new Request("https://farm.test/events", { headers: { "accept-encoding": "gzip" } }),
      () =>
        new Response("data: ready\n\n", {
          headers: { "content-type": "text/event-stream" },
        }),
    );
    const parameterizedEventStream = await manager.runRuntimeRequest(
      new Request("https://farm.test/events", { headers: { "accept-encoding": "gzip" } }),
      () =>
        new Response("data: still-ready\n\n", {
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        }),
    );

    expect(encoded.headers.get("content-encoding")).toBe("custom");
    expect(await encoded.text()).toBe("already encoded");
    expect(eventStream.headers.get("content-encoding")).toBeNull();
    expect(await eventStream.text()).toBe("data: ready\n\n");
    expect(parameterizedEventStream.headers.get("content-encoding")).toBeNull();
    expect(await parameterizedEventStream.text()).toBe("data: still-ready\n\n");
  });

  it.each([
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/avif",
    "video/mp4",
    "audio/mpeg",
    "application/zip",
    "application/pdf",
    "application/gzip",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/octet-stream",
    "font/woff",
    "font/woff2",
    "text/event-stream",
  ])("does not compress a %s body", async (mediaType) => {
    // High-entropy bytes, the way an already-compressed payload looks. A
    // compressor pass here only costs CPU.
    const body = new Uint8Array(2048);
    for (let index = 0; index < body.length; index += 1) {
      body[index] = (index * 37 + 11) % 256;
    }
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/asset", { headers: { "accept-encoding": "br, gzip" } }),
      () =>
        new Response(body, {
          headers: {
            "content-type": mediaType,
            "content-length": String(body.byteLength),
            etag: '"asset"',
          },
        }),
    );

    expect(response.headers.get("content-encoding")).toBeNull();
    // An incompressible response is never encoded, so it does not need to be
    // cached per Accept-Encoding and it keeps its identity length and etag.
    expect(response.headers.get("vary")).toBeNull();
    expect(response.headers.get("content-length")).toBe(String(body.byteLength));
    expect(response.headers.get("etag")).toBe('"asset"');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(body);
  });

  it.each([
    "text/html",
    "text/css",
    "text/plain",
    "text/javascript",
    "text/x-component",
    "application/json",
    "application/javascript",
    "application/xml",
    "application/wasm",
    "application/x-ndjson",
    "application/problem+json",
    "application/manifest+json",
    "application/atom+xml",
    "image/svg+xml",
    "font/ttf",
    "font/otf",
    "application/vnd.ms-fontobject",
  ])("compresses a %s body", async (mediaType) => {
    const body = "farm-compressible-payload-".repeat(64);
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/asset", { headers: { "accept-encoding": "gzip" } }),
      () =>
        new Response(body, {
          headers: {
            "content-type": `${mediaType}; charset=utf-8`,
            "content-length": String(Buffer.byteLength(body)),
          },
        }),
    );

    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("vary")).toBe("Accept-Encoding");
    expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
  });

  it("leaves a response with an undeclared media type uncompressed", async () => {
    const body = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const manager = createManager();
    // No content-type at all. The bytes could be anything, including an
    // already-compressed download, so the plugin does not guess.
    const untyped = await manager.runRuntimeRequest(
      new Request("https://farm.test/download", { headers: { "accept-encoding": "br, gzip" } }),
      () => new Response(body),
    );
    const emptyType = await manager.runRuntimeRequest(
      new Request("https://farm.test/download", { headers: { "accept-encoding": "br, gzip" } }),
      () => new Response(body, { headers: { "content-type": "" } }),
    );

    expect(untyped.headers.get("content-type")).toBeNull();
    expect(untyped.headers.get("content-encoding")).toBeNull();
    expect(untyped.headers.get("vary")).toBeNull();
    expect(new Uint8Array(await untyped.arrayBuffer())).toEqual(body);
    expect(emptyType.headers.get("content-encoding")).toBeNull();
    expect(emptyType.headers.get("vary")).toBeNull();
    expect(new Uint8Array(await emptyType.arrayBuffer())).toEqual(body);
  });

  it("leaves an optimized image response exactly as the image pipeline built it", async () => {
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/_farm/image?url=%2Fhero.png&w=640", {
        headers: { "accept-encoding": "br, gzip" },
      }),
      () =>
        new Response(new Uint8Array([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70]), {
          headers: {
            "cache-control": "public, max-age=31536000, immutable",
            "content-type": "image/avif",
            "content-length": "8",
            etag: '"farm-image"',
            vary: "Accept",
          },
        }),
    );

    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBe("8");
    expect(response.headers.get("etag")).toBe('"farm-image"');
    expect(response.headers.get("vary")).toBe("Accept");
  });

  it("does not vary an incompressible HEAD response by Accept-Encoding", async () => {
    const manager = createManager();
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/hero.png", {
        method: "HEAD",
        headers: { "accept-encoding": "gzip" },
      }),
      () =>
        new Response(null, {
          headers: { "content-type": "image/png", "content-length": "4096" },
        }),
    );

    expect(response.body).toBeNull();
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("vary")).toBeNull();
    expect(response.headers.get("content-length")).toBe("4096");
  });

  it.each(["br", "gzip"])("streams %s chunks before the source ends", async (encoding) => {
    const manager = createManager();
    let closeSource!: () => void;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("first chunk ".repeat(64)));
        closeSource = () => controller.close();
      },
    });
    const response = await manager.runRuntimeRequest(
      new Request("https://farm.test/", { headers: { "accept-encoding": encoding } }),
      () => new Response(source, { headers: { "content-type": "text/plain" } }),
    );
    expect(response.headers.get("content-encoding")).toBe(encoding);

    const reader = response.body!.getReader();
    // The first chunk has to reach the client while the source is still open.
    // Without a per-chunk flush the compressor buffers it and this read never
    // settles, which is what stalls streaming responses.
    const first = await Promise.race([
      reader.read(),
      new Promise<"timed out">((resolve) => setTimeout(() => resolve("timed out"), 1_000)),
    ]);

    expect(first).not.toBe("timed out");
    expect((first as ReadableStreamReadResult<Uint8Array>).value?.byteLength).toBeGreaterThan(0);

    closeSource();
    await reader.cancel();
  });

  it.each(["br", "gzip"])(
    "propagates source stream failures to the %s response",
    async (encoding) => {
      const manager = createManager();
      const source = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("partial response"));
          queueMicrotask(() => controller.error(new Error("source stream failed")));
        },
      });
      const response = await manager.runRuntimeRequest(
        new Request("https://farm.test/", { headers: { "accept-encoding": encoding } }),
        () => new Response(source, { headers: { "content-type": "text/plain" } }),
      );

      await expect(response.arrayBuffer()).rejects.toThrow("source stream failed");
    },
  );

  it.each(["br", "gzip"])(
    "cancels the source when the %s response consumer disconnects",
    async (encoding) => {
      const manager = createManager();
      const cancel = vi.fn();
      const chunk = new TextEncoder().encode("streamed response".repeat(256));
      const source = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(chunk);
        },
        cancel,
      });
      const response = await manager.runRuntimeRequest(
        new Request("https://farm.test/", { headers: { "accept-encoding": encoding } }),
        () => new Response(source, { headers: { "content-type": "text/plain" } }),
      );

      const reader = response.body!.getReader();
      await reader.read();
      await reader.cancel("client disconnected");

      await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    },
  );

  describe("buffered bodies Farm can prove", () => {
    const text =
      "<!DOCTYPE html><html><body>" + "<p>farm buffered page</p>".repeat(200) + "</body></html>";
    // Any read of this body fails, so a compressed result proves it was never pulled.
    const unreadable = (headers: Record<string, string>) =>
      new Response(
        new ReadableStream({
          pull() {
            throw new Error("the buffered body must not be read");
          },
        }),
        { status: 201, statusText: "Created", headers },
      );

    it.each([
      ["br", (bytes: Buffer) => brotliDecompressSync(bytes).toString()],
      ["gzip", (bytes: Buffer) => gunzipSync(bytes).toString()],
    ] as const)("compresses the known text in one call for %s", async (encoding, decode) => {
      const original = unreadable({
        "content-type": "text/html; charset=utf-8",
        "content-length": String(Buffer.byteLength(text)),
        etag: '"doc"',
        vary: "Accept",
      });
      const response = await compressFarmResponse(
        new Request("https://farm.test/", { headers: { "accept-encoding": encoding } }),
        original,
        text,
      );

      expect(response.status).toBe(201);
      expect(response.statusText).toBe("Created");
      expect(response.headers.get("content-encoding")).toBe(encoding);
      expect(response.headers.has("content-length")).toBe(false);
      expect(response.headers.get("vary")).toBe("Accept, Accept-Encoding");
      expect(response.headers.get("etag")).toBe('W/"doc"');
      expect(decode(Buffer.from(await response.arrayBuffer()))).toBe(text);
      expect(original.bodyUsed).toBe(true);
    });

    it("keeps identity and HEAD responses untouched by the buffered path", async () => {
      const identity = await compressFarmResponse(
        new Request("https://farm.test/", { headers: { "accept-encoding": "identity" } }),
        new Response(text, { headers: { "content-type": "text/html" } }),
        text,
      );
      expect(identity.headers.has("content-encoding")).toBe(false);
      expect(await identity.text()).toBe(text);

      const head = await compressFarmResponse(
        new Request("https://farm.test/", { method: "HEAD", headers: { "accept-encoding": "br" } }),
        new Response(null, { headers: { "content-type": "text/html" } }),
        text,
      );
      expect(head.headers.has("content-encoding")).toBe(false);
      expect(head.headers.get("vary")).toBe("Accept-Encoding");
    });

    it("never reads the body of a response whose body is not created yet", async () => {
      const lazy = new Response(null, { headers: { "content-type": "text/html" } });
      Object.defineProperty(lazy, "body", {
        get() {
          throw new Error("body read");
        },
      });
      const response = await compressFarmResponse(
        new Request("https://farm.test/", { headers: { "accept-encoding": "gzip" } }),
        lazy,
        text,
        true,
      );

      expect(response.headers.get("content-encoding")).toBe("gzip");
      expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(text);
    });

    it("answers a complete body with the Response class it is given", async () => {
      const built: unknown[] = [];
      class OneWriteResponse extends Response {
        constructor(body?: BodyInit | null, init?: ResponseInit) {
          super(body, init);
          built.push(body);
        }
      }
      const request = new Request("https://farm.test/", { headers: { "accept-encoding": "br" } });
      const page = await compressFarmResponse(
        request,
        unreadable({ "content-type": "text/html" }),
        text,
        false,
        undefined,
        OneWriteResponse,
      );
      const small = await compressFarmResponse(
        request,
        Response.json({ ok: true }),
        undefined,
        false,
        undefined,
        OneWriteResponse,
      );
      const large = await compressFarmResponse(
        request,
        new Response(text, { headers: { "content-type": "text/plain" } }),
        undefined,
        false,
        undefined,
        OneWriteResponse,
      );

      expect([page, small, large].every((response) => response instanceof OneWriteResponse)).toBe(
        true,
      );
      // Each holds its complete bytes, which a one-write Response sends as they are.
      expect(built.every((body) => ArrayBuffer.isView(body))).toBe(true);
      expect(brotliDecompressSync(Buffer.from(await page.arrayBuffer())).toString()).toBe(text);
      expect(await small.json()).toEqual({ ok: true });
      expect(brotliDecompressSync(Buffer.from(await large.arrayBuffer())).toString()).toBe(text);
    });

    it("drops an upstream Transfer-Encoding so a complete body has one framing header", async () => {
      // `return fetch(upstream)` and external rewrites pass the upstream's chunked framing
      // through. A one-write Response adds Content-Length, and Node clients refuse both.
      const request = new Request("https://farm.test/", { headers: { "accept-encoding": "br" } });
      const proxied = (body: string) =>
        new Response(body, {
          headers: { "content-type": "application/json", "transfer-encoding": "chunked" },
        });

      const small = await compressFarmResponse(request, proxied('{"ok":true}'));
      const large = await compressFarmResponse(request, proxied(JSON.stringify({ pad: text })));

      expect(small.headers.get("content-length")).toBe("11");
      expect(small.headers.get("transfer-encoding")).toBeNull();
      expect(await small.text()).toBe('{"ok":true}');
      expect(large.headers.get("content-encoding")).toBe("br");
      expect(large.headers.get("transfer-encoding")).toBeNull();
      expect(
        JSON.parse(brotliDecompressSync(Buffer.from(await large.arrayBuffer())).toString()),
      ).toEqual({
        pad: text,
      });
    });
  });

  describe("zstd runtime negotiation", () => {
    afterEach(() => {
      _setZstdCompressionSupportedForTests(undefined);
    });

    it("falls back to br/gzip when zstd is feature-detected off", async () => {
      _setZstdCompressionSupportedForTests(false);
      expect(isZstdCompressionSupported()).toBe(false);

      const body = "zstd-fallback-".repeat(128);
      const manager = createManager();

      const withBr = await manager.runRuntimeRequest(
        new Request("https://farm.test/", {
          headers: { "accept-encoding": "gzip, deflate, br, zstd" },
        }),
        () => new Response(body, { headers: { "content-type": "text/html" } }),
      );
      expect(withBr.headers.get("content-encoding")).toBe("br");
      expect(brotliDecompressSync(Buffer.from(await withBr.arrayBuffer())).toString()).toBe(body);

      const zstdOnly = await manager.runRuntimeRequest(
        new Request("https://farm.test/", { headers: { "accept-encoding": "zstd" } }),
        () => new Response(body, { headers: { "content-type": "text/html" } }),
      );
      expect(zstdOnly.headers.get("content-encoding")).toBeNull();
      expect(zstdOnly.headers.get("vary")).toBe("Accept-Encoding");
      expect(await zstdOnly.text()).toBe(body);
    });

    it.runIf(isZstdCompressionSupported())(
      "tells zstd the size of a complete body, text or bytes",
      async () => {
        const manager = createManager();
        const text = "<p>préchauffé</p>".repeat(128);
        for (const body of [text, new TextEncoder().encode(text)]) {
          const response = await manager.runRuntimeRequest(
            new Request("https://farm.test/", { headers: { "accept-encoding": "zstd" } }),
            () => new Response(body, { headers: { "content-type": "text/html" } }),
          );
          const compressed = Buffer.from(await response.arrayBuffer());
          expect(response.headers.get("content-encoding")).toBe("zstd");
          // The frame header stores the content size only when the compressor knew it.
          expect(compressed[4]! & 0b1110_0000).not.toBe(0);
          expect(
            (zlib as unknown as { zstdDecompressSync: (buf: Buffer) => Buffer })
              .zstdDecompressSync(compressed)
              .toString(),
          ).toBe(text);
        }
      },
    );

    it.runIf(isZstdCompressionSupported())(
      "negotiates zstd for buffered and streaming responses when supported by Node",
      async () => {
        const zstdDecompressSync = (
          zlib as unknown as {
            zstdDecompressSync: (buf: Buffer) => Buffer;
          }
        ).zstdDecompressSync;

        const body = "zstd-runtime-response-".repeat(128);
        const manager = createManager();

        // 1. Complete buffered body uses zstd when advertised alongside br/gzip.
        const buffered = await manager.runRuntimeRequest(
          new Request("https://farm.test/", {
            headers: { "accept-encoding": "gzip, deflate, br, zstd" },
          }),
          () => new Response(body, { headers: { "content-type": "text/html", etag: '"z1"' } }),
        );
        expect(buffered.headers.get("content-encoding")).toBe("zstd");
        expect(buffered.headers.get("content-length")).toBeNull();
        expect(buffered.headers.get("vary")).toBe("Accept-Encoding");
        expect(buffered.headers.get("etag")).toBe('W/"z1"');
        expect(zstdDecompressSync(Buffer.from(await buffered.arrayBuffer())).toString()).toBe(body);

        // 2. Quality preference: br;q=0.9 beats zstd;q=0.5, and zstd;q=0 falls back to br.
        const preferBr = await manager.runRuntimeRequest(
          new Request("https://farm.test/", {
            headers: { "accept-encoding": "zstd;q=0.5, br;q=0.9" },
          }),
          () => new Response(body, { headers: { "content-type": "text/plain" } }),
        );
        expect(preferBr.headers.get("content-encoding")).toBe("br");

        const disableZstd = await manager.runRuntimeRequest(
          new Request("https://farm.test/", {
            headers: { "accept-encoding": "zstd;q=0, br;q=0.8" },
          }),
          () => new Response(body, { headers: { "content-type": "text/plain" } }),
        );
        expect(disableZstd.headers.get("content-encoding")).toBe("br");

        // 3. Streaming response flushes each chunk with ZSTD_e_flush before stream closes.
        let closeStream!: () => void;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("first-zstd-chunk\n"));
            closeStream = () => {
              controller.enqueue(new TextEncoder().encode("second-zstd-chunk\n"));
              controller.close();
            };
          },
        });
        const streamed = await manager.runRuntimeRequest(
          new Request("https://farm.test/", { headers: { "accept-encoding": "zstd" } }),
          () => new Response(stream, { headers: { "content-type": "text/html" } }),
        );
        expect(streamed.headers.get("content-encoding")).toBe("zstd");
        const reader = streamed.body!.getReader();
        const firstChunk = await reader.read();
        expect(firstChunk.done).toBe(false);
        expect(firstChunk.value!.byteLength).toBeGreaterThan(0);

        closeStream();
        const chunks: Buffer[] = [Buffer.from(firstChunk.value!)];
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          chunks.push(Buffer.from(next.value));
        }
        expect(zstdDecompressSync(Buffer.concat(chunks)).toString()).toBe(
          "first-zstd-chunk\nsecond-zstd-chunk\n",
        );

        // 4. Threshold: under 1024 bytes stays identity even with Accept-Encoding: zstd.
        const tiny = "a".repeat(1023);
        const tinyRes = await manager.runRuntimeRequest(
          new Request("https://farm.test/", { headers: { "accept-encoding": "zstd" } }),
          () => new Response(tiny, { headers: { "content-type": "text/plain" } }),
        );
        expect(tinyRes.headers.get("content-encoding")).toBeNull();
        expect(tinyRes.headers.get("vary")).toBe("Accept-Encoding");
        expect(await tinyRes.text()).toBe(tiny);
      },
    );
  });
});
