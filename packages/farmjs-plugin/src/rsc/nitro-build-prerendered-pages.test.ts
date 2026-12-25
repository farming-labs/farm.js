import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRscNitro } from "./nitro-build";

// The Markdown of a prerendered page comes from its HTML file. Rendering the page again failed when
// it read files of the build machine. Each host keeps the file somewhere else.

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

// Prerenders two pages, one of them with a Markdown URL, and otherwise answers with what the server
// reads for the URL.
const RENDERER = `
export default {
  async fetch(request, context) {
    const { pathname } = new URL(request.url);
    if (process.env.FARM_RSC_PRERENDER !== "1") {
      return new Response("read " + (await context.readPrerenderedPage(pathname)));
    }
    if (pathname !== "/__farm/rsc-prerender-routes") {
      return new Response("static " + pathname, { headers: { "content-type": "text/html" } });
    }
    const alternates = { "/caf%C3%A9": "/caf%C3%A9.md", "/private": null };
    return new Response("<!doctype html><!--" + JSON.stringify(alternates) + "-->", {
      headers: { "content-type": "text/html", "x-nitro-prerender": "%2Fcaf%C3%A9,%2Fprivate" },
    });
  },
};`;

async function buildFixture(preset: string): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-prerendered-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const vite = path.join(root, ".nitro", "vite", "dist");
  for (const [file, source] of [
    ["rsc/index.js", RENDERER],
    ["ssr/index.js", "export function renderHTML() {}"],
    ["client/assets/app.js", "console.log('client')"],
  ]) {
    mkdirSync(path.dirname(path.join(vite, file)), { recursive: true });
    writeFileSync(path.join(vite, file), source);
  }
  writeFileSync(path.join(root, "package.json"), '{"type":"module","private":true}');
  await buildRscNitro({
    root,
    rendererPath: path.join(vite, "rsc/index.js"),
    ssrPath: path.join(vite, "ssr/index.js"),
    publicDir: path.join(vite, "client"),
    assetsDir: "assets",
    preset,
    outputDir: path.join(root, "output"),
  });
  return path.join(root, "output");
}

type Fetch = (request: Request, ...platform: unknown[]) => Promise<Response>;

/** Imports a built server and returns what it reads for a URL. */
async function readThrough(entry: string, ...platform: unknown[]) {
  const server = (await import(pathToFileURL(entry).href)).default as Fetch & { fetch?: Fetch };
  return async (pathname: string) => {
    const request = new Request(`https://example.com${pathname}`);
    const response = await (server.fetch ?? server).call(server, request, ...platform);
    return response.text();
  };
}

describe("the prerendered pages an RSC server reads", () => {
  it.each([
    ["vercel", "functions/__server.func/index.mjs"],
    ["netlify", "server/server.mjs"],
  ])(
    "come from copies in the function on %s",
    async (preset, entry) => {
      const context = { waitUntil() {} };
      const read = await readThrough(path.join(await buildFixture(preset), entry), context);
      expect(await read("/caf%C3%A9")).toBe("read static /caf%C3%A9");
      // Without a Markdown URL a page is never read there, so it has no copy.
      expect(await read("/private")).toBe("read null");
      expect(await read("/other")).toBe("read null");
    },
    60_000,
  );

  it("leaves pages to render when core has the reader but no copy helpers", async () => {
    const core = await import("@farm.js/core/internal/production-node-env");
    vi.doMock("@farm.js/core/internal/production-node-env", () => ({
      ...core,
      needsFarmPrerenderedPageCopies: undefined,
      writeFarmPrerenderedPageCopies: undefined,
    }));
    cleanups.push(() => vi.doUnmock("@farm.js/core/internal/production-node-env"));

    const entry = path.join(await buildFixture("vercel"), "functions/__server.func/index.mjs");
    const read = await readThrough(entry, { waitUntil() {} });
    expect(await read("/caf%C3%A9")).toBe("read null");
  }, 60_000);

  it("come from the asset server on Cloudflare Workers", async () => {
    const asked: string[] = [];
    const ASSETS = {
      async fetch(request: Request) {
        asked.push(new URL(request.url).pathname);
        return new Response("file");
      },
    };
    const entry = path.join(await buildFixture("cloudflare-module"), "server/index.mjs");
    const context = { waitUntil() {}, passThroughOnException() {} };
    const read = await readThrough(entry, { ASSETS }, context);
    expect(await read("/caf%C3%A9")).toBe("read file");
    // The asset server may answer a URL without a file with another page.
    expect(await read("/other")).toBe("read null");
    expect(asked).toEqual(["/caf%C3%A9"]);
  }, 60_000);
});
