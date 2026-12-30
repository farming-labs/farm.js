import {
  Fragment as VueFragment,
  Suspense as VueSuspense,
  defineComponent,
  h,
  isVNode,
  onErrorCaptured,
  shallowRef,
  type Component,
  type PropType,
  type VNodeChild,
} from "vue";

const FARM_VUE_ELEMENT = Symbol.for("farm.vue.element");
const FARM_VUE_FUNCTION_COMPONENT = Symbol.for("farm.vue.function-component");

export interface FarmVueElement {
  readonly [FARM_VUE_ELEMENT]: true;
  readonly type: unknown;
  readonly props: Record<string, unknown> | null;
  readonly children: readonly unknown[];
}

export const Fragment = VueFragment;
export const Suspense = VueSuspense;

export const ErrorBoundary = defineComponent({
  name: "FarmVueErrorBoundary",
  props: {
    Fallback: {
      type: [Object, Function] as PropType<Component>,
      required: true,
    },
    fallbackProps: {
      type: Object as PropType<Record<string, unknown>>,
      default: () => ({}),
    },
  },
  setup(props, { slots }) {
    const error = shallowRef<unknown>();
    const reset = () => {
      error.value = undefined;
    };

    onErrorCaptured((captured) => {
      error.value = captured;
      return false;
    });

    return () =>
      error.value === undefined
        ? slots.default?.()
        : h(props.Fallback, {
            ...props.fallbackProps,
            error: error.value,
            reset,
          });
  },
});

export function createElement(
  type: unknown,
  props?: Record<string, unknown> | null,
  ...children: unknown[]
): FarmVueElement {
  return {
    [FARM_VUE_ELEMENT]: true,
    type,
    props: props || null,
    children,
  };
}

export function isFarmVueElement(value: unknown): value is FarmVueElement {
  return Boolean(
    value &&
    typeof value === "object" &&
    (value as Partial<FarmVueElement>)[FARM_VUE_ELEMENT] === true,
  );
}

/**
 * Marks a plain function component: one that takes React-shaped props and
 * returns a Farm element tree.
 *
 * A native Vue functional component is also a plain function, but Vue calls it
 * with `(props, { slots, attrs, emit })` and expects VNodes back. The two
 * shapes are indistinguishable at runtime, so Farm marks the components it
 * wires up from modules the renderer does not compile, and the compat layer
 * calls only those directly. Every other function goes through `h()`.
 *
 * A frozen component stays unmarked and renders as a Vue component.
 */
export function markFunctionComponent<T>(component: T): T {
  if (typeof component !== "function") return component;
  try {
    Object.defineProperty(component, FARM_VUE_FUNCTION_COMPONENT, {
      value: true,
      configurable: true,
    });
  } catch {
    // Non-configurable or frozen: fall through unmarked.
  }
  return component;
}

function isFarmFunctionComponent(
  value: unknown,
): value is (props: Record<string, unknown>) => unknown {
  return (
    typeof value === "function" &&
    (value as { [FARM_VUE_FUNCTION_COMPONENT]?: boolean })[FARM_VUE_FUNCTION_COMPONENT] === true
  );
}

