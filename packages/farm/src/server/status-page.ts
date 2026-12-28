// An error or not-found page in the place of an app page: the same page and layout boundaries,
// and props that tell the browser which file rendered it. The development server (ServerRenderer)
// and the production entry (nitro/universal-build.ts) both use this module, so the browser
// hydrates either as it hydrates a page.

import { createFarmDocsLayoutTree, resolveFarmDocsLayoutIslandStrategy } from "./docs-layout-tree";

type FarmStatusTreeOptions = Parameters<typeof createFarmDocsLayoutTree>[1];

/** What the browser needs of a status page's hydration plan. */
export interface FarmStatusPagePlan {
  /** Names the page's module: `not-found`, or `error:` and the boundary's pattern. */
  key: string;
  shouldHydrate?: boolean;
  islandStrategy?: string | null;
  /** Client components of the page are islands of their own. */
  islands?: boolean;
  /** Islands mode: below a hydrating layout, the page renders as a serialized tree. */
  serverTree?: boolean;
}

/** The entry of a status page's props the client reads its route from (`__farmStatus`). */
export interface FarmStatusRoute {
  key: string;
  /** The page's own module hydrates. */
  page: boolean;
  islands: boolean;
  strategy: string;
  layouts: string[];
}

/** Everything in a status page that runs in the browser, or null when all of it is server HTML. */
export function createFarmStatusRoute(
  plan: FarmStatusPagePlan,
  layouts: FarmStatusTreeOptions["layouts"],
): FarmStatusRoute | null {
  const layoutHydrates = layouts.some((layout) => layout.shouldHydrate === true);
  const islands = plan.islands === true || layouts.some((layout) => layout.islands === true);
  if (!plan.shouldHydrate && !layoutHydrates && !islands) return null;
  return {
    key: plan.key,
    page: plan.shouldHydrate === true,
    islands,
    strategy: layoutHydrates
      ? resolveFarmDocsLayoutIslandStrategy([
          ...layouts,
          { pattern: "", shouldHydrate: plan.shouldHydrate, islandStrategy: plan.islandStrategy },
        ])
      : (plan.islandStrategy ?? "load"),
    layouts: layouts.map((layout) => layout.pattern),
  };
}

/** Renders the page's element as the renderer renders an app page (FarmStatusTreeRuntime). */
export interface FarmStatusTreeRuntime {
  createElement(type: any, props?: any, ...children: any[]): unknown;
  /** One client graph: its client components join the root instead of becoming islands. */
  wrapClientGraph(element: unknown): unknown;
  /** The integration providers inside a page or island root, for a renderer that renders them there. */
  wrapIslandProviders(element: unknown): unknown | Promise<unknown>;
  /** A server page below a hydrating layout: its client components stay islands. */
  isolateServerPage(element: unknown): unknown | Promise<unknown>;
  /** The same page as a serialized tree (islands mode). */
  renderServerTree(element: unknown): unknown | Promise<unknown>;
  markPage?: (boundary: unknown) => unknown;
  markLayout?: (element: unknown) => unknown;
}

/** The status page inside its layouts, as an app page's route renders. */
export async function createFarmStatusTree(
  runtime: FarmStatusTreeRuntime,
  options: Pick<
    FarmStatusTreeOptions,
    "layouts" | "params" | "renderServerTreeLayout" | "layoutKey"
  > & {
    element: unknown;
    plan: FarmStatusPagePlan;
    route: FarmStatusRoute;
  },
): Promise<unknown> {
  const { plan, route, ...tree } = options;
  const layoutHydrates = options.layouts.some((layout) => layout.shouldHydrate === true);
  let page = options.element;
  if (route.page && !layoutHydrates) {
    page = runtime.wrapClientGraph(await runtime.wrapIslandProviders(page));
  } else if (layoutHydrates && !route.page) {
    page = plan.serverTree
      ? await runtime.renderServerTree(page)
      : await runtime.isolateServerPage(page);
  }
  let element = await createFarmDocsLayoutTree(runtime, {
    ...tree,
    page: {
      element: page,
      hydrates: route.page,
      islandStrategy: route.strategy,
      mark: runtime.markPage,
    },
  });
  if (layoutHydrates) element = runtime.wrapClientGraph(element);
  else if (route.page && runtime.markLayout) element = runtime.markLayout(element);
  return element;
}

/** An error as the browser gets it: `error.tsx` renders with it again when it hydrates. */
export interface FarmStatusError {
  message: string;
  name?: string;
  stack?: string;
  digest?: string;
  /** The page threw a string, not an error. */
  thrown?: true;
}

const HIDDEN_ERROR_MESSAGE = "Internal Server Error";

function decodeRenderedText(html: string): string {
  return html
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&amp;/g, "&");
}

/**
 * The error for the page's props. Production sends the message only when `html` shows it already,
 * which the error page decided; otherwise it can hold a secret, so a general one takes its place.
 * `html: null` (development) sends all of it.
 */
export function serializeFarmStatusError(error: unknown, html: string | null): FarmStatusError {
  const isError = error instanceof Error;
  const message = isError ? error.message : typeof error === "string" ? error : "";
  const text = html === null ? null : decodeRenderedText(html);
  const shows = (value: string) => text === null || (value !== "" && text.includes(value));
  const digest = (error as { digest?: unknown } | null | undefined)?.digest;
  return {
    message: shows(message) ? message : HIDDEN_ERROR_MESSAGE,
    ...(isError && error.name !== "Error" && shows(error.name) ? { name: error.name } : {}),
    ...(isError && text === null && error.stack ? { stack: error.stack } : {}),
    ...(typeof digest === "string" ? { digest } : {}),
    ...(typeof error === "string" ? { thrown: true as const } : {}),
  };
}
