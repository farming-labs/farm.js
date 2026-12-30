import { describe, expect, it, vi } from "vitest";
import {
  isRouteExcluded,
  matchRoutePattern,
  matchRoutePatternAgainstRoute,
  prefersReducedMotion,
  supportsViewTransitions,
} from "./policy.js";

describe("supportsViewTransitions", () => {
  it("is true only when startViewTransition is a function", () => {
    expect(supportsViewTransitions({ startViewTransition: () => {} })).toBe(true);
    expect(supportsViewTransitions({})).toBe(false);
    expect(supportsViewTransitions({ startViewTransition: "yes" })).toBe(false);
    expect(supportsViewTransitions(null)).toBe(false);
    expect(supportsViewTransitions(undefined)).toBe(false);
  });
});

describe("prefersReducedMotion", () => {
  it("reads the media query", () => {
    const matchMedia = vi.fn((query: string) => ({ matches: query.includes("reduce") }));
    expect(prefersReducedMotion({ matchMedia })).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
    expect(prefersReducedMotion({ matchMedia: () => ({ matches: false }) })).toBe(false);
  });

  it("treats a missing or throwing matchMedia as no preference", () => {
    expect(prefersReducedMotion({})).toBe(false);
    expect(prefersReducedMotion(null)).toBe(false);
    expect(
      prefersReducedMotion({
        matchMedia: () => {
          throw new Error("no media");
        },
      }),
    ).toBe(false);
  });
});

describe("matchRoutePattern", () => {
  it("matches literal paths, ignoring a trailing slash", () => {
    expect(matchRoutePattern("/checkout", "/checkout")).toBe(true);
    expect(matchRoutePattern("/checkout", "/checkout/")).toBe(true);
    expect(matchRoutePattern("/checkout", "/checkout/pay")).toBe(false);
    expect(matchRoutePattern("/", "/")).toBe(true);
    expect(matchRoutePattern("/", "/other")).toBe(false);
  });

  it("matches :param as exactly one segment", () => {
    expect(matchRoutePattern("/admin/:section", "/admin/users")).toBe(true);
    expect(matchRoutePattern("/admin/:section", "/admin")).toBe(false);
    expect(matchRoutePattern("/admin/:section", "/admin/users/42")).toBe(false);
  });

  it("matches a trailing * as the rest of the path", () => {
    expect(matchRoutePattern("/print/*", "/print")).toBe(true);
    expect(matchRoutePattern("/print/*", "/print/invoice/42")).toBe(true);
    expect(matchRoutePattern("/print/*", "/printing")).toBe(false);
    expect(matchRoutePattern("/*", "/anything/at/all")).toBe(true);
  });

  it("matches a mid-pattern * as exactly one segment", () => {
    expect(matchRoutePattern("/users/*/edit", "/users/1/edit")).toBe(true);
    expect(matchRoutePattern("/users/*/edit", "/users/1/settings")).toBe(false);
    expect(matchRoutePattern("/users/*/edit", "/users/1")).toBe(false);
    expect(matchRoutePattern("/users/*/edit", "/users/1/a/b")).toBe(false);
    expect(matchRoutePattern("/users/*/edit", "/users/1/a/edit")).toBe(false);
    expect(isRouteExcluded(["/users/*/edit"], "/x", "/users/[id]/settings", { id: "1" })).toBe(
      false,
    );
    expect(isRouteExcluded(["/users/*/edit"], "/x", "/users/[id]/edit", { id: "1" })).toBe(true);
  });

  it("matches a mid-pattern ** as one or more segments, like core", () => {
    expect(matchRoutePattern("/docs/**/edit", "/docs/a/edit")).toBe(true);
    expect(matchRoutePattern("/docs/**/edit", "/docs/a/b/edit")).toBe(true);
    expect(matchRoutePattern("/docs/**/edit", "/docs/edit")).toBe(false);
    expect(matchRoutePattern("/docs/**/edit", "/docs/a/b")).toBe(false);
  });

  it("matches Farm's [param] as exactly one segment", () => {
    expect(matchRoutePattern("/users/[id]", "/users/123")).toBe(true);
    expect(matchRoutePattern("/users/[id]", "/users")).toBe(false);
    expect(matchRoutePattern("/users/[id]", "/users/123/settings")).toBe(false);
    expect(matchRoutePattern("/users/[id]/settings", "/users/123/settings")).toBe(true);
  });

  it("matches Farm's [...rest] as the rest of the path", () => {
    expect(matchRoutePattern("/docs/[...slug]", "/docs/a/b")).toBe(true);
    expect(matchRoutePattern("/docs/[...slug]", "/docs/a")).toBe(true);
    expect(matchRoutePattern("/docs/[...slug]", "/docs")).toBe(false);
    expect(matchRoutePattern("/docs/[...slug]", "/other/a")).toBe(false);
  });

  it("matches Farm's [[...rest]] as an optional rest", () => {
    expect(matchRoutePattern("/docs/[[...slug]]", "/docs")).toBe(true);
    expect(matchRoutePattern("/docs/[[...slug]]", "/docs/a/b")).toBe(true);
    expect(matchRoutePattern("/docs/[[...slug]]", "/other")).toBe(false);
  });
});

