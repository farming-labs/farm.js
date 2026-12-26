// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  buildFarmVercelRoutes,
  createFarmVercelActionRoutes,
  createFarmVercelBrotliRoutes,
  createFarmVercelMarkdownRoutes,
  FARM_VERCEL_MARKDOWN_ACCEPT_PATTERN,
  FARM_VERCEL_ROUTE_LIMIT,
  createFarmVercelImmutableAssetRoute,
  FARM_IMMUTABLE_ASSET_CACHE_CONTROL,
  type FarmVercelImmutableAssetRoute,
  type FarmVercelRoute,
  isFarmVercelImmutableAssetPath,
} from "../nitro/vercel-assets";

// The shape Nitro's Vercel builder writes to config.json (generateBuildConfig):
// redirect + header routes from routeRules, then a blanket immutable
// public-asset route, then the filesystem handler, then ISR routes, then the
// preset's own catch-all to /__fallback.
function nitroPresetRoutes(): FarmVercelRoute[] {
  return [
    { src: "/legacy/(.*)", status: 301, headers: { Location: "/new/$1" } },
    { src: "/secure/(.*)", headers: { "X-Frame-Options": "DENY" } },
    {
      src: "/(.*)",
      headers: { "cache-control": "public,max-age=31536000,immutable" },
      continue: true,
    },
    { handle: "filesystem" },
    { src: "(?<url>/blog/.*)", dest: "/blog-isr?url=$url" },
    { src: "/(.*)", dest: "/__fallback" },
  ];
}

describe("Vercel immutable Farm assets", () => {
  it("matches content-hashed JavaScript, CSS, font, and image assets", () => {
    expect(isFarmVercelImmutableAssetPath("/chunks/router-hab12cd90.js")).toBe(true);
    expect(isFarmVercelImmutableAssetPath("/assets/theme-ha1b2c3d4.css")).toBe(true);
    expect(isFarmVercelImmutableAssetPath("/assets/fonts/Geist-h5f687a5dd4c8.woff2")).toBe(true);
    expect(isFarmVercelImmutableAssetPath("/assets/github-h0123456789abcdef.svg")).toBe(true);
    expect(isFarmVercelImmutableAssetPath("/chunks/vendor-hab12cd90.wasm")).toBe(true);
    expect(isFarmVercelImmutableAssetPath("/assets/app-ha1b2c3d4.js.map")).toBe(true);
  });

  it("does not give immutable caching to stable or unhashed URLs", () => {
    expect(isFarmVercelImmutableAssetPath("/farm-client.js")).toBe(false);
    expect(isFarmVercelImmutableAssetPath("/farm-client.css")).toBe(false);
    // The content-hashed stylesheet copy lives under assets/ precisely so the
    // existing -h fingerprint rule grants it immutable caching.
    expect(isFarmVercelImmutableAssetPath("/assets/farm-client-h1a2b3c4d.css")).toBe(true);
    // The fingerprinted entry sits at the root — its relative chunk imports
    // pin it there — and only the farm-client name qualifies at that level.
    expect(isFarmVercelImmutableAssetPath("/farm-client-h1a2b3c4d.js")).toBe(true);
    // Islands mode's boot entry and the mobile client entry sit beside it.
    expect(isFarmVercelImmutableAssetPath("/farm-client-boot-h1a2b3c4d.js")).toBe(true);
    expect(isFarmVercelImmutableAssetPath("/farm-mobile-client-h1a2b3c4d.js")).toBe(true);
    expect(isFarmVercelImmutableAssetPath("/other-h1a2b3c4d.js")).toBe(false);
    expect(isFarmVercelImmutableAssetPath("/assets/logo.svg")).toBe(false);
    expect(isFarmVercelImmutableAssetPath("/assets/icon-v2.svg")).toBe(false);
    expect(isFarmVercelImmutableAssetPath("/assets/readme-how-to-build.js")).toBe(false);
    expect(isFarmVercelImmutableAssetPath("/assets/archive-202608010001.js")).toBe(false);
    expect(isFarmVercelImmutableAssetPath("/assets/component-abcdefgh.js")).toBe(false);
    expect(isFarmVercelImmutableAssetPath("/assets/shell-a1b2c3d4.html")).toBe(false);
    expect(isFarmVercelImmutableAssetPath("/assets/shell-a1b2c3d4.HTM")).toBe(false);
    expect(isFarmVercelImmutableAssetPath("/index.html")).toBe(false);
  });

  it("matches root asset paths even when a base path is configured", () => {
    // Hashed client assets are emitted and served at the root regardless of
    // basePath (the client build sets no Vite `base` and Nitro mounts the
    // client output at "/"), so a basePath-scoped route would never match the
    // URLs browsers actually request. The cast emulates the old call site
    // that passed config.basePath.
    const createRoute = createFarmVercelImmutableAssetRoute as (
      basePath?: string,
    ) => FarmVercelImmutableAssetRoute;
    const matcher = new RegExp(createRoute("/farm").src);

    expect(matcher.test("/assets/logo-ha1b2c3d4.webp")).toBe(true);
    expect(matcher.test("/farm-client-h1a2b3c4d.js")).toBe(true);
    expect(matcher.test("/chunks/router-hab12cd90.js")).toBe(true);
    expect(matcher.test("/farm/assets/logo-ha1b2c3d4.webp")).toBe(false);
  });

  it("emits a continuing header route for the Build Output API", () => {
    const route = createFarmVercelImmutableAssetRoute();
    const matcher = new RegExp(route.src);

    expect(route.headers).toEqual({
      "Cache-Control": FARM_IMMUTABLE_ASSET_CACHE_CONTROL,
    });
    expect(route.continue).toBe(true);
    expect(route.caseSensitive).toBe(true);
    expect(matcher.test("/assets/module-hab12cd90.wasm")).toBe(true);
    expect(matcher.test("/assets/shell-a1b2c3d4.html")).toBe(false);
  });
});

