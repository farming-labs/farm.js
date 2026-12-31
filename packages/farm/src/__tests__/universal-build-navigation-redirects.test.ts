// @vitest-environment node
import { createFarmNavigationScroll } from "../client/hash-target";
import { getFarmIslandValueHeaders } from "../client/island-value-protocol";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClientCancellation } from "../client-cancellation";
import { runFarmNavigationDelegates } from "../client/navigation-delegate";
import { FARM_NAVIGATION_SCRIPT_SOURCE } from "../client/navigation-scripts";
import {
  createFarmDeploymentMismatchError,
  createFarmDeploymentRequestHeaders,
  isFarmDeploymentMismatchResponse,
} from "../deployment";
import { setFarmTrailingSlashPreference, toFarmPageNavigationURL } from "../trailing-slash";
import {
  generateUniversalRouterStateProperties,
  generateUniversalRouterStateRuntime,
} from "../nitro/universal-build";

const source = readFileSync(new URL("../nitro/universal-build.ts", import.meta.url), "utf8");
const methods = (name: string) =>
  [...source.matchAll(new RegExp(`  ${name}: async function\\([^]*?\\n  },`, "g"))].map(
    ([method]) => method,
  );
const navigations = methods("navigate");
const loaders = methods("fetchPage");

afterEach(() => {
  vi.unstubAllGlobals();
  setFarmTrailingSlashPreference(false);
});

function redirectedResponse(opaque = true) {
  const response = new Response("redirected HTML must not be swapped");
  Object.defineProperty(response, opaque ? "type" : "redirected", {
    value: opaque ? "opaqueredirect" : true,
  });
  return response;
}

