// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { dropFarmPagesFetchedBefore, followFarmActionRedirect } from "../client/page-router";

afterEach(() => vi.unstubAllGlobals());

it("drops the pages a router fetched after calls that write, and needs no router", () => {
  dropFarmPagesFetchedBefore("POST");
  const clearCache = vi.fn();
  vi.stubGlobal("__FARM_SPA_ROUTER__", { clearCache });
  for (const method of ["GET", "head", "QUERY", "OPTIONS"]) dropFarmPagesFetchedBefore(method);
  expect(clearCache).not.toHaveBeenCalled();
  for (const method of ["POST", "put", "PATCH", "DELETE"]) dropFarmPagesFetchedBefore(method);
  expect(clearCache).toHaveBeenCalledTimes(4);
});

it("drops them before it follows an action's redirect", async () => {
  const steps: string[] = [];
  vi.stubGlobal("__FARM_SPA_ROUTER__", {
    clearCache: () => void steps.push("dropped"),
    navigate: async (href: string) => void steps.push(href),
  });
  await followFarmActionRedirect("/list");
  expect(steps).toEqual(["dropped", "/list"]);
});

it("follows a redirect with a page load when the page has no router", () => {
  const assign = vi.fn();
  vi.stubGlobal("location", { href: "https://app.test/new", assign });
  void followFarmActionRedirect("/list");
  void followFarmActionRedirect("javascript:alert(1)");
  expect(assign.mock.calls).toEqual([["https://app.test/list"]]);
});
