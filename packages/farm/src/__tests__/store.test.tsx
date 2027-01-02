/**
 * @vitest-environment jsdom
 */
import { act, createElement, useState } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore } from "../store";

describe("createStore", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | undefined;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    (globalThis as any).window = globalThis;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }

    container.remove();
    root = undefined;
    delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  });

  it("supports whole-store methods, direct field accessors, and direct custom methods", () => {
    const store = createStore(
      {
        theme: "light" as "light" | "dark",
        sidebar: false,
        count: 0,
      },
      (app) => ({
        toggleSidebar() {
          app.sidebar.set((value) => !value);
        },
        bump() {
          app.count.set((value) => value + 1);
        },
      }),
    );

    expect(store.get()).toEqual({
      theme: "light",
      sidebar: false,
      count: 0,
    });
    expect(store.theme.get()).toBe("light");
    expect(store.get("sidebar")).toBe(false);

    expect(store.set("theme", "dark")).toBe("dark");
    expect(store.theme.get()).toBe("dark");

    store.set({ sidebar: true });
    expect(store.sidebar.get()).toBe(true);

    store.bump();
    expect(store.count.get()).toBe(1);

    store.toggleSidebar();
    expect(store.sidebar.get()).toBe(false);

    store.reset();
    expect(store.get()).toEqual({
      theme: "light",
      sidebar: false,
      count: 0,
    });
  });

  it("notifies only the subscribers whose keys changed", () => {
    const store = createStore({
      theme: "light" as "light" | "dark",
      sidebar: false,
      count: 0,
    });

    const rootListener = [] as number[];
    const sidebarListener = [] as boolean[];
    const pairListener = [] as string[];

    const unsubscribeRoot = store.subscribe(() => {
      rootListener.push(1);
    });
    const unsubscribeSidebar = store.sidebar.subscribe((value) => {
      sidebarListener.push(value);
    });
    const unsubscribePair = store.subscribe(["theme", "sidebar"], (value) => {
      pairListener.push(`${value.theme}:${String(value.sidebar)}`);
    });

    store.count.set((value) => value + 1);
    store.sidebar.set(true);
    store.theme.set("dark");

    unsubscribeRoot();
    unsubscribeSidebar();
    unsubscribePair();

    expect(rootListener).toHaveLength(3);
    expect(sidebarListener).toEqual([true]);
    expect(pairListener).toEqual(["light:true", "dark:true"]);
  });

  /** Hydrates `html` and returns what React had to recover from. */
  const hydrate = (html: string, component: () => React.ReactNode) => {
    container.innerHTML = html;
    const errors: unknown[] = [];
    act(() => {
      root = hydrateRoot(container, createElement(component), {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    return errors;
  };

  it("hydrates what the server rendered after the store has changed", async () => {
    const store = createStore({ theme: "light", sidebar: false });
    function App() {
      const { theme, sidebar } = store.use(["theme", "sidebar"]);
      return createElement(
        "p",
        null,
        `${theme} ${String(sidebar)} ${store.theme()} ${store.use().theme}`,
      );
    }
    const html = renderToString(createElement(App));
    await Promise.resolve();
    // By a click in another island, or on the page before this one.
    store.set({ theme: "dark", sidebar: true });

    const errors = hydrate(html, App);
    expect(errors).toEqual([]);
    expect(container.textContent).toBe("dark true dark dark");
  });

  it("hydrates a component that fills the store it creates", () => {
    function App() {
      const [store] = useState(() => {
        const created = createStore({ items: [] as string[] });
        created.items.set(["one", "two"]);
        return created;
      });
      return createElement("p", null, store.items().join(" "));
    }
    const html = renderToString(createElement(App));
    expect(html).toBe("<p>one two</p>");
    expect(hydrate(html, App)).toEqual([]);
    expect(container.textContent).toBe("one two");
  });

  it("rerenders only components subscribed to the changed keys", () => {
    const store = createStore({
      theme: "light" as "light" | "dark",
      sidebar: false,
    });

    const renderCounts = {
      whole: 0,
      theme: 0,
      sidebar: 0,
      pair: 0,
    };

    function WholeState() {
      const state = store.use();
      renderCounts.whole += 1;
      return createElement(
        "div",
        { "data-testid": "whole" },
        `${state.theme}:${String(state.sidebar)}:${renderCounts.whole}`,
      );
    }

    function ThemeState() {
      const theme = store.theme();
      renderCounts.theme += 1;
      return createElement("div", { "data-testid": "theme" }, `${theme}:${renderCounts.theme}`);
    }

    function SidebarState() {
      const sidebar = store.sidebar();
      renderCounts.sidebar += 1;
      return createElement(
        "div",
        { "data-testid": "sidebar" },
        `${String(sidebar)}:${renderCounts.sidebar}`,
      );
    }

    function PairState() {
      const pair = store.use(["theme", "sidebar"]);
      renderCounts.pair += 1;
      return createElement(
        "div",
        { "data-testid": "pair" },
        `${pair.theme}:${String(pair.sidebar)}:${renderCounts.pair}`,
      );
    }

    function App() {
      return createElement(
        "div",
        null,
        createElement(WholeState),
        createElement(ThemeState),
        createElement(SidebarState),
        createElement(PairState),
      );
    }

    root = createRoot(container);
    act(() => {
      root?.render(createElement(App));
    });

    const initialCounts = { ...renderCounts };

    act(() => {
      store.sidebar.set(true);
    });

    expect(renderCounts.whole).toBe(initialCounts.whole + 1);
    expect(renderCounts.sidebar).toBe(initialCounts.sidebar + 1);
    expect(renderCounts.pair).toBe(initialCounts.pair + 1);
    expect(renderCounts.theme).toBe(initialCounts.theme);

    const afterSidebarCounts = { ...renderCounts };

    act(() => {
      store.theme.set("dark");
    });

    expect(renderCounts.whole).toBe(afterSidebarCounts.whole + 1);
    expect(renderCounts.theme).toBe(afterSidebarCounts.theme + 1);
    expect(renderCounts.pair).toBe(afterSidebarCounts.pair + 1);
    expect(renderCounts.sidebar).toBe(afterSidebarCounts.sidebar);
  });
});