describe("matchRoutePatternAgainstRoute", () => {
  it("matches identical route patterns", () => {
    expect(matchRoutePatternAgainstRoute("/users/[id]", "/users/[id]")).toBe(true);
    expect(matchRoutePatternAgainstRoute("/docs/[...slug]", "/docs/[...slug]")).toBe(true);
  });

  it("matches a concrete pattern against a parameterised route", () => {
    expect(matchRoutePatternAgainstRoute("/users/123", "/users/[id]")).toBe(true);
    expect(matchRoutePatternAgainstRoute("/users/[id]", "/users/123")).toBe(true);
    expect(matchRoutePatternAgainstRoute("/users/123", "/users/456")).toBe(false);
  });

  it("matches rest patterns against catch-all routes", () => {
    expect(matchRoutePatternAgainstRoute("/blog/*", "/blog/[...slug]")).toBe(true);
    expect(matchRoutePatternAgainstRoute("/docs/[...slug]", "/docs/*")).toBe(true);
    expect(matchRoutePatternAgainstRoute("/docs/[...slug]", "/docs")).toBe(false);
  });

  it("matches an optional catch-all route against its base", () => {
    expect(matchRoutePatternAgainstRoute("/docs", "/docs/[[...slug]]")).toBe(true);
    expect(matchRoutePatternAgainstRoute("/docs/[[...slug]]", "/docs")).toBe(true);
    expect(matchRoutePatternAgainstRoute("/other", "/docs/[[...slug]]")).toBe(false);
  });
});

describe("isRouteExcluded", () => {
  it("is true when any pattern matches", () => {
    const patterns = ["/checkout", "/admin/:section", "/print/*"];
    expect(isRouteExcluded(patterns, "/checkout")).toBe(true);
    expect(isRouteExcluded(patterns, "/admin/users")).toBe(true);
    expect(isRouteExcluded(patterns, "/print/invoice")).toBe(true);
    expect(isRouteExcluded(patterns, "/products")).toBe(false);
    expect(isRouteExcluded([], "/checkout")).toBe(false);
  });

  it("matches against the route pattern when one is supplied", () => {
    const patterns = ["/users/[id]", "/docs/[...slug]"];
    expect(isRouteExcluded(patterns, "/users/123", "/users/[id]")).toBe(true);
    expect(isRouteExcluded(patterns, "/docs/a/b", "/docs/[...slug]")).toBe(true);
    expect(isRouteExcluded(patterns, "/settings", "/settings")).toBe(false);
    // The concrete pathname is not consulted once a route pattern is
    // present: the match is app-relative, without base path or locale.
    expect(isRouteExcluded(patterns, "/base/fr/users/123", "/users/[id]")).toBe(true);
  });

  it("excludes only the listed path when the route supplies its params", () => {
    // A literal exclude must not take out every page of a dynamic route.
    const patterns = ["/users/admin", "/docs/intro"];
    expect(isRouteExcluded(patterns, "/users/123", "/users/[id]", { id: "123" })).toBe(false);
    expect(isRouteExcluded(patterns, "/users/admin", "/users/[id]", { id: "admin" })).toBe(true);
    expect(isRouteExcluded(patterns, "/docs/a/b", "/docs/[...slug]", { slug: "a/b" })).toBe(false);
    expect(isRouteExcluded(patterns, "/docs/intro", "/docs/[...slug]", { slug: "intro" })).toBe(
      true,
    );
    // Parameterised patterns still cover every page of their route, and the
    // match stays app-relative.
    expect(
      isRouteExcluded(["/users/[id]"], "/base/fr/users/123", "/users/[id]", { id: "123" }),
    ).toBe(true);
    expect(isRouteExcluded(["/docs"], "/docs", "/docs/[[...slug]]", { slug: "" })).toBe(true);
    expect(
      isRouteExcluded(["/docs/[[...slug]]"], "/docs/a", "/docs/[[...slug]]", { slug: "a" }),
    ).toBe(true);
  });

  it("matches against the pathname when no route pattern is supplied", () => {
    const patterns = ["/users/[id]"];
    expect(isRouteExcluded(patterns, "/users/123")).toBe(true);
    expect(isRouteExcluded(patterns, "/users/123", null)).toBe(true);
    // Without a route pattern the pathname is matched as given; the
    // runtime passes it with the base path and locale prefix removed.
    expect(isRouteExcluded(patterns, "/base/fr/users/123")).toBe(false);
    expect(isRouteExcluded(["/base/fr/users/[id]"], "/base/fr/users/123")).toBe(true);
  });
});
