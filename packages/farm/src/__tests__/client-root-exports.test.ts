import { describe, expect, it } from "vitest";
import {
  createFarmClientRootModule,
  FARM_CLIENT_ROOT_ID,
  FARM_CLIENT_ROOT_MODULES,
  FARM_CLIENT_ROOT_NEUTRAL_ID,
  FARM_ROOT_NEUTRAL_ENTRY,
  loadFarmClientRoot,
} from "../client-root-exports";
import { getFarmClientOptimizeDepsInclude } from "../server/vite-config";
import { farmClientRootPlugin } from "../vite";

const sources: Record<string, () => Promise<Record<string, unknown>>> = {
  "@farm.js/core/client": () => import("../client"),
  "@farm.js/core/navigation": () => import("../navigation"),
  "@farm.js/core/font": () => import("../font"),
};

/** What the entries above are in an app whose renderer isn't React. */
const neutralSources: typeof sources = {
  "@farm.js/core/api/client": () => import("../api/client"),
  "@farm.js/core/navigation": () => import("../navigation-neutral"),
  "@farm.js/core/font": sources["@farm.js/core/font"]!,
};

const reExports = (source: string) =>
  [...source.matchAll(/^export \{ (.+) \} from "(.+)";$/gm)].map(([, names, entry]) => ({
    names: names!.split(", "),
    source: entry!,
  }));

describe("@farm.js/core in browser code", () => {
  it("exports what the root entry and its browser entries export", async () => {
    const root = (await import("../index")) as Record<string, unknown>;
    const exports = reExports(createFarmClientRootModule());
    expect(exports.map(({ source }) => source)).toEqual(FARM_CLIENT_ROOT_MODULES);
    for (const { names, source } of exports) {
      const entry = await sources[source]!();
      for (const name of names) {
        expect(entry[name], `${name} in ${source}`).toBeDefined();
        expect(root[name], `${name} in the root entry`).toBeDefined();
      }
    }
  });

  it("exports the same without React for another renderer, except Link", async () => {
    const exports = reExports(loadFarmClientRoot(FARM_CLIENT_ROOT_NEUTRAL_ID)!);
    expect(exports.map(({ source }) => source)).toEqual(Object.keys(neutralSources));
    for (const { names, source } of exports) {
      const entry = await neutralSources[source]!();
      for (const name of names) expect(entry[name], `${name} in ${source}`).toBeDefined();
    }
    const names = (all: typeof exports) => all.flatMap((entry) => entry.names).sort();
    expect([...names(exports), "Link"].sort()).toEqual(
      names(reExports(createFarmClientRootModule())),
    );
  });

  it("stands in for the root entry in the development browser only", () => {
    const { resolveId, load, apply, enforce } = farmClientRootPlugin() as {
      resolveId(this: object, id: string, importer: undefined, options: object): string | null;
      load(id: string): string | null;
      apply: string;
      enforce: string;
    };
    const resolve = (id: string, name: string) =>
      resolveId.call({ environment: { name } }, id, undefined, {});
    // Before Vite resolves the package, in development: a client build has its own plugin.
    expect([apply, enforce]).toEqual(["serve", "pre"]);
    expect(resolve("@farm.js/core", "client")).toBe(FARM_CLIENT_ROOT_ID);
    expect(resolve("@farm.js/core", "ssr")).toBeNull();
    expect(resolve(FARM_ROOT_NEUTRAL_ENTRY, "client")).toBe(FARM_CLIENT_ROOT_NEUTRAL_ID);
    expect(resolve(FARM_ROOT_NEUTRAL_ENTRY, "ssr")).toBeNull();
    expect(resolve("@farm.js/core/client", "client")).toBeNull();
    expect(load(FARM_CLIENT_ROOT_ID)).toBe(createFarmClientRootModule());
    expect(load("@farm.js/core")).toBeNull();
  });

  it("is pre-bundled before the first page, so Vite does not bundle again and reload it", () => {
    expect(getFarmClientOptimizeDepsInclude()).toEqual(
      expect.arrayContaining([...FARM_CLIENT_ROOT_MODULES]),
    );
  });
});
