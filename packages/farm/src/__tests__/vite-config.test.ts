// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { describe, expect, it, vi } from "vitest";
import { pluginHook } from "./plugin-hook";
import { getFarmClientOptimizeDepsInclude } from "../server/vite-config";
import { logger } from "../utils";
import { defineConfig, farmPlugin, farmServerOnlyEntriesPlugin } from "../vite";
import { withoutNodePath } from "./without-node-path";

describe("Farm Vite dependency optimization", () => {
  it("pre-bundles framework and route UI entries with React", async () => {
    const config = await defineConfig();

    expect(config.optimizeDeps).toMatchObject({
      noDiscovery: false,
      holdUntilCrawlEnd: true,
      include: getFarmClientOptimizeDepsInclude(),
    });
    expect(config.optimizeDeps.entries).toEqual([
      "src/app/**/{page,layout,loading,error,not-found,default}.{js,jsx,ts,tsx}",
    ]);
  });

  it("maps @ to srcDir in the development Vite config", async () => {
    const config = await defineConfig({ srcDir: "web" });

    expect(config.resolve?.alias).toMatchObject({
      "@": path.resolve(process.cwd(), "web"),
    });
  });
});

describe("Farm Vite server-only entries", () => {
  type ResolveId = (
    this: { error(message: string): never },
    id: string,
    importer: string | undefined,
    options: { ssr?: boolean },
  ) => unknown;

  function createResolveId(root: string) {
    const plugin = farmServerOnlyEntriesPlugin();
    (plugin.configResolved as (config: { root: string }) => void)({ root });
    const context = {
      error(message: string): never {
        throw new Error(message);
      },
    };
    return pluginHook(plugin, "resolveId", context) as ResolveId;
  }

  it("rejects @farm.js/core/og in the development browser graph only", async () => {
    const config = await defineConfig();
    const names = (config.plugins as Array<{ name?: string }>).map((plugin) => plugin?.name);
    expect(names).toContain("farm:server-only-entries");

    // The core package resolves @vercel/og from its own dependencies.
    const resolveId = createResolveId(process.cwd());

    expect(() => resolveId("@farm.js/core/og", "/app/src/components/share.tsx", {})).toThrow(
      "/app/src/components/share.tsx - error CLIENT_SERVER_ONLY_ENTRY: @farm.js/core/og is server-only and cannot be imported into client code.",
    );
    expect(
      resolveId("@farm.js/core/og", "/app/src/app/api/card/route.tsx", { ssr: true }),
    ).toBeNull();
    expect(resolveId("@farm.js/core/client", "/app/src/page.tsx", {})).toBeNull();
  });

  it("gives server graphs an empty server-only module and rejects it in the browser graph", async () => {
    const plugin = farmServerOnlyEntriesPlugin();
    (plugin.configResolved as (config: { root: string }) => void)({ root: process.cwd() });
    const resolveId = createResolveId(process.cwd());

    const id = resolveId("server-only", "/app/src/server/db.ts", { ssr: true }) as string;
    expect(id).toBe("\0farm:server-only");
    expect(pluginHook<[string], string>(plugin, "load")(id)).toBe("export {};");
    // Vite's dependency scan reads route files as browser entries; it gets the empty module too.
    expect(resolveId("server-only", "/app/src/app/page.tsx", { scan: true } as never)).toBe(
      "\0farm:server-only",
    );
    expect(() => resolveId("server-only", "/app/src/server/db.ts", {})).toThrow(
      '/app/src/server/db.ts - error CLIENT_SERVER_ONLY_IMPORT: This module imports "server-only", so it must not reach the browser',
    );
  });

  it("names the install command when a server graph imports @farm.js/core/og without @vercel/og", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-og-missing-"));
    try {
      await fs.writeFile(path.join(root, "package.json"), "{}");
      const resolveId = createResolveId(root);

      await withoutNodePath(() => {
        expect(() =>
          resolveId("@farm.js/core/og", "/app/src/app/api/card/route.tsx", { ssr: true }),
        ).toThrow(
          '@farm.js/core/og needs @vercel/og, which is not installed (imported by /app/src/app/api/card/route.tsx). Install "@vercel/og" to render OG and metadata images: pnpm add @vercel/og',
        );
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("Farm Vite publicDir", () => {
  it("passes the configured publicDir to Vite through the plugin config hook", () => {
    const plugin = farmPlugin({ publicDir: "static" });

    const config = (plugin.config as any)?.(
      {},
      { command: "serve", mode: "development", isSsrBuild: false },
    );
    expect(config.publicDir).toBe("static");
  });

  it("leaves Vite's default publicDir untouched when none is configured", () => {
    const plugin = farmPlugin({});

    const config = (plugin.config as any)?.(
      {},
      { command: "serve", mode: "development", isSsrBuild: false },
    );
    expect("publicDir" in config).toBe(false);
  });
});

describe("Farm Vite load hook", () => {
  it("is only called for the ids it answers in a build", () => {
    const plugin = farmPlugin({});
    const configure = (command: "build" | "serve") => {
      (plugin.config as any)?.({}, { command, mode: "test", isSsrBuild: false });
      return plugin.load as { filter?: { id: RegExp } };
    };
    const { filter } = configure("build");
    for (const id of [
      "\0farm:font-runtime",
      "\0farm:font-css:geist.css",
      "\0farm:image:%2Fapp%2Flogo.png",
      "/@farm/client",
      "/@farm/client.js?mf-entry-bootstrap",
      "/@farm/server",
      "/@farm/manifest",
      "/app/src/routes.tsx?farm-route=page:%2F&lang.js",
      "C:/app/src/actions.ts?farm-server-fns",
    ]) {
      expect([id, filter!.id.test(id)]).toEqual([id, true]);
    }
    expect(filter!.id.test("/app/node_modules/react/index.js")).toBe(false);
    // In development it also waits for the server's setup.
    expect(configure("serve").filter).toBeUndefined();
  });
});

describe("Farm Vite link delegation", () => {
  it("preserves download links and application click cancellation", async () => {
    const plugin = farmPlugin({});
    const source = await (plugin.load as (id: string) => Promise<string>)("/@farm/client");
    const start = source.indexOf("// ====== EVENT DELEGATION FOR LINKS ======");
    const end = source.indexOf("if (import.meta.hot)", start);
    const delegation = source.slice(start, end);

    expect(delegation).toContain("if (!targetsCurrentContext(target)) return;");
    expect(source).toContain("if (targetsCurrentContext(element)) break;");
    expect(delegation).toContain("if (event.defaultPrevented) return;");
    expect(delegation).toContain("hasAbsoluteNavigationHref(href)");
    expect(delegation).not.toContain("}, true)");
  });

  it("loads queried client entries used by bootstrap plugins", async () => {
    const plugin = farmPlugin({});
    const id = "/@farm/client.js?mf-entry-bootstrap";
    const resolved = await (plugin.resolveId as (id: string) => Promise<string>)(id);
    const source = await (plugin.load as (id: string) => Promise<string>)(id);

    expect(resolved).toBe(id);
    expect(source).toContain("// ====== EVENT DELEGATION FOR LINKS ======");
  });
});

describe("Farm Vite type artifacts", () => {
  it("warns when startup generation leaves farm.d.ts stale", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-vite-type-warning-"));
    await fs.mkdir(path.join(root, "src", "app"), { recursive: true });
    await fs.mkdir(path.join(root, "src", "farm.d.ts"));
    const warning = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [
        farmPlugin({
          root,
          images: { provider: "none" },
          telemetry: false,
        }),
      ],
      server: { middlewareMode: true },
    });

    try {
      expect(warning).toHaveBeenCalledWith(
        expect.stringMatching(/^Route type generation failed \(farm\.d\.ts may be stale\): /),
      );
    } finally {
      await server.close();
      warning.mockRestore();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

it("declares client and SSR development environments without adding production builds", () => {
  const plugin = farmPlugin();
  const configure = plugin.config as Function;
  expect(configure({}, { command: "serve", mode: "development" }).environments).toEqual({
    client: {},
    ssr: { dev: { preTransformRequests: true } },
  });
  expect(configure({}, { command: "build", mode: "production" }).environments).toBeUndefined();
});
