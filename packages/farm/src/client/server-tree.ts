import type React from "react";
import { getHostElement } from "@farm.js/islx/react";
import { getFarmActionId } from "./action-reference";
import {
  FARM_REFERENCE_TAG,
  FARM_SERVER_TREE_SCRIPT_TYPE,
  FARM_TAG,
  FARM_VALUE_SCRIPT_TYPE,
  getFarmIslandValuesServer,
  type FarmIslandValueStore,
} from "./island-value-protocol";
import {
  getFarmClientReference as getClientReference,
  subscribeFarmServerTreeUpdates,
  type FarmServerTreeUpdateListener as TreeUpdateListener,
} from "./client-reference";

/**
 * A server page as a serialized React tree, the role React Server Components' Flight payload has.
 *
 * An async page below a hydrating layout cannot hydrate in the browser, so its client components
 * used to hydrate as isolated roots and could not read the layout's context. In server-tree mode
 * the server resolves the page into host elements and client-component references, renders that
 * resolved tree, and embeds it as JSON. The browser rebuilds the same tree inside the layout's
 * React root, so the client components hydrate as the layout's descendants.
 *
 * Anything the resolver cannot represent (a server component that calls hooks, a class component,
 * a client component with props that do not serialize, an unknown element type) renders as server
 * HTML in a `<farm-server-html>` wrapper whose own client components keep hydrating as islands.
 * A component declared with islx's `defineHostElement`, such as `Link`, resolves to the element it
 * renders instead, so a parent's child selectors (`divide-x`, `first:`) still reach it.
 */

const MEMO_TYPE = Symbol.for("react.memo");
const FORWARD_REF_TYPE = Symbol.for("react.forward_ref");
/** The element around server HTML a tree cannot represent; its `name` is the HTML's id. */
const SERVER_HTML_TAG = "f-html";
/**
 * After a client component: `<template name>` holding the `<f-html>` parts its props carry that it
 * did not render, named after the first one.
 */
const SERVER_HTML_TEMPLATE_TAG = "template";
export { FARM_SERVER_TREE_SCRIPT_TYPE };
// `NOT_A_FARM_MARKER` in island-codec.ts, without importing the codec into every bundle.
const FARM_NOT_A_MARKER = Symbol.for("farm.codec.not-a-marker");
/** The script type of a chunk a Suspense boundary streamed later; its `name` is the chunk id. */
const SERVER_TREE_CHUNK_SCRIPT_TYPE = "f/chunk";
/**
 * Marks a navigation response that carries only the page's payload. The browser rebuilds such a
 * page in its layout's React root and never shows its HTML, so the server leaves the HTML out.
 */
export const FARM_SERVER_TREE_PAYLOAD_ONLY_ATTRIBUTE = "partial";
const SERVER_HTML_ATTRIBUTE = "name";

// The HTML parser moves or drops a custom element placed inside these, so a subtree that needs a
// `<farm-server-html>` wrapper there is wrapped at the nearest ancestor outside them instead.
const PARSER_SENSITIVE_TAGS = /* @__PURE__ */ new Set([
  "caption",
  "colgroup",
  "datalist",
  "head",
  "html",
  "iframe",
  "math",
  "noscript",
  "optgroup",
  "option",
  "script",
  "select",
  "style",
  "svg",
  "table",
  "tbody",
  "td",
  "template",
  "textarea",
  "tfoot",
  "th",
  "thead",
  "title",
  "tr",
]);

type TreeValue = null | boolean | number | string | TreeValue[] | { [key: string]: TreeValue };

/** Thrown where the resolver cannot represent a node; the node then renders as server HTML. */
class UnsupportedNode extends Error {}
/** An unsupported node inside a parser-sensitive element; its outermost such ancestor wraps. */
class UnsupportedInParserSensitiveElement extends Error {}

interface ResolvedChunk {
  status: "pending" | "fulfilled" | "rejected";
  value?: React.ReactNode;
  reason?: unknown;
  promise: Promise<React.ReactNode>;
}

/**
 * Marks the component that stands for a layout's content, the page or a route slot. The tree
 * records it, and the server and the browser render what they are given there.
 */
const OUTLET = /* @__PURE__ */ Symbol.for("farm.server-tree.outlet");

interface TreeResolver {
  component(reference: string, exportName: string): React.ComponentType<any>;
  chunk(id: number): ResolvedChunk;
  serverHtml(id: number, key: React.Key | null): React.ReactElement;
  /** What a layout renders at an outlet, by name. A page has none. */
  outlet(name: string): React.ReactNode;
  /**
   * After a client component: the server HTML parts `ids` its props carry that it did not render
   * (a closed folder's icon), in a template the browser reads them from when it renders them.
   */
  unrendered(ids: number[]): React.ReactNode;
  /** The function a server action reference stands for (islands mode). */
  action(id: string): unknown;
  /** Islands mode: decodes a value JSON cannot hold, or returns `NOT_A_FARM_MARKER`. */
  decode?(object: Record<string, unknown>, decodeChild: (value: TreeValue) => unknown): unknown;
}

type ReactInternals = { H?: unknown; ReactCurrentDispatcher?: { current: unknown } };

function getHooksDispatcherSlot(ReactRuntime: typeof React) {
  const runtime = ReactRuntime as unknown as Record<string, ReactInternals | undefined>;
  const react19 = runtime.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (react19 && "H" in react19) {
    return {
      get: () => react19.H,
      set: (value: unknown) => {
        react19.H = value;
      },
    };
  }
  const react18 =
    runtime.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED?.ReactCurrentDispatcher;
  if (react18) {
    return {
      get: () => react18.current,
      set: (value: unknown) => {
        react18.current = value;
      },
    };
  }
  return null;
}

// Server components run outside React here. Any hook call reports the component as unsupported
// instead of failing with React's "invalid hook call", and the component renders as server HTML,
// where React runs it with its real dispatcher.
const unsupportedHooksDispatcher = /* @__PURE__ */ new Proxy(
  {},
  {
    get(_target, name) {
      return () => {
        throw new UnsupportedNode(`calls ${String(name)}()`);
      };
    },
  },
);

