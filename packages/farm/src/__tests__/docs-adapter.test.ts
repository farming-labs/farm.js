// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertFarmDocsAdapterServesNoGuardedPages,
  compileFarmDocsAdapterEdgeManifest,
  createFarmDocsAdapterHandler,
  hasFarmDocsRuntimeAdapter,
  listFarmDocsAdapterPages,
  listFarmDocsAdapterRoutes,
  listFarmDocsPagePaths,
} from "../docs/adapter";
import { assertFarmDocsAdapterRenderer } from "../docs/adapter-descriptor";
import type { FarmDocsResolvedConfig } from "../docs/types";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function createAdapterDocs(): FarmDocsResolvedConfig {
  return {
    enabled: true,
    entry: "/docs",
    contentDir: "content/docs",
    adapter: {
      id: "@farming-labs/farmjs",
      protocol: 1,
      server: "@farming-labs/farmjs/server",
      react: "@farming-labs/farmjs/react",
    },
    config: { entry: "docs" },
  };
}

/** An adapter whose UI is written for a renderer other than React. */
function createSvelteAdapterDocs(): FarmDocsResolvedConfig {
  return {
    ...createAdapterDocs(),
    adapter: {
      id: "docs-svelte",
      protocol: 1,
      server: "docs-svelte/server",
      ui: "docs-svelte/ui",
      renderer: "svelte",
    },
  };
}

function createMultiRootDocs(): FarmDocsResolvedConfig {
  return {
    ...createAdapterDocs(),
    configOverrides: { nav: { title: "Farm" } },
    roots: [
      {
        entry: "/statewire/docs",
        contentDir: "content/statewire",
        config: { entry: "statewire/docs", nav: { title: "Statewire" } },
        configOverrides: { nav: { title: "Statewire" } },
      },
      {
        entry: "/pinboard/docs",
        config: { entry: "pinboard/docs" },
        configOverrides: { nav: { title: "Farm" } },
      },
    ],
  };
}

