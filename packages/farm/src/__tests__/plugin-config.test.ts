// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../config";
import { definePlugin, PluginManager } from "../plugin";
import { logger } from "../utils";

const health = () => definePlugin({ name: "farm:health", runtime: {} });

function userPluginNames(plugins: Array<{ name: string }>) {
  return plugins.map((plugin) => plugin.name).filter((name) => !name.startsWith("farm:native"));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("top-level plugins entries", () => {
  it("drops false, null and undefined so `condition && plugin()` works", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const resolved = await resolveConfig(
      { plugins: [false, null, undefined, health()] },
      "production",
    );
    expect(userPluginNames(resolved.plugins)).toEqual(["farm:health"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("flattens nested arrays without a warning", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const resolved = await resolveConfig({ plugins: [[health()]] }, "production");
    expect(userPluginNames(resolved.plugins)).toEqual(["farm:health"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns only for unrecognized enforce values and includes the nested index", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const resolved = await resolveConfig(
      {
        plugins: [
          { name: "first", enforce: "pre" },
          [health(), { name: "guard", enforce: "normal" as never }],
          { name: "last", enforce: "post" },
        ],
      },
      "production",
    );
    expect(userPluginNames(resolved.plugins)).toEqual(["first", "farm:health", "guard", "last"]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[Farm.js] plugins[1][1] ("guard") enforce "normal" is not "pre" or "post"; it runs in normal order.',
    );
  });

  it("throws with the index for entries that are not named plugin objects", async () => {
    await expect(resolveConfig({ plugins: [42 as never] }, "production")).rejects.toThrow(
      "plugins[0] is invalid",
    );
    await expect(resolveConfig({ plugins: [health(), {} as never] }, "production")).rejects.toThrow(
      "plugins[1] is invalid",
    );
    await expect(
      resolveConfig({ plugins: [[health(), "x" as never]] }, "production"),
    ).rejects.toThrow("plugins[0][1] is invalid");
    await expect(
      resolveConfig({ plugins: [{ name: " " } as never] }, "production"),
    ).rejects.toThrow("plugins[0] requires a name");
  });

  it("warns once per entry and drops Vite plugins, pointing to vite.plugins", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const resolved = await resolveConfig(
      {
        plugins: [
          [[{ name: "vite:x", transform() {} } as never]],
          { name: "vite-plugin-svgr", enforce: "pre", load() {} } as never,
          health(),
        ],
      },
      "production",
    );
    expect(userPluginNames(resolved.plugins)).toEqual(["farm:health"]);
    const messages = warn.mock.calls.map(([message]) => String(message));
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain('plugins[0] ("vite:x")');
    expect(messages[1]).toContain('plugins[1] ("vite-plugin-svgr")');
    for (const message of messages) expect(message).toContain("`vite.plugins`");
  });

  it("names every Vite plugin a factory array returns in one warning", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const tailwind = [
      { name: "@tailwindcss/vite:scan", configureServer() {} },
      { name: "@tailwindcss/vite:generate:serve", apply: "serve", transform() {} },
    ];
    const resolved = await resolveConfig({ plugins: [tailwind as never] }, "production");
    expect(userPluginNames(resolved.plugins)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      '("@tailwindcss/vite:scan", "@tailwindcss/vite:generate:serve")',
    );
  });

  it("keeps a Vite-style `config` hook from replacing the Farm.js config", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const resolved = await resolveConfig(
      {
        root: "/app",
        plugins: [
          {
            name: "vite-plugin-alias",
            config: () => ({ resolve: { alias: {} } }),
            transform() {},
          } as never,
        ],
      },
      "production",
    );
    const manager = new PluginManager({ config: resolved, isDev: false, isProd: true });
    manager.addPlugins(resolved.plugins);
    const config = await manager.runHookSerial("config", resolved);
    expect(config.root).toBe("/app");
  });

  it("warns once per plugin that declares transformPage and keeps the plugin", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const resolved = await resolveConfig(
      {
        plugins: [
          health(),
          [{ name: "legacy-page", transformPage: (component: unknown) => component }],
          { name: "ordinary", render: { html: (html: string) => html } },
          { name: "spread", transformPage: undefined },
        ],
      },
      "production",
    );
    expect(userPluginNames(resolved.plugins)).toEqual([
      "farm:health",
      "legacy-page",
      "ordinary",
      "spread",
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain(
      'plugins[1][0] ("legacy-page") declares the deprecated `transformPage`',
    );
    expect(message).toContain("does not call when rendering pages");
    expect(message).toContain("`render.before`");
    expect(message).toContain("`render.html`");
  });

  it("detects a transformPage getter without calling it", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const getter = vi.fn(() => {
      throw new Error("getter ran");
    });
    const plugin = Object.defineProperty({ name: "legacy-getter" }, "transformPage", {
      get: getter,
      enumerable: true,
    });
    const resolved = await resolveConfig({ plugins: [plugin] }, "production");
    expect(userPluginNames(resolved.plugins)).toEqual(["legacy-getter"]);
    expect(getter).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(
        'plugins[0] ("legacy-getter") declares the deprecated `transformPage`',
      ),
    );
  });

  it("does not warn for a Farm.js plugin that uses hooks Vite shares", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const resolved = await resolveConfig(
      {
        plugins: [
          definePlugin({ name: "farm:resolved", configResolved() {} }),
          // Farm.js-only keys win over Vite-only ones.
          { name: "farm:hybrid", setup() {}, transform() {} } as never,
        ],
      },
      "production",
    );
    expect(userPluginNames(resolved.plugins)).toEqual(["farm:resolved", "farm:hybrid"]);
    expect(warn).not.toHaveBeenCalled();
  });
});