function callServerComponent(
  ReactRuntime: typeof React,
  render: (props: unknown, ref?: unknown) => unknown,
  props: unknown,
  forwardRef: boolean,
): unknown {
  const slot = getHooksDispatcherSlot(ReactRuntime);
  const previous = slot?.get();
  slot?.set(unsupportedHooksDispatcher);
  try {
    return forwardRef ? render(props, null) : render(props);
  } finally {
    slot?.set(previous);
  }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

interface ResolveContext {
  parserSensitive: boolean;
}

interface ResolveState {
  ReactRuntime: typeof React;
  nextId: number;
  components: Map<string, React.ComponentType<any>>;
  serverHtml: Map<number, React.ReactNode>;
  chunks: Map<number, { encoded: Promise<TreeValue>; chunk?: ResolvedChunk }>;
  actions: Map<string, unknown>;
  /** Islands mode: the server's codec for values JSON cannot hold. */
  codec?: { encodeLeaf(value: unknown): Record<string, unknown> | undefined };
  /** A layout's tree cannot describe `element`, which holds its pages, for `reason`. */
  onLostContent?(element: React.ReactElement, reason: string): void;
}

/** Whether an outlet is in a node, as far as its elements were created. */
function holdsOutlet(state: ResolveState, node: unknown): boolean {
  if (Array.isArray(node)) return node.some((entry) => holdsOutlet(state, entry));
  if (!state.ReactRuntime.isValidElement(node)) return false;
  if (typeof node.type === "function" && OUTLET in node.type) return true;
  return Object.values(node.props ?? {}).some((value) => holdsOutlet(state, value));
}

function serverHtmlNode(
  state: ResolveState,
  node: React.ReactNode,
  key: React.Key | null,
  context: ResolveContext,
): TreeValue {
  if (context.parserSensitive) throw new UnsupportedInParserSensitiveElement();
  const id = state.nextId++;
  state.serverHtml.set(id, node);
  return key === null ? { $: "x", i: id } : { $: "x", i: id, k: String(key) };
}

async function resolveProps(
  state: ResolveState,
  props: Record<string, unknown>,
  context: ResolveContext,
  host: boolean,
): Promise<{ [key: string]: TreeValue }> {
  const entries = await Promise.all(
    Object.entries(props).map(async ([name, value]): Promise<[string, TreeValue] | null> => {
      // A client component's undefined prop keeps its key in islands mode, as in RSC.
      if (value === undefined && (host || !state.codec)) return null;
      if (name === "ref") {
        if (value === null) return null;
        throw new UnsupportedNode("receives a ref");
      }
      if (host && typeof value === "function") {
        throw new UnsupportedNode(`passes a function to <${String(name)}>`);
      }
      return [name, await resolveValue(state, value, context, new Set())];
    }),
  );
  return Object.fromEntries(entries.filter((entry) => entry !== null));
}

async function resolveValue(
  state: ResolveState,
  value: unknown,
  context: ResolveContext,
  seen: Set<object>,
): Promise<TreeValue> {
  // Islands mode: the server's codec marks values JSON cannot hold (Date, Map, BigInt, …).
  const codec = state.codec;
  const leaf = codec?.encodeLeaf(value);
  if (leaf) return leaf as TreeValue;
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : { $: "n", v: String(value) };
  }
  if (typeof value === "function") {
    // A server action passes as a reference the browser can call (islands mode).
    const actionId = getFarmActionId(value);
    if (actionId) {
      state.actions.set(actionId, value);
      return { $: "a", v: actionId };
    }
  }
  if (typeof value !== "object") throw new UnsupportedNode(`passes a ${typeof value} value`);
  if (state.ReactRuntime.isValidElement(value)) {
    return resolveElement(state, value as React.ReactElement<Record<string, unknown>>, context);
  }
  if (isThenable(value)) {
    try {
      return { $: "P", v: await resolveValue(state, await value, context, seen) };
    } catch (error) {
      if (error instanceof UnsupportedInParserSensitiveElement) throw error;
      throw new UnsupportedNode("passes a promise that does not resolve to a serializable value");
    }
  }
  if (seen.has(value)) throw new UnsupportedNode("passes a circular value");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return await Promise.all(value.map((entry) => resolveValue(state, entry, context, seen)));
    }
    if (codec && value instanceof Map) {
      return { $: "M", v: await resolveValue(state, Array.from(value), context, seen) };
    }
    if (codec && value instanceof Set) {
      return { $: "S", v: await resolveValue(state, Array.from(value), context, seen) };
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new UnsupportedNode("passes a class instance");
    }
    const entries = await Promise.all(
      Object.entries(value)
        // Islands mode keeps a key whose value is undefined, as `{"$":"u"}`.
        .filter(([, entry]) => entry !== undefined || codec)
        .map(
          async ([name, entry]): Promise<[string, TreeValue]> => [
            name,
            await resolveValue(state, entry, context, seen),
          ],
        ),
    );
    const object = Object.fromEntries(entries);
    return Object.prototype.hasOwnProperty.call(object, "$") ? { $: "o", v: object } : object;
  } finally {
    seen.delete(value);
  }
}

