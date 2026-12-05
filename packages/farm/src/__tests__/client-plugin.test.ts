/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createClientPluginManager,
  type FarmClientPlugin,
  type FarmClientPluginRegistration,
  type FarmClientPluginRouter,
} from "../client/plugin";

function createRouter(): FarmClientPluginRouter {
  return {
    async navigate() {},
    async prefetch() {},
  };
}

function createManager(registrations: FarmClientPluginRegistration[]) {
  return createClientPluginManager(registrations, {
    router: createRouter(),
    isDev: true,
    window,
  });
}

describe("client plugin lifecycle", () => {
  afterEach(async () => {
    window.dispatchEvent(new Event("pagehide"));
    await Promise.resolve();
    document.querySelectorAll("[data-farm-runtime-error-overlay]").forEach((element) => {
      element.remove();
    });
    vi.restoreAllMocks();
  });

  it("runs ordered hydration and navigation hooks with private state", async () => {
    const calls: string[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 1;
    });

    const registration = (name: string, enforce?: "pre" | "post") => ({
      name,
      enforce,
      definition: {
        setup() {
          calls.push(`${name}:setup`);
          return { name };
        },
        hydration: {
          before({ state }) {
            calls.push(`${state.name}:hydrate:before`);
          },
          after({ state }) {
            calls.push(`${state.name}:hydrate:after`);
          },
        },
        navigation: {
          before({ state }) {
            calls.push(`${state.name}:navigate:before`);
          },
          loaded({ state }) {
            calls.push(`${state.name}:navigate:loaded`);
          },
          resolved({ state }) {
            calls.push(`${state.name}:navigate:resolved`);
          },
          rendered({ state }) {
            calls.push(`${state.name}:navigate:rendered`);
          },
        },
        close({ state }) {
          calls.push(`${state.name}:close`);
        },
      } as FarmClientPlugin<{ name: string }>,
    });

    const manager = createManager([
      registration("normal"),
      registration("post", "post"),
      registration("pre", "pre"),
    ]);
    await manager.start();

    const hydration = await manager.beginHydration({
      container: document.body,
      mode: "hydrate",
    });
    await manager.completeHydration(hydration);

    const navigation = await manager.beginNavigation({
      from: "/",
      to: "/products",
      action: "push",
    });
    await manager.markNavigationLoaded(navigation);
    await manager.resolveNavigation(navigation);
    await manager.scheduleNavigationRendered(navigation);
    await manager.close("manual");

    expect(calls).toEqual([
      "pre:setup",
      "normal:setup",
      "post:setup",
      "pre:hydrate:before",
      "normal:hydrate:before",
      "post:hydrate:before",
      "pre:hydrate:after",
      "normal:hydrate:after",
      "post:hydrate:after",
      "pre:navigate:before",
      "normal:navigate:before",
      "post:navigate:before",
      "pre:navigate:loaded",
      "normal:navigate:loaded",
      "post:navigate:loaded",
      "pre:navigate:resolved",
      "normal:navigate:resolved",
      "post:navigate:resolved",
      "pre:navigate:rendered",
      "normal:navigate:rendered",
      "post:navigate:rendered",
      "post:close",
      "normal:close",
      "pre:close",
    ]);
  });

  it("passes frozen public data to the inline client lifecycle", async () => {
    const received: unknown[] = [];
    const publicData = { projectId: "storefront" };
    const manager = createManager([
      {
        name: "analytics",
        public: publicData,
        definition: {
          setup(event) {
            received.push(
              event.public,
              Object.isFrozen(event.public),
              event.plugin.name,
              event.isDev,
            );
          },
        },
      },
    ]);

    await manager.start();

    expect(received).toEqual([publicData, true, "analytics", true]);
  });

  it("does not re-enter startup when setup reports an error", async () => {
    const calls: string[] = [];
    const failure = new Error("setup diagnostic");
    let manager: ReturnType<typeof createManager>;

    manager = createManager([
      {
        name: "reporter",
        enforce: "pre",
        definition: {
          error({ error, phase }) {
            calls.push(`${phase}:${error === failure}`);
          },
        },
      },
      {
        name: "diagnostic",
        definition: {
          async setup() {
            calls.push("setup");
            await manager.reportError(failure, "setup:diagnostic");
          },
        },
      },
    ]);

    await manager.start();

    expect(calls).toEqual(["setup", "setup:diagnostic:true"]);
    expect(manager.getPlugins()).toEqual([
      { name: "reporter", version: undefined },
      { name: "diagnostic", version: undefined },
    ]);
  });

  it("aborts superseded navigation sessions", async () => {
    const loaded: string[] = [];
    const manager = createManager([
      {
        name: "navigation-observer",
        definition: {
          navigation: {
            loaded({ to }) {
              loaded.push(to.pathname);
            },
          },
        },
      },
    ]);

    const first = await manager.beginNavigation({
      to: "/first",
      action: "push",
    });
    const second = await manager.beginNavigation({
      to: "/second",
      action: "replace",
    });
    await manager.markNavigationLoaded(first);
    await manager.markNavigationLoaded(second);

    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(loaded).toEqual(["/second"]);
  });

  it("cancels the active navigation session explicitly", async () => {
    const manager = createManager([]);
    const navigation = await manager.beginNavigation({
      to: "/account",
      action: "push",
    });

    manager.cancelNavigation(navigation, "document-navigation");

    expect(navigation.signal.aborted).toBe(true);
    expect(navigation.signal.reason).toBe("document-navigation");
  });

  it("isolates failed hooks and reports them to sibling plugins", async () => {
    const calls: string[] = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("analytics unavailable");
    const manager = createManager([
      {
        name: "broken",
        definition: {
          navigation: {
            before() {
              throw failure;
            },
          },
        },
      },
      {
        name: "reporter",
        definition: {
          navigation: {
            before() {
              calls.push("continued");
            },
          },
          error({ error, phase }) {
            calls.push(`${phase}:${error === failure}`);
          },
        },
      },
    ]);

    await manager.beginNavigation({ to: "/account", action: "push" });

    expect(calls).toEqual(["plugin:navigation.before:true", "continued"]);
  });

  it("reports navigation failures without running resolved hooks", async () => {
    const calls: string[] = [];
    const failure = new Error("route chunk failed");
    const manager = createManager([
      {
        name: "errors",
        definition: {
          navigation: {
            resolved() {
              calls.push("resolved");
            },
            error({ error }) {
              calls.push(error === failure ? "navigation-error" : "unexpected");
            },
          },
          error({ phase }) {
            calls.push(phase);
          },
        },
      },
    ]);

    const navigation = await manager.beginNavigation({
      to: "/broken",
      action: "push",
    });
    await manager.failNavigation(navigation, failure);

    expect(calls).toEqual(["navigation-error", "navigation"]);
  });

  it("shows unexpected browser failures in development without requiring an error plugin", async () => {
    const manager = createManager([]);
    await manager.start();

    const event = new ErrorEvent("error", {
      error: new Error("Unexpected client render failure"),
      message: "Unexpected client render failure",
      filename: "http://localhost/src/app.tsx",
      lineno: 17,
      colno: 9,
    });
    window.dispatchEvent(event);
    await Promise.resolve();

    const host = document.querySelector<HTMLElement>("[data-farm-runtime-error-overlay]");
    expect(host?.hidden).toBe(false);
    expect(host?.shadowRoot?.querySelector("[data-farm-runtime-error-message]")?.textContent).toBe(
      "Unexpected client render failure",
    );

    await manager.close();
    expect(document.querySelector("[data-farm-runtime-error-overlay]")).toBeNull();
  });

  it("keeps ResizeObserver loop notices out of the overlay but still reports them", async () => {
    const phases: string[] = [];
    const manager = createManager([
      {
        name: "test:errors",
        definition: {
          error({ phase }) {
            phases.push(phase);
          },
        },
      },
    ]);
    await manager.start();

    for (const message of [
      "ResizeObserver loop completed with undelivered notifications.",
      "ResizeObserver loop limit exceeded",
    ]) {
      window.dispatchEvent(new ErrorEvent("error", { message }));
    }
    await Promise.resolve();
    expect(document.querySelector("[data-farm-runtime-error-overlay]")?.hidden ?? true).toBe(true);
    expect(phases).toEqual(["window", "window"]);

    // An app that throws an Error with the same message is a real failure.
    const thrown = new Error("ResizeObserver loop completed with undelivered notifications.");
    window.dispatchEvent(new ErrorEvent("error", { error: thrown, message: thrown.message }));
    await Promise.resolve();
    expect(document.querySelector<HTMLElement>("[data-farm-runtime-error-overlay]")?.hidden).toBe(
      false,
    );

    await manager.close();
  });

  it("does not install the runtime error overlay in production", async () => {
    const error = vi.fn();
    const manager = createClientPluginManager([{ name: "monitoring", definition: { error } }], {
      router: createRouter(),
      isDev: false,
      isProd: true,
      window,
    });
    await manager.start();

    await manager.reportError(new Error("Production failure"), "window");
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("Browser failure") }));
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(2));

    expect(document.querySelector("[data-farm-runtime-error-overlay]")).toBeNull();
    const remove = vi.spyOn(window, "removeEventListener");
    await manager.close();
    expect(remove).toHaveBeenCalledWith("error", expect.any(Function));
    expect(remove).toHaveBeenCalledWith("unhandledrejection", expect.any(Function));
    await manager.reportError(new Error("Closed runtime"), "window");
    expect(error).toHaveBeenCalledTimes(2);
  });

  it("carries refresh and viewTransition from beginNavigation onto the session", async () => {
    const manager = createManager([]);
    await manager.start();

    const refresh = await manager.beginNavigation({
      to: "/products",
      action: "replace",
      refresh: true,
    });
    expect(refresh.refresh).toBe(true);
    expect(refresh.viewTransition).toBeUndefined();

    const viewTransition = await manager.beginNavigation({
      to: "/gallery",
      action: "push",
      viewTransition: "auto",
    });
    expect(viewTransition.refresh).toBeUndefined();
    expect(viewTransition.viewTransition).toBe("auto");
    // The new navigation supersedes the refresh: its signal aborts.
    expect(refresh.signal.aborted).toBe(true);

    await manager.close("manual");
  });
});

