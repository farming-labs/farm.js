// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defineConfig,
  defineFarmConfig,
  loadConfig,
  resolveConfig,
  detectPlatformDeployTarget,
  getPresetForDeployTarget,
  resolveDeployConfig,
  resolveDocsConfig,
  resolveMigrationsConfig,
} from "../config";
import { resolveFarmAgentConfig } from "../agent-config";
import { farmConfigOptionNames } from "../config-warnings";
import { getResolvedEnv, setEnv } from "../env";
import { routeRulesToNitroRouteRules } from "../route-rules";

const originalEnv = { ...process.env };

afterEach(() => {
  setEnv({ server: {}, public: {} });

  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) {
      delete process.env[key];
    }
  }

  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key];
      continue;
    }

    process.env[key] = value;
  }
});

describe("config helpers", () => {
  it("documents every top-level Farm.js configuration option", async () => {
    const reference = await fs.readFile(
      new URL("../../../../docs/src/app/docs/configuration/page.md", import.meta.url),
      "utf8",
    );
    const section = reference.split(/^## Important options\s*$/m)[1].split(/^## /m)[0];
    const table = section.match(/^\|.*(?:\r?\n\|.*)*/m);
    expect(table, "Expected the configuration options table").not.toBeNull();
    const documented = table![0]
      .split(/\r?\n/)
      .slice(2)
      .map((row) => row.split("|")[1].trim());

    expect(documented.sort()).toEqual([...farmConfigOptionNames].sort());
  });

  it("keeps defineFarmConfig as an exact compatibility alias", () => {
    const config = {
      srcDir: "app",
      deploy: { target: "vercel" as const },
    };

    expect(defineConfig).toBe(defineFarmConfig);
    expect(defineConfig(config)).toBe(config);
    expect(defineFarmConfig(config)).toBe(config);
  });

  it("canonicalizes the application basePath", async () => {
    await expect(
      resolveConfig({ basePath: " docs//guides/ ", theme: {} }, "production"),
    ).resolves.toMatchObject({
      basePath: "/docs/guides",
      theme: { cookiePath: "/docs/guides" },
    });
    await expect(resolveConfig({ basePath: "/" }, "production")).resolves.toMatchObject({
      basePath: "/",
    });
  });

  it("rejects application base paths that browsers reinterpret", async () => {
    for (const basePath of [
      "/docs/../admin",
      "/docs/%2e%2e/admin",
      "/docs/%2e%2e%2fadmin",
      "/%2F%2Fevil.example/docs",
      "/docs?preview=1",
      "/docs#preview",
      "/docs\\admin",
      "https://example.com/docs",
      "//example.com/docs",
    ]) {
      await expect(resolveConfig({ basePath }, "production")).rejects.toThrow("Farm basePath");
    }
  });

  it("preserves a configured cache adapter and namespace", async () => {
    const adapter = {
      name: "test-cache",
      get: vi.fn(async () => null),
      set: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
    };

    const config = await resolveConfig(
      {
        cache: {
          adapter,
          namespace: "catalog",
          maxEntries: 2_048,
        },
      },
      "production",
    );

    expect(config.cache).toEqual({
      adapter,
      namespace: "catalog",
      maxEntries: 2_048,
    });
  });

  it("enables automatic production-site telemetry unless disabled", async () => {
    const configured = await resolveConfig({}, "production");
    const disabled = await resolveConfig({ telemetry: false }, "production");

    expect(configured.telemetry).toBe(true);
    expect(disabled.telemetry).toBe(false);
  });

  it("warns instead of silently accepting TypeScript build settings", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const config = await resolveConfig(
      { typescript: { tsconfigPath: "config/tsconfig.json", ignoreBuildErrors: true } },
      "production",
    );

    expect(config).not.toHaveProperty("typescript");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('top-level "typescript" option is not supported'),
    );
    warn.mockRestore();
  });

  it("warns instead of silently accepting a top-level output mode", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const config = await resolveConfig({ output: "export" }, "production");

    expect(config).not.toHaveProperty("output");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('top-level "output" option is not supported'),
    );
    warn.mockRestore();
  });

  it("resolves smart preload budgets", async () => {
    const defaults = await resolveConfig({}, "production");
    const configured = await resolveConfig(
      {
        performance: {
          preload: { mode: "warn", maxImages: 2, maxFonts: 1 },
        },
      },
      "production",
    );

    expect(defaults.performance).toEqual({
      preload: { mode: "enforce", maxImages: 1, maxFonts: 2 },
    });
    expect(configured.performance).toEqual({
      preload: { mode: "warn", maxImages: 2, maxFonts: 1 },
    });
  });
});

describe("loadConfig", () => {
  it("uses a preloaded environment reader when provided", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-env-loader-"));
    const loadEnvironment = vi.fn(() => ({ FARM_PRELOADED_ENV: "ready" }));
    await fs.writeFile(
      path.join(root, "farm.config.mjs"),
      "export default { value: process.env.FARM_PRELOADED_ENV };",
    );

    const config = await loadConfig(
      root,
      undefined,
      "production",
      loadEnvironment as (typeof import("vite"))["loadEnv"],
    );

    expect(loadEnvironment).toHaveBeenCalledWith("production", root, "");
    expect(config).toMatchObject({ value: "ready" });
  });

  it("throws when an explicitly supplied config path does not exist", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-missing-"));
    // A default config exists, but the explicit path must not fall back to it.
    await fs.writeFile(path.join(root, "farm.config.mjs"), "export default { value: 'default' };");

    await expect(loadConfig(root, "farm.config.prod.ts", "production")).rejects.toThrow(
      "Config file not found at farm.config.prod.ts",
    );
  });

  it("loads an explicitly supplied config path that exists", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-explicit-"));
    await fs.writeFile(path.join(root, "farm.config.mjs"), "export default { value: 'default' };");
    await fs.writeFile(path.join(root, "custom.config.mjs"), "export default { value: 'custom' };");

    const config = await loadConfig(root, "custom.config.mjs", "production");
    expect(config).toMatchObject({ value: "custom" });
  });

  it("loads env files before importing farm.config", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-env-"));

    await fs.writeFile(
      path.join(root, ".env.local"),
      "CLERK_SECRET_KEY=from-local\nNEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=from-local-pk\n",
    );
    await fs.writeFile(
      path.join(root, "farm.config.mjs"),
      [
        "export default {",
        "  clerkSecretKey: process.env.CLERK_SECRET_KEY,",
        "  clerkPublishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,",
        "};",
      ].join("\n"),
    );

    const config = await loadConfig(root, undefined, "development");

    expect(config).toMatchObject({
      root,
      clerkSecretKey: "from-local",
      clerkPublishableKey: "from-local-pk",
    });
    expect(process.env.CLERK_SECRET_KEY).toBe("from-local");
    expect(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY).toBe("from-local-pk");
  });

  it("takes an edited .env file's values on a later load, without overriding the shell's", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-env-"));
    process.env.FARM_SHELL_VALUE = "from-shell";
    await fs.writeFile(
      path.join(root, ".env"),
      "FARM_FILE_VALUE=first\nFARM_REMOVED_VALUE=gone-next\nFARM_SHELL_VALUE=from-file\n",
    );
    await fs.writeFile(
      path.join(root, "farm.config.mjs"),
      "export default { value: process.env.FARM_FILE_VALUE };",
    );
    expect(await loadConfig(root, undefined, "development")).toMatchObject({ value: "first" });

    await fs.writeFile(
      path.join(root, ".env"),
      "FARM_FILE_VALUE=second\nFARM_SHELL_VALUE=edited\n",
    );
    expect(await loadConfig(root, undefined, "development")).toMatchObject({ value: "second" });
    expect(process.env.FARM_FILE_VALUE).toBe("second");
    expect(process.env.FARM_REMOVED_VALUE).toBeUndefined();
    expect(process.env.FARM_SHELL_VALUE).toBe("from-shell");
  });

  it("does not override existing process env values", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-env-"));
    process.env.CLERK_SECRET_KEY = "existing-value";

    await fs.writeFile(path.join(root, ".env.local"), "CLERK_SECRET_KEY=file-value\n");
    await fs.writeFile(
      path.join(root, "farm.config.mjs"),
      "export default { clerkSecretKey: process.env.CLERK_SECRET_KEY };",
    );

    const config = await loadConfig(root, undefined, "development");

    expect(config).toMatchObject({
      clerkSecretKey: "existing-value",
    });
    expect(process.env.CLERK_SECRET_KEY).toBe("existing-value");
  });

  it("throws when a discovered config file fails to import", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-env-"));

    await fs.writeFile(
      path.join(root, "farm.config.mjs"),
      "throw new Error('broken config import');",
    );

    await expect(loadConfig(root, undefined, "development")).rejects.toThrow(
      "Failed to load config from farm.config.mjs: broken config import",
    );
  });

  it("preserves messages from structured config loader errors", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-error-"));

    await fs.writeFile(
      path.join(root, "farm.config.mjs"),
      'throw { name: "Error", message: "structured config failure" };',
    );

    const error = await loadConfig(root, undefined, "development").catch((error) => error);

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      message: "Failed to load config from farm.config.mjs: structured config failure",
      cause: { name: "Error", message: "structured config failure" },
    });
  });

  it("uses a structured config loader stack when its message is empty", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-error-"));

    await fs.writeFile(
      path.join(root, "farm.config.mjs"),
      'throw { name: "Error", message: "", stack: "serialized config stack" };',
    );

    await expect(loadConfig(root, undefined, "development")).rejects.toThrow(
      "Failed to load config from farm.config.mjs: serialized config stack",
    );
  });

  it("loads farm.config.ts when it transitively imports local tsx modules", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-tsx-"));

    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(
      path.join(root, "src", "template.tsx"),
      ["export const previewProps = { subject: 'Hello from TSX' };"].join("\n"),
    );
    await fs.writeFile(
      path.join(root, "src", "integrations.ts"),
      [
        "import { previewProps } from './template.tsx';",
        "export const emailConfig = { previewSubject: previewProps.subject };",
      ].join("\n"),
    );
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      [
        "import { emailConfig } from './src/integrations.ts';",
        "export default { emailPreview: emailConfig.previewSubject };",
      ].join("\n"),
    );

    const config = await loadConfig(root, undefined, "development");

    expect(config).toMatchObject({
      emailPreview: "Hello from TSX",
    });
  });

  it("loads config.ts as a minimal config filename", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-alias-"));

    await fs.writeFile(
      path.join(root, "config.ts"),
      ["export default {", "  srcDir: 'src',", "  deploy: { target: 'vercel' },", "};"].join("\n"),
    );

    const config = await loadConfig(root, undefined, "development");

    expect(config).toMatchObject({
      srcDir: "src",
      deploy: { target: "vercel" },
    });
  });
});

