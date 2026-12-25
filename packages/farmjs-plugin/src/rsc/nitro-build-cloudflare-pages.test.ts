import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildRscNitro } from "./nitro-build";

// Cloudflare serves about/index.html at /about/ and redirects /about there, so every link to a
// prerendered page cost a redirect.

// Lists its static pages and a payload to the prerender pass. With `trailingSlash` an app lists a
// page with the slash.
const RENDERER = `
export default {
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/__farm/rsc-prerender-routes") {
      const pages = ["/", "/about", "/about.rsc", "/blog/first", "/with-slash/"];
      return new Response("<!doctype html><!--{}-->", {
        headers: {
          "content-type": "text/html",
          "x-nitro-prerender": pages.map(encodeURIComponent).join(","),
        },
      });
    }
    const type = url.pathname.endsWith(".rsc") ? "text/x-component" : "text/html";
    return new Response("static " + url.pathname, { headers: { "content-type": type } });
  },
};`;

describe("prerendered pages of an RSC build for Cloudflare Pages", () => {
  let root = "";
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
  }, 60_000);

  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it.each([
    ["/", "index.html"],
    ["/about", "about.html"],
    ["/blog/first", "blog/first.html"],
    ["/with-slash/", "with-slash/index.html"],
  ])("writes %s as the file Cloudflare serves without a redirect", (pathname, file) => {
    expect(readFileSync(output(file), "utf-8")).toBe(`static ${pathname}`);
  });

  it("writes each page once, and its payload beside it", () => {
    expect(existsSync(output("about/index.html"))).toBe(false);
    expect(readFileSync(output("about.rsc"), "utf-8")).toBe("static /about.rsc");
  });

  it("keeps the pages off the worker", () => {
    const { exclude } = JSON.parse(readFileSync(output("_routes.json"), "utf-8"));
    expect(exclude).toEqual(expect.arrayContaining(["/", "/about", "/blog/first"]));
  });
});
