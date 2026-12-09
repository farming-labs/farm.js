// @vitest-environment node
import { getFarmIslandValueHeaders } from "../client/island-value-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FARM_HISTORY_CHANGE_EVENT } from "../client/history-sync";
import {
  createFarmDeploymentMismatchError,
  createFarmDeploymentRequestHeaders,
  isFarmDeploymentMismatchResponse,
} from "../deployment";
import { createFarmRouter } from "../router";
import {
  generateClientPageDirectorySource,
  generateConfiguredResponseHeadersRuntimeSource,
  generateRedirectInterpolationSource,
  generateRuntimePathMatcherSource,
  generateUniversalRouterStateRuntime,
  generateUniversalRouterStateProperties,
} from "../nitro/universal-build";
import {
  collectFarmRouteConditionCacheKeys,
  compileFarmRouteConditions,
  matchesFarmRouteConditions,
  type FarmRouteCondition,
} from "../plugins/route-conditions";
import { varyFarmNitroCacheRules } from "../nitro/cache-vary";
import {
  compileConfigRoutePattern,
  interpolateConfigRouteDestination,
  resolveConfigRoutePathname,
} from "../plugins/route-pattern";
import { resolveFarmI18nConfig } from "../i18n/config";

// The history key helpers the router properties call, taken from the generated runtime.
const HISTORY_KEY_HELPER_NAMES = [
  "readHistoryKey",
  "createHistoryKey",
  "historyScrollKey",
  "FARM_HISTORY_KEY",
];
function readHistoryKeyHelpers(): unknown[] {
  return new Function(
    `${generateUniversalRouterStateRuntime()}; return [${HISTORY_KEY_HELPER_NAMES.join(", ")}];`,
  )();
}

describe("generateConfiguredResponseHeadersRuntimeSource", () => {
  it("preserves handler and configured Set-Cookie fields separately", () => {
    const source = generateConfiguredResponseHeadersRuntimeSource();
    const applyConfiguredResponseHeaders = new Function(
      "configuredHeaderRoutes",
      "appendFarmLinkHeader",
      `${generateRuntimePathMatcherSource()}\n${source}; return applyConfiguredResponseHeaders;`,
    )(
      [
        {
          source: "/account",
          headers: [
            { key: "Set-Cookie", value: "theme=dark; Path=/" },
            { key: "set-cookie", value: "locale=en; Path=/" },
          ],
        },
      ],
      (headers: Headers, value: string) => headers.append("Link", value),
    ) as (response: Response, pathname: string) => Response;
    const handlerHeaders = new Headers();
    handlerHeaders.append("Set-Cookie", "session=abc; Path=/; HttpOnly");

    const response = applyConfiguredResponseHeaders(
      new Response("ok", { headers: handlerHeaders }),
      "/account",
    );

    expect(response.headers.getSetCookie()).toEqual([
      "session=abc; Path=/; HttpOnly",
      "theme=dark; Path=/",
      "locale=en; Path=/",
    ]);
  });

  it("does not duplicate an existing configured cookie", () => {
    const source = generateConfiguredResponseHeadersRuntimeSource();
    const applyConfiguredResponseHeaders = new Function(
      "configuredHeaderRoutes",
      "appendFarmLinkHeader",
      `${generateRuntimePathMatcherSource()}\n${source}; return applyConfiguredResponseHeaders;`,
    )(
      [
        {
          source: "/account",
          headers: [{ key: "Set-Cookie", value: "theme=dark; Path=/" }],
        },
      ],
      (headers: Headers, value: string) => headers.append("Link", value),
    ) as (response: Response, pathname: string) => Response;

    const response = applyConfiguredResponseHeaders(
      new Response("ok", { headers: { "Set-Cookie": "theme=dark; Path=/" } }),
      "/account",
    );

    expect(response.headers.getSetCookie()).toEqual(["theme=dark; Path=/"]);
  });
});

