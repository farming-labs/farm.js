import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { imageSize } from "image-size";
import { fromMarkdown } from "mdast-util-from-markdown";
import { afterEach, expect, it, vi } from "vitest";
import { createContentLoadCache } from "./assets.js";
import { collection, files } from "./config.js";
import { loadContentCollections } from "./loader.js";

vi.mock("image-size", async (original) => {
  const actual = await original<typeof import("image-size")>();
  return { ...actual, imageSize: vi.fn(actual.imageSize) };
});
vi.mock("mdast-util-from-markdown", async (original) => {
  const actual = await original<typeof import("mdast-util-from-markdown")>();
  return { ...actual, fromMarkdown: vi.fn(actual.fromMarkdown) };
});

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const svg = (width: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10"></svg>`;

it("reads images and parses Markdown again only once they change", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-content-cache-"));
  roots.push(root);
  await mkdir(path.join(root, "content"));
  const write = (file: string, text: string) => writeFile(path.join(root, "content", file), text);
  await write("a.md", "---\ntitle: A\n---\n![A](./a.svg)\n");
  await write("b.md", "---\ntitle: B\n---\n![B](./b.svg)\n");
  await write("a.svg", svg(10));
  await write("b.svg", svg(20));

  const parse = vi.fn((value: unknown) => value as { title: string });
  const transform = vi.fn(({ data }: { data: { title: string } }) => ({ ...data }));
  const collections = {
    posts: collection({
      source: files("content/*.md"),
      schema: { parse },
      assets: true,
      transform,
    }),
  };
  const cache = createContentLoadCache();
  const load = async () => {
    vi.mocked(imageSize).mockClear();
    vi.mocked(fromMarkdown).mockClear();
    parse.mockClear();
    transform.mockClear();
    const loaded = await loadContentCollections(root, collections, new Set(), cache);
    // The app's own code runs for every post each time: it can depend on more than the file.
    const posts = loaded.collections.posts!.length;
    expect(parse).toHaveBeenCalledTimes(posts);
    expect(transform).toHaveBeenCalledTimes(posts);
    return {
      posts: loaded.collections.posts!.map(({ data, body, bodyAssets }) => ({
        title: (data as { title: string }).title,
        text: body.replace(/__FARM_CONTENT_ASSET_\w+?__/, "asset").trim(),
        widths: bodyAssets.map((asset) => asset.kind === "image" && asset.width),
      })),
      assets: loaded.assetImports.size,
      images: vi.mocked(imageSize).mock.calls.length,
      bodies: vi.mocked(fromMarkdown).mock.calls.length,
    };
  };

  const a = { title: "A", text: "![A](asset)", widths: [10] };
  const b = { title: "B", text: "![B](asset)", widths: [20] };
  expect(await load()).toEqual({ posts: [a, b], assets: 2, images: 2, bodies: 2 });
  expect(await load()).toEqual({ posts: [a, b], assets: 2, images: 0, bodies: 0 });

  // Frontmatter is not part of the body.
  await write("a.md", "---\ntitle: New\n---\n![A](./a.svg)\n");
  expect(await load()).toEqual({
    posts: [{ ...a, title: "New" }, b],
    assets: 2,
    images: 0,
    bodies: 0,
  });

  await write("a.md", "---\ntitle: A\n---\nText ![A](./a.svg)\n");
  await write("b.svg", svg(300));
  expect(await load()).toEqual({
    posts: [
      { ...a, text: "Text ![A](asset)" },
      { ...b, widths: [300] },
    ],
    assets: 2,
    images: 1,
    bodies: 1,
  });

  // Files that are gone leave the cache too.
  await unlink(path.join(root, "content", "b.md"));
  expect((await load()).posts).toHaveLength(1);
  expect([...cache.destinations.keys()]).toEqual(["content/a.md"]);
  expect([...cache.images.keys()].map((file) => path.basename(file))).toEqual(["a.svg"]);
});