describe("resolveConfig", () => {
  it("calls a function-valued `vite` with Vite's command and mode", async () => {
    const vite = ({ mode, command }: { mode: string; command: string }) => ({
      define: { M: JSON.stringify(mode), C: JSON.stringify(command) },
    });
    const production = await resolveConfig({ vite }, "production");
    expect(production.vite.define).toEqual({ M: '"production"', C: '"build"' });
    const development = await resolveConfig({ vite }, "development");
    expect(development.vite.define).toEqual({ M: '"development"', C: '"serve"' });
  });

  it("awaits an async `vite` function", async () => {
    const resolved = await resolveConfig(
      { vite: async () => ({ plugins: [{ name: "x" }] }) },
      "production",
    );
    expect(resolved.vite.plugins[0].name).toBe("x");
  });

  it("rejects a `vite` function that does not return a config object", async () => {
    await expect(resolveConfig({ vite: () => 42 }, "production")).rejects.toThrow(
      /`vite` in farm\.config is a function that returned number/,
    );
  });

  it("warns once per unknown path after merging JavaScript config and layers", async ({
    onTestFinished,
  }) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-warnings-"));
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(path.join(root, "base"));
    await fs.writeFile(
      path.join(root, "base", "farm.config.mjs"),
      "export default { trailingSlashes: true, experimental: { pprr: false } };",
    );
    await fs.writeFile(
      path.join(root, "farm.config.mjs"),
      'export default { extends: ["./base"], experimental: { pprr: true } };',
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const input = await loadConfig(root);
    expect(input).toBeDefined();
    for (const mode of ["development", "production"] as const) {
      const config = await resolveConfig(input!, mode);
      expect(config.trailingSlash).toBe(false);
      expect(config.experimental).toMatchObject({ ppr: false, pprr: true });
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          "`trailingSlashes` is not a Farm.js config option. Did you mean `trailingSlash`?",
        ),
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          "`experimental.pprr` is not a Farm.js config option. Did you mean `experimental.ppr`?",
        ),
      );
      warn.mockClear();
    }
  });

  it("links Next.js leftovers to the migration guide", async ({ onTestFinished }) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const experimental = { ppr: false, typedRoutes: true };
    await resolveConfig({ reactStrictMode: true, experimental }, "production");
    expect(warn).toHaveBeenCalledTimes(2);
    for (const path of ["reactStrictMode", "experimental.typedRoutes"]) {
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`\`${path}\` is not a Farm.js config option.`),
      );
    }
    for (const [message] of warn.mock.calls) {
      expect(message).toContain("https://farmjs.dev/docs/migrations/nextjs");
    }
  });

  it("warns once for an authored layers key before generating layer metadata", async ({
    onTestFinished,
  }) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-layers-key-"));
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(path.join(root, "base"));
    await fs.writeFile(
      path.join(root, "base", "farm.config.mjs"),
      "export default { layers: [] };",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());

    for (const input of [
      { root, layers: ["ignored"] },
      { root, extends: ["./base"] },
      { root, extends: ["./base"], layers: ["ignored"] },
    ]) {
      const config = await resolveConfig(input, "development");
      expect(config.layers.map((layer) => layer.source)).toEqual(input.extends ?? []);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("`layers` is not a Farm.js config option."),
      );
      warn.mockClear();
    }
  });

  it("omits suggestions for ties, distant names and generated layer metadata", async ({
    onTestFinished,
  }) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    await resolveConfig({ mp: true, unknownSetting: true, layerz: [] }, "development");
    expect(warn).toHaveBeenCalledTimes(3);
    for (const [message] of warn.mock.calls) {
      expect(message).not.toContain("Did you mean");
    }
  });

  it("accepts declared options and leaves nested user-defined keys alone", async ({
    onTestFinished,
  }) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    await resolveConfig(
      {
        extends: [],
        telemetry: false,
        trailingSlash: true,
        experimental: { ppr: true, optimizePackageImports: false },
        publicRuntimeConfig: { trailingSlashes: true },
      },
      "production",
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('defaults srcDir to "src" and preserves an explicit override', async () => {
    const defaults = await resolveConfig({}, "development");
    const configured = await resolveConfig({ srcDir: "app" }, "development");

    expect(defaults.srcDir).toBe("src");
    expect(configured.srcDir).toBe("app");
  });

  it("keeps optimized boundaries disabled by default and preserves explicit opt-in", async () => {
    const defaults = await resolveConfig({}, "production");
    const configured = await resolveConfig(
      {
        experimental: {
          serverComponents: true,
          optimizedBoundary: true,
        },
      },
      "production",
    );

    expect(defaults.experimental.optimizedBoundary).toBeUndefined();
    expect(configured.experimental).toMatchObject({
      serverComponents: true,
      optimizedBoundary: true,
    });
  });

  it("keeps experimental PPR disabled by default and preserves explicit opt-in", async () => {
    const defaults = await resolveConfig({}, "production");
    const configured = await resolveConfig({ experimental: { ppr: true } }, "production");

    expect(defaults.experimental.ppr).toBe(false);
    expect(configured.experimental.ppr).toBe(true);
  });

  it("defaults the OpenAPI spec route to /openapi.json and allows overrides", async () => {
    const defaults = await resolveConfig({}, "production");
    expect((defaults.openapi as any).specRoute).toBe("/openapi.json");

    const custom = await resolveConfig(
      { openapi: { enabled: true, specRoute: "/api/openapi.json" } },
      "production",
    );
    expect((custom.openapi as any).specRoute).toBe("/api/openapi.json");

    const disabled = await resolveConfig(
      { openapi: { enabled: true, specRoute: false } },
      "production",
    );
    expect((disabled.openapi as any).specRoute).toBe(false);
  });

  it("keeps preview noindex off by default", async () => {
    const defaults = await resolveConfig({}, "production");
    expect(defaults.agent.noindexPreviews).toBe(false);

    const configured = await resolveConfig({ agent: { noindexPreviews: true } }, "production");
    expect(configured.agent.noindexPreviews).toBe(true);

    await expect(
      resolveConfig({ agent: { noindexPreviews: "yes" as never } }, "production"),
    ).rejects.toThrow("agent.noindexPreviews must be a boolean.");
  });

  it("keeps the API catalog off by default", async () => {
    expect((await resolveConfig({}, "production")).agent.apiCatalog).toBe(false);
    expect(
      (await resolveConfig({ agent: { apiCatalog: true } }, "production")).agent.apiCatalog,
    ).toBe(true);
    await expect(
      resolveConfig({ agent: { apiCatalog: "yes" as never } }, "production"),
    ).rejects.toThrow("agent.apiCatalog must be a boolean.");
  });

  it("serves a sitemap by default unless the docs engine serves its own", async () => {
    expect((await resolveConfig({}, "production")).agent.sitemap).toEqual({
      enabled: true,
      include: [],
      exclude: [],
    });
    expect(resolveFarmAgentConfig(undefined, { docs: true }).sitemap.enabled).toBe(false);
    expect(resolveFarmAgentConfig({ sitemap: true }, { docs: true }).sitemap.enabled).toBe(true);
    expect(
      (await resolveConfig({ agent: { sitemap: false } }, "production")).agent.sitemap.enabled,
    ).toBe(false);
    expect(
      (await resolveConfig({ agent: { sitemap: { exclude: ["/admin/[...path]"] } } }, "production"))
        .agent.sitemap,
    ).toEqual({ enabled: true, include: [], exclude: ["/admin/[...path]"] });
    await expect(
      resolveConfig({ agent: { sitemap: { exclude: ["admin"] } } }, "production"),
    ).rejects.toThrow('agent.sitemap.exclude[0] must be a route pattern starting with "/"');
  });

  it("describes the site to agents by default: a WebSite in JSON-LD and an llms.txt", async () => {
    const defaults = await resolveConfig({}, "production");
    expect(defaults.agent.jsonLd).toEqual({ type: "WebSite" });
    // llms-full.txt renders every listed page per request, so it stays opt-in.
    expect(defaults.agent.llmsTxt).toEqual({
      enabled: true,
      include: [],
      exclude: [],
      full: false,
    });
    // The docs engine serves its own llms.txt, which a default would replace.
    expect(resolveFarmAgentConfig(undefined, { docs: true }).llmsTxt.enabled).toBe(false);
    expect(resolveFarmAgentConfig({ llmsTxt: true }, { docs: true }).llmsTxt.enabled).toBe(true);

    const off = await resolveConfig({ agent: { jsonLd: false, llmsTxt: false } }, "production");
    expect(off.agent.jsonLd).toBe(false);
    expect(off.agent.llmsTxt.enabled).toBe(false);

    const llms = await resolveConfig(
      { agent: { llmsTxt: { title: "Acme", exclude: ["/admin/[...path]"] } } },
      "production",
    );
    expect(llms.agent.llmsTxt).toEqual({
      enabled: true,
      title: "Acme",
      include: [],
      exclude: ["/admin/[...path]"],
      full: true,
    });

    const enabled = await resolveConfig({ agent: { jsonLd: true } }, "production");
    expect(enabled.agent.jsonLd).toEqual({});

    const customized = await resolveConfig(
      { agent: { jsonLd: { type: "SoftwareApplication", name: "Farm.js" } } },
      "production",
    );
    expect(customized.agent.jsonLd).toEqual({ type: "SoftwareApplication", name: "Farm.js" });
  });

  it("keeps the crawler policy off by default", async () => {
    const defaults = await resolveConfig({}, "production");
    expect(defaults.agent.crawlers).toEqual({ enabled: false, rules: [] });

    const configured = await resolveConfig(
      { agent: { crawlers: { search: "allow", training: "block" } } },
      "production",
    );
    expect(configured.agent.crawlers).toEqual({
      enabled: true,
      search: "allow",
      training: "block",
      rules: [],
    });

    await expect(
      resolveConfig({ agent: { crawlers: { training: "deny" as never } } }, "production"),
    ).rejects.toThrow('agent.crawlers.training must be "allow" or "block".');
  });

  it("keeps isolated client hydration off by default and preserves its rollout mode", async () => {
    const defaults = await resolveConfig({}, "production");
    const configured = await resolveConfig(
      { experimental: { isolatedClientHydration: "analyze" } },
      "production",
    );

    expect(defaults.experimental.isolatedClientHydration).toBe("off");
    expect(configured.experimental.isolatedClientHydration).toBe("analyze");
  });

  it("enables DevTools by default only in development", async () => {
    const development = await resolveConfig({}, "development");
    const production = await resolveConfig({}, "production");

    expect(development.devtools).toEqual({
      enabled: true,
      shortcut: "mod+shift+.",
    });
    expect(production.devtools).toEqual({
      enabled: false,
      shortcut: false,
    });
  });

  it("resolves disabled and custom DevTools controls", async () => {
    const disabled = await resolveConfig({ devtools: { enabled: false } }, "development");
    const customized = await resolveConfig(
      { devtools: { shortcut: "Mod + Shift + D" } },
      "development",
    );

    expect(disabled.devtools).toEqual({ enabled: false, shortcut: false });
    expect(customized.devtools).toEqual({ enabled: true, shortcut: "mod+shift+d" });
  });

  it("keeps build activity development-only and resolves its corner", async () => {
    const development = await resolveConfig(
      { devIndicators: { buildActivityPosition: "top-left" } },
      "development",
    );
    const production = await resolveConfig(
      { devIndicators: { buildActivity: true, buildActivityPosition: "top-left" } },
      "production",
    );

    expect(development.devIndicators).toEqual({
      buildActivity: true,
      buildActivityPosition: "top-left",
    });
    expect(production.devIndicators).toEqual({
      buildActivity: false,
      buildActivityPosition: "top-left",
    });
  });

  it("resolves explicit and generated deployment IDs", async () => {
    delete process.env.FARM_DEPLOYMENT_ID;
    delete process.env.VERCEL_GIT_COMMIT_SHA;
    delete process.env.CF_PAGES_COMMIT_SHA;
    const explicit = await resolveConfig({ deploymentId: "release-explicit" }, "production");
    let generationCalls = 0;
    const generated = await resolveConfig(
      {
        generateBuildId() {
          generationCalls += 1;
          return "release-generated";
        },
      },
      "production",
    );

    expect(explicit.deploymentId).toBe("release-explicit");
    expect(generated.deploymentId).toBe("release-generated");
    expect(generationCalls).toBe(1);
  });

  it("uses a stable development deployment ID without invoking the build generator", async () => {
    let generationCalls = 0;
    const config = await resolveConfig(
      {
        generateBuildId() {
          generationCalls += 1;
          return "should-not-run";
        },
      },
      "development",
    );

    expect(config.deploymentId).toBe("development");
    expect(generationCalls).toBe(0);
  });

  it("resolves secure server action defaults and overrides", async () => {
    const defaults = await resolveConfig({}, "production");
    expect(defaults.server).toEqual({
      bodySizeLimit: 10_000_000,
      trustProxy: false,
      headersTimeout: 60_000,
      requestTimeout: 300_000,
      keepAliveTimeout: 5_000,
      gracefulShutdownTimeout: 30_000,
      health: {
        enabled: true,
        livenessPath: "/_farm/health/live",
        readinessPath: "/_farm/health/ready",
      },
    });
    expect(defaults.serverActions).toEqual({
      allowedOrigins: [],
      bodySizeLimit: 1_000_000,
    });

    const configured = await resolveConfig(
      {
        serverActions: {
          allowedOrigins: ["HTTPS://APP.EXAMPLE.COM/", "*.proxy.example.com"],
          bodySizeLimit: "2mb",
        },
      },
      "production",
    );

    expect(configured.serverActions).toEqual({
      allowedOrigins: ["https://app.example.com", "*.proxy.example.com"],
      bodySizeLimit: 2_000_000,
    });

    const server = await resolveConfig(
      {
        server: {
          bodySizeLimit: "25mb",
          trustProxy: true,
          headersTimeout: "10s",
          requestTimeout: "1m",
          gracefulShutdownTimeout: "20s",
        },
      },
      "production",
    );
    expect(server.server).toEqual({
      bodySizeLimit: 25_000_000,
      trustProxy: true,
      headersTimeout: 10_000,
      requestTimeout: 60_000,
      keepAliveTimeout: 5_000,
      gracefulShutdownTimeout: 20_000,
      health: {
        enabled: true,
        livenessPath: "/_farm/health/live",
        readinessPath: "/_farm/health/ready",
      },
    });
  });

  it("resolves image pipeline config", async () => {
    const config = await resolveConfig(
      {
        images: {
          provider: "node",
          path: "/media/image",
          qualities: [60, 80],
          remotePatterns: [
            {
              protocol: "https",
              hostname: "images.example.com",
              pathname: "/catalog/**",
            },
          ],
        },
      },
      "production",
    );

    expect(config.images).toMatchObject({
      provider: "node",
      path: "/media/image",
      qualities: [60, 80],
      remotePatterns: [
        {
          protocol: "https",
          hostname: "images.example.com",
          pathname: "/catalog/**",
        },
      ],
    });
  });

  it("resolves MDX app page config", async () => {
    const config = await resolveConfig(
      {
        mdx: {
          components: "./src/markdown-components.tsx",
          markdownRoutes: false,
          className: "prose",
        },
      },
      "development",
    );

    expect(config.mdx).toMatchObject({
      components: "./src/markdown-components.tsx",
      markdownRoutes: false,
      className: "prose",
    });
  });

  it("preserves observability config and event callbacks", async () => {
    const onEvent = () => {};
    const config = await resolveConfig(
      {
        observability: {
          logs: true,
          onEvent,
          events: ["cache.hit", "ppr.shell.cached"],
        },
      },
      "development",
    );

    expect(config.observability).toMatchObject({
      logs: true,
      onEvent,
      events: ["cache.hit", "ppr.shell.cached"],
    });
  });

  it("resolves workflow config defaults and overrides", async () => {
    const config = await resolveConfig(
      {
        workflows: {
          dir: "src/background",
          route: "/api/internal/workflows",
          secretEnv: "WORKFLOW_SECRET",
        },
      },
      "production",
    );

    expect(config.workflows).toEqual({
      enabled: true,
      dirs: ["src/background"],
      route: "/api/internal/workflows",
      secretEnv: "WORKFLOW_SECRET",
      secret: undefined,
      allowUnsecured: false,
    });
  });

  it("validates typed env from process env", async () => {
    process.env.DATABASE_URL = "postgres://from-process/farm";
    process.env.PUBLIC_APP_URL = "https://process.example";

    const config = await resolveConfig(
      {
        env: {
          server: {
            DATABASE_URL: {
              parse(value: unknown) {
                if (typeof value !== "string") {
                  throw new Error("required");
                }

                return value;
              },
            },
          },
          public: {
            PUBLIC_APP_URL: {
              parse(value: unknown) {
                return String(value);
              },
            },
          },
        },
      },
      "development",
    );

    expect(config.env).toEqual({
      server: { DATABASE_URL: "postgres://from-process/farm" },
      public: { PUBLIC_APP_URL: "https://process.example" },
    });
    expect(getResolvedEnv()).toEqual(config.env);
  });

  it("resolves API URL functions after typed env", async () => {
    process.env.PUBLIC_API_ORIGIN = "https://api.example.com";

    const config = await resolveConfig(
      {
        env: {
          public: {
            PUBLIC_API_ORIGIN: (value) => String(value),
          },
        },
        api: {
          baseURL: ({ env }) => env.public.PUBLIC_API_ORIGIN as string,
          basePath: async ({ mode }) => (mode === "production" ? "/v2" : "/api"),
        },
      },
      "production",
    );

    expect(config.api).toEqual({
      baseURL: "https://api.example.com/v2",
      basePath: "/v2",
    });
  });

  it("throws when typed env validation fails", async () => {
    await expect(
      resolveConfig(
        {
          env: {
            server: {
              DATABASE_URL: {
                parse(value: unknown) {
                  if (!value) {
                    throw new Error("missing database url");
                  }

                  return String(value);
                },
              },
            },
          },
        },
        "production",
      ),
    ).rejects.toThrow('Invalid server env "DATABASE_URL": missing database url');
  });

  it("normalizes routeRules and derives redirects and headers", async () => {
    const config = await resolveConfig(
      {
        routeRules: {
          "/": { prerender: true },
          "blog/**": { swr: 3600 },
          "/admin/**": { render: "dynamic" },
          "/reports/**": {
            runtime: "edge",
            regions: ["iad1", "fra1"],
            maxDuration: 30,
          },
          "/api/**": {
            cors: { origin: "https://app.example", methods: ["GET", "POST"] },
          },
          "/old": { redirect: { to: "/new", permanent: true } },
          "/assets/**": { headers: { "Cache-Control": "public, max-age=31536000" } },
        },
      },
      "production",
    );

    expect(config.routeRules).toMatchObject({
      "/": { prerender: true },
      "/blog/**": { swr: 3600 },
      "/admin/**": { render: "dynamic" },
      "/reports/**": {
        runtime: "edge",
        regions: ["iad1", "fra1"],
        maxDuration: 30,
      },
      "/api/**": {
        cors: { origin: "https://app.example", methods: ["GET", "POST"] },
      },
    });

    expect(config.redirects()).toEqual([
      {
        source: "/old",
        destination: "/new",
        permanent: true,
        statusCode: 308,
      },
    ]);
    expect(config.headers()).toEqual(
      expect.arrayContaining([
        {
          source: "/api/**",
          headers: expect.arrayContaining([
            { key: "Access-Control-Allow-Origin", value: "https://app.example" },
            { key: "Access-Control-Allow-Methods", value: "GET, POST" },
            { key: "Access-Control-Allow-Headers", value: "*" },
          ]),
        },
        {
          source: "/assets/**",
          headers: [{ key: "Cache-Control", value: "public, max-age=31536000" }],
        },
      ]),
    );

    expect(routeRulesToNitroRouteRules(config.routeRules)).toMatchObject({
      "/": { prerender: true },
      "/blog/**": { swr: 3600 },
      "/admin/**": { prerender: false },
      "/reports/**": {},
      "/old": { redirect: { to: "/new", status: 308 } },
      "/api/**": {
        cors: {
          origin: ["https://app.example"],
          methods: ["GET", "POST"],
          allowHeaders: "*",
          credentials: false,
          maxAge: false,
        },
        headers: {
          "Access-Control-Allow-Origin": "https://app.example",
          "Access-Control-Allow-Methods": "GET, POST",
          "Access-Control-Allow-Headers": "*",
        },
      },
    });
  });

  it("rejects config route sources that cannot match a URL pathname", async () => {
    for (const config of [
      { redirects: [{ source: "/old?campaign=launch", destination: "/new" }] },
      { rewrites: [{ source: "/legacy#details", destination: "/current" }] },
      {
        headers: [{ source: "docs/:path*", headers: [{ key: "x-docs", value: "enabled" }] }],
      },
      { routeRules: { "/api/**?private=1": { cors: true } } },
      { routeRules: { "": { cors: true } } },
    ]) {
      await expect(resolveConfig(config, "production")).rejects.toThrow();
    }
  });

  it("names the one-catch-all rule and a fix for a route rule Nitro cannot match", async () => {
    await expect(
      resolveConfig({ routeRules: { "/*/docs/**": { swr: 3600 } } }, "production"),
    ).rejects.toThrow(
      'Route rule "/*/docs/**" has more than one catch-all. A route rule may use one "*", "**", ' +
        '":name*" or ":name+", and "*" matches any number of segments, as "**" does. Match one ' +
        'segment with a named parameter instead: "/:segment/docs/**".',
    );
    await expect(
      resolveConfig({ routeRules: { "/docs/:path*/edit/**": { swr: 60 } } }, "production"),
    ).rejects.toThrow('as in "/:locale/docs/**"');
    for (const source of ["/:locale/docs/**", "/docs/*", "/docs/:path*", "/blog/**:slug"]) {
      await expect(
        resolveConfig({ routeRules: { [source]: { swr: 60 } } }, "production"),
      ).resolves.toBeDefined();
    }
  });

  it("rejects OpenAPI routes that browsers reinterpret", async () => {
    for (const route of [
      "/docs/../reference",
      "/docs/%2e%2e/reference",
      "/docs/%2Freference",
      "/docs\\reference",
    ]) {
      await expect(resolveConfig({ openapi: { route } }, "production")).rejects.toThrow();
    }
  });

  it("rejects route-rule keys that normalize to the same pathname", async () => {
    await expect(
      resolveConfig(
        {
          routeRules: {
            "docs/**": { headers: { "x-first": "1" } },
            "/docs/**": { cors: true },
          },
        },
        "production",
      ),
    ).rejects.toThrow('Route rules "docs/**" and "/docs/**" both normalize to "/docs/**"');
  });

  it("preserves route-rule redirect semantics in Nitro", async () => {
    const config = await resolveConfig(
      {
        routeRules: {
          "/temporary": { redirect: "/next" },
          "/see-other": { redirect: { to: "/result", statusCode: 303 } },
          "/permanent": { redirect: { to: "/current", permanent: true } },
          "/replace-query": { redirect: "/search?view=compact" },
        },
      },
      "production",
    );

    expect(routeRulesToNitroRouteRules(config.routeRules)).toMatchObject({
      "/temporary": { redirect: { to: "/next", status: 307 } },
      "/see-other": { redirect: { to: "/result", status: 303 } },
      "/permanent": { redirect: { to: "/current", status: 308 } },
      "/replace-query": {},
    });
    expect(routeRulesToNitroRouteRules(config.routeRules)["/replace-query"]).not.toHaveProperty(
      "redirect",
    );
  });

  it("rejects non-redirect status codes in configured redirects", async () => {
    await expect(
      resolveConfig(
        {
          redirects: [{ source: "/old", destination: "/new", statusCode: 200 as any }],
        },
        "production",
      ),
    ).rejects.toThrow("redirects[0].statusCode must be one of 301, 302, 303, 307, or 308");

    await expect(
      resolveConfig(
        {
          routeRules: {
            "/old": { redirect: { to: "/new", statusCode: 404 as any } },
          },
        },
        "production",
      ),
    ).rejects.toThrow(
      'Route rule "/old" redirect.statusCode must be one of 301, 302, 303, 307, or 308',
    );

    const config = await resolveConfig(
      {
        redirects: [{ source: "/see-other", destination: "/next", statusCode: 303 }],
      },
      "production",
    );
    expect(config.redirects()).toEqual([
      { source: "/see-other", destination: "/next", statusCode: 303 },
    ]);
  });

  it("drops a redirect that only adds or removes a trailing slash", async () => {
    const config = await resolveConfig(
      {
        basePath: "/console",
        redirects: [
          { source: "/:path*/", destination: "/:path*", permanent: true },
          { source: "/about", destination: "/console/about/" },
          { source: "/old/", destination: "/new" },
        ],
      },
      "production",
    );
    expect(config.redirects()).toEqual([{ source: "/old/", destination: "/new" }]);
  });

  it("applies security.csp after ordinary and route-rule headers", async () => {
    const config = await resolveConfig(
      {
        root: process.cwd(),
        headers: [{ source: "/*", headers: [{ key: "X-App", value: "farm" }] }],
        security: {
          csp: {
            directives: {
              defaultSrc: ["'self'"],
              objectSrc: ["'none'"],
            },
          },
        },
      },
      "production",
    );

    expect(config.security.csp).toEqual({
      value: "default-src 'self'; object-src 'none'",
      reportOnly: false,
      nonce: false,
    });
    expect((await config.headers()).at(-1)).toEqual({
      source: "/*",
      headers: [
        {
          key: "Content-Security-Policy",
          value: "default-src 'self'; object-src 'none'",
        },
      ],
    });
  });

  it("defers nonce-enabled CSP headers to the dynamic HTML response", async () => {
    const config = await resolveConfig(
      {
        root: process.cwd(),
        security: {
          csp: {
            nonce: true,
            directives: { scriptSrc: ["'self'"], objectSrc: ["'none'"] },
          },
        },
      },
      "production",
    );

    expect(config.security.csp).toEqual({
      value: "script-src 'self'; object-src 'none'",
      reportOnly: false,
      nonce: true,
    });
    expect(
      (await config.headers()).some((entry) =>
        entry.headers.some((header) => header.key.toLowerCase() === "content-security-policy"),
      ),
    ).toBe(false);
  });
});

