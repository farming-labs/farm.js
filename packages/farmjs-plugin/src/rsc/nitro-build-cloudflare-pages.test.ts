import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildRscNitro } from "./nitro-build";

// Cloudflare serves about/index.html at /about/ and redirects /about there, so every link to a
// prerendered page cost a redirect. It serves 100 files at most without the worker, which rendered
// the pages and payloads past them on each request, or failed when a page read files of the build.

const BLOG_PAGES = Array.from({ length: 120 }, (_, index) => `/blog/p${index}`);
// With `trailingSlash` an app lists a page with the slash.
const FILES = [
  "/",
  "/about",
  "/about.rsc",
  "/caf%C3%A9",
  "/with-slash/",
  ...BLOG_PAGES.flatMap((page) => [page, `${page}.rsc`]),
];

const HEADERS = [{ key: "X-Frame-Options", value: "DENY" }];
const LISTED = Object.fromEntries(
  BLOG_PAGES.map((page) => [page, { markdown: `${page}.md`, headers: HEADERS }]),
);

// Lists its static pages and their payloads to the prerender pass, and otherwise says what the
// server was asked.
const RENDERER = `
export default {
  fetch(request) {
    const url = new URL(request.url);
    if (process.env.FARM_RSC_PRERENDER !== "1") {
      return new Response("server " + request.method + " " + url.pathname);
    }
    if (url.pathname === "/__farm/rsc-prerender-routes") {
      return new Response('<!doctype html><!--${JSON.stringify(LISTED)}-->', {
        headers: {
          "content-type": "text/html",
          "x-nitro-prerender": ${JSON.stringify(FILES.map((file) => encodeURIComponent(decodeURI(file))).join(","))},
        },
      });
    }
    const type = url.pathname.endsWith(".rsc") ? "text/x-component" : "text/html";
    return new Response("static " + url.pathname, { headers: { "content-type": type } });
  },
};`;

describe("prerendered pages of an RSC build for Cloudflare Pages", () => {
  let root = "";
  let excluded: string[] = [];
  const output = (file: string) => path.join(root, ".farm", ".output", file);

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), "farm-rsc-cloudflare-pages-"));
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
      preset: "cloudflare-pages",
      outputDir: path.join(root, ".farm", ".output"),
    });
    excluded = JSON.parse(readFileSync(output("_routes.json"), "utf-8")).exclude;
  }, 60_000);

  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it.each([
    ["/", "index.html"],
    ["/about", "about.html"],
    ["/blog/p0", "blog/p0.html"],
    ["/with-slash/", "with-slash/index.html"],
  ])("writes %s as the file Cloudflare serves without a redirect", (pathname, file) => {
    expect(readFileSync(output(file), "utf-8")).toBe(`static ${pathname}`);
  });

  it("writes each page once, and its payload beside it", () => {
    expect(existsSync(output("about/index.html"))).toBe(false);
    expect(readFileSync(output("about.rsc"), "utf-8")).toBe("static /about.rsc");
  });

  it("keeps the pages off the worker", () => {
    expect(excluded).toEqual(expect.arrayContaining(["/", "/about", "/blog/p0"]));
  });

  it("have header rules within Cloudflare's limit", () => {
    const rules = readFileSync(output("_headers"), "utf-8").match(/^\/.*$/gm)!;
    expect(rules).toHaveLength(100);
    expect(rules).toContain("/assets/*");
    // A page Cloudflare serves without the worker gets its headers from there.
    for (const page of excluded.filter((rule) => BLOG_PAGES.includes(rule))) {
      expect(rules).toContain(page);
    }
  });

  describe("that reach the worker", () => {
    /** Asks the built worker, with an asset server that has every file but `missing`. */
    async function fetchPage(pathname: string, init?: RequestInit, missing?: string) {
      const { default: worker } = await import(pathToFileURL(output("_worker.js/index.js")).href);
      const ASSETS = {
        async fetch(request: Request) {
          const url = new URL(request.url);
          return url.pathname === missing
            ? new Response(null, { status: 404 })
            : new Response(`file ${url.pathname}`);
        },
      };
      const context = { waitUntil() {}, passThroughOnException() {} };
      const request = new Request(`https://example.com${pathname}`, init);
      return (await worker.fetch(request, { ASSETS }, context)) as Response;
    }
    const ask = async (...args: Parameters<typeof fetchPage>) => (await fetchPage(...args)).text();

    it("are answered from their files", async () => {
      const past = FILES.filter((file) => !excluded.includes(file));
      expect(past.some((file) => file.endsWith(".rsc"))).toBe(true);
      expect(past.some((file) => !file.endsWith(".rsc"))).toBe(true);
      for (const file of [...past, "/caf%C3%A9", "/with-slash/"]) {
        expect(await ask(`${file}?a=1`)).toBe(`file ${file}`);
      }
    });

    it("are sent with their headers", async () => {
      const page = BLOG_PAGES.find((pathname) => !excluded.includes(pathname))!;
      const { headers } = await fetchPage(page);
      expect(headers.get("link")).toBe(`<${page}.md>; rel="alternate"; type="text/markdown"`);
      expect(headers.get("x-frame-options")).toBe("DENY");
    });

    it("are rendered when the request or the file needs it", async () => {
      expect(await ask("/blog/p1", { method: "POST" })).toBe("server POST /blog/p1");
      expect(await ask("/blog/p1", {}, "/blog/p1")).toBe("server GET /blog/p1");
      expect(await ask("/blog/unlisted")).toBe("server GET /blog/unlisted");
    });
  });
});
