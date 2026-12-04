import { describe, expect, it } from "vitest";
import { createRouteSlotContainerId, parseRouteSlotFile } from "../routing/route-slots";

function routeSegments(filePath: string) {
  return parseRouteSlotFile(filePath)?.route.segments.map((segment) =>
    segment.isDynamic ? `[${segment.segment}]` : segment.segment,
  );
}

describe("route slot conventions", () => {
  it("recognizes Vue SFC pages inside slots", () => {
    const slot = parseRouteSlotFile("feed/@modal/(.)photo/[id]/page.vue");

    expect(slot?.name).toBe("modal");
    expect(routeSegments("feed/@modal/(.)photo/[id]/page.vue")).toEqual(["feed", "photo", "[id]"]);
  });

  it("recognizes Svelte pages inside slots", () => {
    const slot = parseRouteSlotFile("feed/@modal/(.)photo/[id]/page.svelte");

    expect(slot?.name).toBe("modal");
    expect(routeSegments("feed/@modal/(.)photo/[id]/page.svelte")).toEqual([
      "feed",
      "photo",
      "[id]",
    ]);
  });

  it("recognizes a third-party renderer's pages inside slots", () => {
    const slot = parseRouteSlotFile("feed/@modal/page.leaf");

    expect(slot?.name).toBe("modal");
    expect(routeSegments("feed/@modal/page.leaf")).toEqual(["feed"]);
    expect(parseRouteSlotFile("feed/@modal/default.leaf")?.fallback).toBe(true);
  });

  it("leaves Markdown pages out of slots", () => {
    expect(parseRouteSlotFile("feed/@modal/page.md")).toBeNull();
    expect(parseRouteSlotFile("feed/@modal/page.mdx")).toBeNull();
  });

  it("removes named slots and same-level interception markers from public paths", () => {
    const slot = parseRouteSlotFile("feed/@modal/(.)photo/[id]/page.tsx");

    expect(slot).toMatchObject({
      name: "modal",
      interception: true,
      fallback: false,
    });
    expect(slot?.ownerRoute.segments.map((segment) => segment.segment)).toEqual(["feed"]);
    expect(routeSegments("feed/@modal/(.)photo/[id]/page.tsx")).toEqual(["feed", "photo", "[id]"]);
  });

  it("supports parent and root interception markers", () => {
    expect(routeSegments("shop/cart/@modal/(..)product/[id]/page.tsx")).toEqual([
      "shop",
      "product",
      "[id]",
    ]);
    expect(routeSegments("shop/cart/@modal/(...)help/page.tsx")).toEqual(["help"]);
  });

  it("counts route levels, not route group folders, for (..)", () => {
    // The owner is /feed: one level above it is the root.
    expect(routeSegments("feed/(tabs)/@modal/(..)login/page.tsx")).toEqual(["login"]);
    expect(routeSegments("(app)/feed/(tabs)/@modal/(..)login/page.tsx")).toEqual(["login"]);
    // The owner is /a/b: two levels above it is the root.
    expect(routeSegments("a/(g)/b/@modal/(..)(..)x/page.tsx")).toEqual(["x"]);
    expect(routeSegments("shop/[id]/(tabs)/@modal/(..)cart/page.tsx")).toEqual(["shop", "cart"]);
    // More levels than the owner has stop at the root.
    expect(routeSegments("(g)/feed/@modal/(..)(..)login/page.tsx")).toEqual(["login"]);
  });

  it("maps defaults to the owning layout and creates stable container ids", () => {
    const fallback = parseRouteSlotFile("dashboard/@activity/default.tsx");

    expect(fallback).toMatchObject({
      name: "activity",
      fallback: true,
      interception: false,
    });
    expect(routeSegments("dashboard/@activity/default.tsx")).toEqual(["dashboard"]);
    expect(createRouteSlotContainerId("activity", "/dashboard")).toBe(
      "__farm_slot_activity_dashboard__",
    );
  });
});