describe("resolveMigrationsConfig", () => {
  it("normalizes shorthand and object migration command config", () => {
    expect(resolveMigrationsConfig(["pnpm prisma migrate deploy"])).toEqual({
      commands: ["pnpm prisma migrate deploy"],
    });

    expect(
      resolveMigrationsConfig({
        commands: [
          {
            name: "drizzle",
            command: "pnpm drizzle-kit migrate",
          },
        ],
      }),
    ).toEqual({
      commands: [
        {
          name: "drizzle",
          command: "pnpm drizzle-kit migrate",
        },
      ],
    });
  });
});

describe("detectPlatformDeployTarget", () => {
  it("maps platform build env vars to deploy targets", () => {
    expect(detectPlatformDeployTarget({ VERCEL: "1" })).toBe("vercel");
    expect(detectPlatformDeployTarget({ NETLIFY: "true" })).toBe("netlify");
    expect(detectPlatformDeployTarget({ NETLIFY: " TRUE " })).toBe("netlify");
    expect(detectPlatformDeployTarget({ CF_PAGES: "1" })).toBe("cloudflare");
    expect(detectPlatformDeployTarget({})).toBeUndefined();
    expect(detectPlatformDeployTarget({ VERCEL: "" })).toBeUndefined();
    expect(detectPlatformDeployTarget({ VERCEL: "0" })).toBeUndefined();
    expect(detectPlatformDeployTarget({ VERCEL: "false" })).toBeUndefined();
    expect(detectPlatformDeployTarget({ VERCEL: "yes" })).toBeUndefined();
  });
});

