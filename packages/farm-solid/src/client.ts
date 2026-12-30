import type { FarmRendererRouteState } from "@farm.js/core/renderer";
import { createMemo, createSignal, sharedConfig, type Setter } from "solid-js";
import { hydrate as solidHydrate, render as solidRender } from "solid-js/web";
import SolidCompat, {
  FARM_SOLID_RENDER_ID_ATTRIBUTE,
  Fragment,
  Suspense,
  ErrorBoundary,
  createElement,
  isValidElement,
  materializeSolidElement,
  materializeSolidRoot,
} from "./runtime";

export { Fragment, Suspense, ErrorBoundary, createElement, isValidElement };

export interface FarmSolidRoot {
  render(element: unknown): void;
  renderRoute(state: FarmRendererRouteState): void;
  unmount(): void;
}

interface ActiveSolidRoute {
  layouts: FarmRendererRouteState["layouts"];
  setState: Setter<FarmRendererRouteState>;
}

function hasSameLayouts(
  current: FarmRendererRouteState["layouts"],
  next: FarmRendererRouteState["layouts"],
): boolean {
  return (
    current.length === next.length &&
    current.every(
      (layout, index) =>
        layout.pattern === next[index]?.pattern &&
        layout.Component === next[index]?.Component &&
        // A mounted layout has a prop for each slot it was mounted with.
        Object.keys(next[index]?.slots ?? {}).every((name) => name in (layout.slots ?? {})),
    )
  );
}

/** Called in the root that renders the route: it owns the memos of the layouts' slots. */
function createSolidRouteElement(readState: () => FarmRendererRouteState): unknown {
  const initialState = readState();
  let wrapped: unknown = null;

  for (let index = initialState.layouts.length - 1; index >= 0; index -= 1) {
    const layout = initialState.layouts[index]!;
    const child = wrapped;
    const props: Record<string, unknown> = {};
    Object.defineProperties(props, {
      children: {
        configurable: true,
        enumerable: true,
        get: index === initialState.layouts.length - 1 ? () => readState().page : () => child,
      },
      params: {
        configurable: true,
        enumerable: true,
        get: () => readState().params,
      },
    });
    for (const name of Object.keys(layout.slots ?? {})) {
      // Core passes the same element while a slot stays, so its DOM stays, too.
      const slot = createMemo(() => readState().layouts[index]?.slots?.[name]);
      Object.defineProperty(props, name, {
        configurable: true,
        enumerable: true,
        get: () => materializeSolidElement(slot()),
      });
    }
    wrapped = createElement(layout.Component, props);
    wrapped = createElement(
      "div",
      {
        "data-farm-layout-boundary": "true",
        "data-farm-layout-pattern": layout.pattern,
        style: { display: "contents" },
      },
      wrapped,
    );
  }

  const routeElement = initialState.layouts.length > 0 ? wrapped : initialState.page;
  return initialState.wrap ? initialState.wrap(routeElement) : routeElement;
}

/**
 * The ids a Solid hydration key is built from, one per context. Solid writes a
 * count below 10 as its digit and a larger one as a letter that says how many
 * digits follow, then the digits: 7, a10, b100. Undefined for a key that does
 * not parse.
 */
function hydrationKeySegments(key: string): string[] | undefined {
  const segments: string[] = [];
  for (let index = 0; index < key.length; ) {
    const extraDigits = key.charCodeAt(index) - 96;
    const length = extraDigits >= 1 && extraDigits <= 25 ? extraDigits + 2 : 1;
    const segment = key.slice(index, index + length);
    if (!/^(?:[a-y]\d+|\d)$/.test(segment) || segment.length !== length) return undefined;
    segments.push(segment);
    index += length;
  }
  return segments;
}

function inferHydrationRenderId(firstHydratableElement: HTMLElement | null): string | undefined {
  const hydrationKey = firstHydratableElement?.dataset.hk;
  const segments = hydrationKey ? hydrationKeySegments(hydrationKey) : undefined;

  // FARMJS creates host elements through Solid's Dynamic component. Solid
  // allocates one context id for Dynamic and another for its host element, so
  // the first key is `${renderId}00`. Recover the owning render id rather than
  // resuming inside Dynamic's already-serialized component context. Compare
  // whole ids: a100 is the eleventh id, a10, then 0, not render id a1.
  if (!segments || segments.length < 2) return undefined;
  if (segments[segments.length - 1] !== "0" || segments[segments.length - 2] !== "0") {
    return undefined;
  }
  return segments.slice(0, -2).join("");
}

interface SolidHydrationEvents {
  events?: Array<[Element, Event]> | null;
  completed?: WeakSet<Element> | null;
}

/**
 * Solid sets `_$HY.done` at the first event after it hydrates. The script that reveals streamed
 * `<Suspense>` content then drops it, because the hydrated page renders that content itself. That
 * holds for the document that is still loading. The content of a page that a navigation opens later
 * has to show, so for that script the mark ends with the load.
 */
function keepSolidContentOfLaterPages(): void {
  const state = (globalThis as { _$HY?: { done?: boolean } })._$HY;
  if (!state || Object.getOwnPropertyDescriptor(state, "done")?.get) return;
  let done = state.done;
  Object.defineProperty(state, "done", {
    configurable: true,
    get: () => done && document.readyState === "loading",
    set(value: boolean) {
      done = value;
    },
  });
}

/**
 * Solid's hydration script queues every delegated event whose nearest
 * `data-hk` element has not hydrated, and replays the queue only as hydrated
 * nodes complete. Nodes the browser rendered itself never complete, so clear
 * what nothing can replay and stop queueing events inside them.
 */