async function resolveElement(
  state: ResolveState,
  element: React.ReactElement<Record<string, unknown>>,
  context: ResolveContext,
): Promise<TreeValue> {
  const { ReactRuntime } = state;
  const key = element.key === null || element.key === undefined ? null : String(element.key);
  const withKey = <T extends { [key: string]: TreeValue }>(node: T): T =>
    key === null ? node : { ...node, k: key };
  let type: unknown = element.type;
  let props = element.props ?? {};
  // A component that renders one host element resolves as that element; if the element cannot be
  // represented, the component itself still renders as server HTML.
  const hostElement = getHostElement(type);
  if (hostElement) ({ type, props } = hostElement(props) as React.ReactElement<typeof props>);

  try {
    if (typeof type === "string") {
      // In a layout that renders the document, anything can be in its body.
      const parserSensitive =
        type !== "body" && (context.parserSensitive || PARSER_SENSITIVE_TAGS.has(type));
      try {
        const { children, ...rest } = props;
        const resolved = await resolveProps(state, rest, context, true);
        if (children !== undefined) {
          resolved.children = await resolveValue(state, children, { parserSensitive }, new Set());
        }
        return withKey({ $: "h", t: type, p: resolved });
      } catch (error) {
        if (error instanceof UnsupportedInParserSensitiveElement && !context.parserSensitive) {
          return serverHtmlNode(state, element, key, context);
        }
        throw error;
      }
    }

    if (type === ReactRuntime.Fragment || type === ReactRuntime.StrictMode) {
      return withKey({
        $: "f",
        c: await resolveValue(state, props.children, context, new Set()),
      });
    }

    if (type === ReactRuntime.Suspense) {
      const id = state.nextId++;
      const fallback = await resolveValue(state, props.fallback, context, new Set());
      const encoded = resolveValue(state, props.children, context, new Set()).catch((error) => {
        if (error instanceof UnsupportedNode) {
          return serverHtmlNode(
            state,
            ReactRuntime.createElement(
              ReactRuntime.Fragment,
              null,
              props.children as React.ReactNode,
            ),
            null,
            { parserSensitive: false },
          );
        }
        throw error;
      });
      // Rendering reads the result; a rejection must not be reported before React sees it.
      encoded.catch(() => {});
      state.chunks.set(id, { encoded });
      return withKey({ $: "p", f: fallback, i: id });
    }

    const outlet = typeof type === "function" && (type as { [OUTLET]?: string })[OUTLET];
    if (outlet) return withKey({ $: "L", n: outlet });

    const clientReference = getClientReference(type);
    if (clientReference) {
      const { children, ...rest } = props;
      const resolved = await resolveProps(state, rest, context, false);
      if (children !== undefined) {
        resolved.children = await resolveValue(state, children, context, new Set());
      }
      state.components.set(
        `${clientReference.reference}#${clientReference.exportName}`,
        clientReference.Component,
      );
      return withKey({
        $: "c",
        r: clientReference.reference,
        e: clientReference.exportName,
        p: resolved,
      });
    }

    let forwardRef = false;
    while (type && typeof type === "object") {
      const typeOf = (type as { $$typeof?: symbol }).$$typeof;
      if (typeOf === MEMO_TYPE) {
        type = (type as { type: unknown }).type;
        if (getClientReference(type)) {
          return resolveElement(
            state,
            ReactRuntime.createElement(type as React.ComponentType<any>, {
              ...props,
              key: element.key,
            }) as React.ReactElement<Record<string, unknown>>,
            context,
          );
        }
        continue;
      }
      if (typeOf === FORWARD_REF_TYPE) {
        type = (type as { render: unknown }).render;
        forwardRef = true;
        break;
      }
      throw new UnsupportedNode("is not a function component");
    }

    if (typeof type !== "function") throw new UnsupportedNode("is not a function component");
    if ((type as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent) {
      throw new UnsupportedNode("is a class component");
    }
    let rendered = callServerComponent(
      ReactRuntime,
      type as (props: unknown, ref?: unknown) => unknown,
      props,
      forwardRef,
    );
    if (isThenable(rendered)) rendered = await rendered;
    const resolved = await resolveValue(state, rendered, context, new Set());
    return key === null ? resolved : { $: "f", k: key, c: resolved };
  } catch (error) {
    if (error instanceof UnsupportedNode) {
      const part = serverHtmlNode(state, element, key, context);
      if (state.onLostContent && holdsOutlet(state, element)) {
        state.onLostContent(element, error.message);
      }
      return part;
    }
    throw error;
  }
}

function serializeTreePayload(value: unknown): string {
  return escapeTreeJson(JSON.stringify(value));
}

function escapeTreeJson(json: string): string {
  return json
    .replace(/&/g, "\\u0026")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const chunkComponents = /* @__PURE__ */ new WeakMap<
  object,
  React.ComponentType<{ chunk: ResolvedChunk }>
>();

function getChunkComponent(ReactRuntime: typeof React) {
  const existing = chunkComponents.get(ReactRuntime.createElement);
  if (existing) return existing;
  function FarmServerTreeChunk({ chunk }: { chunk: ResolvedChunk }): React.ReactNode {
    if (chunk.status === "fulfilled") return chunk.value;
    if (chunk.status === "rejected") throw chunk.reason;
    const use = (ReactRuntime as { use?: (promise: Promise<React.ReactNode>) => React.ReactNode })
      .use;
    if (typeof use === "function") return use(chunk.promise);
    // React 18 suspends on a thrown thenable.
    throw chunk.promise;
  }
  chunkComponents.set(ReactRuntime.createElement, FarmServerTreeChunk);
  return FarmServerTreeChunk;
}

function fulfilledThenable(value: unknown): Promise<unknown> {
  const promise = Promise.resolve(value) as Promise<unknown> & { status?: string; value?: unknown };
  // `use()` returns a settled thenable's value synchronously, so hydration does not suspend.
  promise.status = "fulfilled";
  promise.value = value;
  return promise;
}

function createTreeChildren(
  ReactRuntime: typeof React,
  children: TreeValue | undefined,
  resolver: TreeResolver,
  inClient: boolean,
): React.ReactNode[] {
  if (children === undefined) return [];
  const node = createTreeValue(ReactRuntime, children, resolver, inClient);
  // Spread a static child list the way JSX does, so React does not ask for keys.
  return Array.isArray(children) ? (node as React.ReactNode[]) : [node as React.ReactNode];
}

function createTreeProps(
  ReactRuntime: typeof React,
  props: { [key: string]: TreeValue },
  resolver: TreeResolver,
  key: TreeValue | undefined,
  inClient: boolean,
): { props: Record<string, unknown>; children: React.ReactNode[] } {
  const { children, ...rest } = props;
  const created: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(rest)) {
    created[name] = createTreeValue(ReactRuntime, value, resolver, inClient);
  }
  if (typeof key === "string") created.key = key;
  return {
    props: created,
    children: createTreeChildren(ReactRuntime, children, resolver, inClient),
  };
}

/** The server HTML parts in `value`, in tree order. */
function collectServerHtml(value: TreeValue, ids: number[]): number[] {
  if (value === null || typeof value !== "object") return ids;
  if (Array.isArray(value)) {
    for (const entry of value) collectServerHtml(entry, ids);
    return ids;
  }
  if (value.$ === "x") {
    ids.push(value.i as number);
    return ids;
  }
  const object = value.$ === "o" ? (value.v as { [key: string]: TreeValue }) : value;
  for (const entry of Object.values(object)) collectServerHtml(entry, ids);
  return ids;
}

/**
 * In development, React asks for keys in a list, but not in the children that JSX writes out. The
 * server has checked both. Here, `{children}` of several elements is a list like any other.
 */
function skipKeyCheck(ReactRuntime: typeof React, items: unknown[]): unknown[] {
  for (const item of items) {
    if (!ReactRuntime.isValidElement(item)) continue;
    const { _store: store } = item as { _store?: { validated?: unknown } };
    if (store) store.validated = 1;
  }
  return items;
}

/**
 * `inClient`: inside a client component's props, whose server HTML parts the outermost client
 * component's template keeps when they do not render.
 */
function createTreeValue(
  ReactRuntime: typeof React,
  value: TreeValue,
  resolver: TreeResolver,
  inClient = false,
): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value))
    return skipKeyCheck(
      ReactRuntime,
      value.map((entry) => createTreeValue(ReactRuntime, entry, resolver, inClient)),
    );
  switch (value.$) {
    case "h": {
      const { props, children } = createTreeProps(
        ReactRuntime,
        value.p as { [key: string]: TreeValue },
        resolver,
        value.k,
        inClient,
      );
      return ReactRuntime.createElement(value.t as string, props, ...children);
    }
    case "c": {
      const ids = inClient ? [] : collectServerHtml(value.p as TreeValue, []);
      const { props, children } = createTreeProps(
        ReactRuntime,
        value.p as { [key: string]: TreeValue },
        resolver,
        ids.length > 0 ? undefined : value.k,
        true,
      );
      const element = ReactRuntime.createElement(
        resolver.component(value.r as string, value.e as string),
        props,
        ...children,
      );
      if (ids.length === 0) return element;
      return ReactRuntime.createElement(
        ReactRuntime.Fragment,
        typeof value.k === "string" ? { key: value.k } : null,
        element,
        resolver.unrendered(ids),
      );
    }
    case "f":
      return ReactRuntime.createElement(
        ReactRuntime.Fragment,
        typeof value.k === "string" ? { key: value.k } : null,
        ...createTreeChildren(ReactRuntime, value.c, resolver, inClient),
      );
    case "p":
      return ReactRuntime.createElement(
        ReactRuntime.Suspense,
        {
          ...(typeof value.k === "string" ? { key: value.k } : {}),
          fallback: createTreeValue(
            ReactRuntime,
            value.f as TreeValue,
            resolver,
            inClient,
          ) as React.ReactNode,
        },
        ReactRuntime.createElement(getChunkComponent(ReactRuntime), {
          chunk: resolver.chunk(value.i as number),
        }),
      );
    case "x":
      return resolver.serverHtml(value.i as number, typeof value.k === "string" ? value.k : null);
    case "L":
      return resolver.outlet(value.n as string);
    case "n":
      return Number(value.v);
    case "a":
      return resolver.action(value.v as string);
    case "P":
      return fulfilledThenable(
        createTreeValue(ReactRuntime, value.v as TreeValue, resolver, inClient),
      );
    case "o": {
      const object = value.v as { [key: string]: TreeValue };
      return Object.fromEntries(
        Object.entries(object).map(([name, entry]) => [
          name,
          createTreeValue(ReactRuntime, entry, resolver, inClient),
        ]),
      );
    }
    default: {
      if (value.$ !== undefined) {
        // A value JSON cannot hold (islands mode): Date, Map, BigInt, …
        if (!resolver.decode) throw new Error("typed props need islands mode");
        const decoded = resolver.decode(value as Record<string, unknown>, (child) =>
          createTreeValue(ReactRuntime, child, resolver, inClient),
        );
        if (decoded !== FARM_NOT_A_MARKER) return decoded;
      }
      return Object.fromEntries(
        Object.entries(value).map(([name, entry]) => [
          name,
          createTreeValue(ReactRuntime, entry, resolver, inClient),
        ]),
      );
    }
  }
}

