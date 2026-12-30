// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  generateConfiguredRouteMatchersSource,
  generateRedirectInterpolationSource,
  generateRuntimePathMatcherSource,
} from "../nitro/universal-build";

type Route = { source: string; destination: string; permanent?: boolean; statusCode?: number };
type Runtime = {
  matchRedirectRoute: (
    pathname: string,
    locale: string | undefined,
    search: string,
  ) => { destination: string; statusCode: number } | null;
  matchRewriteRoute: (pathname: string, locale: string | undefined) => string | null;
  matchRuntimePathPattern: (pattern: string, pathname: string) => object | null;
  interpolateRedirectDestination: (destination: string, params: object) => string;
};

function createRuntime(redirects: Route[], rewrites: Route[], i18n = false) {
  const split = vi.fn();
  const decode = vi.fn();
  const fallback = vi.fn();
  const fixed = vi.fn();
  const matcher = generateRuntimePathMatcherSource()
    .replace(
      "function matchPreparedRuntimePageSegments(prepared, pathnameSegments) {",
      "function matchPreparedRuntimePageSegments(prepared, pathnameSegments) { fixed(prepared);",
    )
    .replace(
      "function splitRuntimePath(pathname) {",
      "function splitRuntimePath(pathname) { split(pathname);",
    )
    .replace(
      "function decodeRouteSegment(segment) {",
      "function decodeRouteSegment(segment) { decode(segment);",
    )
    .replace(
      "function matchRuntimePathSegments(patternSegments, pathnameSegments) {",
      "function matchRuntimePathSegments(patternSegments, pathnameSegments) { fallback(patternSegments);",
    );
  const runtime = new Function(
    "redirectRoutes",
    "configuredRewriteRoutes",
    "applyFarmBasePath",
    "appendFarmRedirectQuery",
    "localizeFarmHref",
    "farmI18nConfig",
    "split",
    "decode",
    "fallback",
    "fixed",
    `${matcher}\n${generateRedirectInterpolationSource()}\n${generateConfiguredRouteMatchersSource(i18n)}\n` +
      "return { matchRedirectRoute, matchRewriteRoute, matchRuntimePathPattern, interpolateRedirectDestination };",
  )(
    redirects,
    rewrites,
    (destination: string) => (destination.startsWith("/") ? `/base${destination}` : destination),
    (destination: string, search: string) => destination + search,
    (destination: string, locale: string) => `/${locale}${destination}`,
    {},
    split,
    decode,
    fallback,
    fixed,
  ) as Runtime;
  return { ...runtime, split, decode, fallback, fixed };
}

// The previous per-request behavior: re-split and re-decode for every entry.
function reference(runtime: Runtime, routes: Route[], pathname: string) {
  for (const route of routes) {
    const params = runtime.matchRuntimePathPattern(route.source, pathname);
    if (params) return runtime.interpolateRedirectDestination(route.destination, params);
  }
  return null;
}

