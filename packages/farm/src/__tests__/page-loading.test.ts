import { describe, expect, it } from "vitest";
import { findFarmPageLoadingModule } from "../nitro/page-loading";

const loading = (pattern: string) => ({ pattern, modulePath: `app${pattern}/loading.tsx` });

describe("findFarmPageLoadingModule", () => {
  it("finds the nearest loading file at or above the page", () => {
    const loadings = [loading("/"), loading("/shop"), loading("/shop/[id]")];
    expect(findFarmPageLoadingModule("/about", loadings)).toBe("app//loading.tsx");
    expect(findFarmPageLoadingModule("/shop", loadings)).toBe("app/shop/loading.tsx");
    expect(findFarmPageLoadingModule("/shop/new", loadings)).toBe("app/shop/loading.tsx");
    expect(findFarmPageLoadingModule("/shop/[id]/reviews", loadings)).toBe(
      "app/shop/[id]/loading.tsx",
    );
    expect(findFarmPageLoadingModule("/shopping", loadings)).toBe("app//loading.tsx");
  });

  it("applies a group's file inside the group only", () => {
    const loadings = [loading("/"), loading("/(team)")];
    expect(findFarmPageLoadingModule("/(team)/people", loadings)).toBe("app/(team)/loading.tsx");
    expect(findFarmPageLoadingModule("/people", loadings)).toBe("app//loading.tsx");
  });

  it("finds none without a file above the page", () => {
    expect(findFarmPageLoadingModule("/about", [loading("/shop")])).toBeUndefined();
    expect(findFarmPageLoadingModule("/about", [])).toBeUndefined();
  });
});
