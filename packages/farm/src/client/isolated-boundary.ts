import type React from "react";
import type { FarmIslandStrategy } from "../island";
import { restoreIslandPosition } from "../renderer/react/page-position";
import { getFarmActionId } from "./action-reference";
import { markFarmClientReference, updateFarmServerTreeModule } from "./client-reference";
import { reportFarmIslandError } from "./island-errors";
import { followFarmNavigationControl } from "./navigation-control";
import { withFarmIslandRenderedUrl } from "./rendered-url";
import { getSharedReactContext } from "./shared-react-context";
import {
  FARM_ACTION_TAG,
  FARM_ISLAND_ELEMENT,
  FARM_OBJECT_TAG,
  FARM_PROPS_SCRIPT_TYPE,
  FARM_REFERENCE_TAG,
  FARM_SLOT_ELEMENT,
  FARM_SLOT_TAG,
  FARM_TAG,
  FARM_TAG_VALUE,
  FARM_VALUE_SCRIPT_TYPE,
  type FarmIslandValueStore,
  getFarmIslandValuesServer,
  getFarmTag,
} from "./island-value-protocol";

/** Selects an island element. */
const ISLAND_SELECTOR = `${FARM_ISLAND_ELEMENT}[src]`;

// Tagged objects the runtime made (slots), as opposed to app data that has its own "$" key.
const runtimeTagged = new WeakSet<object>();

const REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element");
const LEGACY_REACT_ELEMENT_TYPE = Symbol.for("react.element");

function getBoundaryGraphContext(ReactRuntime: typeof React): React.Context<boolean> {
  return getSharedReactContext(ReactRuntime, "farm.isolated-hydration.client-graph-context", false);
}

function serializeBoundaryProps(value: unknown, seen = new Set<object>()): unknown {
  // Islands mode: the server's codec marks values JSON cannot hold (Date, Map, BigInt, …).
  const codec = getFarmIslandValuesServer();
  const leaf = codec?.encodeLeaf(value);
  if (leaf) return leaf;
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("non-finite numbers are not serializable");
    return value;
  }
  if (typeof value === "undefined") {
    throw new TypeError("undefined values are not serializable");
  }
  if (typeof value === "function") {
    // A server action passes as a reference the browser can call (islands mode).
    const actionId = getFarmActionId(value);
    if (actionId) return { [FARM_TAG]: FARM_ACTION_TAG, [FARM_TAG_VALUE]: actionId };
  }
  if (typeof value !== "object") {
    throw new TypeError(`${typeof value} values are not serializable`);
  }
  if (
    (value as { $$typeof?: symbol }).$$typeof === REACT_ELEMENT_TYPE ||
    (value as { $$typeof?: symbol }).$$typeof === LEGACY_REACT_ELEMENT_TYPE
  ) {
    throw new TypeError("React elements cannot cross an isolated hydration boundary");
  }
  if (seen.has(value)) throw new TypeError("circular props are not serializable");
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => serializeBoundaryProps(entry, seen));
    if (codec && value instanceof Map) {
      return {
        [FARM_TAG]: "M",
        [FARM_TAG_VALUE]: Array.from(value, ([key, entry]) => [
          serializeBoundaryProps(key, seen),
          serializeBoundaryProps(entry, seen),
        ]),
      };
    }
    if (codec && value instanceof Set) {
      return {
        [FARM_TAG]: "S",
        [FARM_TAG_VALUE]: Array.from(value, (entry) => serializeBoundaryProps(entry, seen)),
      };
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("class instances are not serializable");
    }
    const serialized = Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, serializeBoundaryProps(entry, seen)]),
    );
    // Islands mode: app data that has its own "$" key travels wrapped, never read as a tag.
    return codec &&
      !runtimeTagged.has(value) &&
      Object.prototype.hasOwnProperty.call(value, FARM_TAG)
      ? { [FARM_TAG]: FARM_OBJECT_TAG, [FARM_TAG_VALUE]: serialized }
      : serialized;
  } finally {
    seen.delete(value);
  }
}

function serializeBoundaryPayload(value: unknown): string {
  return escapeScriptJson(JSON.stringify(serializeBoundaryProps(value)));
}

