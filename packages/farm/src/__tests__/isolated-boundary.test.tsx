import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React, { act, useEffect, useRef, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFarmIsolatedClientBoundary,
  createFarmIsolatedHydrationRuntime,
  createFarmServerPageBoundary,
  wrapFarmIsolatedClientGraph,
} from "../client/isolated-boundary";
import { scheduleFarmIslandHydration } from "../client/island-runtime";
import { notFound, redirect } from "../navigation-errors";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const requireReact18 = createRequire(
  path.join(packageRoot, "../../examples/simple-demo/package.json"),
);

function createRuntime(modules: Record<string, Record<string, unknown>>) {
  return createFarmIsolatedHydrationRuntime({
    ReactRuntime: React,
    hydrateRoot,
    load: async (reference) => {
      const module = modules[reference];
      if (!module) throw new Error(`missing test module: ${reference}`);
      return module;
    },
    schedule: async ({ hydrate }) => hydrate(),
  });
}

describe("isolated client boundary", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("preserves SSR output and embeds serializable hydration props", () => {
    function Counter({ initial }: { initial: number }) {
      return <button>{initial}</button>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Counter,
      "/src/counter.tsx",
      "default",
      "load",
    );

    const html = renderToString(<Boundary initial={2} />);
    expect(html).toContain('<f-island src="/src/counter.tsx"');
    expect(html).toContain('type="f/props"');
    expect(html).toMatch(/ props="([^"]+)"/);
    expect(html).toMatch(/<script type="f\/props" for="([^"]+)"/);
    expect(html.match(/ props="([^"]+)"/)?.[1]).toBe(
      html.match(/<script type="f\/props" for="([^"]+)"/)?.[1],
    );
    expect(html).toContain('{"initial":2}');
    expect(html).toContain("<button>2</button>");
  });

  it("keeps a compiled leaf inside its route-owned React root", () => {
    function Counter() {
      return <button data-route-counter>route</button>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Counter,
      "/src/counter.tsx",
      "default",
      "load",
    );

    const html = renderToString(wrapFarmIsolatedClientGraph(React, <Boundary />));

    expect(html).toContain('<button data-route-counter="true">route</button>');
    expect(html).not.toContain("<f-island");
    expect(html).not.toContain('type="f/props"');
  });

  it("keeps serialized props non-executable and round-trips supported values", async () => {
    function Values({ value }: { value: Record<string, unknown> }) {
      return <output data-values>{JSON.stringify(value)}</output>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Values,
      "/src/values.tsx",
      "default",
      "load",
    );
    const value = {
      text: "</script><script>unsafe()</script>&>\u2028\u2029",
      nested: Object.assign(Object.create(null), { enabled: true }),
      items: [null, false, 4.5],
    };

    const html = renderToString(<Boundary value={value} />);
    document.body.innerHTML = html;
    const payload =
      document.querySelector<HTMLScriptElement>('script[type="f/props"]')?.textContent ?? "";
    expect(payload).not.toContain("<");
    expect(payload).not.toContain(">");
    expect(payload).not.toContain("&");
    expect(payload).toContain("\\u003c/script\\u003e");

    const runtime = createRuntime({
      "/src/values.tsx": { __farm_client_boundary_originals__: { default: Values } },
    });
    const recoverableErrors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await act(async () => runtime.hydrate(document));

    expect(document.querySelector("[data-values]")?.textContent).toBe(JSON.stringify(value));
    expect(runtime.rootCount()).toBe(1);
    expect(recoverableErrors).not.toHaveBeenCalled();
  });

  it("round-trips supported props with React 18", async () => {
    const React18 = requireReact18("react") as typeof React;
    const { hydrateRoot: hydrateRoot18 } = requireReact18("react-dom/client") as {
      hydrateRoot: typeof hydrateRoot;
    };
    const { renderToString: renderToString18 } = requireReact18("react-dom/server") as {
      renderToString: typeof renderToString;
    };

    function Values({ value }: { value: Record<string, unknown> }) {
      return React18.createElement("output", { "data-react-18-values": "" }, JSON.stringify(value));
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React18,
      Values,
      "/src/react-18-values.tsx",
      "default",
      "load",
    );
    const value = { nested: { enabled: true }, items: [null, false, 4.5] };
    document.body.innerHTML = renderToString18(React18.createElement(Boundary, { value }));
    const runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime: React18,
      hydrateRoot: hydrateRoot18,
      load: async () => ({ __farm_client_boundary_originals__: { default: Values } }),
      schedule: async ({ hydrate }) => hydrate(),
    });
    const recoverableErrors = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await React18.act(async () => runtime.hydrate(document));

    expect(document.querySelector("[data-react-18-values]")?.textContent).toBe(
      JSON.stringify(value),
    );
    expect(runtime.rootCount()).toBe(1);
    expect(recoverableErrors).not.toHaveBeenCalled();
  });

  it("hydrates sibling boundaries as independent roots", async () => {
    function Counter({ name }: { name: string }) {
      const [count, setCount] = useState(0);
      return (
        <button data-counter={name} onClick={() => setCount((value) => value + 1)}>
          {name}:{count}
        </button>
      );
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Counter,
      "/src/counter.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString(
      <main>
        <Boundary name="first" />
        <Boundary name="second" />
      </main>,
    );
    const runtime = createRuntime({
      "/src/counter.tsx": { __farm_client_boundary_originals__: { default: Counter } },
    });

    await act(async () => runtime.hydrate(document));
    const first = document.querySelector<HTMLButtonElement>('[data-counter="first"]')!;
    const second = document.querySelector<HTMLButtonElement>('[data-counter="second"]')!;
    const secondIdentity = second;
    await act(async () => first.click());

    expect(first.textContent).toBe("first:1");
    expect(second.textContent).toBe("second:0");
    expect(document.querySelector('[data-counter="second"]')).toBe(secondIdentity);
    expect(runtime.rootCount()).toBe(2);
    expect(document.querySelectorAll('[data-farm-hydrated="true"]')).toHaveLength(2);
  });

  it("hydrates each island of a streaming document once all of it has arrived", async () => {
    const cleaned: string[] = [];
    function Counter({ name }: { name: string }) {
      useEffect(() => () => void cleaned.push(name), [name]);
      return <button>{name}</button>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Counter,
      "/src/counter.tsx",
      "default",
      "load",
    );
    const page = document.createElement("main");
    page.innerHTML = renderToString(
      <main>
        <Boundary name="whole" />
        <Boundary name="partial" />
        <Boundary name="hidden" />
        <Boundary name="holds late content" />
        <Boundary name="fallback" />
      </main>,
    );
    const [whole, partial, hidden, pending, fallback] = page.querySelectorAll("f-island");
    // The parser is still in this one's payload, and one waits in the element React streams into.
    const payload = partial!.nextElementSibling!;
    const json = payload.firstChild as Text;
    const text = json.data;
    json.data = text.slice(0, -4);
    const staging = document.createElement("div");
    staging.id = "S:0";
    hidden!.before(staging);
    staging.append(hidden!, staging.nextElementSibling!);
    const late = document.createElement("template");
    late.id = "B:1";
    pending!.append(late);
    document.body.append(page);
    const readyState = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    const runtime = createRuntime({
      "/src/counter.tsx": { __farm_client_boundary_originals__: { default: Counter } },
    });
    const live = () =>
      Array.from(
        document.querySelectorAll("[data-farm-hydrated]"),
        (island) => island.querySelector("button")!.textContent,
      );

    let done = false;
    const hydration = runtime.hydrate(document).then(() => (done = true));
    await act(async () => {});
    expect(live()).toEqual(["whole", "fallback"]);

    await act(async () => void (json.data = text));
    expect(live()).toEqual(["whole", "partial", "fallback"]);
    await act(async () => staging.replaceWith(...staging.childNodes));
    await act(async () => late.remove());
    expect(live()).toEqual(["whole", "partial", "hidden", "holds late content", "fallback"]);
    // React removes a fallback without unmounting what hydrated in it.
    await act(async () => fallback!.remove());
    expect(cleaned).toEqual(["fallback"]);
    expect(done).toBe(false);

    readyState.mockReturnValue("interactive");
    await act(async () => void document.dispatchEvent(new Event("DOMContentLoaded")));
    await hydration;
    expect(runtime.rootCount()).toBe(4);
    expect(whole!.isConnected).toBe(true);
  });

  it("unmounts a root exactly once before its container is removed", async () => {
    const cleanupConnected: boolean[] = [];
    function Lifecycle() {
      const ref = useRef<HTMLButtonElement>(null);
      useEffect(() => {
        const container = ref.current?.closest("f-island");
        return () => {
          cleanupConnected.push(container?.isConnected === true);
        };
      }, []);
      return <button ref={ref}>Mounted</button>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Lifecycle,
      "/src/lifecycle.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString(<Boundary />);
    const container = document.querySelector("f-island")!;
    const runtime = createRuntime({
      "/src/lifecycle.tsx": { __farm_client_boundary_originals__: { default: Lifecycle } },
    });

    await act(async () => runtime.hydrate(document));
    act(() => runtime.dispose(container));
    container.remove();
    act(() => runtime.dispose(container));

    expect(cleanupConnected).toEqual([true]);
    expect(runtime.rootCount()).toBe(0);
  });

  it("schedules a pending boundary once and cancels it when its subtree is disposed", async () => {
    function Deferred() {
      return <button>Deferred</button>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Deferred,
      "/src/deferred.tsx",
      "default",
      "interaction",
    );
    document.body.innerHTML = renderToString(<Boundary />);
    const container = document.querySelector("f-island")!;
    const schedule = vi.fn(scheduleFarmIslandHydration);
    const runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime: React,
      hydrateRoot,
      load: async () => ({ __farm_client_boundary_originals__: { default: Deferred } }),
      schedule,
    });

    await runtime.hydrate(document);
    await runtime.hydrate(document);
    expect(schedule).toHaveBeenCalledOnce();
    expect(schedule.mock.calls[0]?.[0].signal?.aborted).toBe(false);

    runtime.dispose(container);
    expect(schedule.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    container.querySelector<HTMLButtonElement>("button")!.click();
    await Promise.resolve();

    expect(schedule).toHaveBeenCalledTimes(1);
    expect(container.hasAttribute("data-farm-island-hydrated")).toBe(false);
    expect(runtime.rootCount()).toBe(0);
  });

  it.each([18, 19])("cancels a root before its first commit with React %s", async (version) => {
    const ReactRuntime = version === 18 ? (requireReact18("react") as typeof React) : React;
    const hydrate = version === 18 ? requireReact18("react-dom/client").hydrateRoot : hydrateRoot;
    const render =
      version === 18 ? requireReact18("react-dom/server").renderToString : renderToString;
    const mounted = vi.fn();
    const errors = vi.fn();
    vi.stubGlobal("reportError", errors);
    function Cancelled() {
      ReactRuntime.useEffect(mounted, []);
      return ReactRuntime.createElement("button", null, "Cancelled");
    }
    const Boundary = createFarmIsolatedClientBoundary(
      ReactRuntime,
      Cancelled,
      "/src/cancelled.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = render(ReactRuntime.createElement(Boundary));
    const container = document.querySelector("f-island")!;
    const runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime,
      hydrateRoot: (container, element, options) =>
        hydrate(container, element, {
          onRecoverableError: errors,
          ...options,
        }),
      load: async () => ({ __farm_client_boundary_originals__: { default: Cancelled } }),
      schedule: async ({ hydrate }) => hydrate(),
    });

    // Keep React's scheduled work pending until navigation has removed this root.
    await ReactRuntime.act(async () => {
      await runtime.hydrate(document);
      runtime.dispose(container);
      container.remove();
    });

    expect(errors).not.toHaveBeenCalled();
    expect(mounted).not.toHaveBeenCalled();
    expect(runtime.rootCount()).toBe(0);
    expect(container.hasAttribute("data-farm-hydrated")).toBe(false);
  });

  it.each([
    [
      "This root received an early update, before anything was able hydrate. Switched the entire root to client rendering.",
      true,
    ],
    ["Minified React error #424; visit https://react.dev/errors/424 for the full message", true],
    ["Minified React error #418; hydration mismatch", false],
    ["Unexpected teardown error", false],
  ])(
    "reports %s except for the known synchronous cancellation diagnostic",
    async (message, cancellation) => {
      function Content() {
        return <button>Content</button>;
      }
      const Boundary = createFarmIsolatedClientBoundary(
        React,
        Content,
        "/src/content.tsx",
        "default",
        "load",
      );
      document.body.innerHTML = renderToString(<Boundary />);
      const error = new Error(message);
      const errors = vi.fn();
      vi.stubGlobal("reportError", errors);
      let recover!: (error: unknown) => void;
      const unmount = vi.fn(() => recover(error));
      const runtime = createFarmIsolatedHydrationRuntime({
        ReactRuntime: React,
        hydrateRoot: (_container, _element, options) => {
          recover = options?.onRecoverableError ?? errors;
          return { render() {}, unmount };
        },
        load: async () => ({ __farm_client_boundary_originals__: { default: Content } }),
        schedule: async ({ hydrate }) => hydrate(),
      });
      await runtime.hydrate(document);
      recover(error);
      expect(errors).toHaveBeenCalledExactlyOnceWith(error);
      errors.mockClear();

      runtime.dispose(document);
      runtime.dispose(document);
      expect(unmount).toHaveBeenCalledOnce();
      expect(errors).toHaveBeenCalledTimes(cancellation ? 0 : 1);
      errors.mockClear();

      // A later error is not part of this root's synchronous unmount operation.
      recover(error);
      expect(errors).toHaveBeenCalledExactlyOnceWith(error);
      vi.stubGlobal("reportError", undefined);
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      recover(error);
      expect(consoleError).toHaveBeenCalledExactlyOnceWith(error);
    },
  );

  it("still reports real hydration mismatches on live roots", async () => {
    function Content() {
      return <button>Client</button>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Content,
      "/src/content.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString(<Boundary />).replace(
      ">Client</button>",
      ">Server</button>",
    );
    const errors = vi.fn();
    vi.stubGlobal("reportError", errors);
    const runtime = createRuntime({
      "/src/content.tsx": { __farm_client_boundary_originals__: { default: Content } },
    });
    await act(async () => runtime.hydrate(document));
    expect(errors).toHaveBeenCalledOnce();
    expect(errors.mock.calls[0][0].message).toContain("Hydration failed");
    expect(document.querySelector("button")?.textContent).toBe("Client");
    act(() => runtime.dispose(document));
  });

  it("rehydrates a boundary whose earlier pass was aborted while its module was still loading", async () => {
    function Slow() {
      return <button>Slow</button>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Slow,
      "/src/slow.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString(<Boundary />);
    const container = document.querySelector("f-island")!;

    let imports = 0;
    let enteredFirstImport!: () => void;
    let releaseFirstImport!: () => void;
    const firstImportEntered = new Promise<void>((resolve) => {
      enteredFirstImport = resolve;
    });
    const firstImportReleased = new Promise<void>((resolve) => {
      releaseFirstImport = resolve;
    });
    const runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime: React,
      hydrateRoot,
      load: async () => {
        imports += 1;
        if (imports === 1) {
          enteredFirstImport();
          await firstImportReleased;
        }
        return { __farm_client_boundary_originals__: { default: Slow } };
      },
      schedule: async ({ hydrate }) => hydrate(),
    });

    // Navigation A starts hydrating, then navigation B aborts it mid-import.
    const aborted = new AbortController();
    const abortedPass = runtime.hydrate(document, aborted.signal);
    await firstImportEntered;
    aborted.abort();

    // Navigation B's own pass must not treat the dead reservation as in-flight work.
    await act(async () => {
      await runtime.hydrate(document);
    });
    expect(imports).toBe(2);
    expect(container.getAttribute("data-farm-hydrated")).toBe("true");
    expect(runtime.rootCount()).toBe(1);

    // The aborted import settling afterwards must not restore server HTML over it.
    releaseFirstImport();
    await act(async () => {
      await abortedPass;
    });
    expect(container.getAttribute("data-farm-hydrated")).toBe("true");
    expect(runtime.rootCount()).toBe(1);
  });

  it("updates every live instance of a changed module without replacing sibling roots", async () => {
    function Before({ name }: { name: string }) {
      return <output data-version={name}>before:{name}</output>;
    }
    function After({ name }: { name: string }) {
      return <output data-version={name}>after:{name}</output>;
    }
    function StableCounter() {
      const [count, setCount] = useState(0);
      return <button onClick={() => setCount((value) => value + 1)}>stable:{count}</button>;
    }
    const ChangedBoundary = createFarmIsolatedClientBoundary(
      React,
      Before,
      "/src/changed.tsx",
      "default",
      "load",
    );
    const StableBoundary = createFarmIsolatedClientBoundary(
      React,
      StableCounter,
      "/src/stable.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString(
      <section data-layout>
        <ChangedBoundary name="first" />
        <ChangedBoundary name="second" />
        <StableBoundary />
      </section>,
    );
    const layout = document.querySelector("[data-layout]");
    const runtime = createRuntime({
      "/src/changed.tsx": { __farm_client_boundary_originals__: { default: Before } },
      "/src/stable.tsx": {
        __farm_client_boundary_originals__: { default: StableCounter },
      },
    });

    await act(async () => runtime.hydrate(document));
    await act(async () => document.querySelector<HTMLButtonElement>("button")!.click());
    await act(async () => {
      expect(
        runtime.updateModule("/src/changed.tsx", {
          __farm_client_boundary_originals__: { default: After },
        }),
      ).toBe(2);
    });

    expect(
      Array.from(document.querySelectorAll("[data-version]")).map((element) => element.textContent),
    ).toEqual(["after:first", "after:second"]);
    expect(document.querySelector("button")?.textContent).toBe("stable:1");
    expect(document.querySelector("[data-layout]")).toBe(layout);
    expect(runtime.rootCount()).toBe(3);
  });

  it("updates isolated roots without replacing sibling state with React 18", async () => {
    const React18 = requireReact18("react") as typeof React;
    const { hydrateRoot: hydrateRoot18 } = requireReact18("react-dom/client") as {
      hydrateRoot: typeof hydrateRoot;
    };
    const { renderToString: renderToString18 } = requireReact18("react-dom/server") as {
      renderToString: typeof renderToString;
    };
    function Before({ name }: { name: string }) {
      return React18.createElement("output", { "data-react-18-version": name }, `before:${name}`);
    }
    function After({ name }: { name: string }) {
      return React18.createElement("output", { "data-react-18-version": name }, `after:${name}`);
    }
    function StableCounter() {
      const [count, setCount] = React18.useState(0);
      return React18.createElement(
        "button",
        { onClick: () => setCount((value) => value + 1) },
        `stable:${count}`,
      );
    }
    const ChangedBoundary = createFarmIsolatedClientBoundary(
      React18,
      Before,
      "/src/react-18-changed.tsx",
      "default",
      "load",
    );
    const StableBoundary = createFarmIsolatedClientBoundary(
      React18,
      StableCounter,
      "/src/react-18-stable.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString18(
      React18.createElement(
        "section",
        { "data-react-18-layout": "" },
        React18.createElement(ChangedBoundary, { name: "first" }),
        React18.createElement(ChangedBoundary, { name: "second" }),
        React18.createElement(StableBoundary),
      ),
    );
    const layout = document.querySelector("[data-react-18-layout]");
    const runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime: React18,
      hydrateRoot: hydrateRoot18,
      load: async (reference) => ({
        __farm_client_boundary_originals__: {
          default: reference.includes("stable") ? StableCounter : Before,
        },
      }),
      schedule: async ({ hydrate }) => hydrate(),
    });

    await React18.act(async () => runtime.hydrate(document));
    await React18.act(async () => document.querySelector<HTMLButtonElement>("button")!.click());
    await React18.act(async () => {
      expect(
        runtime.updateModule("/src/react-18-changed.tsx", {
          __farm_client_boundary_originals__: { default: After },
        }),
      ).toBe(2);
    });

    expect(
      Array.from(document.querySelectorAll("[data-react-18-version]")).map(
        (element) => element.textContent,
      ),
    ).toEqual(["after:first", "after:second"]);
    expect(document.querySelector("button")?.textContent).toBe("stable:1");
    expect(document.querySelector("[data-react-18-layout]")).toBe(layout);
    expect(runtime.rootCount()).toBe(3);
  });

  it("keeps a nested client import inside its parent's React root", async () => {
    function Child() {
      const [count, setCount] = useState(0);
      return (
        <button data-nested-counter onClick={() => setCount((value) => value + 1)}>
          nested:{count}
        </button>
      );
    }
    const ChildBoundary = createFarmIsolatedClientBoundary(
      React,
      Child,
      "/src/child.tsx",
      "default",
      "load",
    );
    function Parent() {
      return (
        <section data-parent>
          <ChildBoundary />
        </section>
      );
    }
    const ParentBoundary = createFarmIsolatedClientBoundary(
      React,
      Parent,
      "/src/parent.tsx",
      "default",
      "load",
    );
    const html = renderToString(<ParentBoundary />);
    expect(html.match(/<f-island/g)).toHaveLength(1);
    expect(html.match(/type="f\/props"/g)).toHaveLength(1);
    document.body.innerHTML = html;
    const runtime = createRuntime({
      "/src/parent.tsx": { __farm_client_boundary_originals__: { default: Parent } },
    });

    await act(async () => runtime.hydrate(document));
    const counter = document.querySelector<HTMLButtonElement>("[data-nested-counter]")!;
    await act(async () => counter.click());

    expect(counter.textContent).toBe("nested:1");
    expect(runtime.rootCount()).toBe(1);
    expect(document.querySelectorAll("f-island")).toHaveLength(1);
  });

  it("preserves client-local Suspense behavior", async () => {
    let resolveLazy: ((module: { default: React.ComponentType }) => void) | undefined;
    const Lazy = React.lazy(
      () =>
        new Promise<{ default: React.ComponentType }>((resolve) => {
          resolveLazy = resolve;
        }),
    );
    function Feature() {
      const [showLazy, setShowLazy] = useState(false);
      return (
        <React.Suspense fallback={<output data-local-loading>Loading</output>}>
          {showLazy ? (
            <Lazy />
          ) : (
            <button data-show-lazy onClick={() => setShowLazy(true)}>
              Show
            </button>
          )}
        </React.Suspense>
      );
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Feature,
      "/src/suspense.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString(<Boundary />);
    const runtime = createRuntime({
      "/src/suspense.tsx": { __farm_client_boundary_originals__: { default: Feature } },
    });

    await act(async () => runtime.hydrate(document));
    await act(async () => document.querySelector<HTMLButtonElement>("[data-show-lazy]")!.click());
    expect(document.querySelector("[data-local-loading]")?.textContent).toBe("Loading");
    await act(async () => {
      resolveLazy?.({ default: () => <output data-local-ready>Ready</output> });
      await Promise.resolve();
    });

    expect(document.querySelector("[data-local-ready]")?.textContent).toBe("Ready");
    expect(runtime.rootCount()).toBe(1);
  });

  it("lets a client-local error boundary handle render failures", async () => {
    class LocalErrorBoundary extends React.Component<
      { children: React.ReactNode },
      { failed: boolean }
    > {
      state = { failed: false };

      static getDerivedStateFromError() {
        return { failed: true };
      }

      render() {
        return this.state.failed ? <output data-local-error>Caught</output> : this.props.children;
      }
    }
    function Broken() {
      throw new Error("handled by local boundary");
    }
    function Feature() {
      const [broken, setBroken] = useState(false);
      return (
        <LocalErrorBoundary>
          {broken ? (
            <Broken />
          ) : (
            <button data-break-local onClick={() => setBroken(true)}>
              Break
            </button>
          )}
        </LocalErrorBoundary>
      );
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Feature,
      "/src/local-error.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString(<Boundary />);
    const report = vi.fn();
    const runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime: React,
      hydrateRoot,
      load: async () => ({ __farm_client_boundary_originals__: { default: Feature } }),
      schedule: async ({ hydrate }) => hydrate(),
      report,
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await act(async () => runtime.hydrate(document));
    await act(async () => document.querySelector<HTMLButtonElement>("[data-break-local]")!.click());

    expect(document.querySelector("[data-local-error]")?.textContent).toBe("Caught");
    expect(report).not.toHaveBeenCalled();
    expect(runtime.rootCount()).toBe(1);
  });

  it("keeps unsupported props server-rendered without emitting an unsafe marker", () => {
    function Action({ onAction }: { onAction: () => void }) {
      return <button onClick={onAction}>Run</button>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Action,
      "/src/action.tsx",
      "default",
      "load",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("window", undefined);

    const html = renderToString(<Boundary onAction={() => undefined} />);
    expect(html).toBe("<button>Run</button>");
    expect(html).not.toContain("f-island");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("function values"));
  });

  it.each([18, 19])("keeps the ids of the server HTML with React %s", async (version) => {
    const ReactRuntime = version === 18 ? (requireReact18("react") as typeof React) : React;
    const render =
      version === 18 ? requireReact18("react-dom/server").renderToString : renderToString;
    const h = ReactRuntime.createElement;
    const used: string[] = [];
    function Label() {
      const id = ReactRuntime.useId();
      used.push(id);
      return h("label", { htmlFor: id }, id);
    }
    const reference = "/src/field.tsx";
    const LabelBoundary = createFarmIsolatedClientBoundary(
      ReactRuntime,
      Label,
      reference,
      "Label",
      "load",
    );
    function Field() {
      const id = ReactRuntime.useId();
      const [open, setOpen] = ReactRuntime.useState(false);
      used.push(id);
      return h(
        "p",
        null,
        h("button", { "aria-controls": id, onClick: () => setOpen(true) }, String(open)),
        // A client component that another one renders is not an island.
        h(LabelBoundary),
      );
    }
    const Boundary = createFarmIsolatedClientBoundary(
      ReactRuntime,
      Field,
      reference,
      "Field",
      "load",
    );
    // React moves the ids of a deep page into a string of their own.
    let page = h("div", null, h(Boundary), null, h(Boundary));
    for (let depth = 0; depth < 20; depth++) page = h("div", null, null, page, null, null);
    document.body.innerHTML = render(page);
    const runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime,
      hydrateRoot: version === 18 ? requireReact18("react-dom/client").hydrateRoot : hydrateRoot,
      load: async () => ({ __farm_client_boundary_originals__: { Field, Label } }),
      schedule: async ({ hydrate }) => hydrate(),
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const inHtml = () => [
      ...Array.from(document.querySelectorAll("button"), (e) => e.getAttribute("aria-controls")),
      ...Array.from(document.querySelectorAll("label"), (e) => e.getAttribute("for")),
    ];
    const ids = inHtml();
    expect(new Set(ids).size).toBe(4);

    used.length = 0;
    await ReactRuntime.act(async () => runtime.hydrate(document));
    expect(new Set(used)).toEqual(new Set(ids));

    // An edit renders the island again, at the same place.
    await ReactRuntime.act(async () => document.querySelector("button")!.click());
    await ReactRuntime.act(async () => {
      runtime.updateModule(reference, { __farm_client_boundary_originals__: { Field, Label } });
    });
    expect(document.querySelector("button")!.textContent).toBe("true");
    expect(inHtml()).toEqual(ids);
    expect(errors).not.toHaveBeenCalled();
  });

  it.each([18, 19])(
    "gives the browser the values the server passed with React %s",
    async (version) => {
      const ReactRuntime = version === 18 ? (requireReact18("react") as typeof React) : React;
      const render =
        version === 18 ? requireReact18("react-dom/server").renderToString : renderToString;
      const values = {
        missing: undefined,
        numbers: [Number.NaN, Number.POSITIVE_INFINITY, -0, 12n],
        user: { createdAt: new Date(0), image: undefined, roles: new Set(["admin"]) },
        prices: new Map([["a", { until: new Date(1) }]]),
        link: new URL("https://example.com/a?b=</script>"),
        bytes: new Uint8Array([1, 2, 255]),
        // Data of the app that looks like a tag.
        data: { $: "D", v: "text" },
      };
      const seen: unknown[] = [];
      function Values(props: typeof values) {
        seen.push(props);
        return ReactRuntime.createElement("p", null, props.user.createdAt.toISOString());
      }
      const Boundary = createFarmIsolatedClientBoundary(
        ReactRuntime,
        Values,
        "/src/values.tsx",
        "default",
        "load",
      );
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      document.body.innerHTML = render(ReactRuntime.createElement(Boundary, values));
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      seen.length = 0;
      await ReactRuntime.act(async () =>
        createFarmIsolatedHydrationRuntime({
          ReactRuntime,
          hydrateRoot:
            version === 18 ? requireReact18("react-dom/client").hydrateRoot : hydrateRoot,
          load: async () => ({ __farm_client_boundary_originals__: { default: Values } }),
          schedule: async ({ hydrate }) => hydrate(),
        }).hydrate(document),
      );

      expect(seen[0]).toStrictEqual(values);
      expect(document.querySelector("p")!.textContent).toBe("1970-01-01T00:00:00.000Z");
      expect(warn).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
    },
  );

  const circularValue: Record<string, unknown> = {};
  circularValue.self = circularValue;

  it.each([
    ["class instances", { value: new (class Point {})() }],
    ["circular values", { value: circularValue }],
    ["symbol values", { value: Symbol("unsafe") }],
  ])("preserves SSR without a marker for unsupported %s", (_label, props) => {
    function Value(input: Record<string, unknown>) {
      return <span>{String(input.value ?? "content")}</span>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Value,
      "/src/value.tsx",
      "default",
      "load",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("window", undefined);

    const html = renderToString(<Boundary {...props} />);
    expect(html).not.toContain("f-island");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not isolate"));

    // Every request renders the same props: one warning per component, not per render.
    renderToString(<Boundary {...props} />);
    expect(
      warn.mock.calls.filter(([message]) => String(message).includes("Could not isolate")),
    ).toHaveLength(1);
  });

  it("preserves SSR and reports the original module-load error", async () => {
    function Ready() {
      return <button data-ready>Server content</button>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Ready,
      "/src/missing.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString(<Boundary />);
    const serverHTML = document.querySelector("f-island")?.innerHTML;
    const failure = new Error("chunk unavailable");
    const report = vi.fn();
    const runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime: React,
      hydrateRoot,
      load: async () => {
        throw failure;
      },
      schedule: scheduleFarmIslandHydration,
      report,
    });

    await act(async () => runtime.hydrate(document));
    await Promise.resolve();

    expect(document.querySelector("f-island")?.innerHTML).toBe(serverHTML);
    expect(document.querySelector("f-island")?.hasAttribute("data-farm-island-hydrated")).toBe(
      false,
    );
    expect(runtime.rootCount()).toBe(0);
    expect(report).toHaveBeenCalledWith(
      expect.stringContaining("/src/missing.tsx#default"),
      failure,
    );
  });

  it.each([
    ["redirect()", () => redirect("/sign-in")],
    ["notFound()", () => notFound()],
  ])("follows a %s of an island, whose server HTML stays meanwhile", async (name, leave) => {
    function Leave() {
      const [leaves, setLeaves] = useState(false);
      if (leaves) leave();
      return <button onClick={() => setLeaves(true)}>Leave</button>;
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      Leave,
      "/src/leave.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString(<Boundary />);
    const report = vi.fn();
    const navigate = vi.fn(async () => {});
    const replace = vi.fn();
    vi.stubGlobal("location", { pathname: "/shop", search: "", hash: "", replace });
    const reportError = vi.fn();
    vi.stubGlobal("__FARM_SPA_ROUTER__", { navigate });
    vi.stubGlobal("__FARM_CLIENT_RUNTIME__", { reportError });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime: React,
      hydrateRoot,
      load: async () => ({ __farm_client_boundary_originals__: { default: Leave } }),
      schedule: async ({ hydrate }) => hydrate(),
      report,
    });

    await act(async () => runtime.hydrate(document));
    await act(async () => document.querySelector("button")!.click());
    vi.unstubAllGlobals();

    expect({ navigate: navigate.mock.calls, replace: replace.mock.calls }).toEqual(
      name === "redirect()"
        ? { navigate: [["/sign-in", { replace: true }]], replace: [] }
        : { navigate: [], replace: [["/shop/__farm_not_found"]] },
    );
    expect(document.querySelector("button")?.textContent).toBe("Leave");
    expect(report).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("restores SSR when the isolated root throws during hydration", async () => {
    function ServerComponent() {
      return <button data-server-content>Server content</button>;
    }
    function BrokenClientComponent(): React.ReactNode {
      throw new Error("client render failed");
    }
    const Boundary = createFarmIsolatedClientBoundary(
      React,
      ServerComponent,
      "/src/broken.tsx",
      "default",
      "load",
    );
    document.body.innerHTML = renderToString(<Boundary />);
    const container = document.querySelector("f-island")!;
    const serverHTML = container.innerHTML;
    const report = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime: React,
      hydrateRoot,
      load: async () => ({
        __farm_client_boundary_originals__: { default: BrokenClientComponent },
      }),
      schedule: async ({ hydrate }) => hydrate(),
      report,
    });

    const reportError = vi.fn();
    vi.stubGlobal("__FARM_CLIENT_RUNTIME__", { reportError });
    await act(async () => runtime.hydrate(document));
    await act(async () => Promise.resolve());
    vi.unstubAllGlobals();

    expect(container.innerHTML).toBe(serverHTML);
    expect(container.hasAttribute("data-farm-hydrated")).toBe(false);
    expect(container.hasAttribute("data-farm-island-hydrated")).toBe(false);
    expect(runtime.rootCount()).toBe(0);
    const failure = expect.objectContaining({ message: "client render failed" });
    expect(report).toHaveBeenCalledWith(
      expect.stringContaining("/src/broken.tsx#default"),
      failure,
    );
    // The client plugins' error hook and the dev error overlay hear of it too.
    expect(reportError.mock.calls).toEqual([[failure, "hydration"]]);
  });
});

