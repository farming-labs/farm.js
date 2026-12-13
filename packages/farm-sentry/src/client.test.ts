import { describe, expect, it } from "vitest";
import { generateFarmClientPluginEntryCode } from "@farm.js/core/client-plugin-build";
import * as SentryBrowser from "@sentry/browser";
import {
  buildSentryBrowserInitOptions,
  createSentryBrowserReporter,
  initSentryBrowserOnce,
  reportSentryBrowserError,
  resolveSentryBrowserPublicConfig,
  resolveSentryBrowserSdk,
  sentryClient,
  startSentryBrowserReporter,
  type SentryBrowserClientState,
  type SentryBrowserSdkLike,
  type SentryBrowserScopeLike,
} from "./client";
import { sentryPlugin } from "./index";

function createFakeBrowserSdk() {
  const captured: unknown[] = [];
  const hints: unknown[] = [];
  const tags: Record<string, string> = {};
  const contexts: Record<string, Record<string, unknown> | null> = {};
  const inits: Record<string, unknown>[] = [];
  let client: object | undefined;

  const sdk: SentryBrowserSdkLike = {
    init(options) {
      inits.push(options);
      client = { name: "fake-browser-client" };
    },
    getClient() {
      return client;
    },
    captureException(error, hint) {
      captured.push(error);
      hints.push(hint);
      return "event-id";
    },
    withScope(callback) {
      const scope: SentryBrowserScopeLike = {
        setTag(key, value) {
          tags[key] = value;
        },
        setContext(key, value) {
          contexts[key] = value;
        },
      };
      return callback(scope);
    },
  };

  return { sdk, captured, hints, tags, contexts, inits };
}

function browserErrorEvent(overrides: Record<string, unknown> = {}) {
  return {
    error: new Error("boom"),
    phase: "hydration",
    location: {
      href: "https://example.com/users/42",
      pathname: "/users/42",
      search: "",
      hash: "",
    },
    navigation: {
      id: "nav-1",
      from: null,
      to: {
        href: "https://example.com/users/42",
        pathname: "/users/42",
        search: "",
        hash: "",
      },
      action: "push",
      signal: new AbortController().signal,
      startedAt: 0,
      route: { pattern: "/users/[id]", params: { id: "42" } },
    },
    ...overrides,
  };
}

describe("resolveSentryBrowserPublicConfig", () => {
  it("drops unset keys so public data stays JSON-safe", () => {
    expect(resolveSentryBrowserPublicConfig({ browserDsn: "browser-dsn" })).toEqual({
      browserDsn: "browser-dsn",
      sendDefaultPii: false,
    });
  });

  it("carries the scalar browser options", () => {
    expect(
      resolveSentryBrowserPublicConfig({
        browserDsn: "browser-dsn",
        environment: "staging",
        release: "v1",
        sendDefaultPii: true,
      }),
    ).toEqual({
      browserDsn: "browser-dsn",
      environment: "staging",
      release: "v1",
      sendDefaultPii: true,
    });
  });
});

describe("buildSentryBrowserInitOptions", () => {
  it("initializes from the browser DSN, never the server one", () => {
    expect(
      buildSentryBrowserInitOptions({ browserDsn: "https://key@example.com/2" }),
    ).toMatchObject({ dsn: "https://key@example.com/2", sendDefaultPii: false });
  });

  it("merges sentryOptions, with explicit options winning", () => {
    const built = buildSentryBrowserInitOptions({
      browserDsn: "explicit",
      sentryOptions: { debug: true, dsn: "passthrough" },
    });

    expect(built).toMatchObject({ debug: true, dsn: "explicit" });
  });

  it("does not let an unset option clobber a passthrough key", () => {
    expect(buildSentryBrowserInitOptions({ sentryOptions: { release: "v1" } })).toMatchObject({
      release: "v1",
    });
  });

  it("falls back to the mode for the environment", () => {
    expect(buildSentryBrowserInitOptions({}, { mode: "development" })).toMatchObject({
      environment: "development",
    });
    expect(
      buildSentryBrowserInitOptions({ environment: "preview" }, { mode: "development" }),
    ).toMatchObject({ environment: "preview" });
  });

  it("lets sentryOptions override the defaults, not only unset options", () => {
    const built = buildSentryBrowserInitOptions(
      { sentryOptions: { environment: "staging", sendDefaultPii: true } },
      { mode: "development" },
    );

    expect(built).toMatchObject({ environment: "staging", sendDefaultPii: true });
  });
});