describe("configured response headers locale-prefix parity (production fetch entry)", () => {
  // The production fetch entry must strip the locale/base prefix before matching
  // configured header routes, mirroring the dev reference implementation in
  // plugins/headers.ts (resolveConfigRoutePathname) and the documented contract
  // that "/fr/legacy" matches a "/legacy" rule "in development and production
  // equally". Before the fix, the production call site passed the raw,
  // locale-prefixed pathname to applyConfiguredResponseHeaders, so route-scoped
  // (non-catch-all) header rules silently failed for non-default-locale
  // requests in production. This is the configured-headers counterpart of the
  // redirect/rewrite interpolation parity test below.
  const matcherSource = generateRuntimePathMatcherSource();
  const headersSource = generateConfiguredResponseHeadersRuntimeSource();
  const prod = new Function(
    "configuredHeaderRoutes",
    "appendFarmLinkHeader",
    `${matcherSource}\n${headersSource}\nreturn { matchRuntimePathPattern, applyConfiguredResponseHeaders };`,
  ) as (
    configuredHeaderRoutes: Array<{
      source: string;
      headers: Array<{ key: string; value: string }>;
    }>,
    appendFarmLinkHeader: (headers: Headers, value: string) => void,
  ) => {
    matchRuntimePathPattern: (pattern: string, pathname: string) => Record<string, string> | null;
    applyConfiguredResponseHeaders: (response: Response, pathname: string) => Response;
  };

  function appendFarmLinkHeader(headers: Headers, value: string): void {
    const existing = headers.get("Link");
    if (existing) {
      if (!existing.includes(value)) headers.set("Link", `${existing}, ${value}`);
    } else {
      headers.set("Link", value);
    }
  }

  const i18n = resolveFarmI18nConfig(
    {
      locales: ["en", "fr"],
      defaultLocale: "en",
      routing: "prefix-except-default",
    },
    { root: "/tmp/farm-config-headers-parity", mode: "development" },
  );

  function runProduction(
    routes: Array<{ source: string; headers: Array<{ key: string; value: string }> }>,
    requestPathname: string,
  ): Response {
    // Mirror the production fetch entry: only the call site strips the
    // locale/base prefix before matching. applyConfiguredResponseHeaders itself
    // is prefix-unaware, so the strip must happen at the call site, exactly as
    // the sibling redirects/rewrites path uses getFarmRoutePathname.
    const routePathname = resolveConfigRoutePathname(requestPathname, i18n).pathname;
    const runtime = prod(routes, appendFarmLinkHeader);
    return runtime.applyConfiguredResponseHeaders(new Response("ok"), routePathname);
  }

  function runDevelopment(
    routes: Array<{ source: string; headers: Array<{ key: string; value: string }> }>,
    requestPathname: string,
  ): Record<string, string> {
    // Mirrors plugins/headers.ts: strip the locale, then match each route's
    // compiled regex against the unprefixed pathname.
    const routePathname = resolveConfigRoutePathname(requestPathname, i18n).pathname;
    const applied: Record<string, string> = {};
    for (const route of routes) {
      const compiled = compileConfigRoutePattern(route.source);
      if (!compiled.regex.test(routePathname)) continue;
      for (const header of route.headers) {
        applied[header.key.toLowerCase()] = header.value;
      }
    }
    return applied;
  }

  const cases: Array<{
    source: string;
    headerKey: string;
    headerValue: string;
    requestPathname: string;
    expectedApplied: boolean;
    // Whether the raw, locale-prefixed pathname still matches the source
    // without stripping (true only for root catch-alls that consume the
    // locale segment, or for unprefixed default-locale requests).
    rawMatches: boolean;
  }> = [
    {
      source: "/dashboard",
      headerKey: "content-security-policy",
      headerValue: "default-src 'self'",
      requestPathname: "/fr/dashboard",
      expectedApplied: true,
      rawMatches: false,
    },
    {
      source: "/api/billing/:id",
      headerKey: "x-billing",
      headerValue: "restricted",
      requestPathname: "/fr/api/billing/42",
      expectedApplied: true,
      rawMatches: false,
    },
    {
      source: "/docs/:path*",
      headerKey: "x-docs",
      headerValue: "yes",
      requestPathname: "/fr/docs/start",
      expectedApplied: true,
      rawMatches: false,
    },
    {
      source: "/dashboard",
      headerKey: "x-default-locale",
      headerValue: "still-unprefixed",
      requestPathname: "/dashboard",
      expectedApplied: true,
      rawMatches: true,
    },
    // A root catch-all source still matches a locale-prefixed pathname even
    // without stripping (the catch-all consumes the locale segment), so it
    // must keep working after the fix — guards against regressing
    // globally-scoped headers.
    {
      source: "/:path*",
      headerKey: "x-global",
      headerValue: "global",
      requestPathname: "/fr/anything",
      expectedApplied: true,
      rawMatches: true,
    },
    // A route-specific source must NOT match a locale-prefixed path for an
    // unrelated route, confirming matching stays scoped after the strip.
    {
      source: "/dashboard",
      headerKey: "x-no-match",
      headerValue: "no",
      requestPathname: "/fr/profile",
      expectedApplied: false,
      rawMatches: false,
    },
  ];

  for (const {
    source,
    headerKey,
    headerValue,
    requestPathname,
    expectedApplied,
    rawMatches,
  } of cases) {
    const label = expectedApplied ? "applies" : "does not apply";
    it(`production ${label} ${headerKey} for ${source} against ${requestPathname} in parity with dev`, () => {
      const routes = [{ source, headers: [{ key: headerKey, value: headerValue }] }];
      const runtime = prod(routes, appendFarmLinkHeader);

      // Pre-fix behavior: feeding the RAW locale-prefixed pathname to the
      // production matcher reproduces the bug for route-specific sources
      // (rawMatches === false) while catch-alls/unprefixed requests already
      // matched (rawMatches === true).
      const broken = runtime.applyConfiguredResponseHeaders(new Response("ok"), requestPathname);
      expect(broken.headers.get(headerKey)).toBe(rawMatches ? headerValue : null);

      // Fixed behavior: the production call site strips the locale/base prefix
      // before matching, so the configured header is applied iff the route
      // actually matches the locale-stripped pathname.
      const response = runProduction(routes, requestPathname);
      expect(response.headers.get(headerKey)).toBe(expectedApplied ? headerValue : null);

      // Production must match the development reference's decision exactly.
      const devValue = runDevelopment(routes, requestPathname)[headerKey] ?? null;
      expect(devValue).toBe(expectedApplied ? headerValue : null);
      expect(response.headers.get(headerKey)).toBe(devValue);
    });
  }

  it("matches the exact dev fixture: /fr/docs/start against /docs/:path* sets x-docs", () => {
    // Direct mirror of the dev test pinned in config-route-plugins.test.ts
    // ("matches locale-prefixed config routes and localizes their destinations"),
    // but exercised against the production-emitted applyConfiguredResponseHeaders.
    const routes = [{ source: "/docs/:path*", headers: [{ key: "x-docs", value: "yes" }] }];
    const response = runProduction(routes, "/fr/docs/start");
    expect(response.headers.get("x-docs")).toBe("yes");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("generateUniversalRouterStateProperties", () => {
  // Shared by both production runtime variants (node and edge templates).
  const runtime = generateUniversalRouterStateProperties();

  it("announces page-state writes on the dedicated history channel", () => {
    // The runtime's own popstate listener performs a full navigation, so a
    // synthetic popstate here reintroduces #420 in production builds (#424).
    expect(runtime).not.toContain("new PopStateEvent");
    expect(runtime).toContain(`new CustomEvent("${FARM_HISTORY_CHANGE_EVENT}"`);
    expect(runtime).toContain('state, url, "page-state"');
  });

  it("announces ordinary route history writes to client hooks", () => {
    expect(runtime).toContain('changeKind = "url-search"');
    expect(runtime).toContain("detail: { kind: changeKind }");
  });

  it("keeps the page-state write API intact", () => {
    expect(runtime).toContain("pushState: function(state, href)");
    expect(runtime).toContain("replaceState: function(state, href)");
    expect(runtime).toContain("writePageState: function(action, state, href)");
    expect(runtime).toContain("writeURLSearch: function(action, href)");
    expect(runtime).toContain("url.pathname + url.search + url.hash");
  });

  it("keeps shallow query writes inside universal router bookkeeping", () => {
    const history = {
      state: { __farmPageState: { draft: true }, __farmHistoryIndex: 2 },
      pushState: vi.fn((state: Record<string, unknown>) => {
        history.state = state as typeof history.state;
      }),
      replaceState: vi.fn((state: Record<string, unknown>) => {
        history.state = state as typeof history.state;
      }),
    };
    const windowValue = {
      history,
      dispatchEvent: vi.fn(),
      location: {
        href: "https://example.test/start",
        origin: "https://example.test",
        pathname: "/start",
        search: "",
      },
    };
    const createRouter = new Function(
      "window",
      "IDLE_NAVIGATION_STATE",
      "createHistoryState",
      "FARM_PAGE_STATE_KEY",
      "FARM_HISTORY_INDEX_KEY",
      "FARM_INTERCEPT_FROM_KEY",
      "URL",
      "CustomEvent",
      ...HISTORY_KEY_HELPER_NAMES,
      `return ({${runtime}});`,
    );
    const createHistoryState = (path: string, pageState: unknown, currentState?: unknown) => ({
      ...(currentState && typeof currentState === "object" ? currentState : {}),
      path,
      __farmPageState: pageState,
    });
    const router = createRouter(
      windowValue,
      { state: "idle" },
      createHistoryState,
      "__farmPageState",
      "__farmHistoryIndex",
      "__farmInterceptFrom",
      URL,
      Event,
      ...readHistoryKeyHelpers(),
    );
    router.currentHistoryIndex = 2;

    router.writeURLSearch("push", "/start?q=value#details");

    expect(history.pushState).toHaveBeenCalledWith(
      expect.objectContaining({
        __farmPageState: { draft: true },
        __farmHistoryIndex: 3,
        path: "/start?q=value#details",
      }),
      "",
      expect.any(URL),
    );
    expect(router.currentHistoryIndex).toBe(3);
    expect(router.currentPath).toBe("/start?q=value");
    expect(windowValue.dispatchEvent).not.toHaveBeenCalled();

    history.state = { __farmPageState: { draft: true }, __farmHistoryIndex: 2 };
    router.currentHistoryIndex = 2;
    router.writeURLSearch("replace", "/start?q=replaced#details");

    expect(history.replaceState).toHaveBeenCalledWith(
      expect.objectContaining({
        __farmPageState: { draft: true },
        __farmHistoryIndex: 2,
        path: "/start?q=replaced#details",
      }),
      "",
      expect.any(URL),
    );
    expect(router.currentHistoryIndex).toBe(2);
    expect(router.currentPath).toBe("/start?q=replaced");
  });

  it("shares viewport observation and limits generated prefetch work", async () => {
    let notifyVisibility: IntersectionObserverCallback | undefined;
    let observerCount = 0;
    class MockIntersectionObserver {
      constructor(callback: IntersectionObserverCallback) {
        observerCount += 1;
        notifyVisibility = callback;
      }
      observe() {}
      unobserve() {}
    }
    const createRouter = new Function(
      "window",
      "IDLE_NAVIGATION_STATE",
      "IntersectionObserver",
      `return ({${runtime}});`,
    );
    const router = createRouter(
      { location: { pathname: "/", search: "" } },
      { state: "idle" },
      MockIntersectionObserver,
    );
    const releases: Array<() => void> = [];
    router.prefetch = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const links = Array.from({ length: 6 }, (_, index) => ({ index }));
    const duplicateQueuedLink = { index: 6 };
    const observer = router.getPrefetchObserver("50px");
    for (const [index, link] of links.entries()) {
      router.observedPrefetchLinks.set(link, `/route/${index}`);
      observer.observe(link);
    }
    router.observedPrefetchLinks.set(duplicateQueuedLink, "/route/5");
    observer.observe(duplicateQueuedLink);

    notifyVisibility?.(
      [...links, duplicateQueuedLink].map(
        (target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry,
      ),
      observer as IntersectionObserver,
    );

    expect(observerCount).toBe(1);
    expect(router.prefetch).toHaveBeenCalledTimes(4);
    router.cancelViewportPrefetch(links[4]);
    releases[0]();
    await Promise.resolve();
    await Promise.resolve();
    expect(router.prefetch).toHaveBeenCalledTimes(5);
    expect(router.prefetch).not.toHaveBeenCalledWith("/route/4");
    expect(router.prefetch).toHaveBeenLastCalledWith("/route/5");
    expect(router.prefetch.mock.calls.filter(([href]) => href === "/route/5")).toHaveLength(1);
  });

  it("continues generated viewport prefetch work after a synchronous failure", async () => {
    const createRouter = new Function("window", "IDLE_NAVIGATION_STATE", `return ({${runtime}});`);
    const router = createRouter({ location: { pathname: "/", search: "" } }, { state: "idle" });
    router.prefetch = vi.fn((href: string) => {
      if (href === "/route/0") throw new Error("prefetch failed");
      return new Promise<void>(() => undefined);
    });

    for (let index = 0; index < 5; index += 1) {
      router.enqueueViewportPrefetch({ index }, `/route/${index}`);
    }

    expect(router.prefetch).toHaveBeenCalledTimes(4);
    await Promise.resolve();
    await Promise.resolve();
    expect(router.prefetch).toHaveBeenCalledTimes(5);
    expect(router.prefetch).toHaveBeenLastCalledWith("/route/4");
  });

  it("checks blocker activity before prompting on unload", () => {
    expect(runtime).toContain("shouldBlockUnload: function()");
    expect(runtime).toContain("return result === true");
  });

  it("aborts superseded navigations without letting them reset current state", () => {
    const createRouter = new Function(
      "window",
      "IDLE_NAVIGATION_STATE",
      "createNavigationLocation",
      `return ({${runtime}});`,
    ) as (
      windowValue: { location: { pathname: string; search: string } },
      idleState: object,
      createLocation: (url: URL) => object,
    ) => {
      activeNavigation: { id: number; controller: AbortController } | null;
      finishNavigation(navigation: { id: number; controller: AbortController }): void;
      getNavigationState(): { state: string };
      startNavigation(
        from: string,
        to: URL,
        action: string,
      ): { id: number; controller: AbortController };
    };
    const router = createRouter(
      { location: { pathname: "/start", search: "" } },
      { state: "idle", pending: false },
      (url) => ({ href: url.href }),
    );

    const first = router.startNavigation("/start", new URL("https://example.test/slow"), "push");
    const second = router.startNavigation("/start", new URL("https://example.test/fast"), "push");

    expect(first.controller.signal.aborted).toBe(true);
    expect(router.activeNavigation?.id).toBe(second.id);
    router.finishNavigation(first);
    expect(router.getNavigationState().state).toBe("loading");
    router.finishNavigation(second);
    expect(router.getNavigationState().state).toBe("idle");
  });

  it("invalidates plain and interception-qualified prefetch entries together", () => {
    const createRouter = new Function(
      "window",
      "IDLE_NAVIGATION_STATE",
      "createNavigationLocation",
      `return ({${runtime} prefetchCache: new Map([
        ["/reports", "plain"],
        ["/reports\\nintercept:/dashboard", "intercepted"],
        ["/settings", "other"],
      ])});`,
    ) as (
      windowValue: { location: { pathname: string; search: string } },
      idleState: object,
      createLocation: (url: URL) => object,
    ) => {
      clearPrefetchedPath(url: string): void;
      prefetchCache: Map<string, string>;
    };
    const router = createRouter(
      { location: { pathname: "/", search: "" } },
      { state: "idle", pending: false },
      (url) => ({ href: url.href }),
    );

    router.clearPrefetchedPath("/reports");

    expect([...router.prefetchCache.keys()]).toEqual(["/settings"]);
  });

  it("expires prefetched documents after 30 seconds and bounds the cache", () => {
    vi.useFakeTimers();
    try {
      const createRouter = new Function(
        "window",
        "IDLE_NAVIGATION_STATE",
        "createNavigationLocation",
        `return ({${runtime} prefetchCache: new Map()});`,
      ) as (
        windowValue: { location: { pathname: string; search: string } },
        idleState: object,
        createLocation: (url: URL) => object,
      ) => {
        readFreshPrefetch(cacheKey: string): string | undefined;
        storePrefetchedHtml(cacheKey: string, html: string): void;
        prefetchCache: Map<string, { html: string; at: number }>;
      };
      const router = createRouter(
        { location: { pathname: "/", search: "" } },
        { state: "idle", pending: false },
        (url) => ({ href: url.href }),
      );

      router.storePrefetchedHtml("/reports", "<html>reports</html>");
      expect(router.readFreshPrefetch("/reports")).toBe("<html>reports</html>");

      // A prefetched document must not outlive a mutation window forever.
      vi.advanceTimersByTime(30001);
      expect(router.readFreshPrefetch("/reports")).toBeUndefined();
      expect(router.prefetchCache.has("/reports")).toBe(false);

      // A long-lived tab hover-prefetching many links stays bounded.
      for (let index = 0; index < 40; index += 1) {
        router.storePrefetchedHtml(`/page-${index}`, "<html>x</html>");
      }
      expect(router.prefetchCache.size).toBe(25);
      expect(router.readFreshPrefetch("/page-14")).toBeUndefined(); // evicted oldest
      expect(router.readFreshPrefetch("/page-39")).toBe("<html>x</html>");
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores a blocked pop without assuming indexed entries are contiguous", () => {
    const history = {
      state: null as Record<string, unknown> | null,
      go: vi.fn(),
      pushState: vi.fn((state: Record<string, unknown>) => {
        history.state = state;
      }),
      replaceState: vi.fn((state: Record<string, unknown>) => {
        history.state = state;
      }),
    };
    const windowValue = {
      history,
      dispatchEvent: vi.fn(),
      location: {
        href: "https://example.test/",
        origin: "https://example.test",
        pathname: "/",
        search: "",
      },
    };
    const createRouter = new Function(
      "window",
      "document",
      "IDLE_NAVIGATION_STATE",
      "createNavigationLocation",
      "createHistoryState",
      "readHistoryIndex",
      "FARM_PAGE_STATE_KEY",
      "FARM_HISTORY_INDEX_KEY",
      "FARM_INTERCEPT_FROM_KEY",
      "URL",
      "CustomEvent",
      ...HISTORY_KEY_HELPER_NAMES,
      `return ({${runtime}});`,
    );
    const createHistoryState = (path: string, pageState: unknown, currentState?: unknown) => ({
      ...(currentState && typeof currentState === "object" ? currentState : {}),
      path,
      __farmPageState: pageState,
    });
    const readHistoryIndex = (state: unknown) => {
      if (!state || typeof state !== "object") return null;
      const value = (state as Record<string, unknown>).__farmHistoryIndex;
      return typeof value === "number" ? value : null;
    };
    const router = createRouter(
      windowValue,
      { documentElement: { dataset: {} } },
      { state: "idle" },
      (url: URL) => ({ href: url.href }),
      createHistoryState,
      readHistoryIndex,
      "__farmPageState",
      "__farmHistoryIndex",
      "__farmInterceptFrom",
      URL,
      Event,
      ...readHistoryKeyHelpers(),
    );

    router.initializeHistory();
    router.writeHistoryEntry("push", "/edit", null, "https://example.test/edit");
    router.revertBlockedPopState("/edit");

    expect(history.go).not.toHaveBeenCalled();
    expect(history.pushState).toHaveBeenLastCalledWith(
      expect.objectContaining({ __farmHistoryIndex: 1, path: "/edit" }),
      "",
      "/edit",
    );
  });

  it("accepts only safe integer history indexes", () => {
    const getReader = new Function(
      `${generateUniversalRouterStateRuntime()}; return readHistoryIndex;`,
    ) as () => (state: unknown) => number | null;
    const readHistoryIndex = getReader();

    expect(readHistoryIndex({ __farmHistoryIndex: 2 })).toBe(2);
    expect(readHistoryIndex({ __farmHistoryIndex: 1.5 })).toBeNull();
    expect(readHistoryIndex({ __farmHistoryIndex: Number.POSITIVE_INFINITY })).toBeNull();
    expect(readHistoryIndex({ __farmHistoryIndex: Number.MAX_SAFE_INTEGER + 1 })).toBeNull();
  });

  it("restores registered scroll elements with the current query string", () => {
    expect(runtime).toContain(
      "historyScrollKey(this.currentHistoryState, window.location.pathname + window.location.search)",
    );
    expect(runtime).not.toContain(
      "this.restoreScrollElement(window.location.pathname, key, element)",
    );
  });
});

describe("generated deployment navigation guard", () => {
  const createGuard = () =>
    new Function(
      "createFarmDeploymentMismatchError",
      "getFarmIslandValueHeaders",
      "createFarmDeploymentRequestHeaders",
      "isFarmDeploymentMismatchResponse",
      `${generateUniversalRouterStateRuntime()}; return fetchFarmNavigationDocument;`,
    )(
      createFarmDeploymentMismatchError,
      getFarmIslandValueHeaders,
      createFarmDeploymentRequestHeaders,
      isFarmDeploymentMismatchResponse,
    ) as (url: string, headers: HeadersInit, recover?: boolean) => Promise<Response>;

  it("reports a prefetched deployment mismatch without navigating", async () => {
    const assign = vi.fn();
    const dispatchEvent = vi.fn();
    vi.stubGlobal("window", {
      __FARM_DEPLOYMENT_ID__: "release-1",
      dispatchEvent,
      location: { assign },
    });
    vi.stubGlobal(
      "CustomEvent",
      class {
        constructor(
          readonly type: string,
          readonly init: { detail: unknown },
        ) {}
      },
    );
    const response = new Response(null, {
      status: 409,
      headers: {
        "x-farm-deployment-id": "release-2",
        "x-farm-deployment-mismatch": "1",
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetchMock);

    await expect(createGuard()("/reports", { Accept: "text/html" }, false)).rejects.toMatchObject({
      name: "FarmDeploymentMismatchError",
      clientDeploymentId: "release-1",
      serverDeploymentId: "release-2",
    });

    const requestHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
    expect(requestHeaders.get("x-farm-deployment-id")).toBe("release-1");
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
  });

  it("navigates to the requested URL when recovery is enabled", async () => {
    const assign = vi.fn();
    vi.stubGlobal("window", {
      __FARM_DEPLOYMENT_ID__: "release-1",
      dispatchEvent: vi.fn(),
      location: { assign },
    });
    vi.stubGlobal(
      "CustomEvent",
      class {
        constructor(
          readonly type: string,
          readonly init: { detail: unknown },
        ) {}
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(null, {
          status: 409,
          headers: {
            "x-farm-deployment-id": "release-2",
            "x-farm-deployment-mismatch": "1",
          },
        }),
      ),
    );

    await expect(createGuard()("/reports", { Accept: "text/html" })).rejects.toMatchObject({
      name: "FarmDeploymentMismatchError",
    });
    expect(assign).toHaveBeenCalledWith("/reports");
  });

  it("clears older prefetched HTML after a deployment mismatch", () => {
    const getHandler = new Function(
      `${generateUniversalRouterStateRuntime()}; return clearFarmPrefetchCacheOnDeploymentMismatch;`,
    ) as () => (router: { clearCache(): void }, error: Error) => void;
    const clearOnMismatch = getHandler();
    const router = {
      clearCache() {
        this.prefetchCache.clear();
      },
      prefetchCache: new Map([
        ["/reports", "old release"],
        ["/settings", "old release"],
      ]),
    };

    clearOnMismatch(
      router,
      Object.assign(new Error("mismatch"), { name: "FarmDeploymentMismatchError" }),
    );

    expect(router.prefetchCache.size).toBe(0);
  });
});

describe("generateUniversalRouterStateRuntime", () => {
  it("recognizes digit-bearing schemes in the generated click runtime", () => {
    const getGuard = new Function(
      `${generateUniversalRouterStateRuntime()}; return hasAbsoluteNavigationHref;`,
    ) as () => (href: string) => boolean;
    const hasAbsoluteNavigationHref = getGuard();

    expect(hasAbsoluteNavigationHref("custom2app:open")).toBe(true);
    expect(hasAbsoluteNavigationHref("custom-app:open")).toBe(true);
    expect(hasAbsoluteNavigationHref("//cdn.example.test/file")).toBe(true);
    expect(hasAbsoluteNavigationHref("/reports")).toBe(false);
  });
});

describe("streamed navigations", () => {
  const encoder = new TextEncoder();
  const readStream = new Function(
    `${generateUniversalRouterStateRuntime(true)}; return readFarmNavigationStream;`,
  )() as (
    body: ReadableStream<Uint8Array>,
    flushToken?: string | null,
  ) => Promise<{
    shell: string;
    next?: () => Promise<string | null>;
  }>;
  const token = "0123456789abcdef0123456789abcdef";
  const marker = `<!--farm-flush:${token}-->`;
  const body = (chunks: string[]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });

  it("splits a navigation into its shell and each later flush, across chunk boundaries", async () => {
    const streamed = await readStream(
      body([
        `<main>shell</main>${marker.slice(0, 20)}`,
        `${marker.slice(20)}<div hidden id="S:0">a</div>${marker}`,
        "tail",
      ]),
      token,
    );
    expect(streamed.shell).toBe("<main>shell</main>");
    expect(await streamed.next!()).toBe('<div hidden id="S:0">a</div>');
    expect(await streamed.next!()).toBe("tail");
    expect(await streamed.next!()).toBe(null);
  });

  it("treats a document without a marker as all shell", async () => {
    expect(await readStream(body(["<main>", "whole</main>"]), token)).toEqual({
      shell: "<main>whole</main>",
    });
  });

  it("does not split on a marker forged by page content", async () => {
    // Page content (a JSON-LD script, text, an attribute) that carries the old fixed marker or
    // a guessed token must stay in its flush, not start a new one inserted as live HTML.
    const forged =
      '<script type="application/ld+json">{"name":"<!--farm-flush--><img src=x onerror=alert(1)>"}</script>' +
      "<p><!--farm-flush:ffffffffffffffffffffffffffffffff--></p>";
    const streamed = await readStream(
      body([`<main>${forged}</main>`, marker, '<div hidden id="S:0">a</div>']),
      token,
    );
    expect(streamed.shell).toBe(`<main>${forged}</main>`);
    expect(await streamed.next!()).toBe('<div hidden id="S:0">a</div>');
    expect(await streamed.next!()).toBe(null);
  });

  it("treats a response without a valid flush token as all shell", async () => {
    for (const flushToken of [null, "", "farm-flush", "not-hex-not-hex-not-hex-not-hex!"]) {
      expect(
        await readStream(body(["<main>shell</main><!--farm-flush-->", "<p>late</p>"]), flushToken),
      ).toEqual({ shell: "<main>shell</main><!--farm-flush--><p>late</p>" });
    }
  });

  it("ships only to routers that stream", () => {
    for (const source of [
      generateUniversalRouterStateRuntime(),
      generateUniversalRouterStateProperties(),
    ]) {
      expect(source).not.toContain("farm-flush");
      expect(source).not.toContain("readFarmNavigationStream");
      expect(source).not.toContain("streamFarmNavigation");
    }
    expect(generateUniversalRouterStateProperties(true)).toContain('"F-Stream": "flush"');
    expect(generateUniversalRouterStateProperties(true)).toContain(
      'readFarmNavigationStream(response.body, response.headers.get("F-Flush"))',
    );
  });
});

describe("generateRuntimePathMatcherSource", () => {
  const matcher = generateRuntimePathMatcherSource();

  it("decodes every segment kind through the guarded helper", () => {
    // Catch-all segments went through a bare decodeURIComponent, so a
    // malformed percent-encoded path threw URIError out of route matching in
    // deployed apps (#502).
    expect(matcher).toContain("splitRuntimePath(pathname).map(decodeRouteSegment)");
    expect(matcher).not.toContain("map(decodeURIComponent)");
    // The only decodeURIComponent left is the one inside the guard's try.
    expect(matcher.split("decodeURIComponent(").length - 1).toBe(1);
    expect(matcher).toContain("function decodeRouteSegment(segment)");
    expect(matcher).toContain("segment !== pathnameSegment");
    expect(matcher).toContain('matched[name] = consumedSegments.join("/")');

    const matchRuntimePathPattern = new Function(
      matcher + "; return matchRuntimePathPattern;",
    )() as (pattern: string, pathname: string) => Record<string, string> | null;
    expect(matchRuntimePathPattern("/café", "/caf%C3%A9")).toEqual({});
    expect(matchRuntimePathPattern("/a%20b", "/a%2520b")).toEqual({});
  });

  it("returns null when no backtracking split lets the following segment match", () => {
    // Regression guard for the non-terminal catch-all backtracking path: when
    // no split of the catch-all lets a later segment match, the matcher must
    // still return null rather than over-matching.
    const matchRuntimePathPattern = new Function(
      matcher + "; return matchRuntimePathPattern;",
    )() as (pattern: string, pathname: string) => Record<string, string> | null;

    expect(matchRuntimePathPattern("/docs/:slug*/missing", "/docs/a/asset")).toBeNull();
  });

  it("memoizes failed matcher states across multiple non-terminal catch-alls", () => {
    const marker =
      "function matchFromUncached(patternIndex, pathIndex, params, catchAllParamSegments) {";
    const instrumented =
      "let uncachedStateVisits = 0;\n" +
      matcher.replace(marker, `${marker}\nuncachedStateVisits += 1;`);
    expect(instrumented).not.toBe(`let uncachedStateVisits = 0;\n${matcher}`);
    const runtime = new Function(
      instrumented +
        "; return { matchRuntimePathPattern, getUncachedStateVisits: () => uncachedStateVisits };",
    )() as {
      matchRuntimePathPattern: (pattern: string, pathname: string) => Record<string, string> | null;
      getUncachedStateVisits: () => number;
    };
    const pattern = "/root/:a*/x/:b*/x/:c*/x/:d*/missing";
    const pathname = `/root/${Array.from({ length: 24 }, () => "x").join("/")}/asset`;

    expect(runtime.matchRuntimePathPattern(pattern, pathname)).toBeNull();
    const stateUpperBound =
      pattern.split("/").filter(Boolean).length * pathname.split("/").filter(Boolean).length;
    expect(runtime.getUncachedStateVisits()).toBeLessThanOrEqual(stateUpperBound);
  });

  it("decodes each request segment once before backtracking", () => {
    const instrumented =
      "let decodeCalls = 0;\n" +
      matcher.replace(
        "function decodeRouteSegment(segment) {",
        "function decodeRouteSegment(segment) { decodeCalls += 1;",
      );
    const runtime = new Function(
      instrumented + "; return { matchRuntimePathPattern, getDecodeCalls: () => decodeCalls };",
    )() as {
      matchRuntimePathPattern: (pattern: string, pathname: string) => Record<string, string> | null;
      getDecodeCalls: () => number;
    };
    const pathname = `/docs/${Array.from({ length: 40 }, (_, index) => `part-${index}`).join("/")}`;

    expect(runtime.matchRuntimePathPattern("/docs/:slug*/missing", pathname)).toBeNull();
    expect(runtime.getDecodeCalls()).toBe(pathname.split("/").filter(Boolean).length);
  });
});

describe("generateRedirectInterpolationSource", () => {
  // The production redirect/rewrite interpolator must agree with the development
  // path (plugins/route-pattern.ts) exactly, including numbered captures like
  // $1 — the config docs promise they work "in development and production".
  const prod = new Function(
    generateRuntimePathMatcherSource() +
      "\n" +
      generateRedirectInterpolationSource() +
      "; return { matchRuntimePathPattern, interpolateRedirectDestination };",
  )() as {
    matchRuntimePathPattern: (p: string, path: string) => Record<string, string> | null;
    interpolateRedirectDestination: (dest: string, params: Record<string, string>) => string;
  };

  function runProduction(source: string, destination: string, pathname: string): string | null {
    const params = prod.matchRuntimePathPattern(source, pathname);
    return params ? prod.interpolateRedirectDestination(destination, params) : null;
  }

  function runDevelopment(source: string, destination: string, pathname: string): string | null {
    const compiled = compileConfigRoutePattern(source);
    const match = pathname.match(compiled.regex);
    return match ? interpolateConfigRouteDestination(destination, match, compiled.tokens) : null;
  }

  const cases: Array<{ source: string; destination: string; pathname: string; expected: string }> =
    [
      { source: "/old/:id", destination: "/new/$1", pathname: "/old/42", expected: "/new/42" },
      {
        source: "/docs/:path*",
        destination: "/help/$1",
        pathname: "/docs/a/b/c",
        expected: "/help/a/b/c",
      },
      {
        source: "/files/*",
        destination: "/assets/$1",
        pathname: "/files/x/y",
        expected: "/assets/x/y",
      },
      {
        source: "/a/:x/:y/*",
        destination: "/z/$3/$2/$1",
        pathname: "/a/1/2/w/q",
        expected: "/z/w/q/2/1",
      },
      // Non-terminal catch-alls (e.g. /docs/:slug*/asset/*) were matched by the
      // development plugin but silently dropped by the production matcher, which
      // consumed every remaining segment without backtracking. Production must
      // mirror the greedy (.*) backtracking emitted by route-pattern.ts.
      {
        source: "/docs/:slug*/asset/*",
        destination: "/new/:slug*/copy/*",
        pathname: "/docs/guides/start/asset/logo.svg",
        expected: "/new/guides/start/copy/logo.svg",
      },
      {
        source: "/docs/:slug*/asset",
        destination: "/new/:slug*/copy",
        pathname: "/docs/guides/start/asset",
        expected: "/new/guides/start/copy",
      },
      {
        source: "/x/*/y",
        destination: "/z/$1",
        pathname: "/x/a/b/y",
        expected: "/z/a/b",
      },
      {
        source: "/api/:version*/assets/*",
        destination: "/internal/:version*/files/*",
        pathname: "/api/v1/public/assets/logo.svg",
        expected: "/internal/v1/public/files/logo.svg",
      },
      // Greedy catch-alls backtrack to the latest split, matching route-pattern.ts.
      {
        source: "/docs/:slug*/asset/*",
        destination: "/new/:slug*/copy/*",
        pathname: "/docs/asset/asset/logo.svg",
        expected: "/new/asset/copy/logo.svg",
      },
      // Out-of-range numbered captures collapse to "" in both paths.
      { source: "/only/:id", destination: "/x/$9", pathname: "/only/7", expected: "/x/" },
      // Named and numbered references can be mixed in one destination.
      {
        source: "/e/:name",
        destination: "/e/:name-$1",
        pathname: "/e/foo",
        expected: "/e/foo-foo",
      },
      // A param name that starts another param's name is read whole, in either order.
      {
        source: "/u/:id/:idx",
        destination: "/v/:idx/:id",
        pathname: "/u/A/B",
        expected: "/v/B/A",
      },
      {
        source: "/blog/:slug/:s",
        destination: "/posts/:s/:slug",
        pathname: "/blog/hello/2",
        expected: "/posts/2/hello",
      },
      // An unknown name stays as written instead of losing its start to a shorter param.
      { source: "/k/:id", destination: "/k/:idx/:id", pathname: "/k/7", expected: "/k/:idx/7" },
      // A value that itself looks like a reference is injected once, never read again.
      { source: "/q/:a/:b", destination: "/q/:b/:a", pathname: "/q/:b/x", expected: "/q/x/%3Ab" },
    ];

  for (const { source, destination, pathname, expected } of cases) {
    it(`interpolates ${destination} for ${source} in parity with development`, () => {
      const production = runProduction(source, destination, pathname);
      expect(production).toBe(expected);
      // Production must match what the development redirect plugin produces.
      expect(production).toBe(runDevelopment(source, destination, pathname));
    });
  }
});

describe("matchesFarmRouteConditions in the generated Nitro entry", () => {
  // The generated entry no longer embeds a JS copy of the evaluator: it
  // imports this same function from @farm.js/core/internal/production-runtime
  // and compiles each value once at startup. These cases pin the semantics
  // the entry relies on, including the anchored ^(?:value)$ matching.
  const cases: Array<{
    label: string;
    expected: boolean;
    has?: FarmRouteCondition[];
    missing?: FarmRouteCondition[];
    url: string;
    headers?: Record<string, string>;
  }> = [
    {
      label: "cookie presence",
      expected: true,
      has: [{ type: "cookie", key: "beta" }],
      url: "https://farm.test/beta",
      headers: { cookie: "beta=on" },
    },
    {
      label: "cookie absent",
      expected: false,
      has: [{ type: "cookie", key: "beta" }],
      url: "https://farm.test/beta",
      headers: { cookie: "other=1" },
    },
    {
      label: "cookie regex value",
      expected: false,
      has: [{ type: "cookie", key: "beta", value: "^on$" }],
      url: "https://farm.test/beta",
      headers: { cookie: "beta=on-2" },
    },
    {
      label: "anchored value does not match a longer value",
      expected: false,
      has: [{ type: "cookie", key: "beta", value: "on" }],
      url: "https://farm.test/beta",
      headers: { cookie: "beta=none" },
    },
    {
      label: "percent-encoded cookie value",
      expected: true,
      has: [{ type: "cookie", key: "tier", value: "^gold$" }],
      url: "https://farm.test/beta",
      headers: { cookie: "tier=%67old" },
    },
    {
      label: "header presence, case-insensitive name",
      expected: true,
      has: [{ type: "header", key: "x-beta" }],
      url: "https://farm.test/beta",
      headers: { "X-BETA": "yes" },
    },
    {
      label: "header regex value",
      expected: false,
      has: [{ type: "header", key: "x-beta", value: "^yes$" }],
      url: "https://farm.test/beta",
      headers: { "x-beta": "yes please" },
    },
    {
      label: "query presence",
      expected: true,
      has: [{ type: "query", key: "v" }],
      url: "https://farm.test/docs?v=1",
    },
    {
      label: "query regex value on a repeated parameter",
      expected: true,
      has: [{ type: "query", key: "v", value: "^2$" }],
      url: "https://farm.test/docs?v=1&v=2",
    },
    {
      label: "query regex value with no match",
      expected: false,
      has: [{ type: "query", key: "v", value: "^2$" }],
      url: "https://farm.test/docs?v=1&v=12",
    },
    {
      label: "host regex value",
      expected: true,
      has: [{ type: "host", value: "^eu\\.farm\\.test$" }],
      url: "https://EU.farm.test/home",
    },
    {
      label: "host value matches case-insensitively without anchors",
      expected: true,
      has: [{ type: "host", value: "eu\\.farm\\.test" }],
      url: "https://EU.farm.test/home",
    },
    {
      label: "missing cookie blocks the rule",
      expected: false,
      missing: [{ type: "cookie", key: "beta" }],
      url: "https://farm.test/beta",
      headers: { cookie: "beta=on" },
    },
    {
      label: "missing query lets the rule through",
      expected: true,
      missing: [{ type: "query", key: "preview" }],
      url: "https://farm.test/beta",
    },
    {
      label: "has and missing together",
      expected: false,
      has: [{ type: "cookie", key: "session" }],
      missing: [{ type: "query", key: "preview" }],
      url: "https://farm.test/member?preview=1",
      headers: { cookie: "session=abc" },
    },
    {
      label: "no conditions always matches",
      expected: true,
      url: "https://farm.test/any",
    },
  ];

  for (const { label, expected, has, missing, url, headers } of cases) {
    it(`evaluates ${label}`, () => {
      expect(
        matchesFarmRouteConditions(
          compileFarmRouteConditions(has),
          compileFarmRouteConditions(missing),
          new URL(url),
          new Headers(headers ?? {}),
        ),
      ).toBe(expected);
    });
  }

  it("compiles each value once, as an anchored pattern", () => {
    const compiled = compileFarmRouteConditions([
      { type: "cookie", key: "beta", value: "on" },
      { type: "host", value: "eu\\.farm\\.test" },
      { type: "query", key: "v" },
    ]);
    expect(compiled[0].pattern?.source).toBe("^(?:on)$");
    expect(compiled[0].pattern?.flags).toBe("");
    expect(compiled[1].pattern?.source).toBe("^(?:eu\\.farm\\.test)$");
    expect(compiled[1].pattern?.flags).toBe("i");
    expect(compiled[2].pattern).toBeUndefined();
  });
});

describe("conditional route rules and Nitro cache rules", () => {
  it("collects the cache keys a conditional rule depends on", () => {
    expect(
      collectFarmRouteConditionCacheKeys(
        [
          {
            source: "/beta",
            destination: "/beta-on",
            has: [
              { type: "cookie", key: "beta", value: "on" },
              { type: "header", key: "X-Beta" },
            ],
            missing: [{ type: "query", key: "preview" }],
          },
          { source: "/home", destination: "/home-eu", has: [{ type: "host", value: "eu" }] },
        ],
        [
          {
            source: "/docs",
            destination: "/api/v2",
            has: [{ type: "query", key: "v", value: "2" }],
          },
        ],
      ),
    ).toEqual({
      varies: ["x-beta"],
      allowCookies: ["beta"],
      allowQuery: ["preview", "v"],
      allowAuthorization: false,
    });
    expect(collectFarmRouteConditionCacheKeys([], [])).toEqual({
      varies: [],
      allowCookies: [],
      allowQuery: [],
      allowAuthorization: false,
    });
  });

  it("lets an authorization condition on a cached path see the header", () => {
    // Nitro strips authorization from a cached request even when varies names
    // it, so a has rule on it would never apply and a missing rule always would.
    const keys = collectFarmRouteConditionCacheKeys(
      [
        {
          source: "/account",
          destination: "/login",
          missing: [{ type: "header", key: "Authorization" }],
        },
      ],
      [],
    );
    expect(keys).toEqual({
      varies: ["authorization"],
      allowCookies: [],
      allowQuery: [],
      allowAuthorization: true,
    });
    expect(varyFarmNitroCacheRules({ "/account": { swr: 60 } }, keys)["/account"].cache).toEqual({
      varies: ["authorization"],
      allowAuthorization: true,
    });
  });

  it("varies a cached rule on the condition names, and leaves the rest alone", () => {
    const rules = {
      "/beta": { swr: 60 },
      "/docs": { cache: { maxAge: 60, varies: ["accept"] } },
      "/plain": { swr: 60, cache: false },
      "/static": { headers: { "x-a": "b" } },
    };
    const varied = varyFarmNitroCacheRules(rules, {
      varies: ["x-beta"],
      allowCookies: ["beta"],
      allowQuery: ["v"],
    });
    expect(varied["/beta"].cache).toEqual({
      varies: ["x-beta"],
      allowCookies: ["beta"],
      allowQuery: ["v"],
    });
    expect(varied["/docs"].cache).toEqual({
      maxAge: 60,
      varies: ["accept", "x-beta"],
      allowCookies: ["beta"],
      allowQuery: ["v"],
    });
    // A rule with caching disabled, and one without caching, are untouched.
    expect(varied["/plain"]).toEqual({ swr: 60, cache: false });
    expect(varied["/static"]).toEqual({ headers: { "x-a": "b" } });
    // Nothing to vary: the same rules object, unchanged.
    expect(varyFarmNitroCacheRules(rules, {})).toBe(rules);
  });
});

describe("toBakedMarkdownSourcePath", () => {
  it("never bakes the build machine's absolute path into production output", async () => {
    const { toBakedMarkdownSourcePath } = await import("../nitro/universal-build");
    const path = await import("node:path");
    const root = path.resolve("/home/runner/work/app");

    expect(toBakedMarkdownSourcePath(root, path.join(root, "src", "app", "guide", "page.md"))).toBe(
      "src/app/guide/page.md",
    );
    // Outside the root: disclose nothing beyond the filename.
    expect(toBakedMarkdownSourcePath(root, path.resolve("/etc/secrets/page.md"))).toBe("page.md");
    expect(toBakedMarkdownSourcePath(root, "src/app/page.md")).toBe("src/app/page.md");
    expect(toBakedMarkdownSourcePath(root, undefined)).toBe("");
  });
});

describe("generateClientPageDirectorySource", () => {
  type Route = { pattern: string; directory?: string; docs?: true };
  const pageDirectory = (routes: Route[]) => {
    const matcher = (entries: Route[]) =>
      createFarmRouter(entries.map((route) => ({ path: route.pattern, meta: route })));
    return new Function(
      "clientRouteMatcher",
      "clientPageRouteMatcher",
      "getFarmRoutePathname",
      `${generateClientPageDirectorySource()}; return getFarmPageDirectory;`,
    )(
      matcher(routes),
      matcher(routes.filter((route) => !route.docs)),
      (pathname: string) => pathname,
    ) as (pathname: string) => string | null;
  };

  it("takes a docs path's directory from the app page there, as the server does", () => {
    const docs: Route[] = [
      { pattern: "/docs", docs: true },
      { pattern: "/docs/[...slug]", docs: true },
    ];
    const getFarmPageDirectory = pageDirectory([
      ...docs,
      { pattern: "/docs/[[...slug]]", directory: "/(docs)/docs/[[...slug]]" },
      { pattern: "/blog", directory: "/(home)/blog" },
    ]);
    expect(getFarmPageDirectory("/docs/installation")).toBe("/(docs)/docs/[[...slug]]");
    expect(getFarmPageDirectory("/docs")).toBe("/(docs)/docs/[[...slug]]");
    expect(getFarmPageDirectory("/blog")).toBe("/(home)/blog");
    expect(getFarmPageDirectory("/missing")).toBeNull();
    // Docs the app has no page for sit in no route group.
    expect(pageDirectory(docs)("/docs/installation")).toBeNull();
  });
});
