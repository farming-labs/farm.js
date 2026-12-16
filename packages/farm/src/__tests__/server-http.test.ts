// @vitest-environment node

import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { invokeAPIRouteEndpoint } from "../api/runtime";
import { getCurrentRequest } from "../server/request";
import {
  getRequestContext,
  getRequestContextSnapshot,
  setRequestContext,
} from "../request-context";
import {
  bufferFarmRequestBody,
  matchesFarmIfNoneMatch,
  readFarmRequestBody,
  readNodeRequestBody,
  resolveFarmServerConfig,
} from "../server-http";

describe("Farm server HTTP policy", () => {
  it("preserves private request context and exposure flags when buffering a POST", async () => {
    const request = new Request("https://example.com/api/tool", { method: "POST", body: "hello" });
    const metadata = { id: "server-owned-request" };
    setRequestContext(request, "telemetry", metadata);
    setRequestContext(request, "theme", "dark", { exposeToPage: true });
    const response = await invokeAPIRouteEndpoint(async (buffered: Request) => {
      expect(buffered).not.toBe(request);
      expect(getCurrentRequest()).toBe(buffered);
      expect(getRequestContext(buffered, "telemetry")).toBe(metadata);
      expect(getRequestContextSnapshot(buffered, { exposedOnly: true })).toEqual(
        new Map([["theme", "dark"]]),
      );
      expect(await buffered.text()).toBe("hello");
      setRequestContext(buffered, "handler-only", true);
      expect(getRequestContext(request, "handler-only")).toBeUndefined();
      return new Response("ok");
    }, request);
    expect(response.status).toBe(200);
    expect(getRequestContext(new Request(request.url), "telemetry")).toBeUndefined();
  });

  it("matches wildcard, weak, listed, and quoted-comma entity tags", () => {
    expect(matchesFarmIfNoneMatch("*", '"farm"')).toBe(true);
    expect(matchesFarmIfNoneMatch('W/"farm"', '"farm"')).toBe(true);
    expect(matchesFarmIfNoneMatch('"other", W/"farm"', '"farm"')).toBe(true);
    expect(matchesFarmIfNoneMatch('"farm,docs", "other"', '"farm,docs"')).toBe(true);
    expect(matchesFarmIfNoneMatch(['"other"', '"farm"'], '"farm"')).toBe(true);
    expect(matchesFarmIfNoneMatch(', "other",, W/"farm",', '"farm"')).toBe(true);
    expect(matchesFarmIfNoneMatch('"other"', '"farm"')).toBe(false);
  });

  it("rejects malformed fields before honoring a matching validator", () => {
    expect(matchesFarmIfNoneMatch('"farm", invalid', '"farm"')).toBe(false);
    expect(matchesFarmIfNoneMatch('invalid, "farm"', '"farm"')).toBe(false);
    expect(matchesFarmIfNoneMatch('*, "farm"', '"farm"')).toBe(false);
    expect(matchesFarmIfNoneMatch('"farm', '"farm"')).toBe(false);
  });

  it("resolves safe defaults and size strings", () => {
    expect(resolveFarmServerConfig(undefined)).toEqual({
      bodySizeLimit: 10_000_000,
      trustProxy: false,
      headersTimeout: 60_000,
      requestTimeout: 300_000,
      keepAliveTimeout: 5_000,
      gracefulShutdownTimeout: 30_000,
      health: {
        enabled: true,
        livenessPath: "/_farm/health/live",
        readinessPath: "/_farm/health/ready",
      },
    });
    expect(
      resolveFarmServerConfig({
        bodySizeLimit: "2 MiB",
        trustProxy: true,
        headersTimeout: "15s",
        requestTimeout: "2m",
        keepAliveTimeout: "10s",
        gracefulShutdownTimeout: "45s",
        health: {
          livenessPath: "/health/live/",
          readinessPath: "/health/ready/",
        },
      }),
    ).toEqual({
      bodySizeLimit: 2_097_152,
      trustProxy: true,
      headersTimeout: 15_000,
      requestTimeout: 120_000,
      keepAliveTimeout: 10_000,
      gracefulShutdownTimeout: 45_000,
      health: {
        enabled: true,
        livenessPath: "/health/live",
        readinessPath: "/health/ready",
      },
    });
  });

  it("rejects unsafe timeout and health configurations", () => {
    expect(() => resolveFarmServerConfig({ headersTimeout: "2m", requestTimeout: "30s" })).toThrow(
      "headersTimeout must not exceed",
    );
    expect(() => resolveFarmServerConfig({ requestTimeout: 0 })).toThrow(
      "server.requestTimeout must be a positive safe integer",
    );
    expect(() => resolveFarmServerConfig({ gracefulShutdownTimeout: 2_147_483_648 })).toThrow(
      "server.gracefulShutdownTimeout must not exceed 2147483647 milliseconds",
    );
    expect(() => resolveFarmServerConfig({ gracefulShutdownTimeout: "597h" })).toThrow(
      "server.gracefulShutdownTimeout must not exceed 2147483647 milliseconds",
    );
    expect(() =>
      resolveFarmServerConfig({
        health: { livenessPath: "/health", readinessPath: "/health" },
      }),
    ).toThrow("must be different");
    expect(
      resolveFarmServerConfig({
        health: { livenessPath: "///", readinessPath: "/health/ready" },
      }).health,
    ).toEqual({
      enabled: true,
      livenessPath: "/",
      readinessPath: "/health/ready",
    });
    expect(resolveFarmServerConfig({ health: false }).health.enabled).toBe(false);
  });

  it("rejects health paths that browsers normalize to a different endpoint", () => {
    for (const livenessPath of [
      "/health/../private",
      "/health/%2e%2e/private",
      "/health/%2Fprivate",
      "/health/%5Cprivate",
      "/health\\private",
    ]) {
      expect(() =>
        resolveFarmServerConfig({
          health: { livenessPath, readinessPath: "/health/ready" },
        }),
      ).toThrow(/browser-unstable|backslashes/);
    }
  });

  function streamedUpload(...chunks: Uint8Array[]) {
    return new Request("https://example.com/api/upload", {
      method: "POST",
      body: new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
      duplex: "half",
    } as RequestInit);
  }

  it("lets Fetch snapshot a single chunk without first assembling a copy", async () => {
    const chunk = new Uint8Array([99, 0, 255, 42, 99]).subarray(1, 4);
    const request = streamedUpload(chunk);
    const set = vi.spyOn(Uint8Array.prototype, "set");
    try {
      const buffered = await bufferFarmRequestBody(request, 3);
      expect(set.mock.calls.some(([source]) => source === chunk)).toBe(false);
      chunk.fill(0);
      expect(new Uint8Array(await buffered.arrayBuffer())).toEqual(new Uint8Array([0, 255, 42]));
    } finally {
      set.mockRestore();
    }
  });

  it("buffers the actual view when a chunk overrides its buffer and byte offset", async () => {
    class Chunk extends Uint8Array {
      override get buffer() {
        return new Uint8Array([99, 1, 2, 3]).buffer;
      }
      override get byteOffset() {
        return 0;
      }
    }

    const bytes = new Uint8Array([99, 0, 255, 42]);
    const chunk = new Chunk(bytes.buffer, 1, 3);
    const buffered = await bufferFarmRequestBody(streamedUpload(chunk), 3);
    expect(new Uint8Array(await buffered.arrayBuffer())).toEqual(new Uint8Array([0, 255, 42]));
  });

  it("passes exactly the validated bytes to the handler for customized backing buffers", async () => {
    class AlignedBuffer extends ArrayBuffer {
      constructor(length: number) {
        super(Math.ceil(length / 4) * 4);
      }
    }

    const bufferWithOwnSlice = new ArrayBuffer(4);
    const slice = vi.spyOn(bufferWithOwnSlice, "slice");
    const expected = new Uint8Array([0, 255, 42]);
    for (const buffer of [
      new AlignedBuffer(4),
      Object.assign(new ArrayBuffer(4), { constructor: AlignedBuffer }),
      bufferWithOwnSlice,
    ]) {
      const chunk = new Uint8Array(buffer, 1, expected.length);
      chunk.set(expected);
      const response = await invokeAPIRouteEndpoint(
        (request: Request) => new Response(request.body),
        streamedUpload(chunk),
        {},
        expected.length,
      );
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(expected);
    }
    expect(slice).not.toHaveBeenCalled();
  });

  it("returns independently owned bytes to direct readers of a single chunk", async () => {
    const chunk = new Uint8Array([0, 255, 42]);
    const bytes = await readFarmRequestBody(streamedUpload(chunk), 3);
    chunk.fill(0);
    expect(bytes).toEqual(new Uint8Array([0, 255, 42]));
    expect(bytes.buffer.byteLength).toBe(3);
  });

  it("copies shared and resizable chunks into ordinary buffers accepted by Fetch", async () => {
    for (const buffer of [new SharedArrayBuffer(3), new ArrayBuffer(3, { maxByteLength: 6 })]) {
      const chunk = new Uint8Array(buffer);
      chunk.set([0, 255, 42]);
      const buffered = await bufferFarmRequestBody(streamedUpload(chunk), 3);
      chunk.fill(0);
      expect(new Uint8Array(await buffered.arrayBuffer())).toEqual(new Uint8Array([0, 255, 42]));
    }
  });

  it("assembles streamed bytes once before passing the body to a Fetch handler", async () => {
    const bytes = new Uint8Array([99, 0, 255, 42, 99]);
    const first = bytes.subarray(1, 3);
    const request = streamedUpload(first, bytes.subarray(3, 4));

    const set = vi.spyOn(Uint8Array.prototype, "set");
    try {
      const buffered = await bufferFarmRequestBody(request, 3);
      // Fetch can copy the ArrayBuffer internally. Farm.js should never recopy its assembled view.
      const assembly = set.mock.calls.findIndex(([source]) => source === first);
      expect(assembly).toBeGreaterThanOrEqual(0);
      expect(set.mock.calls.some(([source]) => source === set.mock.contexts[assembly])).toBe(false);
      bytes.fill(0);
      expect(new Uint8Array(await buffered.arrayBuffer())).toEqual(new Uint8Array([0, 255, 42]));
    } finally {
      set.mockRestore();
    }
  });

  it("rejects streamed Web request bodies above the limit", async () => {
    const request = new Request("https://example.com/upload", {
      method: "POST",
      body: "123456",
    });

    await expect(bufferFarmRequestBody(request, 5)).rejects.toMatchObject({
      code: "BODY_TOO_LARGE",
      status: 413,
    });
  });

  it("rejects Node request bodies above the limit", async () => {
    const request = Readable.from([Buffer.from("123"), Buffer.from("456")]) as Readable & {
      headers: Record<string, string>;
    };
    request.headers = {};

    await expect(readNodeRequestBody(request as any, 5)).rejects.toMatchObject({
      code: "BODY_TOO_LARGE",
      status: 413,
    });
  });

  it("gives a second reader of a Node request the body the first one read", async () => {
    // A guard reads the body, then the route handler reads it again; the stream ended after
    // the first read, so a second read of the stream itself would wait forever.
    const request = Readable.from([Buffer.from('{"input":'), Buffer.from("{}}")]) as Readable & {
      headers: Record<string, string>;
    };
    request.headers = {};

    const first = await readNodeRequestBody(request as any, 1024);
    const second = await Promise.race([
      readNodeRequestBody(request as any, 1024),
      new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 500)),
    ]);
    expect(first.toString()).toBe('{"input":{}}');
    expect(second).not.toBe("hung");
    expect((second as Buffer).toString()).toBe('{"input":{}}');
    await expect(readNodeRequestBody(request as any, 5)).rejects.toMatchObject({ status: 413 });
  });

  it("returns 413 before invoking an API route or upload handler", async () => {
    let invoked = false;
    const response = await invokeAPIRouteEndpoint(
      async () => {
        invoked = true;
        return new Response("ok");
      },
      new Request("https://example.com/api/upload", {
        method: "POST",
        body: "123456",
      }),
      {},
      5,
    );

    expect(response.status).toBe(413);
    expect(invoked).toBe(false);
  });

  it("returns 400 for an invalid Content-Length before invoking the handler", async () => {
    let invoked = false;
    const response = await invokeAPIRouteEndpoint(
      async () => {
        invoked = true;
        return new Response("ok");
      },
      new Request("https://example.com/api/upload", {
        method: "POST",
        headers: { "content-length": "not-a-number" },
        body: "x",
      }),
    );

    expect(response.status).toBe(400);
    expect(invoked).toBe(false);
  });
});
