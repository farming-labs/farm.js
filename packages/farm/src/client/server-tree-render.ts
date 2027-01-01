import { getHostElement } from "@farm.js/islx/react";
import type React from "react";
import { _resolveCurrentCspNonce } from "../server/request-bridge";
import { getFarmActionId } from "./action-reference";
import {
  type FarmClientReference,
  getFarmClientReference as getClientReference,
} from "./client-reference";
import { encodeFarmLeaf } from "./island-codec";
import { FARM_SERVER_TREE_SCRIPT_TYPE, getFarmIslandValuesServer } from "./island-value-protocol";
import {
  collectParts,
  createLateMarker,
  createTreeLayout,
  createTreePage,
  createTreeScript,
  createTreeValue,
  followPromise,
  fulfilledPromise,
  getChunkComponent,
  LATE_CHUNK_ATTRIBUTE,
  partName,
  SERVER_HTML_ATTRIBUTE,
  SERVER_HTML_TAG,
  SERVER_HTML_TEMPLATE_TAG,
  SERVER_TREE_CHUNK_SCRIPT_TYPE,
  SERVER_TREE_VERSION,
  STAND_IN_ATTRIBUTE,
  STAND_IN_PREFIX,
  TREE_SOURCE,
  type SettledPromise,
  type TreeParts,
  type TreeResolver,
  type TreeValue,
  type TreeValueScripts,
} from "./server-tree";

/**
 * The server's half of `server-tree.ts`: resolves a page, a layout or an island's props into a tree
 * and renders it. A file of its own, so that the browser loads the other half alone.
 */

const MEMO_TYPE = Symbol.for("react.memo");

const FORWARD_REF_TYPE = Symbol.for("react.forward_ref");

/**
 * Marks a navigation response that carries only the page's payload. The browser rebuilds such a
 * page in its layout's React root and never shows its HTML, so the server leaves the HTML out.
 */
const FARM_SERVER_TREE_PAYLOAD_ONLY_ATTRIBUTE = "partial";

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

/** Thrown where the resolver cannot represent a node; the node then renders as server HTML. */
class UnsupportedNode extends Error {}

/** An unsupported node inside a parser-sensitive element; its outermost such ancestor wraps. */
class UnsupportedInParserSensitiveElement extends Error {}

/**
 * Marks the component that stands for a layout's content, the page or a route slot. The tree
 * records it, and the server and the browser render what they are given there.
 */
const OUTLET = /* @__PURE__ */ Symbol.for("farm.server-tree.outlet");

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

/** One call of a server component, and what its hooks gave it. */
interface ComponentCall {
  state: ResolveState;
  render: (props: unknown, ref?: unknown) => unknown;
  props: unknown;
  forwardRef: boolean;
  promises?: SettledPromise<unknown>[];
  ids?: string[];
  /** How many promises and ids it has asked for since it started. */
  read: number;
  named: number;
  /** The promise that it cannot continue without. */
  waits?: Promise<unknown>;
}

let currentCall: ComponentCall;

const followed = /* @__PURE__ */ new WeakMap<object, SettledPromise<unknown>>();

/** What is known of a component's promise goes on one of our own. It can have properties itself. */
function followThenable(value: PromiseLike<unknown>): SettledPromise<unknown> {
  let promise = followed.get(value);
  if (!promise) {
    promise = followPromise(Promise.resolve(value).then((settled) => settled));
    followed.set(value, promise);
  }
  return promise;
}

/** Ends a component that reads a promise, as React does. It is called again with the value. */
const WAITS = /* @__PURE__ */ Symbol("farm.server-tree.waits");

/** What the hooks that React Server Components support do there. */
const serverHooks: Record<string, (...args: any[]) => unknown> = {
  use(value: unknown) {
    if (!isThenable(value)) throw new UnsupportedNode("reads a context");
    // The component makes its promises again when it is called again. The first ones count. The
    // others can reject too, which stops the server when nothing follows them.
    const latest = followThenable(value);
    const promise = ((currentCall.promises ??= [])[currentCall.read++] ??= latest);
    if (promise.status === "fulfilled") return promise.value;
    if (promise.status === "rejected") throw promise.reason;
    currentCall.waits = promise;
    throw WAITS;
  },
  useId() {
    const { state } = currentCall;
    // Layouts, pages and islands are trees of their own in one document, each with its scope.
    return ((currentCall.ids ??= [])[currentCall.named++] ??=
      `_${state.idPrefix}S_${(state.nextHookId++).toString(32)}_`);
  },
  useCallback: (callback: unknown) => callback,
  useDebugValue() {},
  useMemo: (create: () => unknown) => create(),
  // What the React Compiler makes of a component. The values of an earlier render never exist here.
  useMemoCache: (size: number) =>
    Array.from({ length: size }, () => Symbol.for("react.memo_cache_sentinel")),
};