/** A payload's JSON and the island values it sends with it (islands mode), as [key, json]. */
type TreeValueScripts = ReadonlyArray<readonly [key: string, json: string]>;

function createTreeScript(
  ReactRuntime: typeof React,
  type: string,
  name: string,
  json: string,
  values: TreeValueScripts = [],
  attributes: Record<string, string> = {},
): React.ReactElement {
  const script = ReactRuntime.createElement("script", {
    type,
    ...(name ? { name } : {}),
    ...attributes,
    dangerouslySetInnerHTML: { __html: json },
  });
  if (values.length === 0) return script;
  // The values right before the payload: the browser re-renders exactly these, so hydration sees
  // the markup the server sent.
  return ReactRuntime.createElement(
    ReactRuntime.Fragment,
    null,
    ...values.map(([valueKey, valueJson]) =>
      ReactRuntime.createElement("script", {
        key: valueKey,
        type: FARM_VALUE_SCRIPT_TYPE,
        name: valueKey,
        dangerouslySetInnerHTML: { __html: valueJson },
      }),
    ),
    script,
  );
}

function createTreePage(
  ReactRuntime: typeof React,
  tree: TreeValue,
  json: string,
  resolver: TreeResolver,
  key?: string,
  values: TreeValueScripts = [],
): React.ReactElement {
  return ReactRuntime.createElement(
    ReactRuntime.Fragment,
    key === undefined ? null : { key },
    createTreeValue(ReactRuntime, tree, resolver) as React.ReactNode,
    createTreeScript(ReactRuntime, FARM_SERVER_TREE_SCRIPT_TYPE, "", json, values),
  );
}

/** The name of a tree's chunk or HTML part: its number, after the pattern of a layout's tree. */
function partName(scope: string, id: number): string {
  return scope ? `${scope}:${id}` : String(id);
}

function hasPageOutlet(value: TreeValue): boolean {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasPageOutlet);
  if (value.$ === "L") return value.n === "children";
  return Object.values(value).some(hasPageOutlet);
}

