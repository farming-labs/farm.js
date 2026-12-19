import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rolldown } from "rolldown";
import { describe, expect, it, vi } from "vitest";
import { createFarmClientChunksPlugin } from "../nitro/client-chunks";
import {
  collectFarmClientModulePreloads,
  createFarmClientModulePreloadPlugin,
  encodeFarmClientModulePreloads,
  readFarmClientModulePreloads,
  type FarmClientModulePreloadManifest,
} from "../nitro/client-module-preloads";

const root = path.resolve("/app");
const chunk = (
  fileName: string,
  imports: string[] = [],
  extra: { entry?: string; module?: string } = {},
) => ({
  type: "chunk",
  fileName,
  imports,
  ...(extra.entry ? { isEntry: true, name: extra.entry } : {}),
  ...(extra.module ? { isDynamicEntry: true, facadeModuleId: extra.module } : {}),
});

describe("client module preloads", () => {
  const bundle = {
    "farm-client-h1.js": chunk("farm-client-h1.js", ["chunks/react.js", "chunks/app.js"], {
      entry: "farm-client",
    }),
    "chunks/react.js": chunk("chunks/react.js"),
    "chunks/app.js": chunk("chunks/app.js", [
      "chunks/react.js",
      "chunks/util.js",
      "farm-client-h1.js",
    ]),
    "chunks/util.js": chunk("chunks/util.js"),
    "chunks/page.js": chunk("chunks/page.js", ["chunks/react.js", "chunks/chart.js"], {
      module: path.join(root, "src/app/page.tsx"),
    }),
    "chunks/chart.js": chunk("chunks/chart.js", ["chunks/util.js", "chunks/icons.js"]),
    "chunks/icons.js": chunk("chunks/icons.js"),
    "chunks/counter.js": chunk("chunks/counter.js", ["chunks/icons.js"], {
      module: `${path.join(root, "src/counter.tsx")}?v=1`,
    }),
    "chunks/virtual.js": chunk("chunks/virtual.js", [], { module: "\0virtual:thing" }),
    "farm-client.css": { type: "asset" },
  };

  it("lists the entry's static imports, and each dynamic module's chunks outside them", () => {
    const manifest = collectFarmClientModulePreloads(bundle, { root, entryName: "farm-client" })!;
    const files = (indexes: number[]) => indexes.map((index) => manifest.files[index]);
    expect(files(manifest.entry)).toEqual(["chunks/react.js", "chunks/app.js", "chunks/util.js"]);
    expect(Object.keys(manifest.modules).sort()).toEqual(["/src/app/page.tsx", "/src/counter.tsx"]);
    expect(files(manifest.modules["/src/app/page.tsx"]!)).toEqual([
      "chunks/page.js",
      "chunks/chart.js",
      "chunks/icons.js",
    ]);
    expect(files(manifest.modules["/src/counter.tsx"]!)).toEqual([
      "chunks/counter.js",
      "chunks/icons.js",
    ]);
    expect(manifest.router).toEqual([]);
  });

  it("lists each module's stylesheets, its imports' first, leaving out the entry's", () => {
    const withCss = (output: object, ...css: string[]) => ({
      ...output,
      viteMetadata: { importedCss: new Set(css) },
    });
    const manifest = collectFarmClientModulePreloads(
      {
        ...bundle,
        "chunks/util.js": withCss(bundle["chunks/util.js"], "assets/util-h1.css"),
        "chunks/page.js": withCss(bundle["chunks/page.js"], "assets/page-h1.css"),
        "chunks/chart.js": withCss(bundle["chunks/chart.js"], "assets/chart-h1.css"),
        "chunks/icons.js": withCss(bundle["chunks/icons.js"], "assets/icons-h1.css"),
      },
      { root, entryName: "farm-client" },
    )!;
    const files = (indexes: number[]) => indexes.map((index) => manifest.files[index]);
    // util.js is one of the entry's chunks: its CSS is in farm-client.css.
    expect(files(manifest.styles!["/src/app/page.tsx"]!)).toEqual([
      "assets/icons-h1.css",
      "assets/chart-h1.css",
      "assets/page-h1.css",
    ]);
    expect(files(manifest.styles!["/src/counter.tsx"]!)).toEqual(["assets/icons-h1.css"]);
  });

  it("collects JS before imports and CSS after them in one visit per chunk", () => {
    const imports = vi.fn(() => ["page.js", "shared.js", "external.js"]);
    const manifest = collectFarmClientModulePreloads(
      {
        "entry.js": chunk("entry.js", ["base.js"], { entry: "farm-client" }),
        "base.js": {
          ...chunk("base.js"),
          viteMetadata: { importedCss: new Set(["base.css"]) },
        },
        "page.js": {
          ...chunk("page.js", ["left.js", "right.js", "base.js"], {
            module: path.join(root, "page.tsx"),
          }),
          viteMetadata: { importedCss: new Set(["page.css"]) },
        },
        "left.js": {
          ...chunk("left.js"),
          get imports() {
            return imports();
          },
          viteMetadata: { importedCss: new Set(["left.css"]) },
        },
        "right.js": {
          ...chunk("right.js", ["shared.js"]),
          viteMetadata: { importedCss: new Set(["common.css", "right.css"]) },
        },
        "shared.js": {
          ...chunk("shared.js"),
          viteMetadata: { importedCss: new Set(["common.css"]) },
        },
      },
      { root, entryName: "farm-client" },
    )!;
    expect(manifest.modules["/page.tsx"]!.map((i) => manifest.files[i])).toEqual([
      "page.js",
      "left.js",
      "shared.js",
      "right.js",
    ]);
    expect(manifest.styles!["/page.tsx"]!.map((i) => manifest.files[i])).toEqual([
      "common.css",
      "left.css",
      "right.css",
      "page.css",
    ]);
    expect(imports).toHaveBeenCalledTimes(1);
  });

  it("records no stylesheets when the build keeps CSS in one file", () => {
    const manifest = collectFarmClientModulePreloads(bundle, { root, entryName: "farm-client" })!;
    expect(manifest.styles).toBeUndefined();
  });

  it("lists the router modules' chunks and their static imports outside the entry's", () => {
    const router = path.join(root, ".farm/tmp/client-entry-1/farm-client-router.tsx");
    const routes = path.join(root, ".farm/tmp/client-entry-1/farm-client-routes.tsx");
    const manifest = collectFarmClientModulePreloads(
      {
        ...bundle,
        "chunks/router.js": chunk("chunks/router.js", ["chunks/react.js", "chunks/nav.js"], {
          module: router,
        }),
        "chunks/nav.js": chunk("chunks/nav.js"),
        "chunks/routes.js": chunk("chunks/routes.js", ["chunks/nav.js"], {
          module: `${routes}?v=1`,
        }),
      },
      {
        root,
        entryName: "farm-client",
        routerModules: [router, routes, path.join(root, "src/missing.tsx")],
      },
    )!;
    expect(manifest.router.map((index) => manifest.files[index])).toEqual([
      "chunks/router.js",
      "chunks/nav.js",
      "chunks/routes.js",
    ]);
  });

  it("searches shared chunks once for runtime modules and prefers dynamic facades", () => {
    const router = path.join(root, "router.ts");
    const render = path.join(root, "render.ts");
    const layout = path.join(root, "layout.ts");
    const sharedIds = vi.fn(() => [router, render, layout + "?v=1"]);
    const manifest = collectFarmClientModulePreloads(
      {
        "entry.js": { ...chunk("entry.js", [], { entry: "farm-client" }), moduleIds: [router] },
        "shared.js": {
          ...chunk("shared.js"),
          get moduleIds() {
            return sharedIds();
          },
        },
        "later.js": { ...chunk("later.js"), moduleIds: [layout] },
        "render.js": chunk("render.js", [], { module: render + "?v=2" }),
      },
      {
        root,
        entryName: "farm-client",
        rendererModules: [render],
        routerModules: [router, path.join(root, "absent.ts")],
        rootModules: [layout],
      },
    )!;
    const files = (indexes: number[] = []) => indexes.map((i) => manifest.files[i]);
    expect(files(manifest.renderer)).toEqual(["render.js"]);
    expect(files(manifest.router)).toEqual(["shared.js"]);
    expect(files(manifest.root)).toEqual(["shared.js"]);
    expect(sharedIds).toHaveBeenCalledTimes(1);
  });

  it("skips shared module lists when every runtime has a dynamic entry", () => {
    const router = path.join(root, "router.ts");
    const manifest = collectFarmClientModulePreloads(
      {
        "entry.js": chunk("entry.js", [], { entry: "farm-client" }),
        "shared.js": {
          ...chunk("shared.js"),
          get moduleIds(): string[] {
            throw new Error("Unexpected shared module scan");
          },
        },
        "router.js": chunk("router.js", [], { module: router }),
      },
      { root, entryName: "farm-client", routerModules: [router] },
    )!;
    expect(manifest.router.map((i) => manifest.files[i])).toEqual(["router.js"]);
  });

  it("lists the renderer modules' chunks and their static imports outside the entry's", () => {
    const reactDom = path.join(root, "node_modules/react-dom/client.js");
    const islands = path.join(root, "node_modules/@farm.js/core/dist/internal/islands-runtime.mjs");
    const manifest = collectFarmClientModulePreloads(
      {
        ...bundle,
        "chunks/client.js": chunk("chunks/client.js", ["chunks/react.js", "chunks/scheduler.js"], {
          module: reactDom,
        }),
        "chunks/scheduler.js": chunk("chunks/scheduler.js"),
        "chunks/islands-runtime.js": chunk(
          "chunks/islands-runtime.js",
          ["chunks/client.js", "chunks/islx.js"],
          { module: islands },
        ),
        "chunks/islx.js": chunk("chunks/islx.js", ["chunks/react.js"]),
      },
      { root, entryName: "farm-client", rendererModules: [reactDom, islands] },
    )!;
    expect(manifest.renderer!.map((index) => manifest.files[index])).toEqual([
      "chunks/client.js",
      "chunks/scheduler.js",
      "chunks/islands-runtime.js",
      "chunks/islx.js",
    ]);
    // An entry that imports its renderer statically has none to list.
    expect(
      collectFarmClientModulePreloads(bundle, { root, entryName: "farm-client" })!.renderer,
    ).toBeUndefined();
  });

  it("lists the root module's chunks, also from a common chunk that holds it without a facade", () => {
    const rootModule = path.join(root, ".farm/tmp/client-entry-1/farm-client-root.tsx");
    const manifest = collectFarmClientModulePreloads(
      {
        ...bundle,
        // The router imports it by name too, so the bundler can merge it into a shared chunk.
        "chunks/shared.js": {
          ...chunk("chunks/shared.js", ["chunks/react.js", "chunks/layout.js"]),
          moduleIds: [path.join(root, "src/search-params.ts"), `${rootModule}?v=1`],
        },
        "chunks/layout.js": chunk("chunks/layout.js", ["chunks/util.js"]),
      },
      { root, entryName: "farm-client", rootModules: [rootModule] },
    )!;
    expect(manifest.root!.map((index) => manifest.files[index])).toEqual([
      "chunks/shared.js",
      "chunks/layout.js",
    ]);
    expect(
      collectFarmClientModulePreloads(bundle, { root, entryName: "farm-client" })!.root,
    ).toBeUndefined();
  });

  it("lists the server trees' chunks outside the entry's and the renderer's", async () => {
    const reactDom = path.join(root, "node_modules/react-dom/client.js");
    const serverTrees = path.join(
      root,
      "node_modules/@farm.js/core/dist/internal/islands-server-tree.mjs",
    );
    const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "farm-preloads-"));
    try {
      const plugin = createFarmClientModulePreloadPlugin({
        root,
        buildDir,
        entryName: "farm-client",
        rendererImports: ["react-dom/client"],
        serverTreeImports: ["@farm.js/core/internal/islands-server-tree"],
        rendererImporter: path.join(root, ".farm/tmp/client-entry-1/farm-client.tsx"),
      });
      const resolved: Record<string, string> = {
        "react-dom/client": reactDom,
        "@farm.js/core/internal/islands-server-tree": serverTrees,
      };
      await plugin.generateBundle.call(
        { resolve: async (source: string) => (resolved[source] ? { id: resolved[source] } : null) },
        undefined,
        {
          ...bundle,
          "chunks/client.js": chunk("chunks/client.js", ["chunks/react.js"], { module: reactDom }),
          "chunks/server-tree.js": chunk(
            "chunks/server-tree.js",
            ["chunks/revive.js", "chunks/client.js"],
            { module: serverTrees },
          ),
          "chunks/revive.js": chunk("chunks/revive.js", ["chunks/react.js"]),
        },
      );
      const manifest = (await readFarmClientModulePreloads(buildDir))!;
      expect(manifest.serverTrees!.map((index) => manifest.files[index])).toEqual([
        "chunks/server-tree.js",
        "chunks/revive.js",
      ]);
    } finally {
      fs.rmSync(buildDir, { recursive: true, force: true });
    }
    // A build without server trees has none to list.
    expect(
      collectFarmClientModulePreloads(bundle, { root, entryName: "farm-client" })!.serverTrees,
    ).toBeUndefined();
  });

  it("lists the action client's chunks outside the entry's and the renderer's", () => {
    const reactDom = path.join(root, "node_modules/react-dom/client.js");
    const actions = path.join(
      root,
      "node_modules/@farm.js/core/dist/internal/islands-action-client.mjs",
    );
    const manifest = collectFarmClientModulePreloads(
      {
        ...bundle,
        "chunks/client.js": chunk("chunks/client.js", ["chunks/react.js", "chunks/scheduler.js"], {
          module: reactDom,
        }),
        "chunks/scheduler.js": chunk("chunks/scheduler.js"),
        "chunks/actions.js": chunk(
          "chunks/actions.js",
          ["chunks/react.js", "chunks/scheduler.js", "chunks/query-cache.js"],
          { module: actions },
        ),
        "chunks/query-cache.js": chunk("chunks/query-cache.js"),
      },
      { root, entryName: "farm-client", rendererModules: [reactDom], actionModules: [actions] },
    )!;
    expect(manifest.actions!.map((index) => manifest.files[index])).toEqual([
      "chunks/actions.js",
      "chunks/query-cache.js",
    ]);
    // A build without islands mode's action client has none to list.
    expect(
      collectFarmClientModulePreloads(bundle, { root, entryName: "farm-client" })!.actions,
    ).toBeUndefined();
  });

  it("marks the chunks an entry runs before its own code", () => {
    // Under Rolldown's strict execution order the runtime is a chunk of its own. An entry whose code
    // is too large to copy into it is a stub that runs the chunk holding the entry module.
    const entryModule = path.join(root, ".farm/tmp/client-entry-1/farm-client-entry.tsx");
    const layout = path.join(root, "src/app/layout.tsx");
    const runtime = {
      ...chunk("chunks/rolldown-runtime.js"),
      moduleIds: ["\0rolldown/runtime.js"],
    };
    const react = { ...chunk("chunks/react.js"), moduleIds: ["/app/node_modules/react.js"] };
    const entryCode = (input: Record<string, { type: string }>) => {
      const manifest = collectFarmClientModulePreloads(input, { root, entryName: "farm-client" })!;
      const files = (indexes: number[] = []) => indexes.map((index) => manifest.files[index]);
      return {
        entry: files(manifest.entry),
        entryCode: manifest.entryCode && files(manifest.entryCode),
      };
    };
    expect(
      entryCode({
        "farm-client-h1.js": {
          ...chunk("farm-client-h1.js", ["chunks/farm-client-entry.js"], { entry: "farm-client" }),
          facadeModuleId: entryModule,
          moduleIds: [],
        },
        "chunks/farm-client-entry.js": {
          ...chunk("chunks/farm-client-entry.js", [
            "chunks/rolldown-runtime.js",
            "chunks/react.js",
          ]),
          moduleIds: [layout, entryModule],
        },
        "chunks/rolldown-runtime.js": runtime,
        "chunks/react.js": react,
      }),
    ).toEqual({
      entry: ["chunks/farm-client-entry.js", "chunks/rolldown-runtime.js", "chunks/react.js"],
      entryCode: ["chunks/farm-client-entry.js", "chunks/rolldown-runtime.js"],
    });
    // An entry that holds its own code runs only the runtime first.
    expect(
      entryCode({
        "farm-client-h1.js": {
          ...chunk("farm-client-h1.js", ["chunks/rolldown-runtime.js", "chunks/react.js"], {
            entry: "farm-client",
          }),
          facadeModuleId: entryModule,
          moduleIds: [layout, entryModule],
        },
        "chunks/rolldown-runtime.js": runtime,
        "chunks/react.js": react,
      }).entryCode,
    ).toEqual(["chunks/rolldown-runtime.js"]);
    // A bundle that doesn't list chunk modules has none.
    expect(entryCode(bundle).entryCode).toBeUndefined();
  });

  it("lists a module the client imports from a common chunk without a facade", async () => {
    // Under strict execution order, which copying small chunks turns on, a module imported
    // dynamically and also statically by another dynamic import lands in a common chunk without a
    // facade: the client imports that chunk and initializes the module.
    const dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "farm-preloads-facadeless-")),
    );
    try {
      const write = (file: string, code: string) => fs.writeFileSync(path.join(dir, file), code);
      write(
        "farm-client.js",
        `globalThis.load = { theme: () => import("./theme.js"), later: () => import("./later.js") };`,
      );
      write("theme.js", `export const theme = "theme-${"x".repeat(5000)}";`);
      write(
        "later.js",
        `import { theme } from "./theme.js"; export const later = theme + "later";`,
      );
      const bundle = await rolldown({
        input: { "farm-client": path.join(dir, "farm-client.js") },
        preserveEntrySignatures: false,
        plugins: [
          createFarmClientModulePreloadPlugin({
            root: dir,
            buildDir: dir,
            entryName: "farm-client",
          }),
        ],
      });
      const { output } = await bundle.write({
        dir: path.join(dir, "out"),
        format: "es",
        codeSplitting: { experimentalInlineCommonChunks: { maxSize: 4096 } },
      });
      const themeChunk = output.find(
        (chunk) => chunk.type === "chunk" && chunk.moduleIds.includes(path.join(dir, "theme.js")),
      )!;
      expect(themeChunk.type === "chunk" && themeChunk.facadeModuleId).toBeNull();

      const manifest = (await readFarmClientModulePreloads(dir))!;
      const files = (indexes: number[] = []) => indexes.map((index) => manifest.files[index]);
      expect(files(manifest.modules["/theme.js"])).toEqual([themeChunk.fileName]);
      expect(files(manifest.modules["/later.js"])[0]).toMatch(/^later-/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a module the client imports dynamically in one chunk for its preloads", async () => {
    // `steps` is small enough to copy, the client imports it dynamically, and `hero` imports it
    // statically. `hero` is itself imported dynamically and by `page`, so neither has a facade.
    // Copied into `hero`, `steps` had two chunks, and documents preloaded `hero` and its imports
    // for it.
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-preloads-copied-")));
    try {
      const write = (file: string, code: string) => fs.writeFileSync(path.join(dir, file), code);
      write(
        "farm-client.js",
        `globalThis.load = { hero: () => import("./hero.js"), steps: () => import("./steps.js"), page: () => import("./page.js") };`,
      );
      write("steps.js", `export const steps = "steps-${"s".repeat(500)}";`);
      write(
        "hero.js",
        `import { steps } from "./steps.js"; export const hero = "hero-${"h".repeat(5000)}" + steps;`,
      );
      write("page.js", `import { hero } from "./hero.js"; export const page = "page" + hero;`);
      const bundle = await rolldown({
        input: { "farm-client": path.join(dir, "farm-client.js") },
        preserveEntrySignatures: false,
        plugins: [
          createFarmClientChunksPlugin({ inlineCommonChunks: true, islandsReact: false }),
          createFarmClientModulePreloadPlugin({
            root: dir,
            buildDir: dir,
            entryName: "farm-client",
          }),
        ],
      });
      const { output } = await bundle.write({ dir: path.join(dir, "out"), format: "es" });
      const holding = (module: string) =>
        output
          .filter(
            (chunk) => chunk.type === "chunk" && chunk.moduleIds.includes(path.join(dir, module)),
          )
          .map((chunk) => chunk.fileName);
      expect(holding("steps.js")).toEqual([expect.stringMatching(/^steps-/)]);

      const manifest = (await readFarmClientModulePreloads(dir))!;
      const files = (indexes: number[] = []) => indexes.map((index) => manifest.files[index]);
      expect(files(manifest.modules["/steps.js"])).toEqual(holding("steps.js"));
      // `hero` stays out of `page` too, and loads `steps` with it.
      expect(holding("hero.js")).toEqual([expect.stringMatching(/^hero-/)]);
      expect(files(manifest.modules["/hero.js"])).toEqual([
        ...holding("hero.js"),
        ...holding("steps.js"),
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns null without the entry", () => {
    expect(
      collectFarmClientModulePreloads(
        { "a.js": chunk("a.js", ["b.js"]) },
        { root, entryName: "farm-client" },
      ),
    ).toBeNull();
  });

  it("encodes a manifest that survives any string literal", () => {
    const manifest = { files: ["chunks/a$&'`\" .js"], entry: [0], router: [0], modules: {} };
    const encoded = encodeFarmClientModulePreloads(manifest);
    for (const quote of [`"`, `'`, "`"]) {
      // eslint-disable-next-line no-new-func
      const decoded = new Function(`return ${quote}${encoded}${quote};`)() as string;
      expect(JSON.parse(decoded)).toEqual(manifest);
    }
    expect(JSON.parse(encodeFarmClientModulePreloads(null))).toBeNull();
  });
});

// The production server emits these from a template literal, so the snippet is extracted from the
// source and un-escaped (\\ -> \, \` -> `, \$ -> $) before it runs as the server bundle runs it.
describe("the server's client module preloads", () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
    "utf8",
  );
  const start = source.search(/^const farmClient(?:Module|Entry)PreloadTags = /m);
  expect(start).toBeGreaterThan(-1);
  const bootStart = source.indexOf("function renderFarmClientBootPreloads(", start);
  const end = source.indexOf("\n}\n", bootStart);
  const create = (
    manifest: FarmClientModulePreloadManifest | null,
    security = {},
    escapeAttribute = (value: string) => value,
  ) =>
    new Function(
      "farmClientModulePreloads",
      "farmSecurityConfig",
      "escapeFarmHtmlAttribute",
      "FARM_DEFERRED_ISLAND_STRATEGY",
      `${source.slice(start, end + 2).replace(/\\([\\`$])/g, "$1")}