for (const [index, renderer] of ["html", "react"].entries()) {
  describe(`${renderer} production navigation redirects`, () => {
    function setup() {
      expect(navigations).toHaveLength(2);
      expect(loaders).toHaveLength(2);
      const window = {
        location: {
          href: "https://example.test/base/home",
          origin: "https://example.test",
          pathname: "/base/home",
          search: "",
          assign: vi.fn(),
          replace: vi.fn(),
          reload: vi.fn(),
        },
      };
      const runtime = {
        beginNavigation: vi.fn(async () => ({ signal: new AbortController().signal })),
        cancelNavigation: vi.fn(),
        failNavigation: vi.fn(),
        markNavigationLoaded: vi.fn(),
      };
      const router = new Function(
        "window",
        "farmClientRuntime",
        "createClientCancellation",
        "createFarmDeploymentRequestHeaders",
        "isFarmDeploymentMismatchResponse",
        "createFarmDeploymentMismatchError",
        "getFarmIslandValueHeaders",
        "runFarmNavigationDelegates",
        "toFarmPageNavigationURL",
        "createFarmNavigationScroll",
        `
          const isFarmExternalNavigationURL = () => false;
          const isFarmBlockedNavigationURL = () => false;
          const isFarmDocsPath = () => false;
          const isFarmLocaleChange = (url) => url.pathname.startsWith("/base/fr");
          const matchRoute = () => null;
          const loadFarmClientRouteTable = () => null;
          const cancelPendingPageHydration = () => {};
          const activeRouteInterception = null;
          const matchInterceptedRouteSlot = () => null;
          ${FARM_NAVIGATION_SCRIPT_SOURCE}
          ${generateUniversalRouterStateRuntime()}
          return ({
            ${generateUniversalRouterStateProperties()}
            prefetchCache: new Map(),
            ${loaders[index]}
            ${navigations[index]}
            saveScrollPosition() {},
          });
        `,
      )(
        window,
        runtime,
        createClientCancellation,
        createFarmDeploymentRequestHeaders,
        isFarmDeploymentMismatchResponse,
        createFarmDeploymentMismatchError,
        getFarmIslandValueHeaders,
        runFarmNavigationDelegates,
        toFarmPageNavigationURL,
        createFarmNavigationScroll,
      );
      const fetch = vi.fn().mockResolvedValue(redirectedResponse());
      vi.stubGlobal("fetch", fetch);
      const prefetch = () =>
        index === 1
          ? router.fetchPage("/base/old?x=1", undefined, false, false)
          : router.fetchPage("/base/old?x=1", false, false);
      return { router, window, runtime, fetch, prefetch };
    }

    it.each([true, false])(
      "does not cache or navigate speculative redirects (opaque: %s)",
      async (opaque) => {
        const { router, window, runtime, fetch, prefetch } = setup();
        fetch.mockResolvedValue(redirectedResponse(opaque));
        await expect(prefetch()).rejects.toMatchObject({ name: "FarmNavigationRedirect" });
        expect(router.prefetchCache.size).toBe(0);
        expect(router.pendingPrefetches.size).toBe(0);
        expect(window.location.assign).not.toHaveBeenCalled();
        expect(runtime.beginNavigation).not.toHaveBeenCalled();
        expect(fetch.mock.calls[0][1].redirect).toBe("manual");
      },
    );

    it.each(["push", "replace", "pop"])(
      "uses a document redirect for %s without swapping or reporting an error",
      async (action) => {
        const { router, window, runtime } = setup();
        await router.navigate("/base/old?x=1#details", { action });
        const method = action === "pop" ? "reload" : action === "replace" ? "replace" : "assign";
        expect(window.location[method as keyof typeof window.location]).toHaveBeenCalledTimes(1);
        if (action !== "pop") {
          expect(window.location[method as "replace" | "assign"]).toHaveBeenCalledWith(
            "https://example.test/base/old?x=1#details",
          );
        }
        expect(runtime.cancelNavigation).toHaveBeenCalledTimes(1);
        expect(runtime.failNavigation).not.toHaveBeenCalled();
        expect(runtime.markNavigationLoaded).not.toHaveBeenCalled();
        expect(router.activeNavigation).toBeNull();
        expect(router.currentPath).toBe("/base/home");
      },
    );

    it.each(["push", "replace", "pop"])(
      "loads a non-HTML route response as a document for %s instead of swapping it",
      async (action) => {
        const { router, window, runtime, fetch } = setup();
        // An API or programmatic api() route such as an RSS feed.
        fetch.mockResolvedValue(
          new Response("<rss></rss>", { headers: { "Content-Type": "application/xml" } }),
        );
        await router.navigate("/base/feed.xml", { action });
        const method = action === "pop" ? "reload" : action === "replace" ? "replace" : "assign";
        expect(window.location[method as keyof typeof window.location]).toHaveBeenCalledTimes(1);
        if (action !== "pop") {
          expect(window.location[method as "replace" | "assign"]).toHaveBeenCalledWith(
            "https://example.test/base/feed.xml",
          );
        }
        expect(runtime.failNavigation).not.toHaveBeenCalled();
        expect(runtime.markNavigationLoaded).not.toHaveBeenCalled();
        expect(router.activeNavigation).toBeNull();
        expect(router.currentPath).toBe("/base/home");
        expect(router.prefetchCache.size).toBe(0);
      },
    );

    it.each([
      [false, "/base/about/?x=1", "/base/about?x=1"],
      [true, "/base/about?x=1", "/base/about/?x=1"],
      // Only a page has a canonical spelling, and Back and Forward keep their entry's URL.
      [true, "/base/feed.xml", "/base/feed.xml"],
      [true, "/base/old", "/base/old", "pop"],
    ])(
      "with trailingSlash %s, asks for %s at %s",
      async (trailingSlash, href, requested, action = "push") => {
        const { router, window, fetch } = setup();
        setFarmTrailingSlashPreference(trailingSlash);
        await router.navigate(`${href}#details`, { action });
        expect(fetch.mock.calls.map(([url]) => url)).toEqual([requested]);
        // What the router can't swap loads as a document, at the URL the app named.
        if (action === "push") {
          expect(window.location.assign).toHaveBeenCalledWith(
            `https://example.test${href}#details`,
          );
        }
      },
    );

    it.each(["push", "replace"])(
      "opens a page in another locale as a document for %s, without fetching it",
      async (action) => {
        const { router, window, runtime, fetch } = setup();
        await router.navigate("/base/fr/about#team", { action });
        if (action === "replace") {
          expect(window.location.replace).toHaveBeenCalledWith("/base/fr/about#team");
        } else {
          expect(window.location.href).toBe("/base/fr/about#team");
        }
        expect(fetch).not.toHaveBeenCalled();
        // Client plugins see no failed navigation.
        expect(runtime.beginNavigation).not.toHaveBeenCalled();
        expect(router.activeNavigation).toBeNull();
      },
    );

    it("reloads when a navigation fails after its URL is already shown", async () => {
      const { router, window, runtime, fetch } = setup();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        fetch.mockImplementation(async () => {
          // Assigning this URL again would only scroll to its hash.
          window.location.href = "https://example.test/base/broken#team";
          throw new Error("the page could not be shown");
        });
        await router.navigate("/base/broken#team");
        expect(window.location.reload).toHaveBeenCalledTimes(1);
        expect(runtime.failNavigation).toHaveBeenCalledTimes(1);
      } finally {
        error.mockRestore();
      }
    });

    it("shares a pending redirect without a second speculative request", async () => {
      const { router, fetch, prefetch, window } = setup();
      let resolve!: (response: Response) => void;
      fetch.mockImplementation(() => new Promise<Response>((done) => (resolve = done)));
      const pending = prefetch();
      const rejected = expect(pending).rejects.toMatchObject({ name: "FarmNavigationRedirect" });
      const navigate = router.navigate("/base/old?x=1#details");
      await vi.waitFor(() => expect(router.activeNavigation?.clientNavigation).toBeTruthy());
      resolve(redirectedResponse());
      await Promise.all([rejected, navigate]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(window.location.assign).toHaveBeenCalledWith(
        "https://example.test/base/old?x=1#details",
      );
    });

    it("keeps the originally resolved relative URL if shallow history changes while loading", async () => {
      const { router, fetch, window } = setup();
      let resolve!: (response: Response) => void;
      fetch.mockImplementation(() => new Promise<Response>((done) => (resolve = done)));
      const navigation = router.navigate("old?x=1#details");
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      window.location.href = "https://example.test/another/location";
      resolve(redirectedResponse());
      await navigation;
      expect(window.location.assign).toHaveBeenCalledWith(
        "https://example.test/base/old?x=1#details",
      );
    });

    it("does not redirect a superseded navigation when its response settles", async () => {
      const { router, fetch, window } = setup();
      let resolve!: (response: Response) => void;
      fetch.mockImplementation(() => new Promise<Response>((done) => (resolve = done)));
      const navigation = router.navigate("/base/old?x=1#details");
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      router.cancelActiveNavigation();
      resolve(redirectedResponse());
      await navigation;
      expect(window.location.assign).not.toHaveBeenCalled();
      expect(window.location.replace).not.toHaveBeenCalled();
      expect(window.location.reload).not.toHaveBeenCalled();
    });
  });
}
