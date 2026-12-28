/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { expectTypeOf } from "vitest";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { Link, type ExternalHref, type LinkProps, type RouteHref } from "../client/link";
import { installFarmLinkPrefetch } from "../client/link-prefetch";
import { setFarmTrailingSlashPreference } from "../trailing-slash";
import { setFarmBasePath } from "../base-path";
import { FarmProvider } from "../provider";

const prefetch = vi.fn().mockResolvedValue(undefined);
const navigate = vi.fn();
const observeForPrefetch = vi.fn();
const unobserveForPrefetch = vi.fn();

function createMockRouter() {
  return {
    prefetch,
    navigate,
    observeForPrefetch,
    unobserveForPrefetch,
  };
}

describe("Link", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    (globalThis as any).window = globalThis;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    (window as any).__FARM_SPA_ROUTER__ = createMockRouter();
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root.unmount();
      });
    }
    container?.remove();
    vi.unstubAllGlobals();
    delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
    delete (window as any).__FARM_SPA_ROUTER__;
    delete (window as any).__FARM_MANIFEST__;
    setFarmTrailingSlashPreference(false);
    setFarmBasePath("/");
  });

  function render(ui: React.ReactElement) {
    root = createRoot(container);
    act(() => {
      root.render(ui);
    });
    return container.querySelector("a");
  }

  describe("prefetch behavior", () => {
    it("skips the current page on render and intent and checks again after navigation", async () => {
      const initial = location.href;
      vi.useFakeTimers();
      try {
        history.replaceState(null, "", "/app/docs#title");
        setFarmBasePath("/app");
        const link = render(createElement(Link, { href: "/docs", prefetch: "render" }))!;
        await Promise.resolve();
        expect(prefetch).not.toHaveBeenCalled();
        act(() => root.render(createElement(Link, { href: "/docs" })));
        link.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        await vi.advanceTimersByTimeAsync(50);
        expect(prefetch).not.toHaveBeenCalled();
        history.replaceState(null, "", "/app/other");
        link.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        vi.advanceTimersByTime(50);
        expect(prefetch).toHaveBeenCalledExactlyOnceWith("/app/docs");
      } finally {
        vi.useRealTimers();
        history.replaceState(null, "", initial);
      }
    });

    it.each([
      { download: true },
      { download: "guide.pdf" },
      { target: "_blank" },
      { target: "report" },
    ])(
      "preserves handlers and skips prefetch for %j until the Link navigates in place",
      (props) => {
        vi.useFakeTimers();
        try {
          const onFocus = vi.fn();
          const link = render(createElement(Link, { href: "/about", ...props, onFocus }))!;
          link.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
          vi.advanceTimersByTime(50);
          expect(onFocus).toHaveBeenCalledOnce();
          expect(observeForPrefetch).not.toHaveBeenCalled();
          expect(prefetch).not.toHaveBeenCalled();

          act(() => root.render(createElement(Link, { href: "/about" })));
          expect(observeForPrefetch).toHaveBeenCalledWith(link);
          act(() =>
            root.render(createElement(Link, { href: "/about", ...props, prefetch: "render" })),
          );
          expect(unobserveForPrefetch).toHaveBeenCalledWith(link);
          expect(prefetch).not.toHaveBeenCalled();
          act(() => root.render(createElement(Link, { href: "/about", prefetch: "render" })));
          expect(prefetch).toHaveBeenCalledWith("/about");
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it("checks for a download added while touch intent is pending", () => {
      vi.useFakeTimers();
      try {
        const link = render(createElement(Link, { href: "/guide", prefetch: "intent" }))!;
        link.dispatchEvent(new Event("touchstart", { bubbles: true }));
        link.setAttribute("download", "");
        vi.advanceTimersByTime(50);
        expect(prefetch).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("prefetch=none does not observe or prefetch on mount", () => {
      const el = render(createElement(Link, { href: "/about", prefetch: "none" }));
      expect(el).toBeTruthy();
      expect(observeForPrefetch).not.toHaveBeenCalled();
      expect(prefetch).not.toHaveBeenCalled();
    });

    it("prefetch=render calls prefetch on mount", () => {
      render(createElement(Link, { href: "/about", prefetch: "render" }));
      expect(prefetch).toHaveBeenCalledWith("/about");
      expect(observeForPrefetch).not.toHaveBeenCalled();
    });

    it("prefetches the resolved href for route patterns with params", () => {
      render(
        createElement(Link<"/products/[id]">, {
          href: "/products/[id]",
          params: { id: "farm shoes" },
          query: { tab: "reviews" },
          hash: "details",
          prefetch: "render",
        }),
      );

      expect(prefetch).toHaveBeenCalledWith("/products/farm%20shoes?tab=reviews#details");
    });

    it("prefetch=viewport calls observeForPrefetch", () => {
      const el = render(createElement(Link, { href: "/about", prefetch: "viewport" }));
      expect(observeForPrefetch).toHaveBeenCalledWith(el);
      expect(prefetch).not.toHaveBeenCalled();
    });

    it("prefetch=intent schedules prefetch on mouseEnter after delay", async () => {
      vi.useFakeTimers();
      const el = render(
        createElement(Link, { href: "/about", prefetch: "intent", prefetchDelay: 50 }),
      ) as HTMLAnchorElement;
      expect(prefetch).not.toHaveBeenCalled();
      act(() => {
        el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      expect(prefetch).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(prefetch).toHaveBeenCalledWith("/about");
      vi.useRealTimers();
    });

    it.each([
      { href: "/other", prefetch: "intent" },
      { href: "/about", prefetch: false },
      { href: "/about", prefetch: "viewport" },
    ] as const)("cancels pending intent when the Link rerenders with %o", (props) => {
      vi.useFakeTimers();
      try {
        const link = render(createElement(Link, { href: "/about", prefetch: "intent" }))!;
        link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        act(() => root.render(createElement(Link, props)));
        vi.advanceTimersByTime(50);
        expect(prefetch).not.toHaveBeenCalled();

        act(() => root.render(createElement(Link, { href: "/other", prefetch: "intent" })));
        link.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        vi.advanceTimersByTime(50);
        expect(prefetch).toHaveBeenCalledExactlyOnceWith("/other");
      } finally {
        vi.useRealTimers();
      }
    });

    it("rechecks the live link even when its React props did not change", () => {
      vi.useFakeTimers();
      try {
        const link = render(createElement(Link, { href: "/about", prefetch: "intent" }))!;
        const touch = () => link.dispatchEvent(new Event("touchstart", { bubbles: true }));
        touch();
        link.setAttribute("href", "/other");
        vi.advanceTimersByTime(50);
        link.setAttribute("href", "/about");
        touch();
        link.setAttribute("data-farm-prefetch", "none");
        vi.advanceTimersByTime(50);
        link.setAttribute("data-farm-prefetch", "intent");
        touch();
        container.remove();
        vi.advanceTimersByTime(50);
        expect(prefetch).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not revive a hydrated link's hover after its root leaves and returns", async () => {
      vi.useFakeTimers();
      const link = render(createElement(Link, { href: "/about", prefetch: "intent" }))!;
      const stop = installFarmLinkPrefetch();
      try {
        link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        container.remove();
        await Promise.resolve();
        document.body.append(container);
        vi.advanceTimersByTime(50);
        expect(prefetch).not.toHaveBeenCalled();

        link.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        vi.advanceTimersByTime(50);
        expect(prefetch).toHaveBeenCalledExactlyOnceWith("/about");
      } finally {
        stop();
        vi.useRealTimers();
      }
    });

    it("prefetch=intent cancels prefetch on mouseLeave before delay", () => {
      vi.useFakeTimers();
      const el = render(
        createElement(Link, { href: "/about", prefetch: "intent", prefetchDelay: 100 }),
      ) as HTMLAnchorElement;
      act(() => {
        el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(50);
        el.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
        vi.advanceTimersByTime(100);
      });
      expect(prefetch).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it("prefetch=intent triggers on touchstart", () => {
      vi.useFakeTimers();
      const el = render(
        createElement(Link, { href: "/blog", prefetch: "intent", prefetchDelay: 10 }),
      ) as HTMLAnchorElement;
      act(() => {
        el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true }));
        vi.advanceTimersByTime(10);
      });
      expect(prefetch).toHaveBeenCalledWith("/blog");
      vi.useRealTimers();
    });

    it("prefetch=intent triggers on focus for keyboard navigation", () => {
      vi.useFakeTimers();
      const el = render(
        createElement(Link, { href: "/docs", prefetch: "intent", prefetchDelay: 10 }),
      ) as HTMLAnchorElement;
      act(() => {
        el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        vi.advanceTimersByTime(10);
      });
      expect(prefetch).toHaveBeenCalledWith("/docs");
      vi.useRealTimers();
    });

    it("allows a later intent to retry after prefetch settles", async () => {
      vi.useFakeTimers();
      prefetch.mockRejectedValueOnce(new Error("temporary prefetch failure"));
      const el = render(
        createElement(Link, { href: "/docs", prefetch: "intent", prefetchDelay: 10 }),
      ) as HTMLAnchorElement;

      act(() => {
        el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(10);
      });
      await act(async () => {});

      act(() => {
        el.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
        el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(10);
      });

      expect(prefetch).toHaveBeenCalledTimes(2);
      expect(prefetch).toHaveBeenLastCalledWith("/docs");
      vi.useRealTimers();
    });

    it("prefetch=intent cancels pending prefetch on blur", () => {
      vi.useFakeTimers();
      const el = render(
        createElement(Link, { href: "/docs", prefetch: "intent", prefetchDelay: 100 }),
      ) as HTMLAnchorElement;
      act(() => {
        el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        vi.advanceTimersByTime(50);
        el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        vi.advanceTimersByTime(100);
      });
      expect(prefetch).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it("prefetch=true enables both intent and viewport", () => {
      const el = render(createElement(Link, { href: "/", prefetch: true }));
      expect(observeForPrefetch).toHaveBeenCalledWith(el);
      expect(prefetch).not.toHaveBeenCalled();
    });

    it.each([
      [undefined, null],
      [true, null],
      ["intent", "intent"],
      ["hover", "intent"],
      ["viewport", "viewport"],
      ["render", "render"],
      ["none", "none"],
      [false, "none"],
    ] as const)(
      "writes prefetch=%s into the HTML as %s, for a page that does not hydrate",
      (prefetch, written) => {
        const html = renderToString(createElement(Link, { href: "/about", prefetch } as LinkProps));
        const anchor = new DOMParser().parseFromString(html, "text/html").querySelector("a")!;
        expect(anchor.getAttribute("data-farm-prefetch")).toBe(written);
        expect(anchor.hasAttribute("data-farm-prefetch-delay")).toBe(false);
      },
    );

    it("writes a prefetchDelay other than 50ms only when intent uses it", () => {
      const read = (props: Partial<LinkProps>) =>
        new DOMParser()
          .parseFromString(
            renderToString(createElement(Link, { href: "/about", ...props } as LinkProps)),
            "text/html",
          )
          .querySelector("a")!
          .getAttribute("data-farm-prefetch-delay");
      expect(read({ prefetchDelay: 200 })).toBe("200");
      expect(read({ prefetch: "intent", prefetchDelay: 0 })).toBe("0");
      expect(read({ prefetch: "intent", prefetchDelay: 50 })).toBeNull();
      expect(read({ prefetch: "viewport", prefetchDelay: 200 })).toBeNull();
    });

    it("does not prefetch external href", () => {
      render(createElement(Link, { href: "https://example.com", prefetch: "render" }));
      expect(prefetch).not.toHaveBeenCalled();
    });
  });

  describe("navigation", () => {
    it("prefixes internal links with the configured app base path", () => {
      setFarmBasePath("/console");
      const el = render(createElement(Link, { href: "/dashboard", prefetch: "render" }));

      expect(el?.getAttribute("href")).toBe("/console/dashboard");
      expect(prefetch).toHaveBeenCalledWith("/console/dashboard");
    });

    it("normalizes and uses an explicit FarmProvider base path", () => {
      const el = render(
        createElement(
          FarmProvider,
          { config: { basePath: "workspace/" } as any },
          createElement(Link, { href: "/settings" }),
        ),
      );

      expect(el?.getAttribute("href")).toBe("/workspace/settings");
    });

    it("does not prefix an already-prefixed FarmProvider link twice", () => {
      const el = render(
        createElement(
          FarmProvider,
          { config: { basePath: "/workspace" } as any },
          createElement(Link, { href: "/workspace/settings" }),
        ),
      );

      expect(el?.getAttribute("href")).toBe("/workspace/settings");
    });

    it("treats a root FarmProvider base path as unprefixed", () => {
      const el = render(
        createElement(
          FarmProvider,
          { config: { basePath: "/" } as any },
          createElement(Link, { href: "/about" }),
        ),
      );

      expect(el?.getAttribute("href")).toBe("/about");
    });

    it("recognizes an already-prefixed base path before a query or hash", () => {
      setFarmBasePath("/console");
      const queryLink = render(createElement(Link, { href: "/console?tab=activity" }));
      expect(queryLink?.getAttribute("href")).toBe("/console?tab=activity");

      act(() => root.unmount());
      const hashLink = render(createElement(Link, { href: "/console#activity" }));
      expect(hashLink?.getAttribute("href")).toBe("/console#activity");
    });

    it("leaves a hash-only href on the current page, under a base path too", () => {
      setFarmBasePath("/console");
      const el = render(createElement(Link, { href: "#bottom" as any }));
      expect(el?.getAttribute("href")).toBe("#bottom");
    });

    it("leaves a search-only href on the current page, under a base path too", () => {
      setFarmBasePath("/console");
      setFarmTrailingSlashPreference(true);
      const hrefOf = (props: object) =>
        render(createElement(Link, props as any))?.getAttribute("href");
      expect(hrefOf({ href: "?tab=settings" })).toBe("?tab=settings");
      expect(hrefOf({ href: "?tab=settings", query: { page: 2 }, hash: "people" })).toBe(
        "?tab=settings&page=2#people",
      );
      // Without its "?", the link would keep the search the page has.
      expect(hrefOf({ href: "?" })).toBe("?");
      expect(hrefOf({ href: "?#people" })).toBe("?#people");
    });

    it("inherits the app trailing-slash preference", () => {
      setFarmTrailingSlashPreference(true);
      const el = render(
        createElement(Link, { href: "/about?tab=team", hash: "people" }),
      ) as HTMLAnchorElement;

      expect(el.getAttribute("href")).toBe("/about/?tab=team#people");
    });

    it("keeps the trailing slash on a localized link", () => {
      // Localizing used to strip it, so every navigation went through the 308 to the slash
      // (a full page load in production).
      setFarmTrailingSlashPreference(true);
      window.__FARM_I18N__ = {
        locale: "fr",
        messages: {},
        locales: ["en", "fr"],
        defaultLocale: "en",
        source: "explicit",
        routing: "prefix-except-default",
        direction: "ltr",
        cookie: { name: "farm_locale", path: "/", maxAge: 3600, sameSite: "lax", secure: false },
      } as any;
      try {
        const about = render(createElement(Link, { href: "/about?tab=1" }));
        expect(about?.getAttribute("href")).toBe("/fr/about/?tab=1");
        act(() => root.unmount());
        const home = render(createElement(Link, { href: "/" }));
        expect(home?.getAttribute("href")).toBe("/fr/");
        act(() => root.unmount());
        const english = render(createElement(Link, { href: "/about", locale: "en" }));
        expect(english?.getAttribute("href")).toBe("/about/");
      } finally {
        delete (window as any).__FARM_I18N__;
      }
    });

    it("lets the link override the app trailing-slash preference", () => {
      setFarmTrailingSlashPreference(true);
      const el = render(
        createElement(Link, { href: "/about", trailingSlash: false }),
      ) as HTMLAnchorElement;

      expect(el.getAttribute("href")).toBe("/about");
    });

    it("honors a root link's slash override when the default locale has no prefix", () => {
      setFarmBasePath("/console");
      setFarmTrailingSlashPreference(true);
      window.__FARM_I18N__ = {
        locale: "en",
        defaultLocale: "en",
        locales: ["en", "fr"],
        routing: "prefix-except-default",
        basePath: "/console",
        trailingSlash: true,
        source: "default",
        messages: {},
        direction: "ltr",
        cookie: { name: "farm_locale", path: "/", maxAge: 3600, sameSite: "lax", secure: false },
      };
      try {
        const el = render(createElement(Link, { href: "/?tab=home#top", trailingSlash: false }));
        expect(el?.getAttribute("href")).toBe("/console?tab=home#top");
      } finally {
        delete window.__FARM_I18N__;
      }
    });

    it.each([
      [true, "/console/?tab=home#top"],
      [false, "/console?tab=home#top"],
    ] as const)(
      "honors trailingSlash=%s on a link to the base path root",
      (trailingSlash, href) => {
        setFarmBasePath("/console");
        setFarmTrailingSlashPreference(!trailingSlash);

        const el = render(createElement(Link, { href: "/?tab=home#top", trailingSlash }));
        expect(el?.getAttribute("href")).toBe(href);
      },
    );

    it("internal click prevents default and calls router.navigate", () => {
      const el = render(createElement(Link, { href: "/dashboard" })) as HTMLAnchorElement;
      const e = new MouseEvent("click", { bubbles: true, button: 0, cancelable: true });
      act(() => {
        el.dispatchEvent(e);
      });
      expect(e.defaultPrevented).toBe(true);
      expect(navigate).toHaveBeenCalledWith("/dashboard", {
        replace: false,
        scroll: true,
        viewTransition: false,
      });
    });

    it("leaves a _self click to the hydrated RSC document listener", () => {
      delete (window as any).__FARM_SPA_ROUTER__;
      vi.stubGlobal("__FARM_RSC_HYDRATED", true);
      const el = render(createElement(Link, { href: "/about", target: "_self" }))!;
      const before = window.location.href;
      vi.stubGlobal("location", { href: before });
      let alreadyPrevented: boolean | undefined;
      document.addEventListener(
        "click",
        (event) => {
          alreadyPrevented = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );

      el.click();

      expect(alreadyPrevented).toBe(false);
      expect(window.location.href).toBe(before);
    });

    it("leaves internal download links to the browser", () => {
      const el = render(
        createElement(Link, { href: "/reports/latest.csv", download: "report.csv" }),
      ) as HTMLAnchorElement;
      const event = new MouseEvent("click", {
        bubbles: true,
        button: 0,
        cancelable: true,
      });
      let farmPreventedDefault: boolean | undefined;
      container.addEventListener(
        "click",
        (nativeEvent) => {
          farmPreventedDefault = nativeEvent.defaultPrevented;
          nativeEvent.preventDefault();
        },
        { once: true },
      );

      act(() => {
        el.dispatchEvent(event);
      });

      expect(el.getAttribute("download")).toBe("report.csv");
      expect(farmPreventedDefault).toBe(false);
      expect(navigate).not.toHaveBeenCalled();
    });

    it("replace and scroll false passed to navigate", () => {
      const el = render(
        createElement(Link, { href: "/settings", replace: true, scroll: false }),
      ) as HTMLAnchorElement;
      act(() => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, cancelable: true }));
      });
      expect(navigate).toHaveBeenCalledWith("/settings", {
        replace: true,
        scroll: false,
        viewTransition: false,
      });
    });

    it("passes viewTransition to navigate", () => {
      const el = render(
        createElement(Link, { href: "/gallery", viewTransition: true }),
      ) as HTMLAnchorElement;
      act(() => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, cancelable: true }));
      });
      expect(navigate).toHaveBeenCalledWith("/gallery", {
        replace: false,
        scroll: true,
        viewTransition: true,
      });
      expect(el.getAttribute("data-view-transition")).toBe("true");
      expect(el.hasAttribute("data-farm-link")).toBe(true);
    });

    it("renders and navigates with resolved route params, query, and hash", () => {
      const el = render(
        createElement(Link<"/products/[id]">, {
          href: "/products/[id]?from=list",
          params: { id: 123 },
          query: { tab: "info" },
          hash: "reviews",
        }),
      ) as HTMLAnchorElement;

      expect(el.getAttribute("href")).toBe("/products/123?from=list&tab=info#reviews");

      act(() => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, cancelable: true }));
      });

      expect(navigate).toHaveBeenCalledWith("/products/123?from=list&tab=info#reviews", {
        replace: false,
        scroll: true,
        viewTransition: false,
      });
    });

    it("preserves target route search params from the current URL", () => {
      window.history.replaceState(null, "", "/products?locale=am&tab=info");
      (window as any).__FARM_MANIFEST__ = {
        routes: {
          "/products/[id]": {
            pattern: "/products/[id]",
            search: { preserve: ["locale"] },
            segments: [
              { segment: "products", isDynamic: false },
              { segment: "id", isDynamic: true },
            ],
          },
        },
      };

      const el = render(
        createElement(Link<"/products/[id]">, {
          href: "/products/[id]",
          params: { id: 123 },
          query: { tab: "reviews" },
        }),
      ) as HTMLAnchorElement;

      expect(el.getAttribute("href")).toBe("/products/123?tab=reviews&locale=am");
    });

    it("does not overwrite search params already provided by the link", () => {
      window.history.replaceState(null, "", "/products?locale=am");
      (window as any).__FARM_MANIFEST__ = {
        routes: {
          "/products/[id]": {
            pattern: "/products/[id]",
            search: { preserve: ["locale"] },
            segments: [
              { segment: "products", isDynamic: false },
              { segment: "id", isDynamic: true },
            ],
          },
        },
      };

      const el = render(
        createElement(Link<"/products/[id]">, {
          href: "/products/[id]?locale=en",
          params: { id: 123 },
        }),
      ) as HTMLAnchorElement;

      expect(el.getAttribute("href")).toBe("/products/123?locale=en");
    });

    it("preserves the current route's search params in a search-only href", () => {
      setFarmBasePath("/console");
      window.history.replaceState(null, "", "/console/products/123?locale=am&tab=info");
      (window as any).__FARM_MANIFEST__ = {
        routes: {
          "/products/[id]": {
            pattern: "/products/[id]",
            search: { preserve: ["locale"] },
            segments: [
              { segment: "products", isDynamic: false },
              { segment: "id", isDynamic: true },
            ],
          },
        },
      };

      const el = render(createElement(Link, { href: "?tab=reviews#top" as any }));

      expect(el?.getAttribute("href")).toBe("?tab=reviews&locale=am#top");
    });

    it("external href has correct attribute and is not intercepted", () => {
      const onClick = vi.fn((event: React.MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
      });
      const el = render(
        createElement(Link, { href: "https://example.com", onClick }),
      ) as HTMLAnchorElement;
      expect(el.getAttribute("href")).toBe("https://example.com");
      const clickEvent = new MouseEvent("click", { bubbles: true, button: 0, cancelable: true });
      act(() => {
        el.dispatchEvent(clickEvent);
      });
      expect(onClick).toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    });

    it.each(["javascript:alert(1)", "JavaScript:alert(document.domain)"])(
      "renders %j without an href and refuses to follow it",
      (href) => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const onClick = vi.fn();
        const before = window.location.href;
        const el = render(
          createElement(Link, { href: href as "https://x", prefetch: "render", onClick }),
        ) as HTMLAnchorElement;

        expect(el.hasAttribute("href")).toBe(false);
        expect(el.outerHTML).not.toMatch(/javascript:/i);
        expect(renderToString(createElement(Link, { href: href as "https://x" }))).not.toMatch(
          /javascript:/i,
        );
        const clickEvent = new MouseEvent("click", { bubbles: true, button: 0, cancelable: true });
        act(() => {
          el.dispatchEvent(clickEvent);
        });
        expect(onClick).toHaveBeenCalled();
        expect(clickEvent.defaultPrevented).toBe(true);
        expect(navigate).not.toHaveBeenCalled();
        expect(prefetch).not.toHaveBeenCalled();
        expect(window.location.href).toBe(before);
        expect(error).toHaveBeenCalledWith(
          "[Farm.js] Blocked navigation to a javascript: URL as a security precaution.",
        );
        error.mockRestore();
      },
    );

    it("preserves mailto hrefs without prefetching them", () => {
      const el = render(
        createElement(Link, {
          href: "mailto:team@example.com?subject=Farm",
          prefetch: "render",
        }),
      ) as HTMLAnchorElement;

      expect(el.getAttribute("href")).toBe("mailto:team@example.com?subject=Farm");
      expect(prefetch).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    });

    it("leaves native URI schemes to the browser", () => {
      const el = render(
        createElement(Link, { href: "tel:+15551234567", prefetch: "render" }),
      ) as HTMLAnchorElement;
      const event = new MouseEvent("click", { bubbles: true, button: 0, cancelable: true });
      let farmPreventedDefault: boolean | undefined;
      container.addEventListener(
        "click",
        (nativeEvent) => {
          farmPreventedDefault = nativeEvent.defaultPrevented;
          nativeEvent.preventDefault();
        },
        { once: true },
      );

      act(() => {
        el.dispatchEvent(event);
      });

      expect(el.getAttribute("href")).toBe("tel:+15551234567");
      expect(farmPreventedDefault).toBe(false);
      expect(prefetch).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    });

    it("leaves custom URI schemes to the browser", () => {
      const el = render(
        createElement(Link, { href: "customapp:open/settings", prefetch: "render" }),
      ) as HTMLAnchorElement;
      const event = new MouseEvent("click", { bubbles: true, button: 0, cancelable: true });
      let farmPreventedDefault: boolean | undefined;
      container.addEventListener(
        "click",
        (nativeEvent) => {
          farmPreventedDefault = nativeEvent.defaultPrevented;
          nativeEvent.preventDefault();
        },
        { once: true },
      );

      act(() => {
        el.dispatchEvent(event);
      });

      expect(el.getAttribute("href")).toBe("customapp:open/settings");
      expect(farmPreventedDefault).toBe(false);
      expect(prefetch).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  describe("typed href", () => {
    it("renders with href and supports generic route type", () => {
      type AppRoutes = "/" | "/about" | "/blog/[slug]";
      const el = render(createElement(Link<AppRoutes>, { href: "/about" }));
      expect(el?.getAttribute("href")).toBe("/about");
    });

    it("accepts route patterns with inferred params", () => {
      type AppRoutes = "/" | "/products/[id]" | "/docs/[[...slug]]";

      expectTypeOf<LinkProps<"/products/[id]">["params"]>().toEqualTypeOf<
        { id: string | number | boolean | readonly (string | number | boolean)[] } | undefined
      >();

      expectTypeOf<LinkProps<"/docs/[[...slug]]">["params"]>().toEqualTypeOf<
        | {
            slug?: string | number | boolean | readonly (string | number | boolean)[] | null;
          }
        | undefined
      >();

      render(
        createElement(Link<AppRoutes>, {
          href: "/products/[id]",
          params: { id: "sku-123" },
        }),
      );
    });

    it("accepts route hrefs with query strings and hashes", () => {
      type AppRoutes = "/" | "/docs/query" | `/users/${string}`;

      expectTypeOf<LinkProps<AppRoutes>["href"]>().toEqualTypeOf<
        | "/"
        | `/?${string}`
        | `/#${string}`
        | `/?${string}#${string}`
        | "/docs/query"
        | `/docs/query?${string}`
        | `/docs/query#${string}`
        | `/docs/query?${string}#${string}`
        | `/users/${string}`
        | `/users/${string}?${string}`
        | `/users/${string}#${string}`
        | `/users/${string}?${string}#${string}`
        | `//${string}`
        | ExternalHref
      >();

      expectTypeOf<"/search?q=a:b">().not.toMatchTypeOf<ExternalHref>();
      expectTypeOf<"/users/:id">().not.toMatchTypeOf<ExternalHref>();
      expectTypeOf<"/about#sec:1">().not.toMatchTypeOf<ExternalHref>();
      expectTypeOf<"tel:+15551234567">().toMatchTypeOf<ExternalHref>();
      expectTypeOf<"vscode://file/app.ts">().toMatchTypeOf<ExternalHref>();
      expectTypeOf<"customapp:open/settings">().toMatchTypeOf<
        ExternalHref<"customapp:open/settings">
      >();
      expectTypeOf<"1custom:value">().not.toMatchTypeOf<ExternalHref<"1custom:value">>();
      expectTypeOf<"custom app:value">().not.toMatchTypeOf<ExternalHref<"custom app:value">>();
      expectTypeOf<"not a scheme:value">().not.toMatchTypeOf<ExternalHref>();

      const customSchemeProps = {
        href: "customapp:open/settings",
      } satisfies LinkProps<"/about", "customapp:open/settings">;
      expect(customSchemeProps.href).toBe("customapp:open/settings");
    });

    it("accepts a union variable of routes whose params are already resolved", () => {
      type AppRoutes = "/" | "/about" | `/users/${string}`;
      const href: RouteHref<AppRoutes> = Math.random() > 0.5 ? "/about" : "/users/42";

      const el = render(createElement(Link<AppRoutes>, { href }));
      expect(el?.getAttribute("href")).toBe(href);
    });
  });
});
