// @vitest-environment node

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { resolveFarmImageConfig, type FarmImageConfig } from "../image-config";
import { createNodeImageFetcher, createNodeImageUrlValidator } from "../image-sharp";
import {
  _withFarmImageSourceClientAddress,
  createCloudflareImageTransformer,
  createFarmImageHandler,
  isPrivateImageAddress,
  selectOutputFormat,
  type FarmImageTransformer,
} from "../image-server";

const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADUlEQVR42mNk+M/wHwAF/gL+X5WvWQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

function optimizerUrl(source: string, width = 640, quality = 75): string {
  const query = new URLSearchParams({ url: source, w: String(width), q: String(quality) });
  return `https://app.example.test/_farm/image?${query}`;
}

function passthroughTransformer(spy = vi.fn()): FarmImageTransformer {
  return async (input) => {
    spy(input);
    return { body: input.source, contentType: input.sourceType };
  };
}

describe("Farm image optimizer", () => {
  it("rechecks remote restrictions and redirect paths after warming the pattern cache", async () => {
    const fetcher = vi.fn(
      async () => new Response(PNG, { headers: { "content-type": "image/png" } }),
    );
    const handler = createFarmImageHandler(
      resolveFarmImageConfig({
        remotePatterns: [
          {
            protocol: "https",
            hostname: "images.example.test",
            port: "",
            pathname: "/public/*",
            search: "?v=1",
          },
        ],
      }),
      { fetch: fetcher as typeof fetch, transform: passthroughTransformer() },
    );
    expect(
      (await handler(new Request(optimizerUrl("https://images.example.test/public/a.png?v=1"))))
        ?.status,
    ).toBe(200);
    for (const source of [
      "http://images.example.test/public/a.png?v=1",
      "https://other.example.test/public/a.png?v=1",
      "https://images.example.test:444/public/a.png?v=1",
      "https://images.example.test/public/a.png?v=2",
      "https://images.example.test/private/a.png?v=1",
      "https://images.example.test/public/nested/a.png?v=1",
    ]) {
      expect((await handler(new Request(optimizerUrl(source))))?.status).toBe(400);
    }
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockImplementation(
      async () => new Response(null, { status: 302, headers: { location: "/private/a.png?v=1" } }),
    );
    expect(
      (
        await handler(
          new Request(optimizerUrl("https://images.example.test/public/redirect.png?v=1")),
        )
      )?.status,
    ).toBe(400);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("optimizes allowed local images and serves cache validators", async () => {
    const transform = vi.fn();
    const fetcher = vi.fn(async (_url: URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).has("cookie")).toBe(false);
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      return new Response(PNG, {
        status: 200,
        headers: { "content-type": "image/png", "content-length": String(PNG.length) },
      });
    });
    const handler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: fetcher as typeof fetch,
      transform: passthroughTransformer(transform),
    });

    const response = await handler(
      new Request(optimizerUrl("/assets/product.png"), {
        headers: { accept: "image/webp", cookie: "session=secret" },
      }),
    );

    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("image/png");
    expect(response?.headers.get("cache-control")).toBe(
      "public, max-age=60, stale-while-revalidate=60",
    );
    expect(response?.headers.get("vary")).toBe("Accept");
    expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await response?.arrayBuffer())?.byteLength).toBe(PNG.length);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(transform).toHaveBeenCalledWith(
      expect.objectContaining({ width: 640, quality: 75, sourceType: "image/png" }),
    );

    const etag = response?.headers.get("etag");
    const cached = await handler(
      new Request(optimizerUrl("/assets/product.png"), {
        headers: { accept: "image/webp", "if-none-match": `"other", ${etag}` },
      }),
    );
    expect(cached?.status).toBe(304);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(transform).toHaveBeenCalledTimes(1);
  });

  it("does not trust the request authority to bypass private-source checks", async () => {
    const fetch = vi.fn(async () => new Response(PNG));
    const fetchRemote = vi.fn(async () => new Response(PNG));
    const handler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: fetch as typeof globalThis.fetch,
      fetchRemote: fetchRemote as typeof globalThis.fetch,
      transform: passthroughTransformer(),
    });
    const query = new URLSearchParams({ url: "/admin.png", w: "640", q: "75" });

    const response = await handler(new Request(`http://127.0.0.1/_farm/image?${query}`));

    expect(response?.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    expect(fetchRemote).not.toHaveBeenCalled();
  });

  it("does not treat a source that matches a spoofed Host as local", async () => {
    const fetch = vi.fn(async () => new Response(PNG));
    const fetchRemote = vi.fn(
      async () => new Response(PNG, { headers: { "content-type": "image/png" } }),
    );
    const handler = createFarmImageHandler(
      resolveFarmImageConfig({ remotePatterns: [{ hostname: "cdn.trusted.example" }] }),
      {
        fetch: fetch as typeof globalThis.fetch,
        fetchRemote: fetchRemote as typeof globalThis.fetch,
        validateRemoteUrl: vi.fn(),
        transform: passthroughTransformer(),
      },
    );
    const query = new URLSearchParams({
      url: "http://attacker.example/x.png",
      w: "640",
      q: "75",
    });

    // The Node server builds request.url from the client's Host header.
    const response = await handler(new Request(`http://attacker.example/_farm/image?${query}`), {
      trustedLocalOrigin: "http://127.0.0.1:3000",
    });

    expect(response?.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    expect(fetchRemote).not.toHaveBeenCalled();
  });

  it("still allows a remote source that matches remotePatterns, whatever the Host", async () => {
    const fetchRemote = vi.fn(
      async () => new Response(PNG, { headers: { "content-type": "image/png" } }),
    );
    const handler = createFarmImageHandler(
      resolveFarmImageConfig({ remotePatterns: [{ hostname: "cdn.trusted.example" }] }),
      {
        fetch: vi.fn() as unknown as typeof globalThis.fetch,
        fetchRemote: fetchRemote as typeof globalThis.fetch,
        validateRemoteUrl: vi.fn(),
        transform: passthroughTransformer(),
      },
    );

    const response = await handler(new Request(optimizerUrl("https://cdn.trusted.example/a.png")), {
      trustedLocalOrigin: "http://127.0.0.1:3000",
    });

    expect(response?.status).toBe(200);
    expect(fetchRemote).toHaveBeenCalledTimes(1);
  });

  it("uses an adapter-owned origin for local asset requests", async () => {
    const fetch = vi.fn(
      async () => new Response(PNG, { headers: { "content-type": "image/png" } }),
    );
    const fetchRemote = vi.fn();
    const validateRemoteUrl = vi.fn();
    const handler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: fetch as typeof globalThis.fetch,
      fetchRemote: fetchRemote as typeof globalThis.fetch,
      validateRemoteUrl,
      transform: passthroughTransformer(),
    });

    const response = await handler(new Request(optimizerUrl("/assets/product.png")), {
      trustedLocalOrigin: "http://127.0.0.1:4173",
    });

    expect(response?.status).toBe(200);
    expect(fetch).toHaveBeenCalledWith(
      new URL("http://127.0.0.1:4173/assets/product.png"),
      expect.any(Object),
    );
    expect(fetchRemote).not.toHaveBeenCalled();
    expect(validateRemoteUrl).not.toHaveBeenCalled();
  });

  it("marks only its own local source fetch as an anonymous visitor", async () => {
    const fetch = vi.fn(
      async (_url: URL, _init?: RequestInit) =>
        new Response(PNG, { headers: { "content-type": "image/png" } }),
    );
    const fetchRemote = vi.fn(
      async (_url: URL, _init?: RequestInit) =>
        new Response(PNG, { headers: { "content-type": "image/png" } }),
    );
    const handler = createFarmImageHandler(
      resolveFarmImageConfig({ remotePatterns: [{ hostname: "cdn.example.test" }] }),
      {
        fetch: fetch as typeof globalThis.fetch,
        fetchRemote: fetchRemote as typeof globalThis.fetch,
        validateRemoteUrl: vi.fn(),
        transform: passthroughTransformer(),
      },
    );
    const context = { trustedLocalOrigin: "http://127.0.0.1:4173" };
    await handler(new Request(optimizerUrl("/assets/product.png")), context);
    await handler(new Request(optimizerUrl("https://cdn.example.test/product.png")), context);

    const localHeaders = new Headers(fetch.mock.calls[0]![1]!.headers);
    const remoteHeaders = new Headers(fetchRemote.mock.calls[0]![1]!.headers);
    expect(localHeaders.get("x-farm-image-source")).toBeTruthy();
    // The marker never leaves the server.
    expect(remoteHeaders.has("x-farm-image-source")).toBe(false);

    const loopback = { clientAddress: "127.0.0.1" };
    const sourceRequest = new Request("http://127.0.0.1:4173/assets/product.png", {
      headers: localHeaders,
    });
    expect(_withFarmImageSourceClientAddress(sourceRequest, loopback)).toEqual({
      clientAddress: "192.0.2.1",
    });
    const forged = new Request("http://127.0.0.1:4173/assets/product.png", {
      headers: { "x-farm-image-source": "guess" },
    });
    expect(_withFarmImageSourceClientAddress(forged, loopback)).toBe(loopback);
  });

  it("handles HEAD without returning image bytes", async () => {
    const handler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: vi.fn(async () => new Response(PNG)) as typeof fetch,
      transform: passthroughTransformer(),
    });

    const response = await handler(new Request(optimizerUrl("/photo.png"), { method: "HEAD" }));

    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-length")).toBe(String(PNG.length));
    expect((await response?.arrayBuffer())?.byteLength).toBe(0);
  });

  it("ignores requests outside the configured endpoint", async () => {
    const handler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: vi.fn() as typeof fetch,
      transform: passthroughTransformer(),
    });

    await expect(handler(new Request("https://app.example.test/products"))).resolves.toBeNull();
  });

  it("rejects methods, widths, qualities, and disallowed local paths", async () => {
    const handler = createFarmImageHandler(
      resolveFarmImageConfig({ localPatterns: [{ pathname: "/media/**" }] }),
      {
        fetch: vi.fn() as typeof fetch,
        transform: passthroughTransformer(),
      },
    );

    const post = await handler(new Request(optimizerUrl("/media/photo.png"), { method: "POST" }));
    const width = await handler(new Request(optimizerUrl("/media/photo.png", 641)));
    const quality = await handler(new Request(optimizerUrl("/media/photo.png", 640, 90)));
    const localPath = await handler(new Request(optimizerUrl("/private/photo.png")));
    const recursive = await handler(new Request(optimizerUrl("/_farm/image")));

    expect(post?.status).toBe(405);
    expect(post?.headers.get("allow")).toBe("GET, HEAD");
    expect(width?.status).toBe(400);
    expect(quality?.status).toBe(400);
    expect(localPath?.status).toBe(400);
    expect(recursive?.status).toBe(400);
  });

  it("requires remote allowlists and blocks literal private addresses", async () => {
    const noRemoteHandler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: vi.fn() as typeof fetch,
      transform: passthroughTransformer(),
    });
    const privateHandler = createFarmImageHandler(
      resolveFarmImageConfig({
        remotePatterns: [{ protocol: "http", hostname: "127.0.0.1", pathname: "/**" }],
      }),
      { fetch: vi.fn() as typeof fetch, transform: passthroughTransformer() },
    );

    const unconfigured = await noRemoteHandler(
      new Request(optimizerUrl("https://images.example.test/photo.png")),
    );
    const privateAddress = await privateHandler(
      new Request(optimizerUrl("http://127.0.0.1/admin.png")),
    );

    expect(unconfigured?.status).toBe(400);
    expect(privateAddress?.status).toBe(400);
  });

  it("blocks a private address resolved by the actual remote connection", async () => {
    let requests = 0;
    const server = createServer((_request, response) => {
      requests++;
      response.end(PNG);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const config = resolveFarmImageConfig({
      remotePatterns: [{ protocol: "http", hostname: "images.example.test", pathname: "/**" }],
    });
    const validateRemoteUrl = vi.fn(async () => undefined);
    const fetchRemote = createNodeImageFetcher(config, (_hostname, _options, callback) => {
      callback(null, [{ address: "127.0.0.1", family: 4 }]);
    });
    const handler = createFarmImageHandler(config, {
      fetchRemote,
      transform: passthroughTransformer(),
      validateRemoteUrl,
    });

    try {
      const response = await handler(
        new Request(optimizerUrl(`http://images.example.test:${port}/photo.png`)),
      );

      expect(validateRemoteUrl).toHaveBeenCalledOnce();
      expect(response?.status).toBe(400);
      expect(requests).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("revalidates every remote redirect", async () => {
    const validateRemoteUrl = vi.fn(async (url: URL) => {
      if (url.hostname === "private.example.test") throw new Error("private DNS target");
    });
    const fetcher = vi.fn(async () =>
      Response.redirect("https://private.example.test/internal.png", 302),
    );
    const handler = createFarmImageHandler(
      resolveFarmImageConfig({
        remotePatterns: [{ protocol: "https", hostname: "**.example.test", pathname: "/**" }],
      }),
      {
        fetch: fetcher as typeof fetch,
        transform: passthroughTransformer(),
        validateRemoteUrl,
      },
    );

    const response = await handler(
      new Request(optimizerUrl("https://images.example.test/photo.png")),
    );

    expect(response?.status).toBe(500);
    expect(validateRemoteUrl).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("transforms the final validated redirect destination", async () => {
    const validateRemoteUrl = vi.fn();
    const transform = vi.fn();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.redirect("https://cdn.example.test/final.png", 302))
      .mockResolvedValueOnce(new Response(PNG, { headers: { "content-type": "image/png" } }));
    const handler = createFarmImageHandler(
      resolveFarmImageConfig({
        remotePatterns: [{ protocol: "https", hostname: "**.example.test", pathname: "/**" }],
      }),
      {
        fetch: fetcher as typeof fetch,
        transform: passthroughTransformer(transform),
        validateRemoteUrl,
      },
    );

    const response = await handler(
      new Request(optimizerUrl("https://images.example.test/photo.png")),
    );

    expect(response?.status).toBe(200);
    expect(validateRemoteUrl).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(transform).toHaveBeenCalledWith(
      expect.objectContaining({ sourceUrl: new URL("https://cdn.example.test/final.png") }),
    );
  });

  it("cancels a redirect response before following its location", async () => {
    const cancel = vi.fn();
    const redirectBody = new ReadableStream({ cancel });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(redirectBody, {
          status: 302,
          headers: { location: "https://cdn.example.test/final.png" },
        }),
      )
      .mockResolvedValueOnce(new Response(PNG, { headers: { "content-type": "image/png" } }));
    const handler = createFarmImageHandler(
      resolveFarmImageConfig({
        remotePatterns: [{ protocol: "https", hostname: "**.example.test", pathname: "/**" }],
      }),
      {
        fetch: fetcher as typeof fetch,
        transform: passthroughTransformer(),
        validateRemoteUrl: vi.fn(),
      },
    );

    const response = await handler(
      new Request(optimizerUrl("https://images.example.test/photo.png")),
    );

    expect(response?.status).toBe(200);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels a source rejected from its content length", async () => {
    const cancel = vi.fn();
    const sourceBody = new ReadableStream({ cancel });
    const handler = createFarmImageHandler(resolveFarmImageConfig({ maximumResponseBody: 16 }), {
      fetch: vi.fn(
        async () => new Response(sourceBody, { headers: { "content-length": "17" } }),
      ) as typeof fetch,
      transform: passthroughTransformer(),
    });

    const response = await handler(new Request(optimizerUrl("/large.png")));

    expect(response?.status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("caps streamed bodies and rejects SVG content by signature", async () => {
    const oversizedHandler = createFarmImageHandler(
      resolveFarmImageConfig({ maximumResponseBody: 16 }),
      {
        fetch: vi.fn(async () => new Response(new Uint8Array(17))) as typeof fetch,
        transform: passthroughTransformer(),
      },
    );
    const svgHandler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: vi.fn(
        async () =>
          new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
            headers: { "content-type": "image/png" },
          }),
      ) as typeof fetch,
      transform: passthroughTransformer(),
    });

    const oversized = await oversizedHandler(new Request(optimizerUrl("/large.png")));
    const svg = await svgHandler(new Request(optimizerUrl("/forged.png")));

    expect(oversized?.status).toBe(413);
    expect(svg?.status).toBe(415);
  });

  describe("transformed results", () => {
    const SVG_BYTES = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const WEBP_BYTES = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");
    // The edge's reply to the transform request: what Cloudflare (or anything
    // pretending to be it) says it produced.
    const cloudflareHandler = (body: Uint8Array, contentType: string) =>
      createFarmImageHandler(resolveFarmImageConfig(undefined), {
        fetch: vi.fn(
          async () => new Response(PNG, { headers: { "content-type": "image/png" } }),
        ) as typeof fetch,
        transform: createCloudflareImageTransformer(
          vi.fn(
            async () => new Response(body, { headers: { "content-type": contentType } }),
          ) as typeof fetch,
        ),
      });

    it.each([
      ["a type list ending in SVG", SVG_BYTES, "image/png, image/svg+xml"],
      ["SVG bytes claimed as PNG", SVG_BYTES, "image/png"],
      ["PNG bytes claimed as WebP", PNG, "image/webp"],
      ["HTML claimed as an icon", new TextEncoder().encode("<html><script>"), "image/x-icon"],
    ])("refuses %s", async (_label, body, contentType) => {
      const response = await cloudflareHandler(
        body,
        contentType,
      )(new Request(optimizerUrl("/photo.png"), { headers: { accept: "image/webp" } }));
      expect(response?.status).toBe(500);
      expect(response?.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    });

    it("serves a result that is the type it claims, sandboxed", async () => {
      const response = await cloudflareHandler(
        WEBP_BYTES,
        "image/webp; charset=binary",
      )(new Request(optimizerUrl("/photo.png"), { headers: { accept: "image/webp" } }));
      expect(response?.status).toBe(200);
      expect(response?.headers.get("content-type")).toBe("image/webp");
      expect(response?.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    });
  });

  it("returns a sanitized cancellation response", async () => {
    const controller = new AbortController();
    controller.abort(new DOMException("stop", "AbortError"));
    const handler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: vi.fn() as typeof fetch,
      transform: passthroughTransformer(),
    });

    const response = await handler(
      new Request(optimizerUrl("/photo.png"), { signal: controller.signal }),
    );

    expect(response?.status).toBe(499);
    await expect(response?.text()).resolves.toBe("Image request cancelled");
  });

  it("returns the optimizer response when its error reporter throws", async () => {
    const upstreamError = new Error("upstream failed");
    const onError = vi.fn(() => {
      throw new Error("reporter failed");
    });
    const handler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: vi.fn(async () => {
        throw upstreamError;
      }) as typeof fetch,
      transform: passthroughTransformer(),
      onError,
    });

    const response = await handler(new Request(optimizerUrl("/photo.png")));

    expect(onError).toHaveBeenCalledWith(upstreamError, expect.any(Request));
    expect(response?.status).toBe(500);
    await expect(response?.text()).resolves.toBe("Image optimization failed");
  });
});

