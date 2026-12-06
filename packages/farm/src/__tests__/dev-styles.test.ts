// @vitest-environment node

import { describe, expect, it } from "vitest";
import { collectDevStylesheetUrls } from "../server/dev-styles";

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
