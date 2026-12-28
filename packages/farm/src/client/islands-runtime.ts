/**
 * @internal Islands mode's runtime (`serverComponents: { mode: "islands" }`), run by
 * islx. Generated code imports these in islands mode under the names the isolated-hydration
 * runtime uses, so the rest of Farm's runtime stays the same; apps on isolated hydration without
 * islands mode never load islx.
 */
import {
  enhanceForms,
  hookEventName,
  setActionInterceptor,
  setActionNavigator,
} from "@farm.js/islx/client";
import { farmIslandsLazyActionInterceptor } from "../islands-action-call";
import * as React from "react";
import {
  IslandsProvider,
  Outlet,
  isolateIslands,
  renderServerTree,
  withinClientRoot,
} from "@farm.js/islx/react";
import {
  createHydrationRuntime,
  createServerHtml,
  endStreamedContent,
  type createServerTreeElement,
  type createServerTreeLayout,
} from "@farm.js/islx/react/client";
import type { FarmIslandStrategy } from "../island";
import { reportFarmIslandError } from "./island-errors";
import { followFarmNavigationControl, isFarmNavigationControl } from "./navigation-control";
import { FARM_ISLAND_ELEMENT, getFarmIslandValuesServer } from "./island-value-protocol";
import { withFarmIslandRenderedUrl } from "./rendered-url";

export interface FarmIslandsRuntimeOptions {
  load(reference: string): Promise<Record<string, unknown>>;
  schedule(options: {
    container: Element;
    strategy: FarmIslandStrategy;
    signal?: AbortSignal;
    hydrate(): Promise<void>;
  }): Promise<unknown>;
  wrap?(element: React.ReactElement): React.ReactNode;
  report?(message: string, error?: unknown): void;
}

// The return types below name islx's functions instead of the React types they infer to: those are
// islx's copy of the React types, which Farm's declarations cannot always name (TS2742 when the
// hoisted @types/react differs from Farm's own).

const HYDRATED_ATTRIBUTE = "data-farm-hydrated";
const HYDRATED_ISLAND_SELECTOR = `${FARM_ISLAND_ELEMENT}[${HYDRATED_ATTRIBUTE}]`;

// islx shares the element each island hydrated into through its own contexts, one set per React copy.
type IslxContexts = { container: React.Context<Element | null> };
const NO_CONTAINER = React.createContext<Element | null>(null);

function getIslxContainerContext(): React.Context<Element | null> {
  const contexts = (
    globalThis as typeof globalThis & Record<symbol, WeakMap<object, IslxContexts> | undefined>
  )[Symbol.for("islx.react.contexts")];
  return contexts?.get(React.createElement)?.container ?? NO_CONTAINER;
}

function IslandRenderedUrl({ children }: { children?: React.ReactNode }) {
  return withFarmIslandRenderedUrl(React, React.useContext(getIslxContainerContext()), children);
}

type Router = {
  refresh?(options?: { scroll?: boolean }): Promise<void>;
  navigate?(href: string): Promise<void>;
};

/**
 * Hydrates islands with Farm's scheduler and providers; actions (from islands, and from forms in
 * server components) refresh through Farm's router.
 */
export function createFarmIsolatedHydrationRuntime(options: FarmIslandsRuntimeOptions) {
  const report =
    options.report ??
    ((message: string, error?: unknown) => console.error(`[islx] ${message}`, error));
  const runtime = createHydrationRuntime({
    load: options.load,
    schedule: options.schedule as Parameters<typeof createHydrationRuntime>[0]["schedule"],
    wrap: (element) =>
      React.createElement(IslandRenderedUrl, null, options.wrap ? options.wrap(element) : element),
    report(message, error) {
      if (!isFarmNavigationControl(error)) report(message, error);
    },
  });
  const router = () => (window as Window & { __FARM_SPA_ROUTER__?: Router }).__FARM_SPA_ROUTER__;
  // Server functions and queries on islx's calls: their cache entries, invalidations and errors,
  // handled by code the first call imports (RFC 0013).
  setActionInterceptor(farmIslandsLazyActionInterceptor);
  setActionNavigator({
    refresh: () => router()?.refresh?.({ scroll: false }),
    navigate: (href) => {
      const current = router();
      return current?.navigate ? current.navigate(href) : location.assign(href);
    },
  });
  // A form written in a server component posts its action without a page load once this runs,
  // and the page refreshes keeping island state; before, it posts natively.
  enhanceForms();
  // Islands carry the marker isolated hydration sets: on once React commits the island, off when
  // it fails or is disposed.
  document.addEventListener(hookEventName("hydrate"), (event) => {
    (event as CustomEvent<{ element?: Element }>).detail?.element?.setAttribute(
      HYDRATED_ATTRIBUTE,
      "true",
    );
  });
  document.addEventListener(hookEventName("islandError"), (event) => {
    const { element, error } = (event as CustomEvent<{ element: Element; error: unknown }>).detail;
    element.removeAttribute(HYDRATED_ATTRIBUTE);
    if (!followFarmNavigationControl(error)) reportFarmIslandError(error);
  });
  return {
    hydrate: runtime.hydrate,
    carryOver: runtime.carryOver,
    updateModule: runtime.update,
    dispose(scope: Node) {
      runtime.dispose(scope);
      if (scope instanceof Element && scope.matches(HYDRATED_ISLAND_SELECTOR)) {
        scope.removeAttribute(HYDRATED_ATTRIBUTE);
      }
      if ("querySelectorAll" in scope) {
        for (const island of (scope as ParentNode).querySelectorAll(HYDRATED_ISLAND_SELECTOR)) {
          island.removeAttribute(HYDRATED_ATTRIBUTE);
        }
      }
    },
    rootCount: runtime.rootCount,
    // A streamed navigation ended: boundaries it never completed render in the browser.
    endStream: endStreamedContent,
  };
}

