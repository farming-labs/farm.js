/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FARM_NOT_FOUND_LOCATION_SCRIPT,
  readFarmNotFoundPathname,
  toFarmNotFoundPathname,
} from "../navigation/not-found-request";
import { followFarmNavigationControl, leaveFarmNotFoundPage } from "../client/navigation-control";
import { notFound } from "../navigation-errors";

function thrownBy(run: () => never): unknown {
  try {
    return run();
  } catch (error) {
    return error;
  }
}

describe("the 404 document a notFound() in the browser asks for", () => {
  afterEach(() => {
    leaveFarmNotFoundPage();
    vi.unstubAllGlobals();
  });

  it.each([
    ["/", "/__farm_not_found/"],
    ["/products/9", "/products/9/__farm_not_found"],
    // A server that redirects to add or drop the slash would lose the segment.
    ["/products/9/", "/products/9/__farm_not_found/"],
  ])("is at a URL of its own below %s", (pathname, asked) => {
    expect(toFarmNotFoundPathname(pathname)).toBe(asked);
    expect(readFarmNotFoundPathname(asked)).toBe(pathname);
    expect(readFarmNotFoundPathname(pathname)).toBeNull();
  });

  it("does not take a page for one", () => {
    expect(readFarmNotFoundPathname("/docs/__farm_not_found/usage")).toBeNull();
    expect(readFarmNotFoundPathname("/docs/my__farm_not_found")).toBeNull();
  });

  it("shows the page's own URL, and is not asked for again until a navigation", () => {
    const replace = vi.fn();
    const location = { pathname: "/products/9", search: "?from=mail", hash: "#top", replace };
    vi.stubGlobal("location", location);
    const error = thrownBy(notFound);
    expect(followFarmNavigationControl(error)).not.toBeNull();
    expect(replace.mock.calls).toEqual([["/products/9/__farm_not_found?from=mail#top"]]);

    const replaceState = vi.fn();
    const run = (pathname: string) =>
      new Function(
        "window",
        "location",
        "history",
        FARM_NOT_FOUND_LOCATION_SCRIPT.replace(/<\/?script>/g, ""),
      )(window, { ...location, pathname }, { state: null, replaceState });
    // A 404 a server answers on its own, from a file that has the script.
    run("/products/9");
    expect(replaceState).not.toHaveBeenCalled();
    run("/products/9/__farm_not_found");
    expect(replaceState.mock.calls).toEqual([[null, "", "/products/9?from=mail#top"]]);

    // The not-found page calls notFound() itself: that would load it forever.
    expect(followFarmNavigationControl(error)).toBeNull();
    expect(replace).toHaveBeenCalledTimes(1);
    leaveFarmNotFoundPage();
    expect(followFarmNavigationControl(error)).not.toBeNull();
  });
});