describe("image cache keys", () => {
  it("shares one cache entry across Accept headers that negotiate the same format", async () => {
    const transform = vi.fn();
    const fetcher = vi.fn(
      async () => new Response(PNG, { headers: { "content-type": "image/png" } }),
    );
    const handler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: fetcher as typeof fetch,
      transform: passthroughTransformer(transform),
    });

    const variants = [
      "image/webp",
      "image/webp,*/*;q=0.8",
      "*/*;q=0.8,image/webp",
      "image/webp;q=1.0, image/png;q=0.5",
    ];

    for (const accept of variants) {
      const response = await handler(
        new Request(optimizerUrl("/assets/product.png"), { headers: { accept } }),
      );
      expect(response.status).toBe(200);
    }

    // Every variant negotiates to the same output format, so one transform
    // should serve all of them instead of each header becoming its own key.
    expect(transform).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("images that are kept", () => {
  /** An app whose sources are PNG files that end with `contents`. */
  function createApp(contents: (path: string) => Uint8Array, config: FarmImageConfig = {}) {
    const transform = vi.fn();
    const fetcher = vi.fn(
      async (url: URL) => new Response(Buffer.concat([PNG, contents(url.pathname)])),
    );
    const validateRemoteUrl = vi.fn();
    const handler = createFarmImageHandler(resolveFarmImageConfig(config), {
      fetch: fetcher as unknown as typeof fetch,
      transform: passthroughTransformer(transform),
      validateRemoteUrl,
    });
    const load = async (source: string) => {
      const response = await handler(new Request(optimizerUrl(source)));
      expect(response?.status).toBe(200);
      return { body: await response!.text(), etag: response!.headers.get("etag") };
    };
    return { handler, load, fetcher, transform, validateRemoteUrl };
  }

  it("are encoded again only when their source changed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let version = 1;
      const app = createApp(() => Buffer.from(`version ${version}`));
      const first = await app.load("/photo.png");

      vi.advanceTimersByTime(61_000);
      expect(await app.load("/photo.png")).toEqual(first);
      expect(app.fetcher).toHaveBeenCalledTimes(2);
      expect(app.transform).toHaveBeenCalledTimes(1);
      // The minute starts again.
      expect(await app.load("/photo.png")).toEqual(first);
      expect(app.fetcher).toHaveBeenCalledTimes(2);

      version = 2;
      vi.advanceTimersByTime(61_000);
      const changed = await app.load("/photo.png");
      expect(changed.body).toContain("version 2");
      expect(changed.etag).not.toBe(first.etag);
      expect(app.transform).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["answers 503", () => new Response("down", { status: 503 })],
    ["answers 429", () => new Response("slow down", { status: 429 })],
    ["refuses the connection", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "breaks off while it sends the image",
      () =>
        new Response(new ReadableStream({ pull: (stream) => stream.error(new Error("reset")) })),
    ],
  ])("are served while the host of their source %s", async (_case, fail) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let version = 1;
      const app = createApp(() => Buffer.from(`version ${version}`), { minimumCacheTTL: 3_600 });
      const first = await app.load("/photo.png");

      app.fetcher.mockImplementation(fail as never);
      vi.advanceTimersByTime(3_601_000);
      expect(await app.load("/photo.png")).toEqual(first);
      expect(await app.load("/photo.png")).toEqual(first);
      // The host is asked once a minute, not for every visitor, and also not only after an hour.
      expect(app.fetcher).toHaveBeenCalledTimes(2);

      version = 2;
      app.fetcher.mockReset();
      app.fetcher.mockImplementation(
        async () => new Response(Buffer.concat([PNG, Buffer.from("version 2")])),
      );
      vi.advanceTimersByTime(61_000);
      expect((await app.load("/photo.png")).body).toContain("version 2");
    } finally {
      vi.useRealTimers();
    }
  });

  it("are served while the name of their host cannot be resolved", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const config = { remotePatterns: [{ hostname: "images.example.invalid" }] };
      const app = createApp(() => Buffer.from("remote"), config);
      const first = await app.load("https://images.example.invalid/photo.png");

      const validate = createNodeImageUrlValidator(resolveFarmImageConfig(config));
      app.validateRemoteUrl.mockImplementation(validate);
      vi.advanceTimersByTime(61_000);
      expect(await app.load("https://images.example.invalid/photo.png")).toEqual(first);
      expect(app.validateRemoteUrl).toHaveBeenCalledTimes(2);
      expect(app.fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [404, 404],
    [403, 502],
    [410, 502],
  ])("are gone once their source answers %i", async (sourceStatus, status) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const app = createApp(() => Buffer.from("photo"));
      await app.load("/photo.png");

      app.fetcher.mockImplementation(async () => new Response("gone", { status: sourceStatus }));
      vi.advanceTimersByTime(61_000);
      const load = () => app.handler(new Request(optimizerUrl("/photo.png")));
      expect((await load())?.status).toBe(status);

      // Also when the host is down afterwards.
      app.fetcher.mockImplementation(async () => new Response("down", { status: 503 }));
      expect((await load())?.status).toBe(502);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["answers with an error", async () => new Response("down", { status: 503 }), 0],
    ["is gone", () => Promise.reject(new Error("Network connection lost")), 1],
  ])(
    "are served when the host %s as Cloudflare reads a changed source",
    async (_, fail, reports) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        let version = 1;
        const source = () => new Response(Buffer.concat([PNG, Buffer.from(`version ${version}`)]));
        const resize = vi.fn<() => Promise<Response>>(async () => source());
        const onError = vi.fn();
        const handler = createFarmImageHandler(resolveFarmImageConfig({}), {
          fetch: (async () => source()) as unknown as typeof fetch,
          transform: createCloudflareImageTransformer(resize as unknown as typeof fetch),
          onError,
        });
        const load = async () => {
          const response = await handler(new Request(optimizerUrl("/photo.png")));
          return { status: response?.status, body: await response?.text() };
        };
        const first = await load();
        expect(first.status).toBe(200);

        version = 2;
        resize.mockImplementation(fail);
        vi.advanceTimersByTime(61_000);
        expect(await load()).toEqual(first);
        expect(resize).toHaveBeenCalledTimes(2);
        expect(onError).toHaveBeenCalledTimes(reports);

        resize.mockImplementation(async () => source());
        vi.advanceTimersByTime(61_000);
        expect((await load()).body).toContain("version 2");
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("are not served when their source redirects to nowhere", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const app = createApp(() => Buffer.from("photo"));
      await app.load("/photo.png");

      app.fetcher.mockImplementation(
        async () => new Response(null, { status: 302, headers: { location: "http://[" } }),
      );
      vi.advanceTimersByTime(61_000);
      const response = await app.handler(new Request(optimizerUrl("/photo.png")));
      expect(response?.status).toBe(502);
    } finally {
      vi.useRealTimers();
    }
  });

  it("can be many, up to a size in memory", async () => {
    const small = createApp((path) => Buffer.from(path));
    for (let round = 0; round < 2; round += 1) {
      for (let index = 0; index < 300; index += 1) await small.load(`/${index}.png`);
    }
    expect(small.transform).toHaveBeenCalledTimes(300);

    const large = createApp(() => new Uint8Array(9_000_000));
    for (let index = 0; index < 6; index += 1) await large.load(`/${index}.png`);
    await large.load("/5.png");
    expect(large.transform).toHaveBeenCalledTimes(6);
    // The first one made room for the last one.
    await large.load("/0.png");
    expect(large.transform).toHaveBeenCalledTimes(7);
  });

  it("do not wait for the address of their host", async () => {
    const app = createApp(() => Buffer.from("remote"), {
      remotePatterns: [{ protocol: "https", hostname: "images.example.test" }],
    });
    await app.load("https://images.example.test/photo.png");
    await app.load("https://images.example.test/photo.png");
    expect(app.validateRemoteUrl).toHaveBeenCalledTimes(1);
  });
});

