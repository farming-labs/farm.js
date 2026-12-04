/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPARouter } from "../client/spa-router";
import type { FarmClientPluginManager } from "../client/plugin";
import { createFarmPageDataRedirectResponse } from "../navigation/page-data-redirect";

const routers: SPARouter[] = [];

function createRouter() {
  const router = new SPARouter({ scrollRestoration: false });
  routers.push(router);
  const rendered: string[] = [];
  router.setNavigationHandler(async (data) => {
    rendered.push(data.modulePath);
  });
  return { router, rendered };
}

function pageData(path: string): Response {
  return Response.json({ props: {}, modulePath: `/src/app${path}/page.tsx` });
}

async function settle(assertion: () => void): Promise<void> {
  let error: unknown;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      assertion();
      return;
    } catch (caught) {
      error = caught;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  throw error;
}

interface SessionRecord {
  id: string;
  controller: AbortController;
}

/**
 * A plugin manager stand-in that records what the router passes to
 * `beginNavigation` and aborts the session's signal on `cancelNavigation`,
 * the way the real manager does.
 */
function createPluginManager() {
  const calls: string[] = [];
  const sessions = new Map<string, SessionRecord>();
  let sequence = 0;
  const manager = {
    async beginNavigation(input: {
      to: URL | string;
      refresh?: boolean;
      viewTransition?: boolean | "auto";
    }) {
      const controller = new AbortController();
      const session = {
        id: `navigation:${++sequence}`,
        signal: controller.signal,
      };
      sessions.set(session.id, { id: session.id, controller });
      calls.push(
        `before:${new URL(String(input.to)).pathname} refresh:${String(input.refresh)} viewTransition:${String(input.viewTransition)}`,
      );
      return session;
    },
    async markNavigationLoaded() {
      calls.push("loaded");
    },
    async resolveNavigation() {
      calls.push("resolved");
    },
    scheduleNavigationRendered: () => Promise.resolve(),
    async failNavigation() {
      calls.push("error");
    },
    cancelNavigation(session: { id: string }, reason: unknown) {
      calls.push(`cancel:${session.id}:${String(reason)}`);
      sessions.get(session.id)?.controller.abort(reason);
    },
  };
  return { manager: manager as unknown as FarmClientPluginManager, calls };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/settings");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

afterEach(() => {
  while (routers.length > 0) routers.pop()!.destroy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("SPA router plugin sessions", () => {
  it("aborts the plugin session when a hash link cancels an in-flight navigation", async () => {
    const { router, rendered } = createRouter();
    const { manager, calls } = createPluginManager();
    router.setClientPluginManager(manager);

    let releaseFetch!: (response: Response) => void;
    const fetchStarted = new Promise<void>((resolve) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const path = new URL(String(input), window.location.origin).searchParams.get("path")!;
          if (new URL(path, window.location.origin).pathname === "/target") {
            resolve();
            return new Promise<Response>((done) => {
              releaseFetch = done;
            });
          }
          return pageData(new URL(path, window.location.origin).pathname);
        }),
      );
    });

    const navigation = router.navigate("/target");
    await fetchStarted;
    // A hash link to the page on screen cancels the in-flight navigation.
    await router.navigate("/settings#missing");
    expect(calls).toContain("cancel:navigation:1:superseded");
    expect(window.location.hash).toBe("#missing");

    // The cancelled fetch resolving late must not render the target.
    releaseFetch(pageData("/target"));
    await navigation;
    await settle(() => expect(router.getNavigationState().state).toBe("idle"));
    expect(rendered).toEqual([]);
    expect(calls).not.toContain("loaded");
    expect(calls).not.toContain("resolved");
  });

  it("passes refresh and viewTransition through to beginNavigation", async () => {
    const { router } = createRouter();
    const { manager, calls } = createPluginManager();
    router.setClientPluginManager(manager);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), window.location.origin).searchParams.get("path")!;
        return pageData(new URL(path, window.location.origin).pathname);
      }),
    );

    await router.refresh();
    expect(calls).toContain("before:/settings refresh:true viewTransition:false");

    await router.navigate("/target", { viewTransition: true });
    expect(calls).toContain("before:/target refresh:false viewTransition:true");
    expect(window.location.pathname).toBe("/target");
  });

  it("reports a navigation that follows a redirect as a navigation, not a refresh", async () => {
    const { router } = createRouter();
    const { manager, calls } = createPluginManager();
    router.setClientPluginManager(manager);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), window.location.origin).searchParams.get("path")!;
        const { pathname } = new URL(path, window.location.origin);
        return pathname === "/old"
          ? createFarmPageDataRedirectResponse({ location: "/new", status: 307 })
          : pageData(pathname);
      }),
    );

    await router.navigate("/old");
    expect(window.location.pathname).toBe("/new");
    expect(calls).toContain("before:/old refresh:false viewTransition:false");
    expect(calls).toContain("before:/new refresh:false viewTransition:false");
  });

  it("does not abort a resolved plugin session on a later cancel", async () => {
    const { router } = createRouter();
    const { manager, calls } = createPluginManager();
    router.setClientPluginManager(manager);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), window.location.origin).searchParams.get("path")!;
        return pageData(new URL(path, window.location.origin).pathname);
      }),
    );

    await router.navigate("/target");
    expect(calls).toContain("resolved");
    // A hash click after the commit cancels nothing: the session's
    // `rendered` hook is still due, and scroll restoration restores there.
    await router.navigate("/target#missing");
    expect(calls.filter((call) => call.startsWith("cancel:"))).toEqual([]);
  });
});
