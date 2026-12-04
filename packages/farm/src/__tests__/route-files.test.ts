// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  getPolyrouteRouteDeclarationFileName,
  hasPolyroutePluginOption,
  importsPolyrouteCoreModules,
  isPolyrouteRouteDeclarationFileName,
  usePolyrouteCoreModuleImports,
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

describe("usePolyrouteCoreModuleImports", () => {
  it("asks the loaded Polyroute to import its core modules", () => {
    const calls: unknown[] = [];
    const api = {
      setCoreModules(this: unknown, loading: string) {
        calls.push([this, loading]);
      },
    };
    expect(
      usePolyrouteCoreModuleImports([{ name: "other" }, { name: "polyroute", api } as never]),
    ).toBe(true);
    expect(calls).toEqual([[api, "import"]]);
  });

  it("reports a Polyroute release without the API, or no Polyroute", () => {
    expect(usePolyrouteCoreModuleImports([{ name: "polyroute" }])).toBe(false);
    expect(usePolyrouteCoreModuleImports([{ name: "polyroute", api: {} } as never])).toBe(false);
    expect(usePolyrouteCoreModuleImports([{ name: "other" }])).toBe(false);
    expect(usePolyrouteCoreModuleImports(undefined)).toBe(false);
  });
});

describe("importsPolyrouteCoreModules", () => {
  it("is true only for Cloudflare presets, whose Nitro output loads `.wasm?module` imports", () => {
    for (const preset of ["cloudflare", "cloudflare-pages", "cloudflare-module"]) {
      expect(importsPolyrouteCoreModules(preset)).toBe(true);
    }
    for (const preset of [
      "node-server",
      "vercel",
      "vercel-edge",
      "netlify",
      "netlify-edge",
      "bun",
    ]) {
      expect(importsPolyrouteCoreModules(preset)).toBe(false);
    }
  });
});