describe("initSentryBrowserOnce", () => {
  it("does not initialize without a browser DSN", () => {
    const fake = createFakeBrowserSdk();

    expect(initSentryBrowserOnce(fake.sdk, {})).toBe(false);
    expect(fake.inits).toHaveLength(0);
  });

  it("does not initialize twice", () => {
    const fake = createFakeBrowserSdk();

    expect(initSentryBrowserOnce(fake.sdk, { browserDsn: "dsn" })).toBe(true);
    expect(initSentryBrowserOnce(fake.sdk, { browserDsn: "dsn" })).toBe(false);
    expect(fake.inits).toHaveLength(1);
  });
});

describe("resolveSentryBrowserSdk", () => {
  it("uses an injected SDK instead of importing one", async () => {
    const fake = createFakeBrowserSdk();

    await expect(resolveSentryBrowserSdk({ sdk: fake.sdk })).resolves.toBe(fake.sdk);
  });

  it("resolves the real @sentry/browser module with the expected shape", async () => {
    const sdk = await resolveSentryBrowserSdk({});

    expect(sdk).toBeDefined();
    expect(typeof sdk?.init).toBe("function");
    expect(typeof sdk?.getClient).toBe("function");
    expect(typeof sdk?.captureException).toBe("function");
    expect(typeof sdk?.withScope).toBe("function");
  });
});

describe("startSentryBrowserReporter", () => {
  it("reports with an already-initialized SDK without a browser DSN", () => {
    const fake = createFakeBrowserSdk();
    // The application already initialized this SDK.
    fake.sdk.init?.({ dsn: "app-dsn" });
    const initsBefore = fake.inits.length;

    const state = startSentryBrowserReporter({ sdk: fake.sdk });

    expect(state.enabled).toBe(true);
    expect(state.sdk).toBe(fake.sdk);
    // An initialized SDK is never initialized again.
    expect(fake.inits).toHaveLength(initsBefore);
  });

  it("stays disabled for an uninitialized injected SDK without a browser DSN", () => {
    const fake = createFakeBrowserSdk();

    const state = startSentryBrowserReporter({ sdk: fake.sdk });

    expect(state).toEqual({ sdk: undefined, enabled: false });
    expect(fake.inits).toHaveLength(0);
  });

  it("initializes an uninitialized injected SDK from the browser DSN", () => {
    const fake = createFakeBrowserSdk();

    const state = startSentryBrowserReporter({ sdk: fake.sdk, browserDsn: "browser-dsn" });

    expect(state.enabled).toBe(true);
    expect(state.sdk).toBe(fake.sdk);
    expect(fake.inits).toHaveLength(1);
    expect(fake.inits[0]).toMatchObject({ dsn: "browser-dsn" });
  });

  it("does not wait for the SDK download in setup", async () => {
    const state = startSentryBrowserReporter({ browserDsn: "https://key@example.com/2" });

    // Setup returns before the SDK finished loading: nothing is ready yet.
    expect(state.enabled).toBe(false);
    expect(state.sdk).toBeUndefined();
    expect(state.ready).toBeInstanceOf(Promise);

    await state.ready;

    // The error hook awaits this same promise before reporting.
    expect(state.enabled).toBe(true);
    expect(state.sdk).toBeDefined();
    expect(state.sdk?.getClient?.()).toBeDefined();
  });

  it("stays disabled when reporting is off, even with a DSN", () => {
    const fake = createFakeBrowserSdk();

    const state = startSentryBrowserReporter({
      sdk: fake.sdk,
      browserDsn: "dsn",
      enabled: false,
    });

    expect(state).toEqual({ sdk: undefined, enabled: false });
    expect(fake.inits).toHaveLength(0);
  });
});

