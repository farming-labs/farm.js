import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveRscBuildOutputPath } from "./build-paths.js";
import farmRsc, { defineConfig } from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

describe("RSC core runtime bundling", () => {
  it("passes API configuration through the standalone config helper", () => {
    const api = { basePath: async () => "/backend" };
    expect((defineConfig({ api }) as any).api).toBe(api);
  });

  it.each(["serve", "build"] as const)(
    "resolves async API configuration once for the %s client and generated entry",
    async (command) => {
      const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-api-config-"));
      try {
        linkRscFixtureDependencies(root);
        const plugin = farmRsc().find(
          (candidate) => candidate.name === "@farm.js/plugin/rsc:config",
        );
        const configHook = plugin!.config as (
          config: Record<string, unknown>,
          env: { command: "serve" | "build"; mode: string },
        ) => Promise<any>;
        let calls = 0;
        const resolved = await configHook(
          {
            root,
            experimental: { serverComponents: true },
            api: {
              basePath: async ({ mode, root: apiRoot }: { mode: string; root: string }) => {
                calls++;
                expect(apiRoot).toBe(root);
                return `/${mode}-api`;
              },
            },
          },
          { command, mode: command === "build" ? "production" : "development" },
        );
        const basePath = command === "build" ? "/production-api" : "/development-api";
        expect(calls).toBe(1);
        expect(resolved.define.__FARM_API_BASE_URL__).toBe(JSON.stringify(basePath));
        expect(readFileSync(path.join(root, ".farm/rsc-entries/entry.rsc.tsx"), "utf8")).toContain(
          `const farmApiBasePath = ${JSON.stringify(basePath)};`,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["a build for Node", "build", {}, undefined, true],
    ["a build for Node with compress off", "build", { compress: false }, undefined, false],
    ["a build for Cloudflare", "build", {}, "cloudflare-pages", false],
    ["the dev server", "serve", {}, undefined, false],
  ] as const)(
    "compresses the production server's responses as core does: %s",
    async (_name, command, config, preset, compressed) => {
      const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-compress-config-"));
      try {
        linkRscFixtureDependencies(root);
        const plugin = farmRsc(preset ? { preset } : {}).find(
          (candidate) => candidate.name === "@farm.js/plugin/rsc:config",
        );
        const configHook = plugin!.config as (
          config: Record<string, unknown>,
          env: { command: "serve" | "build"; mode: string },
        ) => Promise<unknown>;
        await configHook(
          { root, experimental: { serverComponents: true }, ...config },
          { command, mode: command === "build" ? "production" : "development" },
        );
        const entry = readFileSync(path.join(root, ".farm/rsc-entries/entry.rsc.tsx"), "utf8");
        expect(entry.includes("@farm.js/core/internal/compression-runtime")).toBe(compressed);
        expect(entry.includes("export default { fetch: handler };")).toBe(!compressed);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["Rolldown Vite", { rolldownVersion: "1.0.0" }, undefined],
    ["esbuild Vite", {}, { jsx: "automatic", jsxImportSource: "react" }],
  ])("sets esbuild JSX options only when needed (%s)", async (_name, meta, esbuild) => {
    const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-jsx-config-"));
    try {
      linkRscFixtureDependencies(root);
      const plugin = farmRsc().find((candidate) => candidate.name === "@farm.js/plugin/rsc:config");
      const configHook = plugin!.config as (
        this: { meta: Record<string, unknown> },
        config: Record<string, unknown>,
        env: { command: "serve"; mode: string },
      ) => Promise<any>;
      const resolved = await configHook.call(
        { meta },
        { root, experimental: { serverComponents: true } },
        { command: "serve", mode: "development" },
      );
      // oxc already uses the automatic runtime; esbuild options there only warn.
      expect(resolved.esbuild).toEqual(esbuild);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects mcp.oauth, which the RSC server cannot serve yet", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-mcp-oauth-"));
    try {
      linkRscFixtureDependencies(root);
      const plugin = farmRsc().find((candidate) => candidate.name === "@farm.js/plugin/rsc:config");
      const configHook = plugin!.config as (
        config: Record<string, unknown>,
        env: { command: "serve"; mode: string },
      ) => Promise<any>;
      await expect(
        configHook(
          {
            root,
            experimental: { serverComponents: true },
            mcp: { oauth: { authorizationServers: ["https://auth.example.com"] } },
          },
          { command: "serve", mode: "development" },
        ),
      ).rejects.toThrow("mcp.oauth is not supported in RSC apps yet");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not prefix absolute Vite environment output paths with the project root", () => {
    const root = path.resolve("/workspace/app");
    const absoluteOutDir = path.join(root, ".nitro", "vite", "dist", "rsc");

    // An absolute outDir is used as given, not resolved against the root again.
    expect(resolveRscBuildOutputPath(root, absoluteOutDir, "index.js")).toBe(
      path.join(absoluteOutDir, "index.js"),
    );
    expect(
      resolveRscBuildOutputPath(root, path.join(".nitro", "vite", "dist", "ssr"), "index.js"),
    ).toBe(path.join(root, ".nitro", "vite", "dist", "ssr", "index.js"));
  });

  it("rewrites root runtime imports to focused standalone subpaths", async () => {
    const plugin = farmRsc().find(
      (candidate) => candidate.name === "@farm.js/plugin/rsc:core-runtime",
    );

    expect(plugin?.apply).toBe("build");
    expect(typeof plugin?.transform).toBe("function");
    expect(typeof plugin?.resolveId).toBe("function");

    const transform = plugin?.transform as (
      code: string,
      id: string,
      options: { ssr?: boolean },
    ) => Promise<{ code: string } | null>;
    const transformed = await transform.call(
      { environment: { name: "rsc" } },
      `import {
        asString,
        createEndpoint,
        createRoute,
        defineWorkflow,
        getCurrentRequest,
        notFound,
        redirect,
        unstable_cache,
      } from "@farm.js/core";`,
      "/app/src/routes.ts",
      { ssr: false },
    );

    expect(transformed?.code).toContain('from "@farm.js/core/api"');
    expect(transformed?.code).toContain('from "@farm.js/core/routes"');
    expect(transformed?.code).toContain('from "@farm.js/core/request"');
    expect(transformed?.code).toContain('from "@farm.js/core/navigation"');
    expect(transformed?.code).toContain('from "@farm.js/core/cache"');
    expect(transformed?.code).toContain('from "@farm.js/core/query"');
    expect(transformed?.code).toContain('from "@farm.js/core/workflows"');
    expect(transformed?.code).not.toContain('from "@farm.js/core"');

    const resolveId = plugin?.resolveId as (
      id: string,
      importer: string | undefined,
      options: { ssr?: boolean },
    ) => unknown;
    expect(
      resolveId.call(
        { environment: { name: "ssr" } },
        "@farm.js/core/api/runtime",
        "/app/entry.rsc.tsx",
        { ssr: true },
      ),
    ).toBeNull();
    expect(
      resolveId.call({ environment: { name: "client" } }, "@farm.js/core", "/app/client.tsx", {
        ssr: false,
      }),
    ).toBeNull();
  });

  it("rewrites only the bounded core import after another named import", async () => {
    const plugin = farmRsc().find(
      (candidate) => candidate.name === "@farm.js/plugin/rsc:core-runtime",
    );
    const transform = plugin?.transform as (
      code: string,
      id: string,
      options: { ssr?: boolean },
    ) => Promise<{ code: string } | null>;
    const source = `import { z } from "zod";
import {
  redirect as go,
  type FarmConfig,
} from "@farm.js/core";

export const schema = z.string();`;

    const transformed = await transform.call(
      { environment: { name: "rsc" } },
      source,
      "/app/src/route.tsx",
      { ssr: false },
    );

    expect(transformed?.code).toContain('import { z } from "zod";');
    expect(transformed?.code.match(/from "zod"/g)).toHaveLength(1);
    expect(transformed?.code).toContain(
      'import { redirect as go } from "@farm.js/core/navigation";',
    );
    expect(transformed?.code).not.toContain('from "@farm.js/core"');
    expect(transformed?.code).toContain("export const schema = z.string();");
  });

  it("rejects storage imports that cannot run from isolated RSC output", async () => {
    const plugin = farmRsc().find(
      (candidate) => candidate.name === "@farm.js/plugin/rsc:core-runtime",
    );
    const transform = plugin?.transform as (
      code: string,
      id: string,
      options: { ssr?: boolean },
    ) => Promise<{ code: string } | null>;
    const context = { environment: { name: "rsc" } };

    await expect(
      transform.call(
        context,
        'import { memoryStorage } from "@farm.js/core";',
        "/app/src/storage.ts",
        { ssr: false },
      ),
    ).rejects.toThrow(/@farm.js\/core\/storage is not supported.*isolated server output/s);

    const resolveId = plugin?.resolveId as (
      id: string,
      importer: string | undefined,
      options: { ssr?: boolean },
    ) => unknown;
    expect(() =>
      resolveId.call(context, "@farm.js/core/storage", "/app/src/storage.ts", { ssr: false }),
    ).toThrow(/@farm.js\/core\/storage is not supported.*isolated server output/s);
  });
});
