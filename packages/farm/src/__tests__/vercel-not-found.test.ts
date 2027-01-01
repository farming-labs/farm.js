import { describe, expect, it } from "vitest";
import {
  createFarmVercelStaticNotFoundRoutes,
  FARM_STATIC_NOT_FOUND_PATH,
  getFarmMatcherSourceAlternative,
  getFarmStaticNotFoundHandlerSources,
} from "../nitro/vercel-not-found";
import { FARM_FORM_ACTION_HEADER } from "../form-actions";
import type { FarmVercelRoute } from "../nitro/vercel-assets";

// Vercel matches a route's `src` against the whole path, without regard to case.
function routeFor(routes: FarmVercelRoute[], pathname: string, accept = "text/html") {
  return routes.find((route) => {
    if (!new RegExp(`^${route.src}$`, "i").test(pathname)) return false;
    return (route.has ?? []).every(
      (condition) => !condition.value || new RegExp(`^${condition.value}$`, "i").test(accept),
    );
  });
}

describe("createFarmVercelStaticNotFoundRoutes", () => {
  const routes = createFarmVercelStaticNotFoundRoutes({
    routePatterns: [
      "/",
      "/blog",
      "/blog/[slug]",
      "/docs/[...slug]",
      "/shop/[[...path]]",
      "/robots.txt",
    ],
    prefixPatterns: ["/api", "/_farm", "/teams/[team]"],
    paths: ["/health/live"],
    matcherSources: ["/old/:slug", "/legacy(.*)", "/moved"],
  });

  it("sends every path the server answers to the server", () => {
    for (const pathname of [
      "/",
      "/blog",
      "/blog/",
      "/blog/hello",
      "/blog/hello/",
      "/docs/a/b",
      "/shop",
      "/shop/a/b",
      "/robots.txt",
      "/api",
      "/api/users/1",
      "/_farm/image",
      "/teams/acme",
      "/teams/acme/settings",
      "/health/live",
      "/old",
      "/old/post",
      "/legacy",
      "/legacy-page",
      "/legacy/a/b",
      "/moved",
      "/moved/deeper",
      "/blog/hello.md",
      "/index.md",
      "/BLOG/Hello",
    ]) {
      expect(routeFor(routes, pathname)?.dest, pathname).toBe("/__nitro");
    }
  });

  it("serves the built not-found page to any other path, with status 404", () => {
    for (const pathname of [
      "/wp-login.php",
      "/.env",
      "/blog/a/b",
      "/apix",
      "/health/live/x",
      "/docs",
      "/teams",
      "/oldx",
    ]) {
      expect(routeFor(routes, pathname), pathname).toEqual({
        src: "/.*",
        dest: FARM_STATIC_NOT_FOUND_PATH,
        status: 404,
      });
    }
  });

  it("keeps the server's Markdown 404 for a request asking for Markdown", () => {
    expect(routeFor(routes, "/wp-login.php", "text/markdown")?.dest).toBe("/__nitro");
    expect(routeFor(routes, "/wp-login.php", "text/plain, */*")?.dest).toBe("/__nitro");
  });

  it("sends the server actions of the not-found page to the server, and no other post", () => {
    const input = { routePatterns: ["/"], prefixPatterns: [], paths: [], matcherSources: [] };
    const answers = (serverActions: boolean, method: string, headers: Record<string, string>) =>
      createFarmVercelStaticNotFoundRoutes({ ...input, serverActions }).find(
        (route) =>
          new RegExp(`^${route.src}$`, "i").test("/no/such/page") &&
          (route.methods ?? [method]).includes(method) &&
          (route.has ?? []).every(({ key, value }) => {
            const header = headers[key];
            return header !== undefined && (!value || new RegExp(`^${value}$`, "i").test(header));
          }),
      )?.dest;
    const called = {
      [FARM_FORM_ACTION_HEADER.toLowerCase()]: "save",
      "content-type": "text/plain",
    };
    const posted = { "content-type": "multipart/form-data; boundary=x" };
    expect(answers(true, "POST", called)).toBe("/__nitro");
    expect(answers(true, "POST", posted)).toBe("/__nitro");
    expect(answers(true, "GET", {})).toBe(FARM_STATIC_NOT_FOUND_PATH);
    expect(answers(true, "POST", { "content-type": "application/x-www-form-urlencoded" })).toBe(
      FARM_STATIC_NOT_FOUND_PATH,
    );
    // An app without server actions has none to send.
    expect(answers(false, "POST", posted)).toBe(FARM_STATIC_NOT_FOUND_PATH);
  });

  it("sends both spellings of a path to the server under a base path", () => {
    const based = createFarmVercelStaticNotFoundRoutes({
      basePath: "/app/",
      routePatterns: ["/", "/blog/[slug]"],
      prefixPatterns: ["/api"],
      paths: ["/mcp"],
      matcherSources: ["/old/:slug"],
    });

    for (const pathname of [
      "/app",
      "/app/",
      "/app/blog/x",
      "/blog/x",
      "/app/mcp",
      "/mcp",
      "/api/x",
      "/app/api/x",
      "/app/old/x",
      "/old/x",
      "/app/a.md",
      "/a.md",
    ]) {
      expect(routeFor(based, pathname)?.dest, pathname).toBe("/__nitro");
    }
    expect(routeFor(based, "/app/missing")?.dest).toBe("/app/404.html");
    expect(routeFor(based, "/missing")?.dest).toBe("/app/404.html");
  });

  it("refuses a source that can match any path", () => {
    expect(() =>
      createFarmVercelStaticNotFoundRoutes({
        routePatterns: [],
        prefixPatterns: [],
        paths: [],
        matcherSources: ["/:path*"],
      }),
    ).toThrow(/can match any path/);
  });

  it("splits the server's paths into routes Vercel accepts", () => {
    const many = createFarmVercelStaticNotFoundRoutes({
      routePatterns: Array.from({ length: 600 }, (_, index) => `/pages/page-${index}`),
      prefixPatterns: [],
      paths: [],
      matcherSources: [],
    });
    const serverRoutes = many.filter((route) => route.dest === "/__nitro" && !route.has);

    expect(serverRoutes.length).toBeGreaterThan(1);
    for (const route of serverRoutes) expect(route.src!.length).toBeLessThanOrEqual(4096);
    expect(routeFor(many, "/pages/page-599")?.dest).toBe("/__nitro");
  });
});