describe("prepared configured redirect and rewrite routes", () => {
  it("matches a literal suffix before the fallback without changing indexed rule order", () => {
    const rules = [
      { source: "/manual/:path*.mdx", destination: "/docs/:path*.md", permanent: true },
      { source: "/manual/:path*.md", destination: "/docs/$1.md" },
      { source: "/manual/start", destination: "/intro" },
      { source: "/manual/:path*", destination: "/pages/:path*" },
      ...Array.from({ length: 32 }, (_, i) => ({ source: `/old/${i}`, destination: "/archive" })),
    ];
    const runtime = createRuntime(rules, rules);
    expect(runtime.matchRedirectRoute("/manual/start.mdx", undefined, "?a=1&a=2")).toEqual({
      destination: "/base/docs/start.md?a=1&a=2",
      statusCode: 308,
    });
    expect(runtime.matchRewriteRoute("/manual/a%2Fb/%252F.mdx", undefined)).toBe(
      "/docs/a%2Fb/%252F.md",
    );
    expect(runtime.matchRewriteRoute("/manual/one/two.md", undefined)).toBe("/docs/one/two.md");
    expect(runtime.matchRewriteRoute("/manual/start", undefined)).toBe("/intro");
    expect(runtime.matchRewriteRoute("/manual/startXmd", undefined)).toBe("/pages/startXmd");
    expect(runtime.matchRewriteRoute("/manual/a.md/two", undefined)).toBe("/pages/a.md/two");
  });

  it("skips unrelated literals and stops at the first literal match in each table", () => {
    const literals = Array.from({ length: 300 }, (_, i) => ({
      source: `/archive/${i}`,
      destination: `/current/${i}`,
    }));
    const routes = [
      { source: "/other/:id", destination: "/earlier" },
      ...literals,
      { source: "/archive/*", destination: "/later" },
    ];
    const runtime = createRuntime(routes, routes);
    expect(runtime.matchRedirectRoute("/archive/%32%39%39", undefined, "?x")).toEqual({
      destination: "/base/current/299?x",
      statusCode: 307,
    });
    expect(runtime.matchRewriteRoute("/archive/299", undefined)).toBe("/current/299");
    expect(runtime.fallback).not.toHaveBeenCalled();
    expect(runtime.matchRewriteRoute("/unrelated/path", undefined)).toBeNull();
    expect(runtime.fixed).toHaveBeenCalledTimes(3);
    expect(runtime.fallback).toHaveBeenCalledTimes(1);
  });

  it("keeps source order and decoded segment boundaries for literal keys", () => {
    const routes = [
      { source: "/x/:id", destination: "/first/:id" },
      { source: "/x/literal", destination: "/shadowed" },
      { source: "/files/*", destination: "/all/*" },
      { source: "/files/a", destination: "/shadowed" },
      { source: "/a//b/", destination: "/first" },
      { source: "/a/b", destination: "/duplicate" },
      { source: "/café", destination: "/unicode" },
      { source: "/%2F", destination: "/encoded" },
      { source: "/%zz", destination: "/malformed" },
      { source: "/", destination: "/index" },
      ...Array.from({ length: 32 }, (_, i) => ({ source: `/other/${i}`, destination: "/other" })),
    ];
    const runtime = createRuntime(routes, routes);
    for (const path of [
      "/x/literal",
      "/files/a",
      "//a/b///",
      "/a%2Fb",
      "/caf%C3%A9",
      "/%2F",
      "/%252F",
      "/%zz",
      "/",
    ]) {
      const expected = reference(runtime, routes, path);
      expect(runtime.matchRewriteRoute(path, undefined)).toBe(expected);
      expect(runtime.matchRedirectRoute(path, undefined, "")?.destination ?? null).toBe(
        expected && `/base${expected}`,
      );
    }
  });

  it("prepares sources once and decodes a request path once across both tables", () => {
    const redirects = Array.from({ length: 100 }, (_, index) => ({
      source: `/old/${index}/:id`,
      destination: `/new/${index}/:id`,
    }));
    const rewrites = Array.from({ length: 100 }, (_, index) => ({
      source: `/proxy/${index}/:id`,
      destination: `/target/${index}/:id`,
    }));
    const runtime = createRuntime(redirects, rewrites);
    expect(runtime.split.mock.calls.map(([source]) => source)).toEqual(
      [...redirects, ...rewrites].map((route) => route.source),
    );
    runtime.split.mockClear();

    expect(runtime.matchRedirectRoute("/proxy/99/%252F", undefined, "")).toBeNull();
    expect(runtime.matchRewriteRoute("/proxy/99/%252F", undefined)).toBe("/target/99/%252F");
    expect(runtime.split.mock.calls).toEqual([["/proxy/99/%252F"]]);
    expect(runtime.decode.mock.calls).toEqual([["proxy"], ["99"], ["%252F"]]);

    // A different pathname is decoded afresh, never answered from the last one.
    expect(runtime.matchRedirectRoute("/old/7/%zz", undefined, "?q=1")).toEqual({
      destination: "/base/new/7/%25zz?q=1",
      statusCode: 307,
    });
    expect(runtime.split.mock.calls).toEqual([["/proxy/99/%252F"], ["/old/7/%zz"]]);
    expect(runtime.fallback).not.toHaveBeenCalled();
  });

  it("does no path work when no redirects or rewrites are configured", () => {
    const runtime = createRuntime([], []);
    expect(runtime.matchRedirectRoute("/a/%zz", undefined, "")).toBeNull();
    expect(runtime.matchRewriteRoute("/a/%zz", undefined)).toBeNull();
    expect(runtime.split).not.toHaveBeenCalled();
    expect(runtime.decode).not.toHaveBeenCalled();
    expect(runtime.fallback).not.toHaveBeenCalled();
  });

  it("keeps wildcard and catch-all sources on the complete matcher", () => {
    const sources = [
      "/a/[...rest]/end",
      "/a/[[...rest]]",
      "/a/:rest*",
      "/a/:rest+",
      "/a/*tail?",
      "/a/*/end",
    ];
    const runtime = createRuntime(
      sources.map((source) => ({ source, destination: "/x" })),
      [],
    );
    expect(runtime.matchRedirectRoute("/b/one", undefined, "")).toBeNull();
    expect(runtime.fallback.mock.calls.map(([segments]) => segments.join("/"))).toEqual(
      sources.map((source) => source.slice(1)),
    );
  });

  // Overlapping rules: earlier fixed, dynamic, and wildcard entries shadow later ones.
  const redirects: Route[] = [
    { source: "/a/exact", destination: "/exact", permanent: true },
    { source: "/a/:id", destination: "/id/:id" },
    { source: "/a/[slug]", destination: "/never" },
    { source: "/a/[...rest]", destination: "/rest/[...rest]", statusCode: 301 },
    { source: "/b/*", destination: "/star/*" },
    { source: "/b/:x/:y", destination: "/never" },
    { source: "/c/:first/:second", destination: "/swap/$2/$1" },
    { source: "/d/[[...all]]", destination: "https://example.com/[[...all]]" },
    { source: "/", destination: "/home" },
  ];
  const rewrites: Route[] = [
    { source: "/r/:id", destination: "/target/:id" },
    { source: "/r/[...rest]", destination: "/deep/[...rest]" },
    { source: "/r/:id", destination: "/never" },
    { source: "/s/*/end", destination: "/s-end/*" },
  ];
  it.each([
    "/",
    "/a/exact",
    "/a/one",
    "/a/%2F",
    "/a/%252F",
    "/a/%zz",
    "/a/%C4%B0",
    "/a/one/two",
    "/a/one/%2F/x",
    "/b/one",
    "/b/one/two",
    "/c/x%20y/%3F",
    "/d",
    "/d/a/b%23c",
    "/r/one",
    "/r/%252F/%zz",
    "/s/a/b/end",
    "/other",
  ])("matches the complete matcher in table order for %s", (pathname) => {
    const runtime = createRuntime(redirects, rewrites);
    const redirect = reference(runtime, redirects, pathname);
    const statusRoute = redirects.find((route) =>
      runtime.matchRuntimePathPattern(route.source, pathname),
    );
    expect(runtime.matchRedirectRoute(pathname, undefined, "?q")).toEqual(
      redirect === null
        ? null
        : {
            destination: (redirect.startsWith("/") ? `/base${redirect}` : redirect) + "?q",
            statusCode: statusRoute?.statusCode ?? (statusRoute?.permanent ? 308 : 307),
          },
    );
    expect(runtime.matchRewriteRoute(pathname, undefined)).toBe(
      reference(runtime, rewrites, pathname),
    );
  });

  it("carries encoded captures through to the final destination", () => {
    const runtime = createRuntime(redirects, rewrites, true);
    expect(runtime.matchRedirectRoute("/a/%252F", undefined, "")?.destination).toBe(
      "/base/id/%252F",
    );
    expect(runtime.matchRedirectRoute("/a/one/%2F/x", "fr", "")?.destination).toBe(
      "/fr/rest/one/%2F/x",
    );
    expect(runtime.matchRedirectRoute("/c/x%20y/%3F", undefined, "")?.destination).toBe(
      "/base/swap/%3F/x%20y",
    );
    expect(runtime.matchRedirectRoute("/d/a/b%23c", "fr", "")?.destination).toBe(
      "https://example.com/a/b%23c",
    );
    expect(runtime.matchRewriteRoute("/r/%252F/%zz", "fr")).toBe("/fr/deep/%252F/%25zz");
    expect(runtime.matchRewriteRoute("/r/a%2Fb", undefined)).toBe("/target/a%2Fb");
  });

  it("matches a `:name+` source as a required catch-all and fills `:name+` destinations", () => {
    const runtime = createRuntime(
      [
        { source: "/api/:path+", destination: "/v2/:path+" },
        { source: "/files/:p+.json", destination: "/data/:p+.json" },
      ],
      [{ source: "/old/:path+", destination: "/new/:path+" }],
    );
    expect(runtime.matchRedirectRoute("/api/a/b", undefined, "")?.destination).toBe("/base/v2/a/b");
    expect(runtime.matchRedirectRoute("/api/a%2Fb/c", undefined, "")?.destination).toBe(
      "/base/v2/a%2Fb/c",
    );
    expect(runtime.matchRedirectRoute("/api", undefined, "")).toBeNull();
    expect(runtime.matchRedirectRoute("/files/a/.json", undefined, "")?.destination).toBe(
      "/base/data/a.json",
    );
    expect(runtime.matchRedirectRoute("/files/.json", undefined, "")).toBeNull();
    expect(runtime.matchRewriteRoute("/old/a/b", undefined)).toBe("/new/a/b");
    expect(runtime.matchRewriteRoute("/old", undefined)).toBeNull();
    expect(runtime.fixed).not.toHaveBeenCalled();
  });
});
