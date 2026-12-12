import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { component } from "../component.js";
import { createConvexPlugin } from "../dev.js";

describe("farm:convex plugin", () => {
  it("has no build hooks, so convex dev never runs during farm build", () => {
    const plugin = createConvexPlugin({
      dev: {},
      homes: {},
      functionsDirectory: "convex",
      extensions: [],
    });
    expect(plugin.build).toBeUndefined();
    expect(Object.keys(plugin.dev ?? {})).toEqual(["server"]);
  });

  it("closes cleanly when Farm shuts down before the plugin was set up", async () => {
    const plugin = createConvexPlugin({
      dev: {},
      homes: {},
      functionsDirectory: "convex",
      extensions: [],
    });
    const close = plugin.runtime?.close as (context: { state: undefined }) => void;
    expect(() => close({ state: undefined })).not.toThrow();
  });

  it("checks service homes while Farm reads its config", () => {
    const plugin = createConvexPlugin({
      dev: undefined,
      homes: {},
      functionsDirectory: "convex",
      extensions: [],
    });
    const root = mkdtempSync(path.join(tmpdir(), "farm-convex-plugin-"));
    const configure = plugin.configure as (config: object, context: object) => void;
    expect(() => configure({ root, integrations: {} }, {})).not.toThrow();
  });

  describe("in farm build", () => {
    type Configure = (config: object, context: object) => { vite?: unknown } | void;

    function useAppRoot(): string {
      const root = mkdtempSync(path.join(tmpdir(), "farm-convex-plugin-"));
      mkdirSync(path.join(root, "convex"));
      writeFileSync(
        path.join(root, "convex", "convex.config.ts"),
        `import betterAuth from "@convex-dev/better-auth/convex.config";
import rateLimiter from "@convex-dev/rate-limiter/convex.config";
`,
      );
      return root;
    }

    function createPlugin(detect: boolean) {
      return createConvexPlugin({
        dev: undefined,
        homes: {},
        functionsDirectory: "convex",
        extensions: detect ? [component("@convex-dev/better-auth")] : [],
        detect,
      });
    }

    it("bakes the components it finds into the server, which may run without convex.config.ts", () => {
      const configure = createPlugin(true).configure as Configure;
      const config = { root: useAppRoot(), integrations: {}, vite: { define: { __APP__: "1" } } };

      expect(configure(config, { isProd: true })).toEqual({
        ...config,
        vite: {
          define: {
            __APP__: "1",
            __FARM_CONVEX_COMPONENTS__: JSON.stringify(["@convex-dev/better-auth"]),
          },
        },
      });
    });

    it("keeps a function-valued vite option a function", () => {
      const configure = createPlugin(true).configure as Configure;
      const vite = () => ({ base: "/app/" });
      const result = configure(
        { root: useAppRoot(), integrations: {}, vite },
        { isProd: true },
      ) as {
        vite: (config: object) => object;
      };

      expect(result.vite({})).toEqual({
        base: "/app/",
        define: { __FARM_CONVEX_COMPONENTS__: JSON.stringify(["@convex-dev/better-auth"]) },
      });
    });

    it("leaves the config alone in development and with detect: false", () => {
      const root = useAppRoot();
      const configure = createPlugin(true).configure as Configure;
      expect(configure({ root, integrations: {} }, { isProd: false })).toBeUndefined();
      const undetected = createPlugin(false).configure as Configure;
      expect(undetected({ root, integrations: {} }, { isProd: true })).toBeUndefined();
    });
  });
});
