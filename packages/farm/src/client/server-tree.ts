import type React from "react";
import {
  subscribeFarmServerTreeUpdates,
  type FarmServerTreeUpdateListener as TreeUpdateListener,
} from "./client-reference";
import { FARM_LATE_PAGE_DIGEST } from "../navigation/late-navigation-recovery";
import { decodeFarmTagged, NOT_A_FARM_MARKER } from "./island-codec";
import { farmContentShown } from "./island-runtime";
import {
  FARM_REFERENCE_TAG,
  FARM_SERVER_TREE_SCRIPT_TYPE,
  FARM_TAG,
  FARM_VALUE_SCRIPT_TYPE,
  type FarmIslandValueStore,
} from "./island-value-protocol";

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

/** The element around server HTML a tree cannot represent; its `name` is the HTML's id. */
export const SERVER_HTML_TAG = "f-html";

/**
 * After a client component: `<template name>` holding the `<f-html>` parts its props carry that it
 * did not render, named after the first one.
 */
export const SERVER_HTML_TEMPLATE_TAG = "template";

/** The script type of a chunk a Suspense boundary streamed later; its `name` is the chunk id. */
export const SERVER_TREE_CHUNK_SCRIPT_TYPE = "f/chunk";
/** Marks the script of a chunk that no component had rendered when it was sent. */
export const LATE_CHUNK_ATTRIBUTE = "late";

/**
 * What the boundary of such a chunk holds until the chunk arrives: nothing to see, and its name, so
 * that a page that hydrates before then has the boundary, too.
 */
export function createLateMarker(
  ReactRuntime: typeof React,
  scope: string,
  id: number,
): React.ReactElement {
  return ReactRuntime.createElement(SERVER_HTML_TEMPLATE_TAG, {
    [LATE_CHUNK_ATTRIBUTE]: partName(scope, id),
  });
}

/** Marks the script after such a template. It makes the stand-ins, and removes itself. */
export const STAND_IN_ATTRIBUTE = "stand-in";
/**
 * Starts the id of the hidden element that holds a stand-in: a copy of the place of late content in
 * a template, whose own id follows. As with React's late content, its islands do not hydrate there.
 */
export const STAND_IN_PREFIX = "S:";

export const SERVER_HTML_ATTRIBUTE = "name";

/** Of the payload. A page from before a deploy cannot read the payload of another version. */
export const SERVER_TREE_VERSION = 2;

export type TreeValue =
  | null
  | boolean
  | number
  | string
  | TreeValue[]
  | { [key: string]: TreeValue };

/**
 * A host element in a tree: `{ $: ".li", $k: key, className: "row", $c: children }`. Most of a payload
 * is such elements, so they are short: the tag follows a dot, and the props are beside it. No
 * attribute starts with a `$`.
 */
type TreeHostElement = { [name: string]: TreeValue } & {
  $: `.${string}`;
  $k?: string;
  $c?: TreeValue;
};

function isHostElement(value: TreeValue): value is TreeHostElement {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return typeof value.$ === "string" && value.$[0] === ".";
}

/**
 * On the server, the element that a host element in a tree came from, if it has no component
 * inside. React renders that one. A symbol, so that the payload does not have it.
 */
export const TREE_SOURCE: unique symbol = /* @__PURE__ */ Symbol("farm.server-tree.source");

/** What a value needs from the page around its tree: server HTML and Suspense chunks, by id. */
export interface TreeParts {
  html: number[];
  chunks: number[];
}

/** A promise that carries how it settled, the way React's `use` marks one. */
export type SettledPromise<T> = Promise<T> & { status?: string; value?: T; reason?: unknown };

export interface TreeResolver {
  component(reference: string, exportName: string): React.ComponentType<any>;
  chunk(id: number): SettledPromise<React.ReactNode>;
  serverHtml(id: number, key: React.Key | null): React.ReactElement;
  /** What a layout renders at an outlet, by name. A page has none. */
  outlet(name: string): React.ReactNode;
  /**
   * After a client component: the `parts` its props carry that it did not render (the content of a
   * closed dialog), for the browser to render when the component does.
   */
  unrendered(parts: TreeParts): React.ReactNode;
  /** The server notes here that a Suspense boundary renders. */
  boundary?(id: number, key: React.Key | null, element: React.ReactElement): React.ReactElement;
  /** The browser's resolver for a fallback. Where the content was ready, its parts are not there. */
  fallback?: TreeResolver;
  /** The function a server action reference stands for (islands mode). */
  action(id: string): unknown;
}

