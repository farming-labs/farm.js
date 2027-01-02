import { describe, expect, it } from "vitest";
import { createContentRuntime, decodeContentValue } from "./runtime.js";

const hello = Object.freeze({
  id: "hello",
  data: Object.freeze({ title: "Hello" }),
  body: "Hello",
  bodyAssets: Object.freeze([]),
  filePath: "content/hello.md",
});

describe("content server runtime", () => {
  it("replaces generated asset tokens throughout data and Markdown body strings", () => {
    const token = "__FARM_CONTENT_ASSET_example__";
    const decoded = decodeContentValue(
      [
        "object",
        [
          ["src", token],
          ["body", `![Example](${token})`],
        ],
      ],
      { [token]: "/assets/example-h123.png" },
    );

    expect(decoded).toEqual({
      src: "/assets/example-h123.png",
      body: "![Example](/assets/example-h123.png)",
    });
  });

  it("looks up only the assets that a string mentions", () => {
    const token = (index: number) => `__FARM_CONTENT_ASSET_${String(index).padStart(20, "0")}__`;
    const urls = Object.fromEntries(
      Array.from({ length: 50 }, (_, index) => [token(index), `/assets/${index}.png`]),
    );
    const looked: string[] = [];
    // An app with many posts has many strings and many assets, and decodes them all as it starts.
    const assetUrls = new Proxy(urls, {
      get: (target, key: string) => (looked.push(key), target[key]),
      ownKeys: () => {
        throw new Error("Went through every asset");
      },
    });
    const body = `![A](${token(3)}?v=1) ![B](${token(40)}) ![C](${token(3)})`;

    expect(decodeContentValue(["array", ["A title", body, token(999)]], assetUrls)).toEqual([
      "A title",
      "![A](/assets/3.png?v=1) ![B](/assets/40.png) ![C](/assets/3.png)",
      token(999),
    ]);
    expect(looked).toEqual([token(3), token(40), token(3), token(999)]);
  });

  it("reads collections and entries without depending on method binding", async () => {
    const runtime = createContentRuntime({ posts: Object.freeze([hello]) });
    const getEntryOrThrow = runtime.getEntryOrThrow;

    await expect(runtime.getCollection("posts")).resolves.toEqual([hello]);
    await expect(runtime.getEntry("posts", "missing")).resolves.toBeUndefined();
    await expect(getEntryOrThrow("posts", "hello")).resolves.toBe(hello);
  });

  it("reports available collections and missing entries", async () => {
    const runtime = createContentRuntime({ posts: [hello] });

    await expect(runtime.getCollection("pages")).rejects.toThrow("Available collections: posts");
    await expect(runtime.getEntryOrThrow("posts", "missing")).rejects.toThrow(
      'Entry "missing" was not found in collection "posts"',
    );
  });
});
