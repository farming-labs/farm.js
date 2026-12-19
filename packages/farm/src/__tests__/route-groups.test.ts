import { describe, expect, it, vi } from "vitest";
import {
  getRouteGroupScope,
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