function escapeScriptJson(json: string): string {
  return json
    .replace(/&/g, "\\u0026")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const SLOT_ELEMENT = FARM_SLOT_ELEMENT;

function isReactElementValue(value: unknown): value is React.ReactElement {
  const type = (value as { $$typeof?: symbol } | null)?.$$typeof;
  return type === REACT_ELEMENT_TYPE || type === LEGACY_REACT_ELEMENT_TYPE;
}

/**
 * Server output passed to an island (`children`, or any element prop) travels as a DOM slot: it
 * renders once, inside an `<f-slot>` marker, and the serialized props carry only a reference.
 * The browser reads the slot's HTML back from the page instead of receiving it twice.
 */
function slotReference(id: string): Record<string, unknown> {
  const reference = { [FARM_TAG]: FARM_SLOT_TAG, [FARM_TAG_VALUE]: id };
  runtimeTagged.add(reference);
  return reference;
}

function splitSlotProps(
  ReactRuntime: typeof React,
  value: unknown,
  slotPrefix: string,
  counter: { next: number },
): { render: unknown; wire: unknown } {
  if (isReactElementValue(value)) {
    const id = `${slotPrefix}${counter.next++}`;
    return {
      render: ReactRuntime.createElement(
        SLOT_ELEMENT,
        { key: value.key ?? id, name: id, style: { display: "contents" } },
        value,
      ),
      wire: slotReference(id),
    };
  }
  if (Array.isArray(value)) {
    const parts = value.map((entry) => splitSlotProps(ReactRuntime, entry, slotPrefix, counter));
    return { render: parts.map((part) => part.render), wire: parts.map((part) => part.wire) };
  }
  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return { render: value, wire: value };
    const render: Record<string, unknown> = {};
    const wire: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const part = splitSlotProps(ReactRuntime, entry, slotPrefix, counter);
      render[key] = part.render;
      wire[key] = part.wire;
    }
    return { render, wire };
  }
  return { render: value, wire: value };
}

/**
 * Turns slot references back into elements that keep the server HTML already in `container`.
 * Values without a slot come back as they are, so islands sharing a value share one object.
 */
// `NOT_A_FARM_MARKER` in island-codec.ts, without importing the codec into every bundle.
const FARM_NOT_A_MARKER = Symbol.for("farm.codec.not-a-marker");

type FarmMarkerDecoder = (
  object: Record<string, unknown>,
  decodeChild: (value: unknown) => unknown,
) => unknown;

function reviveSlotProps(
  ReactRuntime: typeof React,
  value: unknown,
  container: Element,
  actions?: (id: string) => unknown,
  decode?: FarmMarkerDecoder,
): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const revived = value.map((entry) => {
      const next = reviveSlotProps(ReactRuntime, entry, container, actions, decode);
      if (next !== entry) changed = true;
      return next;
    });
    return changed ? revived : value;
  }
  if (!value || typeof value !== "object") return value;
  // Tags are read only in islands mode, where the server writes them; elsewhere props are JSON.
  const tag = decode || actions ? getFarmTag(value) : undefined;
  const data = tag === undefined ? undefined : (value as Record<string, unknown>)[FARM_TAG_VALUE];
  if (tag === FARM_ACTION_TAG && typeof data === "string") {
    if (!actions) throw new Error("server action props need islands mode");
    return actions(data);
  }
  if (tag === FARM_SLOT_TAG && typeof data === "string") {
    let html = "";
    for (const slot of container.querySelectorAll(SLOT_ELEMENT)) {
      if (slot.getAttribute("name") === data) {
        html = slot.innerHTML;
        break;
      }
    }
    return ReactRuntime.createElement(SLOT_ELEMENT, {
      key: data,
      name: data,
      style: { display: "contents" },
      suppressHydrationWarning: true,
      dangerouslySetInnerHTML: { __html: html },
    });
  }
  if (tag === FARM_REFERENCE_TAG) throw new Error(`island value ${String(data)} was not resolved`);
  if (tag !== undefined) {
    // A value JSON cannot hold (Date, Map, BigInt, …), or app data wrapped as `o`.
    if (!decode) throw new Error("typed props need islands mode");
    const decoded = decode(value as Record<string, unknown>, (child) =>
      reviveSlotProps(ReactRuntime, child, container, actions, decode),
    );
    if (decoded !== FARM_NOT_A_MARKER) return decoded;
  }
  let changed = false;
  const revived: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const next = reviveSlotProps(ReactRuntime, entry, container, actions, decode);
    // defineProperty, not assignment: a "__proto__" key stays an ordinary property.
    Object.defineProperty(revived, key, {
      value: next,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    if (next !== entry) changed = true;
  }
  return changed ? revived : value;
}