describe("createSentryBrowserReporter", () => {
  it("stays disabled without a browser DSN and never initializes the SDK", async () => {
    const fake = createFakeBrowserSdk();

    const state = await createSentryBrowserReporter({ sdk: fake.sdk });

    expect(state).toEqual({ sdk: undefined, enabled: false });
    expect(fake.inits).toHaveLength(0);
  });

  it("stays disabled when reporting is off, even with a DSN", async () => {
    const fake = createFakeBrowserSdk();

    const state = await createSentryBrowserReporter({
      sdk: fake.sdk,
      browserDsn: "dsn",
      enabled: false,
    });

    expect(state).toEqual({ sdk: undefined, enabled: false });
    expect(fake.inits).toHaveLength(0);
  });

  it("initializes the injected SDK once with the browser DSN", async () => {
    const fake = createFakeBrowserSdk();

    const state = await createSentryBrowserReporter({
      sdk: fake.sdk,
      browserDsn: "browser-dsn",
      environment: "staging",
    });

    expect(state.enabled).toBe(true);
    expect(state.sdk).toBe(fake.sdk);
    expect(fake.inits).toHaveLength(1);
    expect(fake.inits[0]).toMatchObject({ dsn: "browser-dsn", environment: "staging" });
  });

  it("reports with an already-initialized SDK without a browser DSN", async () => {
    const fake = createFakeBrowserSdk();
    fake.sdk.init?.({ dsn: "app-dsn" });

    const state = await createSentryBrowserReporter({ sdk: fake.sdk });

    expect(state.enabled).toBe(true);
    expect(state.sdk).toBe(fake.sdk);
  });
});

describe("reportSentryBrowserError", () => {
  it("captures the error with the Farm phase and page context", () => {
    const fake = createFakeBrowserSdk();
    const state: SentryBrowserClientState = { sdk: fake.sdk, enabled: true };

    reportSentryBrowserError(state, browserErrorEvent());

    expect(fake.captured).toHaveLength(1);
    expect(fake.captured[0]).toBeInstanceOf(Error);
    expect(fake.tags).toEqual({ "farm.phase": "hydration" });
    expect(fake.contexts.page).toEqual({ path: "/users/42", route: "/users/[id]" });
  });

  it("passes an unhandled mechanism for errors Farm catches", () => {
    const fake = createFakeBrowserSdk();
    const state: SentryBrowserClientState = { sdk: fake.sdk, enabled: true };

    reportSentryBrowserError(state, browserErrorEvent());

    expect(fake.hints).toHaveLength(1);
    expect(fake.hints[0]).toEqual({ mechanism: { type: "generic", handled: false } });
  });

  it("leaves window errors to Sentry's own handlers", () => {
    const fake = createFakeBrowserSdk();
    const state: SentryBrowserClientState = { sdk: fake.sdk, enabled: true };

    reportSentryBrowserError(state, browserErrorEvent({ phase: "window" }));

    expect(fake.captured).toHaveLength(0);
  });

  it("leaves unhandled rejections to Sentry's own handlers", () => {
    const fake = createFakeBrowserSdk();
    const state: SentryBrowserClientState = { sdk: fake.sdk, enabled: true };

    // A non-Error rejection such as Promise.reject("x") was sent twice:
    // once by Sentry's GlobalHandlers, once by this reporter.
    reportSentryBrowserError(
      state,
      browserErrorEvent({ error: "x", phase: "unhandled-rejection" }),
    );

    expect(fake.captured).toHaveLength(0);
  });

  it("omits the route when the navigation has no pattern", () => {
    const fake = createFakeBrowserSdk();
    const state: SentryBrowserClientState = { sdk: fake.sdk, enabled: true };
    const event = browserErrorEvent({ navigation: undefined });

    reportSentryBrowserError(state, event);

    expect(fake.contexts.page).toEqual({ path: "/users/42" });
  });

  it("captures without a scope when the SDK does not support one", () => {
    const fake = createFakeBrowserSdk();
    const sdk: SentryBrowserSdkLike = {
      captureException: fake.sdk.captureException,
    };
    const state: SentryBrowserClientState = { sdk, enabled: true };

    reportSentryBrowserError(state, browserErrorEvent());

    expect(fake.captured).toHaveLength(1);
  });

  it("does nothing when disabled or without an SDK", () => {
    const fake = createFakeBrowserSdk();

    reportSentryBrowserError({ sdk: fake.sdk, enabled: false }, browserErrorEvent());
    reportSentryBrowserError({ sdk: undefined, enabled: true }, browserErrorEvent());

    expect(fake.captured).toHaveLength(0);
  });
});