describe("resolveDeployConfig platform detection", () => {
  it("uses the detected platform when nothing selects a preset", () => {
    const deploy = resolveDeployConfig({}, { env: { VERCEL: "1" } });
    expect(deploy.target).toBe("vercel");
    expect(deploy.preset).toBe("vercel");
    expect(deploy.outputDir).toBe(".vercel/output");
  });

  it("never overrides an explicit target, even when it cannot deploy there", () => {
    const deploy = resolveDeployConfig({ deploy: { target: "node" } }, { env: { VERCEL: "1" } });
    expect(deploy.target).toBe("node");
    expect(deploy.preset).toBe("node-server");
  });

  it("never overrides an explicit preset", () => {
    const deploy = resolveDeployConfig({ preset: "node-server" }, { env: { NETLIFY: "true" } });
    expect(deploy.target).toBe("node");
    expect(deploy.preset).toBe("node-server");
  });

  it("respects CLI overrides above detection", () => {
    const deploy = resolveDeployConfig({}, { target: "cloudflare", env: { VERCEL: "1" } });
    expect(deploy.target).toBe("cloudflare");
  });

  it("reads FARM_DEPLOY_TARGET when nothing else selects a preset", () => {
    const env = { FARM_DEPLOY_TARGET: "cloudflare", VERCEL: "1" };
    expect(resolveDeployConfig({}, { env })).toMatchObject({
      target: "cloudflare",
      preset: "cloudflare-pages",
      outputDir: ".farm/.output",
    });
    expect(resolveDeployConfig({}, { env: { FARM_DEPLOY_TARGET: "vercel" } })).toMatchObject({
      target: "vercel",
      preset: "vercel",
      outputDir: ".vercel/output",
    });

    expect(resolveDeployConfig({ deploy: { target: "netlify" } }, { env }).target).toBe("netlify");
    expect(resolveDeployConfig({ deploy: { preset: "bun" } }, { env }).preset).toBe("bun");
    expect(resolveDeployConfig({}, { preset: "node-server", env }).target).toBe("node");
    expect(resolveDeployConfig({}, { target: "netlify", env }).target).toBe("netlify");

    expect(() => resolveDeployConfig({}, { env: { FARM_DEPLOY_TARGET: "vercle" } })).toThrow(
      'Unknown deploy target "vercle"',
    );
    expect(resolveDeployConfig({}, { env: { FARM_DEPLOY_TARGET: "" } }).target).toBe("node");
  });

  it("keeps the node-server default outside platform CI", () => {
    const deploy = resolveDeployConfig({}, { env: {} });
    expect(deploy.target).toBe("node");
    expect(deploy.preset).toBe("node-server");
  });
});

