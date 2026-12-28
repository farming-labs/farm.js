// @vitest-environment node

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { brotliDecompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  startFarmClientBrotliAssets,
  writeFarmClientBrotliAssets,
} from "../nitro/client-brotli-assets";

const zstdDecompressSync = (
  zlib as unknown as {
    zstdDecompressSync?: (buf: Buffer) => Buffer;
  }
).zstdDecompressSync;

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function clientOutput(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "farm-client-brotli-"));
  dirs.push(dir);
  for (const [name, source] of Object.entries(files)) {
    await mkdir(join(dir, name, ".."), { recursive: true });
    await writeFile(join(dir, name), source);
  }
  return dir;
}

const script = `export const values = [${Array.from({ length: 400 }, (_, i) => i).join(", ")}];\n`;

describe("writeFarmClientBrotliAssets", () => {
  it("writes a brotli copy of each script and stylesheet that decodes to the same bytes", async () => {
    const css = `.card { padding: 1rem; }\n`.repeat(80);
    const dir = await clientOutput({
      "farm-client-h0123abcd.js": script,
      "chunks/nested/page-h89abcdef.js": script,
      "chunks/worker-h0123abcd.mjs": script,
      "assets/farm-client-h0123abcd.css": css,
    });
    await writeFarmClientBrotliAssets(dir);
    for (const [file, source] of [
      ["farm-client-h0123abcd.js", script],
      ["chunks/nested/page-h89abcdef.js", script],
      ["chunks/worker-h0123abcd.mjs", script],
      ["assets/farm-client-h0123abcd.css", css],
    ]) {
      const compressed = await readFile(join(dir, `${file}.br`));
      expect(compressed.length, file).toBeLessThan(source!.length);
      expect(brotliDecompressSync(compressed).toString(), file).toBe(source);
    }
  });

  it("leaves small files, other file types and the app's own brotli copies alone", async () => {
    const dir = await clientOutput({
      "chunks/tiny-h0123abcd.js": "export const a = 1;\n",
      "index.html": `<p>${"page ".repeat(400)}</p>`,
      "data.json": JSON.stringify({ values: script }),
      "icon.svg": `<svg>${"<g></g>".repeat(400)}</svg>`,
      "vendor.js": script,
      "vendor.js.br": "the app's own copy",
    });
    // The files that have a copy: the app's own one counts, a file too small to compress does not.
    expect(await writeFarmClientBrotliAssets(dir)).toEqual([join(dir, "vendor.js")]);
    for (const file of ["chunks/tiny-h0123abcd.js", "index.html", "data.json", "icon.svg"]) {
      expect(existsSync(join(dir, `${file}.br`)), file).toBe(false);
    }
    expect(await readFile(join(dir, "vendor.js.br"), "utf8")).toBe("the app's own copy");
  });

  it("compresses at a lower quality when asked, to a copy that decodes to the same bytes", async () => {
    const dir = await clientOutput({ "chunks/page-h0123abcd.js": script });
    expect(await writeFarmClientBrotliAssets(dir, 5)).toEqual([
      join(dir, "chunks/page-h0123abcd.js"),
    ]);
    const compressed = await readFile(join(dir, "chunks/page-h0123abcd.js.br"));
    expect(brotliDecompressSync(compressed).toString()).toBe(script);
  });

  it("overlaps compression via startFarmClientBrotliAssets, predicts outputUrlPaths, and writes to multiple targets", async () => {
    const dir = await clientOutput({
      "chunks/page-h0123abcd.js": script,
      "chunks/tiny-h0123abcd.js": "export const a = 1;\n",
      "data.json": JSON.stringify({ values: script }),
    });
    const mirrorDir = await mkdtemp(join(tmpdir(), "farm-client-brotli-mirror-"));
    dirs.push(mirrorDir);

    const pending = await startFarmClientBrotliAssets(dir, 6);
    // Predicts the final URL list synchronously in deterministic order before writing any `.br` file.
    expect(pending.outputUrlPaths).toEqual([
      "/chunks/page-h0123abcd.js",
      "/chunks/page-h0123abcd.js.br",
      "/chunks/tiny-h0123abcd.js",
      "/data.json",
    ]);
    expect(existsSync(join(dir, "chunks/page-h0123abcd.js.br"))).toBe(false);

    const written = await pending.writeTo([dir, mirrorDir]);
    expect(written).toEqual([join(dir, "chunks/page-h0123abcd.js")]);
    const dirBytes = await readFile(join(dir, "chunks/page-h0123abcd.js.br"));
    const mirrorBytes = await readFile(join(mirrorDir, "chunks/page-h0123abcd.js.br"));
    expect(mirrorBytes.equals(dirBytes)).toBe(true);
    expect(brotliDecompressSync(dirBytes).toString()).toBe(script);
  });

  it("reuses content-addressed cache entries per quality across builds", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "farm-client-brotli-cache-"));
    dirs.push(cacheDir);
    const firstDir = await clientOutput({ "chunks/page-h0123abcd.js": script });
    const secondDir = await clientOutput({ "chunks/page-h0123abcd.js": script });

    await writeFarmClientBrotliAssets(firstDir, 6, { cacheDir });
    const cacheEntriesAfterFirst = await readdir(cacheDir);
    expect(cacheEntriesAfterFirst).toHaveLength(1);
    const firstCompressed = await readFile(join(firstDir, "chunks/page-h0123abcd.js.br"));

    await writeFarmClientBrotliAssets(secondDir, 6, { cacheDir });
    expect(await readdir(cacheDir)).toEqual(cacheEntriesAfterFirst);
    const secondCompressed = await readFile(join(secondDir, "chunks/page-h0123abcd.js.br"));
    expect(secondCompressed.equals(firstCompressed)).toBe(true);

    // A different quality uses a separate cache key.
    const thirdDir = await clientOutput({ "chunks/page-h0123abcd.js": script });
    await writeFarmClientBrotliAssets(thirdDir, 4, { cacheDir });
    expect(await readdir(cacheDir)).toHaveLength(2);
    expect(
      brotliDecompressSync(
        await readFile(join(thirdDir, "chunks/page-h0123abcd.js.br")),
      ).toString(),
    ).toBe(script);
  });

  it.runIf(typeof zstdDecompressSync === "function")(
    "tells zstd the size of each file it compresses",
    async () => {
      const dir = await clientOutput({ "chunks/page-h0123abcd.js": script });
      await writeFarmClientBrotliAssets(dir, 6, { zstd: true });
      const compressed = await readFile(join(dir, "chunks/page-h0123abcd.js.zst"));

      // The frame header stores the content size only when the compressor knew it.
      expect(compressed[4]! & 0b1110_0000).not.toBe(0);
      expect(zstdDecompressSync!(compressed).toString()).toBe(script);
    },
  );

  it.runIf(typeof zstdDecompressSync === "function")(
    "emits .zst alongside .br when zstd: true, predicts outputUrlPaths, preserves existing .zst, and caches per level",
    async () => {
      const css = `.card { padding: 1rem; }\n`.repeat(80);
      const cacheDir = await mkdtemp(join(tmpdir(), "farm-client-zstd-cache-"));
      dirs.push(cacheDir);

      const dir = await clientOutput({
        "farm-client-h0123abcd.js": script,
        "assets/farm-client-h0123abcd.css": css,
        "chunks/tiny-h0123abcd.js": "export const a = 1;\n",
        "vendor.js": script,
        "vendor.js.zst": "existing zst",
      });

      const pending = await startFarmClientBrotliAssets(dir, 6, { cacheDir, zstd: true });
      expect(pending.outputUrlPaths).toEqual([
        "/assets/farm-client-h0123abcd.css",
        "/assets/farm-client-h0123abcd.css.br",
        "/assets/farm-client-h0123abcd.css.zst",
        "/chunks/tiny-h0123abcd.js",
        "/farm-client-h0123abcd.js",
        "/farm-client-h0123abcd.js.br",
        "/farm-client-h0123abcd.js.zst",
        "/vendor.js",
        "/vendor.js.br",
        "/vendor.js.zst",
      ]);

      await pending.writeTo([dir]);

      const jsZst = await readFile(join(dir, "farm-client-h0123abcd.js.zst"));
      const cssZst = await readFile(join(dir, "assets/farm-client-h0123abcd.css.zst"));
      expect(jsZst.length).toBeLessThan(script.length);
      expect(zstdDecompressSync!(jsZst).toString()).toBe(script);
      expect(zstdDecompressSync!(cssZst).toString()).toBe(css);
      expect(existsSync(join(dir, "chunks/tiny-h0123abcd.js.zst"))).toBe(false);
      expect(await readFile(join(dir, "vendor.js.zst"), "utf8")).toBe("existing zst");

      // Reusing cache for a second directory avoids recomputing .br and .zst entries.
      const cacheFilesAfterFirst = await readdir(cacheDir);
      const secondDir = await clientOutput({ "farm-client-h0123abcd.js": script });
      await writeFarmClientBrotliAssets(secondDir, 6, { cacheDir, zstd: true });
      expect(await readdir(cacheDir)).toEqual(cacheFilesAfterFirst);
      expect((await readFile(join(secondDir, "farm-client-h0123abcd.js.zst"))).equals(jsZst)).toBe(
        true,
      );
    },
  );
});
