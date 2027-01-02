// @vitest-environment node

import { imageSize } from "image-size";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { createNodeImageFetcher, createSharpImageTransformer } from "../image-sharp";
import { resolveFarmImageConfig } from "../image-config";

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));

vi.mock("node:http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:http")>()),
  request: requestMock,
}));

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
});
