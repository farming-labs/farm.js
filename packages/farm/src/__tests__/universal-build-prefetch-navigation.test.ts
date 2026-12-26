// @vitest-environment node
import { isFarmCurrentPage } from "../client/navigation-url";
import { prefetchFarmLink } from "../client/link-prefetch";
import { createPluginlessClientRuntime } from "../client/pluginless-runtime";
import { getFarmIslandValueHeaders } from "../client/island-value-protocol";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClientCancellation } from "../client-cancellation";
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
const methods = [...source.matchAll(/  fetchPage: async function\([^]*?\n  },/g)].map(([method]) =>
  new Function(`return \`${method}\`;`)(),
);
const prefetchMethods = [...source.matchAll(/  prefetch: function\(href\) \{[^]*?\n  },/g)].map(
  ([method]) => method,
);

afterEach(() => {
  vi.unstubAllGlobals();
  setFarmTrailingSlashPreference(false);
});

const html = (body: string) =>
  new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8" } });

for (const [index, renderer] of ["html", "react"].entries()) {
  describe(`${renderer} production prefetch ownership`, () => {
    function setup(withPrefetch = false) {
      expect(methods).toHaveLength(2);
      expect(prefetchMethods).toHaveLength(2);
      const window = {
        location: Object.assign(new URL("http://farm.test/"), { assign: vi.fn() }),
        __FARM_DEPLOYMENT_ID__: "one",
        dispatchEvent: vi.fn(),
      };
      const router = new Function(
        "window",
        "farmClientRuntime",
        "isFarmCurrentPage",
        "createClientCancellation",
        "createFarmDeploymentRequestHeaders",
        "isFarmDeploymentMismatchResponse",
        "createFarmDeploymentMismatchError",
        "getFarmIslandValueHeaders",
        "toFarmPageNavigationURL",
        `
        ${generateUniversalRouterStateRuntime()}
        const isFarmExternalNavigationURL = () => false;
        const isFarmDocsPath = () => false;
        const isFarmLocaleChange = (url) => url.pathname.startsWith("/fr");
        const prefetchFarmClientRouteTable = () => {};
        return ({${generateUniversalRouterStateProperties()} prefetchCache: new Map(), ${methods[index]}${withPrefetch ? prefetchMethods[index] : ""}});
      `,
      )(
        window,
        createPluginlessClientRuntime(),
        isFarmCurrentPage,
        createClientCancellation,
        createFarmDeploymentRequestHeaders,
        isFarmDeploymentMismatchResponse,
        createFarmDeploymentMismatchError,
        getFarmIslandValueHeaders,
        toFarmPageNavigationURL,
      );
      const requests: Array<{
        resolve(response: Response): void;
        reject(error: Error): void;
        options: RequestInit;
      }> = [];
      const fetch = vi.fn(
        (_url, options) =>
          new Promise<Response>((resolve, reject) => requests.push({ resolve, reject, options })),
      );
      vi.stubGlobal("fetch", fetch);
      const page = (
        url = "/about",
        {
          prefetch = false,
          fresh = false,
          signal,
          intercept,
        }: { prefetch?: boolean; fresh?: boolean; signal?: AbortSignal; intercept?: string } = {},
      ) =>
        index === 1
          ? router.fetchPage(url, intercept, fresh, !prefetch, signal)
          : router.fetchPage(url, fresh, !prefetch, signal);
      return { router, window, requests, fetch, page };
    }

    it("still accepts an explicit prefetch of the current page", async () => {
      const { router, fetch, requests } = setup(true);
      const pending = router.prefetch("/");
      expect(fetch).toHaveBeenCalledTimes(1);
      requests[0].resolve(html("home"));
      await pending;
    });

    it.each([
      [false, "/about/", "/about"],
      [true, "/about", "/about/"],
    ])("with trailingSlash %s, warms %s at %s", async (trailingSlash, href, requested) => {
      const { router, fetch, requests } = setup(true);
      setFarmTrailingSlashPreference(trailingSlash);
      const pending = router.prefetch(href);
      expect(fetch.mock.calls[0][0]).toBe(requested);
      requests[0].resolve(html("about"));
      await pending;
    });

    it("leaves a page in another locale to its document load", () => {
      const { router, fetch } = setup(true);
      expect(router.prefetch("/fr/about")).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
    });

    it("warms a link back to the outgoing page once navigation settles", async () => {
      const { router, window, fetch, requests } = setup(true);
      vi.stubGlobal("window", window);
      const navigation = router.startNavigation(null, new URL("http://farm.test/about"), "push");
      const back = prefetchFarmLink(router, "/");
      expect(fetch).not.toHaveBeenCalled();
      window.location.pathname = "/about";
      router.finishNavigation(navigation);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      expect(fetch.mock.calls[0][0]).toBe("/");
      requests[0].resolve(html("home"));
      await back;
    });

    it("skips the outgoing link when a cancelled navigation leaves the page in place", async () => {
      const { router, window, fetch } = setup(true);
      vi.stubGlobal("window", window);
      const navigation = router.startNavigation(null, new URL("http://farm.test/about"), "push");
      const back = prefetchFarmLink(router, "/");
      expect(router.navigationListeners.size).toBe(1);
      router.cancelActiveNavigation();
      await back;
      expect(navigation.controller.signal.aborted).toBe(true);
      expect(router.navigationListeners.size).toBe(0);
      expect(fetch).not.toHaveBeenCalled();
    });

    it("skips named and empty fragments of the current page when prefetching", async () => {
      const { router, window, fetch } = setup(true);
      window.location.href = "https://app.test/about?tab=one#old";
      const named = router.prefetch("/about?tab=one#section");
      const empty = router.prefetch("/about?tab=one#");
      expect(fetch).not.toHaveBeenCalled();
      await Promise.all([named, empty]);
    });

    it("shares pending HTML, releases the record, and reuses the completed prefetch", async () => {
      const { page, requests, fetch, router } = setup();
      const preload = page("/about", { prefetch: true });
      const navigation = page();
      expect(fetch).toHaveBeenCalledTimes(1);
      requests[0].resolve(html("about"));
      expect(await preload).toBe("about");
      expect(await navigation).toBe("about");
      expect(router.pendingPrefetches.size).toBe(0);
      expect(await page()).toBe("about");
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("waits for a navigation to settle, then skips the page it landed on", async () => {
      const { router, window, requests, fetch } = setup(true);
      const navigation = router.startNavigation(null, new URL("http://farm.test/about"), "push");
      // An intent timer for the link that was clicked, and a link on the incoming page.
      const clicked = router.prefetch("/about");
      const next = router.prefetch("/next");
      await Promise.resolve();
      expect(fetch).not.toHaveBeenCalled();
      window.location.pathname = "/about";
      router.finishNavigation(navigation);
      await clicked;
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      expect(requests).toHaveLength(1);
      requests[0].resolve(html("next"));
      await next;
      expect(router.navigationListeners.size).toBe(0);
    });

    it("keys a partial prefetch by the layouts on screen when it was made", async () => {
      const { page, requests, fetch, router } = setup();
      let chain = '["/docs"]';
      router.partialNavigationHeaders = () => ({ "X-Farm-Layout-Chain": chain });
      const headerOf = (request: (typeof requests)[number]) =>
        new Headers(request.options.headers).get("x-farm-layout-chain");

      const preload = page("/about", { prefetch: true });
      expect(headerOf(requests[0])).toBe('["/docs"]');
      requests[0].resolve(html("docs segment"));
      await preload;
      // The same layouts on screen: the navigation uses the prefetch.
      expect(await page()).toBe("docs segment");
      expect(fetch).toHaveBeenCalledTimes(1);

      // Other layouts on screen: a segment for them, not the stale one.
      chain = '["/blog"]';
      const navigation = page();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(headerOf(requests[1])).toBe('["/blog"]');
      requests[1].resolve(html("blog segment"));
      expect(await navigation).toBe("blog segment");

      // Back under the first layouts, the first entry still answers.
      chain = '["/docs"]';
      expect(await page()).toBe("docs segment");
      expect(fetch).toHaveBeenCalledTimes(2);

      // A refresh or a revalidation clears every variant of the path.
      router.clearPrefetchedPath("/about");
      chain = '["/blog"]';
      void page();
      expect(fetch).toHaveBeenCalledTimes(3);
    });

    it("asks for a whole document when partial navigation is off for a request", async () => {
      const { requests, router } = setup();
      router.partialNavigationHeaders = () => ({ "X-Farm-Layout-Chain": '["/docs"]' });
      void router.fetchPrefetchedDocument("/about", undefined, true, true, undefined, true, false);
      expect(new Headers(requests[0].options.headers).get("x-farm-layout-chain")).toBeNull();
    });

    it("cancels a waiting navigation without aborting its prefetch", async () => {
      const { page, requests, fetch, router } = setup();
      const preload = page("/about", { prefetch: true });
      const controller = new AbortController();
      const navigation = page("/about", { signal: controller.signal });
      controller.abort(new DOMException("superseded", "AbortError"));
      await expect(navigation).rejects.toMatchObject({ name: "AbortError" });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(requests[0].options.signal).toBeUndefined();
      requests[0].resolve(html("about"));
      await preload;
      expect(router.readFreshPrefetch("/about")).toBe("about");
    });

    it("retries failed prefetches for navigation and cleans up failed work", async () => {
      const { page, requests, fetch, router } = setup();
      const preload = page("/about", { prefetch: true });
      const failed = expect(preload).rejects.toThrow("offline");
      const navigation = page();
      requests[0].reject(new Error("offline"));
      await failed;
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      requests[1].resolve(html("retry"));
      expect(await navigation).toBe("retry");
      expect(router.pendingPrefetches.size).toBe(0);
    });

    it("refresh bypasses pending work and the old response cannot repopulate the cache", async () => {
      const { page, requests, fetch, router } = setup();
      const preload = page("/about", { prefetch: true });
      const fresh = page("/about", { fresh: true });
      expect(fetch).toHaveBeenCalledTimes(2);
      requests[1].resolve(html("fresh"));
      await fresh;
      requests[0].resolve(html("old"));
      await preload;
      expect(router.readFreshPrefetch("/about")).not.toBe("old");
      expect(router.pendingPrefetches.size).toBe(0);
    });

    it("cache clear prevents late prefetch writes", async () => {
      const { page, requests, router } = setup();
      const preload = page("/about", { prefetch: true });
      router.clearCache();
      requests[0].resolve(html("old"));
      await preload;
      expect(router.prefetchCache.size).toBe(0);
      expect(router.pendingPrefetches.size).toBe(0);
    });

    it("does not share work across deployment identities", async () => {
      const { page, requests, window, fetch } = setup();
      const preload = page("/about", { prefetch: true });
      window.__FARM_DEPLOYMENT_ID__ = "two";
      const navigation = page();
      expect(fetch).toHaveBeenCalledTimes(2);
      requests[1].resolve(html("new release"));
      requests[0].resolve(html("old release"));
      await Promise.all([preload, navigation]);
    });

    it("deduplicates simultaneous prefetches and releases failed HTTP responses", async () => {
      const { page, requests, fetch, router } = setup();
      const first = page("/about", { prefetch: true });
      const second = page("/about", { prefetch: true });
      const results = Promise.allSettled([first, second]);
      expect(fetch).toHaveBeenCalledTimes(1);
      requests[0].resolve(new Response("failed", { status: 500 }));
      expect((await results).map((result) => result.status)).toEqual(["rejected", "rejected"]);
      expect(router.pendingPrefetches.size).toBe(0);
      expect(router.prefetchCache.size).toBe(0);
      const retry = page("/about", { prefetch: true });
      requests[1].resolve(html("retry"));
      expect(await retry).toBe("retry");
    });

    it.each([
      ["an XML", "application/xml"],
      ["a JSON", "application/json"],
      ["a plain-text", "text/plain"],
      ["an untyped", null],
    ])(
      "hands %s response to the browser instead of caching it as page HTML",
      async (_kind, contentType) => {
        const { page, requests, fetch, router } = setup();
        const preload = page("/feed.xml", { prefetch: true });
        const navigation = page("/feed.xml");
        // A feed or file the router will not swap must not keep downloading.
        const cancel = vi.fn();
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("<rss></rss>"));
            controller.close();
          },
          cancel,
        });
        requests[0].resolve(
          new Response(body, { headers: contentType ? { "Content-Type": contentType } : {} }),
        );
        for (const result of await Promise.allSettled([preload, navigation])) {
          expect(result).toMatchObject({
            status: "rejected",
            reason: { name: "FarmNavigationRedirect" },
          });
        }
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(router.prefetchCache.size).toBe(0);
        expect(router.pendingPrefetches.size).toBe(0);
      },
    );

    it("a cleared record cannot remove a replacement prefetch or publish old HTML", async () => {
      const { page, requests, router } = setup();
      const old = page("/about", { prefetch: true });
      router.clearPrefetchedPath("/about");
      const replacement = page("/about", { prefetch: true });
      requests[0].resolve(html("old"));
      await old;
      expect(router.pendingPrefetches.size).toBe(1);
      expect(router.prefetchCache.size).toBe(0);
      requests[1].resolve(html("new"));
      await replacement;
      expect(router.pendingPrefetches.size).toBe(0);
      expect(router.readFreshPrefetch("/about")).toBe("new");
    });

    it("recovers deployment mismatches for waiting navigation, not background prefetch", async () => {
      const { page, requests, window, fetch } = setup();
      vi.stubGlobal(
        "CustomEvent",
        class {
          constructor(
            readonly type: string,
            readonly init: unknown,
          ) {}
        },
      );
      const preload = page("/about", { prefetch: true });
      const navigation = page();
      const result = Promise.allSettled([preload, navigation]);
      requests[0].resolve(
        new Response(null, {
          status: 409,
          headers: { "x-farm-deployment-id": "two", "x-farm-deployment-mismatch": "1" },
        }),
      );
      expect((await result).map((value) => value.status)).toEqual(["rejected", "rejected"]);
      expect(window.location.assign).toHaveBeenCalledExactlyOnceWith("/about");
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("does not start work for an already cancelled navigation", async () => {
      const { page, fetch } = setup();
      const controller = new AbortController();
      controller.abort();
      await expect(page("/about", { signal: controller.signal })).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(fetch).not.toHaveBeenCalled();
    });

    if (index === 1)
      it("keeps interception contexts separate", async () => {
        const { page, requests, fetch } = setup();
        const preload = page("/about", { prefetch: true });
        const navigation = page("/about", { intercept: "/gallery" });
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(new Headers(requests[1].options.headers).get("X-Farm-Intercept-From")).toBe(
          "/gallery",
        );
        requests[0].resolve(html("ordinary"));
        requests[1].resolve(html("intercepted"));
        expect(await preload).toBe("ordinary");
        expect(await navigation).toBe("intercepted");
      });
  });
}
