import { describe, expect, it } from "vitest";
import { buildFarmRoutePath, createFarmRouter, isFarmRouteActive, matchFarmRoute } from "../router";

describe("createFarmRouter", () => {
  it("matches static, dynamic, and catch-all routes", () => {
    const router = createFarmRouter(["/", "/about", "/users/[id]", "/docs/[...slug]"]);

    expect(router.match("/")?.params).toEqual({});
    expect(router.match("/about?from=nav")?.route.path).toBe("/about");
    expect(router.match("/users/ada")?.params).toEqual({ id: "ada" });
    expect(router.match("/docs/core/routing")?.params).toEqual({
      slug: "core/routing",
    });
  });

  it("prefers more specific routes before dynamic routes", () => {
    const router = createFarmRouter([
      "/users/[id]",
      "/users/settings",
      "/[category]/settings",
      "/shop/[item]",
    ]);

    expect(router.match("/users/settings")?.route.path).toBe("/users/settings");
    expect(router.match("/users/123")?.route.path).toBe("/users/[id]");
    expect(router.match("/shop/settings")?.route.path).toBe("/shop/[item]");
  });

  it("supports optional catch-all and route group patterns", () => {
    const router = createFarmRouter(["/(marketing)/docs/[[...slug]]"]);

    expect(router.match("/docs")?.params).toEqual({ slug: "" });
    expect(router.match("/docs/getting-started")?.params).toEqual({
      slug: "getting-started",
    });
  });

  it("rejects non-terminal catch-all patterns", () => {
    expect(() => createFarmRouter(["/docs/[...slug]/edit"])).toThrow(
      'Catch-all segment "[...slug]" must be the final segment',
    );
    expect(() => matchFarmRoute("/docs/*slug/edit", "/docs/guide/edit")).toThrow(
      'Catch-all segment "*slug" must be the final segment',
    );
    expect(() => buildFarmRoutePath("/docs/[...slug]/edit", { slug: "guide" })).toThrow(
      'Catch-all segment "[...slug]" must be the final segment',
    );
    expect(buildFarmRoutePath("/docs/[...slug]/()", { slug: "guide" })).toBe("/docs/guide");
  });

  it("rejects duplicate parameter names within a route", () => {
    expect(() => createFarmRouter(["/teams/[id]/members/[id]"])).toThrow(
      'Duplicate route parameter "id"',
    );
    expect(() => matchFarmRoute("/docs/:slug/*slug", "/docs/core/routing")).toThrow(
      'Duplicate route parameter "slug"',
    );
  });

  it("rejects prototype-sensitive names in router patterns", () => {
    expect(() => createFarmRouter(["/users/:constructor"])).toThrow(
      'Route parameter "constructor"',
    );
    expect(() => matchFarmRoute("/docs/*__proto__", "/docs/core/routing")).toThrow(
      'Route parameter "__proto__"',
    );
  });

  it("rejects routes that differ only by parameter names", () => {
    expect(() => createFarmRouter(["/users/[id]", "/users/[slug]"])).toThrow(
      'Ambiguous route patterns "/users/[id]" and "/users/[slug]" match the same URLs.',
    );
  });

  it("rejects browser-unstable static segments across router helpers", () => {
    const patterns = [
      "/%2e/admin",
      "/%2E%2E/admin",
      "/files/a%2Fb",
      "/files/a%5Cb",
      "/files/a%0Ab",
      "/files\\private",
    ];

    for (const pattern of patterns) {
      const operations = [
        () => createFarmRouter([pattern]),
        () => matchFarmRoute(pattern, "/files/private"),
        () => buildFarmRoutePath(pattern),
        () => isFarmRouteActive(pattern, "/files/private"),
      ];

      for (const operation of operations) {
        expect(operation).toThrow(/browser-unstable|backslashes or control characters/);
      }
    }
  });

  it("keeps literal bracket syntax and stable encoded static segments working", () => {
    const router = createFarmRouter(["/docs/[not.valid]", "/docs/[id]", "/files/hello%20farm"]);

    expect(router.match("/docs/%5Bnot.valid%5D")?.route.path).toBe("/docs/[not.valid]");
    expect(router.match("/files/hello%20farm")?.route.path).toBe("/files/hello%20farm");
    expect(router.build("/files/hello%20farm")).toBe("/files/hello%20farm");
  });
});

