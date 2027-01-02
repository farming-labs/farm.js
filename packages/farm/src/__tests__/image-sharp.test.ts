// @vitest-environment node

import { imageSize } from "image-size";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  createNodeImageFetcher,
  createSharpImageTransformer,
  _getMaximumConcurrentTransforms,
} from "../image-sharp";
import { resolveFarmImageConfig } from "../image-config";
import { createFarmImageHandler } from "../image-server";

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));

vi.mock("node:http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:http")>()),
  request: requestMock,
}));

async function createAnimation(format: "gif" | "webp"): Promise<Buffer> {
  const frames = await Promise.all(
    ["#f00", "#0f0", "#00f"].map((background) =>
      sharp({ create: { width: 20, height: 10, channels: 4, background } })
        .png()
        .toBuffer(),
    ),
  );
  return sharp(frames, { join: { animated: true } })
    .toFormat(format)
    .toBuffer();
}

describe("Sharp image adapter", () => {
  it("rejects invalid upstream status codes without constructing a Response", async () => {
    const destroy = vi.fn();
    requestMock.mockImplementationOnce((_url, _options, onResponse) => {
      return {
        on: vi.fn(),
        once: vi.fn(),
        end() {
          onResponse({ statusCode: 700, destroy });
        },
      };
    });
    const fetchRemote = createNodeImageFetcher(
      resolveFarmImageConfig({
        remotePatterns: [{ protocol: "http", hostname: "images.example.test" }],
      }),
      (_hostname, _options, callback) => {
        callback(null, [{ address: "203.0.113.1", family: 4 }]);
      },
    );

    await expect(fetchRemote("http://images.example.test/photo.png")).rejects.toThrow(
      "invalid HTTP status",
    );
    // Its body is not read to the end, which could take forever.
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("performs a real format conversion without enlarging the image", async () => {
    const source = await sharp({
      create: {
        width: 2,
        height: 1,
        channels: 4,
        background: { r: 49, g: 130, b: 83, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const transform = createSharpImageTransformer();
    const result = await transform({
      source,
      sourceUrl: new URL("https://example.test/photo.png"),
      sourceType: "image/png",
      width: 640,
      quality: 75,
      accept: "image/webp",
      formats: ["image/webp"],
      signal: new AbortController().signal,
    });
    const dimensions = imageSize(result.body);

    expect(result.contentType).toBe("image/webp");
    expect(result.body.byteLength).toBeGreaterThan(0);
    expect(dimensions.width).toBe(2);
    expect(dimensions.height).toBe(1);
  });

  it("keeps the source format when the Accept header matches nothing", async () => {
    const source = await sharp({
      create: {
        width: 2,
        height: 1,
        channels: 4,
        background: { r: 49, g: 130, b: 83, alpha: 0.5 },
      },
    })
      .webp()
      .toBuffer();
    const transform = createSharpImageTransformer();

    // curl / fetch() default Accept matches none of the configured formats.
    const result = await transform({
      source,
      sourceUrl: new URL("https://example.test/photo.webp"),
      sourceType: "image/webp",
      width: 640,
      quality: 75,
      accept: "*/*",
      formats: ["image/avif"],
      signal: new AbortController().signal,
    });

    // The body must be what the content type claims: previously this was
    // JPEG bytes served as image/webp (with nosniff), and transparency died.
    expect(result.contentType).toBe("image/webp");
    const metadata = await sharp(result.body).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.hasAlpha).toBe(true);
  });

  it("rasterizes svg sources to png with a matching content type", async () => {
    const source = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"><rect width="2" height="1" fill="#318253" fill-opacity="0.5"/></svg>',
    );
    const transform = createSharpImageTransformer();

    const result = await transform({
      source,
      sourceUrl: new URL("https://example.test/logo.svg"),
      sourceType: "image/svg+xml",
      width: 640,
      quality: 75,
      accept: "*/*",
      formats: ["image/avif"],
      signal: new AbortController().signal,
    });

    expect(result.contentType).toBe("image/png");
    const metadata = await sharp(result.body).metadata();
    expect(metadata.format).toBe("png");
  });

  it("leaves a thread to the reads of other requests while it encodes many images", async () => {
    const source = await sharp({
      create: { width: 600, height: 600, channels: 3, background: { r: 49, g: 130, b: 83 } },
    })
      .png()
      .toBuffer();
    const transform = createSharpImageTransformer();
    const gone = new AbortController();
    const encode = (signal = new AbortController().signal) =>
      transform({
        source,
        sourceUrl: new URL("https://example.test/photo.png"),
        sourceType: "image/png",
        width: 640,
        quality: 75,
        accept: "image/webp",
        formats: ["image/webp"],
        signal,
      });

    const limit = _getMaximumConcurrentTransforms();
    const wanted = limit + 10;
    let most = 0;
    const count = () => {
      const { queue, process } = sharp.counters();
      most = Math.max(most, queue + process);
    };
    sharp.queue.on("change", count);
    const encoded = vi.spyOn(sharp.prototype, "toBuffer");
    try {
      const images = Array.from({ length: wanted }, () => encode());
      const abandoned = expect(encode(gone.signal)).rejects.toThrow("The visitor left");
      await vi.waitFor(() => expect(encoded).toHaveBeenCalled());
      expect(encoded.mock.calls.length).toBeLessThan(wanted);
      gone.abort(new Error("The visitor left"));
      // It leaves the queue at once, and is never encoded.
      await abandoned;
      expect(encoded.mock.calls.length).toBeLessThan(wanted);
      const results = await Promise.all([...images, encode()]);
      expect(results.every((result) => result.contentType === "image/webp")).toBe(true);
      expect(encoded).toHaveBeenCalledTimes(wanted + 1);
    } finally {
      encoded.mockRestore();
      sharp.queue.off("change", count);
    }
    expect(most).toBe(limit);
  });

  it("encodes as many images at once as there are processors and threads for", () => {
    expect(_getMaximumConcurrentTransforms(1, 4)).toBe(1);
    expect(_getMaximumConcurrentTransforms(2, 4)).toBe(2);
    expect(_getMaximumConcurrentTransforms(16, 4)).toBe(3);
    expect(_getMaximumConcurrentTransforms(16, 32)).toBe(16);
    expect(_getMaximumConcurrentTransforms(16, 1)).toBe(1);
  });

  it("makes AVIF files that are smaller than WebP ones of the same quality", async () => {
    // A picture with soft shapes, edges and grain, as a photo has.
    const [width, height] = [480, 320];
    const pixels = Buffer.alloc(width * height * 3);
    let random = 1;
    for (let index = 0; index < pixels.length; index += 1) {
      const x = Math.floor(index / 3) % width;
      const y = Math.floor(index / 3 / width);
      random = (random * 48_271) % 2_147_483_647;
      const shape = Math.hypot(x - 200, y - 150) < 90 ? 70 : 0;
      const light = 90 + 60 * Math.sin(x / 37 + (index % 3)) * Math.cos(y / 29);
      pixels[index] = light + shape + (random % 13);
    }
    const source = await sharp(pixels, { raw: { width, height, channels: 3 } })
      .png()
      .toBuffer();
    const transform = createSharpImageTransformer();
    const encode = (format: "image/avif" | "image/webp") =>
      transform({
        source,
        sourceUrl: new URL("https://example.test/photo.png"),
        sourceType: "image/png",
        width: 640,
        quality: 75,
        accept: format,
        formats: [format],
        signal: new AbortController().signal,
      });
    const difference = async (encoded: Uint8Array) => {
      const shown = await sharp(encoded).removeAlpha().raw().toBuffer();
      return pixels.reduce((sum, value, index) => sum + (value - shown[index]!) ** 2, 0);
    };

    const [avif, webp] = [await encode("image/avif"), await encode("image/webp")];
    expect(avif.contentType).toBe("image/avif");
    expect(avif.body.byteLength).toBeLessThan(webp.body.byteLength);
    expect(await difference(avif.body)).toBeLessThan(await difference(webp.body));
  });

  it.each([
    { source: "gif", accept: "image/avif,image/webp,*/*", type: "image/webp" },
    { source: "gif", accept: "image/avif,*/*", type: "image/gif" },
    { source: "webp", accept: "image/avif,*/*", type: "image/webp" },
  ] as const)("keeps a $source animated for a browser that accepts $accept", async (example) => {
    const source = await createAnimation(example.source);
    const result = await createSharpImageTransformer()({
      source,
      sourceUrl: new URL(`https://example.test/animation.${example.source}`),
      sourceType: `image/${example.source}`,
      width: 640,
      quality: 75,
      accept: example.accept,
      formats: ["image/avif", "image/webp"],
      signal: new AbortController().signal,
    });

    expect(result.contentType).toBe(example.type);
    expect(await sharp(result.body).metadata()).toMatchObject({ pages: 3, width: 20, height: 10 });
  });

  it("keeps an animation apart for browsers that accept other formats", async () => {
    const source = await createAnimation("gif");
    const handler = createFarmImageHandler(
      resolveFarmImageConfig({ formats: ["image/avif", "image/webp"] }),
      {
        fetch: (async () => new Response(new Uint8Array(source))) as typeof fetch,
        transform: createSharpImageTransformer(),
      },
    );
    const load = async (accept: string) => {
      const url = "https://app.example.test/_farm/image?url=/animation.gif&w=640&q=75";
      const response = await handler(new Request(url, { headers: { accept } }));
      return response?.headers.get("content-type");
    };

    expect(await load("image/avif,image/webp,*/*")).toBe("image/webp");
    expect(await load("image/avif,*/*")).toBe("image/gif");
  });

  it("still makes AVIF files of pictures without animation", async () => {
    const source = await sharp({
      create: { width: 20, height: 10, channels: 4, background: "#318253" },
    })
      .gif()
      .toBuffer();
    const result = await createSharpImageTransformer()({
      source,
      sourceUrl: new URL("https://example.test/still.gif"),
      sourceType: "image/gif",
      width: 640,
      quality: 75,
      accept: "image/avif",
      formats: ["image/avif"],
      signal: new AbortController().signal,
    });

    expect(result.contentType).toBe("image/avif");
    expect((await sharp(result.body).metadata()).format).toBe("heif");
  });
});
