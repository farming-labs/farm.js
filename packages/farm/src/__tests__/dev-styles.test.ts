// @vitest-environment node

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { RouteManager } from "../routing/route-manager";
import {
  collectDevStylesheets,
  collectDevStylesheetUrls,
  type DevStyleModule,
} from "../server/dev-styles";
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

  it("links a component's style blocks by the address its compiler imports", () => {
    const card = { id: "/app/src/Card.vue", url: "/src/Card.vue" };
    const block = (query: string, importers: DevStyleModule[] = [card]) => ({
      id: `/app/src/Card.vue?${query}`,
      url: `/src/Card.vue?${query}`,
      importers,
    });
    const scoped = "vue&type=style&index=0&scoped=7a7a37b1&lang.css";
    const named = "vue&type=style&index=1&module=true&lang.module.css";
    const svelte = {
      id: "/app/src/Tag.svelte?svelte&type=style&lang.css",
      url: "/src/Tag.svelte?svelte&type=style&lang.css",
      importers: [{ id: "/app/src/Tag.svelte" }],
    };
    const stylesheets = collectDevStylesheets([
      card,
      block(scoped),
      block(named),
      svelte,
      // An edit took this block out of the component.
      block("vue&type=style&index=2&lang.css", []),
      // The request of the document's link.
      block(`direct&${scoped}`),
      block("vue&type=script&setup=true&lang.ts"),
    ]);
    // Vite's client knows a stylesheet by its module id, and leaves one the document links alone.
    expect(stylesheets).toEqual([
      { href: `/src/Card.vue?${scoped}`, id: `/app/src/Card.vue?${scoped}` },
      { href: `/src/Card.vue?${named}`, id: `/app/src/Card.vue?${named}` },
      { href: svelte.url, id: svelte.id },
    ]);
  });

  it("leaves out a stylesheet the app only reads or links itself", () => {
    const urls = collectDevStylesheetUrls(
      [
        "/src/email.css?inline",
        "/src/source.css?raw",
        "/src/print.css?url",
        // The request of the app's own <link href={printCss}>.
        "/src/print.css?direct",
        "/src/widget.module.css?inline",
        // Imported both ways.
        "/src/card.css?inline",
        "/src/card.css",
      ].map((id) => ({ id, url: id })),
      undefined,
      { cssModules: true },
    );
    expect(urls).toEqual(["/src/card.css"]);

    // Vite has a module without the query as well where another one watches the file.
    const file = (id: string, importers: DevStyleModule[] = []): DevStyleModule => ({
      id,
      url: id,
      file: id.split("?")[0],
      importers,
    });
    const listed = file("\0virtual:vite-rsc/css?type=ssr&id=%2Fsrc%2Fcard.tsx&lang.js");
    expect(
      collectDevStylesheetUrls([
        file("/src/source.css", [file("/src/source.css?raw"), listed]),
        file("/src/card.css", [file("/src/card.css?raw"), listed, file("/src/card.tsx")]),
      ]),
    ).toEqual(["/src/card.css"]);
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

describe("the order of dev stylesheets", () => {
  /** Vite's nodes for these files, each with what it imports, listed by name. */
  function graph(files: Record<string, string[]>): DevStyleModule[] {
    const nodes = new Map<string, DevStyleModule & { importedModules: DevStyleModule[] }>();
    const node = (id: string) => {
      const file = id.split("?")[0]!;
      const existing = nodes.get(id) ?? { id, url: id, file, importedModules: [] };
      nodes.set(id, existing);
      return existing;
    };
    for (const [id, imports] of Object.entries(files)) node(id).importedModules = imports.map(node);
    return [...nodes.values()].sort((a, b) => (a.id! < b.id! ? -1 : 1));
  }

  const modules = graph({
    "/src/app/layout.tsx": ["/node_modules/lib/styles.css", "/src/header.tsx", "/src/app/root.css"],
    "/src/header.tsx": ["/src/header.css", "/src/app/layout.tsx"],
    "/src/app/blog/layout.tsx": ["/src/app/blog/blog.css"],
    "/src/app/blog/page.tsx": ["/src/card.tsx", "/src/app/blog/list.module.css?used"],
    "/src/card.tsx": ["/src/card.css", "/src/header.css"],
    "/src/client.ts": ["/src/analytics.css"],
  });
  const routeFiles = [
    "/src/app/layout.tsx",
    "/src/app/blog/layout.tsx",
    "/src/app/blog/page.tsx",
    "/src/app/not-loaded/page.tsx",
  ];

  it("follows the layouts from the root down, then the pages, each in import order", () => {
    expect(collectDevStylesheetUrls(modules, undefined, { cssModules: true, routeFiles })).toEqual([
      "/node_modules/lib/styles.css",
      "/src/header.css",
      "/src/app/root.css",
      "/src/app/blog/blog.css",
      "/src/card.css",
      "/src/app/blog/list.module.css?direct",
      // No route imports it.
      "/src/analytics.css",
    ]);
  });

  it("names each stylesheet by its module id, which Vite's client looks a link up by", () => {
    expect(
      collectDevStylesheets(
        [
          { id: "/app/src/list.module.css?used", url: "/src/list.module.css?used" },
          { id: "/app/src/card.css", url: "/src/card.css" },
        ],
        undefined,
        { cssModules: true },
      ),
    ).toEqual([
      { href: "/src/card.css", id: "/app/src/card.css" },
      { href: "/src/list.module.css?direct", id: "/app/src/list.module.css" },
    ]);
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
