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
  const declarations = ["route.d.rs.ts", "route.d.go.ts", "route.d.py.ts", "route.d.blood.ts"];
  expect(
    ["route.rs", "route.go", "route.py", "route.blood"].map(getPolyrouteRouteDeclarationFileName),
  ).toEqual(declarations);
  for (const name of declarations) {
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
      usePolyrouteCoreModuleImports(
        [{ name: "other" }, { name: "polyroute", api } as never],
        "cloudflare-module",
      ),
    ).toBe(true);
    expect(calls).toEqual([[api, "import"]]);
  });

  it("names the Cloudflare preset when Polyroute rejects importing its core modules", () => {
    // Polyroute 0.1.0-beta.5's rejection of `experimental.workers` with Worker module imports.
    const rejection = Object.assign(
      new Error(
        '`experimental.coreModules: "import"` is for runtimes without files, and `experimental.workers` starts worker threads from files, so they can\'t be combined. Remove one of them.',
      ),
      { code: "INVALID_OPTIONS" },
    );
    const api = {
      setCoreModules() {
        throw rejection;
      },
    };
    let thrown: unknown;
    try {
      usePolyrouteCoreModuleImports([{ name: "polyroute", api } as never], "cloudflare-module");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    const { message, cause } = thrown as Error;
    expect(message).toContain("For the cloudflare-module preset, Farm.js has Polyroute import");
    expect(message).toContain("remove them from polyroute() for Cloudflare builds");
    expect(message).toContain(`Polyroute reported: ${rejection.message}`);
    expect(cause).toBe(rejection);
  });

  it("reports a Polyroute release without the API, or no Polyroute", () => {
    expect(usePolyrouteCoreModuleImports([{ name: "polyroute" }], "cloudflare-module")).toBe(false);
    expect(
      usePolyrouteCoreModuleImports([{ name: "polyroute", api: {} } as never], "cloudflare-module"),
    ).toBe(false);
    expect(usePolyrouteCoreModuleImports([{ name: "other" }], "cloudflare-module")).toBe(false);
    expect(usePolyrouteCoreModuleImports(undefined, "cloudflare-module")).toBe(false);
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