// Server components run outside React here. Any other hook reports the component as unsupported
// instead of failing with React's "invalid hook call", and the component renders as server HTML,
// where React runs it with its real dispatcher.
const serverHooksDispatcher = /* @__PURE__ */ new Proxy(serverHooks, {
  get(hooks, name) {
    return (
      hooks[String(name)] ??
      (() => {
        throw new UnsupportedNode(`calls ${String(name)}()`);
      })
    );
  },
});

function callServerComponent(call: ComponentCall): unknown {
  const { render, props } = call;
  const { slot } = call.state;
  const previous = slot?.get();
  const previousCall = currentCall;
  slot?.set(serverHooksDispatcher);
  currentCall = call;
  try {
    const output = call.forwardRef ? render(props, null) : render(props);
    return call.waits && isThenable(output)
      ? output.then(undefined, (error) => callAgain(call, error))
      : output;
  } catch (error) {
    return callAgain(call, error);
  } finally {
    currentCall = previousCall;
    slot?.set(previous);
  }
}

/** Calls a component again once the promise that it reads has settled. */
function callAgain(call: ComponentCall, error: unknown): unknown {
  if (error !== WAITS) throw error;
  const again = () => {
    call.read = call.named = 0;
    call.waits = undefined;
    return callServerComponent(call);
  };
  return call.waits!.then(again, again);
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
  /** Where React keeps the hooks that components call. */
  slot: ReturnType<typeof getHooksDispatcherSlot>;
  /** For the ids that `useId` makes. */
  idPrefix: string;
  nextHookId: number;
  components: Map<string, React.ComponentType<any>>;
  serverHtml: Map<number, React.ReactNode>;
  chunks: Map<
    number,
    { encoded: MaybePromise<TreeValue>; chunk?: SettledPromise<React.ReactNode> }
  >;
  actions: Map<string, unknown>;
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

/** Most values are there at once. Only what waits for something is a promise. */
type MaybePromise<T> = T | Promise<T>;

function then<T, R>(value: MaybePromise<T>, next: (value: T) => MaybePromise<R>): MaybePromise<R> {
  return value instanceof Promise ? value.then(next) : next(value);
}

/** `recover` gets what `run` throws, and what the promise that it returns rejects with. */
function attempt<T>(
  run: () => MaybePromise<T>,
  recover: (error: unknown) => MaybePromise<T>,
): MaybePromise<T> {
  try {
    const value = run();
    return value instanceof Promise ? value.catch(recover) : value;
  } catch (error) {
    return recover(error);
  }
}

/** Nobody reads these then, so the rejection of one is not reported. */
function ignoreRejections(values: readonly unknown[]): void {
  for (const value of values) if (value instanceof Promise) value.catch(() => {});
}

function resolveList(
  state: ResolveState,
  values: readonly unknown[],
  context: ResolveContext,
  ancestors: Ancestors,
): MaybePromise<TreeValue[]> {
  const resolved: MaybePromise<TreeValue>[] = [];
  let waits = false;
  try {
    for (let index = 0; index < values.length; index++) {
      const result = resolveValue(state, values[index], context, ancestors);
      if (result instanceof Promise) waits = true;
      resolved.push(result);
    }
  } catch (error) {
    ignoreRejections(resolved);
    throw error;
  }
  return waits ? Promise.all(resolved) : (resolved as TreeValue[]);
}

type TreeObject = { [key: string]: TreeValue };

/** Resolves the properties of an object that `isLeftOut` does not leave out, and adds them to `resolved`. */
function resolveObject(
  state: ResolveState,
  object: Record<string, unknown>,
  context: ResolveContext,
  ancestors?: Ancestors,
  isLeftOut?: (name: string, value: unknown) => boolean,
  resolved: TreeObject = {},
): MaybePromise<TreeObject> {
  let waiting: Promise<void>[] | undefined;
  try {
    for (const name of Object.keys(object)) {
      const value = object[name];
      if (isLeftOut?.(name, value)) continue;
      const result = resolveValue(state, value, context, ancestors);
      if (name === "__proto__") {
        // An ordinary key, as in JSON.
        Object.defineProperty(resolved, name, {
          value: null,
          configurable: true,
          enumerable: true,
          writable: true,
        });
      }
      if (result instanceof Promise) {
        // Its place among the others.
        resolved[name] = null;
        (waiting ??= []).push(result.then((settled) => void (resolved[name] = settled)));
      } else {
        resolved[name] = result;
      }
    }
  } catch (error) {
    if (waiting) ignoreRejections(waiting);
    throw error;
  }
  return waiting ? Promise.all(waiting).then(() => resolved) : resolved;
}

function isLeftOutOfClient(name: string, value: unknown): boolean {
  if (name !== "ref") return false;
  if (value === null) return true;
  throw new UnsupportedNode("receives a ref");
}

/** The children of a host element resolve on their own. No attribute starts with a `$`. */
function isLeftOutOfHost(name: string, value: unknown): boolean {
  // A client component's undefined prop keeps its key, as in RSC.
  if (value === undefined || name === "children" || name[0] === "$") return true;
  if (name === "ref") return isLeftOutOfClient(name, value);
  if (typeof value === "function") {
    throw new UnsupportedNode(`passes a function to <${name}>`);
  }
  return false;
}

/** The objects around a value, from the inside out. */
interface Ancestors {
  value: object;
  parent?: Ancestors;
}

function resolveValue(
  state: ResolveState,
  value: unknown,
  context: ResolveContext,
  ancestors?: Ancestors,
): MaybePromise<TreeValue> {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "function") {
    // A server action passes as a reference the browser can call (islands mode).
    const actionId = getFarmActionId(value);
    if (actionId) {
      state.actions.set(actionId, value);
      return { $: "a", v: actionId };
    }
  }
  if (typeof value === "object") {
    if (state.ReactRuntime.isValidElement(value)) {
      return resolveElement(state, value as React.ReactElement<Record<string, unknown>>, context);
    }
    if (Array.isArray(value) && !isThenable(value)) {
      return resolveList(state, value, context, nestValue(value, ancestors));
    }
  }
  // Values that JSON cannot hold (undefined, Date, BigInt, …) travel tagged (island-codec.ts).
  const leaf = encodeFarmLeaf(value);
  if (leaf) return leaf as TreeValue;
  if (typeof value === "number") return value;
  if (typeof value !== "object") throw new UnsupportedNode(`passes a ${typeof value} value`);
  if (isThenable(value)) {
    return Promise.resolve(value)
      .then((settled) => resolveValue(state, settled, context, ancestors))
      .then(
        (settled) => ({ $: "P", v: settled }),
        (error) => {
          if (error instanceof UnsupportedInParserSensitiveElement) throw error;
          throw new UnsupportedNode(
            "passes a promise that does not resolve to a serializable value",
          );
        },
      );
  }
  const own = nestValue(value, ancestors);
  if (value instanceof Map) {
    return then(resolveValue(state, Array.from(value), context, own), (entries) => ({
      $: "M",
      v: entries,
    }));
  }
  if (value instanceof Set) {
    return then(resolveValue(state, Array.from(value), context, own), (entries) => ({
      $: "S",
      v: entries,
    }));
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new UnsupportedNode("passes a class instance");
  }
  return then(resolveObject(state, value as Record<string, unknown>, context, own), (object) =>
    Object.prototype.hasOwnProperty.call(object, "$") ? { $: "o", v: object } : object,
  );
}

