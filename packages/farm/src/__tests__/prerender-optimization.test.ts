// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPrerenderCompressionQueue,
  filterPrerenderServerRouteRules,
  isGzipOnlyCompressPublicAssets,
  hasPrerenderedBody,
  isPrerenderOnlyFarmRouteRule,
  prunePrerenderOnlyFarmRouteRules,
} from "../nitro/prerender-optimization";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "farm-prerender-opt-"));
  tempRoots.push(dir);
  return dir;
}

describe("prerender route-rule pruning", () => {
  it("identifies prerender-only route rules accurately", () => {
    expect(isPrerenderOnlyFarmRouteRule({ prerender: true })).toBe(true);
    expect(isPrerenderOnlyFarmRouteRule({ prerender: true, headers: {} })).toBe(true);
    expect(isPrerenderOnlyFarmRouteRule({ prerender: true, headers: undefined })).toBe(true);

    expect(isPrerenderOnlyFarmRouteRule({ prerender: false })).toBe(false);
    expect(
      isPrerenderOnlyFarmRouteRule({
        prerender: true,
        headers: { "x-test": "1" },
      }),
    ).toBe(false);
    expect(
      isPrerenderOnlyFarmRouteRule({
        prerender: true,
        cache: { maxAge: 60 },
      }),
    ).toBe(false);
    expect(
      isPrerenderOnlyFarmRouteRule({
        headers: { "cache-control": "public, max-age=31536000, immutable" },
      }),
    ).toBe(false);
    expect(isPrerenderOnlyFarmRouteRule(null)).toBe(false);
    expect(isPrerenderOnlyFarmRouteRule(undefined)).toBe(false);
  });

  it("drops the page rules the prerender server does not use, without mutating the source", () => {
    const staticHeaders = { "cache-control": "public, max-age=0, must-revalidate" };
    const original = {
      "/**": { prerender: false },
      "/docs/a": { prerender: true },
      "/docs/b": { prerender: true, headers: {} },
      // The rule every prerendered page gets, and one with its Markdown mirror's Link header.
      "/docs/c": { prerender: true, headers: staticHeaders },
      "/docs/d": {
        prerender: true,
        headers: { ...staticHeaders, Link: '</docs/d.md>; rel="alternate"' },
      },
      "/user-added": { prerender: true, headers: staticHeaders },
      "/chunks/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } },
    };
    const snapshot = structuredClone(original);

    expect(
      filterPrerenderServerRouteRules(
        original,
        new Set(["/docs/a", "/docs/b", "/docs/c", "/docs/d"]),
      ),
    ).toEqual({
      "/**": { prerender: false },
      "/user-added": { prerender: true, headers: staticHeaders },
      "/chunks/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } },
    });
    expect(original).toEqual(snapshot);
  });

  it("keeps the page rules that change what the prerenderer saves", () => {
    const rules = {
      "/typed": { prerender: true, headers: { "Content-Type": "text/plain" } },
      "/encoded": { prerender: true, headers: { "content-encoding": "gzip" } },
      "/linked": { prerender: true, headers: { "x-nitro-prerender": "/next" } },
      "/moved": { prerender: true, redirect: "/elsewhere" },
      "/cached": { prerender: true, cache: { maxAge: 60 }, headers: { "x-test": "1" } },
      "/disabled": { prerender: false, headers: { "x-test": "1" } },
      "/malformed": { prerender: true, headers: ["x-test"] },
    };
    expect(filterPrerenderServerRouteRules(rules, new Set(Object.keys(rules)))).toEqual(rules);
  });

  it("prunes prerender-only rules in place and reports whether anything changed", () => {
    const rules: Record<string, unknown> = {
      "/**": { prerender: false },
      "/docs/a": { prerender: true },
      "/docs/b": { prerender: true, headers: { "content-security-policy": "default-src 'self'" } },
    };
    const allowed = new Set(["/docs/a", "/docs/b"]);

    expect(prunePrerenderOnlyFarmRouteRules(rules, allowed)).toBe(true);
    expect(rules).toEqual({
      "/**": { prerender: false },
      "/docs/b": { prerender: true, headers: { "content-security-policy": "default-src 'self'" } },
    });
    expect(prunePrerenderOnlyFarmRouteRules(rules, allowed)).toBe(false);
  });
});