function releaseSolidHydrationEvents(container: Element): void {
  // Solid takes both over from the script when it hydrates something, which may come later.
  const { events, completed } = (globalThis as { _$HY?: SolidHydrationEvents })._$HY ?? {};
  if (!events) return;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const target = events[index]![0];
    if (!target.isConnected || container.contains(target)) events.splice(index, 1);
  }
  const owner = container.closest("[data-hk]");
  if (owner) completed?.add(owner);
}

/** Replaces what the container shows with DOM the browser renders itself. */
function renderNewDom(factory: () => any, container: Element): () => void {
  container.replaceChildren();
  const dispose = solidRender(factory, container);
  releaseSolidHydrationEvents(container);
  return dispose;
}

function hydrateOrRender(factory: () => any, container: Element): () => void {
  keepSolidContentOfLaterPages();
  // Solid hydrates until the first event after a hydration. Later pages render new DOM.
  if (!sharedConfig.done) {
    const firstHydratableElement = container.querySelector<HTMLElement>("[data-hk]");
    const dispose = solidHydrate(factory, container, {
      renderId:
        container.getAttribute(FARM_SOLID_RENDER_ID_ATTRIBUTE) ??
        inferHydrationRenderId(firstHydratableElement),
    });

    // Renderer-neutral FARMJS wrappers can introduce a hydration-context
    // prefix that Solid cannot recover from a nested page container alone. If
    // Solid replaced the first server node instead of claiming it, remount the
    // subtree normally so it is interactive rather than leaving detached
    // event handlers behind.
    if (!firstHydratableElement || container.contains(firstHydratableElement)) return dispose;
    dispose();
  }
  return renderNewDom(factory, container);
}

function createManagedRoot(
  container: Element,
  element?: unknown,
  hydration = false,
  initialRouteState?: FarmRendererRouteState,
): FarmSolidRoot {
  let dispose: (() => void) | undefined;
  let activeRoute: ActiveSolidRoute | undefined;

  const mount = (next: unknown, shouldHydrate: boolean) => {
    dispose?.();
    activeRoute = undefined;
    const factory = () => materializeSolidRoot(next) as any;
    dispose = (shouldHydrate ? hydrateOrRender : renderNewDom)(factory, container);
  };

  const mountRoute = (state: FarmRendererRouteState, shouldHydrate: boolean) => {
    dispose?.();
    const [readState, setState] = createSignal(state, { equals: false });
    activeRoute = { layouts: state.layouts, setState };
    const factory = () => materializeSolidRoot(createSolidRouteElement(readState)) as any;
    dispose = (shouldHydrate ? hydrateOrRender : renderNewDom)(factory, container);
  };

  if (initialRouteState) mountRoute(initialRouteState, hydration);
  else if (arguments.length >= 2) mount(element, hydration);

  return {
    render(next) {
      mount(next, false);
    },
    renderRoute(state) {
      if (activeRoute && hasSameLayouts(activeRoute.layouts, state.layouts)) {
        activeRoute.setState(state);
        return;
      }
      mountRoute(state, false);
    },
    unmount() {
      dispose?.();
      dispose = undefined;
      activeRoute = undefined;
      container.replaceChildren();
    },
  };
}

export function createRoot(container: Element): FarmSolidRoot {
  return createManagedRoot(container);
}

export function hydrateRoot(
  container: Element,
  element: unknown,
  routeState?: FarmRendererRouteState,
): FarmSolidRoot {
  return createManagedRoot(container, element, true, routeState);
}

/**
 * Solid looks up the data a server render sent by hydration key, and each page counts its keys from
 * the start. Data of an earlier page would answer for a resource that has none in this one, such as
 * one that loads only in the browser. Islands of a layout that stays may still need theirs.
 */
function forgetSolidDataOfEarlierPages(): void {
  const data = (globalThis as { _$HY?: { r?: Record<string, unknown> } })._$HY?.r;
  if (!data) return;
  const page = '[data-farm-segment="page"]';
  const kept: string[] = [];
  for (const root of document.querySelectorAll(`[${FARM_SOLID_RENDER_ID_ATTRIBUTE}]`)) {
    if (root.closest(page) || root.querySelector(page)) continue;
    kept.push(root.getAttribute(FARM_SOLID_RENDER_ID_ATTRIBUTE)!);
  }
  for (const key of Object.keys(data)) {
    if (!kept.some((renderId) => key.startsWith(renderId))) delete data[key];
  }
}

/**
 * Puts streamed `<Suspense>` content into place in a page Farm parsed outside the document. Solid
 * writes it after the page as `<template id="key">`, with a script that puts it where the fallback
 * is: from `<template id="pl-key">` to the comment `pl-key`. That script runs only in the document.
 * Farm calls this for each page a navigation opens, before the page's own scripts bring its data.
 */
export function revealStreamedContent(root: ParentNode): void {
  forgetSolidDataOfEarlierPages();
  for (const content of root.querySelectorAll<HTMLTemplateElement>("template[id]")) {
    const placeholder = `pl-${content.id}`;
    let node: ChildNode | null | undefined = Array.from(root.querySelectorAll("template")).find(
      (template) => template.id === placeholder,
    );
    if (!node) continue;
    while (node && !(node instanceof Comment && node.data === placeholder)) {
      const next: ChildNode | null = node.nextSibling;
      node.remove();
      node = next;
    }
    // The script still runs when the page moves into the document, and removes the empty template.
    node?.replaceWith(content.content);
  }
}

export default SolidCompat;