function nestValue(value: object, parent: Ancestors | undefined): Ancestors {
  for (let ancestor = parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.value === value) throw new UnsupportedNode("passes a circular value");
  }
  return { value, parent };
}

type ClientComponentNode = {
  $: "c";
  r: string;
  e: string;
  p: { [key: string]: TreeValue };
};

function resolveClientComponent(
  state: ResolveState,
  { reference, exportName }: FarmClientReference,
  Component: React.ComponentType<any>,
  props: Record<string, unknown>,
  context: ResolveContext,
): MaybePromise<ClientComponentNode> {
  return then(resolveObject(state, props, context, undefined, isLeftOutOfClient), (resolved) => {
    state.components.set(`${reference}#${exportName}`, Component);
    return { $: "c", r: reference, e: exportName, p: resolved };
  });
}

function resolveElement(
  state: ResolveState,
  element: React.ReactElement<Record<string, unknown>>,
  context: ResolveContext,
): MaybePromise<TreeValue> {
  const key = element.key === null || element.key === undefined ? null : String(element.key);
  // `attempt`, without its functions: a page has many elements, and most of them have a tree.
  try {
    const node = describeElement(state, element, key, context);
    return node instanceof Promise
      ? node.catch((error) => describeAsHtml(state, element, key, context, error))
      : node;
  } catch (error) {
    return describeAsHtml(state, element, key, context, error);
  }
}