/** Where a layout's payload renders when its tree does not place the page. */
const PAYLOAD_OUTLET = "";

/** Adds `node` at the end of the `<body>` in a document's tree, or returns null without one. */
function addToBody(value: TreeValue, node: TreeValue): TreeValue | null {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const added = addToBody(value[index]!, node);
      if (added !== null) return [...value.slice(0, index), added, ...value.slice(index + 1)];
    }
    return null;
  }
  if (value === null || typeof value !== "object" || value.$ !== "h") return null;
  const props = value.p as { [key: string]: TreeValue };
  if (value.t === "body") {
    const children = props.children === undefined ? [] : [props.children].flat();
    return { ...value, p: { ...props, children: [...children, node] } };
  }
  const children = value.t === "html" ? addToBody(props.children ?? null, node) : null;
  return children === null ? null : { ...value, p: { ...props, children } };
}

/**
 * Renders a layout around its outlets, with its payload before the page. Without a page in the
 * tree (a streamed chunk has it, or a part that the tree cannot describe), the payload comes last.
 * A layout can render the whole document, so the payload has to be in its body.
 */
function createTreeLayout(
  ReactRuntime: typeof React,
  tree: TreeValue,
  script: React.ReactElement,
  resolver: TreeResolver,
  outlets: Record<string, React.ReactNode>,
): React.ReactNode {
  const placesPage = hasPageOutlet(tree);
  const payload = { $: "L", n: PAYLOAD_OUTLET };
  const placed = placesPage ? tree : (addToBody(tree, payload) ?? { $: "f", c: [tree, payload] });
  return createTreeValue(ReactRuntime, placed, {
    ...resolver,
    outlet(name) {
      if (name === PAYLOAD_OUTLET) return script;
      const content = outlets[name] ?? null;
      if (name !== "children" || !placesPage) return content;
      return ReactRuntime.createElement(ReactRuntime.Fragment, null, script, content);
    },
  }) as React.ReactNode;
}

/** The value scripts the server sent right before a payload script. */
function readTreeValueScripts(script: Element): TreeValueScripts {
  const values: Array<readonly [string, string]> = [];
  for (
    let node = script.previousElementSibling;
    node?.tagName === "SCRIPT" && node.getAttribute("type") === FARM_VALUE_SCRIPT_TYPE;
    node = node.previousElementSibling
  ) {
    values.unshift([node.getAttribute("name") ?? "", node.textContent ?? ""]);
  }
  return values;
}

/**
 * The page as a navigation the browser renders itself receives it: its payload, every chunk's
 * payload, and the server HTML parts, with none of the HTML the payload rebuilds. Waits for every
 * chunk, since a navigation reads the whole response anyway. Returns null when a chunk failed,
 * so the page renders as usual and its error boundaries apply.
 */
async function createPayloadOnlyPage(
  state: ResolveState,
  payload: { json: string; values: TreeValueScripts },
  encode: (payload: Record<string, unknown>) => { json: string; values: TreeValueScripts },
  resolver: TreeResolver,
): Promise<React.ReactElement | null> {
  const { ReactRuntime } = state;
  const chunks = new Map<number, TreeValue>();
  // A chunk can contain further chunks; settle until none are pending.
  for (let pending = [...state.chunks.keys()]; pending.length > 0; ) {
    const settled = await Promise.allSettled(
      pending.map(async (id) => [id, await state.chunks.get(id)!.encoded] as const),
    );
    for (const result of settled) {
      if (result.status === "rejected") return null;
      chunks.set(result.value[0], result.value[1]);
    }
    pending = [...state.chunks.keys()].filter((id) => !chunks.has(id));
  }
  return ReactRuntime.createElement(
    ReactRuntime.Fragment,
    null,
    ...Array.from(state.serverHtml.keys(), (id) => resolver.serverHtml(id, `h${id}`)),
    ReactRuntime.createElement(
      ReactRuntime.Fragment,
      { key: "payload" },
      createTreeScript(
        ReactRuntime,
        FARM_SERVER_TREE_SCRIPT_TYPE,
        "",
        payload.json,
        payload.values,
        {
          [FARM_SERVER_TREE_PAYLOAD_ONLY_ATTRIBUTE]: "",
        },
      ),
    ),
    ...Array.from(chunks, ([id, encoded]) => {
      const chunk = encode({ t: encoded });
      return ReactRuntime.createElement(
        ReactRuntime.Fragment,
        { key: `c${id}` },
        createTreeScript(
          ReactRuntime,
          SERVER_TREE_CHUNK_SCRIPT_TYPE,
          String(id),
          chunk.json,
          chunk.values,
        ),
      );
    }),
  );
}

export interface FarmServerTreeRenderOptions {
  /** Renders a subtree the resolver could not represent with its client components as islands. */
  isolate(element: React.ReactNode): React.ReactNode;
  /**
   * Islands mode: large values in the payload travel once, keyed by content, and a navigation
   * leaves out the ones the browser holds.
   */
  values?: boolean;
  /**
   * A navigation the browser renders in its layout's React root: send the payload, the chunks it
   * streams and the server HTML parts it cannot represent, without the page's rendered HTML.
   */
  payloadOnly?: boolean;
}

/**
 * @internal Resolves a server page and returns the page boundary's children: the resolved tree
 * and its payload. Errors from the page's own code, including redirect and notFound controls,
 * propagate unchanged. Suspense children resolve concurrently and stream as React renders them.
 */
function RenderedServerHtml({
  id,
  rendered,
  children,
}: {
  id: number;
  rendered: Set<number>;
  children?: React.ReactNode;
}): React.ReactNode {
  rendered.add(id);
  return children;
}

// Renders after its client component, so the parts that component rendered are known by then; a
// part rendered later, by a part of it that suspended first, renders in both places.
function UnrenderedServerHtml({
  ReactRuntime,
  scope,
  ids,
  rendered,
  part,
}: {
  ReactRuntime: typeof React;
  scope: string;
  ids: number[];
  rendered: Set<number>;
  part(id: number, key: string): React.ReactElement;
}): React.ReactNode {
  const unrendered = ids.filter((id) => !rendered.has(id));
  if (unrendered.length === 0) return null;
  return ReactRuntime.createElement(
    SERVER_HTML_TEMPLATE_TAG,
    { [SERVER_HTML_ATTRIBUTE]: partName(scope, unrendered[0]!) },
    unrendered.map((id) => part(id, `h${id}`)),
  );
}

