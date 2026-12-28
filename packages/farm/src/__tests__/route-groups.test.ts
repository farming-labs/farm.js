import { describe, expect, it, vi } from "vitest";
import {
  generateFarmLayoutScopeSource,
  getFarmClientLayoutScope,
  getRouteFolderScope,
  getRouteGroupScope,
  isInRouteFolderScope,
  routeBoundaryCoversDirectory,
  stripRouteGroups,
} from "../routing/route-groups";

describe("grouped directory coverage", () => {
  it("rejects disjoint groups without splitting either path", () => {
    const split = vi.spyOn(String.prototype, "split");
    let matches: boolean;
    let calls: number;
    try {
      matches = routeBoundaryCoversDirectory("/(app)/docs/(a)/intro", "/(app)/docs/(b)/intro");
      calls = split.mock.calls.length;
    } finally {
      split.mockRestore();
    }
    expect(matches).toBe(false);
    expect(calls).toBe(0);
  });

  it("finds the last complete group and preserves its original directory", () => {
    expect(getRouteGroupScope("/(app)/café/(文)/x/(literal/")).toBe("/(app)/café/(文)");
    expect(getRouteGroupScope("/(app)//()/")).toBe("/(app)//()");
    expect(getRouteGroupScope("/(app)/a(b)/[id]")).toBe("/(app)");
    expect(getRouteGroupScope("/(app)end/start(x)/")).toBeNull();
    expect(getRouteGroupScope("(app)/cart")).toBeNull();
  });

  it("strips whole group segments and keeps literal parentheses", () => {
    expect(stripRouteGroups("/(app)/docs/(x)/café/(literal")).toBe("/docs/café/(literal");
    expect(stripRouteGroups("/(a)//(b)/")).toBe("/");
    expect(stripRouteGroups("(app)/docs/a(b)/")).toBe("/docs/a(b)");
    expect(stripRouteGroups("//docs//intro/")).toBe("//docs//intro/");
  });

  it.each([
    ["/", "/(a)/cart", true],
    ["/cart", "/(a)/cart", true],
    ["/(a)", "/(a)/(b)/cart", true],
    ["/(a)/cart", "/(a)/(b)/cart/item", true],
    ["/(a)/cart", "/(a)/carton", false],
    ["/(a)/cart", "/(a)more/cart", false],
    ["/(a)/cart/(b)", "/(a)/(b)/cart", false],
    ["/(a)/[id]", "/(a)/[id]/(b)/edit", true],
    ["/(a)/[id]", "/(a)/42", false],
    ["/shop/", "/shop/item", true],
    ["/shop/", "/shop", false],
  ] as const)("checks %s against %s", (boundary, directory, expected) => {
    expect(routeBoundaryCoversDirectory(boundary, directory)).toBe(expected);
  });
});

describe("dynamic folder coverage", () => {
  const isInClientScope = new Function(
    `${generateFarmLayoutScopeSource({ dynamic: true })}\nreturn isInFarmLayoutScope;`,
  )() as (layout: object, directory: string | null) => boolean;

  // The page's URL matches the boundary's in every case.
  it.each([
    ["/teams/[id]/[tab]", "/teams/[id]/[tab]", true],
    ["/teams/[id]/[tab]", "/teams/[id]/[tab]/edit", true],
    ["/teams/[id]/[tab]", "/teams/[id]/members", false],
    ["/teams/[id]", "/teams/[id]/members", true],
    ["/teams/[id]", "/teams/new", false],
    ["/[slug]", "/pricing", false],
    ["/files/[...path]", "/files/latest/info", false],
    ["/files/[...path]", "/files/[...path]", true],
    ["/files/[[...path]]", "/files/[...path]", false],
    // The static folders below the last dynamic one stay a matter of the URL.
    ["/teams/[id]/settings", "/teams/[id]/[tab]", true],
    ["/docs", "/[...slug]", true],
    // A page defined in code can name its parameters differently.
    ["/teams/[id]", "/teams/[teamId]/members", true],
    // Groups add no URL segment, and a layout outside a group covers the pages in it.
    ["/teams/[id]", "/(app)/teams/[id]/(tabs)/members", true],
    ["/(shop)/item/[id]", "/(shop)/item/(new)/new", false],
    ["/(shop)/item/[id]", "/(shop)/item/[id]/(tabs)/reviews", true],
    ["/(shop)/item/[id]", "/(blog)/item/[id]", false],
    // No page matched: the URL decides, but it is in no group.
    ["/teams/[id]", null, true],
    ["/(shop)/item/[id]", null, false],
  ] as const)("checks %s against the page %s", (boundary, directory, expected) => {
    const scope = getRouteFolderScope(boundary);
    expect(scope === null || isInRouteFolderScope(directory, scope)).toBe(expected);
    expect(isInClientScope(getFarmClientLayoutScope(boundary), directory)).toBe(expected);
  });
});