/** An app with `fake-docs-adapter/server` in its node_modules, built from `serverSource`. */
async function createFakeAdapter(serverSource: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-docs-adapter-"));
  tempDirs.push(root);
  const adapterDir = path.join(root, "node_modules", "fake-docs-adapter");
  await mkdir(adapterDir, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
  await writeFile(
    path.join(adapterDir, "package.json"),
    JSON.stringify({
      name: "fake-docs-adapter",
      type: "module",
      exports: { "./server": "./server.js" },
    }),
  );
  await writeFile(path.join(adapterDir, "server.js"), serverSource);
  return root;
}

describe("Farm docs runtime adapters", () => {
  it("lists the pages of every docs root for prerendering", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-docs-adapter-roots-pages-"));
    tempDirs.push(root);
    const adapterDir = path.join(root, "node_modules", "fake-docs-adapter");
    await mkdir(adapterDir, { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
    await writeFile(
      path.join(adapterDir, "package.json"),
      JSON.stringify({
        name: "fake-docs-adapter",
        type: "module",
        exports: { "./server": "./server.js" },
      }),
    );
    await writeFile(
      path.join(adapterDir, "server.js"),
      `export function listFarmDocsPages(config) {
  const base = "/" + String(config.entry).replace(/^\\/+/, "");
  return [base, base + "/guide"];
}`,
    );
    const docs = createMultiRootDocs();
    docs.adapter = { ...docs.adapter!, server: "fake-docs-adapter/server" };

    expect(await listFarmDocsAdapterPages(docs, { root })).toEqual([
      "/docs",
      "/docs/guide",
      "/statewire/docs",
      "/statewire/docs/guide",
      "/pinboard/docs",
      "/pinboard/docs/guide",
    ]);
  });

  it("lists the paths every docs root answers, for a static 404 page", async () => {
    const root = await createFakeAdapter(
      `export function listFarmDocsRoutes(config) {
  const base = "/" + String(config.entry).replace(/^\\/+/, "");
  return { prefixes: [base, "/mcp"], paths: ["/llms.txt"] };
}`,
    );
    const docs = createMultiRootDocs();
    docs.adapter = { ...docs.adapter!, server: "fake-docs-adapter/server" };

    expect(await listFarmDocsAdapterRoutes(docs, { root })).toEqual({
      paths: ["/llms.txt"],
      prefixes: ["/docs", "/mcp", "/statewire/docs", "/pinboard/docs"],
    });
  });

  it("lists no paths for an adapter that does not list them, and refuses relative ones", async () => {
    const docs = createAdapterDocs();
    docs.adapter = { ...docs.adapter!, server: "fake-docs-adapter/server" };

    const older = await createFakeAdapter(`export function listFarmDocsPages() { return []; }`);
    expect(await listFarmDocsAdapterRoutes(docs, { root: older })).toBeNull();

    const relative = await createFakeAdapter(
      `export function listFarmDocsRoutes() { return { prefixes: ["docs"] }; }`,
    );
    await expect(listFarmDocsAdapterRoutes(docs, { root: relative })).rejects.toThrow(
      /listed routes that are not absolute paths/,
    );
  });

  it("lists the published pages from the renderer that serves them", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-docs-page-paths-"));
    tempDirs.push(root);
    const adapterDir = path.join(root, "node_modules", "fake-docs-adapter");
    await mkdir(adapterDir, { recursive: true });
    await mkdir(path.join(root, "content", "docs", "guides"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
    await writeFile(
      path.join(adapterDir, "package.json"),
      JSON.stringify({
        name: "fake-docs-adapter",
        type: "module",
        exports: { "./server": "./server.js" },
      }),
    );
    await writeFile(
      path.join(adapterDir, "server.js"),
      `export function listFarmDocsPages() { return ["/docs", "/docs/from-adapter"]; }`,
    );
    await writeFile(path.join(root, "content", "docs", "index.md"), "# Docs");
    await writeFile(path.join(root, "content", "docs", "guides", "cron.md"), "# Cron");
    const docs = createAdapterDocs();
    docs.adapter = { ...docs.adapter!, server: "fake-docs-adapter/server" };

    expect(await listFarmDocsPagePaths(docs, { root, adapter: true })).toEqual([
      "/docs",
      "/docs/from-adapter",
    ]);
    // Without the adapter, Farm's built-in renderer answers what it discovers.
    expect((await listFarmDocsPagePaths(docs, { root, adapter: false })).sort()).toEqual([
      "/docs",
      "/docs/guides/cron",
    ]);
  });

  it("lists no pages for an adapter that does not list them", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-docs-page-paths-"));
    tempDirs.push(root);
    const adapterDir = path.join(root, "node_modules", "fake-docs-adapter");
    await mkdir(adapterDir, { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
    await writeFile(
      path.join(adapterDir, "package.json"),
      JSON.stringify({
        name: "fake-docs-adapter",
        type: "module",
        exports: { "./server": "./server.js" },
      }),
    );
    await writeFile(path.join(adapterDir, "server.js"), "export {};");
    const docs = createAdapterDocs();
    docs.adapter = { ...docs.adapter!, server: "fake-docs-adapter/server" };

    expect(await listFarmDocsPagePaths(docs, { root, adapter: true })).toEqual([]);
  });

  it("recognizes only enabled adapters with server and UI entrypoints", () => {
    const docs = createAdapterDocs();

    expect(hasFarmDocsRuntimeAdapter(docs)).toBe(true);
    expect(hasFarmDocsRuntimeAdapter(createSvelteAdapterDocs())).toBe(true);
    expect(hasFarmDocsRuntimeAdapter({ ...docs, enabled: false })).toBe(false);
    expect(hasFarmDocsRuntimeAdapter({ ...docs, adapter: undefined })).toBe(false);
    expect(
      hasFarmDocsRuntimeAdapter({
        ...docs,
        adapter: { ...docs.adapter!, react: undefined },
      }),
    ).toBe(false);
  });

  it("passes only host assets and loaders to the adapter-owned handler", async () => {
    const docs = createAdapterDocs();
    const response = new Response("adapter");
    const runtimeHandler = vi.fn(async () => response);
    const createRuntimeHandler = vi.fn(() => runtimeHandler);
    const reactModule = { hydrateFarmDocs: vi.fn() };
    const loadModule = vi.fn(async (specifier: string) => {
      if (specifier === docs.adapter?.server) {
        return { createFarmDocsRuntimeHandler: createRuntimeHandler };
      }
      if (specifier === docs.adapter?.react) return reactModule;
      throw new Error(`Unexpected module: ${specifier}`);
    });

    const handler = await createFarmDocsAdapterHandler(docs, {
      root: "/workspace/app",
      srcDir: "src",
      clientEntry: "/@farm/client.js",
      fontStylesheetHref: "/@farm/fonts.css",
      globalStylesheetHref: "/src/app/globals.css",
      loadModule,
    });

    expect(createRuntimeHandler).toHaveBeenCalledOnce();
    const [runtimeConfig, hostOptions] = createRuntimeHandler.mock.calls[0]!;
    expect(runtimeConfig).toMatchObject({
      entry: "docs",
      docsPath: "/docs",
      contentDir: path.resolve("/workspace/app", "content", "docs"),
    });
    expect(hostOptions).toMatchObject({
      rootDir: "/workspace/app",
      clientEntry: "/@farm/client.js",
      stylesheets: ["/@farm/fonts.css", "/src/app/globals.css"],
    });
    // Development content changes while the server runs; the adapter must keep
    // reading it.
    expect(hostOptions).not.toHaveProperty("immutableContent");
    await expect(hostOptions.loadUIModule()).resolves.toBe(reactModule);
    await expect(hostOptions.loadReactModule()).resolves.toBe(reactModule);
    await expect(handler(new Request("https://farm.test/docs"))).resolves.toBe(response);
  });

  it("loads the UI module of an adapter written for another renderer", async () => {
    const docs = createSvelteAdapterDocs();
    const createRuntimeHandler = vi.fn((_config: unknown, _options: any) => async () => null);
    const uiModule = { hydrateFarmDocs: vi.fn() };
    const loadModule = vi.fn(async (specifier: string) => {
      if (specifier === "docs-svelte/server") {
        return { createFarmDocsRuntimeHandler: createRuntimeHandler };
      }
      if (specifier === "docs-svelte/ui") return uiModule;
      throw new Error(`Unexpected module: ${specifier}`);
    });

    await createFarmDocsAdapterHandler(docs, {
      root: "/workspace/app",
      clientEntry: "/@farm/client.js",
      loadModule,
    });

    const [, hostOptions] = createRuntimeHandler.mock.calls[0]!;
    await expect(hostOptions.loadUIModule()).resolves.toBe(uiModule);
    // The React loader is for adapters written before loadUIModule, all of them React's.
    expect(hostOptions).not.toHaveProperty("loadReactModule");
  });

  it("hands the adapter the app's renderer, loaded only when its UI asks", async () => {
    const docs = createSvelteAdapterDocs();
    const createRuntimeHandler = vi.fn((_config: unknown, _options: any) => async () => null);
    const rendererModule = { name: "svelte", createElement: vi.fn(), renderToString: vi.fn() };
    const loadModule = vi.fn(async (specifier: string) => {
      if (specifier === "docs-svelte/server") {
        return { createFarmDocsRuntimeHandler: createRuntimeHandler };
      }
      if (specifier === "@farm.js/svelte/server") return rendererModule;
      throw new Error(`Unexpected module: ${specifier}`);
    });

    await createFarmDocsAdapterHandler(docs, {
      root: "/workspace/app",
      clientEntry: "/@farm/client.js",
      rendererServer: "@farm.js/svelte/server",
      loadModule,
    });

    const [, hostOptions] = createRuntimeHandler.mock.calls[0]!;
    expect(loadModule).not.toHaveBeenCalledWith("@farm.js/svelte/server");
    await expect(hostOptions.loadRenderer()).resolves.toBe(rendererModule);
  });

  it("runs an adapter only under the renderer its UI is written for", () => {
    expect(() => assertFarmDocsAdapterRenderer(createAdapterDocs(), "react")).not.toThrow();
    expect(() => assertFarmDocsAdapterRenderer(createSvelteAdapterDocs(), "svelte")).not.toThrow();
    // A descriptor written before `renderer` existed has a React UI.
    expect(() => assertFarmDocsAdapterRenderer(createAdapterDocs(), "svelte")).toThrow(
      'The docs adapter "@farming-labs/farmjs" has a "react" UI, and this app\'s renderer is "svelte".',
    );
    expect(() => assertFarmDocsAdapterRenderer(createSvelteAdapterDocs(), "react")).toThrow(
      'use an adapter release with a "react" UI',
    );
    // Without an adapter, Farm's built-in renderer serves the docs under any renderer.
    expect(() =>
      assertFarmDocsAdapterRenderer({ ...createAdapterDocs(), adapter: undefined }, "svelte"),
    ).not.toThrow();
    expect(() =>
      assertFarmDocsAdapterRenderer({ ...createAdapterDocs(), enabled: false }, "svelte"),
    ).not.toThrow();
  });

  it("links the app's favicon from the pages the adapter draws, unless the docs config sets one", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-docs-favicon-"));
    tempDirs.push(root);
    async function runtimeConfigFor(
      docs: FarmDocsResolvedConfig,
      options: { publicDir?: string } = {},
    ) {
      const createRuntimeHandler = vi.fn(() => async () => null);
      await createFarmDocsAdapterHandler(docs, {
        root,
        clientEntry: "/@farm/client.js",
        ...options,
        loadModule: async (specifier) =>
          specifier === docs.adapter?.server
            ? { createFarmDocsRuntimeHandler: createRuntimeHandler }
            : {},
      });
      return (createRuntimeHandler.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    }

    // An app without one keeps the browser's default request.
    expect(await runtimeConfigFor(createAdapterDocs())).not.toHaveProperty("favicon");

    await mkdir(path.join(root, "public"), { recursive: true });
    await writeFile(path.join(root, "public", "favicon.ico"), "ico");
    await writeFile(path.join(root, "public", "favicon.svg"), "<svg/>");
    expect(await runtimeConfigFor(createAdapterDocs())).toMatchObject({
      favicon: "/favicon.svg",
    });

    await mkdir(path.join(root, "static"), { recursive: true });
    await writeFile(path.join(root, "static", "favicon.png"), "png");
    expect(await runtimeConfigFor(createAdapterDocs(), { publicDir: "static" })).toMatchObject({
      favicon: "/favicon.png",
    });

    const configured = createAdapterDocs();
    configured.config = { ...configured.config, favicon: "/brand.png" };
    expect(await runtimeConfigFor(configured)).toMatchObject({ favicon: "/brand.png" });
  });

  it("tells the adapter a production build's content is immutable", async () => {
    // The production server is generated source; its adapter handler call is
    // the one place a build's fixed content can be declared.
    const source = await readFile(
      path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
      "utf8",
    );
    const call = source.slice(source.indexOf("`${adapterHandler.factory}("));
    const options = call.slice(call.indexOf("}, {"), call.indexOf("})"));
    expect(options).toContain("rootDir: farmDocsRuntimeRoot,");
    expect(options).toContain("immutableContent: true,");
    expect(options).toContain("modulePreloads: farmDocsModulePreloadPaths,");
    // A UI built with the app's renderer gets it: the renderer module the server entry imports.
    expect(options).toContain("loadRenderer: async () => farmDocsAppRenderer,");
    expect(source).toContain(': "__farmRendererServer"');
    // The page list is filled in after the client build; an unfilled one parses to nothing.
    expect(source).toContain('JSON.parse("${FARM_DOCS_MODULE_PRELOADS_PLACEHOLDER}")');
  });

  it("loads the docs config module through the app's module loader for the runtime", async () => {
    const icon = { $$typeof: Symbol.for("react.transitional.element"), type: "svg", props: {} };
    const docs: FarmDocsResolvedConfig = {
      ...createAdapterDocs(),
      configPath: "/workspace/app/docs.config.tsx",
      configOverrides: { metadata: { description: "From farm.config" } },
    };
    const createRuntimeHandler = vi.fn(() => async () => null);
    const loadModule = vi.fn(async (specifier: string) => {
      if (specifier === docs.adapter?.server) {
        return { createFarmDocsRuntimeHandler: createRuntimeHandler };
      }
      if (specifier === docs.configPath)
        return { default: { entry: "docs", icons: { book: icon } } };
      return {};
    });

    await createFarmDocsAdapterHandler(docs, { root: "/workspace/app", loadModule });

    expect(loadModule).toHaveBeenCalledWith("/workspace/app/docs.config.tsx");
    const [runtimeConfig] = createRuntimeHandler.mock.calls[0]! as unknown as [any];
    expect(runtimeConfig.icons.book).toBe(icon);
    expect(runtimeConfig).toMatchObject({
      docsPath: "/docs",
      metadata: { description: "From farm.config" },
    });
    // The module's values, so the adapter can tell which config values the browser's import of
    // the module already carries: icons are the module's, the overridden metadata is not.
    const moduleValues = runtimeConfig[Symbol.for("farm.docs.configModuleValues")];
    expect(moduleValues.icons).toBe(runtimeConfig.icons);
    expect(moduleValues.metadata).toBeUndefined();
    expect(JSON.stringify(runtimeConfig)).not.toContain("configModuleValues");
  });

  it("marks no module values when there is no config module", async () => {
    const createRuntimeHandler = vi.fn(() => async () => null);
    await createFarmDocsAdapterHandler(createAdapterDocs(), {
      root: "/workspace/app",
      loadModule: async (specifier: string) =>
        specifier.endsWith("/server") ? { createFarmDocsRuntimeHandler: createRuntimeHandler } : {},
    });
    const [runtimeConfig] = createRuntimeHandler.mock.calls[0]! as unknown as [any];
    expect(runtimeConfig[Symbol.for("farm.docs.configModuleValues")]).toBeUndefined();
  });

  it("reports an actionable error for adapters without a runtime handler", async () => {
    await expect(
      createFarmDocsAdapterHandler(createAdapterDocs(), {
        root: "/workspace/app",
        clientEntry: "/farm-client.js",
        loadModule: async () => ({}),
      }),
    ).rejects.toThrow("Upgrade the adapter to a runtime-enabled release");
  });

  it("hands every docs root to the adapter's multi-root handler, each from the config module", async () => {
    const docs = { ...createMultiRootDocs(), configPath: "/workspace/app/docs.config.tsx" };
    const renderStatewireFooter = () => "Statewire";
    const response = new Response("adapter");
    const createRuntimeHandler = vi.fn();
    const createMultiRuntimeHandler = vi.fn(() => async () => response);
    const reactModule = { hydrateFarmDocs: vi.fn() };
    const registerMCPServer = vi.fn(() => () => undefined);
    const loadModule = vi.fn(async (specifier: string) => {
      if (specifier === docs.adapter?.server) {
        return {
          createFarmDocsRuntimeHandler: createRuntimeHandler,
          createFarmDocsMultiRuntimeHandler: createMultiRuntimeHandler,
        };
      }
      if (specifier === docs.configPath) {
        return {
          default: {
            search: true,
            roots: [{ entry: "statewire/docs", search: false, renderStatewireFooter }],
          },
        };
      }
      if (specifier === docs.adapter?.react) return reactModule;
      throw new Error(`Unexpected module: ${specifier}`);
    });

    const handler = await createFarmDocsAdapterHandler(docs, {
      root: "/workspace/app",
      srcDir: "src",
      clientEntry: "/@farm/client.js",
      fontStylesheetHref: "/@farm/fonts.css",
      loadModule,
      registerMCPServer,
    });

    expect(createRuntimeHandler).not.toHaveBeenCalled();
    expect(createMultiRuntimeHandler).toHaveBeenCalledOnce();
    const [configs, hostOptions] = createMultiRuntimeHandler.mock.calls[0]! as unknown as [
      Record<string, unknown>[],
      any,
    ];
    expect(configs).toEqual([
      {
        search: true,
        nav: { title: "Farm" },
        entry: "docs",
        docsPath: "/docs",
        contentDir: path.resolve("/workspace/app", "content", "docs"),
        [Symbol.for("farm.docs.configModuleValues")]: { search: true },
      },
      {
        // The config module's own root, functions intact, over its shared fields.
        search: false,
        renderStatewireFooter,
        nav: { title: "Statewire" },
        entry: "statewire/docs",
        docsPath: "/statewire/docs",
        contentDir: path.resolve("/workspace/app", "content", "statewire"),
        [Symbol.for("farm.docs.configModuleValues")]: {
          search: false,
          renderStatewireFooter,
          entry: "statewire/docs",
        },
      },
      {
        search: true,
        nav: { title: "Farm" },
        entry: "pinboard/docs",
        docsPath: "/pinboard/docs",
        // No content directory of its own: the inferred one, never the main root's.
        contentDir: path.resolve("/workspace/app", "pinboard/docs"),
        [Symbol.for("farm.docs.configModuleValues")]: { search: true },
      },
    ]);
    expect(hostOptions).toMatchObject({
      rootDir: "/workspace/app",
      clientEntry: "/@farm/client.js",
      stylesheets: ["/@farm/fonts.css"],
      registerMCPServer,
    });
    await expect(hostOptions.loadReactModule()).resolves.toBe(reactModule);
    await expect(handler(new Request("https://farm.test/statewire/docs"))).resolves.toBe(response);
  });

  it("asks for an adapter upgrade when it cannot serve several docs roots", async () => {
    await expect(
      createFarmDocsAdapterHandler(createMultiRootDocs(), {
        root: "/workspace/app",
        clientEntry: "/farm-client.js",
        loadModule: async () => ({ createFarmDocsRuntimeHandler: () => async () => null }),
      }),
    ).rejects.toThrow(
      'Farm docs adapter "@farming-labs/farmjs" does not export createFarmDocsMultiRuntimeHandler ' +
        'from "@farming-labs/farmjs/server". Upgrade the adapter to a release that serves several ' +
        "docs roots, or remove the roots.",
    );
  });

  it("refuses a guarded page in any docs root", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-docs-adapter-roots-guard-"));
    tempDirs.push(root);
    await mkdir(path.join(root, "content", "docs"), { recursive: true });
    await mkdir(path.join(root, "content", "statewire", "internal"), { recursive: true });
    await writeFile(path.join(root, "content", "docs", "page.md"), "# Docs\n");
    await writeFile(path.join(root, "content", "statewire", "page.md"), "# Statewire\n");
    await writeFile(path.join(root, "content", "statewire", "internal", "page.md"), "# Internal\n");
    const docs = createMultiRootDocs();

    expect(() =>
      assertFarmDocsAdapterServesNoGuardedPages(
        docs,
        { root },
        (pathname) => pathname === "/statewire/docs/internal",
      ),
    ).toThrow("Docs pages behind a path guard (/statewire/docs/internal) would be public");
    expect(() =>
      assertFarmDocsAdapterServesNoGuardedPages(
        docs,
        { root },
        (pathname) => pathname === "/docs/internal",
      ),
    ).not.toThrow();
  });

  it("rejects several docs roots on an edge deployment", async () => {
    const docs = createMultiRootDocs();
    docs.adapter = { ...docs.adapter!, edgeCompiler: "./edge-compiler.js" };

    await expect(
      compileFarmDocsAdapterEdgeManifest(docs, {
        root: "/workspace/app",
        clientEntry: "/farm-client.js",
      }),
    ).rejects.toThrow("Several docs roots are not supported on edge deployments yet");
  });

  it("loads an edge compiler capability from the application", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-docs-adapter-edge-"));
    tempDirs.push(root);
    await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(
      path.join(root, "edge-compiler.js"),
      `export function compileFarmDocsEdgeManifest(config, options) {
  const response = {
    status: 200,
    statusText: "OK",
    headers: [["content-type", "application/json"]],
    body: JSON.stringify({ config, options }),
  };
  return {
    protocol: 1,
    originPlaceholder: "https://farm-docs-build.invalid",
    entry: String(config.entry),
    routes: { "/docs": response },
    api: {
      static: {},
      markdown: {},
      empty: response,
      post: response,
      search: { pages: [], search: false, siteTitle: "Fixture" },
    },
  };
}
`,
    );
    const docs = createAdapterDocs();
    docs.adapter = {
      ...docs.adapter!,
      edgeCompiler: "./edge-compiler.js",
    };

    const manifest = await compileFarmDocsAdapterEdgeManifest(docs, {
      root,
      srcDir: "src",
      clientEntry: "/farm-client.js",
      fontStylesheetHref: "/farm-fonts.css",
      globalStylesheetHref: "/assets/globals.css",
    });

    expect(JSON.parse(manifest.routes["/docs"]!.body)).toEqual({
      config: {
        entry: "docs",
        docsPath: "/docs",
        contentDir: path.resolve(root, "content", "docs"),
      },
      options: {
        rootDir: root,
        clientEntry: "/farm-client.js",
        stylesheets: ["/farm-fonts.css", "/assets/globals.css"],
      },
    });

    // Edge pages link the app's favicon too.
    await mkdir(path.join(root, "public"), { recursive: true });
    await writeFile(path.join(root, "public", "favicon.ico"), "ico");
    const withFavicon = await compileFarmDocsAdapterEdgeManifest(docs, {
      root,
      clientEntry: "/farm-client.js",
    });
    expect(JSON.parse(withFavicon.routes["/docs"]!.body).config.favicon).toBe("/favicon.ico");
  });
});