/** The server's `<f-html>` parts, and the templates of the ones client components skip. */
function createServerHtmlParts(
  state: ResolveState,
  scope: string,
  isolate: (element: React.ReactNode) => React.ReactNode,
): Pick<TreeResolver, "serverHtml" | "unrendered"> {
  const ReactRuntime = state.ReactRuntime;
  const rendered = new Set<number>();
  const part = (id: number, key: string | null): React.ReactElement =>
    ReactRuntime.createElement(
      SERVER_HTML_TAG,
      {
        ...(key === null ? {} : { key }),
        [SERVER_HTML_ATTRIBUTE]: partName(scope, id),
        style: { display: "contents" },
      },
      isolate(state.serverHtml.get(id) as React.ReactNode),
    );
  return {
    serverHtml: (id, key) =>
      ReactRuntime.createElement(
        RenderedServerHtml,
        { ...(key === null ? {} : { key }), id, rendered },
        part(id, null),
      ),
    unrendered: (ids) =>
      ReactRuntime.createElement(UnrenderedServerHtml, {
        ReactRuntime,
        scope,
        ids,
        rendered,
        part,
      }),
  };
}

export async function renderFarmServerTreePage(
  ReactRuntime: typeof React,
  element: React.ReactNode,
  options: FarmServerTreeRenderOptions,
): Promise<React.ReactElement> {
  const { state, tree, payload, encode, resolver } = await resolveServerTree(
    ReactRuntime,
    element,
    options,
  );
  const page =
    (options.payloadOnly && (await createPayloadOnlyPage(state, payload, encode, resolver))) ||
    createTreePage(ReactRuntime, tree, payload.json, resolver, undefined, payload.values);
  // The browser renders the page through FarmServerTreePage; the server renders the same layer.
  return ReactRuntime.createElement(function FarmServerTreePage() {
    return page;
  });
}

/**
 * @internal Renders a layout that the browser cannot run, such as an async one, for a page that
 * hydrates with its layouts. The browser rebuilds it from its tree, with the page at its outlet,
 * so the page's client components stay below the layout's. `outlets` are the elements the layout
 * gets: `children`, and its route slots by name. `scope` tells the layout's payload and parts from
 * those of the trees inside it.
 */
export async function renderFarmServerTreeLayout(
  ReactRuntime: typeof React,
  Layout: React.ComponentType<any>,
  props: Record<string, unknown>,
  outlets: Record<string, React.ReactNode>,
  scope: string,
  options: Pick<FarmServerTreeRenderOptions, "isolate">,
): Promise<React.ReactElement> {
  const outletProps = Object.fromEntries(
    Object.keys(outlets).map((name) => {
      // The tree records an outlet. In a part that it cannot describe (a server component that calls
      // a hook), React renders it instead, and the page still shows there as server HTML.
      const LayoutOutlet = Object.assign(() => outlets[name], { [OUTLET]: name });
      return [name, ReactRuntime.createElement(LayoutOutlet)];
    }),
  );
  const { tree, payload, resolver } = await resolveServerTree(
    ReactRuntime,
    ReactRuntime.createElement(Layout, { ...props, ...outletProps }),
    options,
    {
      scope,
      outlet: (name) => outlets[name],
      onLostContent: (element, reason) => warnLostContent(scope, element.type, reason),
    },
  );
  const script = createTreeScript(
    ReactRuntime,
    FARM_SERVER_TREE_SCRIPT_TYPE,
    scope,
    payload.json,
    payload.values,
  );
  const layout = createTreeLayout(ReactRuntime, tree, script, resolver, outlets);
  // A component of its own, as FarmTreeLayout is in the browser.
  return ReactRuntime.createElement(function FarmServerTreeLayout() {
    return layout;
  });
}

const warnedLostContent = /* @__PURE__ */ new Set<string>();

function warnLostContent(pattern: string, type: unknown, reason: string): void {
  const { displayName, name } = (type ?? {}) as { displayName?: string; name?: string };
  const component = getClientReference(type)?.exportName ?? displayName ?? name ?? "a component";
  const message =
    `[Farm.js] The browser cannot rebuild the layout ${pattern} around its pages: ${component} ${reason.replace(/^passes/, "gets")}. ` +
    "They stay in its server HTML and cannot read its context.";
  // Once per cause: a layout renders on every request.
  if (warnedLostContent.has(message)) return;
  warnedLostContent.add(message);
  console.warn(message);
}

