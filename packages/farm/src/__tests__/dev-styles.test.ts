// @vitest-environment node

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { RouteManager } from "../routing/route-manager";
import { collectDevStylesheetUrls } from "../server/dev-styles";
import { ServerRenderer } from "../server/renderer";

describe("collectDevStylesheetUrls", () => {
  it("collects JS-imported stylesheets, skipping what the shell already links", () => {
    const urls = collectDevStylesheetUrls([
      { id: "/src/app/globals.css", url: "/src/app/globals.css" },
      {
        id: "/node_modules/@fontsource-variable/geist/index.css",
        url: "/node_modules/@fontsource-variable/geist/index.css",
      },
      {
        id: "/node_modules/@fontsource-variable/geist-mono/index.css",
        url: "/node_modules/@fontsource-variable/geist-mono/index.css",
      },
      { id: "/src/app/layout.tsx", url: "/src/app/layout.tsx" },
      { id: "/src/components/chart.ts", url: "/src/components/chart.ts" },
    ]);
    expect(urls).toEqual([
      "/node_modules/@fontsource-variable/geist-mono/index.css",
      "/node_modules/@fontsource-variable/geist/index.css",
    ]);
  });

  it("dedupes query variants and keeps output deterministic", () => {
    const urls = collectDevStylesheetUrls([
      { id: "/src/styles/vendor.css?v=1", url: "/src/styles/vendor.css?v=1" },
      { id: "/src/styles/vendor.css", url: "/src/styles/vendor.css" },
      { id: "/src/styles/app.scss", url: "/src/styles/app.scss" },
      { id: "/src/app/globals.css?direct", url: "/src/app/globals.css?direct" },
    ]);
    expect(urls).toEqual(["/src/styles/app.scss", "/src/styles/vendor.css"]);
  });

  it("excludes CSS modules unless asked, and non-rooted or missing urls", () => {
    const urls = collectDevStylesheetUrls([
      { id: "/src/button.module.css", url: "/src/button.module.css" },
      { id: "virtual:whatever.css", url: null },
      { id: "/abs/outside.css", url: "outside.css" },
    ]);
    expect(urls).toEqual([]);
  });

  it("leaves a component's style blocks to the component", () => {
    const urls = collectDevStylesheetUrls(
      [
        "/src/App.vue?vue&type=style&index=0&lang.css",
        "/src/App.vue?vue&type=style&index=1&lang.module.css",
        "/src/App.svelte?svelte&type=style&lang.css",
      ].map((id) => ({ id, url: id })),
      undefined,
      { cssModules: true },
    );
    expect(urls).toEqual([]);
  });

  it("links a CSS module as its compiled stylesheet", () => {
    const urls = collectDevStylesheetUrls(
      [
        { id: "/src/badge.module.css", url: "/src/badge.module.css" },
        { id: "/src/badge.module.css?direct", url: "/src/badge.module.css?direct" },
        { id: "/src/page.css", url: "/src/page.css" },
      ],
      undefined,
      { cssModules: true },
    );
    expect(urls).toEqual(["/src/badge.module.css?direct", "/src/page.css"]);
  });
});

describe("ServerRenderer dev stylesheet cache", () => {
  const createRenderer = (viteServer: any) => {
    const config = {
      root: process.cwd(),
      srcDir: "src",
      outDir: ".farm",
      renderer: "react",
      security: {},
    } as any;
    const routeManager = new RouteManager(config);
    return new ServerRenderer(config, routeManager, undefined, viteServer);
  };

  it("caches module-graph scans when a watcher is present and invalidates on graph growth, watcher events, and globalHref changes", () => {
    const watcher = new EventEmitter();
    const idToModuleMap = new Map<string, { id: string; url: string }>([
      ["/src/app/globals.css", { id: "/src/app/globals.css", url: "/src/app/globals.css" }],
      ["/src/app/page.tsx", { id: "/src/app/page.tsx", url: "/src/app/page.tsx" }],
      ["/src/styles/theme.css", { id: "/src/styles/theme.css", url: "/src/styles/theme.css" }],
    ]);
    const valuesSpy = vi.spyOn(idToModuleMap, "values");
    const renderer = createRenderer({
      watcher,
      moduleGraph: { idToModuleMap },
    }) as any;

    expect(renderer.collectDevStyleHrefs("/src/app/globals.css")).toEqual([
      "/src/styles/theme.css",
    ]);
    expect(valuesSpy).toHaveBeenCalledTimes(1);

    // Steady-state repeat requests reuse the cached href list without scanning the graph.
    expect(renderer.collectDevStyleHrefs("/src/app/globals.css")).toEqual([
      "/src/styles/theme.css",
    ]);
    expect(valuesSpy).toHaveBeenCalledTimes(1);

    // Loading a newly imported stylesheet grows the module graph and invalidates immediately.
    idToModuleMap.set("/src/styles/card.module.css", {
      id: "/src/styles/card.module.css",
      url: "/src/styles/card.module.css",
    });
    expect(renderer.collectDevStyleHrefs("/src/app/globals.css")).toEqual([
      "/src/styles/card.module.css?direct",
      "/src/styles/theme.css",
    ]);
    expect(valuesSpy).toHaveBeenCalledTimes(2);

    // Same-size replacement accompanied by a watcher event invalidates immediately.
    idToModuleMap.delete("/src/styles/theme.css");
    idToModuleMap.set("/src/styles/dark.css", {
      id: "/src/styles/dark.css",
      url: "/src/styles/dark.css",
    });
    watcher.emit("change", "/src/styles/dark.css");
    expect(renderer.collectDevStyleHrefs("/src/app/globals.css")).toEqual([
      "/src/styles/card.module.css?direct",
      "/src/styles/dark.css",
    ]);
    expect(valuesSpy).toHaveBeenCalledTimes(3);

    // Changing globalHref recomputes cleanly without returning stale exclusions.
    expect(renderer.collectDevStyleHrefs("/src/styles/dark.css")).toEqual([
      "/src/app/globals.css",
      "/src/styles/card.module.css?direct",
    ]);
    expect(valuesSpy).toHaveBeenCalledTimes(4);
  });

  it("does not cache when the Vite server exposes no watcher", () => {
    const idToModuleMap = new Map<string, { id: string; url: string }>([
      ["/src/styles/a.css", { id: "/src/styles/a.css", url: "/src/styles/a.css" }],
    ]);
    const renderer = createRenderer({
      moduleGraph: { idToModuleMap },
    }) as any;

    expect(renderer.collectDevStyleHrefs("/src/app/globals.css")).toEqual(["/src/styles/a.css"]);

    // Same-size in-place swap without a watcher is observed immediately.
    idToModuleMap.delete("/src/styles/a.css");
    idToModuleMap.set("/src/styles/b.css", { id: "/src/styles/b.css", url: "/src/styles/b.css" });
    expect(renderer.collectDevStyleHrefs("/src/app/globals.css")).toEqual(["/src/styles/b.css"]);
  });
});