/** A page a hydrating layout keeps as server HTML; its islands start inside it. */
export function createFarmServerPageBoundary(
  _React: typeof React,
  runtime: Parameters<typeof createServerHtml>[0],
): ReturnType<typeof createServerHtml> {
  return createServerHtml(runtime);
}

/** A layout that hydrates as one React root: its client components join that root. */
export function wrapFarmIsolatedClientGraph(
  _React: typeof React,
  element: React.ReactNode,
): ReturnType<typeof withinClientRoot> {
  return withinClientRoot(element);
}

/** The page such a layout keeps as server HTML: its client components are islands again. */
export function isolateFarmServerPageGraph(
  _React: typeof React,
  element: React.ReactNode,
): ReturnType<typeof isolateIslands> {
  return isolateIslands(element);
}

/** An async page under a hydrating layout, as a server tree the browser rebuilds in its root. */
export function renderFarmServerTreePage(
  _React: typeof React,
  element: React.ReactNode,
  options: { isolate?(element: React.ReactNode): React.ReactNode; payloadOnly?: boolean },
): ReturnType<typeof renderServerTree> {
  return renderServerTree(element, {
    isolate: options.isolate,
    payloadOnly: options.payloadOnly,
    // The values this request's browser holds (Farm's request store).
    held: getFarmIslandValuesServer()?.held() ?? null,
  });
}

let serverTrees: Promise<typeof import("./islands-server-tree")> | undefined;

/**
 * islx's server trees, imported with a page's first one: a page of islands only never loads them
 * or the reviving code they import (RFC 0013). After a failed import, the next call imports them
 * again.
 */
function loadServerTrees(): Promise<typeof import("./islands-server-tree")> {
  return (serverTrees ??= import("./islands-server-tree").catch((error: unknown) => {
    serverTrees = undefined;
    throw error;
  }));
}

/** Rebuilds a server-tree page in the browser, inside the layout's React root. */
export function createFarmServerTreeElement(
  _React: typeof React,
  source: ParentNode | string,
  options: {
    load(reference: string): Promise<Record<string, unknown>>;
    ServerHtml: React.ComponentType<any>;
    key?: string;
  },
): ReturnType<typeof createServerTreeElement> {
  return loadServerTrees().then((trees) =>
    trees.createServerTreeElement(source, {
      load: options.load,
      ServerHtml: options.ServerHtml,
      key: options.key,
    }),
  );
}

/**
 * A layout around a client provider, as a server tree (islands mode): its module stays on the
 * server, and the browser rebuilds it with the page at its outlet, so the page reads its context.
 * `outlets` are what the layout receives as elements: `children`, and its route slots.
 */
export function renderFarmServerTreeLayout(
  Layout: React.ComponentType<any>,
  props: Record<string, unknown>,
  outlets: Record<string, React.ReactNode>,
  scope: string,
): ReturnType<typeof renderServerTree> {
  const outletProps: Record<string, React.ReactNode> = {};
  for (const name of Object.keys(outlets)) {
    outletProps[name] = React.createElement(Outlet, name === "children" ? {} : { name });
  }
  return renderServerTree(React.createElement(Layout, { ...props, ...outletProps }), {
    isolate: isolateIslands,
    outlets,
    scope,
    held: getFarmIslandValuesServer()?.held() ?? null,
  });
}

/** Rebuilds a server-tree layout in the browser; null when `source` has no tree for it. */
export function createFarmServerTreeLayout(
  _React: typeof React,
  source: ParentNode | string,
  scope: string,
  options: {
    load(reference: string): Promise<Record<string, unknown>>;
    ServerHtml: React.ComponentType<any>;
    onUpdate?(): void;
  },
): ReturnType<typeof createServerTreeLayout> {
  return loadServerTrees().then((trees) => trees.createServerTreeLayout(source, scope, options));
}

/**
 * One server render of a page. Its islands write each large value once per render: a request that
 * renders twice (a page that calls notFound(), or a synchronous attempt that suspended and
 * streams instead) sends the values again in the render that reaches the browser.
 */
export function withFarmIslandsRender(element: React.ReactNode): React.ReactElement {
  return React.createElement(
    IslandsProvider,
    { held: getFarmIslandValuesServer()?.held() ?? null },
    element,
  );
}
