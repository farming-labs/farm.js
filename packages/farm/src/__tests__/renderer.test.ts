// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { testDescriptor, testServer } from "@farm.js/renderer-tests";
import { build, type InlineConfig, type Plugin } from "vite";
import { describe, expect, it } from "vitest";
import {
  assertFarmRendererStreamingRuntime,
  getFarmRendererCapabilities,
  getFarmRendererComponentExtensions,
  getFarmRendererStreamingCapabilitiesForRuntime,
  loadFarmRendererVitePlugins,
  readFarmRendererWebStream,
  REACT_RENDERER,
  resolveFarmRenderer,
} from "../renderer";
import * as serverRuntime from "../renderer/react/server";

testDescriptor({
  name: "react",
  createDescriptor: () => resolveFarmRenderer(),
  expected: {
    vite: "@farm.js/core/renderer/react/vite",
    server: "@farm.js/core/renderer/react/server",
    client: "@farm.js/core/renderer/react/client",
    jsxImportSource: "react",
    capabilities: {
      streaming: {
        node: true,
        web: false,
        runtimes: { edge: { node: false, web: true } },
      },
    },
  },
});

testServer(serverRuntime);

describe("renderer configuration", () => {
  it("keeps React as the default renderer", () => {
    const renderer = resolveFarmRenderer();

    expect(renderer).toMatchObject({
      name: "react",
      server: "@farm.js/core/renderer/react/server",
      client: "@farm.js/core/renderer/react/client",
      jsxImportSource: "react",
      buildConcurrency: "parallel",
      capabilities: {
        streaming: {
          node: true,
          web: false,
          runtimes: { edge: { node: false, web: true } },
        },
      },
    });
    expect(renderer).not.toBe(REACT_RENDERER);
  });

  it("normalizes missing and partial capability declarations", () => {
    // An undeclared renderer is assumed not to reconcile, so callers cannot
    // silently depend on state surviving a re-render that will rebuild.
    expect(getFarmRendererCapabilities()).toEqual({
      streaming: { node: false, web: false },
      reconcilesRerenders: false,
      functionComponents: false,
      hydrationFallback: false,
      islands: false,
    });
    expect(
      getFarmRendererCapabilities({
        capabilities: { streaming: { web: true } },
      }),
    ).toEqual({
      streaming: { node: false, web: true },
      reconcilesRerenders: false,
      functionComponents: false,
      hydrationFallback: false,
      islands: false,
    });
    expect(
      getFarmRendererCapabilities({
        capabilities: { reconcilesRerenders: true },
      }),
    ).toEqual({
      streaming: { node: false, web: false },
      reconcilesRerenders: true,
      functionComponents: false,
      hydrationFallback: false,
      islands: false,
    });
    expect(getFarmRendererCapabilities({ capabilities: { islands: true } }).islands).toBe(true);
  });

  it("resolves target-dependent streaming without changing legacy booleans", () => {
    expect(getFarmRendererStreamingCapabilitiesForRuntime(REACT_RENDERER, "node")).toEqual({
      node: true,
      web: false,
    });
    expect(getFarmRendererStreamingCapabilitiesForRuntime(REACT_RENDERER, "edge")).toEqual({
      node: false,
      web: true,
    });
    expect(getFarmRendererStreamingCapabilitiesForRuntime(REACT_RENDERER, "unknown")).toEqual({
      node: true,
      web: false,
    });
    expect(
      getFarmRendererStreamingCapabilitiesForRuntime(
        { capabilities: { streaming: { node: true, web: true } } },
        "edge",
      ),
    ).toEqual({ node: true, web: true });
    expect(
      getFarmRendererStreamingCapabilitiesForRuntime(
        {
          capabilities: {
            streaming: {
              node: true,
              web: false,
              runtimes: { edge: { web: true } },
            },
          },
        },
        "edge",
      ),
    ).toEqual({ node: true, web: true });
  });

  it("rejects drift between a descriptor and its loaded server binding", () => {
    expect(() =>
      assertFarmRendererStreamingRuntime(
        "test",
        { capabilities: { streaming: { node: true, web: false } } },
        {
          capabilities: { streaming: { node: false, web: true } },
          renderToPipeableStream: (() => ({ pipe() {} })) as any,
          renderToReadableStream: (() => new ReadableStream()) as any,
        },
        "node",
      ),
    ).toThrow(/server module advertises.*does not satisfy its descriptor/);
  });

  it("allows a descriptor to disable an available streaming primitive", () => {
    expect(() =>
      assertFarmRendererStreamingRuntime(
        "test",
        { capabilities: { streaming: { node: false, web: false } } },
        {
          capabilities: { streaming: { node: true, web: true } },
          renderToPipeableStream: (() => ({ pipe() {} })) as any,
          renderToReadableStream: (() => new ReadableStream()) as any,
        },
        "node",
      ),
    ).not.toThrow();
  });

  it("rejects a target capability when the loaded binding lacks its primitive", () => {
    expect(() =>
      assertFarmRendererStreamingRuntime(
        "test",
        {
          capabilities: {
            streaming: {
              node: true,
              web: false,
              runtimes: { edge: { node: false, web: true } },
            },
          },
        },
        {},
        "edge",
      ),
    ).toThrow(/Web streaming for the edge runtime.*renderToReadableStream/);
  });

  it("defaults functionComponents off until a renderer opts in", () => {
    // Integration provider components are gated on this, so a renderer that
    // has not taught its adapter to call a plain function component must not
    // be assumed capable.
    expect(getFarmRendererCapabilities().functionComponents).toBe(false);
    expect(
      getFarmRendererCapabilities({ capabilities: { functionComponents: true } })
        .functionComponents,
    ).toBe(true);
    expect(getFarmRendererCapabilities(REACT_RENDERER).functionComponents).toBe(true);
  });

  it("defaults hydrationFallback off, including for React, until a renderer opts in", () => {
    // Off keeps the production behavior every renderer had before the capability existed.
    expect(getFarmRendererCapabilities().hydrationFallback).toBe(false);
    expect(getFarmRendererCapabilities(REACT_RENDERER).hydrationFallback).toBe(false);
    expect(
      getFarmRendererCapabilities({ capabilities: { hydrationFallback: true } }).hydrationFallback,
    ).toBe(true);
  });

  it("consumes renderer Web streams without assuming one chunk type", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array | string>({
      start(controller) {
        controller.enqueue(encoder.encode("<main>"));
        controller.enqueue("streamed");
        controller.enqueue(encoder.encode("</main>"));
        controller.close();
      },
    });

    await expect(readFarmRendererWebStream(stream)).resolves.toBe("<main>streamed</main>");
  });

  it("accepts a renderer descriptor without sharing mutable arrays", () => {
    const descriptor = {
      name: "test",
      vite: "test-renderer/vite",
      server: "test-renderer/server",
      client: "test-renderer/client",
      componentExtensions: ["vue"],
      dedupe: ["test-renderer"],
    };
    const renderer = resolveFarmRenderer(descriptor);

    expect(renderer).toMatchObject(descriptor);
    expect(renderer.componentExtensions).not.toBe(descriptor.componentExtensions);
    expect(renderer.dedupe).not.toBe(descriptor.dedupe);
  });

  it("copies renderer-owned compiler options", () => {
    const options = { experimental: { compiler: true } };
    const renderer = resolveFarmRenderer({
      ...REACT_RENDERER,
      vite: "@farm.js/react/vite",
      options,
    });

    expect(renderer.options).toEqual(options);
    expect(renderer.options).not.toBe(options);
  });

  it("passes renderer-owned options to its Vite plugin factory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-renderer-options-"));
    const packageRoot = path.join(root, "node_modules", "test-renderer");
    try {
      await mkdir(packageRoot, { recursive: true });
      await writeFile(path.join(root, "package.json"), '{"type":"module"}');
      await writeFile(
        path.join(packageRoot, "package.json"),
        '{"name":"test-renderer","type":"module","exports":{"./vite":"./vite.mjs"}}',
      );
      await writeFile(
        path.join(packageRoot, "vite.mjs"),
        `export function createFarmRendererPlugin(options) {
          return { name: "test:" + options.rendererOptions.compiler, lifetime: options.buildLifetime };
        }`,
      );

      const owner = new AbortController();
      const plugins = await loadFarmRendererVitePlugins(
        resolveFarmRenderer({
          name: "test",
          vite: "test-renderer/vite",
          server: "test-renderer/server",
          client: "test-renderer/client",
          options: { compiler: "enabled" },
        }),
        root,
        { ssr: true, buildLifetime: owner.signal },
      );

      expect(plugins).toEqual([{ name: "test:enabled", lifetime: owner.signal }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("loads a renderer package's ES module build, not the one it ships for require()", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-renderer-esm-"));
    try {
      const packageRoot = path.join(root, "node_modules", "@acme", "dual-renderer");
      await mkdir(packageRoot, { recursive: true });
      const plugin = (build: string) =>
        `function createFarmRendererPlugin() { return { name: "${build}" }; }`;
      await Promise.all([
        writeFile(path.join(root, "package.json"), "{}"),
        writeFile(
          path.join(packageRoot, "package.json"),
          JSON.stringify({
            name: "@acme/dual-renderer",
            exports: {
              "./vite": {
                types: "./vite.d.ts",
                import: { default: "./vite.mjs" },
                require: "./vite.cjs",
              },
            },
          }),
        ),
        writeFile(path.join(packageRoot, "vite.mjs"), `export ${plugin("import")}`),
        writeFile(
          path.join(packageRoot, "vite.cjs"),
          `exports.createFarmRendererPlugin = ${plugin("require")}`,
        ),
      ]);
      const renderer = resolveFarmRenderer({
        name: "dual",
        vite: "@acme/dual-renderer/vite",
        server: "@acme/dual-renderer/server",
        client: "@acme/dual-renderer/client",
      });
      expect(await loadFarmRendererVitePlugins(renderer, root)).toEqual([{ name: "import" }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  describe("React JSX in a production build", () => {
    // `react()` from @farm.js/react names its own Vite module, which leaves the JSX to Vite.
    const reactPackage = resolveFarmRenderer({
      name: "react",
      vite: "react-package/vite",
      server: "react-package/server",
      client: "react-package/client",
    });
    const compile = async (
      renderer: typeof reactPackage,
      compilerOptions: Record<string, string>,
      viteConfig: InlineConfig = {},
    ) => {
      const root = await mkdtemp(path.join(os.tmpdir(), "farm-react-jsx-"));
      try {
        const packageRoot = path.join(root, "node_modules/react-package");
        await mkdir(packageRoot, { recursive: true });
        await Promise.all([
          writeFile(
            path.join(packageRoot, "package.json"),
            JSON.stringify({ name: "react-package", exports: { "./vite": "./vite.mjs" } }),
          ),
          writeFile(
            path.join(packageRoot, "vite.mjs"),
            "export const createFarmRendererPlugin = () => [];\n",
          ),
          writeFile(path.join(root, "tsconfig.json"), JSON.stringify({ compilerOptions })),
          writeFile(path.join(root, "page.tsx"), "export const page = <p>hi</p>;\n"),
        ]);
        const output = await build({
          ...viteConfig,
          root,
          configFile: false,
          logLevel: "silent",
          plugins: (await loadFarmRendererVitePlugins(renderer, root)) as Plugin[],
          build: {
            write: false,
            minify: false,
            lib: { entry: path.join(root, "page.tsx"), formats: ["es"] },
            rolldownOptions: { external: /jsx-(?:dev-)?runtime$|^injected$/ },
          },
        });
        const [bundle] = [output].flat() as Array<{ output: Array<{ code?: string }> }>;
        return bundle!.output[0]!.code!;
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    };

    for (const [name, renderer] of [
      ["the default renderer", resolveFarmRenderer()],
      ["the @farm.js/react renderer", reactPackage],
    ] as const) {
      it(`uses the automatic runtime for every tsconfig jsx mode with ${name}`, async () => {
        for (const jsx of ["preserve", "react", "react-jsx"]) {
          const code = await compile(renderer, { jsx });
          expect(code, jsx).toMatch(/from "react\/jsx-(?:dev-)?runtime"/);
          expect(code, jsx).not.toContain("React.createElement");
        }
      });
    }

    it("keeps the tsconfig's jsxImportSource and the app's own Vite settings", async () => {
      expect(
        await compile(resolveFarmRenderer(), { jsx: "preserve", jsxImportSource: "@acme/jsx" }),
      ).toMatch(/from "@acme\/jsx\/jsx-(?:dev-)?runtime"/);
      expect(
        await compile(resolveFarmRenderer(), {}, { oxc: { jsx: { runtime: "classic" } } }),
      ).toContain("React.createElement");
    });

    it("keeps the esbuild options that Vite turns into oxc ones", async () => {
      const code = await compile(
        resolveFarmRenderer(),
        { jsx: "preserve" },
        { esbuild: { jsxDev: true, jsxInject: 'import "injected";' } },
      );
      expect(code).toMatch(/from "react\/jsx-dev-runtime"/);
      expect(code).toContain('import "injected"');
      expect(
        await compile(resolveFarmRenderer(), {}, { esbuild: { jsx: "transform", jsxDev: false } }),
      ).toContain("React.createElement");
    });
  });

  it("preserves an explicit serial production-build policy", () => {
    const renderer = resolveFarmRenderer({
      name: "stateful-compiler",
      vite: "stateful-renderer/vite",
      server: "stateful-renderer/server",
      client: "stateful-renderer/client",
      buildConcurrency: "serial",
    });

    expect(renderer.buildConcurrency).toBe("serial");
  });

  it("adds renderer component extensions without dropping JavaScript routes", () => {
    expect(
      getFarmRendererComponentExtensions({ componentExtensions: ["vue", ".VUE", "svelte"] }),
    ).toEqual([".ts", ".tsx", ".js", ".jsx", ".vue", ".svelte"]);
  });

  it("rejects incomplete renderer descriptors", () => {
    expect(() =>
      resolveFarmRenderer({
        name: "test",
        vite: "",
        server: "test-renderer/server",
        client: "test-renderer/client",
      }),
    ).toThrow(/renderer `vite` must be a non-empty string/i);
  });
});
