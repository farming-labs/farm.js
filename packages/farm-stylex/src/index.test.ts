import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build as viteBuild } from "vite";
import { stylex } from "./index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  delete (globalThis as Record<string, unknown>).__stylex_unplugin_store;
});

describe("stylex plugin", () => {
  it("prepends StyleX while preserving existing Vite options", async () => {
    const plugin = stylex({ externalPackages: ["@acme/ui"] });
    const configured = await plugin.configure?.(
      {
        plugins: [plugin],
        vite: {
          define: { __EXISTING__: "true" },
          plugins: [{ name: "existing" }],
        },
      },
      { config: {} as never, isDev: true, isProd: false } as never,
    );
    const vitePlugins = (configured as any).vite.plugins;

    expect(vitePlugins[0].name).toBe("@stylexjs/unplugin");
    expect(vitePlugins[0].enforce).toBe("pre");
    expect(vitePlugins[1].name).toBe("existing");
    expect((configured as any).vite.define).toEqual({ __EXISTING__: "true" });

    const dependencyConfig = vitePlugins[0].config({ optimizeDeps: {} });
    expect(dependencyConfig.optimizeDeps.exclude).toContain("@acme/ui");
    expect(dependencyConfig.ssr.optimizeDeps.exclude).toContain("@acme/ui");
  });

  it("injects development CSS before paint and the HMR runtime once", async () => {
    const plugin = stylex();
    await plugin.configure?.({ plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    const html = "<!doctype html><html><head><title>App</title></head><body></body></html>";
    const renderContext = { config: {} } as never;
    const first = await plugin.render?.html?.(html, { pathname: "/" }, renderContext);
    const second = await plugin.render?.html?.(first as string, { pathname: "/" }, renderContext);

    expect(first).toContain('<link rel="stylesheet" href="/virtual:stylex.css"');
    expect(first).toContain('<script type="module" src="/@id/virtual:stylex:runtime"');
    expect((second as string).match(/virtual:stylex\.css/g)).toHaveLength(1);
    expect((second as string).match(/virtual:stylex:runtime/g)).toHaveLength(1);
  });

  it("ignores head tags and asset markers inside comments", async () => {
    const plugin = stylex();
    await plugin.configure?.({ plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    const comment = '<!-- <link data-farm-stylex="css"> insert before </head> -->';
    const html = `<html><head>${comment}</head><body></body></html>`;
    const result = await plugin.render?.html?.(html, { pathname: "/" }, { config: {} } as never);
    expect(result).toContain(`${comment}<link rel="stylesheet"`);
    expect(result).toContain('data-farm-stylex="runtime"></script></head>');
  });

  it("prefixes development assets with Farm's base path", async () => {
    const plugin = stylex();
    const configured = await plugin.configure?.({ basePath: "/docs/", plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    const html = "<!doctype html><html><head></head><body></body></html>";

    const result = await plugin.render?.html?.(html, { pathname: "/docs" }, {
      config: { basePath: "/docs/" },
    } as never);

    expect(result).toContain('<link rel="stylesheet" href="/docs/virtual:stylex.css"');
    expect(result).toContain('<script type="module" src="/docs/@id/virtual:stylex:runtime"');

    let middleware:
      | ((request: { url?: string }, response: unknown, next: () => void) => void)
      | undefined;
    const basePathPlugin = (configured as any).vite.plugins[0];
    expect(basePathPlugin.name).toBe("farm:stylex-base-path");
    basePathPlugin.configureServer({
      middlewares: {
        use: (handler: typeof middleware) => {
          middleware = handler;
        },
      },
    });

    const cssRequest = { url: "/docs/virtual:stylex.css?t=1" };
    middleware?.(cssRequest, {}, vi.fn());
    expect(cssRequest.url).toBe("/virtual:stylex.css?t=1");

    const runtimeRequest = { url: "/docs/@id/virtual:stylex:runtime" };
    middleware?.(runtimeRequest, {}, vi.fn());
    expect(runtimeRequest.url).toBe("/@id/virtual:stylex:runtime");
  });

  it("does not mistake page content for injected development assets", async () => {
    const plugin = stylex();
    await plugin.configure?.({ plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    const html =
      '<!doctype html><html><head></head><body><code>data-farm-stylex="css" data-farm-stylex="runtime"</code></body></html>';

    const result = await plugin.render?.html?.(html, { pathname: "/" }, { config: {} } as never);

    expect(result).toContain('<link rel="stylesheet" href="/virtual:stylex.css"');
    expect(result).toContain('<script type="module" src="/@id/virtual:stylex:runtime"');
  });

  it("registers no HTML transform until configured for development", () => {
    // The production server imports the config without running `configure`. Any
    // `render.html` there makes it buffer every page instead of streaming.
    const plugin = stylex();
    expect(plugin.render).toBeUndefined();
  });

  it("registers no HTML transform when configured for a production build", async () => {
    const plugin = stylex();
    const configure = () =>
      plugin.configure?.({ plugins: [plugin] }, {
        config: {} as never,
        isDev: false,
        isProd: true,
      } as never);

    await configure();
    expect(plugin.render).toBeUndefined();

    // The same instance can be configured for dev and then for a build.
    await plugin.configure?.({ plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    expect(plugin.render?.html).toBeTypeOf("function");
    await configure();
    expect(plugin.render).toBeUndefined();
  });

  it("keeps production route evaluation transforms without development server hooks", async () => {
    const plugin = stylex();
    const configured = await plugin.configure?.({ plugins: [plugin] }, {
      config: {} as never,
      isDev: false,
      isProd: true,
    } as never);
    const vitePlugin = (configured as any).vite.plugins[0];

    expect(vitePlugin.apply({}, { command: "serve", mode: "production" })).toBe(true);
    expect(vitePlugin.transform).toBeTypeOf("function");
    expect(vitePlugin.configureServer).toBeUndefined();
    expect(vitePlugin.handleHotUpdate).toBeUndefined();
    expect(vitePlugin.transformIndexHtml).toBeUndefined();
  });

  it("includes rules collected from server route evaluation in client CSS", async () => {
    const root = await mkdtemp(path.join(process.cwd(), ".stylex-test-"));
    roots.push(root);
    await writeFile(path.join(root, "entry.ts"), 'import "./base.css";\n');
    await writeFile(path.join(root, "base.css"), "html { color-scheme: light; }\n");

    const plugin = stylex();
    const configured = await plugin.configure?.({ root, plugins: [plugin] }, {
      config: {} as never,
      isDev: false,
      isProd: true,
    } as never);
    const vitePlugin = (configured as any).vite.plugins[0];
    await vitePlugin.transform.call(
      {},
      [
        'import * as stylex from "@stylexjs/stylex";',
        "const styles = stylex.create({ marker: { color: 'rgb(91, 17, 203)' } });",
        "export const className = stylex.props(styles.marker).className;",
      ].join("\n"),
      path.join(root, "server-only.tsx"),
    );

    await viteBuild({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: (configured as any).vite.plugins,
      css: { postcss: { plugins: [] } },
      build: {
        outDir: "dist",
        lib: { entry: path.join(root, "entry.ts"), formats: ["es"] },
      },
    });

    const cssFiles = await findCssFiles(path.join(root, "dist"));
    expect(cssFiles).toHaveLength(1);
    expect(await readFile(cssFiles[0]!, "utf8")).toContain("#5b11cb");
  });

  it("adds its rules to farm-client.css, keeping the name, when the client splits CSS by page", async () => {
    const root = await mkdtemp(path.join(process.cwd(), ".stylex-test-"));
    roots.push(root);
    await writeFile(path.join(root, "entry.ts"), 'import "./base.css";\nimport("./page");\n');
    await writeFile(path.join(root, "base.css"), "html { color-scheme: light; }\n");
    await writeFile(path.join(root, "page.ts"), 'import "./page.css";\nexport {};\n');
    await writeFile(path.join(root, "page.css"), ".page { color: red; }\n");

    const plugin = stylex();
    const configured = await plugin.configure?.({ root, plugins: [plugin] }, {
      config: {} as never,
      isDev: false,
      isProd: true,
    } as never);
    const vitePlugin = (configured as any).vite.plugins[0];
    await vitePlugin.transform.call(
      {},
      [
        'import * as stylex from "@stylexjs/stylex";',
        "const styles = stylex.create({ marker: { color: 'rgb(91, 17, 203)' } });",
        "export const className = stylex.props(styles.marker).className;",
      ].join("\n"),
      path.join(root, "server-only.tsx"),
    );

    // Farm.js's web client build: CSS split by chunk, the entry's stylesheet named farm-client.css.
    await viteBuild({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: (configured as any).vite.plugins,
      css: { postcss: { plugins: [] } },
      build: {
        outDir: "dist",
        cssCodeSplit: true,
        rollupOptions: {
          input: { "farm-client": path.join(root, "entry.ts") },
          output: {
            assetFileNames: (asset: { name?: string }) =>
              asset.name === "farm-client.css"
                ? "farm-client.css"
                : "assets/[name]-h[hash][extname]",
          },
        },
      },
    });

    // Forward slashes on Windows too, as the bundle names files.
    const cssFiles = (await findCssFiles(path.join(root, "dist"))).map((file) =>
      path.relative(path.join(root, "dist"), file).split(path.sep).join("/"),
    );
    expect(cssFiles).toContain("farm-client.css");
    expect(cssFiles.filter((file) => file.startsWith("farm-client"))).toEqual(["farm-client.css"]);
    const appCss = await readFile(path.join(root, "dist", "farm-client.css"), "utf8");
    expect(appCss).toContain("color-scheme");
    expect(appCss).toContain("#5b11cb");
    const pageCss = cssFiles.find((file) => file.startsWith("assets/page-"))!;
    expect(await readFile(path.join(root, "dist", pageCss), "utf8")).not.toContain("#5b11cb");
  });

  it("adds its rules to the client's CSS when the server build finishes first", async () => {
    const root = await createStyledFixture();
    const plugins = await configureProductionPlugins(root);
    await buildFixture(root, "server", plugins);
    await buildFixture(root, "client", plugins);

    const [css] = await findCssFiles(path.join(root, "client"));
    expect(await readFile(css!, "utf8")).toContain("#5b11cb");
  });

  it("waits for the rules of components that only render on the server", async () => {
    const root = await createStyledFixture();
    await writeFile(path.join(root, "client.ts"), 'import "./base.css";\n');
    const plugins = await configureProductionPlugins(root);

    let settle!: () => void;
    const settled = new Promise<void>((resolve) => (settle = resolve));
    let clientBuilt = false;
    const client = buildFixture(root, "client", [
      ...plugins,
      { name: "farm:server-bundle", api: { settled } },
      { name: "client-built", buildEnd: () => void (clientBuilt = true) },
    ]);
    // Farm.js builds both at once. Start the server's only after the client has read its modules.
    await expect.poll(() => clientBuilt).toBe(true);
    await buildFixture(root, "server", plugins).finally(settle);
    await client;

    const [css] = await findCssFiles(path.join(root, "client"));
    expect(await readFile(css!, "utf8")).toContain("#5b11cb");
  });

  it("rejects duplicate StyleX instances", async () => {
    const plugin = stylex();
    const other = stylex();
    expect(() =>
      plugin.configure?.({ plugins: [plugin, other] }, {
        config: {} as never,
        isDev: true,
        isProd: false,
      } as never),
    ).toThrow("one stylex() plugin instance");
  });

  it("compiles StyleX source shipped by an external package", async () => {
    const root = await mkdtemp(path.join(process.cwd(), ".stylex-test-"));
    roots.push(root);
    const packageRoot = path.join(root, "node_modules", "@acme", "ui");
    await mkdir(packageRoot, { recursive: true });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "stylex-fixture",
        private: true,
        dependencies: { "@acme/ui": "1.0.0" },
      }),
    );
    await writeFile(
      path.join(packageRoot, "package.json"),
      JSON.stringify({
        name: "@acme/ui",
        version: "1.0.0",
        type: "module",
        exports: "./index.tsx",
      }),
    );
    await writeFile(
      path.join(packageRoot, "index.tsx"),
      [
        'import * as stylex from "@stylexjs/stylex";',
        "const styles = stylex.create({ root: { backgroundColor: 'rgb(12, 34, 56)' } });",
        "export const className = stylex.props(styles.root).className;",
      ].join("\n"),
    );
    await writeFile(path.join(root, "entry.ts"), 'export { className } from "@acme/ui";\n');

    const plugin = stylex({ externalPackages: ["@acme/ui"] });
    const configured = await plugin.configure?.({ root, plugins: [plugin] }, {
      config: {} as never,
      isDev: false,
      isProd: true,
    } as never);
    await viteBuild({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: (configured as any).vite.plugins,
      css: { postcss: { plugins: [] } },
      build: {
        outDir: "dist",
        lib: { entry: path.join(root, "entry.ts"), formats: ["es"] },
      },
    });

    const cssFiles = await findCssFiles(path.join(root, "dist"));
    expect(cssFiles).toHaveLength(1);
    expect(await readFile(cssFiles[0]!, "utf8")).toContain("#0c2238");
  });
});

/** A server and a client entry that share a component with styles, and a plain stylesheet. */
async function createStyledFixture(): Promise<string> {
  const root = await mkdtemp(path.join(process.cwd(), ".stylex-test-"));
  roots.push(root);
  await writeFile(path.join(root, "base.css"), "html { color-scheme: light; }\n");
  await writeFile(
    path.join(root, "marker.ts"),
    [
      'import * as stylex from "@stylexjs/stylex";',
      "const styles = stylex.create({ marker: { color: 'rgb(91, 17, 203)' } });",
      "export const className = stylex.props(styles.marker).className;",
    ].join("\n"),
  );
  for (const entry of ["server.ts", "client.ts"]) {
    await writeFile(
      path.join(root, entry),
      'import "./base.css";\nexport { className } from "./marker";\n',
    );
  }
  return root;
}

async function configureProductionPlugins(root: string): Promise<any[]> {
  const plugin = stylex();
  const configured = await plugin.configure?.({ root, plugins: [plugin] }, {
    config: {} as never,
    isDev: false,
    isProd: true,
  } as never);
  return (configured as any).vite.plugins;
}

function buildFixture(root: string, name: "server" | "client", plugins: any[]) {
  return viteBuild({
    configFile: false,
    root,
    logLevel: "silent",
    plugins,
    css: { postcss: { plugins: [] } },
    build: {
      outDir: name,
      emptyOutDir: true,
      ...(name === "server"
        ? { ssr: path.join(root, "server.ts"), ssrEmitAssets: true }
        : { lib: { entry: path.join(root, "client.ts"), formats: ["es"] as const } }),
    },
  });
}

async function findCssFiles(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await findCssFiles(entryPath)));
    else if (entry.name.endsWith(".css")) found.push(entryPath);
  }
  return found;
}
