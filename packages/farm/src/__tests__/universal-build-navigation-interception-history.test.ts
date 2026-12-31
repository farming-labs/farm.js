// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFarmNavigationScroll } from "../client/hash-target";
import { runFarmNavigationDelegates } from "../client/navigation-delegate";
import {
  generateUniversalRouterStateProperties,
  generateUniversalRouterStateRuntime,
} from "../nitro/universal-build";
import { isFarmRouteActive, matchFarmRoute } from "../router";

// The navigate method and interception matcher the production client entry with client
// components ships, run as emitted.
const source = readFileSync(new URL("../nitro/universal-build.ts", import.meta.url), "utf8");
const navigations = [...source.matchAll(/ {2}navigate: async function\([^]*?\n {2}},/g)].map(
  ([method]) => method,
);
const refreshes = [
  ...source.matchAll(/ {2}refresh: function\(options = \{\}\) \{[^]*?\n {2}},/g),
].map(([method]) => method);
const interceptStart = source.indexOf("function matchInterceptedRouteSlot(pathname, from) {");
const clientMatcher = source.slice(
  source.lastIndexOf("function matchesRoutePrefix(pathname, pattern) {", interceptStart),
  source.indexOf("/*farm-router-end*/", interceptStart),
);
const findClientRouteSlotStart = source.indexOf("function findClientRouteSlot(slot) {");
const findClientRouteSlot = source.slice(
  findClientRouteSlotStart,
  source.indexOf("\n}\n", findClientRouteSlotStart) + 2,
);

afterEach(() => vi.unstubAllGlobals());

// `feed/@modal/(..)login`: /login opens as a modal over /feed.
const loginModal = {
  name: "modal",
  ownerPattern: "/feed",
  pattern: "/login",
  containerId: "__farm_slot_modal_feed__",
  interception: true,
  fallback: false,
};

type Slot = typeof loginModal;

// The server intercepts /login for a request from under /feed, as its slot selector does.
function serveLoginModal(url: string, interceptFrom?: string): Slot[] {
  return url === "/login" && interceptFrom && isFarmRouteActive("/feed", interceptFrom)
    ? [loginModal]
    : [];
}

function setup(
  start: string,
  options: {
    clientSlots?: Slot[];
    serve?: (url: string, interceptFrom?: string) => Array<Slot & { props?: object }>;
    /** Keep the modal a render opened on screen, as the emitted runtime does. */
    tracksInterception?: boolean;
  } = {},
) {
  const { clientSlots = [loginModal], serve = serveLoginModal, tracksInterception } = options;
  const location = new URL(`https://example.test${start}`);
  const entries = [{ url: location.href, state: null as unknown }];
  const window = {
    location: {
      get href() {
        return location.href;
      },
      get origin() {
        return location.origin;
      },
      get pathname() {
        return location.pathname;
      },
      get search() {
        return location.search;
      },
      get hash() {
        return location.hash;
      },
      assign: vi.fn(),
      replace: vi.fn(),
      reload: vi.fn(),
    },
    history: {
      get state() {
        return entries.at(-1)!.state;
      },
      pushState: vi.fn((state: unknown, _title: string, url: URL | string) => {
        location.href = new URL(url, location.href).href;
        entries.push({ url: location.href, state });
      }),
      replaceState: vi.fn((state: unknown, _title: string, url: URL | string) => {
        location.href = new URL(url, location.href).href;
        entries[entries.length - 1] = { url: location.href, state };
      }),
    },
    dispatchEvent: vi.fn(),
    scrollTo: vi.fn(),
  };
  const runtime = {
    beginNavigation: vi.fn(async () => ({ signal: new AbortController().signal })),
    cancelNavigation: vi.fn(),
    failNavigation: vi.fn(),
    markNavigationLoaded: vi.fn(),
    resolveNavigation: vi.fn(),
    scheduleNavigationRendered: vi.fn(),
  };
  const renderRouteInterception = vi.fn(
    (_slot: unknown, registration: { Component?: unknown } | undefined) =>
      Boolean(registration?.Component),
  );
  const clearRouteInterception = vi.fn();
  const fetchPage = vi.fn(async (url: string, interceptFrom?: string) =>
    JSON.stringify({ slots: serve(url, interceptFrom) }),
  );
  const router = new Function(
    "window",
    "document",
    "farmClientRuntime",
    "runFarmNavigationDelegates",
    "clientRouteSlots",
    "isFarmRouteActive",
    "matchFarmRoute",
    "renderSlot",
    "clearInterception",
    "tracksInterception",
    "createFarmNavigationScroll",
    `
      const isFarmExternalNavigationURL = (url, origin) => url.origin !== origin;
      const isFarmBlockedNavigationURL = () => false;
      const isFarmDocsPath = () => false;
      const isFarmLocaleChange = () => false;
      const addFarmHoistedTags = async (html) => html;
      const requireFarmSameDocumentHTML = () => {};
      const hasHydratableLayout = () => false;
      const toFarmPageNavigationURL = (url) => url;
      const matchRoute = () => null;
      const loadFarmClientRouteTable = () => null;
      const cancelPendingPageHydration = () => {};
      const getFarmRoutePathname = (pathname) => pathname;
      let activeRouteInterception = null;
      const clearRouteInterception = (destination) => {
        if (!activeRouteInterception) return false;
        const active = activeRouteInterception;
        activeRouteInterception = null;
        clearInterception(destination);
        return destination === active.from;
      };
      const renderRouteInterception = (slot, registration, from, doc) => {
        const rendered = renderSlot(slot, registration, from, doc);
        if (rendered && tracksInterception) activeRouteInterception = { from };
        return rendered;
      };
      class DOMParser { parseFromString(text) { return JSON.parse(text); } }
      const readFarmDocumentPayload = async (doc) => ({ page: {}, slots: doc.slots });
      ${clientMatcher}
      ${findClientRouteSlot}
      let currentPathname = null;
      ${generateUniversalRouterStateRuntime()}
      return ({
        ${generateUniversalRouterStateProperties()}
        prefetchCache: new Map(),
        ${navigations[1]}
        ${refreshes[1]}
        saveScrollPosition() {},
        restoreScrollPosition() {},
      });
    `,
  )(
    window,
    {},
    runtime,
    runFarmNavigationDelegates,
    clientSlots.map((slot) => ({ Component: () => null, ...slot })),
    isFarmRouteActive,
    matchFarmRoute,
    renderRouteInterception,
    clearRouteInterception,
    tracksInterception === true,
    createFarmNavigationScroll,
  );
  router.fetchPage = fetchPage;
  router.currentPath = start;
  router.swapContent = vi.fn(async () => true);
  // The browser's Back and Forward: the entry becomes current before popstate fires.
  const forwardEntries: typeof entries = [];
  const back = () => {
    forwardEntries.push(entries.pop()!);
    location.href = entries.at(-1)!.url;
    return entries.at(-1)!.state;
  };
  const forward = () => {
    entries.push(forwardEntries.pop()!);
    location.href = entries.at(-1)!.url;
    return entries.at(-1)!.state;
  };
  const pop = (popState: unknown) =>
    router.navigate(location.href, { action: "pop", scroll: false, popState });
  return {
    router,
    window,
    entries,
    back,
    forward,
    pop,
    renderRouteInterception,
    clearRouteInterception,
    fetchPage,
  };
}