describe("buildFarmVercelRoutes", () => {
  it("keeps Nitro's Skew Protection cookie route ahead of routes that end routing", () => {
    const skewCookie = {
      src: "/.*",
      has: [{ type: "header" as const, key: "Sec-Fetch-Dest", value: "document" }],
      headers: { "Set-Cookie": "__vdpl=dpl_A; Path=/; SameSite=Lax; Secure; HttpOnly" },
      continue: true,
    };
    // Nitro emits routeRules routes (here, a prerendered page's cache route) before the cookie.
    const pageCache = { src: "/about", headers: { "cache-control": "public, max-age=60" } };
    const markdown = { src: "^/about$", dest: "/__nitro" };
    const custom = { src: "/some-path", headers: { "x-extra": "1" }, continue: true };
    const routes = buildFarmVercelRoutes({
      presetRoutes: [pageCache, custom, skewCookie, ...nitroPresetRoutes()],
      runtimeRoutes: [],
      markdownRoutes: [markdown],
    });
    expect(routes.slice(0, 4)).toEqual([skewCookie, markdown, pageCache, custom]);
    expect(routes.filter((route) => route.headers?.["Set-Cookie"])).toHaveLength(1);
    expect(routes).not.toContainEqual(nitroPresetRoutes()[2]);
  });

  it("preserves the preset redirect and header routes", () => {
    const routes = buildFarmVercelRoutes({
      presetRoutes: nitroPresetRoutes(),
      runtimeRoutes: [],
    });

    expect(routes).toContainEqual({
      src: "/legacy/(.*)",
      status: 301,
      headers: { Location: "/new/$1" },
    });
    expect(routes).toContainEqual({
      src: "/secure/(.*)",
      headers: { "X-Frame-Options": "DENY" },
    });
    // The redirect/header routes must precede the filesystem handler, matching
    // Vercel's source-route phase ordering.
    const filesystemIndex = routes.findIndex((route) => route.handle === "filesystem");
    const headerIndex = routes.findIndex((route) => route.src === "/secure/(.*)");
    expect(headerIndex).toBeGreaterThanOrEqual(0);
    expect(headerIndex).toBeLessThan(filesystemIndex);
  });

  it("replaces the preset blanket immutable asset route with Farm's precise one", () => {
    const routes = buildFarmVercelRoutes({
      presetRoutes: nitroPresetRoutes(),
      runtimeRoutes: [],
    });

    // The preset's over-broad `continue` public-asset route is dropped...
    expect(
      routes.some(
        (route) => route.continue === true && route.headers?.["cache-control"] !== undefined,
      ),
    ).toBe(false);
    // ...in favor of Farm's fingerprint-scoped immutable route.
    expect(routes).toContainEqual(createFarmVercelImmutableAssetRoute());
  });

  it("routes runtime and catch-all traffic to the __nitro function", () => {
    const runtimeRoutes: FarmVercelRoute[] = [
      { src: "/reports/(.*)", dest: "/__nitro", headers: { "x-farm-route": "reports" } },
    ];
    const routes = buildFarmVercelRoutes({
      presetRoutes: nitroPresetRoutes(),
      runtimeRoutes,
    });

    // Runtime routes come after the filesystem handler and before the catch-all.
    const filesystemIndex = routes.findIndex((route) => route.handle === "filesystem");
    const runtimeIndex = routes.findIndex((route) => route.src === "/reports/(.*)");
    expect(runtimeIndex).toBeGreaterThan(filesystemIndex);

    // Same-origin APIs are handled by the catch-all without implicit CORS.
    expect(routes.some((route) => route.headers?.["Access-Control-Allow-Origin"] === "*")).toBe(
      false,
    );

    // The last route is Farm's catch-all to its own function, never the preset's
    // /__fallback target.
    expect(routes[routes.length - 1]).toEqual({ src: "/(.*)", dest: "/__nitro" });
    expect(routes.some((route) => route.dest === "/__fallback")).toBe(false);
  });

  it("ends with the static 404 routes in place of the catch-all", () => {
    const notFoundRoutes: FarmVercelRoute[] = [
      { src: "^(?:/blog/?)$", dest: "/__nitro" },
      { src: "/.*", dest: "/404.html", status: 404 },
    ];
    const routes = buildFarmVercelRoutes({
      presetRoutes: nitroPresetRoutes(),
      runtimeRoutes: [{ src: "/reports/(.*)", dest: "/__nitro" }],
      notFoundRoutes,
    });

    // After static files and per-route functions, so neither ever gets the 404.
    expect(routes.slice(-2)).toEqual(notFoundRoutes);
    expect(routes.findIndex((route) => route.src === "/reports/(.*)")).toBeLessThan(
      routes.length - 2,
    );
    expect(routes.some((route) => route.src === "/(.*)")).toBe(false);
  });

  it("still produces a valid route set when the preset has no filesystem handler", () => {
    const routes = buildFarmVercelRoutes({
      presetRoutes: [{ src: "/only/(.*)", status: 302, headers: { Location: "/elsewhere" } }],
      runtimeRoutes: [],
    });

    // With no filesystem marker, no source routes are preserved (they cannot be
    // safely placed), but Farm's own routes are still emitted.
    expect(routes).toContainEqual(createFarmVercelImmutableAssetRoute());
    expect(routes).toContainEqual({ handle: "filesystem" });
    expect(routes[routes.length - 1]).toEqual({ src: "/(.*)", dest: "/__nitro" });
  });
});

