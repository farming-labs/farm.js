// @vitest-environment node

import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFarmPrerenderedPagesModule,
  writeFarmPrerenderedPageCopies,
} from "../nitro/prerendered-pages";

describe("the prerendered pages a function reads", () => {
  let root = "";
  const pages = Array.from({ length: 40 }, (_, index) => ({
    pathname: `/posts/${index}`,
    fileName: `/posts/${index}/index.html`,
  }));

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-prerendered-copies-"));
    for (const { fileName, pathname } of pages) {
      const file = path.join(root, "public", fileName);
      await fs.mkdir(path.dirname(file), { recursive: true });
      // Random text, so that compressing it leaves about 1 KB a page.
      await fs.writeFile(file, `${pathname} ${randomBytes(1000).toString("base64")}`);
    }
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function copy(maxBytes?: number) {
    const functionDir = path.join(root, "function");
    const uncopied = await writeFarmPrerenderedPageCopies({
      pages,
      publicDir: path.join(root, "public"),
      functionDir,
      fs,
      maxBytes,
    });
    const module = path.join(root, "pages.mjs");
    await fs.writeFile(module, createFarmPrerenderedPagesModule("vercel", pages));
    vi.stubGlobal("__nitro_main__", pathToFileURL(path.join(functionDir, "index.mjs")).href);
    const { readFarmPrerenderedPage } = await import(/* @vite-ignore */ pathToFileURL(module).href);
    const read = async (pathname: string): Promise<string | undefined> =>
      (await readFarmPrerenderedPage(pathname))?.toString();
    return { functionDir, uncopied, read };
  }

  it("are copies of the files visitors get", async () => {
    const { uncopied, read } = await copy();
    expect(uncopied).toBe(0);
    for (const { pathname, fileName } of pages) {
      expect(await read(pathname)).toBe(
        await fs.readFile(path.join(root, "public", fileName), "utf8"),
      );
    }
    expect(await read("/posts/missing")).toBeUndefined();
    expect(await read("/../public/posts/1")).toBeUndefined();
  });

  it("reads only the HTML Nitro emitted for a prerendered URL", async () => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ imports: { "#nitro/virtual/public-assets": "./assets.mjs" } }),
    );
    await fs.writeFile(
      path.join(root, "assets.mjs"),
      "export const getAsset = () => true; export const readAsset = file => file;",
    );
    const module = path.join(root, "pages.mjs");
    await fs.writeFile(
      module,
      createFarmPrerenderedPagesModule("node-server", [
        { pathname: "/guide", fileName: "/guide.html" },
      ]),
    );
    const { readFarmPrerenderedPage } = await import(/* @vite-ignore */ pathToFileURL(module).href);
    expect(await readFarmPrerenderedPage("/dynamic")).toBeNull();
    expect(await readFarmPrerenderedPage("/guide")).toBe("/guide.html");
  });

  it("stop at the size a function can hold, first pages first", async () => {
    const { functionDir, uncopied, read } = await copy(20_000);
    expect(uncopied).toBeGreaterThan(15);
    expect(uncopied).toBeLessThan(25);
    expect(await read("/posts/0")).toContain("/posts/0 ");
    expect(await read("/posts/39")).toBeUndefined();
    let bytes = 0;
    const directory = path.join(functionDir, "farm-prerendered-pages");
    for (const name of await fs.readdir(directory)) {
      bytes += (await fs.stat(path.join(directory, name))).size;
    }
    expect(bytes).toBeLessThanOrEqual(20_000);
  });
});
