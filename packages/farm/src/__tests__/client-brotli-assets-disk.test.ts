// @vitest-environment node

import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startFarmClientBrotliAssets } from "../nitro/client-brotli-assets";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, mkdir: vi.fn(original.mkdir), readFile: vi.fn(original.readFile) };
});

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "farm-client-compression-disk-"));
});

afterEach(() => fs.rm(root, { recursive: true, force: true }));

it("makes each folder once and reads only the cache entries that exist", async () => {
  const client = join(root, "client");
  const nitro = join(root, "public");
  const cacheDir = join(root, "cache");
  await fs.mkdir(join(client, "chunks"), { recursive: true });
  const names = Array.from({ length: 12 }, (_, index) => `page-h${index}.js`);
  for (const [index, name] of names.entries()) {
    await fs.writeFile(join(client, "chunks", name), `export const page = ${index};\n`.repeat(100));
  }
  const compress = async () => {
    vi.mocked(fs.mkdir).mockClear();
    vi.mocked(fs.readFile).mockClear();
    const pending = await startFarmClientBrotliAssets(client, 6, { cacheDir });
    await pending.writeTo([nitro]);
    const cacheReads = vi
      .mocked(fs.readFile)
      .mock.calls.filter(([file]) => String(file).startsWith(cacheDir));
    return { folders: vi.mocked(fs.mkdir).mock.calls.length, cacheReads: cacheReads.length };
  };

  expect(await compress()).toEqual({ folders: 2, cacheReads: 0 });
  const first = await fs.readFile(join(nitro, "chunks", `${names[0]}.br`));
  expect(await fs.readdir(cacheDir)).toHaveLength(names.length);

  // The next build reads every entry, and computes one that was removed again.
  expect(await compress()).toEqual({ folders: 2, cacheReads: names.length });
  expect((await fs.readFile(join(nitro, "chunks", `${names[0]}.br`))).equals(first)).toBe(true);
  await fs.rm(join(cacheDir, (await fs.readdir(cacheDir))[0]!));
  expect(await compress()).toEqual({ folders: 2, cacheReads: names.length - 1 });
  expect(await fs.readdir(cacheDir)).toHaveLength(names.length);
});