/** An element that the tree cannot hold, for the reason in `error`, as server HTML. */
function describeAsHtml(
  state: ResolveState,
  element: React.ReactElement,
  key: string | null,
  context: ResolveContext,
  error: unknown,
): TreeValue {
  if (!(error instanceof UnsupportedNode)) throw error;
  const part = serverHtmlNode(state, element, key, context);
  if (state.onLostContent && holdsOutlet(state, element)) {
    state.onLostContent(element, error.message);
  }
  return part;
}

/** The elements that the HTML parser treats in a way of its own, and the document's. */
const IN_PARSER_SENSITIVE: ResolveContext = { parserSensitive: true };
const IN_ANY_ELEMENT: ResolveContext = { parserSensitive: false };

/** Whether React renders a part of a tree the same from what it came from. */
function isSource(value: TreeValue): boolean {
  if (value === null || typeof value !== "object") return true;
  return Array.isArray(value) ? value.every(isSource) : TREE_SOURCE in value;
}

function describeHostElement(
  state: ResolveState,
  tag: string,
  props: Record<string, unknown>,
  key: string | null,
  context: ResolveContext,
  source: React.ReactElement | undefined,
): MaybePromise<TreeObject> {
  const { children } = props;
  // In a layout that renders the document, anything can be in its body.
  const inside =
    tag !== "body" && (context.parserSensitive || PARSER_SENSITIVE_TAGS.has(tag))
      ? IN_PARSER_SENSITIVE
      : IN_ANY_ELEMENT;
  const node: TreeObject = key === null ? { $: `.${tag}` } : { $: `.${tag}`, $k: key };
  const complete = (content: TreeValue | undefined): TreeObject => {
    if (content !== undefined) node.$c = content;
    if (source && (content === undefined || isSource(content))) {
      (node as { [TREE_SOURCE]?: React.ReactElement })[TREE_SOURCE] = source;
    }
    return node;
  };
  return then(resolveObject(state, props, context, undefined, isLeftOutOfHost, node), () =>
    children === undefined
      ? complete(undefined)
      : then(resolveValue(state, children, inside), complete),
  );
}