describe("islands in a page a hydrating layout keeps as server HTML", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function Counter({ label }: { label: string }) {
    const [count, setCount] = useState(0);
    return (
      <button data-island={label} onClick={() => setCount((value) => value + 1)}>
        {label} {count}
      </button>
    );
  }
  const CounterBoundary = createFarmIsolatedClientBoundary(
    React,
    Counter,
    "/src/counter.tsx",
    "default",
    "load",
  );
  const pageHtml = (label: string) =>
    renderToString(
      <main>
        <p>Server text</p>
        <CounterBoundary label={label} />
      </main>,
    );

  it("starts them after the layout hydrates, and swaps them when the page HTML changes", async () => {
    const runtime = createRuntime({
      "/src/counter.tsx": { __farm_client_boundary_originals__: { default: Counter } },
    });
    const ServerPage = createFarmServerPageBoundary(React, runtime);
    const layout = (html: string) => (
      <section data-layout>
        <ServerPage id="__farm_page__" dangerouslySetInnerHTML={{ __html: html }} />
      </section>
    );

    const container = document.createElement("div");
    container.innerHTML = renderToString(layout(pageHtml("first")));
    document.body.append(container);
    let root!: ReturnType<typeof hydrateRoot>;
    await act(async () => {
      root = hydrateRoot(container, layout(pageHtml("first")));
    });
    await act(async () => {});

    const first = container.querySelector<HTMLButtonElement>('[data-island="first"]')!;
    await act(async () => first.click());
    expect(first.textContent).toBe("first 1");
    expect(runtime.rootCount()).toBe(1);

    // Client navigation inside the shared layout: React replaces the page HTML in place.
    await act(async () => root.render(layout(pageHtml("second"))));
    await act(async () => {});
    expect(container.querySelector('[data-island="first"]')).toBeNull();
    const second = container.querySelector<HTMLButtonElement>('[data-island="second"]')!;
    await act(async () => second.click());
    expect(second.textContent).toBe("second 1");
    expect(runtime.rootCount()).toBe(1);

    await act(async () => root.unmount());
    expect(runtime.rootCount()).toBe(0);
  });

  it("does nothing for a page without islands", async () => {
    const runtime = { hydrate: vi.fn(async () => {}), dispose: vi.fn() };
    const ServerPage = createFarmServerPageBoundary(React, runtime);
    const container = document.createElement("div");
    const html = "<main>Server text</main>";
    container.innerHTML = renderToString(<ServerPage dangerouslySetInnerHTML={{ __html: html }} />);
    await act(async () => {
      hydrateRoot(container, <ServerPage dangerouslySetInnerHTML={{ __html: html }} />);
    });
    expect(runtime.hydrate).not.toHaveBeenCalled();
  });
});