describe("production Back and Forward to an intercepting route's target", () => {
  it("renders the page for an entry that was loaded as a page, not the modal", async () => {
    const { router, back, pop, renderRouteInterception, fetchPage } = setup("/login");
    await router.navigate("/feed");
    expect(router.swapContent).toHaveBeenCalledTimes(1);

    // /login was a document load: Back from /feed must not open it as /feed's modal.
    await pop(back());
    expect(renderRouteInterception).not.toHaveBeenCalled();
    expect(fetchPage.mock.calls.map(([url, from]) => [url, from])).toEqual([
      ["/feed", undefined],
      ["/login", undefined],
    ]);
    expect(router.swapContent).toHaveBeenCalledTimes(2);
  });

  it("restores the modal for an entry opened as one, from the page it was opened over", async () => {
    const { router, entries, back, forward, pop, renderRouteInterception, fetchPage } =
      setup("/feed");
    await router.navigate("/login");
    expect(renderRouteInterception).toHaveBeenCalledTimes(1);
    expect(entries.at(-1)!.state).toMatchObject({ __farmInterceptFrom: "/feed" });

    // Back to /feed closes the modal; Forward opens it again over /feed.
    await pop(back());
    expect(fetchPage.mock.calls.at(-1)!.slice(0, 2)).toEqual(["/feed", undefined]);
    await pop(forward());
    expect(renderRouteInterception).toHaveBeenCalledTimes(2);
    expect(fetchPage.mock.calls.at(-1)!.slice(0, 2)).toEqual(["/login", "/feed"]);

    // A page opened from the modal is a page: its entry doesn't inherit the modal's origin.
    await router.navigate("/about");
    expect(entries.at(-1)!.state).not.toHaveProperty("__farmInterceptFrom");
  });

  it("loads a reloaded entry that was opened as a modal as a page from then on", async () => {
    const { router, window, entries } = setup("/login");
    // The modal's entry, reloaded: its state survives the document load.
    entries[0]!.state = {
      path: "/login",
      __farmHistoryIndex: 1,
      __farmHistoryKey: "modal",
      __farmInterceptFrom: "/feed",
    };
    router.initializeHistory();
    expect(window.history.replaceState).toHaveBeenCalledTimes(1);
    const [state] = window.history.replaceState.mock.calls[0]! as unknown as [object];
    expect(state).toEqual({ path: "/login", __farmHistoryIndex: 1, __farmHistoryKey: "modal" });
    expect(router.currentHistoryState).toBe(state);
  });

  it("mounts the intercepting slot the server selected, not the client's first match", async () => {
    const photoModal = (pattern: string) => ({
      ...loginModal,
      pattern,
      containerId: "__farm_slot_modal_feed__",
    });
    // The client table lists [id] first; the server ranks the static "new" above it.
    const byId = photoModal("/feed/photo/[id]");
    const create = photoModal("/feed/photo/new");
    const { router, renderRouteInterception, entries } = setup("/feed", {
      clientSlots: [byId, create],
      serve: (url, interceptFrom) =>
        url === "/feed/photo/new" && interceptFrom ? [{ ...create, props: { params: {} } }] : [],
    });

    await router.navigate("/feed/photo/new");
    expect(renderRouteInterception).toHaveBeenCalledTimes(1);
    const [slot, registration] = renderRouteInterception.mock.calls[0]! as unknown as [Slot, Slot];
    expect(slot.pattern).toBe("/feed/photo/new");
    expect(registration.pattern).toBe("/feed/photo/new");
    expect(entries.at(-1)!.state).toMatchObject({ __farmInterceptFrom: "/feed" });
  });

  it("renders the page when the server selects a slot this client doesn't know", async () => {
    const unknown = { ...loginModal, pattern: "/feed/photo/[slug]" };
    const { router, renderRouteInterception } = setup("/feed", {
      clientSlots: [{ ...loginModal, pattern: "/feed/photo/[id]" }],
      serve: (url, interceptFrom) => (url === "/feed/photo/1" && interceptFrom ? [unknown] : []),
    });

    await router.navigate("/feed/photo/1");
    expect(renderRouteInterception).not.toHaveBeenCalled();
    expect(router.swapContent).toHaveBeenCalledTimes(1);
  });
});