async function resolveServerTree(
  ReactRuntime: typeof React,
  element: React.ReactNode,
  options: FarmServerTreeRenderOptions,
  layout?: { scope: string } & Pick<TreeResolver, "outlet"> & Pick<ResolveState, "onLostContent">,
) {
  const scope = layout?.scope ?? "";
  const state: ResolveState = {
    onLostContent: layout?.onLostContent,
    ReactRuntime,
    nextId: 0,
    components: new Map(),
    serverHtml: new Map(),
    chunks: new Map(),
    actions: new Map(),
    codec: options.values ? getFarmIslandValuesServer() : undefined,
  };
  const tree = await resolveValue(state, element, { parserSensitive: false }, new Set());
  const values = options.values ? getFarmIslandValuesServer() : undefined;
  const held = values ? values.held() : null;
  const encode = (payload: Record<string, unknown>): { json: string; values: TreeValueScripts } => {
    if (!values) return { json: serializeTreePayload(payload), values: [] };
    const addressed = values.address(payload);
    return {
      json: escapeTreeJson(addressed.json),
      values: values
        .select(addressed, held)
        .map((value) => [value.key, escapeTreeJson(value.json)] as const),
    };
  };
  const resolver: TreeResolver = {
    component(reference, exportName) {
      const Component = state.components.get(`${reference}#${exportName}`);
      if (!Component)
        throw new Error(`client reference ${reference}#${exportName} was not resolved`);
      return Component;
    },
    chunk(id) {
      const entry = state.chunks.get(id)!;
      if (entry.chunk) return entry.chunk;
      const chunk: ResolvedChunk = {
        status: "pending",
        promise: entry.encoded.then(
          (encoded) => {
            chunk.value = ReactRuntime.createElement(
              ReactRuntime.Fragment,
              null,
              createTreeValue(ReactRuntime, encoded, resolver) as React.ReactNode,
              (() => {
                const payload = encode({ t: encoded });
                return createTreeScript(
                  ReactRuntime,
                  SERVER_TREE_CHUNK_SCRIPT_TYPE,
                  partName(scope, id),
                  payload.json,
                  payload.values,
                );
              })(),
            );
            chunk.status = "fulfilled";
            return chunk.value;
          },
          (error) => {
            chunk.status = "rejected";
            chunk.reason = error;
            throw error;
          },
        ),
      };
      chunk.promise.catch(() => {});
      entry.chunk = chunk;
      return chunk;
    },
    ...createServerHtmlParts(state, scope, options.isolate),
    outlet: layout?.outlet ?? (() => null),
    action(id) {
      return state.actions.get(id);
    },
    decode: state.codec
      ? (object, decodeChild) =>
          getFarmIslandValuesServer()!.decode(object, decodeChild as (value: unknown) => unknown)
      : undefined,
  };
  return { state, tree, payload: encode({ v: 1, t: tree }), encode, resolver };
}

function collectReferences(value: TreeValue, references: Set<string>): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const entry of value) collectReferences(entry, references);
    return;
  }
  if (value.$ === "c") references.add(`${value.r as string}#${value.e as string}`);
  for (const entry of Object.values(value)) collectReferences(entry, references);
}

export interface FarmServerTreeElementOptions {
  load(reference: string): Promise<Record<string, unknown>>;
  /** Renders a `<farm-server-html>` subtree from its server HTML and hydrates its islands. */
  ServerHtml: React.ComponentType<any>;
  /** Remounts the page's client components when it changes, as a navigation does. */
  key?: string;
  /** Islands mode's value store, for payloads that reference island values. */
  values?: Pick<FarmIslandValueStore, "ingest" | "resolve">;
  /** Islands mode: the function a server action reference stands for. */
  actions?(id: string): (...args: unknown[]) => unknown;
  /** Islands mode: decodes props JSON cannot hold (`decodeFarmTagged` in island-codec.ts). */
  decode?(object: Record<string, unknown>, decodeChild: (value: unknown) => unknown): unknown;
}