/** @internal Keeps client-to-client imports inside one isolated React root. */
export function wrapFarmIsolatedClientGraph(
  ReactRuntime: typeof React,
  element: React.ReactNode,
): React.ReactElement {
  const Context = getBoundaryGraphContext(ReactRuntime);
  return ReactRuntime.createElement(Context.Provider, { value: true }, element);
}

/**
 * @internal Starts a fresh island scope below a hydrating layout's client graph. The layout keeps
 * a page that does not hydrate as server HTML, so that page's client components are islands of
 * their own, not part of the layout's React tree.
 */
export function isolateFarmServerPageGraph(
  ReactRuntime: typeof React,
  element: React.ReactNode,
): React.ReactElement {
  const Context = getBoundaryGraphContext(ReactRuntime);
  return ReactRuntime.createElement(Context.Provider, { value: false }, element);
}

/** @internal Generated by Farm's experimental isolated-hydration transform. */
const warnedUnserializableBoundaries = new Set<string>();

export function createFarmIsolatedClientBoundary(
  ReactRuntime: typeof React,
  Component: React.ComponentType<any>,
  moduleReference: string,
  exportName: string,
  islandStrategy: FarmIslandStrategy,
  boundaryOptions: { slots?: boolean; values?: boolean } = {},
): React.ComponentType<any> {
  function FarmIsolatedClientBoundary(props: Record<string, unknown>) {
    const Context = getBoundaryGraphContext(ReactRuntime);
    const belongsToParentClientGraph = ReactRuntime.useContext(Context);

    if (belongsToParentClientGraph) {
      return ReactRuntime.createElement(Component, props);
    }
    // In an array, the id tells the island's whole position (see `restoreIslandPosition`).
    return [ReactRuntime.createElement(FarmIsland, { key: "island", props })];
  }

  function FarmIsland({ props }: { props: Record<string, unknown> }) {
    const Context = getBoundaryGraphContext(ReactRuntime);
    const boundaryId = ReactRuntime.useId();

    let serializedProps: string;
    let renderProps = props;
    let valueScripts: React.ReactElement[] = [];
    try {
      if (boundaryOptions.slots) {
        const { render, wire } = splitSlotProps(ReactRuntime, props, `${boundaryId}s`, { next: 0 });
        renderProps = render as Record<string, unknown>;
        const values = boundaryOptions.values ? getFarmIslandValuesServer() : undefined;
        if (values) {
          // Large values travel in scripts of their own, keyed by content, and a navigation
          // leaves out the ones the browser already holds.
          const addressed = values.address(serializeBoundaryProps(wire) as Record<string, unknown>);
          serializedProps = escapeScriptJson(addressed.json);
          valueScripts = values.select(addressed, values.held()).map((value) =>
            ReactRuntime.createElement("script", {
              key: value.key,
              type: FARM_VALUE_SCRIPT_TYPE,
              name: value.key,
              dangerouslySetInnerHTML: { __html: escapeScriptJson(value.json) },
            }),
          );
        } else {
          serializedProps = serializeBoundaryPayload(wire);
        }
      } else {
        serializedProps = serializeBoundaryPayload(props);
      }
    } catch (error) {
      // Once per component and failure: an async page passes the same props on every request.
      const message = error instanceof Error ? error.message : String(error);
      const warningKey = `${moduleReference}#${exportName}:${message}`;
      if (typeof window === "undefined" && !warnedUnserializableBoundaries.has(warningKey)) {
        warnedUnserializableBoundaries.add(warningKey);
        console.warn(
          `[Farm.js] Could not isolate ${moduleReference}#${exportName}: ${message}. The server-rendered component was preserved without client hydration.`,
        );
      }
      return ReactRuntime.createElement(Component, props);
    }

    return ReactRuntime.createElement(
      ReactRuntime.Fragment,
      null,
      ...valueScripts,
      ReactRuntime.createElement(
        FARM_ISLAND_ELEMENT,
        {
          src: moduleReference,
          export: exportName,
          props: boundaryId,
          strategy: islandStrategy,
          style: { display: "contents" },
        },
        ReactRuntime.createElement(
          Context.Provider,
          { value: true },
          ReactRuntime.createElement(Component, renderProps),
        ),
      ),
      ReactRuntime.createElement("script", {
        type: FARM_PROPS_SCRIPT_TYPE,
        htmlFor: boundaryId,
        dangerouslySetInnerHTML: { __html: serializedProps },
      }),
    );
  }

  FarmIsolatedClientBoundary.displayName = `FarmIsolated(${
    Component.displayName || Component.name || exportName
  })`;
  markFarmClientReference(FarmIsolatedClientBoundary, {
    reference: moduleReference,
    exportName,
    Component,
  });
  return FarmIsolatedClientBoundary;
}