describe("image request coalescing", () => {
  it("runs one fetch and transform for identical concurrent misses", async () => {
    let transforms = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transform: FarmImageTransformer = async (input) => {
      transforms += 1;
      await gate;
      return { body: input.source, contentType: input.sourceType };
    };
    const fetcher = vi.fn(
      async () => new Response(PNG, { headers: { "content-type": "image/png" } }),
    );
    const handler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: fetcher as typeof fetch,
      transform,
    });

    const send = () =>
      handler(
        new Request(optimizerUrl("/assets/product.png"), { headers: { accept: "image/webp" } }),
      );

    // Both requests miss the cache and overlap on the same key.
    const pending = [send(), send()];
    release();
    const responses = await Promise.all(pending);

    for (const response of responses) expect(response.status).toBe(200);
    expect(transforms).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("still serves other waiters when one request is aborted", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transform: FarmImageTransformer = async (input) => {
      await gate;
      return { body: input.source, contentType: input.sourceType };
    };
    const fetcher = vi.fn(
      async () => new Response(PNG, { headers: { "content-type": "image/png" } }),
    );
    const handler = createFarmImageHandler(resolveFarmImageConfig(undefined), {
      fetch: fetcher as typeof fetch,
      transform,
    });

    const aborted = new AbortController();
    const first = handler(
      new Request(optimizerUrl("/assets/product.png"), {
        headers: { accept: "image/webp" },
        signal: aborted.signal,
      }),
    );
    const second = handler(
      new Request(optimizerUrl("/assets/product.png"), { headers: { accept: "image/webp" } }),
    );

    // One caller leaving must not cancel the image the other is waiting for.
    aborted.abort();
    release();

    await first.catch(() => {});
    const response = await second;
    expect(response.status).toBe(200);
  });
});

