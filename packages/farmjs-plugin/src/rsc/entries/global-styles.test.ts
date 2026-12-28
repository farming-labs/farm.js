import React from "react";
import { describe, expect, it } from "vitest";
import type { EntryContext } from "../types.js";
import { generateClientEntry } from "./client.js";
import { generateRscEntry } from "./rsc.js";
import { generateSsrEntry } from "./ssr.js";

const context: EntryContext = {
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  routesDir: "app",
  globalCssPath: "/src/app/globals.css",
  actionsEnabled: false,
  serverActions: { allowedOrigins: [], bodySizeLimit: 1000 },
  deploymentId: "global-styles",
  debug: false,
};

describe("the global stylesheet of RSC pages", () => {
  it("is the first one a build's server stylesheet contains, imported by a layout or not", () => {
    const entry = generateRscEntry(context);
    const globalStyles = entry.indexOf(
      'import.meta.glob("/src/app/globals.css", { eager: true });',
    );
    expect(globalStyles).toBeGreaterThan(-1);
    expect(entry.indexOf("import.meta.glob(")).toBe(globalStyles);
    // Every page links that stylesheet, also in an app without a globals.css.
    for (const globalCssPath of [context.globalCssPath, undefined]) {
      expect(generateRscEntry({ ...context, globalCssPath })).toContain(
        "const farmGlobalStyles = import.meta.viteRsc.loadCss();",
      );
    }
    // The browser build does not write a second copy.
    expect(generateClientEntry(context)).not.toContain("globals.css");
  });

  it("has its own link in development, which a layout that imports it shares", () => {
    const styles = (globalCssPath: string | undefined) => {
      const entry = generateRscEntry({ ...context, globalCssPath, development: true });
      expect(entry).not.toContain("import.meta.viteRsc.loadCss()");
      const start = entry.indexOf("const farmGlobalStyles = ");
      expect(start).toBeGreaterThan(-1);
      return new Function(
        "React",
        `${entry.slice(start, entry.indexOf(";\n", start) + 1)} return farmGlobalStyles;`,
      )(React);
    };
    // React renders one <link> for one URL. @vitejs/plugin-rsc links a layout's CSS with this
    // precedence, so the two are in one group and the first one rendered leads it.
    expect(styles("/src/app/globals.css")).toMatchObject({
      type: "link",
      props: {
        rel: "stylesheet",
        href: "/src/app/globals.css",
        precedence: "vite-rsc/importer-resources",
      },
    });
    expect(styles(undefined)).toBeNull();
  });

  it("leaves the HTML renderer only the stylesheets of the browser entry", () => {
    for (const development of [false, true]) {
      const entry = generateSsrEntry({ ...context, development });
      expect(entry).not.toContain("/src/app/globals.css");
      const tags = (stylesheets: string) => {
        const start = entry.indexOf("function escapeHtmlAttribute(");
        const code = entry.slice(
          start,
          entry.indexOf("// The client reads its deployment ID", start),
        );
        return new Function("CLIENT_ENTRY_STYLESHEETS", `${code}; return cssLinkTags;`)(
          stylesheets,
        );
      };
      expect(tags("__FARM_CLIENT_ENTRY_STYLESHEETS__")).toBe("");
      expect(tags(["/a.css", '/b.css?"&'] as never)).toBe(
        '<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css?&quot;&amp;">',
      );
    }
  });
});
