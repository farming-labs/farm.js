import { untrack } from "svelte";

const FARM_SVELTE_ELEMENT = Symbol.for("farm.svelte.element");
const FARM_SVELTE_FRAGMENT = Symbol.for("farm.svelte.fragment");
const FARM_SVELTE_SUSPENSE = Symbol.for("farm.svelte.suspense");
const FARM_SVELTE_ERROR_BOUNDARY = Symbol.for("farm.svelte.error-boundary");
const FARM_SVELTE_FUNCTION_COMPONENT = Symbol.for("farm.svelte.function-component");

export interface FarmSvelteElement {
  readonly [FARM_SVELTE_ELEMENT]: true;
  readonly type: unknown;
  readonly props: Record<string, unknown> | null;
  readonly children: readonly unknown[];
}

export const Fragment = FARM_SVELTE_FRAGMENT;
export const Suspense = FARM_SVELTE_SUSPENSE;
export const ErrorBoundary = FARM_SVELTE_ERROR_BOUNDARY;

export function createElement(
  type: unknown,
  props?: Record<string, unknown> | null,
  ...children: unknown[]
): FarmSvelteElement {
  return {
    [FARM_SVELTE_ELEMENT]: true,
    type,
    props: props || null,
    children,
  };
}

export function isFarmSvelteElement(value: unknown): value is FarmSvelteElement {
  return Boolean(
    value &&
    typeof value === "object" &&
    (value as Partial<FarmSvelteElement>)[FARM_SVELTE_ELEMENT] === true,
  );
}

export function isValidElement(value: unknown): boolean {
  return isFarmSvelteElement(value) || Array.isArray(value);
}

/**
 * Marks a plain function component: one that takes props and returns a Farm
 * element tree, rather than a component the Svelte compiler produced.
 *
 * Svelte 5 components are themselves functions, so the two shapes are
 * indistinguishable at runtime. Farm marks the components it wires up from
 * modules whose extension is not one the renderer declares (a .tsx provider
 * under the Svelte renderer, say), and compat-root calls those directly
 * instead of instantiating them as Svelte components.
 *
 * A frozen component stays unmarked and keeps the previous behavior rather
 * than failing the render.
 */
export function markFunctionComponent<T>(component: T): T {
  if (typeof component !== "function") return component;
  try {
    Object.defineProperty(component, FARM_SVELTE_FUNCTION_COMPONENT, {
      value: true,
      configurable: true,
    });
  } catch {
    // Non-configurable or frozen: fall through unmarked.
  }
  return component;
}

export function isFarmFunctionComponent(
  value: unknown,
): value is (props: Record<string, unknown>) => unknown {
  return (
    typeof value === "function" &&
    (value as { [FARM_SVELTE_FUNCTION_COMPONENT]?: boolean })[FARM_SVELTE_FUNCTION_COMPONENT] ===
      true
  );
}

/**
 * Props for a marked function component. These stay in the element's own
 * (React-shaped) form rather than going through normalizeFarmSvelteProps,
 * which translates props for a DOM element or a Svelte component; a function
 * component expects className/onClick/children as written.
 */
export function getFarmFunctionComponentProps(element: FarmSvelteElement): Record<string, unknown> {
  const props: Record<string, unknown> = { ...element.props };
  const children = getFarmSvelteChildren(element);
  if (children.length === 1) props.children = children[0];
  else if (children.length > 1) props.children = children;
  return props;
}

export function renderFarmFunctionComponent(
  component: (props: Record<string, unknown>) => unknown,
  element: FarmSvelteElement,
): unknown {
  const rendered = component(getFarmFunctionComponentProps(element));
  if (
    rendered !== null &&
    (typeof rendered === "object" || typeof rendered === "function") &&
    typeof (rendered as { then?: unknown }).then === "function"
  ) {
    throw new TypeError(
      "FARMJS Svelte renderer does not support async function components. Resolve async data before rendering the component.",
    );
  }
  return rendered;
}