describe("sentryClient", () => {
  it("reports browser errors through the injected SDK", async () => {
    const fake = createFakeBrowserSdk();
    const plugin = sentryClient({ sdk: fake.sdk, browserDsn: "browser-dsn" });
    const state = await plugin.setup?.({} as never);

    expect(state?.enabled).toBe(true);
    await plugin.error?.({
      state,
      ...browserErrorEvent(),
    } as never);

    expect(fake.captured).toHaveLength(1);
    expect(fake.tags).toEqual({ "farm.phase": "hydration" });
  });

  it("reports with an already-initialized SDK without a browser DSN", async () => {
    const fake = createFakeBrowserSdk();
    fake.sdk.init?.({ dsn: "app-dsn" });
    const plugin = sentryClient({ sdk: fake.sdk });
    const state = await plugin.setup?.({} as never);

    expect(state?.enabled).toBe(true);
    await plugin.error?.({
      state,
      ...browserErrorEvent(),
    } as never);

    expect(fake.captured).toHaveLength(1);
  });

  it("initializes with the mode the page runs in", async () => {
    const fake = createFakeBrowserSdk();
    const plugin = sentryClient({ sdk: fake.sdk, browserDsn: "browser-dsn" });

    await plugin.setup?.({ isDev: true, isProd: false } as never);

    // Without it, development errors were filed under Sentry's "production".
    expect(fake.inits[0]).toMatchObject({ environment: "development" });
  });

  it("registers inert hooks without a browser DSN", async () => {
    const fake = createFakeBrowserSdk();
    const plugin = sentryClient({ sdk: fake.sdk });
    const state = await plugin.setup?.({} as never);

    expect(state).toEqual({ sdk: undefined, enabled: false });
    await plugin.error?.({
      state,
      ...browserErrorEvent(),
    } as never);

    expect(fake.captured).toHaveLength(0);
    expect(fake.inits).toHaveLength(0);
  });

  it("does not make the error hook wait for setup, only for the SDK load", async () => {
    const plugin = sentryClient({
      browserDsn: "https://key@example.com/2",
    });
    const state = await plugin.setup?.({} as never);

    // Setup returned before the SDK finished loading.
    expect(state?.enabled).toBe(false);
    expect(state?.ready).toBeInstanceOf(Promise);

    // The error hook awaits the load, then reports exactly once.
    const captured: unknown[] = [];
    SentryBrowser.getCurrentScope().addEventProcessor((event) => {
      captured.push(event);
      return event;
    });
    const error = new Error("real hydration failure");
    await plugin.error?.({
      state,
      ...browserErrorEvent({ error }),
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(captured).toHaveLength(1);
  });
});

describe("sentryClient with the real @sentry/browser", () => {
  it("reports a real error exactly once", async () => {
    const plugin = sentryClient({
      browserDsn: "https://key@example.com/2",
    });
    const state = await plugin.setup?.({} as never);
    const error = new Error("real error, reported once");

    const captured: unknown[] = [];
    SentryBrowser.getCurrentScope().addEventProcessor((event) => {
      captured.push(event);
      return event;
    });
    await plugin.error?.({
      state,
      ...browserErrorEvent({ error }),
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(captured).toHaveLength(1);
    const event = captured[0] as { exception?: { values?: { value?: string }[] } };
    expect(event.exception?.values?.[0]?.value).toBe("real error, reported once");
  });

  it("does not report window errors or unhandled rejections once the SDK runs", async () => {
    const plugin = sentryClient({
      browserDsn: "https://key@example.com/2",
    });
    const state = await plugin.setup?.({} as never);
    // Sentry's own handlers report these from here on. Ones that happen while
    // the SDK is still loading are covered in client-early-errors.test.ts.
    await state?.ready;

    const captured: unknown[] = [];
    SentryBrowser.getCurrentScope().addEventProcessor((event) => {
      captured.push(event);
      return event;
    });
    await plugin.error?.({
      state,
      ...browserErrorEvent({ phase: "window" }),
    } as never);
    await plugin.error?.({
      state,
      ...browserErrorEvent({ error: "x", phase: "unhandled-rejection" }),
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(captured).toHaveLength(0);
  });
});

describe("sentryPlugin browser reporting", () => {
  it("adds a client section only when a browser DSN is configured", () => {
    expect(sentryPlugin({}).client).toBeUndefined();
    expect(sentryPlugin({ dsn: "server-dsn" }).client).toBeUndefined();
    expect(sentryPlugin({ dsn: "server-dsn", browserDsn: "browser-dsn" }).client).toBeDefined();
  });

  it("does not add a client section when reporting is disabled", () => {
    expect(sentryPlugin({ browserDsn: "browser-dsn", enabled: false }).client).toBeUndefined();
  });

  it("never embeds the server DSN in the public browser config", () => {
    const plugin = sentryPlugin({ dsn: "server-secret", browserDsn: "browser-dsn" });

    expect(plugin.client?.public).toEqual({
      browserDsn: "browser-dsn",
      sendDefaultPii: false,
    });
    expect(JSON.stringify(plugin.client?.public)).not.toContain("server-secret");
  });

  it("serializes the inline setup and error hooks into the client entry", () => {
    const plugin = sentryPlugin({ dsn: "server-secret", browserDsn: "browser-dsn" });

    const generated = generateFarmClientPluginEntryCode(
      [plugin],
      undefined,
      "src",
      undefined,
      "web",
    );

    expect(generated.empty).toBe(false);
    expect(generated.registrations).toContain('name: "farm:sentry"');
    expect(generated.registrations).toContain("startSentryBrowserReporter");
    // The error hook leaves window errors and unhandled rejections to Sentry.
    expect(generated.registrations).toContain('"window"');
    expect(generated.registrations).toContain('"unhandled-rejection"');
    // Only the browser DSN crosses into the browser bundle.
    expect(generated.registrations).toContain("browser-dsn");
    expect(generated.registrations).not.toContain("server-secret");
  });

  it("runs the serialized inline setup and error hooks", async () => {
    const plugin = sentryPlugin({
      dsn: "server-secret",
      browserDsn: "https://key@example.com/2",
    });
    const client = plugin.client;
    if (!client?.setup || !client.error) throw new Error("sentryPlugin must define client hooks");

    const setupEvent = { public: client.public } as never;
    const state = await client.setup(setupEvent);

    // Setup returns before the real SDK finished loading.
    expect(state.enabled).toBe(false);
    await state.ready;
    expect(state.enabled).toBe(true);
    expect(state.sdk?.getClient?.()).toBeDefined();

    // A hydration error the framework caught is reported.
    const captured: unknown[] = [];
    SentryBrowser.getCurrentScope().addEventProcessor((event) => {
      captured.push(event);
      return event;
    });
    await client.error({
      state,
      ...browserErrorEvent(),
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(captured).toHaveLength(1);

    // A window error is left to Sentry's own handlers: not reported here.
    await client.error({
      state,
      ...browserErrorEvent({ phase: "window" }),
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(captured).toHaveLength(1);
  });

  it("registers the browser reporter from the public config", () => {
    const plugin = sentryPlugin({ dsn: "server-dsn", browserDsn: "browser-dsn" });
    const client = plugin.client;

    // The inline hooks are serialized into the generated client entry at
    // build time; their self-containment (literal dynamic import, no free
    // variables) is verified against the built output in the batch log, not
    // here — the test runner rewrites dynamic imports, so asserting on the
    // runtime function source would be transform-dependent.
    expect(client).toBeDefined();
    expect(typeof client?.setup).toBe("function");
    expect(typeof client?.error).toBe("function");
  });
});