describe("client plugin performance observers", () => {
  it("observes event entries with a 40 ms duration threshold", async () => {
    const observed: unknown[] = [];
    class FakePerformanceObserver {
      static supportedEntryTypes = [
        "navigation",
        "paint",
        "largest-contentful-paint",
        "layout-shift",
        "event",
      ];

      constructor(_callback: unknown) {}

      observe(options: unknown): void {
        observed.push(options);
      }

      disconnect(): void {}
    }

    const globalScope = globalThis as unknown as Record<string, unknown>;
    const previous = globalScope.PerformanceObserver;
    globalScope.PerformanceObserver = FakePerformanceObserver;
    try {
      const manager = createManager([
        {
          name: "vitals",
          definition: { performance() {} } as FarmClientPlugin,
        },
      ]);
      await manager.start();

      // The default 104 ms event threshold hides the interactions INP
      // measures; 40 ms keeps them visible. The other entry types observe
      // with no threshold.
      expect(observed).toContainEqual({
        type: "event",
        buffered: true,
        durationThreshold: 40,
      });
      expect(observed).toContainEqual({ type: "layout-shift", buffered: true });
      expect(observed).toContainEqual({ type: "largest-contentful-paint", buffered: true });
      await manager.close("manual");
    } finally {
      if (previous === undefined) delete globalScope.PerformanceObserver;
      else globalScope.PerformanceObserver = previous;
    }
  });
});
