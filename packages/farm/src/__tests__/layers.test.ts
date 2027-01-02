// @vitest-environment node

import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APIRouteManager } from "../api/route-manager";
import { loadConfig, resolveConfig } from "../config";
import { resolveEnv } from "../env";
import {
  getFarmAppDirectories,
  getFarmLayerAliases,
  getFarmSourceRoots,
  resolveFarmLayers,
} from "../layers";
import { MiddlewareManager } from "../middleware/manager";
import { discoverMiddlewareRoutes, hasFarmRuntimeConfigModule } from "../nitro/universal-build";
import { RouteManager } from "../routing/route-manager";
import { createProgrammaticRouteModuleId } from "../routes-shared";
import { logger, toViteModuleId } from "../utils";
import { farmAppUsesRscPipeline, resolveFarmRscCheckConfig } from "../server-components-status";
import { farmPlugin } from "../vite";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("Farm layers", () => {
  it("warns once for a layer's output option without inheriting it", async ({ onTestFinished }) => {
    const root = createProject();
    createLayer(root, "base", { config: 'export default { output: "export" };' });
    const project = { root, extends: ["./layers/base"] };
    const merged = await resolveFarmLayers(project, { root, mode: "production" });
    expect(merged.config).not.toHaveProperty("output");

    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    for (const input of [project, { ...project, output: "standalone" }]) {
      const config = await resolveConfig(input, "production");
      expect(config).not.toHaveProperty("output");
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        'The top-level "output" option is not supported and has no effect. Configure `deploy.target`, `deploy.preset`, or `deploy.outputDir` for deployment output, and use route rendering configuration for static pages.',
      );
      warn.mockClear();
    }
  });

  it("replaces a schema-bound mount without merging its models into the new driver", async () => {
    const root = createProject();
    createLayer(root, "base", {
      config: `const bound = { driver: "sqlite", managed: true, schema: { _tag: "schema", models: { legacy: {} } } };
        export default { storage: { mounts: { keep: bound, raw: bound, replace: bound } } };`,
    });
    const next = {
      driver: "redis",
      managed: true,
      schema: { _tag: "schema", models: { draft: {} } },
    };
    const raw = { driver: "memory" };
    const { config } = await resolveFarmLayers(
      { extends: ["./layers/base"], storage: { mounts: { replace: next, raw } } },
      { root, mode: "development" },
    );
    expect(config.storage.mounts.replace).toBe(next);
    expect(config.storage.mounts.raw).toEqual(raw);
    expect(config.storage.mounts).toHaveProperty("keep.schema.models.legacy");
  });

  it("does not mix an adapter, a driver or an integration of a layer with the app's", async () => {
    const root = createProject();
    createLayer(root, "base", {
      config: `const implementation = { name: "layer", get() {}, onlyInLayer() {} };
        export default {
          cache: { adapter: implementation, maxEntries: 5 },
          integrations: { auth: { type: "layer", provider: "layer" }, mail: { type: "mail" } },
          storage: {
            mounts: { files: { driver: "fs-lite", base: "./files" }, own: { driver: implementation, base: "layer" } },
          },
        };`,
    });
    const own = { name: "app", get() {} };
    const { config } = await resolveFarmLayers(
      {
        extends: ["./layers/base"],
        cache: { adapter: own, namespace: "app" },
        integrations: { auth: { type: "app" } },
        storage: { mounts: { files: { base: "./data" }, own: { driver: own } } },
      },
      { root, mode: "development" },
    );

    expect(config.cache).toEqual({ adapter: own, maxEntries: 5, namespace: "app" });
    expect(config.integrations).toEqual({ auth: { type: "app" }, mail: { type: "mail" } });
    expect(config.storage.mounts).toEqual({
      files: { driver: "fs-lite", base: "./data" },
      own: { driver: own, base: "layer" },
    });
  });

  it("keeps an app's parse-only env override over a layer's Standard Schema", async () => {
    const root = createProject();
    createLayer(root, "base", {
      config: `export default { env: { server: { PORT: {
        limits: { min: 1024 },
        parse(value) { return Number(value); },
        "~standard": { version: 1, vendor: "layer", validate: (value) => ({ value: Number(value) }) },
      } } } };`,
    });
    const { config } = await resolveFarmLayers(
      {
        extends: ["./layers/base"],
        env: {
          server: {
            PORT: {
              limits: { max: 8080 },
              parse(this: { limits: { min: number; max: number } }, value: unknown) {
                const port = Number(value);
                if (port < this.limits.min || port > this.limits.max)
                  throw new Error("out of range");
                return port;
              },
            },
          },
        },
      },
      { root, mode: "development" },
    );

    expect(config.env.server.PORT.limits).toEqual({ min: 1024, max: 8080 });
    expect(config.env.server.PORT).not.toHaveProperty("~standard");
    expect(() => resolveEnv(config.env, { PORT: "80" })).toThrow(
      'Invalid server env "PORT": out of range',
    );
    expect(resolveEnv(config.env, { PORT: "3000" }).server.PORT).toBe(3000);
  });

  it("lets the RSC check see the protections a layer adds", async () => {
    const root = createProject();
    createLayer(root, "admin", {
      config: `export default { auth: { protectedRoutes: ["/admin/**"] }, routeRules: { "/admin/**": { headers: { "X-Frame-Options": "DENY" } } } };`,
    });
    // The RSC packages, so the check does not fall back for missing ones.
    for (const name of ["@farm.js/plugin", "@vitejs/plugin-rsc", "react-server-dom-webpack"]) {
      const dir = path.join(root, "node_modules", ...name.split("/"));
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name }));
    }
    const config = {
      extends: ["./layers/admin"],
      experimental: { serverComponents: { mode: "rsc" as const } },
    };
    // The project config alone sets neither.
    expect(farmAppUsesRscPipeline(config, root)).toBe(true);
    const merged = await resolveFarmRscCheckConfig(config, root, "production");
    expect(() => farmAppUsesRscPipeline(merged, root)).toThrow(
      "does not run `auth`, `routeRules` yet",
    );
    // Without layers it only moves the deprecated spelling up.
    const plain = { experimental: { serverComponents: { mode: "rsc" as const } } };
    expect(await resolveFarmRscCheckConfig(plain, root, "development")).toEqual({
      serverComponents: { mode: "rsc" },
      experimental: {},
    });
    const current = { serverComponents: { mode: "rsc" as const } };
    expect(await resolveFarmRscCheckConfig(current, root, "development")).toBe(current);
  });

  it("keeps the app's server components engine over a layer's on either spelling", async () => {
    const root = createProject();
    createLayer(root, "rsc", { config: `export default { serverComponents: { mode: "rsc" } };` });
    createLayer(root, "legacy", {
      config: `export default { experimental: { serverComponents: { mode: "rsc" } } };`,
    });

    // The app's deprecated spelling still wins over a layer's top-level key.
    const app = {
      root,
      extends: ["./layers/rsc"],
      experimental: { serverComponents: { mode: "islands" as const } },
    };
    const checked = await resolveFarmRscCheckConfig(app, root, "production");
    expect(checked?.serverComponents).toEqual({ mode: "islands" });
    expect(farmAppUsesRscPipeline(checked, root)).toBe(false);
    expect((await resolveConfig(app, "production")).serverComponents).toEqual({ mode: "islands" });

    // A layer's deprecated spelling moves up as well, under the app's own value.
    const overLegacy = { root, extends: ["./layers/legacy"], serverComponents: true };
    const merged = await resolveFarmRscCheckConfig(overLegacy, root, "production");
    expect(merged?.serverComponents).toBe(true);
    expect(merged?.experimental?.serverComponents).toBeUndefined();
    expect((await resolveConfig(overLegacy, "production")).serverComponents).toBe(true);
  });

  it("consumes layers directly from an application's farm.config.ts", async () => {
    const root = createProject();
    const scope = path.join(root, "node_modules", "@farm.js");
    mkdirSync(scope, { recursive: true });
    symlinkSync(
      fileURLToPath(new URL("../../", import.meta.url)),
      path.join(scope, "core"),
      "junction",
    );
    createLayer(root, "commerce", {
      config: `export default { routeRules: { "/shop/**": { swr: 120 } } };`,
    });
    writeFileSync(
      path.join(root, "farm.config.ts"),
      `
        import { defineConfig } from "@farm.js/core";
        export default defineConfig({
          extends: ["./layers/commerce"],
          routeRules: { "/shop/checkout": { render: "dynamic" } }
        });
      `,
    );

    const userConfig = await loadConfig(root, undefined, "development");
    const config = await resolveConfig(userConfig!, "development");

    expect(config.layers.map((layer) => layer.name)).toEqual(["commerce"]);
    expect(config.routeRules).toMatchObject({
      "/shop/**": { swr: 120 },
      "/shop/checkout": { render: "dynamic" },
    });
  });

  it("loads ordinary local Farm directories and applies project overrides", async () => {
    const root = createProject();
    createLayer(root, "base", {
      config: `
        export default {
          basePath: "/base",
          experimental: { serverComponents: true },
          routeRules: { "/shared/**": { swr: 60 } },
          plugins: [{ name: "base-plugin" }],
          middleware: { handler() {} },
          serverActions: { bodySizeLimit: "500kb" },
          outDir: "layer-dist"
        };
      `,
    });
    createLayer(root, "admin", {
      config: `
        export default {
          routeRules: {
            "/shared/**": { render: "dynamic" },
            "/admin/**": { render: "dynamic" }
          },
          plugins: [{ name: "admin-plugin" }],
          middleware: { handler() {} },
          serverActions: { bodySizeLimit: "750kb" }
        };
      `,
    });

    const resolved = await resolveConfig(
      {
        root,
        extends: ["./layers/base", "./layers/admin"],
        basePath: "/project",
        plugins: [{ name: "project-plugin" }],
        serverActions: { bodySizeLimit: "1mb" },
      },
      "development",
    );

    expect(resolved.layers.map((layer) => layer.name)).toEqual(["base", "admin"]);
    expect(resolved.basePath).toBe("/project");
    expect(resolved.outDir).toBe("dist");
    expect(resolved.experimental.serverComponents).toBe(true);
    expect(resolved.routeRules["/shared/**"]).toMatchObject({
      swr: 60,
      render: "dynamic",
    });
    expect(resolved.routeRules["/admin/**"]).toMatchObject({ render: "dynamic" });
    expect(resolved.plugins.map((plugin) => plugin.name)).toEqual([
      "base-plugin",
      "admin-plugin",
      "project-plugin",
    ]);
    expect(hasFarmRuntimeConfigModule(resolved, null)).toBe(true);
    expect(Array.isArray(resolved.middleware)).toBe(true);
    expect(resolved.serverActions.bodySizeLimit).toBe(1_000_000);
  });

  it("supports nested extends and resolves them relative to the declaring layer", async () => {
    const root = createProject();
    createLayer(root, "foundation", {
      config: `export default { routeRules: { "/foundation": { prerender: true } } };`,
    });
    createLayer(root, "commerce", {
      config: `
        export default {
          extends: ["../foundation"],
          routeRules: { "/shop": { render: "dynamic" } }
        };
      `,
    });

    const resolution = await resolveFarmLayers(
      { root, extends: ["./layers/commerce"] },
      { root, mode: "development" },
    );

    expect(resolution.layers.map((layer) => layer.name)).toEqual(["foundation", "commerce"]);
    expect(resolution.config.routeRules).toMatchObject({
      "/foundation": { prerender: true },
      "/shop": { render: "dynamic" },
    });
  });

  it("loads installed package layers without package-specific Farm metadata", async () => {
    const root = createProject();
    const packageRoot = path.join(root, "node_modules", "@company", "admin-layer");
    mkdirSync(path.join(packageRoot, "src", "app", "admin"), { recursive: true });
    writeFileSync(
      path.join(packageRoot, "package.json"),
      JSON.stringify({
        name: "@company/admin-layer",
        version: "1.0.0",
        exports: { ".": "./index.js" },
      }),
    );
    writeFileSync(path.join(packageRoot, "index.js"), "export {};\n");
    const helperRoot = path.join(packageRoot, "node_modules", "layer-helper");
    mkdirSync(helperRoot, { recursive: true });
    writeFileSync(
      path.join(helperRoot, "package.json"),
      JSON.stringify({ name: "layer-helper", version: "1.0.0", type: "module", main: "index.js" }),
    );
    writeFileSync(path.join(helperRoot, "index.js"), "export const adminSWR = 180;\n");
    writeFileSync(
      path.join(packageRoot, "farm.config.js"),
      `import { adminSWR } from "layer-helper";
       export default { routeRules: { "/admin/**": { render: "dynamic", swr: adminSWR } } };\n`,
    );
    writeFileSync(
      path.join(packageRoot, "src", "app", "admin", "page.tsx"),
      "export default function Admin() { return null; }\n",
    );

    const resolution = await resolveFarmLayers(
      { root, extends: ["@company/admin-layer"] },
      { root, mode: "development" },
    );

    expect(resolution.layers).toEqual([
      expect.objectContaining({
        source: "@company/admin-layer",
        name: "admin-layer",
        root: packageRoot,
        srcDir: "src",
      }),
    ]);
    expect(resolution.config.routeRules["/admin/**"]).toMatchObject({
      render: "dynamic",
      swr: 180,
    });
  });

  it("exposes ordered source roots, app directories, and automatic aliases", async () => {
    const root = createProject();
    const commerceRoot = createLayer(root, "commerce");
    const resolution = await resolveFarmLayers(
      { root, srcDir: "source", extends: ["./layers/commerce"] },
      { root, mode: "development" },
    );

    expect(getFarmSourceRoots(resolution.config)).toEqual([
      { name: "commerce", root: commerceRoot, srcDir: "src", layer: true },
      { name: "project", root, srcDir: "source", layer: false },
    ]);
    expect(getFarmAppDirectories(resolution.config)).toEqual([
      path.join(commerceRoot, "src", "app"),
      path.join(root, "source", "app"),
    ]);
    expect(getFarmLayerAliases(resolution.layers)).toEqual({
      "#layers/commerce": path.join(commerceRoot, "src"),
    });
  });

  it("rejects recursive layers with a useful cycle", async () => {
    const root = createProject();
    createLayer(root, "a", { config: `export default { extends: ["../b"] };` });
    createLayer(root, "b", { config: `export default { extends: ["../a"] };` });

    await expect(
      resolveFarmLayers({ root, extends: ["./layers/a"] }, { root, mode: "development" }),
    ).rejects.toThrow("./layers/a -> ../b -> ../a");
  });

  it("rejects invalid layer entries and layer srcDir escapes", async () => {
    const root = createProject();
    createLayer(root, "unsafe", { config: `export default { srcDir: "../outside" };` });

    await expect(
      resolveFarmLayers({ root, extends: ["./layers/unsafe"] }, { root, mode: "development" }),
    ).rejects.toThrow("cannot leave the layer root");

    await expect(
      resolveFarmLayers({ root, extends: [""] }, { root, mode: "development" }),
    ).rejects.toThrow("must be a non-empty string");
  });

  it("discovers inherited routes and lets project files replace matching layer files", async () => {
    const root = createProject();
    const baseRoot = createLayer(root, "base");
    writeSource(baseRoot, "src/app/layout.tsx");
    writeSource(baseRoot, "src/app/products/page.tsx");
    writeSource(baseRoot, "src/app/admin/page.tsx");
    writeSource(baseRoot, "src/app/products/loading.tsx");
    writeSource(baseRoot, "src/app/users/[id]/page.tsx");
    writeSource(baseRoot, "src/app/@modal/(.)users/[id]/page.tsx");
    writeSource(root, "src/app/products/page.tsx");
    writeSource(root, "src/app/users/[slug]/page.tsx");

    const config = await resolveConfig({ root, extends: ["./layers/base"] }, "development");
    const manager = new RouteManager(config as any);
    await manager.discoverRoutes();

    expect(manager.getRoutes().get("/products")?.modulePath).toBe(
      path.join(root, "src/app/products/page.tsx"),
    );
    expect(manager.getRoutes().get("/admin")?.modulePath).toBe(
      path.join(baseRoot, "src/app/admin/page.tsx"),
    );
    expect(manager.getLayouts().get("/")?.modulePath).toBe(
      path.join(baseRoot, "src/app/layout.tsx"),
    );
    expect(manager.getLoadings().get("/products")?.modulePath).toBe(
      path.join(baseRoot, "src/app/products/loading.tsx"),
    );
    expect(manager.getRoutes().has("/users/[id]")).toBe(false);
    expect(manager.getRoutes().get("/users/[slug]")?.modulePath).toBe(
      path.join(root, "src/app/users/[slug]/page.tsx"),
    );
    expect(
      [...manager.getRouteSlots().values()].some(
        (slot) => slot.interception && slot.pattern === "/users/[id]",
      ),
    ).toBe(true);
    expect(
      manager.generateClientManifest(root).routes.find((route) => route.pattern === "/admin")
        ?.modulePath,
    ).toBe("/layers/base/src/app/admin/page.tsx");
  });

  it("applies the same precedence to APIs and filesystem middleware", async () => {
    const root = createProject();
    const baseRoot = createLayer(root, "base");
    writeSource(baseRoot, "src/app/api/catalog/route.ts");
    writeSource(baseRoot, "src/app/api/admin/route.ts");
    writeSource(root, "src/app/api/catalog/route.ts");
    writeSource(baseRoot, "src/app/middleware.ts");
    writeSource(baseRoot, "src/app/admin/middleware.ts");
    writeSource(root, "src/app/middleware.ts");

    const config = await resolveConfig({ root, extends: ["./layers/base"] }, "development");
    const loadModule = async (filePath: string) => ({
      GET: () => new Response(filePath.startsWith(path.join(root, "src")) ? "project" : "layer"),
      default: Object.assign(async () => undefined, { filePath }),
    });
    const vite = { environments: { ssr: { runner: { import: loadModule } } } } as any;
    const appDirs = getFarmAppDirectories(config);

    const apiManager = new APIRouteManager(appDirs, vite);
    await apiManager.discoverRoutes();
    expect(
      await (await apiManager.getHandler()!(new Request("http://farm.test/api/catalog"))).text(),
    ).toBe("project");
    expect(
      await (await apiManager.getHandler()!(new Request("http://farm.test/api/admin"))).text(),
    ).toBe("layer");

    const middlewareManager = new MiddlewareManager(appDirs, vite);
    await middlewareManager.discover();
    const middleware = middlewareManager.getMiddlewares();
    expect(middleware.find((entry) => entry.path === "/")?.filePath).toBe(
      path.join(root, "src/app/middleware.ts"),
    );
    expect(middleware.find((entry) => entry.path === "/admin")?.filePath).toBe(
      path.join(baseRoot, "src/app/admin/middleware.ts"),
    );

    expect(await discoverMiddlewareRoutes(appDirs)).toEqual([
      { path: "/", filePath: path.join(root, "src/app/middleware.ts") },
      { path: "/admin", filePath: path.join(baseRoot, "src/app/admin/middleware.ts") },
    ]);
  });

  it("lets a project programmatic route override a layer programmatic route", async () => {
    const root = createProject();
    const baseRoot = createLayer(root, "base");
    const layerRoutes = writeSource(baseRoot, "src/routes.ts");
    const projectRoutes = writeSource(root, "src/routes.ts");
    const component = () => null;
    const vite = {
      environments: {
        ssr: {
          runner: {
            async import(filePath: string) {
              return {
                default: {
                  __farmRoutes: true,
                  routes: [{ kind: "page", path: "/reports", component, metadata: { filePath } }],
                },
              };
            },
          },
        },
      },
    } as any;
    const config = await resolveConfig({ root, extends: ["./layers/base"] }, "development");
    const manager = new RouteManager(config as any, vite);

    await manager.discoverRoutes();

    expect(manager.getRoutes().get("/reports")?.modulePath).toContain(projectRoutes);
    expect(manager.getRoutes().get("/reports")?.modulePath).not.toContain(layerRoutes);
  });

  it("registers layer aliases and filesystem access with Vite", async () => {
    const root = createProject();
    const layerRoot = createLayer(root, "commerce");
    const plugin = farmPlugin({
      root,
      layers: [
        {
          source: "./layers/commerce",
          name: "commerce",
          root: layerRoot,
          srcDir: "src",
        },
      ],
    });
    const configHook = plugin.config as (...args: any[]) => any;

    // Farm merges its aliases after the app's into the config itself: Vite would put returned
    // aliases first.
    const userConfig: { resolve?: { alias?: unknown } } = {};
    const viteConfig = await configHook(userConfig, { command: "serve", mode: "development" });

    expect(userConfig.resolve?.alias).toEqual({
      "#layers/commerce": path.join(layerRoot, "src"),
      // `@/` resolves to the app's source directory, as in production builds.
      "@": path.resolve(root, "src"),
    });
    expect(viteConfig.server.fs.allow).toEqual([root, layerRoot]);
  });

  it("imports an external programmatic route through Vite's filesystem namespace", async () => {
    const root = createProject();
    const externalRoot = realpathSync(mkdtempSync(path.join(tmpdir(), "farm-external-layer-")));
    temporaryRoots.push(externalRoot);
    const routeFile = writeSource(externalRoot, "src/routes.ts");
    const plugin = farmPlugin({ root });
    const moduleId = createProgrammaticRouteModuleId(routeFile, "page", "/reports");

    // The server copy imports the routes file; the browser copy never does.
    const source = await (
      plugin.load as (id: string, options: { ssr: boolean }) => Promise<string>
    )(moduleId, { ssr: true });

    expect(source).toContain(`from ${JSON.stringify(toViteModuleId(routeFile, root))}`);
    expect(source).not.toContain(`from ${JSON.stringify(routeFile)}`);
  });
});

function createProject(): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "farm-layers-")));
  temporaryRoots.push(root);
  mkdirSync(path.join(root, "src", "app"), { recursive: true });
  return root;
}

function createLayer(projectRoot: string, name: string, options: { config?: string } = {}): string {
  const root = path.join(projectRoot, "layers", name);
  mkdirSync(path.join(root, "src", "app"), { recursive: true });
  if (options.config) {
    writeFileSync(path.join(root, "farm.config.ts"), options.config);
  }
  return root;
}

function writeSource(root: string, relativePath: string): string {
  const filePath = path.join(root, relativePath);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, "export default function LayerFixture() { return null; }\n");
  return filePath;
}
