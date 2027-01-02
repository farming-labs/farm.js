import { act, createElement } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pluginHook } from "./plugin-hook";
import { resolveConfig } from "../config";
import { createRendererTheme } from "../renderer-client";
import { _getRequestCookieReadCount, _runWithCurrentRequest } from "../server/request";
import { getTheme as getClientTheme, setTheme, useTheme } from "../theme/client";
import { resolveFarmThemeConfig } from "../theme/config";
import { _hydrateFarmTheme, readFarmDocumentTheme } from "../theme/navigation";
import { _setDefaultFarmThemeConfig, getTheme } from "../theme/server";
import {
  applyFarmThemeDocument,
  createFarmThemeBootstrapScript,
  createFarmThemeDocumentParts,
} from "../theme/server-runtime";
import { createFarmThemeCssPlugin } from "../theme/vite";

describe("FARMJS theme configuration", () => {
  it("is opt-in and resolves stable defaults", () => {
    expect(resolveFarmThemeConfig(undefined, "/shop/")).toEqual({
      enabled: false,
      default: "system",
      storageKey: "farm-theme",
      cookiePath: "/shop",
    });
    expect(resolveFarmThemeConfig({ default: "dark", storageKey: "acme-theme" })).toEqual({
      enabled: true,
      default: "dark",
      storageKey: "acme-theme",
      cookiePath: "/",
    });
  });

  it("is resolved through defineConfig with the application base path", async () => {
    const config = await resolveConfig(
      {
        basePath: "/console",
        theme: { default: "dark", storageKey: "console-theme" },
      },
      "production",
    );

    expect(config.theme).toEqual({
      enabled: true,
      default: "dark",
      storageKey: "console-theme",
      cookiePath: "/console",
    });
  });

  it("resolves a config that only says enabled, as configs written in JavaScript can", async () => {
    const config = await resolveConfig(
      { basePath: "/console", theme: { enabled: true, default: "dark" } as any },
      "production",
    );
    expect(config.theme).toEqual({
      enabled: true,
      default: "dark",
      storageKey: "farm-theme",
      cookiePath: "/console",
    });
    expect(resolveFarmThemeConfig({ enabled: false } as any, "/shop/")).toEqual({
      enabled: false,
      default: "system",
      storageKey: "farm-theme",
      cookiePath: "/shop",
    });
  });

  it("rejects storage keys that cannot be safely used as cookies", () => {
    expect(() => resolveFarmThemeConfig({ storageKey: "theme; Secure" })).toThrow(
      "theme.storageKey",
    );
    expect(() => resolveFarmThemeConfig({ default: "sepia" as any })).toThrow("theme.default");
  });

  it("reads the visitor preference from the request cookie", async () => {
    _setDefaultFarmThemeConfig({ default: "system", storageKey: "site-theme" });
    const request = new Request("https://farmjs.dev/dashboard", {
      headers: { cookie: "session=one; site-theme=dark" },
    });

    await expect(_runWithCurrentRequest(request, () => getTheme())).resolves.toBe("dark");
    // The rendered theme follows the cookie, so a PPR shell keeps to visitors without one.
    expect(_getRequestCookieReadCount(request)).toBe(1);
  });

  it("reads no cookie while the theme is off", async () => {
    _setDefaultFarmThemeConfig(false);
    const request = new Request("https://farmjs.dev/dashboard", {
      headers: { cookie: "site-theme=dark" },
    });

    await _runWithCurrentRequest(request, () => getTheme());
    expect(_getRequestCookieReadCount(request)).toBe(0);
  });

  it("falls back to the configured default when no request context exists", () => {
    // Runtimes with partial AsyncLocalStorage support can lose the request
    // store mid-render; the theme read must degrade instead of throwing.
    _setDefaultFarmThemeConfig({ default: "dark", storageKey: "site-theme" });

    expect(getTheme()).toBe("dark");
  });

  it("shares the request snapshot across isolated dev SSR module graphs", async () => {
    _setDefaultFarmThemeConfig({ default: "dark", storageKey: "site-theme" });
    const request = new Request("https://farmjs.dev/dashboard", {
      headers: { cookie: "site-theme=light" },
    });

    vi.resetModules();
    const isolatedBridge = await import("../theme/bridge");
    const snapshot = await _runWithCurrentRequest(request, () =>
      isolatedBridge.getFarmThemeServerSnapshot(),
    );

    expect(snapshot).toEqual({ theme: "light", resolvedTheme: "light", mounted: false });
  });

  // The Solid, Vue and Svelte bindings read this store. On the server it always said "light".
  it("gives other renderers the request's theme on the server", async () => {
    _setDefaultFarmThemeConfig({ default: "light", storageKey: "site-theme" });
    const request = new Request("https://farmjs.dev/dashboard", {
      headers: { cookie: "site-theme=dark" },
    });
    vi.stubGlobal("window", undefined);
    try {
      const snapshot = await _runWithCurrentRequest(request, () =>
        createRendererTheme().getSnapshot(),
      );
      expect(snapshot).toEqual({ theme: "dark", resolvedTheme: "dark", mounted: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("FARMJS theme document runtime", () => {
  it("injects a pre-paint script, color scheme, and initial selector once", () => {
    const config = resolveFarmThemeConfig({ default: "dark" });
    const parts = createFarmThemeDocumentParts(config);
    const source = '<!DOCTYPE html><html lang="en"><head></head><body>Farm</body></html>';
    const themed = applyFarmThemeDocument(source, config);

    expect(parts.attributes).toBe(' data-theme="dark"');
    expect(themed).toContain('<html lang="en" data-theme="dark">');
    expect(themed).toContain('id="farm-theme-style"');
    expect(themed).toContain('id="farm-theme-script"');
    expect(createFarmThemeBootstrapScript(config)).not.toContain("__name");
    expect(applyFarmThemeDocument(themed, config).match(/id="farm-theme-script"/g)).toHaveLength(1);
  });

  it("adds a selector-driven Tailwind dark variant without replacing a custom one", async () => {
    const plugin = createFarmThemeCssPlugin({ default: "system" });
    const transform = pluginHook<[string, string], { code: string }>(plugin, "transform");
    const generated = (await transform('@import "tailwindcss";\n', "/app/globals.css"))!;
    const custom = '@import "tailwindcss";\n@custom-variant dark (&:where(.night *));\n';

    expect(generated.code).toContain('[data-theme="dark"]');
    expect(await transform(custom, "/app/globals.css")).toBeNull();
  });
});

describe("FARMJS client theme API", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | undefined;
  let systemDark = false;
  let systemListener: (() => void) | undefined;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    document.documentElement.removeAttribute("data-theme");
    document.cookie = "farm-theme=; Path=/; Max-Age=0";
    localStorage.clear();
    delete window.__FARM_THEME__;
    systemDark = false;
    systemListener = undefined;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        get matches() {
          return systemDark;
        },
        media: "(prefers-color-scheme: dark)",
        onchange: null,
        addEventListener: (_event: string, listener: () => void) => {
          systemListener = listener;
        },
        removeEventListener: () => {},
        addListener: (listener: () => void) => {
          systemListener = listener;
        },
        removeListener: () => {},
        dispatchEvent: () => true,
      }),
    });
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    container.remove();
    root = undefined;
    delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  });

  it("persists changes and follows system color-scheme updates", () => {
    window.eval(createFarmThemeBootstrapScript(resolveFarmThemeConfig({ default: "dark" })));

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(getClientTheme()).toMatchObject({ theme: "dark", resolvedTheme: "dark" });

    setTheme("system");
    expect(document.cookie).toContain("farm-theme=system");
    expect(document.documentElement.dataset.theme).toBe("light");

    systemDark = true;
    systemListener?.();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(getClientTheme()).toMatchObject({ theme: "system", resolvedTheme: "dark" });
  });

  it("drops the pages fetched with the old preference once the new one is saved", () => {
    window.eval(createFarmThemeBootstrapScript(resolveFarmThemeConfig({ default: "light" })));
    const saved: string[] = [];
    vi.stubGlobal("__FARM_SPA_ROUTER__", { clearCache: () => saved.push(document.cookie) });
    try {
      setTheme("dark");
      expect(saved).toEqual([expect.stringContaining("farm-theme=dark")]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps hydration aligned with the server while applying a stored preference", () => {
    document.cookie = "farm-theme=light; Path=/";
    const config = resolveFarmThemeConfig({ default: "dark" });

    window.eval(createFarmThemeBootstrapScript(config, "dark"));

    expect(window.__FARM_THEME__?.serverSnapshot).toEqual({
      theme: "dark",
      resolvedTheme: "dark",
      mounted: false,
    });
    expect(window.__FARM_THEME__?.snapshot).toEqual({
      theme: "light",
      resolvedTheme: "light",
      mounted: true,
    });
  });

  it("hydrates a page navigation fetched with the theme its HTML was rendered with", async () => {
    window.eval(createFarmThemeBootstrapScript(resolveFarmThemeConfig({ default: "light" })));
    const seen: string[] = [];
    const errors: unknown[] = [];
    function ThemeStatus() {
      const { theme } = useTheme();
      seen.push(theme);
      return createElement("output", null, theme);
    }
    const navigate = async (cookie: string) => {
      const next = new DOMParser().parseFromString(
        applyFarmThemeDocument(
          `<html><head></head><body><output>${cookie}</output></body></html>`,
          { default: "light" },
          "/",
          cookie as "dark",
        ),
        "text/html",
      );
      act(() => root?.unmount());
      container.replaceChildren(...next.body.childNodes);
      _hydrateFarmTheme(readFarmDocumentTheme(next));
      await act(async () => {
        root = hydrateRoot(container, createElement(ThemeStatus), {
          onRecoverableError: (error) => errors.push(error),
        });
      });
    };

    setTheme("dark");
    await navigate("dark");
    expect(container.textContent).toBe("dark");
    // A page prerendered or fetched before the change shows the older theme until it hydrates.
    await navigate("light");
    expect(container.textContent).toBe("dark");
    await navigate("system");
    expect(container.textContent).toBe("dark");
    // Each hydrates with its own HTML's theme, then renders the visitor's.
    expect(seen).toEqual(["dark", "dark", "light", "dark", "system", "dark"]);
    expect(errors).toEqual([]);

    // A document without a theme changes nothing.
    const snapshot = window.__FARM_THEME__?.serverSnapshot;
    _hydrateFarmTheme(readFarmDocumentTheme(document.implementation.createHTMLDocument()));
    expect(window.__FARM_THEME__?.serverSnapshot).toBe(snapshot);
    delete window.__FARM_THEME__;
    expect(() => _hydrateFarmTheme("dark")).not.toThrow();
  });

  it("notifies useTheme subscribers without changing control width or markup", () => {
    window.eval(createFarmThemeBootstrapScript(resolveFarmThemeConfig({ default: "dark" })));

    function ThemeStatus() {
      const theme = useTheme();
      return createElement("output", null, `${theme.theme}:${theme.resolvedTheme}`);
    }

    act(() => {
      root = createRoot(container);
      root.render(createElement(ThemeStatus));
    });
    expect(container.textContent).toBe("dark:dark");

    act(() => setTheme("light"));
    expect(container.textContent).toBe("light:light");
  });
});
