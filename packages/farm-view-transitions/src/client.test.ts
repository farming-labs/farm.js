import { describe, expect, it, vi } from "vitest";
import { startViewTransitionsRuntime } from "./client.js";
import type { ResolvedViewTransitionsOptions, ViewTransitionsNavigationEvent } from "./types.js";

let sequence = 0;

function navigation(
  to: string,
  overrides: Partial<ViewTransitionsNavigationEvent> = {},
): ViewTransitionsNavigationEvent {
  const url = new URL(to, "http://localhost");
  return {
    id: `navigation:${++sequence}`,
    to: { href: url.href, pathname: url.pathname, search: url.search, hash: url.hash },
    action: "push",
    signal: new AbortController().signal,
    ...overrides,
  };
}

interface StartedTransition {
  /** The update callback the runtime passed to startViewTransition. */
  callback: () => Promise<void>;
  /** The promise the callback returned once invoked. */
  update: Promise<void> | undefined;
  updateCallbackDone: Promise<void>;
  /** Invoke the update callback, as the browser does after the old snapshot. */
  invoke(): void;
  skipTransition: ReturnType<typeof vi.fn>;
}

/**
 * A browser with a recording `document.startViewTransition`. Unlike the
 * real API the stub does NOT invoke the update callback: the test invokes
 * it, so the test controls exactly when the browser is ready for the
 * commit. `updateCallbackDone` follows the callback's promise once
 * invoked, and rejects when the transition is skipped first.
 */
function createBrowser({
  supported = true,
  reducedMotion = false,
  throwing = false,
}: { supported?: boolean; reducedMotion?: boolean; throwing?: boolean } = {}) {
  const started: StartedTransition[] = [];
  const startViewTransition = vi.fn((callback: () => Promise<void>) => {
    if (throwing) throw new Error("transitions unavailable");
    let resolveDone!: () => void;
    let rejectDone!: (error: unknown) => void;
    const updateCallbackDone = new Promise<void>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    const record: StartedTransition = {
      callback,
      update: undefined,
      updateCallbackDone,
      invoke() {
        record.update = callback();
        void record.update.then(resolveDone, rejectDone);
      },
      skipTransition: vi.fn(() => {
        rejectDone(new Error("transition skipped"));
      }),
    };
    started.push(record);
    return {
      updateCallbackDone,
      ready: Promise.resolve(),
      finished: Promise.resolve(),
      skipTransition: record.skipTransition,
    };
  });
  const fakeWindow = {
    document: supported ? { startViewTransition } : {},
    matchMedia: (query: string) => ({ matches: reducedMotion && query.includes("reduce") }),
  };
  return {
    started,
    startViewTransition,
    start(exclude: string[] = [], paths?: ResolvedViewTransitionsOptions["paths"]) {
      return startViewTransitionsRuntime(
        { exclude, ...(paths ? { paths } : {}) },
        fakeWindow as unknown as Window & typeof globalThis,
      );
    },
  };
}