describe("route helpers", () => {
  it("matches one route pattern", () => {
    expect(matchFarmRoute("/blog/[slug]", "/blog/hello%20farm")).toEqual({
      slug: "hello farm",
    });
    expect(matchFarmRoute("/blog/[slug]", "/blog")).toBeNull();
  });

  it("builds paths with params, query, hash, and optional catch-all params", () => {
    expect(
      buildFarmRoutePath(
        "/blog/[slug]",
        { slug: "hello farm" },
        {
          query: {
            from: "docs",
            tag: ["farm", "router"],
          },
          hash: "intro",
        },
      ),
    ).toBe("/blog/hello%20farm?from=docs&tag=farm&tag=router#intro");

    expect(buildFarmRoutePath("/docs/[[...slug]]")).toBe("/docs");
    expect(buildFarmRoutePath("/docs/[[...slug]]", { slug: ["core", "routing"] })).toBe(
      "/docs/core/routing",
    );
  });

  it("rejects empty supplied path segments", () => {
    expect(() => buildFarmRoutePath("/users/[id]", { id: "" })).toThrow(
      'Route param "id" for /users/[id] cannot contain an empty path segment.',
    );
    expect(() => buildFarmRoutePath("/docs/[...slug]", { slug: ["core", ""] })).toThrow(
      'Route param "slug" for /docs/[...slug] cannot contain an empty path segment.',
    );
    expect(buildFarmRoutePath("/docs/[[...slug]]")).toBe("/docs");
  });

  it("rejects dot-only supplied path segments", () => {
    expect(() => buildFarmRoutePath("/files/[name]", { name: "." })).toThrow(
      'Route param "name" for /files/[name] cannot be a dot-only path segment.',
    );
    expect(() => buildFarmRoutePath("/files/[name]", { name: ".." })).toThrow(
      'Route param "name" for /files/[name] cannot be a dot-only path segment.',
    );
    expect(() => buildFarmRoutePath("/docs/[...slug]", { slug: ["..", "admin"] })).toThrow(
      'Route param "slug" for /docs/[...slug] cannot be a dot-only path segment.',
    );
    expect(() => buildFarmRoutePath("/docs/[[...slug]]", { slug: ["core", "."] })).toThrow(
      'Route param "slug" for /docs/[[...slug]] cannot be a dot-only path segment.',
    );
    expect(buildFarmRoutePath("/files/[name]", { name: "%2e" })).toBe("/files/%252e");
    expect(buildFarmRoutePath("/files/[name]", { name: "..." })).toBe("/files/...");
    expect(buildFarmRoutePath("/files/[name]", { name: ".env" })).toBe("/files/.env");
  });

  it("checks active routes exactly or by static prefix", () => {
    expect(isFarmRouteActive("/docs", "/docs")).toBe(true);
    expect(isFarmRouteActive("/docs", "/docs/routing")).toBe(false);
    expect(isFarmRouteActive("/docs", "/docs/routing", { exact: false })).toBe(true);
  });

  it("checks dynamic route descendants by their matched prefix", () => {
    expect(isFarmRouteActive("/users/[id]", "/users/42/settings", { exact: false })).toBe(true);
    expect(isFarmRouteActive("/(app)/users/[id]", "/users/42/settings", { exact: false })).toBe(
      true,
    );
    expect(isFarmRouteActive("/users/[id]", "/users", { exact: false })).toBe(false);
    expect(isFarmRouteActive("/users/[id]", "/projects/42/settings", { exact: false })).toBe(false);
    expect(isFarmRouteActive("/docs/[[...slug]]", "/docs", { exact: false })).toBe(true);
    expect(isFarmRouteActive("/docs/[[...slug]]", "/docs/core/routing", { exact: false })).toBe(
      true,
    );
  });

  it("prevents null-byte and encoded-slash collisions in indexed static route matching", () => {
    const router = createFarmRouter(["/", "/a/b", "/café", "/docs/[slug]"]);
    expect(router.match("/a/b")?.route.path).toBe("/a/b");
    expect(router.match("/%61/b")?.route.path).toBe("/a/b");
    expect(router.match("/a%00b")).toBeNull();
    expect(router.match("/a%2Fb")).toBeNull();
    expect(router.match("/café")?.route.path).toBe("/café");
    expect(router.match("/caf%C3%A9")?.route.path).toBe("/café");
    expect(router.match("/docs/intro")).toMatchObject({
      route: { path: "/docs/[slug]" },
      params: { slug: "intro" },
    });
  });

  it("preserves trailing slash, query, hash, and active-route edge cases on static fast paths", () => {
    expect(buildFarmRoutePath("/", {}, { trailingSlash: true })).toBe("/");
    expect(buildFarmRoutePath("/docs/getting-started")).toBe("/docs/getting-started");
    expect(
      buildFarmRoutePath("/docs/getting-started", {}, { trailingSlash: true, hash: "#top" }),
    ).toBe("/docs/getting-started/#top");
    expect(
      buildFarmRoutePath("/docs/getting-started", {}, { query: { tab: "api" }, hash: "intro" }),
    ).toBe("/docs/getting-started?tab=api#intro");

    expect(isFarmRouteActive("/", "/", { exact: false })).toBe(true);
    expect(isFarmRouteActive("/", "/docs", { exact: false })).toBe(false);
    expect(isFarmRouteActive("/docs", "/docs-v2", { exact: false })).toBe(false);
    expect(isFarmRouteActive("/docs", "/%64ocs/routing", { exact: false })).toBe(true);
    expect(isFarmRouteActive("/docs/getting-started", "/%64ocs/getting-started")).toBe(true);
    expect(isFarmRouteActive("/docs", "/docs/..")).toBe(false);
    expect(isFarmRouteActive("/", "/docs/..")).toBe(true);
  });
});
