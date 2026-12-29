import {
  createApp,
  createSSRApp,
  defineComponent,
  h,
  shallowRef,
  type App,
  type ShallowRef,
} from "vue";
import VueCompat, {
  Fragment,
  Suspense,
  ErrorBoundary,
  createElement,
  isValidElement,
  markFunctionComponent,
  materializeVueElement,
} from "./runtime";
import { validateFarmVueAppSetup, type FarmVueAppSetup } from "./app-setup";

export { Fragment, Suspense, ErrorBoundary, createElement, isValidElement, markFunctionComponent };

let appSetup: FarmVueAppSetup | undefined;

/**
 * The route inside a `<Suspense>`. Vue's server renderer waits for a component whose setup awaits,
 * such as a page with `await` in `<script setup>`. The browser needs a boundary for that: without
 * one, Vue never renders the component, so a hydrated page stayed the server's markup.
 */
function renderFarmVueRoute(element: unknown) {
  const route = materializeVueElement(element);
  return h(Suspense, null, {
    // The boundary shows one root node.
    default: () => (Array.isArray(route) ? h(Fragment, null, route) : route),
  });
}

/** Install the app's `app` setup module; Farm calls this before hydrating. */
export function configureApp(setup: unknown): void {
  appSetup = validateFarmVueAppSetup(setup);
}

export interface FarmVueRoot {
  render(element: unknown): void;
  unmount(): void;
}

function createManagedRoot(
  container: Element,
  initialElement?: unknown,
  hydration = false,
): FarmVueRoot {
  let app: App<Element> | undefined;
  let current: ShallowRef<unknown> | undefined;

  const mount = (element: unknown, hydrate: boolean) => {
    current = shallowRef(element);
    const Root = defineComponent({
      name: "FarmVueClientRoot",
      setup: () => () => renderFarmVueRoute(current!.value),
    });
    app = hydrate ? createSSRApp(Root) : createApp(Root);
    appSetup?.(app, { ssr: false });
    app.mount(container);
  };

  if (arguments.length >= 2) mount(initialElement, hydration);

  return {
    render(element) {
      if (current) {
        current.value = element;
      } else {
        mount(element, false);
      }
    },
    unmount() {
      app?.unmount();
      app = undefined;
      current = undefined;
      container.replaceChildren();
    },
  };
}

export function createRoot(container: Element): FarmVueRoot {
  return createManagedRoot(container);
}

export function hydrateRoot(container: Element, element: unknown): FarmVueRoot {
  return createManagedRoot(container, element, true);
}

export default VueCompat;