describe("Vercel routes for Markdown requests to prerendered pages", () => {
  const acceptMatches = (route: FarmVercelRoute, accept: string) =>
    new RegExp(`^(?:${route.has![0]!.value})$`).test(accept);

  it("sends requests that name Markdown or plain text to the server", () => {
    const [route] = createFarmVercelMarkdownRoutes(["/", "/docs/a.b", "/docs/a.b"]);
    expect(route!.dest).toBe("/__nitro");
    expect(route!.has).toEqual([
      { type: "header", key: "accept", value: FARM_VERCEL_MARKDOWN_ACCEPT_PATTERN },
    ]);
    for (const pathname of ["/", "/docs/a.b"]) {
      expect(new RegExp(route!.src!).test(pathname), pathname).toBe(true);
    }
    for (const pathname of ["/docs/axb", "/docs/a.b/", "/docs"]) {
      expect(new RegExp(route!.src!).test(pathname), pathname).toBe(false);
    }
    for (const accept of [
      "text/markdown",
      "text/markdown;q=0.9, text/html;q=0.8",
      "application/json, text/plain, */*",
    ]) {
      expect(acceptMatches(route!, accept), accept).toBe(true);
    }
    for (const accept of [
      "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "*/*",
      "application/json",
    ]) {
      expect(acceptMatches(route!, accept), accept).toBe(false);
    }
    expect(createFarmVercelMarkdownRoutes([])).toEqual([]);
  });

  it("sends requests for a page's native views to the server in an app with a mobile block", () => {
    const native = "application/vnd.farm.native+json";
    const [web] = createFarmVercelMarkdownRoutes(["/about"]);
    const [mobile] = createFarmVercelMarkdownRoutes(["/about"], { nativeScreens: true });
    expect(acceptMatches(web!, native)).toBe(false);
    for (const accept of [native, "text/markdown", "text/plain, */*"]) {
      expect(acceptMatches(mobile!, accept), accept).toBe(true);
    }
    for (const accept of ["text/html,*/*;q=0.8", "application/json", "*/*"]) {
      expect(acceptMatches(mobile!, accept), accept).toBe(false);
    }
  });

  it("splits many pages into routes Vercel accepts", () => {
    const pages = Array.from({ length: 400 }, (_, i) => `/docs/a-long-prerendered-page-${i}`);
    const routes = createFarmVercelMarkdownRoutes(pages);
    expect(routes.length).toBeGreaterThan(1);
    for (const route of routes) expect(route.src!.length).toBeLessThanOrEqual(4096);
    for (const page of pages) {
      expect(
        routes.some((route) => new RegExp(route.src!).test(page)),
        page,
      ).toBe(true);
    }
  });

  it("runs ahead of the preset's header routes, which end routing at the static file", () => {
    const [markdown] = createFarmVercelMarkdownRoutes(["/secure/page"]);
    const routes = buildFarmVercelRoutes({
      presetRoutes: nitroPresetRoutes(),
      runtimeRoutes: [],
      markdownRoutes: [markdown!],
    });
    expect(routes.indexOf(markdown!)).toBe(0);
    expect(routes.indexOf(markdown!)).toBeLessThan(
      routes.findIndex((route) => route.src === "/secure/(.*)"),
    );
  });
});

describe("Vercel routes for the server actions of prerendered pages", () => {
  it("send a POST to a page's URL to the server, ahead of the routes that end at its file", () => {
    const [action] = createFarmVercelActionRoutes(["/", "/secure/page", "/secure/page"]);
    expect(action).toEqual({
      src: "^(?:/|/secure/page)$",
      methods: ["POST"],
      dest: "/__nitro",
    });
    const routes = buildFarmVercelRoutes({
      presetRoutes: nitroPresetRoutes(),
      runtimeRoutes: [],
      markdownRoutes: [action!],
    });
    expect(routes.indexOf(action!)).toBeLessThan(
      routes.findIndex((route) => route.src === "/secure/(.*)"),
    );
    expect(createFarmVercelActionRoutes([])).toEqual([]);
  });
});

describe("Vercel header routes of prerendered pages", () => {
  const pageRoute = (src: string, headers: Record<string, string> = {}): FarmVercelRoute => ({
    src,
    headers: {
      "cache-control": "public, max-age=0, must-revalidate",
      Link: `<${src === "/" ? "/index" : src.replace(/\/$/, "")}.md>; rel="alternate"`,
      ...headers,
    },
  });
  const build = (routes: FarmVercelRoute[], prerenderedPages: string[]) =>
    buildFarmVercelRoutes({
      presetRoutes: [...routes, { handle: "filesystem" }],
      prerenderedPages,
      runtimeRoutes: [],
    });
  /** The headers Vercel sends for a page: those of the first route that matches and ends routing. */
  const headersOf = (routes: FarmVercelRoute[], pathname: string) => {
    for (const { src, headers = {}, continue: goesOn } of routes) {
      const match = src && new RegExp(src.replace(/^\^?/, "^").replace(/\$?$/, "$")).exec(pathname);
      if (!match || goesOn) continue;
      return Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [
          name,
          value.replace(/\$([1-9a-zA-Z]+)/g, (_, index) => match[index] ?? ""),
        ]),
      );
    }
  };

  it("fit Vercel's limit on routes, with the headers each page had", () => {
    const pages = ["/", ...Array.from({ length: 3000 }, (_, i) => `/docs/v1.${i % 7}/page-${i}`)];
    const routes = build(
      pages.map((page) => pageRoute(page)),
      pages,
    );
    expect(routes.length).toBeLessThan(FARM_VERCEL_ROUTE_LIMIT / 10);
    for (const { src } of routes) expect(src?.length ?? 0).toBeLessThanOrEqual(4096);
    for (const page of pages) expect(headersOf(routes, page)).toEqual(pageRoute(page).headers);
    expect(headersOf(routes, "/docs/v1x0/page-0")).not.toHaveProperty("Link");
  });

  it("keep the trailing slash out of a page's Markdown URL", () => {
    const pages = ["/about/", "/blog/", "/docs/a/"];
    const routes = build(
      pages.map((page) => pageRoute(page)),
      pages,
    );
    for (const page of pages) expect(headersOf(routes, page)).toEqual(pageRoute(page).headers);
  });

  it("stay apart when they differ, or when another rule stands between them", () => {
    const between = { src: "/blog/(.*)", headers: { "x-section": "blog" } };
    const source = [
      pageRoute("/blog/a"),
      pageRoute("/blog/b", { "content-security-policy": "script-src 'sha256-b'" }),
      between,
      pageRoute("/blog/c"),
      pageRoute("/price", { "x-price": "$1" }),
      pageRoute("/about"),
      { ...pageRoute("/kept"), continue: true },
    ];
    const pages = ["/blog/a", "/blog/b", "/blog/c", "/price", "/about", "/kept"];
    expect(build(source, pages).slice(0, source.length)).toEqual(source);
  });
});