export function isValidElement(value: unknown): boolean {
  return isFarmVueElement(value) || isVNode(value) || Boolean(value);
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

function farmStyleObjectToCss(style: Record<string, unknown>): string {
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

function normalizeProps(element: FarmVueElement): {
  props: Record<string, unknown>;
  children: unknown[];
} {
  const props = { ...element.props };
  const propChildren = props.children;
  delete props.children;

  if ("className" in props && !("class" in props)) {
    props.class = props.className;
    delete props.className;
  }
  if ("htmlFor" in props && !("for" in props)) {
    props.for = props.htmlFor;
    delete props.htmlFor;
  }
  if ("dangerouslySetInnerHTML" in props) {
    const html = props.dangerouslySetInnerHTML as { __html?: unknown } | undefined;
    props.innerHTML = html?.__html == null ? "" : String(html.__html);
    delete props.dangerouslySetInnerHTML;
  }
  // React-shaped style objects: camelCase keys, numeric px values. Serialize
  // to a CSS string so Vue renders them identically on server and client.
  if (props.style && typeof props.style === "object" && !Array.isArray(props.style)) {
    props.style = farmStyleObjectToCss(props.style as Record<string, unknown>);
  }
  // Vue's DOM event prop for dblclick is onDblclick.
  if ("onDoubleClick" in props && !("onDblclick" in props)) {
    props.onDblclick = props.onDoubleClick;
    delete props.onDoubleClick;
  }
  // React seeds uncontrolled inputs by rendering defaultValue/defaultChecked as
  // value/checked; Vue reserves key/ref itself but would emit a dead
  // `defaultvalue` attribute otherwise.
  if ("defaultValue" in props && !("value" in props)) {
    props.value = props.defaultValue;
    delete props.defaultValue;
  }
  if ("defaultChecked" in props && !("checked" in props)) {
    props.checked = props.defaultChecked;
    delete props.defaultChecked;
  }
  delete props.suppressHydrationWarning;

  const sourceChildren = element.children.length
    ? element.children
    : propChildren === undefined
      ? []
      : Array.isArray(propChildren)
        ? propChildren
        : [propChildren];

  return {
    props,
    children: sourceChildren.map(materializeVueElement),
  };
}

function withComponentChildren(props: Record<string, unknown>, children: unknown[]) {
  if (children.length === 0) return props;
  props.children = children.length === 1 ? children[0] : children;
  return props;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    ((typeof value === "object" && value !== null) || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function asVNodeChildren(children: unknown[]): VNodeChild {
  if (children.length === 0) return undefined;
  // React treats `false`, `true`, `null`, and `undefined` as children that do
  // not render. Vue coerces a scalar primitive child to a text node via
  // `String(child)`, so an unfiltered boolean would render the visible text
  // "false"/"true". Drop React-ignored values here so a sole boolean child
  // (the `cond && <X/>` idiom) never reaches `h()`.
  const filtered = children.filter(
    (child) => child !== null && child !== undefined && typeof child !== "boolean",
  );
  if (filtered.length === 0) return undefined;
  return filtered.length === 1 ? (filtered[0] as VNodeChild) : (filtered as VNodeChild[]);
}

export function materializeVueElement(value: unknown): VNodeChild {
  if (Array.isArray(value)) return value.map(materializeVueElement) as VNodeChild[];
  if (!isFarmVueElement(value)) return value as VNodeChild;

  const { props, children } = normalizeProps(value);

  if (value.type === VueFragment) {
    return h(VueFragment as any, null, asVNodeChildren(children) as any);
  }

  if (value.type === VueSuspense) {
    const fallback = materializeVueElement(props.fallback);
    delete props.fallback;
    return h(VueSuspense, props, {
      default: () => asVNodeChildren(children),
      fallback: () => fallback,
    });
  }

  if (typeof value.type === "string") {
    return h(value.type, props, asVNodeChildren(children) as any);
  }

  if ((typeof value.type !== "function" && typeof value.type !== "object") || !value.type) {
    throw new TypeError("FARMJS Vue renderer received an invalid component type.");
  }

  if (isFarmFunctionComponent(value.type)) {
    const rendered = value.type(withComponentChildren(props, children));
    if (isThenable(rendered)) {
      throw new TypeError(
        "FARMJS Vue renderer does not support async function components; use Vue Suspense or a synchronous component.",
      );
    }
    return materializeVueElement(rendered);
  }

  const slots: Record<string, () => VNodeChild> = {};
  if (children.length) slots.default = () => asVNodeChildren(children);
  // A layout's route slots are elements in props of their own names. Vue takes content as slots:
  // the layout shows one with `<slot name="team" />`.
  for (const [name, prop] of Object.entries(props)) {
    if (!isFarmVueElement(prop)) continue;
    delete props[name];
    slots[name] = () => materializeVueElement(prop);
  }
  return h(value.type as Component, props, slots);
}

const VueCompat = {
  Fragment,
  Suspense,
  ErrorBoundary,
  createElement,
  isValidElement,
  markFunctionComponent,
};

export default VueCompat;