type FarmIsolatedRoot = {
  render(element: React.ReactNode): void;
  unmount(): void;
};

interface FarmIsolatedRootRecord {
  root: FarmIsolatedRoot;
  Component: React.ComponentType<any>;
  dispose(): void;
  reference: string;
  exportName: string;
  props: Record<string, unknown>;
  serverHTML: string;
  restore(error: unknown): void;
}

interface FarmIsolatedHydrationRootOptions {
  onUncaughtError?: (error: unknown) => void;
  onRecoverableError?: (error: unknown) => void;
}

function isEarlyHydrationUpdate(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message ===
      "This root received an early update, before anything was able hydrate. Switched the entire root to client rendering." ||
      error.message.startsWith("Minified React error #424;"))
  );
}

export interface FarmIsolatedHydrationRuntimeOptions {
  ReactRuntime: typeof React;
  hydrateRoot(
    container: Element,
    element: React.ReactNode,
    options?: FarmIsolatedHydrationRootOptions,
  ): FarmIsolatedRoot;
  load(reference: string): Promise<Record<string, unknown>>;
  schedule(options: {
    container: Element;
    strategy: FarmIslandStrategy;
    signal?: AbortSignal;
    hydrate(): Promise<void>;
  }): Promise<unknown>;
  wrap?(element: React.ReactElement): React.ReactNode;
  report?(message: string, error?: unknown): void;
  /** Islands mode's value store; other modes never send values, so they leave it out. */
  values?: Pick<FarmIslandValueStore, "ingest" | "resolve">;
  /** Islands mode: the function a server action reference in props stands for. */
  actions?(id: string): (...args: unknown[]) => unknown;
  /** Islands mode: decodes props JSON cannot hold (`decodeFarmTagged` in island-codec.ts). */
  decode?: FarmMarkerDecoder;
}

function findBoundaryPayload(container: Element, boundaryId: string): HTMLScriptElement | null {
  const sibling = container.nextElementSibling;
  if (
    sibling instanceof HTMLScriptElement &&
    sibling.type === FARM_PROPS_SCRIPT_TYPE &&
    sibling.getAttribute("for") === boundaryId
  ) {
    return sibling;
  }

  for (const candidate of container.ownerDocument.querySelectorAll<HTMLScriptElement>(
    `script[type="${FARM_PROPS_SCRIPT_TYPE}"]`,
  )) {
    if (candidate.getAttribute("for") === boundaryId) return candidate;
  }
  return null;
}