function parseHtml(html: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

function originalExport(module: Record<string, unknown>, exportName: string) {
  const Component = (
    module.__farm_client_boundary_originals__ as Record<string, unknown> | undefined
  )?.[exportName];
  if (typeof Component !== "function" && typeof Component !== "object") {
    throw new Error(`compiled original export ${exportName} was not found`);
  }
  return Component as React.ComponentType<any>;
}

interface PreparedServerTree {
  tree: TreeValue;
  json: string;
  values: TreeValueScripts;
  resolver: TreeResolver;
  /** Runs `onChange` after a hot update to one of the tree's client modules. */
  follow(onChange: () => void): () => void;
}

/** Reads a tree and what it needs from `source`: its chunks, client modules and HTML parts. */
async function prepareServerTree(
  ReactRuntime: typeof React,
  source: ParentNode | string,
  options: FarmServerTreeElementOptions,
  scope = "",
  outlet: TreeResolver["outlet"] = () => null,
): Promise<PreparedServerTree | null> {
  // The number in the name of a chunk or HTML part, or null for one of another tree.
  const readId = (element: Element): number | null => {
    const name = element.getAttribute("name") ?? "";
    const prefix = partName(scope, 0).slice(0, -1);
    const id = name.startsWith(prefix) ? name.slice(prefix.length) : "";
    return /^\d+$/.test(id) ? Number(id) : null;
  };
  const page = typeof source === "string" ? parseHtml(source) : source;
  const script = Array.from(
    page.querySelectorAll<HTMLScriptElement>(`script[type="${FARM_SERVER_TREE_SCRIPT_TYPE}"]`),
  ).find((candidate) => (candidate.getAttribute("name") ?? "") === scope);
  if (!script) return null;
  // Content that streamed late arrives in a hidden element at the end of the document. React moves
  // it into the page a moment later, so its chunks and HTML parts can still be outside `source`.
  const root = script.getRootNode() as ParentNode & Node;
  const json = script.textContent ?? "";
  // A payload that names island values reads them from the page (or this navigation's HTML) and
  // from the values the browser already holds.
  let ingested = false;
  const parsePayload = (text: string): unknown => {
    const parsed = JSON.parse(text);
    if (!text.includes(`"${FARM_TAG}":"${FARM_REFERENCE_TAG}"`)) return parsed;
    if (!options.values) throw new Error("island values need islands mode");
    if (!ingested) {
      options.values.ingest(root);
      ingested = true;
    }
    return options.values.resolve(parsed);
  };
  const payload = parsePayload(json) as { v?: number; t: TreeValue };
  if (payload.v !== 1) throw new Error("unsupported server tree payload version");

  const chunks = new Map<number, { tree: TreeValue; json: string; values: TreeValueScripts }>();
  for (const chunkScript of root.querySelectorAll<HTMLScriptElement>(
    `script[type="${SERVER_TREE_CHUNK_SCRIPT_TYPE}"]`,
  )) {
    const id = readId(chunkScript);
    if (id === null) continue;
    const chunkJson = chunkScript.textContent ?? "";
    chunks.set(id, {
      tree: (parsePayload(chunkJson) as { t: TreeValue }).t,
      json: chunkJson,
      values: readTreeValueScripts(chunkScript),
    });
  }

  const references = new Set<string>();
  collectReferences(payload.t, references);
  for (const chunk of chunks.values()) collectReferences(chunk.tree, references);
  const components = new Map<string, React.ComponentType<any>>();
  await Promise.all(
    Array.from(references, async (key) => {
      const separator = key.lastIndexOf("#");
      const reference = key.slice(0, separator);
      components.set(key, originalExport(await options.load(reference), key.slice(separator + 1)));
    }),
  );

  const serverHtml = new Map<number, string>();
  const readParts = (parts: Iterable<Element>) => {
    for (const container of parts) {
      const id = container.localName === SERVER_HTML_TAG ? readId(container) : null;
      if (id !== null) serverHtml.set(id, container.innerHTML);
    }
  };
  readParts(root.querySelectorAll(`${SERVER_HTML_TAG}[${SERVER_HTML_ATTRIBUTE}]`));
  // The parts client components did not render, by the first part's id.
  const templates = new Map<number, string>();
  for (const template of root.querySelectorAll<HTMLTemplateElement>(
    `${SERVER_HTML_TEMPLATE_TAG}[${SERVER_HTML_ATTRIBUTE}]`,
  )) {
    const id = readId(template);
    if (id === null) continue;
    templates.set(id, template.innerHTML);
    readParts(template.content.children);
  }

  const resolver: TreeResolver = {
    component(reference, exportName) {
      const Component = components.get(`${reference}#${exportName}`);
      if (!Component) throw new Error(`client reference ${reference}#${exportName} was not loaded`);
      return Component;
    },
    chunk(id) {
      const chunk = chunks.get(id);
      if (!chunk) throw new Error(`server tree chunk ${id} was not found`);
      const value = ReactRuntime.createElement(
        ReactRuntime.Fragment,
        null,
        createTreeValue(ReactRuntime, chunk.tree, resolver) as React.ReactNode,
        createTreeScript(
          ReactRuntime,
          SERVER_TREE_CHUNK_SCRIPT_TYPE,
          partName(scope, id),
          chunk.json,
          chunk.values,
        ),
      );
      return { status: "fulfilled", value, promise: Promise.resolve(value) };
    },
    serverHtml(id, key) {
      const html = serverHtml.get(id);
      if (html === undefined) throw new Error(`server HTML ${id} was not found`);
      return ReactRuntime.createElement(options.ServerHtml, {
        ...(key === null ? {} : { key }),
        as: SERVER_HTML_TAG,
        [SERVER_HTML_ATTRIBUTE]: partName(scope, id),
        style: { display: "contents" },
        suppressHydrationWarning: true,
        dangerouslySetInnerHTML: { __html: html },
      });
    },
    unrendered(ids) {
      const id = ids.find((candidate) => templates.has(candidate));
      if (id === undefined) return null;
      return ReactRuntime.createElement(SERVER_HTML_TEMPLATE_TAG, {
        [SERVER_HTML_ATTRIBUTE]: partName(scope, id),
        suppressHydrationWarning: true,
        dangerouslySetInnerHTML: { __html: templates.get(id)! },
      });
    },
    outlet,
    action(id) {
      if (!options.actions) throw new Error("server action props need islands mode");
      return options.actions(id);
    },
    decode: options.decode
      ? (object, decodeChild) => options.decode!(object, decodeChild as (value: unknown) => unknown)
      : undefined,
  };

  return {
    tree: payload.t,
    json,
    values: readTreeValueScripts(script),
    resolver,
    follow(onChange) {
      const listener: TreeUpdateListener = (reference, module) => {
        let changed = false;
        for (const key of components.keys()) {
          const separator = key.lastIndexOf("#");
          if (key.slice(0, separator) !== reference) continue;
          components.set(key, originalExport(module, key.slice(separator + 1)));
          changed = true;
        }
        if (changed) onChange();
        return changed;
      };
      return subscribeFarmServerTreeUpdates(listener);
    },
  };
}

/**
 * @internal Rebuilds a server-tree page in the browser from its server HTML, an element or the
 * HTML of a navigation, after loading its client modules. Returns null for a page without a tree.
 */
export async function createFarmServerTreeElement(
  ReactRuntime: typeof React,
  source: ParentNode | string,
  options: FarmServerTreeElementOptions,
): Promise<React.ReactElement | null> {
  const prepared = await prepareServerTree(ReactRuntime, source, options);
  if (!prepared) return null;
  const { tree, json, values, resolver, follow } = prepared;
  // Validate the whole tree now, so a missing chunk or module falls back before hydration starts.
  const build = () => createTreePage(ReactRuntime, tree, json, resolver, undefined, values);
  build();

  function FarmServerTreePage(): React.ReactNode {
    const [, setVersion] = ReactRuntime.useState(0);
    ReactRuntime.useEffect(() => follow(() => setVersion((version) => version + 1)), []);
    return build();
  }

  return ReactRuntime.createElement(
    FarmServerTreePage,
    options.key === undefined ? null : { key: options.key },
  );
}

/** @internal A layout rebuilt from its server tree. */
export interface FarmServerTreeLayout {
  /** The layout around these outlets, as the server rendered it. */
  render(outlets: Record<string, React.ReactNode>): React.ReactNode;
  /** Stops following hot updates. */
  dispose(): void;
}

/**
 * @internal Rebuilds a layout that `renderFarmServerTreeLayout` rendered, from its server HTML or a
 * navigation's. Null when `source` has no tree for `scope`.
 */
export async function createFarmServerTreeLayout(
  ReactRuntime: typeof React,
  source: ParentNode | string,
  scope: string,
  options: Pick<FarmServerTreeElementOptions, "load" | "ServerHtml"> & {
    /** Runs after a hot update to one of the layout's client modules: render the route again. */
    onUpdate?(): void;
  },
): Promise<FarmServerTreeLayout | null> {
  let outlets: Record<string, React.ReactNode> = {};
  const outlet = (name: string) => outlets[name];
  const prepared = await prepareServerTree(ReactRuntime, source, options, scope, outlet);
  if (!prepared) return null;
  const { tree, json, values, resolver, follow } = prepared;
  const script = createTreeScript(ReactRuntime, FARM_SERVER_TREE_SCRIPT_TYPE, scope, json, values);
  const render = (next: Record<string, React.ReactNode>): React.ReactNode => {
    outlets = next;
    return createTreeLayout(ReactRuntime, tree, script, resolver, next);
  };
  // As in createFarmServerTreeElement.
  render({});
  return { render, dispose: follow(() => options.onUpdate?.()) };
}
