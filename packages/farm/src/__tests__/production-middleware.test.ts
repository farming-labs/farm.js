// @vitest-environment node

import fs from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import {
  cleanupMiddlewareProductionFixture,
  createMiddlewareProductionFixture,
} from "./fixtures/middleware-production-fixture";
import { createFarmVercelImmutableAssetRoute } from "../nitro/vercel-assets";
import { brotliDecompressSync } from "node:zlib";

async function readJavaScriptOutput(dir: string): Promise<string> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const contents = await Promise.all(
    entries.map(async (entry) => {
      // Runtime packages are staged alongside the Nitro bundle. Inspect only
      // generated server chunks here; package internals may legitimately
      // mention their optional native package names (Sharp 0.35+ does this).
      if (entry.name === "node_modules") return "";
      const entryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) return readJavaScriptOutput(entryPath);
      return entry.name.endsWith(".mjs") ? fs.readFile(entryPath, "utf8") : "";
    }),
  );
  return contents.join("\n");
}

function readInlineFarmProps(html: string): Record<string, any> {
  const serialized = html.match(
    /window\.__FARM_PROPS__=(.*?);window\.__FARM_INTEGRATION_API_MANIFEST__/s,
  )?.[1];
  expect(serialized).toBeTruthy();
  return JSON.parse(serialized!);
}