/** @internal Shared development and production runtime for isolated React roots. */
export function createFarmIsolatedHydrationRuntime(options: FarmIsolatedHydrationRuntimeOptions) {
  const roots = new Map<Element, FarmIsolatedRootRecord>();
  const pending = new Map<Element, AbortController>();
  const report =
    options.report ??
    ((message: string, error?: unknown) => console.warn(`[Farm.js] ${message}`, error));

  const failRoot = (
    container: Element,
    reference: string,
    exportName: string,
    serverHTML: string,
    error: unknown,
  ) => {
    if (!followFarmNavigationControl(error)) {
      report(
        `Could not hydrate isolated client boundary ${reference}#${exportName}. ` +
          "The server-rendered HTML was restored.",
        error,
      );
      reportFarmIslandError(error);
    }
    queueMicrotask(() => {
      try {
        roots.get(container)?.root.unmount();
      } catch {
        // React may already have detached a root that failed during hydration.
      }
      roots.delete(container);
      container.removeAttribute("data-farm-hydrated");
      container.removeAttribute("data-farm-island-hydrated");
      container.innerHTML = serverHTML;
    });
  };

  class FarmIsolatedRootErrorBoundary extends options.ReactRuntime.Component<
    { children?: React.ReactNode; onError(error: unknown): void },
    { failed: boolean }
  > {
    state = { failed: false };

    static getDerivedStateFromError() {
      return { failed: true };
    }

    componentDidCatch(error: unknown) {
      this.props.onError(error);
    }

    render() {
      return this.state.failed ? null : this.props.children;
    }
  }

  const createBoundaryGraph = (
    container: Element,
    Component: React.ComponentType<any>,
    props: Record<string, unknown>,
    restore: (error: unknown) => void,
  ) => {
    const componentElement = restoreIslandPosition(
      options.ReactRuntime,
      container.getAttribute("props") ?? "",
      options.ReactRuntime.createElement(Component, props),
    );
    const wrappedElement = options.wrap ? options.wrap(componentElement) : componentElement;
    return wrapFarmIsolatedClientGraph(
      options.ReactRuntime,
      options.ReactRuntime.createElement(
        FarmIsolatedRootErrorBoundary,
        { onError: restore },
        withFarmIslandRenderedUrl(options.ReactRuntime, container, wrappedElement),
      ),
    );
  };

  /** The props an island's server HTML carries, with values, slots and actions revived. */
  function readBoundaryProps(container: Element, boundaryId: string): Record<string, unknown> {
    const payload = findBoundaryPayload(container, boundaryId);
    if (!payload) throw new Error(`serialized props ${boundaryId} were not found`);
    const parsedProps = JSON.parse(payload.textContent || "{}");
    if (!parsedProps || typeof parsedProps !== "object" || Array.isArray(parsedProps)) {
      throw new Error("serialized props must be an object");
    }
    let resolvedProps: unknown = parsedProps;
    if (payload.textContent?.includes(`"${FARM_TAG}":"${FARM_REFERENCE_TAG}"`)) {
      if (!options.values) throw new Error("island values need islands mode");
      options.values.ingest(container.ownerDocument);
      resolvedProps = options.values.resolve(parsedProps);
    }
    return reviveSlotProps(
      options.ReactRuntime,
      resolvedProps,
      container,
      options.actions,
      options.decode,
    ) as Record<string, unknown>;
  }

  const topLevelBoundaries = (scope: ParentNode) =>
    Array.from(scope.querySelectorAll<Element>(ISLAND_SELECTOR)).filter(
      (container) => !container.parentElement?.closest(ISLAND_SELECTOR),
    );
  const boundaryKey = (container: Element) =>
    `${container.getAttribute("src")}#${container.getAttribute("export") || "default"}`;

  /**
   * Keeps the live islands of `current` across a refresh of the same page: each island in `next`
   * that renders the same component as a live one at the same position takes over that root,
   * re-rendered with its new props, so its state survives as it would in one React tree. Call it
   * before disposing `current`; islands it does not carry over hydrate from `next` as usual.
   */
  function carryOver(current: ParentNode, next: ParentNode): number {
    const live = new Map<string, Element[]>();
    for (const container of topLevelBoundaries(current)) {
      if (!roots.has(container)) continue;
      const key = boundaryKey(container);
      live.set(key, [...(live.get(key) ?? []), container]);
    }
    let carried = 0;
    for (const container of topLevelBoundaries(next)) {
      const previous = live.get(boundaryKey(container))?.shift();
      const record = previous && roots.get(previous);
      const boundaryId = container.getAttribute("props");
      if (!previous || !record || !boundaryId) continue;
      try {
        const props = readBoundaryProps(container, boundaryId);
        record.root.render(createBoundaryGraph(previous, record.Component, props, record.restore));
        record.props = props;
        container.replaceWith(previous);
        carried++;
      } catch (error) {
        report(`Could not keep ${boundaryKey(container)} across the refresh.`, error);
      }
    }
    return carried;
  }

  async function hydrate(scope: ParentNode = document, signal?: AbortSignal): Promise<void> {
    const candidates = Array.from(scope.querySelectorAll<Element>(ISLAND_SELECTOR));
    if (scope instanceof Element && scope.matches(ISLAND_SELECTOR)) {
      candidates.unshift(scope);
    }
    const boundaries = candidates.filter((container) => {
      if (roots.has(container) || pending.has(container)) return false;
      return !container.parentElement?.closest(ISLAND_SELECTOR);
    });

    await Promise.all(
      boundaries.map(async (container) => {
        const reference = container.getAttribute("src");
        const boundaryId = container.getAttribute("props");
        const exportName = container.getAttribute("export") || "default";
        const strategy =
          (container.getAttribute("strategy") as FarmIslandStrategy | null) ?? "load";
        if (!reference || !boundaryId) {
          report("An isolated client boundary is missing its module reference or payload ID.");
          return;
        }

        const controller = new AbortController();
        pending.set(container, controller);
        const releasePending = () => {
          if (pending.get(container) === controller) pending.delete(container);
        };
        // An aborted pass will never hydrate this container, so stop reserving it as
        // soon as it aborts rather than when `scheduled` settles. A slow module import
        // keeps the scheduled work pending long after the abort, and until it settles
        // the next pass filters this boundary out and leaves it inert. `dispose` drops
        // its reservations on abort for the same reason.
        controller.signal.addEventListener("abort", releasePending, { once: true });
        const abort = () => controller.abort();
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
        const cleanup = () => {
          signal?.removeEventListener("abort", abort);
          releasePending();
        };

        let scheduled: Promise<unknown>;
        try {
          scheduled = options.schedule({
            container,
            strategy,
            signal: controller.signal,
            hydrate: async () => {
              if (controller.signal.aborted || !container.isConnected) return;
              const serverHTML = container.innerHTML;
              try {
                const module = await options.load(reference);
                if (controller.signal.aborted || !container.isConnected) return;
                const originals = module.__farm_client_boundary_originals__ as
                  | Record<string, unknown>
                  | undefined;
                const Component = originals?.[exportName];
                if (typeof Component !== "function" && typeof Component !== "object") {
                  throw new Error("compiled original export was not found");
                }
                const props = readBoundaryProps(container, boundaryId);

                let rootFailure: unknown;
                const restore = (error: unknown) => {
                  if (rootFailure !== undefined) return;
                  rootFailure = error;
                  failRoot(container, reference, exportName, serverHTML, error);
                  controller.abort();
                };
                const graphElement = createBoundaryGraph(
                  container,
                  Component as React.ComponentType<any>,
                  props as Record<string, unknown>,
                  restore,
                );
                let disposing = false;
                const root = options.hydrateRoot(container, graphElement, {
                  onUncaughtError: restore,
                  onRecoverableError(error) {
                    // React 18/19 also report an early update when unmount cancels a root
                    // before its first commit. Only that synchronous teardown diagnostic
                    // is expected; live-root updates and real mismatches still report.
                    if (disposing && isEarlyHydrationUpdate(error)) return;
                    if (typeof globalThis.reportError === "function") globalThis.reportError(error);
                    else console.error(error);
                  },
                });
                roots.set(container, {
                  root,
                  Component: Component as React.ComponentType<any>,
                  dispose() {
                    disposing = true;
                    try {
                      root.unmount();
                    } finally {
                      disposing = false;
                    }
                  },
                  reference,
                  exportName,
                  props: props as Record<string, unknown>,
                  serverHTML,
                  restore,
                });
                container.setAttribute("data-farm-hydrated", "true");
              } catch (error) {
                // A module import that rejects after this pass was aborted must not
                // restore server HTML over whatever owns the container now, and a
                // failure `restore` already reported must not be reported twice.
                if (controller.signal.aborted) return;
                failRoot(container, reference, exportName, serverHTML, error);
                controller.abort();
              }
            },
          });
        } catch (error) {
          failRoot(container, reference, exportName, container.innerHTML, error);
          controller.abort();
          cleanup();
          return;
        }

        const tracked = Promise.resolve(scheduled)
          .catch((error) => {
            if (!controller.signal.aborted) {
              failRoot(container, reference, exportName, container.innerHTML, error);
              controller.abort();
            }
          })
          .finally(cleanup);
        if (strategy === "load") await tracked;
        else void tracked;
      }),
    );
  }

  function updateModule(reference: string, module: Record<string, unknown>): number {
    const originals = module.__farm_client_boundary_originals__ as
      | Record<string, unknown>
      | undefined;
    // Server-tree pages render the module's components inside the layout's root.
    let updated = updateFarmServerTreeModule(reference, module);

    for (const [container, record] of roots) {
      if (record.reference !== reference) continue;
      const Component = originals?.[record.exportName];
      if (typeof Component !== "function" && typeof Component !== "object") {
        failRoot(
          container,
          record.reference,
          record.exportName,
          record.serverHTML,
          new Error("updated compiled original export was not found"),
        );
        continue;
      }

      try {
        record.root.render(
          createBoundaryGraph(
            container,
            Component as React.ComponentType<any>,
            record.props,
            record.restore,
          ),
        );
        updated++;
      } catch (error) {
        failRoot(container, record.reference, record.exportName, record.serverHTML, error);
      }
    }

    return updated;
  }

  function dispose(scope: Node): void {
    for (const [container, controller] of pending) {
      if (container === scope || scope.contains(container)) {
        controller.abort();
        pending.delete(container);
      }
    }
    for (const [container, record] of roots) {
      if (container === scope || scope.contains(container)) {
        try {
          record.dispose();
        } catch {
          // The DOM owner may already have removed a failed root.
        }
        roots.delete(container);
        container.removeAttribute("data-farm-hydrated");
        container.removeAttribute("data-farm-island-hydrated");
      }
    }
  }

  return {
    hydrate,
    carryOver,
    updateModule,
    dispose,
    rootCount: () => roots.size,
  };
}