/** The value of a promise. The component that calls this suspends until it is there. */
export function readPromise<T>(ReactRuntime: typeof React, promise: SettledPromise<T>): T {
  const { use } = ReactRuntime as { use?: (promise: Promise<T>) => T };
  // Also once the value is there. After an attempt that suspended, React takes the first promise it
  // meets for the one of that attempt: without this call, a promise in the content itself.
  if (use) return use(promise);
  if (promise.status === "fulfilled") return promise.value as T;
  if (promise.status === "rejected") throw promise.reason;
  // React 18 suspends on a thrown promise.
  throw promise;
}

/** Notes on a promise how it settled, for `readPromise`. */
export function followPromise<T>(promise: SettledPromise<T>): SettledPromise<T> {
  promise.then(
    (value) => void Object.assign(promise, { status: "fulfilled", value }),
    (reason) => void Object.assign(promise, { status: "rejected", reason }),
  );
  return promise;
}

/** A promise that React reads at once, so rendering `value` does not suspend. */
export function fulfilledPromise<T>(value: T): SettledPromise<T> {
  return Object.assign(Promise.resolve(value) as SettledPromise<T>, { status: "fulfilled", value });
}

const chunkComponents = /* @__PURE__ */ new WeakMap<
  object,
  React.ComponentType<{ chunk: SettledPromise<React.ReactNode> }>
>();