export function getFarmSvelteChildren(element: FarmSvelteElement): unknown[] {
  if (element.children.length > 0) return [...element.children];
  const propChildren = element.props?.children;
  if (propChildren === undefined || propChildren === null) return [];
  return Array.isArray(propChildren) ? [...propChildren] : [propChildren];
}

/**
 * Raw HTML from a React-shaped `dangerouslySetInnerHTML`, for rendering as
 * element content via `{@html}`. Returns undefined when the element does not
 * set inner HTML, so the caller falls back to normal child rendering.
 */
export function getFarmSvelteInnerHtml(element: FarmSvelteElement): string | undefined {
  const raw = element.props?.dangerouslySetInnerHTML as { __html?: unknown } | undefined;
  if (!raw || typeof raw !== "object") return undefined;
  return raw.__html == null ? "" : String(raw.__html);
}

/**
 * What Svelte compiles a snippet to: a function that takes the node to insert before and getters in
 * the browser, and the renderer and values on the server.
 */
type FarmSvelteSnippet = (target: object, ...args: unknown[]) => void;

/** The names of the elements a component receives in props, such as the route slots of a layout. */
function getFarmSvelteSlotNames(element: FarmSvelteElement): string[] {
  const props = element.props ?? {};
  return Object.keys(props).filter(
    (name) => name !== "children" && isFarmSvelteElement(props[name]),
  );
}

/**
 * The elements a component receives in props, as snippets, which is how Svelte takes content: a layout
 * shows its `team` slot with `{@render team?.()}`. `readElement` returns the component's current
 * element. Each name keeps one snippet, so a new element updates what is on screen.
 */
export function createFarmSvelteSlotSnippets(
  renderNode: FarmSvelteSnippet,
  readElement: () => FarmSvelteElement,
): () => Record<string, FarmSvelteSnippet> {
  const snippets = new Map<string, FarmSvelteSnippet>();
  const createSnippet = (name: string): FarmSvelteSnippet => {
    const readSlot = () => readElement().props?.[name];
    return (target) => renderNode(target, "nodeType" in target ? readSlot : readSlot());
  };
  return () => {
    const slots: Record<string, FarmSvelteSnippet> = {};
    for (const name of getFarmSvelteSlotNames(readElement())) {
      if (!snippets.has(name)) snippets.set(name, createSnippet(name));
      slots[name] = snippets.get(name)!;
    }
    return slots;
  };
}

/** The element of a route slot, as the server and a layout that hydrates render it. */
export function isFarmSvelteRouteSlot(element: FarmSvelteElement): boolean {
  return typeof element.type === "string" && element.props?.["data-farm-route-slot"] != null;
}

/**
 * The snippet with a route slot's content. The server renders the slot's page. In the browser the
 * content is that page's HTML or the root of a client slot, so Svelte must not own or replace it:
 * it only goes into an element that Svelte creates, which is not in the document yet.
 */
export function getFarmSvelteRouteSlotContent(
  element: FarmSvelteElement,
  children: FarmSvelteSnippet,
): FarmSvelteSnippet {
  const html = getFarmSvelteInnerHtml(element);
  if (html === undefined) return children;
  return (target) => {
    const anchor = target as ChildNode;
    if (anchor.isConnected) return;
    const template = document.createElement("template");
    template.innerHTML = html;
    anchor.before(template.content);
  };
}

const routeSlotRefs = new WeakMap<object, (container: Element) => () => void>();

/**
 * Core's `ref` of a route slot as a Svelte attachment. Core expects it called as React does: with
 * the element once it is in the document, and with null when it leaves.
 */
export function getFarmSvelteRouteSlotRef(
  element: FarmSvelteElement,
): ((container: Element) => () => void) | undefined {
  const ref = element.props?.ref as ((container: Element | null) => void) | undefined;
  if (typeof ref !== "function") return undefined;
  // One attachment per ref: Svelte runs an attachment again when it gets another function.
  let attachment = routeSlotRefs.get(ref);
  if (!attachment) {
    attachment = (container) => {
      untrack(() => ref(container));
      return () => ref(null);
    };
    routeSlotRefs.set(ref, attachment);
  }
  return attachment;
}

