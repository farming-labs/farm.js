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