/**
 * @internal A page a hydrating layout keeps as verbatim server HTML. React owns only the
 * wrapper, so the islands inside start after React commits that HTML and stop when it is
 * replaced on navigation or the layout unmounts. The containers are captured when they start
 * because React has already swapped the HTML by the time the cleanup runs.
 */
export function createFarmServerPageBoundary(
  ReactRuntime: typeof React,
  runtime: Pick<ReturnType<typeof createFarmIsolatedHydrationRuntime>, "hydrate" | "dispose">,
): React.ComponentType<
  Record<string, unknown> & { as?: string; dangerouslySetInnerHTML: { __html: string } }
> {
  return function FarmServerPage({ as = "div", ...props }) {
    const ref = ReactRuntime.useRef<HTMLElement>(null);
    const html = props.dangerouslySetInnerHTML.__html;
    ReactRuntime.useLayoutEffect(() => {
      const page = ref.current;
      if (!page) return;
      const islands = Array.from(page.querySelectorAll(ISLAND_SELECTOR));
      if (islands.length === 0) return;
      const controller = new AbortController();
      runtime.hydrate(page, controller.signal).catch((error) => {
        console.error("[Farm.js] Could not hydrate the islands in this page:", error);
      });
      return () => {
        controller.abort();
        // Unmounting another root while this commit is still running is not allowed, so the
        // captured islands are released right after it.
        queueMicrotask(() => {
          for (const island of islands) runtime.dispose(island);
        });
      };
    }, [html]);
    return ReactRuntime.createElement(as, { ...props, ref });
  };
}
