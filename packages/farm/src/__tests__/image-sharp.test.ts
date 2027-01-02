// @vitest-environment node

import { imageSize } from "image-size";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { createNodeImageFetcher, createSharpImageTransformer } from "../image-sharp";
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