describe("production middleware runtime", () => {
  it("dispatches metadata on the resolved path and leaves page POSTs readable", async () => {
    const root = await createMiddlewareProductionFixture();
    try {
      const app = path.join(root, "src", "app");
      const messages = path.join(root, "src", "messages");
      await fs.mkdir(messages);
      for (const locale of ["en", "fr"]) {
        await fs.writeFile(path.join(messages, locale + ".json"), "{}");
      }
      await fs.writeFile(
        path.join(app, "middleware.ts"),
        `export default function middleware(ctx) {
          ctx.headers.set("x-before-dispatch", "yes");
          if (ctx.pathname === "/base/fr/preview") ctx.rewrite("/base/fr/dashboard/opengraph-image");
          if (ctx.pathname === "/base/fr/feed") ctx.rewrite("/base/fr/metadata/54/sitemap.xml?q=c&q=d");
        }`,
      );
      await fs.writeFile(
        path.join(app, "metadata", "[id]", "sitemap.ts"),
        `import { getCurrentRequest } from "@farm.js/core/request";
        export default function sitemap({ request, params, path, searchParams }) {
          const current = getCurrentRequest();
          const values = searchParams.getAll("q");
          searchParams.delete("q");
          return Response.json({ id: params.id, path, values, url: current.url, cloned: request !== current });
        }`,
      );
      await fs.writeFile(
        path.join(app, "metadata", "page.tsx"),
        `import { getCurrentRequest } from "@farm.js/core/request";
        export default async function Page() {
          return <main>{await getCurrentRequest().text()}</main>;
        }`,
      );
      const config = await resolveConfig(
        {
          ...(await loadConfig(root, undefined, "production")),
          root,
          basePath: "/base",
          i18n: { locales: ["en", "fr"], defaultLocale: "en", routing: "prefix-except-default" },
          rewrites: () => [{ source: "/map/:id", destination: "/metadata/:id/sitemap.xml" }],
        },
        "production",
      );
      await build(config, { root, preset: "vercel" });
      const entry = path.join(root, ".vercel", "output", "functions", "__nitro.func", "index.mjs");
      const { default: handler } = await import(/* @vite-ignore */ pathToFileURL(entry).href);
      const base = "https://example.test/base/fr";
      const fetchPath = async (pathname: string, init?: RequestInit): Promise<Response> => {
        const response = await handler.fetch(new Request(base + pathname, init));
        expect(response.headers.get("x-before-dispatch"), pathname).toBe("yes");
        return response;
      };
      for (const [alias, id, query] of [
        ["/map/42?q=a&q=b", "42", "q=a&q=b"],
        ["/feed?q=old", "54", "q=c&q=d"],
      ]) {
        const response = await fetchPath(alias);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          id,
          path: "/metadata/" + id,
          values: new URLSearchParams(query).getAll("q"),
          url: base + "/metadata/" + id + "/sitemap.xml?" + query,
          cloned: true,
        });
      }
      const image = await fetchPath("/preview");
      expect(image.status).toBe(200);
      expect(image.headers.get("x-farm-middleware")).toBe("yes");
      expect(Buffer.from(await image.arrayBuffer())).toEqual(
        await fs.readFile(path.join(app, "dashboard", "opengraph-image.png")),
      );
      const etag = image.headers.get("etag");
      expect(etag).toBeTruthy();
      const cached = await fetchPath("/preview", { headers: { "if-none-match": etag! } });
      expect(cached.status).toBe(304);
      expect(cached.body).toBeNull();
      for (const alias of ["/preview", "/map/42"]) {
        const head = await fetchPath(alias, { method: "HEAD" });
        expect(head.status).toBe(200);
        expect(await head.text()).toBe("");
        const post = await fetchPath(alias, { method: "POST" });
        expect(post.status).toBe(405);
        expect(post.headers.get("allow")).toBe("GET, HEAD");
      }
      const body = "start-" + "abc".repeat(4096) + "-end";
      const page = await fetchPath("/metadata", { method: "POST", body });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("<main>" + body + "</main>");
    } finally {
      delete (globalThis as any).__farmMiddlewareEvents;
      await cleanupMiddlewareProductionFixture(root);
    }
  }, 120_000);

  it("runs farm.config middleware and app middleware in a production build", async () => {
    const root = await createMiddlewareProductionFixture();
    let imageOriginServer: Server | undefined;

    try {
      const userConfig = await loadConfig(root, undefined, "production");
      const config = await resolveConfig({ ...userConfig, root }, "production");
      await build(config, { root, preset: "vercel" });

      const routeRuntimeManifest = JSON.parse(
        await fs.readFile(path.join(root, ".farm", "route-runtime-manifest.json"), "utf8"),
      );
      expect(routeRuntimeManifest.routes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "metadata",
            pattern: "/sitemap.xml",
            source: "src/app/sitemap.ts",
          }),
          expect.objectContaining({
            kind: "metadata",
            pattern: "/users/[id]/sitemap.xml",
            source: "src/app/users/[id]/sitemap.ts",
          }),
        ]),
      );

      const vercelOutputConfig = JSON.parse(
        await fs.readFile(path.join(root, ".vercel", "output", "config.json"), "utf8"),
      );
      // Farm's immutable asset route is the last source route before the
      // filesystem handler. The preset's redirect/header routes — including the
      // per-prerendered-route cache headers this fixture injects (PPR + ISR
      // pages) — are now preserved ahead of it instead of being discarded, so
      // the immutable route is no longer necessarily at index 0.
      const filesystemIndex = vercelOutputConfig.routes.findIndex(
        (route: { handle?: string }) => route.handle === "filesystem",
      );
      expect(filesystemIndex).toBeGreaterThan(0);
      // Between them, the routes that serve the brotli copies of the static scripts and
      // stylesheets. Each file they match has a copy that decodes to the file.
      const immutableIndex = vercelOutputConfig.routes.findIndex(
        (route: unknown) =>
          JSON.stringify(route) === JSON.stringify(createFarmVercelImmutableAssetRoute()),
      );
      const brotliRoutes = vercelOutputConfig.routes.slice(immutableIndex + 1, filesystemIndex);
      expect(immutableIndex).toBeGreaterThan(-1);
      expect(brotliRoutes.length).toBeGreaterThan(0);
      const staticDir = path.join(root, ".vercel", "output", "static");
      const staticFiles = (await fs.readdir(staticDir, { recursive: true })).map(
        (file) => `/${String(file).split(path.sep).join("/")}`,
      );
      const served = staticFiles.filter((file) =>
        brotliRoutes.some((route: { src: string }) => new RegExp(route.src).test(file)),
      );
      expect(served.some((file) => file.endsWith(".js"))).toBe(true);
      for (const route of brotliRoutes) {
        expect(route).toMatchObject({ dest: "$1.br", headers: { "Content-Encoding": "br" } });
      }
      for (const file of served) {
        const source = await fs.readFile(path.join(staticDir, file));
        const copy = await fs.readFile(path.join(staticDir, `${file}.br`));
        expect(brotliDecompressSync(copy).equals(source), file).toBe(true);
      }
      expect(vercelOutputConfig.routes[filesystemIndex]).toEqual({ handle: "filesystem" });
      // public/llms.txt ships as a static file, which the filesystem phase serves before
      // the function's generated agent.llmsTxt index.
      expect(
        await fs.readFile(path.join(root, ".vercel", "output", "static", "llms.txt"), "utf8"),
      ).toBe("# Static fixture index\n");
      expect(
        await fs.readFile(path.join(root, ".vercel", "output", "static", "llms-full.txt"), "utf8"),
      ).toBe("# Static fixture index, in full\n");
      // At least one preset source route (a redirect or header route) is
      // preserved ahead of the immutable route; the old wholesale rebuild
      // dropped every one of them on Vercel.
      const preservedSourceRoutes = vercelOutputConfig.routes.slice(0, immutableIndex);
      expect(preservedSourceRoutes.length).toBeGreaterThan(0);
      expect(preservedSourceRoutes).toContainEqual(
        expect.objectContaining({
          headers: expect.objectContaining({
            "Access-Control-Allow-Origin": "https://client.example",
          }),
        }),
      );
      expect(
        vercelOutputConfig.routes.some(
          (route: { headers?: Record<string, string> }) =>
            route.headers?.["Access-Control-Allow-Origin"] === "*",
        ),
      ).toBe(false);
      expect(
        preservedSourceRoutes.every(
          (route: { handle?: string; continue?: boolean }) =>
            route.handle === undefined && route.continue !== true,
        ),
      ).toBe(true);

      const staticAssetsDir = path.join(root, ".vercel", "output", "static", "assets");
      // The client build emits this image under more than one hashed name, and readdir
      // order is platform dependent, so track every candidate instead of picking one.
      const productAssetNames = (await fs.readdir(staticAssetsDir))
        .filter((file) => file.startsWith("product-"))
        .sort();
      expect(productAssetNames.length).toBeGreaterThan(0);
      expect(productAssetNames.every((name) => name.endsWith(".png"))).toBe(true);
      await expect(
        fs.access(
          path.join(
            root,
            ".vercel",
            "output",
            "functions",
            "__nitro.func",
            "node_modules",
            "sharp",
            "package.json",
          ),
        ),
      ).resolves.toBeUndefined();
      await expect(
        fs.access(
          path.join(
            root,
            ".vercel",
            "output",
            "functions",
            "__nitro.func",
            "node_modules",
            "@vercel",
            "og",
            "dist",
            "Geist-Regular.ttf",
          ),
        ),
      ).resolves.toBeUndefined();
      const nitroBundle = await readJavaScriptOutput(
        path.join(root, ".vercel", "output", "functions", "__nitro.func"),
      );
      expect(nitroBundle).not.toContain("@img/sharp-");
      imageOriginServer = createServer(async (request, response) => {
        const requestedAsset = productAssetNames.find((name) => request.url?.endsWith(name));
        if (!requestedAsset) {
          response.writeHead(404).end();
          return;
        }
        const bytes = await fs.readFile(path.join(staticAssetsDir, requestedAsset));
        response.writeHead(200, {
          "content-type": "image/png",
          "content-length": String(bytes.byteLength),
        });
        response.end(bytes);
      });
      await new Promise<void>((resolve, reject) => {
        imageOriginServer!.once("error", reject);
        imageOriginServer!.listen(0, "127.0.0.1", resolve);
      });
      const imageOriginAddress = imageOriginServer.address() as AddressInfo;
      const imageOrigin = `http://127.0.0.1:${imageOriginAddress.port}`;

      const entryPath = path.join(
        root,
        ".vercel",
        "output",
        "functions",
        "__nitro.func",
        "index.mjs",
      );
      const serverModule = await import(`${pathToFileURL(entryPath).href}?t=${Date.now()}`);
      const redirectResponse = await serverModule.default.fetch(
        new Request("https://example.test/legacy?campaign=launch"),
      );
      expect(redirectResponse.status).toBe(308);
      expect(redirectResponse.headers.get("location")).toBe("/dashboard?campaign=launch");

      (globalThis as any).__farmMiddlewareEvents = [];
      const response = await serverModule.default.fetch(
        new Request("https://example.test/dashboard/settings"),
      );
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(response.headers.get("x-farm-middleware")).toBe("yes");
      // Config middleware from a layer runs in the built app as it does in dev.
      expect(response.headers.get("x-layer-middleware")).toBe("yes");
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      // Agent JSON-LD from the resolved agent config is baked into the document head.
      expect(html).toContain('<script type="application/ld+json">');
      const jsonLd = html.match(/application\/ld\+json">(.*?)<\/script>/s)?.[1] ?? "";
      expect(JSON.parse(jsonLd)).toMatchObject({
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: "Farm production fixture",
        url: "https://example.test",
      });
      expect(html).toContain(
        "production middleware: dashboard / settings / dashboard-file / /dashboard/settings",
      );
      expect(html).toContain("server context: dashboard-user / /dashboard/settings");
      expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest">');
      expect(html).not.toContain("never-serialize-this-session-secret");
      const hydrationProps = readInlineFarmProps(html);
      expect(hydrationProps).toMatchObject({
        path: "/dashboard/settings",
        middleware: {
          data: {
            "config.area": "dashboard",
            "config.path": "settings",
            "file.area": "dashboard-file",
          },
        },
      });
      const hydratedMiddleware = new Map(Object.entries(hydrationProps.middleware.data));
      expect(hydratedMiddleware.get("config.area")).toBe("dashboard");
      expect(hydratedMiddleware.get("config.path")).toBe("settings");
      expect(hydratedMiddleware.get("file.area")).toBe("dashboard-file");
      const productImageTag = html.match(/<img[^>]*data-product-image=""[^>]*>/)?.[0];
      expect(productImageTag).toContain('alt="Optimized product"');
      expect(productImageTag).toContain('width="2"');
      expect(productImageTag).toContain('height="1"');
      expect(productImageTag).toContain("background-image:url(&quot;data:image/webp;base64");
      const optimizedImageHref = productImageTag
        ?.match(/src="([^"]+)"/)?.[1]
        .replaceAll("&amp;", "&");
      expect(optimizedImageHref).toContain("/media/image?");
      expect(optimizedImageHref).toContain("q=60");
      const referencedAsset = (
        new URL(optimizedImageHref!, "https://farm.test").searchParams.get("url") ?? ""
      ).replace(/^\/assets\//, "");
      expect(productAssetNames).toContain(referencedAsset);
      const dashboardImageHref = html.match(
        /property="og:image" content="(\/dashboard\/opengraph-image\?v=[a-f0-9]{16})"/,
      )?.[1];
      expect(dashboardImageHref).toBeTruthy();
      expect(html).toContain('<meta property="og:image:width" content="2">');
      expect(html).toContain('<meta property="og:image:height" content="1">');
      expect(html).toContain('<meta property="og:image:alt" content="Dashboard preview">');
      // The guard layer's config middleware, the project's config middleware,
      // then the dashboard file middleware.
      expect((globalThis as any).__farmMiddlewareEvents.map((event: any) => event.type)).toEqual([
        "middleware.start",
        "middleware.complete",
        "middleware.start",
        "middleware.complete",
        "middleware.start",
        "middleware.complete",
      ]);

      const staticImageResponse = await serverModule.default.fetch(
        new Request(`https://example.test${dashboardImageHref}`),
      );
      expect(staticImageResponse.status).toBe(200);
      expect(staticImageResponse.headers.get("content-type")).toBe("image/png");
      // dashboard/middleware.ts let this request through, so no shared cache keeps the image.
      expect(staticImageResponse.headers.get("cache-control")).toBe("private, no-store");
      expect(staticImageResponse.headers.get("x-content-type-options")).toBe("nosniff");
      const staticImageEtag = staticImageResponse.headers.get("etag");
      expect(staticImageEtag).toMatch(/^"[a-f0-9]{16}"$/);
      expect((await staticImageResponse.arrayBuffer()).byteLength).toBeGreaterThan(0);

      const staticImageHeadResponse = await serverModule.default.fetch(
        new Request(`https://example.test${dashboardImageHref}`, {
          method: "HEAD",
        }),
      );
      expect(staticImageHeadResponse.status).toBe(200);
      expect((await staticImageHeadResponse.arrayBuffer()).byteLength).toBe(0);

      const staticImageCachedResponse = await serverModule.default.fetch(
        new Request(`https://example.test${dashboardImageHref}`, {
          headers: { "if-none-match": staticImageEtag! },
        }),
      );
      expect(staticImageCachedResponse.status).toBe(304);

      const optimizedImageResponse = await serverModule.default.fetch(
        new Request(`${imageOrigin}${optimizedImageHref}`, {
          headers: { accept: "image/webp" },
        }),
      );
      expect(optimizedImageResponse.status).toBe(200);
      expect(optimizedImageResponse.headers.get("content-type")).toBe("image/webp");
      expect(optimizedImageResponse.headers.get("vary")).toBe("Accept");
      expect((await optimizedImageResponse.arrayBuffer()).byteLength).toBeGreaterThan(0);

      const sitemapResponse = await serverModule.default.fetch(
        new Request("https://example.test/sitemap.xml?campaign=spring%26summer"),
      );
      expect(sitemapResponse.status).toBe(200);
      expect(sitemapResponse.headers.get("content-type")).toBe("application/xml; charset=utf-8");
      expect(sitemapResponse.headers.get("cache-control")).toBe(
        "public, s-maxage=600, stale-while-revalidate=300",
      );
      const sitemapXml = await sitemapResponse.text();
      expect(sitemapXml).toContain("<loc>https://example.test/?campaign=spring&amp;summer</loc>");
      expect(sitemapXml).toContain("<lastmod>2026-08-16T12:00:00.000Z</lastmod>");

      // agent.llmsTxt with no root llms.ts: the generated index of static pages.
      const llmsResponse = await serverModule.default.fetch(
        new Request("https://example.test/llms.txt"),
      );
      expect(llmsResponse.status).toBe(200);
      expect(llmsResponse.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      const llmsText = await llmsResponse.text();
      expect(
        llmsText.startsWith(
          "# Farm production fixture\n\n> Pages served by the production fixture.\n\n## Pages\n\n",
        ),
      ).toBe(true);
      expect(llmsText).toContain("- [Context ppr](https://example.test/context-ppr.md)\n");
      expect(llmsText).toContain("- [Public notes](https://example.test/public-notes.md)\n");
      expect(llmsText).not.toContain("rewrite-target");
      expect(llmsText).not.toContain("[id]");
      // dashboard/middleware.ts guards every /dashboard page, so none is listed (#2285).
      expect(llmsText).not.toContain("/dashboard");

      // llms-full.txt inlines each listed page's .md mirror, read through the same server.
      const llmsFullResponse = await serverModule.default.fetch(
        new Request("https://example.test/llms-full.txt"),
      );
      expect(llmsFullResponse.status).toBe(200);
      expect(llmsFullResponse.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      const llmsFull = await llmsFullResponse.text();
      expect(
        llmsFull.startsWith(
          "# Farm production fixture\n\n> Pages served by the production fixture.\n\n## ",
        ),
      ).toBe(true);
      // A Markdown page contributes its source; a React page its rendered mirror.
      expect(llmsFull).toContain(
        "## Public notes\n\nURL: https://example.test/public-notes.md\n\n# Public notes\n\npublic-notes-source\n",
      );
      expect(llmsFull).toContain(
        "## Context ppr\n\nURL: https://example.test/context-ppr.md\n\n# Farm.js App\n\nSource: /context-ppr\n\nconfigured context PPR route",
      );
      // Concurrent requests share one render, and HEAD reads no pages.
      const concurrent = await Promise.all(
        [0, 1, 2].map(() =>
          serverModule.default.fetch(new Request("https://example.test/llms-full.txt")),
        ),
      );
      for (const response of concurrent) expect(await response.text()).toBe(llmsFull);
      const llmsFullHead = await serverModule.default.fetch(
        new Request("https://example.test/llms-full.txt", { method: "HEAD" }),
      );
      expect(llmsFullHead.status).toBe(200);
      expect(await llmsFullHead.text()).toBe("");
      expect(
        await (
          await serverModule.default.fetch(new Request("https://example.test/llms-full.txt"))
        ).text(),
      ).toBe(llmsFull);
      // Guarded /dashboard pages have no block, and their bodies are never read into a
      // file anyone can fetch.
      expect(llmsFull).not.toContain("/dashboard");
      expect(llmsFull).not.toContain("dashboard-private-notes-source");
      expect(llmsFull).not.toContain("members-only-source");
      expect(llmsFull).not.toContain("rewrite-target");

      // A nested llms-full.ts that returns a string is served exactly as written.
      const notesFullResponse = await serverModule.default.fetch(
        new Request("https://example.test/public-notes/llms-full.txt"),
      );
      expect(notesFullResponse.status).toBe(200);
      expect(await notesFullResponse.text()).toBe(
        "# Fixture notes, in full\n\npublic-notes-source\n",
      );

      // A nested llms.ts receives the same pages and defaults and wins under its segment.
      const notesLlmsResponse = await serverModule.default.fetch(
        new Request("https://example.test/public-notes/llms.txt"),
      );
      expect(notesLlmsResponse.status).toBe(200);
      expect(await notesLlmsResponse.text()).toBe(
        [
          "# Fixture notes",
          "",
          "> Pages served by the production fixture.",
          "",
          "## Notes",
          "",
          "- [Public notes](https://example.test/public-notes.md)",
          "",
          "## Optional",
          "",
          "- [Status](https://status.example.test)",
          "",
        ].join("\n"),
      );

      const userSitemapResponse = await serverModule.default.fetch(
        new Request("https://example.test/users/42/sitemap.xml"),
      );
      expect(userSitemapResponse.status).toBe(200);
      const userSitemapXml = await userSitemapResponse.text();
      expect(userSitemapXml).toContain("<loc>https://example.test/users/42/profile</loc>");
      expect(userSitemapXml).toContain("<priority>0.42</priority>");

      const robotsResponse = await serverModule.default.fetch(
        new Request("https://example.test/robots.txt"),
      );
      expect(robotsResponse.status).toBe(200);
      expect(robotsResponse.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      const robotsText = await robotsResponse.text();
      expect(robotsText).toContain("Sitemap: https://example.test/sitemap.xml");
      // The app's robots.ts wins over agent.crawlers.
      expect(robotsText).toContain("Disallow: /private/");
      expect(robotsText).not.toContain("GPTBot");

      // Agents that request Markdown for a missing page get a Markdown 404 body.
      const markdownExtension404 = await serverModule.default.fetch(
        new Request("https://example.test/does-not-exist.md"),
      );
      expect(markdownExtension404.status).toBe(404);
      expect(markdownExtension404.headers.get("content-type")).toContain("text/markdown");
      const markdown404Body = await markdownExtension404.text();
      expect(markdown404Body).toContain("# Page not found");
      expect(markdown404Body.length).toBeGreaterThan(20);
      expect(markdown404Body).not.toContain("<html");

      const markdownAccept404 = await serverModule.default.fetch(
        new Request("https://example.test/also-missing", {
          headers: { accept: "text/markdown" },
        }),
      );
      expect(markdownAccept404.status).toBe(404);
      expect(markdownAccept404.headers.get("content-type")).toContain("text/markdown");

      // A normal browser 404 stays HTML.
      const html404 = await serverModule.default.fetch(
        new Request("https://example.test/also-missing", {
          headers: { accept: "text/html,*/*;q=0.8" },
        }),
      );
      expect(html404.status).toBe(404);
      expect(html404.headers.get("content-type")).toContain("text/html");

      const manifestResponse = await serverModule.default.fetch(
        new Request("https://example.test/manifest.webmanifest"),
      );
      expect(manifestResponse.status).toBe(200);
      expect(manifestResponse.headers.get("content-type")).toBe(
        "application/manifest+json; charset=utf-8",
      );
      await expect(manifestResponse.json()).resolves.toMatchObject({
        name: "Farm production fixture",
        display: "standalone",
      });

      const manifestHeadResponse = await serverModule.default.fetch(
        new Request("https://example.test/manifest.webmanifest", { method: "HEAD" }),
      );
      expect(manifestHeadResponse.status).toBe(200);
      expect(await manifestHeadResponse.text()).toBe("");

      const metadataPostResponse = await serverModule.default.fetch(
        new Request("https://example.test/robots.txt", { method: "POST" }),
      );
      expect(metadataPostResponse.status).toBe(405);
      expect(metadataPostResponse.headers.get("allow")).toBe("GET, HEAD");

      (globalThis as any).__farmMiddlewareEvents = [];
      const configResponse = await serverModule.default.fetch(
        new Request("https://example.test/dashboard/config-response"),
      );
      expect(configResponse.status).toBe(302);
      expect(configResponse.headers.get("location")).toBe("https://example.test/sign-in");
      expect((globalThis as any).__farmMiddlewareEvents.map((event: any) => event.type)).toEqual([
        "middleware.start",
        "middleware.shortCircuit",
      ]);
      expect((globalThis as any).__farmMiddlewareEvents[1]).toMatchObject({
        route: "/",
        status: 302,
      });

      (globalThis as any).__farmMiddlewareEvents = [];
      const fileResponse = await serverModule.default.fetch(
        new Request("https://example.test/dashboard/file-response"),
      );
      expect(fileResponse.status).toBe(418);
      expect(fileResponse.headers.get("x-file-response")).toBe("yes");
      expect(fileResponse.headers.get("x-farm-middleware")).toBe("yes");
      await expect(fileResponse.text()).resolves.toBe("blocked by file middleware");
      expect((globalThis as any).__farmMiddlewareEvents.map((event: any) => event.type)).toEqual([
        "middleware.start",
        "middleware.complete",
        "middleware.start",
        "middleware.shortCircuit",
      ]);
      expect((globalThis as any).__farmMiddlewareEvents[3]).toMatchObject({
        route: "/dashboard",
        status: 418,
      });

      (globalThis as any).__farmMiddlewareEvents = [];
      const userResponse = await serverModule.default.fetch(
        new Request("https://example.test/users/42/settings"),
      );
      const userHtml = await userResponse.text();
      expect(userResponse.status).toBe(200);
      expect(userHtml).toContain("user settings: 42 / 42 / 42");
      expect(userHtml).toContain('<meta property="og:image" content="/users/42/opengraph-image">');
      expect(userHtml).toContain('<meta property="og:image:alt" content="User preview">');
      expect((globalThis as any).__farmMiddlewareEvents[0]).toMatchObject({
        route: "/users/[id]",
        pathname: "/users/42/settings",
      });

      const dynamicImageResponse = await serverModule.default.fetch(
        new Request("https://example.test/users/42/opengraph-image"),
      );
      expect(dynamicImageResponse.status).toBe(200);
      expect(dynamicImageResponse.headers.get("content-type")).toBe("image/png");
      // users/[id]/middleware.ts matched, so the image's s-maxage gives way to a private policy.
      expect(dynamicImageResponse.headers.get("cache-control")).toBe("private, no-store");
      const dynamicImageBytes = Buffer.from(await dynamicImageResponse.arrayBuffer());
      expect(dynamicImageBytes.subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
      expect(dynamicImageBytes.readUInt32BE(16)).toBe(1200);
      expect(dynamicImageBytes.readUInt32BE(20)).toBe(630);

      const programmaticResponse = await serverModule.default.fetch(
        new Request("https://example.test/programmatic/42"),
      );
      expect(programmaticResponse.status).toBe(200);
      const programmaticHtml = await programmaticResponse.text();
      expect(programmaticHtml).toContain("production programmatic route: 42");
      expect(programmaticHtml).toMatch(
        /property="og:image" content="\/opengraph-image\?v=[a-f0-9]{16}"/,
      );

      const tenantAResponse = await serverModule.default.fetch(
        new Request("https://example.test/context/42", {
          headers: {
            "x-farm-tenant": "tenant-a",
            "x-request-id": "request-a",
          },
        }),
      );
      expect(tenantAResponse.status).toBe(200);
      expect(tenantAResponse.headers.get("cache-control")).toBe("private, no-store");
      await expect(tenantAResponse.text()).resolves.toContain(
        "production route context: tenant-a / 42 / request-a / private",
      );

      const tenantBResponse = await serverModule.default.fetch(
        new Request("https://example.test/context/42", {
          headers: {
            "x-farm-tenant": "tenant-b",
            "x-request-id": "request-b",
          },
        }),
      );
      expect(tenantBResponse.status).toBe(200);
      expect(tenantBResponse.headers.get("cache-control")).toBe("private, no-store");
      const tenantBHtml = await tenantBResponse.text();
      expect(tenantBHtml).toContain(
        "production route context: tenant-b / 42 / request-b / private",
      );
      expect(tenantBHtml).not.toContain("tenant-a");

      for (const tenant of ["tenant-a", "tenant-b"]) {
        const pprResponse = await serverModule.default.fetch(
          new Request("https://example.test/context-ppr", {
            headers: { "x-farm-tenant": tenant },
          }),
        );
        expect(pprResponse.status).toBe(200);
        expect(pprResponse.headers.get("cache-control")).toBe("private, no-store");
        expect(pprResponse.headers.get("x-farm-ppr")).toBe("bypass");
        await expect(pprResponse.text()).resolves.toContain("configured context PPR route");
      }

      // The pattern page router drops empty segments, so a repeated slash
      // still renders this dynamic page and must pass the same config matcher.
      // The runtime keeps a leading `//` in the pathname rather than reading
      // it as a host.
      for (const spelling of [
        "/dashboard/projects/7",
        "//dashboard/projects/7",
        "/dashboard//projects/7",
      ]) {
        const projectResponse = await serverModule.default.fetch(
          new Request(`https://example.test${spelling}`),
        );
        expect({
          spelling,
          status: projectResponse.status,
          body: (await projectResponse.text()).includes("project: 7 / dashboard"),
        }).toEqual({ spelling, status: 200, body: true });
      }

      // Raw markdown-source routes serve page content, so app middleware must
      // run first: a guard on the route blocks the .md representation too.
      const guardedMarkdownResponse = await serverModule.default.fetch(
        new Request("https://example.test/dashboard/private-notes.md"),
      );
      expect(guardedMarkdownResponse.status).toBe(401);
      expect(guardedMarkdownResponse.headers.get("x-file-response")).toBe("markdown-guard");
      const guardedMarkdownBody = await guardedMarkdownResponse.text();
      expect(guardedMarkdownBody).not.toContain("dashboard-private-notes-source");

      // A pass-through middleware match still serves the source and carries
      // the middleware's response headers.
      const allowedMarkdownResponse = await serverModule.default.fetch(
        new Request("https://example.test/dashboard/notes.md"),
      );
      expect(allowedMarkdownResponse.status).toBe(200);
      expect(allowedMarkdownResponse.headers.get("content-type")).toContain("text/markdown");
      expect(allowedMarkdownResponse.headers.get("x-farm-middleware")).toBe("yes");
      await expect(allowedMarkdownResponse.text()).resolves.toContain("dashboard-notes-source");

      // A guard matching /members does not match /members.md. The source is
      // only served when an anonymous visitor may open the page, so a guarded
      // page has no .md version, with or without a session.
      for (const headers of [{}, { cookie: "member=1" }] as Record<string, string>[]) {
        const membersMarkdown = await serverModule.default.fetch(
          new Request("https://example.test/members.md", { headers }),
        );
        expect(membersMarkdown.status).toBe(404);
        expect(membersMarkdown.headers.get("cache-control")).toBe("private, no-store");
        expect(await membersMarkdown.text()).not.toContain("members-only-source");
      }
      const membersNegotiated = await serverModule.default.fetch(
        new Request("https://example.test/members", { headers: { accept: "text/markdown" } }),
      );
      expect(membersNegotiated.status).toBe(401);
      expect(await membersNegotiated.text()).not.toContain("members-only-source");
      // The page itself still renders for a member.
      const membersPage = await serverModule.default.fetch(
        new Request("https://example.test/members", { headers: { cookie: "member=1" } }),
      );
      expect(membersPage.status).toBe(200);
      await expect(membersPage.text()).resolves.toContain("members-only-source");

      // Routes outside every matcher keep serving their markdown source.
      const publicMarkdownResponse = await serverModule.default.fetch(
        new Request("https://example.test/public-notes.md"),
      );
      expect(publicMarkdownResponse.status).toBe(200);
      await expect(publicMarkdownResponse.text()).resolves.toContain("public-notes-source");
      // A public page's source is the same for a signed-in caller.
      const signedInPublicMarkdown = await serverModule.default.fetch(
        new Request("https://example.test/public-notes.md", { headers: { cookie: "member=1" } }),
      );
      expect(signedInPublicMarkdown.status).toBe(200);
      await expect(signedInPublicMarkdown.text()).resolves.toContain("public-notes-source");

      // A guard trusting a custom header sees the anonymous check without it, so a key
      // holder cannot put the page's source under a public cache.
      const keyed = { "x-api-key": "partner-key" };
      const partnersMarkdown = await serverModule.default.fetch(
        new Request("https://example.test/partners.md", { headers: keyed }),
      );
      expect(partnersMarkdown.status).toBe(404);
      expect(partnersMarkdown.headers.get("cache-control")).toBe("private, no-store");
      expect(await partnersMarkdown.text()).not.toContain("partners-only-source");
      const partnersNegotiated = await serverModule.default.fetch(
        new Request("https://example.test/partners", {
          headers: { ...keyed, accept: "text/markdown" },
        }),
      );
      // The key holder may read the page; whatever represents it stays out of shared caches.
      expect(partnersNegotiated.headers.get("cache-control") ?? "").not.toContain("public");
      await partnersNegotiated.body?.cancel();
      // An IP allowlist sees the anonymous check from an outside address, so an allowed
      // caller cannot put the page's source under a public cache either. On Vercel the
      // adapter's client address is X-Real-IP too, so the check must not reuse it.
      for (const headers of [
        { "x-real-ip": "10.0.0.5" },
        { "x-forwarded-for": "10.0.0.5", "x-real-ip": "10.0.0.5" },
      ]) {
        const officeMarkdown = await serverModule.default.fetch(
          new Request("https://example.test/office.md", { headers }),
        );
        expect(officeMarkdown.status).toBe(404);
        expect(officeMarkdown.headers.get("cache-control")).toBe("private, no-store");
        expect(await officeMarkdown.text()).not.toContain("office-only-source");
        const officeNegotiated = await serverModule.default.fetch(
          new Request("https://example.test/office", {
            headers: { ...headers, accept: "text/markdown" },
          }),
        );
        expect(officeNegotiated.headers.get("cache-control") ?? "").not.toContain("public");
        await officeNegotiated.body?.cancel();
      }
      const officeHtml = await serverModule.default.fetch(
        new Request("https://example.test/office", { headers: { "x-real-ip": "10.0.0.5" } }),
      );
      expect(officeHtml.status).toBe(200);
      await officeHtml.body?.cancel();
      const officeIpPublicMarkdown = await serverModule.default.fetch(
        new Request("https://example.test/public-notes.md", {
          headers: { "x-real-ip": "10.0.0.5" },
        }),
      );
      expect(officeIpPublicMarkdown.status).toBe(200);
      expect(officeIpPublicMarkdown.headers.get("cache-control")).toContain("public");
      await officeIpPublicMarkdown.body?.cancel();
      const keyedPublicMarkdown = await serverModule.default.fetch(
        new Request("https://example.test/public-notes.md", { headers: keyed }),
      );
      expect(keyedPublicMarkdown.status).toBe(200);
      expect(keyedPublicMarkdown.headers.get("cache-control")).toContain("public");
      await expect(keyedPublicMarkdown.text()).resolves.toContain("public-notes-source");

      const generatedMetadataResponse = await serverModule.default.fetch(
        new Request("https://example.test/metadata/42?variant=featured"),
      );
      const generatedMetadataHtml = await generatedMetadataResponse.text();
      expect(generatedMetadataResponse.status).toBe(200);
      expect(generatedMetadataHtml).toContain("<title>Product 42 featured</title>");
      expect(generatedMetadataHtml).toContain(
        '<meta name="description" content="Layout metadata for 42">',
      );
      expect(generatedMetadataHtml).toContain('<meta property="og:title" content="Product 42">');
      expect(generatedMetadataHtml).toContain(
        '<meta property="og:description" content="Layout Open Graph metadata for 42">',
      );
      expect(generatedMetadataHtml).toContain(
        '<meta property="og:site_name" content="Farm catalog">',
      );
      expect(generatedMetadataHtml).toContain('<meta property="og:type" content="article">');

      const explicitResponse = await serverModule.default.fetch(
        new Request("https://example.test/dashboard/explicit"),
      );
      const explicitHtml = await explicitResponse.text();
      expect(explicitResponse.status).toBe(200);
      expect(explicitHtml).toContain(
        '<meta property="og:image" content="https://cdn.example.test/explicit.png">',
      );
      expect(explicitHtml).not.toMatch(/\/dashboard\/opengraph-image\?v=/);

      const programmaticApiResponse = await serverModule.default.fetch(
        new Request("https://example.test/api/programmatic/42"),
      );
      expect(programmaticApiResponse.status).toBe(200);
      await expect(programmaticApiResponse.json()).resolves.toEqual({
        id: "42",
      });

      const rewriteResponse = await serverModule.default.fetch(
        new Request("https://example.test/rewrite-alias"),
      );
      expect(rewriteResponse.status).toBe(200);
      await expect(rewriteResponse.text()).resolves.toContain("current request: /rewrite-target");
    } finally {
      if (imageOriginServer) {
        await new Promise<void>((resolve, reject) => {
          imageOriginServer!.close((error) => (error ? reject(error) : resolve()));
        });
      }
      delete (globalThis as any).__farmMiddlewareEvents;
      await cleanupMiddlewareProductionFixture(root);
    }
  }, 120_000);
});