describe("getFarmMatcherSourceAlternative", () => {
  const matches = (source: string, pathname: string) =>
    new RegExp(`^${getFarmMatcherSourceAlternative(source)}$`).test(pathname);

  it("matches every path the source can match", () => {
    expect(matches("/docs/mobile/auth", "/docs/mobile/auth")).toBe(true);
    expect(matches("/old/", "/old")).toBe(true);
    expect(matches("/old/:slug?", "/old")).toBe(true);
    expect(matches("/old/:slug", "/old/a")).toBe(true);
    expect(matches("/blog/:slug*/edit", "/blog/a/b/edit")).toBe(true);
    expect(matches("/files/:path*", "/files")).toBe(true);
    expect(matches("/shop/item-(\\d+)", "/shop/item-12")).toBe(true);
    expect(matches("/admin(.*)", "/administrator")).toBe(true);
    expect(matches("/team/[id]", "/team/1")).toBe(true);
    expect(matches("/", "/")).toBe(true);
    expect(matches("about", "/about")).toBe(true);
  });

  it("keeps other paths out", () => {
    expect(matches("/old/:slug", "/older")).toBe(false);
    expect(matches("/", "/about")).toBe(false);
    expect(matches("/docs/mobile/auth", "/docs/mobile")).toBe(false);
  });

  it("reports a source that may match any path", () => {
    for (const source of ["/:path*", "/(.*)", "/*", "*", "/[slug]", "/(a|b)/x", "/**"]) {
      expect(getFarmMatcherSourceAlternative(source), source).toBeNull();
    }
  });
});

describe("getFarmStaticNotFoundHandlerSources", () => {
  const farm = new Set(["/out/nitro-entry.mjs"]);

  it("lists the routes of handlers a plugin or module adds", () => {
    expect(
      getFarmStaticNotFoundHandlerSources(
        [
          { route: "/**", handler: "/out/nitro-entry.mjs" },
          { route: "/api/agent/**", handler: "/out/agent.mjs" },
          { route: "/_vercel/cron", handler: "/out/cron.mjs" },
        ],
        farm,
      ),
    ).toEqual(["/api/agent/**", "/_vercel/cron"]);
  });

  it("reports a handler that may answer any path", () => {
    expect(
      getFarmStaticNotFoundHandlerSources([{ route: "/**", handler: "/out/other.mjs" }], farm),
    ).toBeNull();
    expect(getFarmStaticNotFoundHandlerSources([{ handler: "/out/other.mjs" }], farm)).toBeNull();
  });
});