describe("resolveDeployConfig", () => {
  it("infers vercel preset and Build Output API directory from deploy target", async () => {
    const config = await resolveConfig(
      {
        deploy: {
          target: "vercel",
        },
      },
      "production",
    );

    expect(config.preset).toBe("vercel");
    expect(config.deploy).toMatchObject({
      target: "vercel",
      preset: "vercel",
      outputDir: ".vercel/output",
    });
  });

  it("lets CLI preset overrides recompute the deploy output directory", () => {
    const deploy = resolveDeployConfig({}, { preset: "vercel" });

    expect(deploy).toMatchObject({
      target: "vercel",
      preset: "vercel",
      outputDir: ".vercel/output",
    });
  });

  it("lets a preset override displace the configured platform target", () => {
    // The bug this pins: with deploy.target vercel in config,
    // `farm build --preset node-server` produced a node server inside
    // .vercel/output — a directory Vercel deploys as Build Output API
    // content. The explicit preset must replace the deployment plan.
    const deploy = resolveDeployConfig({ deploy: { target: "vercel" } }, { preset: "node-server" });

    expect(deploy).toMatchObject({
      target: "node",
      preset: "node-server",
      outputDir: ".farm/.output",
    });
  });

  it("keeps a preset override with no matching target out of platform directories", () => {
    const deploy = resolveDeployConfig({ deploy: { target: "vercel" } }, { preset: "deno-server" });

    expect(deploy.preset).toBe("deno-server");
    expect(deploy.outputDir).toBe(".farm/.output");
  });

  it("lets a CLI target override displace a configured cross-platform preset", () => {
    // Symmetric to the preset-override case: with deploy.preset vercel in
    // config, `farm build --target netlify` must not ship Vercel-shaped output
    // labeled as a Netlify deploy.
    const deploy = resolveDeployConfig({ deploy: { preset: "vercel" } }, { target: "netlify" });

    expect(deploy.target).toBe("netlify");
    expect(deploy.preset).toBe("netlify");
  });

  it("keeps a same-platform configured preset under a CLI target override", () => {
    const deploy = resolveDeployConfig(
      { deploy: { preset: "netlify-edge" } },
      { target: "netlify" },
    );

    expect(deploy.target).toBe("netlify");
    expect(deploy.preset).toBe("netlify-edge");
  });

  it.each([
    ["deploy.preset", { deploy: { preset: "vercel-edge" } }, {}],
    ["top-level preset", { preset: "vercel-edge" }, {}],
    ["preset override", {}, { preset: "vercel-edge" }],
  ] as const)("rejects the vercel-edge preset from %s", (_source, config, overrides) => {
    // Farm's Nitro has no vercel-edge preset: the build used to fail deep in Nitro with
    // "Nitro entry is missing! Is "vercel-edge" preset correct?".
    expect(() => resolveDeployConfig(config, overrides)).toThrow(
      'Deploy preset "vercel-edge" is not supported: Farm\'s Nitro version has no vercel-edge preset. Use the "vercel" preset instead',
    );
  });

  it.each([
    ["cloudflare", '"cloudflare-pages" or "cloudflare-module"'],
    ["azure", '"azure-swa"'],
    ["firebase", '"firebase-app-hosting"'],
    ["self-host", '"node-server"'],
    ["farm", '"node-server"'],
  ])("names the preset to use instead of %s", (preset, instead) => {
    // The client and server were built first, and then Nitro asked "Is "cloudflare" preset correct?".
    const message = `Deploy preset "${preset}" is not supported: Nitro has no preset with that name. Use ${instead} instead.`;
    expect(() => resolveDeployConfig({ deploy: { preset } })).toThrow(message);
    expect(() => resolveDeployConfig({}, { preset })).toThrow(message);
  });

  it("leaves other preset names to Nitro, and cloudflare as a target", () => {
    expect(resolveDeployConfig({ deploy: { preset: "my-company-preset" } }).preset).toBe(
      "my-company-preset",
    );
    expect(resolveDeployConfig({ deploy: { target: "cloudflare" } }).preset).toBe(
      "cloudflare-pages",
    );
  });

  it.each([
    ["deploy.target", { deploy: { target: "vercel-edge" } }, {}],
    ["target override", {}, { target: "vercel-edge" }],
  ] as const)("rejects the vercel-edge target from %s", (_source, config, overrides) => {
    // An unmapped target fell back to a node-server build in .farm/.output, so a Vercel Edge
    // deployment silently shipped a Node server.
    expect(() => resolveDeployConfig(config, overrides)).toThrow(
      'Deploy target "vercel-edge" is not supported: Farm\'s Nitro version has no vercel-edge preset. Use the "vercel" target instead',
    );
  });

  it.each([
    ["deploy.target", { deploy: { target: "vercell" } }, {}],
    ["deploy.target beside a preset", { deploy: { target: "vercell", preset: "vercel" } }, {}],
    ["deploy.target under a preset override", { deploy: { target: "vercell" } }, { preset: "bun" }],
    [
      "deploy.target in a platform build",
      { deploy: { target: "vercell" } },
      { env: { VERCEL: "1" } },
    ],
    ["target override", {}, { target: "vercell" }],
  ] as const)("rejects an unknown target from %s", (_source, config, overrides) => {
    // An unknown target used to fall back to the node-server preset and build a Node server
    // into .farm/.output instead of the platform that was asked for.
    expect(() => resolveDeployConfig(config, overrides)).toThrow(
      'Unknown deploy target "vercell". Farm\'s deploy targets are "vercel", "cloudflare", "netlify", "node". To build with another Nitro preset, set deploy.preset instead.',
    );
  });

  it.each(["cloudflare-workers", "bun", "constructor", "toString", "__proto__"])(
    "rejects the %s target, which no first-class target defines",
    (target) => {
      expect(getPresetForDeployTarget(target)).toBeUndefined();
      expect(() => resolveDeployConfig({ deploy: { target } })).toThrow(
        `Unknown deploy target "${target}".`,
      );
    },
  );

  it.each([
    ["cloudflare-pages", "cloudflare", "cloudflare-pages"],
    ["cloudflare_pages", "cloudflare", "cloudflare-pages"],
    ["node-server", "node", "node-server"],
    ["nitro", "node", "node-server"],
  ] as const)("keeps accepting the %s target alias", (alias, target, preset) => {
    expect(resolveDeployConfig({ deploy: { target: alias } }, { env: {} })).toMatchObject({
      target,
      preset,
    });
  });

  it("rejects an unknown target while resolving the app config", async () => {
    await expect(resolveConfig({ deploy: { target: "vercell" } }, "production")).rejects.toThrow(
      'Unknown deploy target "vercell".',
    );
  });

  it("rejects a vercel-edge preset while resolving the app config", async () => {
    await expect(
      resolveConfig({ deploy: { preset: "vercel-edge" } }, "production"),
    ).rejects.toThrow('Deploy preset "vercel-edge" is not supported');
  });

  it("respects an explicitly configured output directory under a preset override", () => {
    const deploy = resolveDeployConfig(
      { deploy: { target: "vercel", outputDir: "custom-out" } },
      { preset: "node-server" },
    );

    expect(deploy.outputDir).toBe("custom-out");
  });

  it("recognizes the Cloudflare module preset used by agent Workers", () => {
    const deploy = resolveDeployConfig({ preset: "cloudflare-module" });

    expect(deploy).toMatchObject({
      target: "cloudflare",
      preset: "cloudflare-module",
    });
  });

  it("respects explicit deploy output aliases", () => {
    const deploy = resolveDeployConfig({
      deploy: {
        target: "netlify",
        output: "custom-output",
      },
    });

    expect(deploy).toMatchObject({
      target: "netlify",
      preset: "netlify",
      outputDir: "custom-output",
    });
  });

  it("writes Netlify output to Netlify's internal functions directory by default", () => {
    expect(resolveDeployConfig({ deploy: { target: "netlify" } }).outputDir).toBe(
      ".netlify/functions-internal",
    );
    expect(resolveDeployConfig({}, { env: { NETLIFY: "true" } }).outputDir).toBe(
      ".netlify/functions-internal",
    );
  });

  it("keeps Farm's output directory for Netlify Edge, which sets its own server directory", () => {
    expect(resolveDeployConfig({ deploy: { preset: "netlify-edge" } }).outputDir).toBe(
      ".farm/.output",
    );
  });
});