function describeElement(
  state: ResolveState,
  element: React.ReactElement<Record<string, unknown>>,
  key: string | null,
  context: ResolveContext,
): MaybePromise<TreeValue> {
  const { ReactRuntime } = state;
  const withKey = (node: { [key: string]: TreeValue }): TreeValue =>
    key === null ? node : { ...node, k: key };
  let type: unknown = element.type;
  let props = element.props ?? {};
  // A component that renders one host element resolves as that element; if the element cannot be
  // represented, the component itself still renders as server HTML.
  let source: React.ReactElement | undefined = element;
  const hostElement = getHostElement(type);
  if (hostElement) {
    const host = hostElement(props) as React.ReactElement<typeof props>;
    ({ type, props } = host);
    source = key === null ? host : undefined;
  }

  if (typeof type === "string") {
    const recover = (error: unknown): TreeValue => {
      if (error instanceof UnsupportedInParserSensitiveElement && !context.parserSensitive) {
        return serverHtmlNode(state, element, key, context);
      }
      throw error;
    };
    try {
      const node = describeHostElement(state, type, props, key, context, source);
      return node instanceof Promise ? node.catch(recover) : node;
    } catch (error) {
      return recover(error);
    }
  }

  if (type === ReactRuntime.Fragment || type === ReactRuntime.StrictMode) {
    return then(resolveValue(state, props.children, context), (content) =>
      withKey({ $: "f", c: content }),
    );
  }

  if (type === ReactRuntime.Suspense) {
    const id = state.nextId++;
    return then(resolveValue(state, props.fallback, context), (fallback) => {
      const resolve = () =>
        attempt(
          () => resolveValue(state, props.children, context),
          (error) => {
            if (!(error instanceof UnsupportedNode)) throw error;
            const content = ReactRuntime.createElement(
              ReactRuntime.Fragment,
              null,
              props.children as React.ReactNode,
            );
            return serverHtmlNode(state, content, null, { parserSensitive: false });
          },
        );
      let encoded: MaybePromise<TreeValue>;
      try {
        encoded = resolve();
      } catch (error) {
        // An element around the boundary has to render as HTML. Any other error fails the boundary.
        if (error instanceof UnsupportedInParserSensitiveElement) throw error;
        encoded = Promise.reject(error);
      }
      // Rendering reads the result; a rejection must not be reported before React sees it.
      if (encoded instanceof Promise) encoded.catch(() => {});
      state.chunks.set(id, { encoded });
      return withKey({ $: "p", f: fallback, i: id });
    });
  }

  const outlet = typeof type === "function" && (type as { [OUTLET]?: string })[OUTLET];
  if (outlet) return withKey({ $: "L", n: outlet });

  const clientReference = getClientReference(type);
  if (clientReference) {
    // The server renders the boundary, as in markup of its own. It is the component itself here,
    // and an island in a layout's part that stays HTML: the browser cannot rebuild this tree there.
    const Boundary = type as React.ComponentType<any>;
    return then(resolveClientComponent(state, clientReference, Boundary, props, context), withKey);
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
  const rendered = callServerComponent({
    state,
    render: type as ComponentCall["render"],
    props,
    forwardRef,
    read: 0,
    named: 0,
  });
  return then(isThenable(rendered) ? Promise.resolve(rendered) : rendered, (output) =>
    then(resolveValue(state, output, context), (content) =>
      key === null ? content : { $: "f", k: key, c: content },
    ),
  );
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

/** Notes that the server renders a part. */
function RenderedPart({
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

/**
 * After a `<template>` with HTML parts. React's scripts find no place of late content in a template,
 * and drop that content. So each place there gets a stand-in in the document, where React puts the
 * content. `fillTemplates` (server-tree.ts) moves it into the template.
 */
const STAND_IN_SCRIPT = `(function(s){s.previousSibling.content.querySelectorAll('template[id^="B:"]').forEach(function(p){var d=document.createElement("div");d.hidden=true;d.id="${STAND_IN_PREFIX}"+p.id;d.append(p.previousSibling.cloneNode(),p.cloneNode(),document.createComment("/$"));document.head.append(d)});s.remove()})(document.currentScript)`;

/**
 * The server's HTML parts and Suspense boundaries, and what client components skip of them: HTML
 * parts in a `<template>`, and each Suspense chunk in a boundary of its own, so it can stream later.
 */
function createServerParts(
  state: ResolveState,
  scope: string,
  isolate: (element: React.ReactNode) => React.ReactNode,
  encode: EncodeTreePayload,
): Pick<TreeResolver, "serverHtml" | "boundary" | "unrendered"> {
  const { ReactRuntime } = state;
  const rendered = { html: new Set<number>(), chunks: new Set<number>() };
  const htmlPart = (id: number, key: string | null): React.ReactElement =>
    ReactRuntime.createElement(
      SERVER_HTML_TAG,
      {
        ...(key === null ? {} : { key }),
        [SERVER_HTML_ATTRIBUTE]: partName(scope, id),
        style: { display: "contents" },
      },
      isolate(state.serverHtml.get(id) as React.ReactNode),
    );
  const lateScript = (id: number, payload: Record<string, unknown>) => {
    const { json, values } = encode(payload);
    return createTreeScript(
      ReactRuntime,
      SERVER_TREE_CHUNK_SCRIPT_TYPE,
      partName(scope, id),
      json,
      values,
      { [LATE_CHUNK_ATTRIBUTE]: "" },
    );
  };
  const lateChunks = new Map<number, SettledPromise<React.ReactNode>>();
  const lateChunk = (id: number): SettledPromise<React.ReactNode> => {
    let chunk = lateChunks.get(id);
    if (!chunk) {
      const { encoded } = state.chunks.get(id)!;
      const render = (tree: TreeValue): React.ReactNode =>
        ReactRuntime.createElement(
          ReactRuntime.Fragment,
          null,
          lateScript(id, { t: tree }),
          unrendered(collectParts(tree)),
        );
      chunk =
        encoded instanceof Promise
          ? followPromise(
              encoded.then(render, (error) => {
                // The page works without it. The component that shows it later gets the error.
                console.error(error);
                return lateScript(id, { e: 1 });
              }),
            )
          : fulfilledPromise(render(encoded));
      lateChunks.set(id, chunk);
    }
    return chunk;
  };
  const FarmServerTreeChunk = getChunkComponent(ReactRuntime);
  // Renders after its client component, so the parts that component rendered are known by then; a
  // part rendered later, by a part of it that suspended first, renders in both places.
  function UnrenderedParts({ parts }: { parts: TreeParts }): React.ReactNode {
    const html = parts.html.filter((id) => !rendered.html.has(id));
    const chunks = parts.chunks.filter((id) => !rendered.chunks.has(id));
    return ReactRuntime.createElement(
      ReactRuntime.Fragment,
      null,
      html.length === 0
        ? null
        : ReactRuntime.createElement(
            ReactRuntime.Fragment,
            null,
            ReactRuntime.createElement(
              SERVER_HTML_TEMPLATE_TAG,
              { [SERVER_HTML_ATTRIBUTE]: partName(scope, html[0]!) },
              html.map((id) => htmlPart(id, `h${id}`)),
            ),
            ReactRuntime.createElement("script", {
              [STAND_IN_ATTRIBUTE]: "",
              nonce: _resolveCurrentCspNonce(),
              dangerouslySetInnerHTML: { __html: STAND_IN_SCRIPT },
            }),
          ),
      chunks.map((id) =>
        ReactRuntime.createElement(
          ReactRuntime.Suspense,
          { key: id, fallback: createLateMarker(ReactRuntime, scope, id) },
          ReactRuntime.createElement(FarmServerTreeChunk, { chunk: lateChunk(id) }),
        ),
      ),
    );
  }
  const unrendered = (parts: TreeParts): React.ReactNode =>
    ReactRuntime.createElement(UnrenderedParts, { parts });
  return {
    serverHtml: (id, key) =>
      ReactRuntime.createElement(
        RenderedPart,
        { ...(key === null ? {} : { key }), id, rendered: rendered.html },
        htmlPart(id, null),
      ),
    boundary: (id, key, element) =>
      ReactRuntime.createElement(
        RenderedPart,
        { ...(key === null ? {} : { key }), id, rendered: rendered.chunks },
        element,
      ),
    unrendered,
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
    createTreePage(state.ReactRuntime, tree, payload.json, resolver, undefined, payload.values);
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
  const { state, tree, payload, resolver } = await resolveServerTree(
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
  const layout = createTreeLayout(state.ReactRuntime, tree, script, resolver, outlets);
  // A component of its own, as FarmTreeLayout is in the browser.
  return ReactRuntime.createElement(function FarmServerTreeLayout() {
    return layout;
  });
}

/** @internal An island whose props hold elements or promises, resolved on the server. */
export interface RenderedServerTreeIsland {
  /** The component with its props, as the browser rebuilds them. */
  content: React.ReactNode;
  /** The props as JSON, safe in a script. */
  json: string;
}

/**
 * @internal Resolves the props of an island that hold elements or promises, so that the browser can
 * rebuild them: server output stays as it is, and the client components in it join the island's
 * React root. `scope`, the island's id, tells its parts from those of other trees. Returns the
 * reason when a prop cannot cross.
 */
export function renderFarmServerTreeIsland(
  ReactRuntime: typeof React,
  reference: FarmClientReference,
  props: Record<string, unknown>,
  scope: string,
  isolate: FarmServerTreeRenderOptions["isolate"],
): MaybePromise<RenderedServerTreeIsland | { unsupported: string }> {
  const state = createResolveState(ReactRuntime, scope);
  return attempt<RenderedServerTreeIsland | { unsupported: string }>(
    () =>
      then(
        resolveClientComponent(state, reference, reference.Component, props, {
          parserSensitive: false,
        }),
        (tree) => {
          const encode: EncodeTreePayload = (payload) => ({
            json: serializeTreePayload(payload),
            values: [],
          });
          const resolver = createServerResolver(state, scope, isolate, encode);
          return {
            content: createTreeValue(state.ReactRuntime, tree, resolver) as React.ReactNode,
            json: serializeTreePayload(tree.p),
          };
        },
      ),
    (error) => {
      if (error instanceof UnsupportedNode) return { unsupported: error.message };
      throw error;
    },
  );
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

function createResolveState(
  ReactRuntime: typeof React,
  scope: string,
  onLostContent?: ResolveState["onLostContent"],
): ResolveState {
  return {
    onLostContent,
    // A bundled server can have a namespace here, which has a getter for each export. A tree reads
    // some of them for every element.
    ReactRuntime: { ...ReactRuntime },
    nextId: 0,
    slot: getHooksDispatcherSlot(ReactRuntime),
    // Any scope is part of an id that a CSS selector can name.
    idPrefix: scope.replace(/[^a-z0-9]/gi, (char) => `_${char.charCodeAt(0).toString(16)}`),
    nextHookId: 1,
    components: new Map(),
    serverHtml: new Map(),
    chunks: new Map(),
    actions: new Map(),
  };
}

type EncodeTreePayload = (payload: Record<string, unknown>) => {
  json: string;
  values: TreeValueScripts;
};

async function resolveServerTree(
  ReactRuntime: typeof React,
  element: React.ReactNode,
  options: FarmServerTreeRenderOptions,
  layout?: { scope: string } & Pick<TreeResolver, "outlet"> & Pick<ResolveState, "onLostContent">,
) {
  const state = createResolveState(ReactRuntime, layout?.scope ?? "", layout?.onLostContent);
  const tree = await resolveValue(state, element, { parserSensitive: false });
  const values = options.values ? getFarmIslandValuesServer() : undefined;
  const held = values ? values.held() : null;
  const encode: EncodeTreePayload = (payload) => {
    if (!values) return { json: serializeTreePayload(payload), values: [] };
    const addressed = values.address(payload);
    return {
      json: escapeTreeJson(addressed.json),
      values: values
        .select(addressed, held)
        .map((value) => [value.key, escapeTreeJson(value.json)] as const),
    };
  };
  const resolver = createServerResolver(state, layout?.scope ?? "", options.isolate, encode);
  if (layout) resolver.outlet = layout.outlet;
  return { state, tree, payload: encode({ v: SERVER_TREE_VERSION, t: tree }), encode, resolver };
}

/** Renders what `state` resolved. */
function createServerResolver(
  state: ResolveState,
  scope: string,
  isolate: FarmServerTreeRenderOptions["isolate"],
  encode: EncodeTreePayload,
): TreeResolver {
  const { ReactRuntime } = state;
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
      const { encoded } = entry;
      const render = (tree: TreeValue) => {
        const script = encode({ t: tree });
        return ReactRuntime.createElement(
          ReactRuntime.Fragment,
          null,
          createTreeValue(ReactRuntime, tree, resolver) as React.ReactNode,
          createTreeScript(
            ReactRuntime,
            SERVER_TREE_CHUNK_SCRIPT_TYPE,
            partName(scope, id),
            script.json,
            script.values,
          ),
        );
      };
      if (!(encoded instanceof Promise)) {
        // Nothing waits, so React renders the boundary without its fallback.
        return (entry.chunk = fulfilledPromise(render(encoded)));
      }
      return (entry.chunk = followPromise(encoded.then(render)));
    },
    ...createServerParts(state, scope, isolate, encode),
    outlet: () => null,
    action(id) {
      return state.actions.get(id);
    },
  };
  return resolver;
}
