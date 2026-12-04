import { describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../config";
import { usesFarmRendererIslands } from "../renderer-islands";
import {
  readFarmServerComponentsConfig,
  resolveFarmServerComponentsMode,
} from "../server-components-mode";
import { farmConfigUsesServerComponents } from "../server-components-status";
import { logger } from "../utils";

describe("serverComponents mode", () => {
  it("maps true to islands and reads the object form", () => {
    expect(resolveFarmServerComponentsMode(undefined)).toBeUndefined();
    expect(resolveFarmServerComponentsMode(false)).toBeUndefined();
    expect(resolveFarmServerComponentsMode(true)).toBe("islands");
    expect(resolveFarmServerComponentsMode({ mode: "rsc" })).toBe("rsc");
    expect(resolveFarmServerComponentsMode({ mode: "islands" })).toBe("islands");
  });

  it("rejects an unknown mode instead of ignoring it", async () => {
    for (const value of [{ mode: "flight" }, {}, "rsc"]) {
      expect(() => resolveFarmServerComponentsMode(value)).toThrow(
        '`serverComponents` must be true, false, { mode: "rsc" } or { mode: "islands" }.',
      );
    }
    await expect(
      resolveConfig({ serverComponents: { mode: "flight" } as never }, "production"),
    ).rejects.toThrow('{ mode: "islands" }');
    await expect(
      resolveConfig(
        { experimental: { serverComponents: { mode: "flight" } as never } },
        "production",
      ),
    ).rejects.toThrow('{ mode: "islands" }');
  });
});

describe("serverComponents and its deprecated experimental spelling", () => {
  it("reads the top-level key first, then the experimental one", () => {
    expect(readFarmServerComponentsConfig(undefined)).toBeUndefined();
    expect(readFarmServerComponentsConfig({})).toBeUndefined();
    expect(readFarmServerComponentsConfig({ serverComponents: true })).toBe(true);
    expect(readFarmServerComponentsConfig({ experimental: { serverComponents: true } })).toBe(true);
    expect(
      readFarmServerComponentsConfig({
        serverComponents: true,
        experimental: { serverComponents: { mode: "islands" } },
      }),
    ).toBe(true);
  });

  it("refuses different engines on paths that skip resolveConfig", () => {
    // The CLI checks, `createFarmApp`, and the dev server's RSC branch read the raw config.
    for (const config of [
      {
        serverComponents: { mode: "rsc" },
        experimental: { serverComponents: { mode: "islands" } },
      },
      { serverComponents: false, experimental: { serverComponents: { mode: "rsc" } } },
    ]) {
      expect(() => readFarmServerComponentsConfig(config)).toThrow(
        "`serverComponents` and the deprecated `experimental.serverComponents` ask for different " +
          "engines.",
      );
      expect(() => farmConfigUsesServerComponents(config as never)).toThrow("different engines");
    }
  });

  it("resolves the top-level key without a warning, and mirrors it for older readers", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const config = await resolveConfig({ serverComponents: { mode: "rsc" } }, "production");
      expect(config.serverComponents).toEqual({ mode: "rsc" });
      expect(config.experimental.serverComponents).toEqual({ mode: "rsc" });
      expect(warn.mock.calls.flat().join("\n")).not.toContain("serverComponents");

      const off = await resolveConfig({}, "production");
      expect(off.serverComponents).toBe(false);
      expect(off.experimental.serverComponents).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps experimental.serverComponents working, with one deprecation warning", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const first = await resolveConfig(
        { experimental: { serverComponents: { mode: "islands" } } },
        "production",
      );
      expect(first.serverComponents).toEqual({ mode: "islands" });
      expect(first.experimental.isolatedClientHydration).toBe("enabled");
      await resolveConfig({ experimental: { serverComponents: true } }, "production");

      const deprecations = warn.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.includes("experimental.serverComponents"));
      expect(deprecations).toEqual([
        "`experimental.serverComponents` is deprecated. Move the same value to the top-level " +
          "`serverComponents` in farm.config.",
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it("warns from the RSC check too, since the RSC pipeline skips resolveConfig", async () => {
    vi.resetModules();
    const { logger: freshLogger } = await import("../utils");
    const status = await import("../server-components-status");
    const warn = vi.spyOn(freshLogger, "warn").mockImplementation(() => {});
    try {
      await status.resolveFarmRscCheckConfig(
        { experimental: { serverComponents: { mode: "rsc" } } },
        process.cwd(),
        "production",
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("`experimental.serverComponents` is deprecated"),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses the two spellings asking for different engines", async () => {
    await expect(
      resolveConfig(
        {
          serverComponents: { mode: "islands" },
          experimental: { serverComponents: { mode: "rsc" } },
        },
        "production",
      ),
    ).rejects.toThrow(
      "`serverComponents` and the deprecated `experimental.serverComponents` ask for different " +
        "engines. Remove `experimental.serverComponents` and keep `serverComponents`.",
    );
    // The same engine twice, as in an already resolved config, is not a conflict.
    const same = await resolveConfig(
      { serverComponents: true, experimental: { serverComponents: { mode: "islands" } } },
      "production",
    );
    expect(same.serverComponents).toBe(true);
    const again = await resolveConfig(same, "production");
    expect(again.serverComponents).toBe(true);
  });
});

describe("serverComponents islands on another renderer", () => {
  const plain = {
    name: "plain",
    vite: "plain-renderer/vite",
    server: "plain-renderer/server",
    client: "plain-renderer/client",
  };
  const islands = { ...plain, capabilities: { islands: true } };

  it("turns on the renderer's islands, without Farm's engine", async () => {
    for (const serverComponents of [true, { mode: "islands" as const }]) {
      const config = await resolveConfig({ renderer: islands, serverComponents }, "production");
      expect(config.serverComponents).toBe(false);
      expect(config.experimental.serverComponents).toBe(false);
      expect(config.experimental.isolatedClientHydration).toBe("enabled");
      expect(usesFarmRendererIslands(config)).toBe(true);
      // Resolving the resolved config again keeps it.
      expect(usesFarmRendererIslands(await resolveConfig(config, "production"))).toBe(true);
    }
  });

  it("refuses a renderer that doesn't declare capabilities.islands", async () => {
    await expect(
      resolveConfig({ renderer: plain, serverComponents: true }, "production"),
    ).rejects.toThrow(
      '`serverComponents: { mode: "islands" }` needs a renderer that supports ' +
        "islands, and `plain` doesn't declare `capabilities.islands`.",
    );
  });

  it("leaves React, rsc, and an app without pages as they were", async () => {
    const react = await resolveConfig({ serverComponents: { mode: "islands" } }, "production");
    expect(react.serverComponents).toEqual({ mode: "islands" });
    expect(react.experimental.isolatedClientHydration).toBe("enabled");
    expect(usesFarmRendererIslands(react)).toBe(false);

    const rsc = await resolveConfig(
      { renderer: plain, serverComponents: { mode: "rsc" } },
      "production",
    );
    expect(rsc.serverComponents).toEqual({ mode: "rsc" });

    const noPages = await resolveConfig({ renderer: false, serverComponents: true }, "production");
    expect(noPages.serverComponents).toBe(true);
  });
});