describe("Vercel routes for brotli copies of static files", () => {
  const brotliAccept = { type: "header", key: "accept-encoding", value: ".*br.*" };

  it("sends a browser that accepts brotli each listed file's copy, with its type", () => {
    const routes = createFarmVercelBrotliRoutes([
      "/chunks/page-h0123abcd.js",
      "/chunks/worker-h0123abcd.mjs",
      "/assets/farm-client-h0123abcd.css",
    ]);
    expect(routes).toHaveLength(2);
    const [scripts, styles] = routes;
    expect(scripts).toMatchObject({
      has: [brotliAccept],
      dest: "$1.br",
      headers: {
        "Content-Encoding": "br",
        "Content-Type": "application/javascript; charset=utf-8",
        Vary: "Accept-Encoding",
      },
    });
    expect(styles!.headers!["Content-Type"]).toBe("text/css; charset=utf-8");
    // The capture is the whole path, which `dest` appends `.br` to.
    expect(new RegExp(scripts!.src!).exec("/chunks/page-h0123abcd.js")?.[1]).toBe(
      "/chunks/page-h0123abcd.js",
    );
    expect(new RegExp(styles!.src!).exec("/assets/farm-client-h0123abcd.css")?.[1]).toBe(
      "/assets/farm-client-h0123abcd.css",
    );
  });

  it("matches only the listed files, so no route points at a missing copy", () => {
    const [scripts] = createFarmVercelBrotliRoutes(["/chunks/page-h0123abcd.js"]);
    const src = new RegExp(scripts!.src!);
    for (const pathname of [
      "/chunks/page-h0123abcd.js.map",
      "/chunks/page-h0123abcdXjs",
      "/other/chunks/page-h0123abcd.js",
      "/tiny.js",
    ]) {
      expect(src.test(pathname), pathname).toBe(false);
    }
  });

  it("splits many files into routes Vercel accepts", () => {
    const files = Array.from(
      { length: 400 },
      (_, i) => `/chunks/a-long-chunk-name-${i}-h0123abcd.js`,
    );
    const routes = createFarmVercelBrotliRoutes(files);
    expect(routes.length).toBeGreaterThan(1);
    for (const route of routes) expect(route.src!.length).toBeLessThanOrEqual(4096);
    for (const file of files) {
      expect(
        routes.some((route) => new RegExp(route.src!).exec(file)?.[1] === file),
        file,
      ).toBe(true);
    }
  });

  it("runs after the immutable route, which gives a copy its Cache-Control, and before the files", () => {
    const brotliRoutes = createFarmVercelBrotliRoutes(["/chunks/page-h0123abcd.js"]);
    const routes = buildFarmVercelRoutes({
      presetRoutes: nitroPresetRoutes(),
      runtimeRoutes: [],
      brotliRoutes,
    });
    const brotliIndex = routes.indexOf(brotliRoutes[0]!);
    expect(brotliIndex).toBeGreaterThan(
      routes.findIndex(
        (route) => route.headers?.["Cache-Control"] === FARM_IMMUTABLE_ASSET_CACHE_CONTROL,
      ),
    );
    expect(brotliIndex).toBeLessThan(routes.findIndex((route) => route.handle === "filesystem"));
  });

  it("adds no route when no file has a copy", () => {
    expect(createFarmVercelBrotliRoutes([])).toEqual([]);
  });
});