describe("image runtime adapters", () => {
  it("honors Accept quality values when selecting an output format", () => {
    const formats = ["image/avif", "image/webp"] as const;

    expect(selectOutputFormat("image/avif;q=0, image/webp;q=0.8", formats)).toBe("image/webp");
    expect(selectOutputFormat("image/avif;q=0.5, image/webp;q=1", formats)).toBe("image/webp");
    expect(selectOutputFormat("IMAGE/AVIF;Q=0.8, image/webp;q=0.8", formats)).toBe("image/avif");
    expect(selectOutputFormat("image/*,*/*;q=0.8", formats)).toBeUndefined();
  });

  it("uses Cloudflare's native image transform options", async () => {
    const fetcher = vi.fn(
      async () => new Response(PNG, { headers: { "content-type": "image/webp" } }),
    );
    const transform = createCloudflareImageTransformer(fetcher as typeof fetch);

    const result = await transform({
      source: PNG,
      sourceUrl: new URL("https://images.example.test/photo.png"),
      sourceType: "image/png",
      width: 828,
      quality: 75,
      accept: "image/avif,image/webp",
      formats: ["image/avif", "image/webp"],
      signal: new AbortController().signal,
    });

    expect(result.contentType).toBe("image/webp");
    expect(fetcher).toHaveBeenCalledWith(
      new URL("https://images.example.test/photo.png"),
      expect.objectContaining({
        cf: {
          image: { fit: "scale-down", width: 828, quality: 75, format: "avif" },
        },
      }),
    );
  });

  it("does not follow redirects the validated fetch never saw", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        }),
    );
    const transform = createCloudflareImageTransformer(fetcher as typeof fetch);

    await expect(
      transform({
        source: PNG,
        sourceUrl: new URL("https://images.example.test/photo.png"),
        sourceType: "image/png",
        width: 828,
        quality: 75,
        accept: "image/webp",
        formats: ["image/webp"],
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/redirected after validation/);

    // The transform request must opt out of automatic redirect following, so a
    // hop added after Farm validated the source is never fetched.
    expect(fetcher).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("enforces the configured body limit on its own fetch", async () => {
    const oversized = new Uint8Array(2048);
    const fetcher = vi.fn(
      async () => new Response(oversized, { headers: { "content-type": "image/webp" } }),
    );
    const transform = createCloudflareImageTransformer(fetcher as typeof fetch);

    await expect(
      transform({
        source: PNG,
        sourceUrl: new URL("https://images.example.test/photo.png"),
        sourceType: "image/png",
        width: 828,
        quality: 75,
        accept: "image/webp",
        formats: ["image/webp"],
        signal: new AbortController().signal,
        maximumResponseBody: 1024,
      }),
    ).rejects.toThrow(/too large/i);
  });

  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "100.64.0.1",
    "169.254.1.1",
    "172.16.0.1",
    "192.168.1.1",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
  ])("recognizes private address %s", (address) => {
    expect(isPrivateImageAddress(address)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])("allows public address %s", (address) => {
    expect(isPrivateImageAddress(address)).toBe(false);
  });
});