describe("resolveDocsConfig", () => {
  it("preserves an external adapter descriptor outside public docs config", async () => {
    const adapter = {
      id: "@farming-labs/farmjs",
      protocol: 1,
      server: "@farming-labs/farmjs/server",
      react: "@farming-labs/farmjs/react",
      vite: "@farming-labs/farmjs/vite",
    };
    const docs = await resolveDocsConfig({ entry: "/docs", adapter });

    expect(docs.adapter).toEqual(adapter);
    expect(docs.config).not.toHaveProperty("adapter");
  });

  it("keeps React elements and callbacks for the adapter while config stays serializable", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-docs-runtime-config-"));
    try {
      await fs.writeFile(
        path.join(root, "docs.config.ts"),
        `export default {
  entry: "docs",
  icons: { book: { $$typeof: Symbol.for("react.transitional.element"), type: "svg", props: {} } },
  feedback: { onFeedback: () => "sent" },
};
`,
      );
      const docs = await resolveDocsConfig(
        { config: { metadata: { description: "Docs" } } },
        { root },
      );

      // What Farm serializes has neither the element's identity nor the callback.
      expect(docs.config.icons?.book).not.toHaveProperty("$$typeof");
      expect((docs.config as any).feedback).toEqual({});
      // The adapter, which runs in process, gets them as written, with the same overrides.
      const runtime = docs.runtimeConfig as any;
      expect(runtime.icons.book.$$typeof).toBe(Symbol.for("react.transitional.element"));
      expect(runtime.feedback.onFeedback()).toBe("sent");
      expect(runtime).toMatchObject({
        entry: "docs",
        docsPath: "/docs",
        metadata: { description: "Docs" },
      });
      expect(docs.configOverrides).toEqual({ metadata: { description: "Docs" } });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("normalizes a Farm docs entry route into docs config shape", async () => {
    const docs = await resolveDocsConfig({
      entry: "/docs",
      config: {
        metadata: {
          description: "Example docs",
        },
      },
    });

    expect(docs).toMatchObject({
      enabled: true,
      entry: "/docs",
      config: {
        entry: "docs",
        docsPath: "/docs",
        metadata: {
          description: "Example docs",
        },
      },
    });
  });

  it("infers docs content from Farm's srcDir and lets an explicit directory win", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-docs-src-dir-"));
    await fs.mkdir(path.join(root, "source", "app", "guides"), { recursive: true });

    const inferred = await resolveDocsConfig({ entry: "/guides" }, { root, srcDir: "source" });
    const explicit = await resolveDocsConfig(
      { entry: "/guides", contentDir: "content/manual" },
      { root, srcDir: "source" },
    );

    expect(inferred).toMatchObject({
      contentDir: "source/app/guides",
      config: { contentDir: "source/app/guides" },
    });
    expect(explicit).toMatchObject({
      contentDir: "content/manual",
      config: { contentDir: "content/manual" },
    });
  });

  it("auto-enables docs when docs.json exists", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-docs-json-"));
    await fs.writeFile(
      path.join(root, "docs.json"),
      JSON.stringify({
        entry: "guides",
        metadata: {
          description: "Guide docs",
        },
      }),
    );

    const docs = await resolveDocsConfig(undefined, { root });

    expect(docs).toMatchObject({
      enabled: true,
      entry: "/guides",
      config: {
        entry: "guides",
        docsPath: "/guides",
        metadata: {
          description: "Guide docs",
        },
      },
    });
    expect(docs.configPath).toBe(path.join(root, "docs.json"));
  });

  it("resolves extra docs roots over the main root's merged config", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-docs-roots-"));
    try {
      await fs.mkdir(path.join(root, "src", "app", "statewire", "docs"), { recursive: true });
      await fs.writeFile(
        path.join(root, "docs.json"),
        JSON.stringify({ nav: { title: "Farm" }, metadata: { description: "From file" } }),
      );
      const adapter = {
        id: "@farming-labs/farmjs",
        protocol: 1,
        server: "@farming-labs/farmjs/server",
        react: "@farming-labs/farmjs/react",
      };

      const docs = await resolveDocsConfig(
        {
          adapter,
          entry: "/docs",
          contentDir: "content/main",
          config: { metadata: { description: "Main" } },
          roots: [
            { entry: "statewire/docs/", nav: { title: "Statewire" } },
            { entry: "/pinboard/docs", contentDir: "content/pinboard" },
            { entry: "/drafts/docs" },
          ],
        },
        { root },
      );

      expect(docs.roots).toHaveLength(3);
      const [statewire, pinboard, drafts] = docs.roots!;
      expect(statewire).toMatchObject({
        entry: "/statewire/docs",
        contentDir: "src/app/statewire/docs",
        config: {
          entry: "statewire/docs",
          docsPath: "/statewire/docs",
          contentDir: "src/app/statewire/docs",
          nav: { title: "Statewire" },
          metadata: { description: "Main" },
        },
        runtimeConfig: {
          entry: "statewire/docs",
          docsPath: "/statewire/docs",
          nav: { title: "Statewire" },
          metadata: { description: "Main" },
        },
        configOverrides: { nav: { title: "Statewire" }, metadata: { description: "Main" } },
      });
      expect(pinboard).toMatchObject({
        entry: "/pinboard/docs",
        contentDir: "content/pinboard",
        config: {
          docsPath: "/pinboard/docs",
          contentDir: "content/pinboard",
          nav: { title: "Farm" },
        },
      });
      // A root without content of its own does not read the main root's directory.
      expect(drafts!.contentDir).toBeUndefined();
      expect(drafts!.config).not.toHaveProperty("contentDir");
      expect(drafts!.runtimeConfig).not.toHaveProperty("contentDir");

      expect(docs).toMatchObject({ entry: "/docs", contentDir: "content/main" });
      for (const config of [docs.config, docs.runtimeConfig, docs.configOverrides]) {
        expect(config).not.toHaveProperty("roots");
      }
      for (const docsRoot of docs.roots!) {
        expect(docsRoot.config).not.toHaveProperty("roots");
        expect(docsRoot.runtimeConfig).not.toHaveProperty("roots");
      }

      const single = await resolveDocsConfig(
        { adapter, entry: "/docs", contentDir: "content/main" },
        { root },
      );
      expect(single).not.toHaveProperty("roots");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("reads docs roots from the docs config, with docs.roots applied over them by entry", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-docs-file-roots-"));
    try {
      await fs.mkdir(path.join(root, "src", "app", "statewire", "docs"), { recursive: true });
      await fs.writeFile(
        path.join(root, "docs.config.ts"),
        `export default {
  entry: "docs",
  contentDir: "content/main",
  nav: { title: "Harness" },
  metadata: { titleTemplate: "%s – Harness" },
  roots: [
    {
      entry: "statewire/docs",
      nav: { title: { $$typeof: Symbol.for("react.transitional.element"), type: "span", props: {} } },
      metadata: { titleTemplate: "%s – Statewire" },
      feedback: { onFeedback: () => "statewire" },
    },
    { entry: "pinboard/docs", contentDir: "content/pinboard" },
  ],
};
`,
      );
      const adapter = {
        id: "@farming-labs/farmjs",
        protocol: 1,
        server: "@farming-labs/farmjs/server",
        react: "@farming-labs/farmjs/react",
      };

      const fromFile = await resolveDocsConfig({ adapter }, { root });

      expect(fromFile).toMatchObject({ entry: "/docs", contentDir: "content/main" });
      expect(fromFile.config).not.toHaveProperty("roots");
      expect(fromFile.runtimeConfig).not.toHaveProperty("roots");
      const [statewire, pinboard] = fromFile.roots!;
      expect(fromFile.roots).toHaveLength(2);
      expect(statewire).toMatchObject({
        entry: "/statewire/docs",
        // The main root's contentDir is its own; this root's defaults from its entry.
        contentDir: "src/app/statewire/docs",
        config: {
          entry: "statewire/docs",
          docsPath: "/statewire/docs",
          metadata: { titleTemplate: "%s – Statewire" },
        },
      });
      // What Farm serializes has neither the element's identity nor the callback.
      expect((statewire!.config as any).nav.title).not.toHaveProperty("$$typeof");
      expect((statewire!.config as any).feedback).toEqual({});
      // The adapter, which runs in process, gets them as written.
      const runtime = statewire!.runtimeConfig as any;
      expect(runtime.nav.title.$$typeof).toBe(Symbol.for("react.transitional.element"));
      expect(runtime.feedback.onFeedback()).toBe("statewire");
      expect(runtime).toMatchObject({
        entry: "statewire/docs",
        docsPath: "/statewire/docs",
        contentDir: "src/app/statewire/docs",
      });
      expect(pinboard).toMatchObject({
        entry: "/pinboard/docs",
        contentDir: "content/pinboard",
        config: { nav: { title: "Harness" }, metadata: { titleTemplate: "%s – Harness" } },
      });

      const overridden = await resolveDocsConfig(
        {
          adapter,
          metadata: { titleTemplate: "%s – Farm" },
          roots: [
            {
              entry: "/statewire/docs",
              contentDir: "content/statewire",
              search: { enabled: false },
            },
            { entry: "/drafts/docs" },
          ],
        },
        { root },
      );

      expect(overridden.roots!.map((docsRoot) => docsRoot.entry)).toEqual([
        "/statewire/docs",
        "/pinboard/docs",
        "/drafts/docs",
      ]);
      const [overriddenStatewire, overriddenPinboard] = overridden.roots!;
      expect(overriddenStatewire).toMatchObject({
        contentDir: "content/statewire",
        config: {
          contentDir: "content/statewire",
          search: { enabled: false },
          // A field the root sets itself beats the main root's, wherever that was set.
          metadata: { titleTemplate: "%s – Statewire" },
        },
      });
      expect((overriddenStatewire!.runtimeConfig as any).feedback.onFeedback()).toBe("statewire");
      // The adapter reads the file's root from the config module, so only farm.config's layer
      // for this root rides along, without the main root's fields the root replaces.
      expect(overriddenStatewire!.configOverrides).not.toHaveProperty("metadata");
      expect(overriddenStatewire!.configOverrides).toMatchObject({ search: { enabled: false } });
      expect(overriddenPinboard!.config.metadata).toEqual({ titleTemplate: "%s – Farm" });
      expect(overriddenPinboard!.configOverrides).toMatchObject({
        metadata: { titleTemplate: "%s – Farm" },
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("rejects docs roots that collide with another root or take the site root", async () => {
    const adapter = {
      id: "@farming-labs/farmjs",
      protocol: 1,
      server: "@farming-labs/farmjs/server",
      react: "@farming-labs/farmjs/react",
    };
    await expect(
      resolveDocsConfig({ adapter, entry: "/docs", roots: [{ entry: "/docs/" }] }),
    ).rejects.toThrow('docs.roots[0].entry "/docs" is already served by another docs root.');
    await expect(
      resolveDocsConfig({
        adapter,
        entry: "/docs",
        roots: [{ entry: "/guides/docs" }, { entry: "guides/docs" }],
      }),
    ).rejects.toThrow('docs.roots[1].entry "/guides/docs" is already served by another docs root.');
    await expect(
      resolveDocsConfig({ adapter, entry: "/docs", roots: [{ entry: "/" }] }),
    ).rejects.toThrow('docs.roots[0].entry cannot be "/"');
  });

  it("rejects docs roots for the built-in docs renderer", async () => {
    for (const adapter of [false, undefined] as const) {
      await expect(
        resolveDocsConfig({ adapter, entry: "/docs", roots: [{ entry: "/guides/docs" }] }),
      ).rejects.toThrow("Docs roots require a docs adapter");
    }
  });

  it("lets docs false opt out even when a docs config file exists", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-docs-disabled-"));
    await fs.writeFile(path.join(root, "docs.json"), JSON.stringify({ entry: "guides" }));

    const docs = await resolveDocsConfig(false, { root });

    expect(docs.enabled).toBe(false);
  });
});