export function getChunkComponent(ReactRuntime: typeof React) {
  const existing = chunkComponents.get(ReactRuntime.createElement);
  if (existing) return existing;
  const FarmServerTreeChunk = ({ chunk }: { chunk: SettledPromise<React.ReactNode> }) =>
    readPromise(ReactRuntime, chunk);
  chunkComponents.set(ReactRuntime.createElement, FarmServerTreeChunk);
  return FarmServerTreeChunk;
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

/** Creates an element with the props in `values`, except for its children and `$` names. */
function createTreeElement(
  ReactRuntime: typeof React,
  type: string | React.ComponentType<any>,
  values: { [key: string]: TreeValue },
  key: TreeValue | undefined,
  children: TreeValue | undefined,
  resolver: TreeResolver,
  inClient: boolean,
): React.ReactElement {
  const props: Record<string, unknown> = typeof key === "string" ? { key } : {};
  const isHost = typeof type === "string";
  for (const name of Object.keys(values)) {
    if (isHost ? name[0] === "$" : name === "children") continue;
    props[name] = createTreeValue(ReactRuntime, values[name]!, resolver, inClient);
  }
  return ReactRuntime.createElement(
    type,
    props,
    ...createTreeChildren(ReactRuntime, children, resolver, inClient),
  );
}

/** Adds the parts that `value` needs to `parts`. */
export function collectParts(
  value: TreeValue,
  parts: TreeParts = { html: [], chunks: [] },
): TreeParts {
  if (value === null || typeof value !== "object") return parts;
  if (Array.isArray(value)) {
    for (const entry of value) collectParts(entry, parts);
    return parts;
  }
  if (value.$ === "x") {
    parts.html.push(value.i as number);
    return parts;
  }
  if (value.$ === "p") parts.chunks.push(value.i as number);
  const object = value.$ === "o" ? (value.v as { [key: string]: TreeValue }) : value;
  for (const entry of Object.values(object)) collectParts(entry, parts);
  return parts;
}

/**
 * In development, React asks for keys in a list, but not in the children that JSX writes out. The
 * server has checked both. Here, `{children}` of several elements is a list like any other.
 */
function skipKeyCheck(ReactRuntime: typeof React, items: unknown[]): unknown[] {
  for (const item of items) {
    if (!ReactRuntime.isValidElement(item)) continue;
    const { _store: store } = item as { _store?: { validated?: unknown } };
    // No element has one in production.
    if (!store) break;
    store.validated = 1;
  }
  return items;
}

/**
 * `inClient`: inside a client component's props, whose server HTML parts the outermost client
 * component's template keeps when they do not render.
 */
export function createTreeValue(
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
  if (isHostElement(value)) {
    const { [TREE_SOURCE]: source } = value as { [TREE_SOURCE]?: React.ReactElement };
    if (source) return source;
    const { $: tag, $k: key, $c: children } = value;
    return createTreeElement(ReactRuntime, tag.slice(1), value, key, children, resolver, inClient);
  }
  switch (value.$) {
    case "c": {
      const parts = inClient ? null : collectParts(value.p as TreeValue);
      const needsParts = parts !== null && parts.html.length + parts.chunks.length > 0;
      const props = value.p as { [key: string]: TreeValue };
      const element = createTreeElement(
        ReactRuntime,
        resolver.component(value.r as string, value.e as string),
        props,
        needsParts ? undefined : value.k,
        props.children,
        resolver,
        true,
      );
      if (!needsParts) return element;
      return ReactRuntime.createElement(
        ReactRuntime.Fragment,
        typeof value.k === "string" ? { key: value.k } : null,
        element,
        resolver.unrendered(parts),
      );
    }
    case "f":
      return ReactRuntime.createElement(
        ReactRuntime.Fragment,
        typeof value.k === "string" ? { key: value.k } : null,
        ...createTreeChildren(ReactRuntime, value.c, resolver, inClient),
      );
    case "p": {
      const id = value.i as number;
      const key = typeof value.k === "string" ? value.k : null;
      const boundary = ReactRuntime.createElement(
        ReactRuntime.Suspense,
        {
          ...(key === null ? {} : { key }),
          fallback: createTreeValue(
            ReactRuntime,
            value.f as TreeValue,
            resolver.fallback ?? resolver,
            inClient,
          ) as React.ReactNode,
        },
        ReactRuntime.createElement(getChunkComponent(ReactRuntime), { chunk: resolver.chunk(id) }),
      );
      return resolver.boundary ? resolver.boundary(id, key, boundary) : boundary;
    }
    case "x":
      return resolver.serverHtml(value.i as number, typeof value.k === "string" ? value.k : null);
    case "L":
      return resolver.outlet(value.n as string);
    case "a":
      return resolver.action(value.v as string);
    case "P":
      return fulfilledPromise(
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
        // A value JSON cannot hold: Date, Map, BigInt, …
        const decoded = decodeFarmTagged(value as Record<string, unknown>, (child) =>
          createTreeValue(ReactRuntime, child as TreeValue, resolver, inClient),
        );
        if (decoded !== NOT_A_FARM_MARKER) return decoded;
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
export type TreeValueScripts = ReadonlyArray<readonly [key: string, json: string]>;

export function createTreeScript(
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

export function createTreePage(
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
export function partName(scope: string, id: number): string {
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
  if (!isHostElement(value)) return null;
  const { $: tag, $c: children = null } = value;
  const added =
    tag === ".body" ? [children, node].flat() : tag === ".html" ? addToBody(children, node) : null;
  // The element that this one came from does not have the node.
  return added === null ? null : { ...value, $c: added, [TREE_SOURCE]: undefined };
}

/**
 * Renders a layout around its outlets, with its payload before the page. Without a page in the
 * tree (a streamed chunk has it, or a part that the tree cannot describe), the payload comes last.
 * A layout can render the whole document, so the payload has to be in its body.
 */
export function createTreeLayout(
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
  /** Content of the page that is still to come (followFarmRootPage). */
  rest?: FarmServerTreeRest;
}

/** Tells the trees of a page when the HTML they came from has more of it. */
export interface FarmServerTreeRest {
  /** Runs `read` after each part that arrives, and once more when there are no others. */
  follow(read: (ended: boolean) => void): void;
  /** Runs when content that came later shows. */
  shown?(): void;
  /** Whether all of an element in late content is there. Without this, once the content is in its place. */
  arrived?(element: Element): boolean;
}

/** The place of content in a streamed page that is not there yet, and content without its place. */
const LATE_CONTENT_PLACE = 'template[id^="B:"], template[id^="P:"]';
const LATE_CONTENT = '[id^="S:"]';

/** Whether the content of a place in `page` still comes. */
function awaitsContent(place: Element, page: Document): boolean {
  const data = (place.previousSibling as Comment | null)?.data;
  // Nothing comes after the document, but for a page from a link, whose places have a dot in their
  // names (nameFarmLateContent).
  const comes = page.readyState === "loading" || place.id.includes(".");
  return data === "$~" || (data === "$?" && comes);
}

/**
 * Moves the late content that React put into stand-ins (server-tree-render.ts) into the templates in
 * `root`. Returns the places there whose content still comes.
 */
export function fillTemplates(root: ParentNode): Element[] {
  const waiting: Element[] = [];
  for (const template of root.querySelectorAll<HTMLTemplateElement>(
    `${SERVER_HTML_TEMPLATE_TAG}[${SERVER_HTML_ATTRIBUTE}]`,
  )) {
    const page = template.ownerDocument;
    for (const place of template.content.querySelectorAll('template[id^="B:"]')) {
      const start = place.previousSibling as Comment | null;
      // It was in a fallback, whose content came.
      if (!start) continue;
      const standIn = page.getElementById(STAND_IN_PREFIX + place.id);
      // The content can have places of its own.
      const places = standIn ? standIn.querySelectorAll('template[id^="B:"]') : [place];
      if (Array.from(places).some((inner) => awaitsContent(inner, page))) {
        waiting.push(place);
        continue;
      }
      if (!standIn) continue;
      standIn.remove();
      // The fallback stays for content that failed, or that never came.
      if ((standIn.firstChild as Comment).data !== "$") {
        start.data = "$!";
        continue;
      }
      // Else it goes: it is between the place and the end of the boundary.
      let depth = 0;
      for (let node = place.nextSibling; node; node = place.nextSibling) {
        const data = node.nodeType === 8 ? (node as Comment).data : "";
        if (data === "/$" || data === "/&") {
          if (depth-- === 0) break;
        } else if (/^(?:\$[?~!]?|&)$/.test(data)) depth++;
        node.remove();
      }
      start.data = "$";
      place.replaceWith(...Array.from(standIn.childNodes).slice(1, -1));
    }
  }
  return waiting;
}

/**
 * Has the browser render late content from its tree when it arrived with the document and does not
 * show yet. React's scripts would show its HTML, up to 0.3 s later, and React would hydrate that
 * with the contexts of that moment: where one changed since the server rendered it, attributes keep
 * the old value. `element` is in the content.
 */
function showFromTree(element: Element): void {
  const content = element.closest(LATE_CONTENT);
  // One of a page from a link is in the document that was parsed for it.
  if (!content?.isConnected || content.ownerDocument !== document) return;
  const place = document.getElementById(`B:${content.id.slice(2)}`);
  const start = place?.previousSibling as (Comment & { _reactRetry?: () => void }) | null;
  if (!place || (start?.data !== "$?" && start?.data !== "$~")) return;
  // How React marks content that the client renders. This digest keeps it from being an error.
  const mark = document.createElement("template");
  mark.dataset.dgst = FARM_LATE_PAGE_DIGEST;
  place.replaceWith(mark);
  // React's script for it has run, and holds it. Else the script comes next, and removes content
  // without a place.
  if (start.data === "$~") content.remove();
  start.data = "$!";
  // Once the tree has the content.
  if (start._reactRetry) setTimeout(start._reactRetry);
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

interface LoadedServerTree {
  resolver: TreeResolver;
  /** Resolves once all of the tree's content is there. Without it, the content already is. */
  whole?: Promise<void>;
  /** Runs `onChange` after a hot update to one of the tree's client modules. */
  follow(onChange: () => void): () => void;
  /** Runs once the tree is on screen, before effects change its contexts. */
  mounted(): void;
}

interface PreparedServerTree extends LoadedServerTree {
  tree: TreeValue;
  json: string;
  values: TreeValueScripts;
}

/** Reads a tree and what it needs from `source`: its chunks, client modules and HTML parts. */
async function prepareServerTree(
  ReactRuntime: typeof React,
  source: ParentNode | string,
  options: FarmServerTreeElementOptions,
  scope = "",
  outlet: TreeResolver["outlet"] = () => null,
): Promise<PreparedServerTree | null> {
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
    // What arrives later can bring values of its own.
    if (!ingested || options.rest) {
      options.values.ingest(root);
      ingested = true;
    }
    return options.values.resolve(parsed);
  };
  const payload = parsePayload(json) as { v?: number; t: TreeValue };
  if (payload.v !== SERVER_TREE_VERSION) throw new Error("unsupported server tree payload version");
  return {
    tree: payload.t,
    json,
    values: readTreeValueScripts(script),
    ...(await loadServerTree(ReactRuntime, root, payload.t, options, scope, outlet, parsePayload)),
  };
}

/** Reads what `tree` needs from the page in `root`, then loads its client modules. */
async function loadServerTree(
  ReactRuntime: typeof React,
  root: ParentNode,
  tree: TreeValue,
  options: FarmServerTreeElementOptions,
  scope: string,
  outlet: TreeResolver["outlet"],
  parsePayload: (text: string) => unknown,
): Promise<LoadedServerTree> {
  // The number in the name of a chunk or HTML part, or null for one of another tree.
  const readId = (element: Element, attribute = "name"): number | null => {
    const name = element.getAttribute(attribute) ?? "";
    const prefix = partName(scope, 0).slice(0, -1);
    const id = name.startsWith(prefix) ? name.slice(prefix.length) : "";
    return /^\d+$/.test(id) ? Number(id) : null;
  };
  interface ReadChunk {
    tree: TreeValue;
    /** Whether it failed on the server. */
    failed: boolean;
    json: string;
    values: TreeValueScripts;
    script: Element;
  }
  const { rest } = options;
  const chunks = new Map<number, ReadChunk>();
  const lateChunks = new Set<number>();
  const serverHtml = new Map<number, string>();
  /** The HTML parts with content inside that is still to come. */
  const unfinished = new Set<number>();
  const readParts = (parts: Iterable<Element>) => {
    for (const container of parts) {
      const id = container.localName === SERVER_HTML_TAG ? readId(container) : null;
      if (id === null) continue;
      serverHtml.set(id, container.innerHTML);
      if (rest && container.querySelector(LATE_CONTENT_PLACE)) unfinished.add(id);
      else unfinished.delete(id);
    }
  };
  // The parts client components did not render, by the first part's id.
  const templates = new Map<number, string>();
  /** Reads what the page has by now. Returns the chunks that are new. */
  const readPage = (ended: boolean): Map<number, ReadChunk> => {
    const isLate = (element: Element) =>
      rest !== undefined &&
      (rest.arrived ? !rest.arrived(element) : element.closest(LATE_CONTENT) !== null);
    fillTemplates(root);
    for (const container of root.querySelectorAll(`${SERVER_HTML_TAG}[${SERVER_HTML_ATTRIBUTE}]`)) {
      if (!isLate(container)) readParts([container]);
    }
    for (const template of root.querySelectorAll<HTMLTemplateElement>(
      `${SERVER_HTML_TEMPLATE_TAG}[${SERVER_HTML_ATTRIBUTE}]`,
    )) {
      const id = readId(template);
      if (id === null || isLate(template)) continue;
      // The parser ran the script after it. In a page from a link, it is still there.
      const script = template.nextElementSibling;
      if (script?.hasAttribute(STAND_IN_ATTRIBUTE)) script.remove();
      templates.set(id, template.innerHTML);
      readParts(template.content.children);
    }
    for (const marker of root.querySelectorAll(
      `${SERVER_HTML_TEMPLATE_TAG}[${LATE_CHUNK_ATTRIBUTE}]`,
    )) {
      const id = readId(marker, LATE_CHUNK_ATTRIBUTE);
      if (id !== null && !isLate(marker)) lateChunks.add(id);
    }
    const arrived = new Map<number, ReadChunk>();
    for (const element of root.querySelectorAll<HTMLScriptElement>(
      `script[type="${SERVER_TREE_CHUNK_SCRIPT_TYPE}"]`,
    )) {
      const id = readId(element);
      if (id === null || chunks.has(id) || isLate(element)) continue;
      const chunkJson = element.textContent ?? "";
      const { t: chunkTree = null, e: failed } = parsePayload(chunkJson) as {
        t?: TreeValue;
        e?: number;
      };
      if (!ended && collectParts(chunkTree).html.some((part) => unfinished.has(part))) continue;
      if (element.hasAttribute(LATE_CHUNK_ATTRIBUTE)) lateChunks.add(id);
      arrived.set(id, {
        tree: chunkTree,
        failed: Boolean(failed),
        json: chunkJson,
        values: readTreeValueScripts(element),
        script: element,
      });
    }
    return arrived;
  };
  const components = new Map<string, React.ComponentType<any>>();
  const loadComponents = async (trees: TreeValue[]): Promise<void> => {
    const references = new Set<string>();
    for (const value of trees) collectReferences(value, references);
    await Promise.all(
      Array.from(references, async (key) => {
        if (components.has(key)) return;
        const separator = key.lastIndexOf("#");
        const reference = key.slice(0, separator);
        components.set(
          key,
          originalExport(await options.load(reference), key.slice(separator + 1)),
        );
      }),
    );
  };
  // React shows content up to 0.3 s after it arrived. The HTML of a part has to have it: its client
  // components hydrate once, and React does not put anything into it later.
  if (
    !rest &&
    root === document &&
    (fillTemplates(document).length > 0 ||
      Array.from(document.querySelectorAll(`${SERVER_HTML_TAG}[${SERVER_HTML_ATTRIBUTE}]`)).some(
        (part) => readId(part) !== null && part.querySelector('template[id^="B:"]'),
      ))
  ) {
    await farmContentShown();
  }
  const first = readPage(false);
  if (collectParts(tree).html.some((part) => unfinished.has(part))) {
    throw new Error("server HTML in the page waits for content of its own");
  }
  await loadComponents([tree, ...Array.from(first.values(), (chunk) => chunk.tree)]);
  for (const [id, chunk] of first) chunks.set(id, chunk);

  const chunkScript = (id: number, attributes?: Record<string, string>) => {
    const { json, values } = chunks.get(id)!;
    const name = partName(scope, id);
    return createTreeScript(
      ReactRuntime,
      SERVER_TREE_CHUNK_SCRIPT_TYPE,
      name,
      json,
      values,
      attributes,
    );
  };
  type Arriving = React.ReactNode | Promise<React.ReactNode>;
  /** What boundaries wait for: the content of a chunk, or a late chunk, whose name has a mark. */
  const awaited = new Map<
    string,
    { id: number; content: SettledPromise<React.ReactNode>; arrive(): void }
  >();
  const awaitChunk = (
    id: number,
    render: () => Arriving,
    mark = "",
  ): SettledPromise<React.ReactNode> => {
    let entry = awaited.get(mark + id);
    if (!entry) {
      let settle!: (content: Arriving) => void;
      const content = new Promise<React.ReactNode>((resolve) => (settle = resolve));
      entry = { id, content: followPromise(content), arrive: () => settle(render()) };
      awaited.set(mark + id, entry);
    }
    return entry.content;
  };
  const createChunk = (id: number, tree: TreeValue, ...after: React.ReactNode[]) =>
    ReactRuntime.createElement(
      ReactRuntime.Fragment,
      null,
      createTreeValue(ReactRuntime, tree, resolver) as React.ReactNode,
      chunkScript(id),
      ...after,
    );
  const createLateChunk = (id: number) =>
    ReactRuntime.createElement(
      ReactRuntime.Fragment,
      null,
      chunkScript(id, { [LATE_CHUNK_ATTRIBUTE]: "" }),
      resolver.unrendered(collectParts(chunks.get(id)!.tree)),
    );
  const resolver: TreeResolver = {
    component(reference, exportName) {
      const Component = components.get(`${reference}#${exportName}`);
      if (!Component) throw new Error(`client reference ${reference}#${exportName} was not loaded`);
      return Component;
    },
    chunk(id) {
      const chunk = chunks.get(id);
      if (!chunk) {
        if (rest) {
          return awaitChunk(id, () => {
            const { failed, tree: content } = chunks.get(id)!;
            const arrival = ReactRuntime.createElement(Arrived);
            return failed ? resolver.chunk(id) : createChunk(id, content, arrival);
          });
        }
        throw new Error(`server tree chunk ${id} was not found`);
      }
      if (chunk.failed) {
        return followPromise(
          Promise.reject(new Error("A server component failed. The server log has its error.")),
        );
      }
      return fulfilledPromise(createChunk(id, chunk.tree));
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
    unrendered(parts) {
      const id = parts.html.find((candidate) => templates.has(candidate));
      return ReactRuntime.createElement(
        ReactRuntime.Fragment,
        null,
        id === undefined
          ? null
          : ReactRuntime.createElement(SERVER_HTML_TEMPLATE_TAG, {
              [SERVER_HTML_ATTRIBUTE]: partName(scope, id),
              suppressHydrationWarning: true,
              dangerouslySetInnerHTML: { __html: templates.get(id)! },
            }),
        parts.chunks
          .filter((chunkId) => lateChunks.has(chunkId))
          .map((chunkId) =>
            ReactRuntime.createElement(
              ReactRuntime.Suspense,
              { key: chunkId, fallback: createLateMarker(ReactRuntime, scope, chunkId) },
              chunks.has(chunkId)
                ? createLateChunk(chunkId)
                : ReactRuntime.createElement(getChunkComponent(ReactRuntime), {
                    chunk: awaitChunk(
                      chunkId,
                      () => createLateChunk(chunkId),
                      LATE_CHUNK_ATTRIBUTE,
                    ),
                  }),
            ),
          ),
      );
    },
    outlet,
    action(id) {
      if (!options.actions) throw new Error("server action props need islands mode");
      return options.actions(id);
    },
  };
  const fallback: TreeResolver = {
    ...resolver,
    serverHtml: (id, key) =>
      serverHtml.has(id)
        ? resolver.serverHtml(id, key)
        : ReactRuntime.createElement(ReactRuntime.Fragment, key === null ? null : { key }),
    chunk: (id) => (rest || chunks.has(id) ? resolver.chunk(id) : fulfilledPromise(null)),
  };
  resolver.fallback = fallback;

  const isWhole = (value: TreeValue): boolean => {
    if (value === null || typeof value !== "object") return true;
    if (Array.isArray(value)) return value.every(isWhole);
    if (value.$ !== "p") return Object.values(value).every(isWhole);
    const chunk = chunks.get(value.i as number);
    return chunk !== undefined && isWhole(chunk.tree);
  };
  // Beside the content, which keeps its state when a later page renders it again without this.
  function Arrived(): React.ReactNode {
    ReactRuntime.useEffect(() => rest?.shown?.(), []);
    return null;
  }
  let isMounted = false;
  let whole: Promise<void> | undefined;
  if (rest && !isWhole(tree)) {
    let finish!: () => void;
    whole = new Promise((resolve) => (finish = resolve));
    const reading = new Set<number>();
    const add = async (arrived: Map<number, ReadChunk>): Promise<void> => {
      await loadComponents(Array.from(arrived.values(), (chunk) => chunk.tree));
      for (const [id, chunk] of arrived) chunks.set(id, chunk);
      for (const waiting of awaited.values()) {
        const chunk = arrived.get(waiting.id);
        if (!chunk) continue;
        // Until the tree is on screen, another read of the page can need the content (mounted).
        if (isMounted) showFromTree(chunk.script);
        waiting.arrive();
      }
      if (isWhole(tree)) finish();
    };
    const read = (ended: boolean) => {
      const arrived = readPage(ended);
      for (const id of reading) arrived.delete(id);
      for (const id of arrived.keys()) reading.add(id);
      if (arrived.size === 0) return;
      // Its fallback stays, as it does for content that fails on the server.
      add(arrived).catch((error: unknown) => {
        console.error("[Farm.js] Streamed content could not show:", error);
      });
    };
    rest.follow((ended) => {
      read(false);
      if (ended && unfinished.size > 0) void farmContentShown().then(() => read(true));
    });
  }

  return {
    resolver,
    whole,
    mounted() {
      isMounted = true;
      for (const { script } of chunks.values()) showFromTree(script);
    },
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
  const { tree, json, values, resolver, follow, mounted } = prepared;
  // Validate the whole tree now, so a missing chunk or module falls back before hydration starts.
  const build = () => createTreePage(ReactRuntime, tree, json, resolver, undefined, values);
  build();

  function FarmServerTreePage(): React.ReactNode {
    const [, setVersion] = ReactRuntime.useState(0);
    ReactRuntime.useEffect(() => follow(() => setVersion((version) => version + 1)), []);
    ReactRuntime.useLayoutEffect(mounted, []);
    return build();
  }

  return ReactRuntime.createElement(
    FarmServerTreePage,
    options.key === undefined ? null : { key: options.key },
  );
}

/** The content of an island, which a hot update to one of its client modules renders again. */
function FarmServerTreeIsland({
  ReactRuntime,
  tree,
  resolver,
  follow,
}: { ReactRuntime: typeof React; tree: TreeValue } & LoadedServerTree): React.ReactNode {
  const [, setVersion] = ReactRuntime.useState(0);
  ReactRuntime.useEffect(() => follow(() => setVersion((version) => version + 1)), [follow]);
  return createTreeValue(ReactRuntime, tree, resolver) as React.ReactNode;
}

/**
 * @internal Rebuilds an island that `renderFarmServerTreeIsland` rendered, from the script with its
 * props. Reads its HTML parts and streamed content before it returns, from the page around `script`.
 */
export async function createFarmServerTreeIsland(
  ReactRuntime: typeof React,
  script: Element,
  { reference, exportName, scope }: { reference: string; exportName: string; scope: string },
  options: Pick<FarmServerTreeElementOptions, "load" | "ServerHtml">,
): Promise<React.ReactElement> {
  const tree: TreeValue = {
    $: "c",
    r: reference,
    e: exportName,
    p: JSON.parse(script.textContent ?? ""),
  };
  const root = script.getRootNode() as ParentNode & Node;
  const loaded = await loadServerTree(
    ReactRuntime,
    root,
    tree,
    options,
    scope,
    () => null,
    JSON.parse,
  );
  // A missing part throws here, before hydration starts.
  createTreeValue(ReactRuntime, tree, loaded.resolver);
  return ReactRuntime.createElement(FarmServerTreeIsland, { ReactRuntime, tree, ...loaded });
}

/** @internal A layout rebuilt from its server tree. */
export interface FarmServerTreeLayout {
  /** The layout around these outlets, as the server rendered it. */
  render(outlets: Record<string, React.ReactNode>): React.ReactNode;
  /** Stops following hot updates. */
  dispose(): void;
  /** Resolves once all of its content is there. Without it, the content already is. */
  whole?: Promise<void>;
  /** Runs once the layout is on screen, before effects change its contexts. */
  mounted(): void;
}

/**
 * @internal Rebuilds a layout that `renderFarmServerTreeLayout` rendered, from its server HTML or a
 * navigation's. Null when `source` has no tree for `scope`.
 */
export async function createFarmServerTreeLayout(
  ReactRuntime: typeof React,
  source: ParentNode | string,
  scope: string,
  options: Pick<FarmServerTreeElementOptions, "load" | "ServerHtml" | "rest"> & {
    /** Runs after a hot update to one of the layout's client modules: render the route again. */
    onUpdate?(): void;
  },
): Promise<FarmServerTreeLayout | null> {
  let outlets: Record<string, React.ReactNode> = {};
  const outlet = (name: string) => outlets[name];
  const prepared = await prepareServerTree(ReactRuntime, source, options, scope, outlet);
  if (!prepared) return null;
  const { tree, json, values, resolver, follow, whole, mounted } = prepared;
  const script = createTreeScript(ReactRuntime, FARM_SERVER_TREE_SCRIPT_TYPE, scope, json, values);
  const render = (next: Record<string, React.ReactNode>): React.ReactNode => {
    outlets = next;
    return createTreeLayout(ReactRuntime, tree, script, resolver, next);
  };
  // As in createFarmServerTreeElement.
  render({});
  return { render, dispose: follow(() => options.onUpdate?.()), whole, mounted };
}