describe("production refresh() of an intercepting route's target", () => {
  it("keeps a modal open, fetched again from the page it was opened over", async () => {
    const { router, entries, renderRouteInterception, fetchPage } = setup("/feed");
    await router.navigate("/login");
    expect(renderRouteInterception).toHaveBeenCalledTimes(1);

    await router.refresh();
    expect(renderRouteInterception).toHaveBeenCalledTimes(2);
    // A refresh skips the prefetched copy.
    expect(fetchPage.mock.calls.at(-1)!.slice(0, 3)).toEqual(["/login", "/feed", true]);
    expect(router.swapContent).not.toHaveBeenCalled();
    expect(entries).toHaveLength(2);
    expect(entries.at(-1)!.state).toMatchObject({ __farmInterceptFrom: "/feed" });
  });

  it("leaves the modal on screen until its new render replaces it", async () => {
    const { router, renderRouteInterception, clearRouteInterception, fetchPage } = setup("/feed", {
      tracksInterception: true,
    });
    await router.navigate("/login");

    let clearedBeforeResponse: number | undefined;
    fetchPage.mockImplementationOnce(async (url, interceptFrom) => {
      clearedBeforeResponse = clearRouteInterception.mock.calls.length;
      return JSON.stringify({ slots: serveLoginModal(url, interceptFrom) });
    });
    await router.refresh();
    expect(clearedBeforeResponse).toBe(0);
    expect(clearRouteInterception).toHaveBeenCalledTimes(1);
    expect(renderRouteInterception).toHaveBeenCalledTimes(2);
    expect(clearRouteInterception.mock.invocationCallOrder[0]).toBeLessThan(
      renderRouteInterception.mock.invocationCallOrder[1]!,
    );
  });

  it("refreshes a page as a page, though an intercepting route could open its URL", async () => {
    // /feed/photo/1 loaded as a document: `(.)photo/[id]` opens it only from a link under /feed.
    const photoModal = { ...loginModal, pattern: "/feed/photo/[id]" };
    const { router, entries, renderRouteInterception, fetchPage } = setup("/feed/photo/1", {
      clientSlots: [photoModal],
      serve: (url, interceptFrom) =>
        url === "/feed/photo/1" && interceptFrom && isFarmRouteActive("/feed", interceptFrom)
          ? [photoModal]
          : [],
    });

    await router.refresh();
    expect(renderRouteInterception).not.toHaveBeenCalled();
    expect(fetchPage.mock.calls.map(([url, from]) => [url, from])).toEqual([
      ["/feed/photo/1", undefined],
    ]);
    expect(router.swapContent).toHaveBeenCalledTimes(1);
    expect(entries.at(-1)!.state).not.toHaveProperty("__farmInterceptFrom");
  });
});
