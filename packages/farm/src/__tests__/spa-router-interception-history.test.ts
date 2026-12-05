/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { SPARouter } from "../client/spa-router";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("loads a reloaded entry that was opened as a modal as a page from then on", async () => {
  // The modal's entry, reloaded: its state survives the document load.
  window.history.replaceState(
    {
      path: "/login",
      __farmHistoryIndex: 1,
      __farmHistoryKey: "modal",
      __farmInterceptFrom: "/feed",
    },
    "",
    "/login",
  );
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ props: {}, modulePath: "/src/app/page.tsx", metadata: {} })),
  );
  const router = new SPARouter({ scrollRestoration: false });
  const render = vi.fn(async () => {});
  router.setNavigationHandler(render);
  try {
    expect(window.history.state).toEqual({
      path: "/login",
      __farmHistoryIndex: 1,
      __farmHistoryKey: "modal",
    });

    // Back from /feed renders /login as the page it was loaded as, not as /feed's modal.
    await router.navigate("/feed");
    const back = new Promise((resolve) =>
      window.addEventListener("popstate", resolve, { once: true }),
    );
    window.history.back();
    await back;
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));
    const [url, init] = vi.mocked(fetch).mock.calls.at(-1)!;
    expect(new URL(String(url), window.location.origin).searchParams.get("path")).toBe("/login");
    expect(new Headers((init as RequestInit).headers).get("X-Farm-Intercept-From")).toBeNull();
  } finally {
    router.destroy();
  }
});

// The dev server's slot selector for `feed/@modal/(..)login` and `feed/@modal/(.)photo/[id]`: it
// intercepts a request from a page under /feed.
function servePageData(url: string | URL | Request, init?: RequestInit) {
  const path = new URL(String(url), window.location.origin).searchParams.get("path") ?? "";
  const from = new Headers(init?.headers).get("X-Farm-Intercept-From");
  const intercepted =
    (path === "/login" || path.startsWith("/feed/photo/")) &&
    from !== null &&
    (from === "/feed" || from.startsWith("/feed/"));
  return Response.json({
    props: {},
    modulePath: "/src/app/page.tsx",
    metadata: {},
    ...(intercepted ? { interception: { from, slots: ["modal"] } } : {}),
  });
}

function interceptFromHeaders(): Array<string | null> {
  return vi
    .mocked(fetch)
    .mock.calls.map(([, init]) => new Headers(init?.headers).get("X-Farm-Intercept-From"));
}

it("keeps a modal open on refresh(), fetched from the page it was opened over", async () => {
  window.history.replaceState(null, "", "/feed");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => servePageData(url, init)),
  );
  const router = new SPARouter({ scrollRestoration: false });
  router.setNavigationHandler(vi.fn(async () => {}));
  try {
    await router.navigate("/login");
    expect(window.history.state).toMatchObject({ __farmInterceptFrom: "/feed" });

    await router.refresh();
    expect(interceptFromHeaders()).toEqual(["/feed", "/feed"]);
    expect(window.location.pathname).toBe("/login");
    expect(window.history.state).toMatchObject({ __farmInterceptFrom: "/feed" });
  } finally {
    router.destroy();
  }
});

it("refreshes a page as a page, though an intercepting route could open its URL", async () => {
  // /feed/photo/1 loaded as a document: `(.)photo/[id]` opens it only from a link under /feed.
  window.history.replaceState(null, "", "/feed/photo/1");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => servePageData(url, init)),
  );
  const router = new SPARouter({ scrollRestoration: false });
  router.setNavigationHandler(vi.fn(async () => {}));
  try {
    await router.refresh();
    expect(interceptFromHeaders()).toEqual([null]);
    expect(window.history.state).not.toHaveProperty("__farmInterceptFrom");
  } finally {
    router.destroy();
  }
});
