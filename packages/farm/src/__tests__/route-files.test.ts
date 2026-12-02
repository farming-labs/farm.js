// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  getPolyrouteRouteDeclarationFileName,
  hasPolyroutePluginOption,
  isPolyrouteRouteDeclarationFileName,
} from "../api/route-files";

describe("hasPolyroutePluginOption", () => {
  it("finds Polyroute in vite.plugins as farm.config writes it", async () => {
    const polyroute = { name: "polyroute" };
    const other = { name: "other" };

    await expect(hasPolyroutePluginOption([other, polyroute])).resolves.toBe(true);
    await expect(hasPolyroutePluginOption([false, null, [other, [polyroute]]])).resolves.toBe(true);
    await expect(hasPolyroutePluginOption([Promise.resolve([polyroute])])).resolves.toBe(true);
  });

  it("is false without Polyroute", async () => {
    await expect(hasPolyroutePluginOption(undefined)).resolves.toBe(false);
    await expect(hasPolyroutePluginOption([])).resolves.toBe(false);
    await expect(
      hasPolyroutePluginOption([{ name: "polyroute:helper" }, Promise.resolve(false)]),
    ).resolves.toBe(false);
  });
});

it("names each route's TypeScript declaration file", () => {
  expect(["route.rs", "route.go", "route.py"].map(getPolyrouteRouteDeclarationFileName)).toEqual([
    "route.d.rs.ts",
    "route.d.go.ts",
    "route.d.py.ts",
  ]);
  for (const name of ["route.d.rs.ts", "route.d.go.ts", "route.d.py.ts"]) {
    expect(isPolyrouteRouteDeclarationFileName(name)).toBe(true);
  }
  for (const name of ["route.ts", "route.d.ts", "route.rs.d.ts", "route.d.rb.ts"]) {
    expect(isPolyrouteRouteDeclarationFileName(name)).toBe(false);
  }
});