// CSS properties whose numeric values are unitless in React's style objects.
const UNITLESS_STYLE_PROPERTIES = new Set([
  "animation-iteration-count",
  "aspect-ratio",
  "border-image-outset",
  "border-image-slice",
  "border-image-width",
  "column-count",
  "columns",
  "fill-opacity",
  "flex",
  "flex-grow",
  "flex-shrink",
  "flood-opacity",
  "font-weight",
  "grid-area",
  "grid-column",
  "grid-column-end",
  "grid-column-start",
  "grid-row",
  "grid-row-end",
  "grid-row-start",
  "line-clamp",
  "line-height",
  "opacity",
  "order",
  "orphans",
  "scale",
  "stop-opacity",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-miterlimit",
  "stroke-opacity",
  "stroke-width",
  "tab-size",
  "widows",
  "z-index",
  "zoom",
]);

export function farmStyleObjectToCss(style: Record<string, unknown>): string {
  return Object.entries(style)
    .filter(([, value]) => value !== null && value !== undefined && value !== false)
    .map(([name, value]) => {
      const property = name.startsWith("--")
        ? name
        : name
            .replace(/[A-Z]/g, (character) => `-${character.toLowerCase()}`)
            .replace(/^ms-/, "-ms-");
      // React appends px to non-zero numbers outside the unitless set.
      const cssValue =
        typeof value === "number" &&
        value !== 0 &&
        !property.startsWith("--") &&
        !UNITLESS_STYLE_PROPERTIES.has(property)
          ? `${value}px`
          : String(value);
      return `${property}: ${cssValue}`;
    })
    .join("; ");
}

// React event props whose DOM event name is not just the lowercased suffix.
const REACT_EVENT_ALIASES: Record<string, string> = {
  doubleclick: "dblclick",
};

export function normalizeFarmSvelteProps(element: FarmSvelteElement): Record<string, unknown> {
  const props = { ...element.props };
  delete props.children;
  delete props.suppressHydrationWarning;
  // createFarmSvelteSlotSnippets passes these.
  for (const name of getFarmSvelteSlotNames(element)) delete props[name];

  if ("className" in props && !("class" in props)) {
    props.class = props.className;
    delete props.className;
  }
  if ("htmlFor" in props && !("for" in props)) {
    props.for = props.htmlFor;
    delete props.htmlFor;
  }
  // dangerouslySetInnerHTML sets element *content*, not an attribute. Spreading
  // an `innerHTML` prop onto <svelte:element> would serialize it as a literal
  // (escaped) `innerhtml="..."` attribute, so it is stripped here and rendered
  // via `{@html}` in compat-root using getFarmSvelteInnerHtml().
  delete props.dangerouslySetInnerHTML;
  delete props.innerHTML;
  if (props.style && typeof props.style === "object" && !Array.isArray(props.style)) {
    props.style = farmStyleObjectToCss(props.style as Record<string, unknown>);
  }

  // React reconciliation metadata, never DOM attributes. Svelte would spread
  // them onto <svelte:element> as literal key="..."/ref="[object Object]".
  delete props.key;
  delete props.ref;
  // React seeds uncontrolled inputs by rendering defaultValue/defaultChecked as
  // value/checked; a dead `defaultvalue` attribute would leak otherwise.
  if ("defaultValue" in props && !("value" in props)) {
    props.value = props.defaultValue;
    delete props.defaultValue;
  }
  if ("defaultChecked" in props && !("checked" in props)) {
    props.checked = props.defaultChecked;
    delete props.defaultChecked;
  }

  for (const key of Object.keys(props)) {
    if (/^on[A-Z]/.test(key)) {
      const lowered = key.slice(2).toLowerCase();
      const svelteEventName = `on${REACT_EVENT_ALIASES[lowered] ?? lowered}`;
      if (!(svelteEventName in props)) props[svelteEventName] = props[key];
      delete props[key];
    }
  }

  return props;
}

const SvelteCompat = {
  Fragment,
  Suspense,
  ErrorBoundary,
  createElement,
  isValidElement,
  markFunctionComponent,
};

export default SvelteCompat;