describe("overlapped prerender compression queue", () => {
  it("only enables overlapped gzip when compressPublicAssets is gzip-only", () => {
    expect(isGzipOnlyCompressPublicAssets({ gzip: true })).toBe(true);
    expect(isGzipOnlyCompressPublicAssets({ gzip: true, brotli: false, zstd: false })).toBe(true);
    expect(isGzipOnlyCompressPublicAssets({ gzip: true, brotli: true })).toBe(false);
    expect(isGzipOnlyCompressPublicAssets({ gzip: true, zstd: true })).toBe(false);
    expect(isGzipOnlyCompressPublicAssets(true)).toBe(false);
    expect(isGzipOnlyCompressPublicAssets(false)).toBe(false);
    expect(isGzipOnlyCompressPublicAssets(undefined)).toBe(false);
  });

  it("writes .gz and .br copies of compressible text files >= 1024 bytes", async () => {
    const publicDir = createTempDir();
    const docsDir = path.join(publicDir, "docs");
    fs.mkdirSync(docsDir, { recursive: true });

    const html = `<!doctype html><html><body>${"Farm.js prerendered page content. ".repeat(60)}</body></html>`;
    const smallHtml = "<html><body>tiny</body></html>";
    const markdown = `# Title\n\n${"Markdown body text. ".repeat(80)}`;

    fs.writeFileSync(path.join(docsDir, "index.html"), html, "utf8");
    fs.writeFileSync(path.join(docsDir, "small.html"), smallHtml, "utf8");
    fs.writeFileSync(path.join(docsDir, "guide.md"), markdown, "utf8");

    const queue = createPrerenderCompressionQueue(publicDir, { concurrency: 2 });
    queue.enqueue({ fileName: "/docs/index.html", contents: html });
    queue.enqueue({ fileName: "/docs/small.html", contents: smallHtml });
    queue.enqueue({ fileName: "/docs/guide.md", contents: markdown });
    queue.enqueue({ fileName: "/docs/skipped.html", contents: html, skip: true });
    queue.enqueue({ fileName: "/docs/errored.html", contents: html, error: new Error("boom") });
    queue.enqueue({ fileName: "../escape.html", contents: html });

    await queue.flush();

    const gzPath = path.join(docsDir, "index.html.gz");
    expect(fs.existsSync(gzPath)).toBe(true);
    const written = fs.readFileSync(gzPath);
    const expected = zlib.gzipSync(Buffer.from(html, "utf8"));
    expect(written.equals(expected)).toBe(true);
    expect(zlib.gunzipSync(written).toString("utf8")).toBe(html);
    const brotli = fs.readFileSync(path.join(docsDir, "index.html.br"));
    expect(zlib.brotliDecompressSync(brotli).toString("utf8")).toBe(html);

    expect(fs.readdirSync(docsDir).sort()).toEqual([
      "guide.md",
      "index.html",
      "index.html.br",
      "index.html.gz",
      "small.html",
    ]);
    for (const extension of ["gz", "br"]) {
      expect(fs.existsSync(path.join(publicDir, "..", `escape.html.${extension}`))).toBe(false);
    }
  });

  /** A route as Nitro hands it to `prerender:generate`: each read of `contents` decodes the page. */
  function nitroRoute(body: string) {
    let buffer = Buffer.from(new TextEncoder().encode(body).buffer);
    let decodes = 0;
    return {
      fileName: "/page/index.html",
      get contents() {
        decodes += 1;
        return buffer.toString("utf8");
      },
      set contents(value: string) {
        buffer = Buffer.from(value);
      },
      get data() {
        return buffer.buffer as ArrayBuffer;
      },
      decodes: () => decodes,
    };
  }

  it("decodes a page once to compress it, and never when it isn't compressed", async () => {
    const publicDir = createTempDir();
    fs.mkdirSync(path.join(publicDir, "page"));
    const html = `<!doctype html>${"é prerendered ".repeat(200)}`;
    const queue = createPrerenderCompressionQueue(publicDir);

    const page = nitroRoute(html);
    queue.enqueue(page);
    const image = Object.assign(nitroRoute(html), { fileName: "/page/image.png" });
    queue.enqueue(image);
    await queue.flush();

    expect(page.decodes()).toBe(1);
    expect(image.decodes()).toBe(0);
    const written = fs.readFileSync(path.join(publicDir, "page/index.html.gz"));
    expect(zlib.gunzipSync(written).toString("utf8")).toBe(html);
  });

  it("tells an empty page from one with a body without decoding it", () => {
    for (const body of ["", " ", "a", "é", "x".repeat(10_000)]) {
      const route = nitroRoute(body);
      expect(hasPrerenderedBody(route)).toBe(body !== "");
      // A hook can replace the page; Nitro then keeps the new text in a pooled buffer.
      for (const replaced of ["", "b", "y".repeat(10_000)]) {
        route.contents = replaced;
        expect(hasPrerenderedBody(route)).toBe(replaced !== "");
      }
      expect(route.decodes()).toBe(0);
    }
    expect(hasPrerenderedBody({ contents: "a" })).toBe(true);
    expect(hasPrerenderedBody({ contents: "" })).toBe(false);
    expect(hasPrerenderedBody({})).toBe(false);
  });
});