/** Let queued promise continuations run. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function settled(update: Promise<void> | undefined): Promise<boolean> {
  let done = false;
  void update?.then(() => {
    done = true;
  });
  return flush().then(() => done);
}

describe("startViewTransitionsRuntime", () => {
  it("waits in loaded until the browser calls the update callback", async () => {
    const browser = createBrowser();
    const runtime = browser.start();
    const event = navigation("/next");

    const loaded = runtime.beginForNavigation(event);
    expect(browser.startViewTransition).toHaveBeenCalledTimes(1);
    let loadedDone = false;
    void loaded.then(() => {
      loadedDone = true;
    });
    await flush();
    // The router must not commit yet: the old snapshot is not taken.
    expect(loadedDone).toBe(false);
    await expect(settled(browser.started[0]!.update)).resolves.toBe(false);

    browser.started[0]!.invoke();
    await loaded;
    expect(loadedDone).toBe(true);
    // The transition itself still waits on the update promise.
    await expect(settled(browser.started[0]!.update)).resolves.toBe(false);

    runtime.finishForNavigation(event);
    await expect(settled(browser.started[0]!.update)).resolves.toBe(true);
  });

  it("does not complete a transition for a different navigation", async () => {
    const browser = createBrowser();
    const runtime = browser.start();
    const event = navigation("/next");

    const loaded = runtime.beginForNavigation(event);
    browser.started[0]!.invoke();
    await loaded;
    runtime.finishForNavigation(navigation("/other"));
    await expect(settled(browser.started[0]!.update)).resolves.toBe(false);

    runtime.finishForNavigation(event);
    await expect(settled(browser.started[0]!.update)).resolves.toBe(true);
  });

  it("is a no-op where the API is unsupported", async () => {
    const browser = createBrowser({ supported: false });
    const runtime = browser.start();
    const event = navigation("/next");

    await expect(runtime.beginForNavigation(event)).resolves.toBeUndefined();
    runtime.finishForNavigation(event);
    runtime.failForNavigation(event);
    expect(browser.started).toHaveLength(0);
  });

  it("respects prefers-reduced-motion", async () => {
    const browser = createBrowser({ reducedMotion: true });
    const runtime = browser.start();

    await expect(runtime.beginForNavigation(navigation("/next"))).resolves.toBeUndefined();
    expect(browser.startViewTransition).not.toHaveBeenCalled();
  });

  it("skips excluded routes and animates the rest", async () => {
    const browser = createBrowser();
    const runtime = browser.start(["/checkout", "/admin/[section]"]);

    await runtime.beginForNavigation(navigation("/checkout"));
    await runtime.beginForNavigation(navigation("/admin/users"));
    expect(browser.startViewTransition).not.toHaveBeenCalled();

    const loaded = runtime.beginForNavigation(navigation("/products"));
    browser.started[0]!.invoke();
    await loaded;
    expect(browser.startViewTransition).toHaveBeenCalledTimes(1);
  });

  it("matches exclude patterns against the matched route pattern when present", async () => {
    const browser = createBrowser();
    const runtime = browser.start(["/users/[id]", "/docs/[...slug]"]);

    await runtime.beginForNavigation(
      navigation("/users/123", { route: { pattern: "/users/[id]", params: { id: "123" } } }),
    );
    await runtime.beginForNavigation(
      navigation("/docs/a/b", { route: { pattern: "/docs/[...slug]", params: {} } }),
    );
    expect(browser.startViewTransition).not.toHaveBeenCalled();

    // A different route on the same path shape still animates.
    const loaded = runtime.beginForNavigation(
      navigation("/settings", { route: { pattern: "/settings", params: {} } }),
    );
    browser.started[0]!.invoke();
    await loaded;
    expect(browser.startViewTransition).toHaveBeenCalledTimes(1);
  });

  it("matches the app-relative path where the router supplies no route", async () => {
    // The development router and a production app without client components pass only the URL.
    // The patterns match what the routers that do pass a route match: the path below the base
    // path and the locale prefix.
    const browser = createBrowser();
    const runtime = browser.start(["/checkout"], {
      basePath: "/console",
      locales: ["en", "fr"],
      defaultLocale: "en",
      routing: "prefix-except-default",
    });

    // An excluded navigation resolves at once; one that animates waits for the browser.
    void runtime.beginForNavigation(navigation("/console/checkout"));
    void runtime.beginForNavigation(navigation("/console/fr/checkout"));
    await flush();
    expect(browser.startViewTransition).not.toHaveBeenCalled();

    const loaded = runtime.beginForNavigation(navigation("/console/fr/cart"));
    browser.started[0]!.invoke();
    await loaded;
    expect(browser.startViewTransition).toHaveBeenCalledTimes(1);
  });

  it("never animates a refresh", async () => {
    const browser = createBrowser();
    const runtime = browser.start();

    await expect(
      runtime.beginForNavigation(navigation("/same", { refresh: true })),
    ).resolves.toBeUndefined();
    expect(browser.startViewTransition).not.toHaveBeenCalled();
  });

  it("stands aside where core's per-navigation viewTransition option is on", async () => {
    const browser = createBrowser();
    const runtime = browser.start();

    await expect(
      runtime.beginForNavigation(navigation("/next", { viewTransition: true })),
    ).resolves.toBeUndefined();
    await expect(
      runtime.beginForNavigation(navigation("/next", { viewTransition: "auto" })),
    ).resolves.toBeUndefined();
    expect(browser.startViewTransition).not.toHaveBeenCalled();
  });

  it("releases a pending transition when a newer navigation starts", async () => {
    const browser = createBrowser();
    const runtime = browser.start();
    const first = navigation("/first");
    const second = navigation("/second");

    const firstLoaded = runtime.beginForNavigation(first);
    browser.started[0]!.invoke();
    await firstLoaded;
    const secondLoaded = runtime.beginForNavigation(second);
    browser.started[1]!.invoke();
    await secondLoaded;
    expect(browser.startViewTransition).toHaveBeenCalledTimes(2);
    // The superseded update callback resolves instead of hanging.
    await expect(settled(browser.started[0]!.update)).resolves.toBe(true);
    await expect(settled(browser.started[1]!.update)).resolves.toBe(false);

    runtime.finishForNavigation(second);
    await expect(settled(browser.started[1]!.update)).resolves.toBe(true);
  });

  it("releases the pending callback on navigation.error", async () => {
    const browser = createBrowser();
    const runtime = browser.start();
    const event = navigation("/next");

    const loaded = runtime.beginForNavigation(event);
    browser.started[0]!.invoke();
    await loaded;

    runtime.failForNavigation(event);
    await expect(settled(browser.started[0]!.update)).resolves.toBe(true);
  });

  it("releases the pending callback and the loaded wait when the signal aborts", async () => {
    const browser = createBrowser();
    const runtime = browser.start();
    const controller = new AbortController();
    const event = navigation("/next", { signal: controller.signal });

    // Abort before the browser calls the callback: the loaded wait must
    // resolve anyway, so the router never hangs on a cancelled navigation.
    const loaded = runtime.beginForNavigation(event);
    let loadedDone = false;
    void loaded.then(() => {
      loadedDone = true;
    });
    controller.abort("superseded");
    await loaded;
    expect(loadedDone).toBe(true);
    // The callback was never invoked, so no update promise exists; a
    // late browser call still resolves immediately — the release already
    // happened.
    browser.started[0]!.invoke();
    await expect(settled(browser.started[0]!.update)).resolves.toBe(true);
  });

  it("resolves the loaded wait when the transition is skipped before the callback", async () => {
    const browser = createBrowser();
    const runtime = browser.start();
    const event = navigation("/next");

    const loaded = runtime.beginForNavigation(event);
    let loadedDone = false;
    void loaded.then(() => {
      loadedDone = true;
    });
    browser.started[0]!.skipTransition();
    await loaded;
    expect(loadedDone).toBe(true);
  });

  it("survives a throwing startViewTransition", async () => {
    const browser = createBrowser({ throwing: true });
    const runtime = browser.start();
    const event = navigation("/next");

    await expect(runtime.beginForNavigation(event)).resolves.toBeUndefined();
    runtime.finishForNavigation(event);
    runtime.failForNavigation(event);
  });

  it("close releases a pending transition and disables the runtime", async () => {
    const browser = createBrowser();
    const runtime = browser.start();
    const event = navigation("/next");

    const loaded = runtime.beginForNavigation(event);
    browser.started[0]!.invoke();
    await loaded;
    runtime.close();
    await expect(settled(browser.started[0]!.update)).resolves.toBe(true);

    await runtime.beginForNavigation(navigation("/later"));
    expect(browser.startViewTransition).toHaveBeenCalledTimes(1);
  });
});
