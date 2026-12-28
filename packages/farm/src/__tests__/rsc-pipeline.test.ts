import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type HotUpdateOptions, type InlineConfig } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadFarmDevModule } from "../dev-module";
import { getResolvedEnv, setEnv } from "../env";
import {
  createFarmRscDevServer,
  createFarmRscViteConfig,
  farmAppUsesRscPipeline,
  farmConfigUsesServerComponents,
} from "../rsc-pipeline";
import { inspectFarmServerComponents } from "../server-components-status";
import { logger } from "../utils";
import { getAvailablePort } from "./dev-server-port";

const roots: string[] = [];

/** An app whose RSC packages record what the Farm config hands them. */
function createApp(packages: { plugin?: boolean; rsc?: boolean; flight?: boolean } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-config-"));
  roots.push(root);
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app", type: "module" }));
  const addPackage = (name: string, manifest: object, files: Record<string, string>) => {
    const dir = path.join(root, "node_modules", ...name.split("/"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name, type: "module", ...manifest }),
    );
    for (const [file, source] of Object.entries(files)) writeFileSync(path.join(dir, file), source);
  };
  if (packages.plugin !== false) {
    // Only an import condition, as the real package exports it.
    addPackage(
      "@farm.js/plugin",
      { exports: { "./rsc": { types: "./rsc.d.ts", import: "./rsc.js" } } },
      {
        "rsc.js": `export function defineConfig(config) { return { farm: config, plugins: config.plugins, server: { port: config.port } }; }
export function nitro(options) { return { name: "nitro", options }; }`,
      },
    );
  }
  if (packages.rsc !== false) {
    addPackage(
      "@vitejs/plugin-rsc",
      { exports: { ".": { import: "./index.js" } } },
      { "index.js": `export default function rsc(options) { return { name: "rsc", options }; }` },
    );
  }
  if (packages.flight !== false) addPackage("react-server-dom-webpack", {}, {});
  return root;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("experimental.serverComponents from farm.config", () => {
  it("is on only for an explicit rsc mode", () => {
    expect(
      farmConfigUsesServerComponents({ experimental: { serverComponents: { mode: "rsc" } } }),
    ).toBe(true);
    // `true` is islands mode, on Farm's own pipeline.
    expect(farmConfigUsesServerComponents({ experimental: { serverComponents: true } })).toBe(
      false,
    );
    expect(farmConfigUsesServerComponents({ experimental: { serverComponents: false } })).toBe(
      false,
    );
    expect(farmConfigUsesServerComponents({})).toBe(false);
    expect(farmConfigUsesServerComponents(undefined)).toBe(false);
  });

  it("runs `true` in islands mode without the RSC packages and without a warning", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const flag = { experimental: { serverComponents: true } };
    expect(farmAppUsesRscPipeline(flag, createApp({ plugin: false, rsc: false }))).toBe(false);
    expect(farmAppUsesRscPipeline(flag, createApp())).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps islands mode off the rsc pipeline, and takes it for an explicit rsc mode without packages", () => {
    // Islands mode runs on Farm's own pipeline, never the RSC one.
    expect(
      farmAppUsesRscPipeline(
        { experimental: { serverComponents: { mode: "islands" } } },
        createApp(),
      ),
    ).toBe(false);
    // `{ mode: "rsc" }` takes the pipeline, which then names the packages to install.
    expect(
      farmAppUsesRscPipeline(
        { experimental: { serverComponents: { mode: "rsc" } } },
        createApp({ plugin: false, rsc: false }),
      ),
    ).toBe(true);
  });

  it("configures the RSC pipeline on @vitejs/plugin-rsc from the Farm config", async () => {
    const root = createApp();
    const middleware = () => undefined;
    const appPlugin = { name: "app-plugin" };
    const config = (await createFarmRscViteConfig(
      {
        srcDir: "web",
        distDir: ".output",
        basePath: "/docs",
        trailingSlash: true,
        middleware,
        images: { provider: "none" },
        md: false,
        i18n: { locales: ["en"], defaultLocale: "en" },
        experimental: { serverComponents: { mode: "rsc" }, serverActions: true },
        vite: {
          plugins: [appPlugin, { name: "@tailwindcss/vite:scan" }],
          resolve: { alias: { "#app": "/web" } },
        },
      },
      { root, command: "build", preset: "node-server", outputDir: ".farm/.output" },
    )) as Record<string, any>;

    expect(config.root).toBe(root);
    expect(config.configFile).toBe(false);
    expect(config.mode).toBe("production");
    expect(config.farm).toMatchObject({
      srcDir: "web",
      basePath: "/docs",
      trailingSlash: true,
      middleware,
      images: { provider: "none" },
      md: false,
      experimental: { serverComponents: { mode: "rsc" }, serverActions: true },
    });
    // Read by the pipeline's own config hook rather than defineConfig.
    expect(config.distDir).toBe(".output");
    expect(config.i18n).toEqual({ locales: ["en"], defaultLocale: "en" });
    expect(config.resolve).toEqual({ alias: { "#app": "/web" } });

    const plugins = config.plugins.flat(Infinity) as Array<{ name: string }>;
    const names = plugins.map((plugin) => plugin.name);
    // The app's own Tailwind plugin is not added twice; the package-import rewrite runs first.
    expect(names).toEqual([
      "farm:package-imports",
      "farm:config-dirname",
      "app-plugin",
      "@tailwindcss/vite:scan",
      "rsc",
      "nitro",
    ]);
    const byName = Object.fromEntries(plugins.map((plugin) => [plugin.name, plugin]));
    expect(byName.rsc.options).toEqual({
      serverHandler: false,
      entries: {
        rsc: "./.farm/rsc-entries/entry.rsc.tsx",
        ssr: "./.farm/rsc-entries/entry.ssr.tsx",
        client: "./.farm/rsc-entries/entry.browser.tsx",
      },
    });
    // The build lands where farm start and the platform look for it.
    expect(byName.nitro.options.config).toEqual({
      preset: "node-server",
      outputDir: path.join(root, ".farm", ".output"),
    });
  });

  it("passes the theme on, with Tailwind's dark variant ahead of the app's plugins", async () => {
    const root = createApp();
    const theme = { default: "dark" as const };
    const config = (await createFarmRscViteConfig(
      { theme, vite: { plugins: [{ name: "@tailwindcss/vite:scan" }] } },
      { root, command: "build" },
    )) as Record<string, any>;
    expect(config.theme).toEqual(theme);
    const names = (config.plugins.flat(Infinity) as Array<{ name: string }>).map(
      ({ name }) => name,
    );
    expect(names.indexOf("farm:theme-css")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("farm:theme-css")).toBeLessThan(names.indexOf("@tailwindcss/vite:scan"));
    const status = inspectFarmServerComponents(
      { experimental: { serverComponents: { mode: "rsc" } }, theme },
      root,
    );
    expect(status.ignoredKeys).toEqual([]);
  });

  it("passes deploy.vercel.skewProtection to the Nitro build on Vercel", async () => {
    const root = createApp();
    const nitroOptions = async (preset: string, skewProtection: boolean) => {
      const config = (await createFarmRscViteConfig(
        { deploy: { vercel: { skewProtection } } },
        { root, command: "build", preset, outputDir: ".farm/.output" },
      )) as Record<string, any>;
      const plugins = config.plugins.flat(Infinity) as Array<{ name: string; options?: any }>;
      return plugins.find((plugin) => plugin.name === "nitro")!.options.config.nitro;
    };

    expect(await nitroOptions("vercel", false)).toEqual({ vercel: { skewProtection: false } });
    expect(await nitroOptions("node-server", true)).toBeUndefined();
  });

  it("adds the mobile client for a mobile block: an entry in builds, inline under farm dev --mobile", async () => {
    const root = createApp();
    const previous = process.env.FARM_PLATFORM;
    const mobileClient = async (
      userConfig: Record<string, unknown>,
      command: "serve" | "build",
      platform?: string,
    ) => {
      if (platform === undefined) delete process.env.FARM_PLATFORM;
      else process.env.FARM_PLATFORM = platform;
      try {
        const config = (await createFarmRscViteConfig(
          { experimental: { serverComponents: { mode: "rsc" as const } }, ...userConfig },
          { root, command, preset: "node-server" },
        )) as Record<string, any>;
        return config.farm.mobileClient;
      } finally {
        if (previous === undefined) delete process.env.FARM_PLATFORM;
        else process.env.FARM_PLATFORM = previous;
      }
    };
    const mobile = { mobile: () => ({ id: "com.example.notes", server: "https://n.example" }) };
    expect(await mobileClient(mobile, "build")).toBe("entry");
    expect(await mobileClient(mobile, "build", "mobile")).toBe("entry");
    expect(await mobileClient(mobile, "serve", "mobile")).toBe("inline");
    // farm dev without --mobile, a desktop build, and an app without the block add nothing.
    expect(await mobileClient(mobile, "serve")).toBeUndefined();
    expect(await mobileClient(mobile, "build", "desktop")).toBeUndefined();
    expect(await mobileClient({}, "build")).toBeUndefined();
    expect(await mobileClient({}, "serve", "mobile")).toBeUndefined();
  });

  it("hands the RSC browser entry the client hooks of the app's plugins and its src/client.ts", async () => {
    const root = createApp();
    const previous = process.env.FARM_PLATFORM;
    const clientPlugins = async (userConfig: Record<string, unknown>) => {
      const config = (await createFarmRscViteConfig(
        { experimental: { serverComponents: { mode: "rsc" as const } }, ...userConfig },
        { root, command: "build", preset: "node-server" },
      )) as Record<string, any>;
      return config.farm.clientPlugins;
    };
    const serverOnly = { name: "server-only", runtime: {} };

    // Nothing to start: the browser entry stays as it was.
    expect(await clientPlugins({ plugins: [serverOnly] })).toEqual({
      empty: true,
      imports: "",
      registrations: "[\n\n]",
    });

    mkdirSync(path.join(root, "src"));
    writeFileSync(path.join(root, "src", "client.ts"), "export default {};");
    const recorder = {
      name: "recorder",
      enforce: "pre" as const,
      client: {
        public: { label: "rsc" },
        setup() {
          return "recorded";
        },
      },
    };
    // A mobile shell gets navigations from the RSC entry itself, not from a registration.
    process.env.FARM_PLATFORM = "mobile";
    let entry: Record<string, any>;
    try {
      entry = await clientPlugins({ plugins: [serverOnly, recorder] });
    } finally {
      if (previous === undefined) delete process.env.FARM_PLATFORM;
      else process.env.FARM_PLATFORM = previous;
    }
    expect(entry.empty).toBe(false);
    expect(entry.imports).toBe(
      `import farmAppClientDefinition from ${JSON.stringify(
        path.join(root, "src", "client.ts").replace(/\\/g, "/"),
      )};`,
    );
    expect(entry.registrations).toContain('name: "recorder"');
    expect(entry.registrations).toContain('return "recorded";');
    expect(entry.registrations).toContain('JSON.parse("{\\"label\\":\\"rsc\\"}")');
    expect(entry.registrations).toContain('name: "farm:app-client"');
    expect(entry.registrations).not.toContain("server-only");
    expect(entry.registrations).not.toContain("farm:mobile-shell");
  });

  it("has the production server load only the plugins with server hooks", async () => {
    const root = createApp();
    writeFileSync(path.join(root, "farm.config.ts"), "export default {};");
    const serverPlugins = async (plugins: unknown[], command: "serve" | "build") =>
      (
        (await createFarmRscViteConfig(
          { experimental: { serverComponents: { mode: "rsc" as const } }, plugins },
          { root, command, preset: "node-server" },
        )) as Record<string, any>
      ).farm.serverPlugins;
    const withServerHooks = { name: "with-server-hooks", runtime: {} };
    const clientOnly = { name: "client-only", client: { setup() {} } };
    // Like devtools, a plugin with server hooks can leave a production build.
    const devOnly: Record<string, any> = {
      name: "dev-only",
      runtime: {},
      configure: (config: Record<string, any>, context: { isProd: boolean }) =>
        context.isProd
          ? { ...config, plugins: config.plugins.filter((plugin: unknown) => plugin !== devOnly) }
          : undefined,
    };

    expect(await serverPlugins([clientOnly, withServerHooks, devOnly], "build")).toEqual({
      [path.join(root, "farm.config.ts")]: { indexes: [1], count: 3 },
    });
    expect(await serverPlugins([clientOnly, devOnly], "build")).toBeUndefined();
    // `farm dev` loaded the config in its own process, so the plugins have already run there.
    expect(await serverPlugins([withServerHooks], "serve")).toBeUndefined();
  });

  it("runs the app's plugin `configure` hooks first, as Farm's other pipelines do", async () => {
    const root = createApp();
    const contexts: Array<{ isDev: boolean; isProd: boolean }> = [];
    const viteEnvs: Array<{ command: string; mode: string }> = [];
    const addsVitePlugin = {
      name: "adds-vite-plugin",
      configure(config: Record<string, any>, context: { isDev: boolean; isProd: boolean }) {
        contexts.push({ isDev: context.isDev, isProd: context.isProd });
        const plugins = [...(config.vite?.plugins ?? []), { name: "from-configure" }];
        return { ...config, vite: { ...config.vite, plugins } };
      },
    };
    // Like devtools and msw, a plugin can leave a production build, browser half included.
    const devOnly: Record<string, any> = {
      name: "dev-only",
      client: {
        setup() {
          return "dev";
        },
      },
      configure(config: Record<string, any>, context: { isProd: boolean }) {
        if (!context.isProd) return undefined;
        return {
          ...config,
          plugins: config.plugins.filter((plugin: unknown) => plugin !== devOnly),
        };
      },
    };
    const create = async (command: "serve" | "build") =>
      (await createFarmRscViteConfig(
        {
          experimental: { serverComponents: { mode: "rsc" as const } },
          // Called the way Farm's config resolution calls it.
          vite: (env: { command: string; mode: string }) => {
            viteEnvs.push(env);
            return { plugins: [{ name: "app-plugin" }] };
          },
          plugins: [addsVitePlugin, devOnly],
        },
        { root, command, preset: "node-server" },
      )) as Record<string, any>;

    const production = await create("build");
    const names = (production.plugins.flat(Infinity) as Array<{ name: string }>).map(
      (plugin) => plugin.name,
    );
    expect(names.indexOf("app-plugin")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("from-configure")).toBe(names.indexOf("app-plugin") + 1);
    expect(names.indexOf("rsc")).toBeGreaterThan(names.indexOf("from-configure"));
    expect(production.farm.clientPlugins.registrations).not.toContain("dev-only");

    const development = await create("serve");
    expect(development.farm.clientPlugins.registrations).toContain('name: "dev-only"');
    expect(contexts).toEqual([
      { isDev: false, isProd: true },
      { isDev: true, isProd: false },
    ]);
    expect(viteEnvs.map(({ command, mode }) => ({ command, mode }))).toEqual([
      { command: "build", mode: "production" },
      { command: "serve", mode: "development" },
    ]);
  });

  it("skips null plugin entries and Vite plugins in `plugins`", async () => {
    const root = createApp();
    const config = (await createFarmRscViteConfig(
      {
        experimental: { serverComponents: { mode: "rsc" as const } },
        plugins: [null, { name: "vite:x", transform() {} }, { name: "app-plugin" }],
      },
      { root, command: "serve", preset: "node-server" },
    )) as Record<string, any>;
    expect(config.farm.clientPlugins).toBeDefined();
  });

  // Every RSC dev server and build also runs resolveConfig, which warns about a Vite plugin in
  // `plugins`; the pipeline's own pass over the same entries must not warn a second time.
  it.each([
    ["restarting on a config edit", true],
    ["started once", false],
  ])(
    "warns once about a Vite plugin in `plugins` under farm dev, %s",
    async (_name, restart) => {
      const root = realpathSync(createApp());
      mkdirSync(path.join(root, "src", "app"), { recursive: true });
      writeFileSync(
        path.join(root, "src", "app", "page.tsx"),
        "export default function Page() { return null; }\n",
      );
      writeFileSync(
        path.join(root, "farm.config.ts"),
        `export default {
  serverComponents: { mode: "rsc" },
  plugins: [{ name: "vite:x", transform() {} }],
};\n`,
      );
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      const { startDevServer } = await import("../server/create-server");
      const server = await startDevServer({ root }, await getAvailablePort(), {
        restartOnConfigChange: restart,
      });
      try {
        // Without a restart loop, resolveConfig runs beside the server, for its type artifacts.
        await vi.waitFor(() => expect(existsSync(path.join(root, "src", "farm.d.ts"))).toBe(true), {
          timeout: 30_000,
        });
        const warnings = warn.mock.calls
          .map(([message]) => String(message))
          .filter((message) => message.includes('("vite:x")'));
        expect(warnings).toEqual([
          expect.stringContaining('plugins[0] ("vite:x") is a Vite plugin'),
        ]);
      } finally {
        await server.close();
      }
    },
    60_000,
  );

  it("refuses config a plugin's `configure` adds that RSC would not run", async () => {
    const root = createApp();
    const addsRouteRules = {
      name: "adds-route-rules",
      configure: (config: Record<string, unknown>) => ({
        ...config,
        routeRules: { "/blog/**": { headers: { "x-frame-options": "DENY" } } },
      }),
    };
    await expect(
      createFarmRscViteConfig(
        {
          experimental: { serverComponents: { mode: "rsc" as const } },
          plugins: [addsRouteRules],
        },
        { root, command: "build", preset: "node-server" },
      ),
    ).rejects.toThrow("does not run `routeRules` yet");
  });

  it("hands the app's compress setting to the RSC pipeline", async () => {
    const config = (await createFarmRscViteConfig(
      { experimental: { serverComponents: { mode: "rsc" as const } }, compress: false },
      { root: createApp(), command: "build", preset: "node-server" },
    )) as Record<string, any>;
    // The pipeline's config hook leaves the production server's responses uncompressed.
    expect(config.compress).toBe(false);
  });

  it("gives the bundles the app's declared env values", async () => {
    vi.stubEnv("RSC_TEST_PORT", "42");
    vi.stubEnv("RSC_TEST_URL", "https://example.com");
    const required = (value?: string) => {
      if (!value) throw new Error("required");
      return value;
    };
    const userConfig = {
      experimental: { serverComponents: { mode: "rsc" as const } },
      env: { server: { RSC_TEST_PORT: Number }, public: { RSC_TEST_URL: required } },
    };
    const create = (command: "serve" | "build") =>
      createFarmRscViteConfig(userConfig, { root: createApp(), command, preset: "node-server" });
    try {
      const { define, environments } = await create("build");
      const publicEnv = { RSC_TEST_URL: "https://example.com" };
      expect(JSON.parse(define!.__FARM_PUBLIC_ENV__)).toEqual(publicEnv);
      for (const name of ["rsc", "ssr"]) {
        // The server reads the value itself, so the bundle holds only its type.
        expect(JSON.parse(environments![name]!.define!.__FARM_ENV__)).toEqual({
          server: {},
          public: publicEnv,
          runtime: { server: { RSC_TEST_PORT: "number" } },
        });
      }
      // The browser gets no server value, not even its name.
      expect(JSON.stringify([define, environments!.client])).not.toContain("RSC_TEST_PORT");

      setEnv({ server: {}, public: {} });
      expect(JSON.parse((await create("serve")).define!.__FARM_PUBLIC_ENV__)).toEqual(publicEnv);
      expect(getResolvedEnv().server).toEqual({ RSC_TEST_PORT: 42 });

      vi.stubEnv("RSC_TEST_URL", "");
      await expect(create("serve")).rejects.toThrow('Invalid public env "RSC_TEST_URL": required');
      await expect(create("build")).rejects.toThrow('Invalid public env "RSC_TEST_URL": required');
    } finally {
      vi.unstubAllEnvs();
      setEnv({ server: {}, public: {} });
    }
  });

  it("serves the static files of the app's publicDir", async () => {
    const root = createApp();
    const config = await createFarmRscViteConfig(
      {
        experimental: { serverComponents: { mode: "rsc" as const } },
        publicDir: "static",
        // Farm.js's own option wins, as in its other pipelines.
        vite: { publicDir: "elsewhere" },
      },
      { root, command: "build", preset: "node-server" },
    );
    expect(config.publicDir).toBe("static");
  });

  it("hands config redirects(), rewrites() and headers() to the RSC pipeline", async () => {
    const redirects = () => [{ source: "/old", destination: "/new" }];
    const rewrites = () => [{ source: "/alias", destination: "/about" }];
    const addsHeaders = {
      name: "adds-headers",
      configure: (config: Record<string, unknown>) => ({
        ...config,
        headers: () => [
          { source: "/:path*", headers: [{ key: "x-frame-options", value: "DENY" }] },
        ],
      }),
    };
    const config = (await createFarmRscViteConfig(
      {
        experimental: { serverComponents: { mode: "rsc" as const } },
        redirects,
        rewrites,
        plugins: [addsHeaders],
      },
      { root: createApp(), command: "build", preset: "node-server" },
    )) as Record<string, any>;
    // Read by the pipeline's own config hook, which resolves them as core's config does.
    expect(config.redirects).toBe(redirects);
    expect(config.rewrites).toBe(rewrites);
    expect(await config.headers()).toEqual([
      { source: "/:path*", headers: [{ key: "x-frame-options", value: "DENY" }] },
    ]);
    expect(
      farmAppUsesRscPipeline(
        { redirects, rewrites, experimental: { serverComponents: { mode: "rsc" as const } } },
        createApp(),
      ),
    ).toBe(true);
  });

  it("gives development Fast Refresh with core's plugin-react when the app has none", async () => {
    // The RSC client bootstrap imports /@react-refresh in development.
    const config = (await createFarmRscViteConfig(
      { experimental: { serverComponents: { mode: "rsc" as const } } },
      { root: createApp(), command: "serve" },
    )) as Record<string, any>;
    const names = (config.plugins.flat(Infinity) as Array<{ name: string }>).map(
      (plugin) => plugin.name,
    );
    expect(names).toContain("vite:react-refresh");
  });

  it("keeps the app's own plugin-react instead of adding core's", async () => {
    const config = (await createFarmRscViteConfig(
      {
        experimental: { serverComponents: { mode: "rsc" as const } },
        vite: { plugins: [{ name: "vite:react-refresh" }, { name: "@tailwindcss/vite:scan" }] },
      },
      { root: createApp(), command: "serve" },
    )) as Record<string, any>;
    const names = (config.plugins.flat(Infinity) as Array<{ name: string }>).map(
      (plugin) => plugin.name,
    );
    expect(names.filter((name) => name === "vite:react-refresh")).toHaveLength(1);
  });

  it("reloads nothing in development when an API route file is deleted", async () => {
    const root = createApp();
    const config = (await createFarmRscViteConfig(
      { experimental: { serverComponents: { mode: "rsc" as const } } },
      { root, command: "serve" },
    )) as InlineConfig;
    const files: Record<string, string> = {
      "src/lib/shared.ts": 'export const shared = "shared";',
      "src/app/api/gone/route.ts": 'export function GET() { return new Response("gone"); }',
      "src/app/api/kept/route.ts":
        'import { shared } from "../../../lib/shared";\nexport function GET() { return new Response(shared); }',
    };
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), source);
    }
    const server = await createServer({ ...config, logLevel: "silent", server: { watch: null } });
    try {
      // Vite keys its module graph by real POSIX paths, Windows included.
      const realRoot = realpathSync(root);
      const file = (relative: string) => path.join(realRoot, relative).replace(/\\/g, "/");
      // As the API and middleware plugins load them: entries nothing in the graph imports.
      for (const route of ["src/app/api/gone/route.ts", "src/app/api/kept/route.ts"]) {
        await loadFarmDevModule(server, file(route));
      }

      // The modules left after each plugin's `hotUpdate` hook; Vite fully reloads any that are.
      const ssr = server.environments.ssr;
      const toReload = async (deleted: string) => {
        const hooks = ssr.plugins.flatMap((plugin) => (plugin.hotUpdate ? [plugin.hotUpdate] : []));
        const rank = (hook: (typeof hooks)[number]) => {
          const order = typeof hook === "object" ? hook.order : undefined;
          return order === "pre" ? 0 : order === "post" ? 2 : 1;
        };
        let modules = [...(ssr.moduleGraph.getModulesByFile(deleted) ?? [])];
        for (const hook of [...hooks].sort((a, b) => rank(a) - rank(b))) {
          const handler = typeof hook === "function" ? hook : hook.handler;
          const options: HotUpdateOptions = {
            type: "delete",
            file: deleted,
            timestamp: Date.now(),
            modules,
            read: async () => "",
            server,
          };
          modules =
            (await handler.call(
              { ...ssr.pluginContainer.minimalContext, environment: ssr },
              options,
            )) ?? modules;
        }
        return modules.map((node) => node.file);
      };

      const gone = file("src/app/api/gone/route.ts");
      expect(ssr.moduleGraph.getModulesByFile(gone)?.size).toBe(1);
      rmSync(gone);
      expect(await toReload(gone)).toEqual([]);
      // A deleted module a route imports still reloads.
      const shared = file("src/lib/shared.ts");
      rmSync(shared);
      expect(await toReload(shared)).toEqual([shared]);
    } finally {
      await server.close();
    }
  });

  it("warns once about each route file the RSC pipeline does not serve", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const root = createApp();
    const files: Record<string, string> = {
      "src/app/layout.tsx": "",
      "src/app/page.tsx": "",
      "src/app/notes/page.md": "# Notes",
      "src/app/shop/layout.tsx": "",
      "src/app/shop/page.tsx": "",
      "src/app/shop/@aside/page.tsx": "",
      "src/app/blog/page.tsx": "",
      "src/app/blog/template.tsx": "",
    };
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), source);
    }
    const userConfig = { experimental: { serverComponents: { mode: "rsc" as const } } };
    await createFarmRscViteConfig(userConfig, { root, command: "serve" });
    const warnings = () =>
      warn.mock.calls.map(([message]) => String(message)).filter((m) => m.includes(" is ignored:"));
    expect(warnings()).toEqual([
      expect.stringContaining(
        "src/app/blog/template.tsx is ignored: Farm.js has no template files.",
      ),
      expect.stringContaining(
        "src/app/notes/page.md is ignored: The RSC pipeline serves no page.md or page.mdx pages yet",
      ),
      expect.stringContaining(
        "src/app/shop/@aside is ignored: The RSC pipeline renders no named slots yet",
      ),
    ]);

    // A restart or `farm build` in the same process does not repeat them.
    await createFarmRscViteConfig(userConfig, { root, command: "build" });
    expect(warnings()).toHaveLength(3);
  });

  it("warns about a route file the RSC pipeline does not serve when farm dev sees it added", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const root = createApp();
    for (const file of ["src/app/layout.tsx", "src/app/page.tsx"]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), "");
    }
    const server = await createFarmRscDevServer(
      { experimental: { serverComponents: { mode: "rsc" as const } } },
      { root },
    );
    try {
      const warnings = () =>
        warn.mock.calls
          .map(([message]) => String(message))
          .filter((m) => m.includes(" is ignored:"));
      expect(warnings()).toEqual([]);

      const slot = path.join(root, "src/app/shop/@aside/page.tsx");
      mkdirSync(path.dirname(slot), { recursive: true });
      writeFileSync(slot, "");
      server.watcher.emit("add", slot);
      // A file outside the app directory is not checked.
      server.watcher.emit("add", path.join(root, "src/lib/page.md"));
      expect(warnings()).toEqual([expect.stringContaining("src/app/shop/@aside is ignored:")]);
    } finally {
      await server.close();
    }
  });

  it("names the packages to install when they are missing", async () => {
    for (const missing of [{ plugin: false }, { rsc: false }, { flight: false }]) {
      await expect(
        createFarmRscViteConfig(
          { experimental: { serverComponents: { mode: "rsc" as const } } },
          { root: createApp(missing), command: "serve" },
        ),
      ).rejects.toThrow(
        "Install them: pnpm add @farm.js/plugin @vitejs/plugin-rsc react-server-dom-webpack",
      );
    }
  });

  it("rejects other renderers", async () => {
    await expect(
      createFarmRscViteConfig(
        { renderer: { name: "vue" }, experimental: { serverComponents: { mode: "rsc" as const } } },
        { root: createApp(), command: "serve" },
      ),
    ).rejects.toThrow('needs the React renderer; this app uses "vue"');
  });

  it("refuses to start RSC without config that protects requests, and warns about the rest", () => {
    const root = createApp();
    // auth would silently stop protecting pages, so this is an error, not a warning.
    expect(() =>
      farmAppUsesRscPipeline(
        {
          auth: true,
          integrations: { stripe: {} },
          experimental: { serverComponents: { mode: "rsc" as const } },
        },
        root,
      ),
    ).toThrow(
      "does not run `auth`, `integrations` yet. Serving the app without them could expose what they protect",
    );

    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    expect(
      farmAppUsesRscPipeline(
        {
          plugins: [{ name: "devtools" }],
          storage: {},
          cron: false,
          integrations: {},
          experimental: { serverComponents: { mode: "rsc" as const } },
        },
        root,
      ),
    ).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
    // Of a plugin, RSC runs `configure` and the browser half.
    expect(warn.mock.calls[0]![0]).toContain(
      "which runs only the `configure` and browser `client` hooks of `plugins` and ignores their other hooks.",
    );
    farmAppUsesRscPipeline(
      {
        plugins: [{ name: "devtools" }],
        cron: { cleanup: { schedule: "0 0 * * *", path: "/api/cleanup" } },
        experimental: { serverComponents: { mode: "rsc" as const } },
      },
      root,
    );
    expect(warn.mock.calls[1]![0]).toContain(
      "which does not run `cron` yet. It is ignored. It also runs only the `configure` and browser `client` hooks of `plugins` and ignores their other hooks.",
    );
  });

  it("names the openapi reference and a configured 404 page among what RSC ignores", () => {
    const ignoredKeys = (config: Record<string, unknown>) =>
      inspectFarmServerComponents(
        { ...config, experimental: { serverComponents: { mode: "rsc" as const } } },
        createApp(),
      ).ignoredKeys;
    expect(
      ignoredKeys({ openapi: { enabled: true }, notFound: { component: "src/missing.tsx" } }),
    ).toEqual(["openapi", "notFound.component"]);
    expect(ignoredKeys({ openapi: { enabled: false }, notFound: {} })).toEqual([]);
  });

  it("refuses a Content Security Policy it would not send", () => {
    const root = createApp();
    expect(() =>
      farmAppUsesRscPipeline(
        {
          security: { csp: "default-src 'self'" },
          experimental: { serverComponents: { mode: "rsc" as const } },
        },
        root,
      ),
    ).toThrow("does not run `security.csp` yet");
    // `csp: false` is no policy at all.
    expect(
      farmAppUsesRscPipeline(
        { security: { csp: false }, experimental: { serverComponents: { mode: "rsc" as const } } },
        root,
      ),
    ).toBe(true);
  });
});