return {
  canDeferFarmRenderer,
  renderFarmClientModulePreloads,
  renderFarmClientBootPreloads,
  createFarmStreamedModulePreloads,
};`,
    )(manifest, security, escapeAttribute, /\sstrategy="(?:interaction|visible|idle)"/) as {
      canDeferFarmRenderer(
        markup: string | null,
        pageModule: string | string[] | undefined,
        navigation: boolean,
        hydratesRoot: boolean,
      ): boolean;
      renderFarmClientModulePreloads(
        markup: string | null,
        pageModule: string | undefined,
        navigation: boolean,
        hydratesRoot: boolean,
        deferRenderer?: boolean,
        listed?: Set<number>,
      ): string;
      createFarmStreamedModulePreloads(
        listed: Set<number>,
      ): (text: string, done: boolean) => string;
      renderFarmClientBootPreloads(
        markup: string | null,
        pageModule: string | undefined,
        root: string,
        rootStrategy: string,
        navigation: boolean,
      ): string;
    };
  const manifest = {
    files: [
      "chunks/react.js",
      "chunks/router.js",
      "chunks/react-dom.js",
      "chunks/root.js",
      "chunks/page.js",
    ],
    entry: [0],
    router: [1],
    renderer: [2],
    root: [3],
    modules: { "/src/app/page.tsx": [4] },
  };
  const { canDeferFarmRenderer, renderFarmClientModulePreloads, renderFarmClientBootPreloads } =
    create(manifest);
  const hrefs = (html: string) => [...html.matchAll(/href="\/([^"]+)"/g)].map((match) => match[1]);

  it("keeps the entry's imports on a complete page that renders no client content", () => {
    const html = "<main>Article</main>";
    const defer = canDeferFarmRenderer(html, undefined, false, false);
    expect(defer).toBe(true);
    expect(hrefs(renderFarmClientModulePreloads(html, undefined, false, false, defer))).toEqual([
      "chunks/react.js",
    ]);
    // The same bytes could be the opening of a stream, with islands still to come.
    expect(hrefs(renderFarmClientModulePreloads(html, undefined, false, false))).toContain(
      "chunks/react-dom.js",
    );
    expect(canDeferFarmRenderer(null, undefined, false, false)).toBe(false);
    expect(canDeferFarmRenderer(html, [], false, false)).toBe(true);
    expect(canDeferFarmRenderer(html, undefined, false, true)).toBe(false);
    expect(canDeferFarmRenderer(html, undefined, true, false)).toBe(false);
    expect(canDeferFarmRenderer(html, ["/src/layout.tsx"], false, false)).toBe(false);
    expect(canDeferFarmRenderer(html, "/src/page.tsx", false, false)).toBe(false);
  });

  it("does not offer a deferred preload without a manifest or under nonce CSP", () => {
    for (const preloads of [create(null), create(manifest, { csp: { nonce: true } })]) {
      const html = "<main>Article</main>";
      expect(preloads.canDeferFarmRenderer(html, undefined, false, false)).toBe(false);
      expect(preloads.renderFarmClientModulePreloads(html, undefined, false, false)).toBe("");
    }
  });

  it.each([
    '<f-island src="/counter.tsx" strategy="interaction"></f-island>',
    '<f-island src="/counter.tsx" strategy="idle"></f-island>',
    '<f-island src="/counter.tsx" strategy="visible"></f-island>',
    '<f-island src="/counter.tsx"></f-island>',
    '<f-island strategy="interaction" src="/counter.tsx"></f-island>',
    '<form method="post"></form>',
    '<input name="$F_REF_1">',
    '<form><input name="$F_REF_1"></form>',
    '<script type="f/props">{"$":"a"}</script>',
    '<script type="f/tree">[]</script>',
    '{"r":"/src/client.tsx"}',
    "<!--$?-->",
    "<!--$!-->",
    "<div data-farm-docs-search-root></div>",
    "<script>window.__FARM_DOCS_ADAPTER__={}</script>",
  ])("keeps the renderer for %s even without a separate module to preload", (markup) => {
    expect(canDeferFarmRenderer(markup, undefined, false, false)).toBe(false);
  });

  it("lists a shared renderer import once and keeps the island's import on navigation", () => {
    const preloads = create({
      files: ["entry.js", "react.js", "runtime.js", "counter.js"],
      entry: [0],
      router: [],
      renderer: [1, 2],
      modules: { "/counter.tsx": [3, 1] },
    });
    const html = '<f-island src="/counter.tsx" strategy="load"></f-island>';
    expect(hrefs(preloads.renderFarmClientModulePreloads(html, undefined, false, false))).toEqual([
      "entry.js",
      "react.js",
      "runtime.js",
      "counter.js",
    ]);
    expect(hrefs(preloads.renderFarmClientModulePreloads(html, undefined, true, false))).toEqual([
      "entry.js",
      "counter.js",
      "react.js",
    ]);
  });

  it("preloads what a streamed body renders where the stream is back at the root, leaving out what the head lists", () => {
    const preloads = create({
      files: ["entry.js", "react.js", "page.js", "card.js", "chart.js", "tree.js", "actions.js"],
      entry: [0],
      router: [],
      renderer: [1],
      actions: [6],
      serverTrees: [5],
      modules: { "/page.tsx": [2], "/card.tsx": [3], "/chart.tsx": [4, 3] },
    });
    // The head goes out first, with the page's module.
    const listed = new Set<number>();
    expect(
      hrefs(
        preloads.renderFarmClientModulePreloads(null, "/page.tsx", false, false, false, listed),
      ),
    ).toEqual(["entry.js", "react.js", "page.js"]);
    // React's stream: the shell, then each segment and the script that moves it into place.
    const body = [
      '<main><f-island src="/page.tsx"></f-island><f-is',
      'land src="/card.tsx"><button>1</button></f-island><!--$?--><template id="B:0"></template>',
      "<p>Waiting</p><!--/$--></main><script>requestAnimationFrame(function(){})</script>",
      '<div hidden id="S:0"><f-island src="/card.tsx"><f-slot><f-island src="/chart.tsx" ',
      'strategy="visible"></f-island><script type="f/tree">{"t":{"r":"/ch',
      'art.tsx"}}</script></f-slot></f-island><form><input type="hidden" name="$F_REF_1"></form>',
      '</div><script>$RC("B:0","S:0")</script></body></html>',
    ];
    const write = preloads.createFarmStreamedModulePreloads(listed);
    const written = body.map((text, index) => write(text, index === body.length - 1));
    const html = written.join("");

    // The body is unchanged apart from the links, each written once.
    expect(html.replace(/\n {2}<link [^>]*>/g, "")).toBe(body.join(""));
    expect(hrefs(html)).toEqual(["card.js", "chart.js", "tree.js", "actions.js"]);
    // No link lands inside markup the client may hydrate: the shell's go out where it ends, and a
    // segment's after it, before the script that moves it.
    const linkAt = (file: string) => html.indexOf(`href="/${file}"`);
    const shellEnd = html.indexOf("<script>requestAnimationFrame");
    expect(linkAt("card.js")).toBeGreaterThan(html.indexOf("</main>"));
    expect(linkAt("card.js")).toBeLessThan(shellEnd);
    for (const file of ["chart.js", "tree.js", "actions.js"]) {
      expect(linkAt(file)).toBeGreaterThan(html.indexOf("</form></div>"));
      expect(linkAt(file)).toBeLessThan(html.indexOf("<script>$RC"));
    }
    // Text that ends inside a tag or a script waits for the rest.
    expect(written[0]).toBe('<main><f-island src="/page.tsx"></f-island>');
    expect(written[4]).not.toContain("<script");
  });

  it("writes the links a stream still holds before the body closes", () => {
    const preloads = create({
      files: ["entry.js", "react.js", "card.js"],
      entry: [0],
      router: [],
      renderer: [1],
      modules: { "/card.tsx": [2] },
    });
    const write = preloads.createFarmStreamedModulePreloads(new Set([0, 1]));
    const html =
      write('<main><f-island src="/card.tsx"></f-island></main>', false) +
      write("</body></html>", true);
    expect(html).toBe(
      '<main><f-island src="/card.tsx"></f-island></main>\n  <link rel="modulepreload" href="/card.js" fetchpriority="low"></body></html>',
    );
  });

  it("walks a repeated card's imports once per document, even across islands and server trees", () => {
    const card = [4, 2];
    const walk = vi.spyOn(card, Symbol.iterator);
    const { renderFarmClientModulePreloads: render } = create({
      ...manifest,
      modules: { "/card.tsx": card },
    });
    const deferred = '<f-island src="/card.tsx" strategy="visible"></f-island>';
    const html =
      deferred + '<f-island src="/card.tsx"></f-island>' + '{"r":"/card.tsx"}'.repeat(150);
    expect(hrefs(render(html, undefined, false, false))).toEqual([
      "chunks/react.js",
      "chunks/react-dom.js",
      "chunks/page.js",
    ]);
    expect(walk).toHaveBeenCalledTimes(1);
    expect(hrefs(render(deferred, undefined, true, false))).toEqual(["chunks/react.js"]);
    expect(hrefs(render(html, "/card.tsx", true, false))).toEqual([
      "chunks/react.js",
      "chunks/page.js",
      "chunks/react-dom.js",
    ]);
    expect(walk).toHaveBeenCalledTimes(2);
  });

  it("escapes a shared chunk once per build and keeps document choices separate", () => {
    const escape = vi.fn((value: string) => value.replaceAll("&", "&amp;"));
    const file = "chunks/card&tile.js";
    const build = create({ ...manifest, files: [...manifest.files.slice(0, 4), file] }, {}, escape);
    const render = build.renderFarmClientModulePreloads;
    expect(escape).not.toHaveBeenCalledWith(file);
    expect(render(null, "/src/app/page.tsx", false, true)).toContain(
      'href="/chunks/card&amp;tile.js"',
    );
    expect(render(null, undefined, false, true)).not.toContain("card");
    expect(render(null, "/src/app/page.tsx", true, false)).toContain(
      'href="/chunks/card&amp;tile.js"',
    );
    expect(escape.mock.calls.filter(([value]) => value === file)).toHaveLength(1);
    expect(hrefs(renderFarmClientModulePreloads(null, "/src/app/page.tsx", true, false))).toEqual([
      "chunks/react.js",
      "chunks/page.js",
    ]);
  });

  it("lists the code that renders a root for a document whose page or layout hydrates", () => {
    expect(hrefs(renderFarmClientModulePreloads(null, "/src/app/page.tsx", false, true))).toEqual([
      "chunks/react.js",
      "chunks/react-dom.js",
      "chunks/root.js",
      "chunks/page.js",
    ]);
    // A page of islands only, and a client navigation's response, which runs no script.
    expect(hrefs(renderFarmClientModulePreloads(null, undefined, false, false))).toEqual([
      "chunks/react.js",
      "chunks/react-dom.js",
    ]);
    expect(hrefs(renderFarmClientModulePreloads(null, undefined, true, true))).toEqual([
      "chunks/react.js",
    ]);
  });

  it("lists shared root imports once and keeps the page's own imports on navigation", () => {
    const { renderFarmClientModulePreloads: render } = create({
      files: ["entry.js", "react.js", "runtime.js", "root.js", "shared.js", "page.js"],
      entry: [0],
      router: [],
      renderer: [1, 2],
      root: [3, 1, 4],
      modules: { "/page.tsx": [5, 4, 1] },
    });
    const base = ["entry.js", "react.js", "runtime.js", "root.js", "shared.js"];
    expect(hrefs(render(null, undefined, false, true))).toEqual(base);
    expect(hrefs(render(null, "/page.tsx", false, true))).toEqual([...base, "page.js"]);
    expect(hrefs(render(null, "/page.tsx", true, true))).toEqual([
      "entry.js",
      "page.js",
      "shared.js",
      "react.js",
    ]);
    expect(hrefs(render('<f-island src="/page.tsx"></f-island>', undefined, false, false))).toEqual(
      ["entry.js", "react.js", "runtime.js", "page.js", "shared.js"],
    );
  });

  it("preloads a stub entry's own code at the entry's priority and the rest low", () => {
    const preloads = create({
      files: ["chunks/farm-client-entry.js", "chunks/rolldown-runtime.js", "chunks/page.js"],
      entry: [0, 1],
      entryCode: [0, 1],
      router: [],
      modules: { "/src/app/page.tsx": [2] },
    });
    expect(preloads.renderFarmClientModulePreloads(null, "/src/app/page.tsx", false, false)).toBe(
      '\n  <link rel="modulepreload" href="/chunks/farm-client-entry.js">' +
        '\n  <link rel="modulepreload" href="/chunks/rolldown-runtime.js">' +
        '\n  <link rel="modulepreload" href="/chunks/page.js" fetchpriority="low">',
    );
    // Without a stub, every preload is low.
    expect(renderFarmClientModulePreloads(null, undefined, true, false)).toBe(
      '\n  <link rel="modulepreload" href="/chunks/react.js" fetchpriority="low">',
    );
  });

  it("lists the server trees with the renderer for a document that holds one", () => {
    const preloads = create({
      files: [
        "chunks/react.js",
        "chunks/router.js",
        "chunks/react-dom.js",
        "chunks/root.js",
        "chunks/server-tree.js",
        "chunks/revive.js",
      ],
      entry: [0],
      router: [1],
      renderer: [2],
      root: [3],
      serverTrees: [4, 5],
      modules: {},
    });
    const tree = '<div id="__farm_page__"><p>Cart</p></div><script type="f/tree">[]</script>';
    expect(
      preloads.renderFarmClientBootPreloads(tree, undefined, "root", "interaction", false),
    ).toBe(
      ' data-farm-preload="chunks/react.js"' +
        ' data-farm-preload-router="chunks/router.js"' +
        ' data-farm-preload-renderer="chunks/react-dom.js chunks/server-tree.js chunks/revive.js"' +
        ' data-farm-preload-root="chunks/root.js"',
    );
    // A navigation's response, whose tree the router rebuilds.
    expect(hrefs(preloads.renderFarmClientModulePreloads(tree, undefined, true, false))).toEqual([
      "chunks/react.js",
      "chunks/server-tree.js",
      "chunks/revive.js",
    ]);
    // A page of islands only never loads them.
    const islands = '<f-island src="/src/counter.tsx"></f-island>';
    expect(preloads.renderFarmClientBootPreloads(islands, undefined, "", "", false)).not.toContain(
      "server-tree.js",
    );
    expect(
      hrefs(preloads.renderFarmClientModulePreloads(islands, undefined, false, false)),
    ).not.toContain("chunks/server-tree.js");
  });

  it("fetches the root's code with the boot's entry, or on a click in a root that waits for one", () => {
    expect(renderFarmClientBootPreloads(null, "/src/app/page.tsx", "root", "visible", false)).toBe(
      ' data-farm-preload="chunks/react.js chunks/root.js chunks/page.js"' +
        ' data-farm-preload-router="chunks/router.js"' +
        ' data-farm-preload-renderer="chunks/react-dom.js"',
    );
    expect(
      renderFarmClientBootPreloads(null, "/src/app/page.tsx", "root", "interaction", false),
    ).toBe(
      ' data-farm-preload="chunks/react.js"' +
        ' data-farm-preload-router="chunks/router.js"' +
        ' data-farm-preload-renderer="chunks/react-dom.js"' +
        ' data-farm-preload-root="chunks/root.js chunks/page.js"',
    );
    expect(renderFarmClientBootPreloads(null, undefined, "", "", false)).not.toContain("root.js");
  });
});
