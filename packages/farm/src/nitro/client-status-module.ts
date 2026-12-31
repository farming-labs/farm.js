import { toViteModuleId } from "../utils";
import { getFarmRendererCapabilities, isReactRenderer, type FarmRenderer } from "../renderer";
import type { IsolatedClientBoundaryReference } from "../utils/client-component";

/** An error or not-found page with something for the browser (server/status-page.ts). */
export interface FarmClientStatusPage {
  /** Names the page in its document (`__farmStatus`). */
  key: string;
  /** An error page's folder. */
  errorPattern?: string;
  modulePath?: string;
  pageShouldHydrate: boolean;
  isolatedBoundaries: IsolatedClientBoundaryReference[];
  serverTree: boolean;
}

/** The module next to a client entry without a renderer (generateFarmClientStatusModule). */
export const FARM_CLIENT_STATUS_MODULE = "farm-client-status";

/**
 * The islands runtime's `loadTree` option in a client whose entry doesn't hold that code: it loads
 * with the first island that got JSX. The import names the export, so the build keeps only that one.
 */
export const FARM_LAZY_SERVER_TREE_ISLAND = `() =>
    import("@farm.js/core/internal/server-tree").then(
      ({ createFarmServerTreeIsland }) => createFarmServerTreeIsland,
    )`;

const toImportPath = (targetPath: string) => targetPath.replace(/\\/g, "/");

export function generateFarmStatusPageLoaders(pages: readonly FarmClientStatusPage[]): string {
  return pages
    .filter((page) => page.pageShouldHydrate && page.modulePath)
    .map(
      (page) =>
        `  ${JSON.stringify(page.key)}: () => import(${JSON.stringify(toImportPath(page.modulePath!))}).then((module) => module.default),`,
    )
    .join("\n");
}

/**
 * What the client entry of an app whose pages are all server HTML runs on an error or not-found
 * page: the entry has no renderer, so this module brings it, on that page only. No layout of such
 * an app has anything for the browser, so the page's root and its islands are all there is.
 */
export function generateFarmClientStatusModule(options: {
  pages: readonly FarmClientStatusPage[];
  root: string;
  renderer: FarmRenderer;
  /** The renderer's client imports, which name `React`, `createRoot` and `hydrateRoot`. */
  rendererImports: string;
  islandsMode: boolean;
  /** Whether an island can get JSX or a promise, which cross as a server tree. */
  islandTrees: boolean;
}): string {
  const { renderer } = options;
  const boundaries = new Map(
    options.pages.flatMap((page) =>
      page.isolatedBoundaries.map((boundary) => [
        toViteModuleId(boundary.modulePath, options.root),
        toImportPath(boundary.modulePath),
      ]),
    ),
  );
  const capabilities = getFarmRendererCapabilities(renderer);
  const rendererIslands =
    !options.islandsMode && !isReactRenderer(renderer) && capabilities.islands === true;
  const islands = boundaries.size > 0;
  const wrapsGraph = islands && !rendererIslands;
  return `${options.rendererImports}
import { createFarmSearchParams, createFarmStatusPageProps${isReactRenderer(renderer) ? ", restorePagePosition" : ""}${islands ? ", scheduleFarmIslandHydration" : ""} } from "@farm.js/core/internal/client-runtime";
${
  !islands
    ? ""
    : rendererIslands
      ? `import { createFarmRendererIslandRuntime } from "@farm.js/core/internal/renderer-islands";`
      : `import { createFarmIsolatedHydrationRuntime, wrapFarmIsolatedClientGraph } from "@farm.js/core/internal/${options.islandsMode ? "islands-runtime" : "isolated-boundary"}";`
}

const pages = {
${generateFarmStatusPageLoaders(options.pages)}
};
${
  islands
    ? `
const boundaries = {
${[...boundaries]
  .map(
    ([reference, modulePath]) =>
      `  ${JSON.stringify(reference)}: () => import(${JSON.stringify(modulePath)}),`,
  )
  .join("\n")}
};
async function load(reference) {
  const loader = boundaries[reference];
  if (!loader) throw new Error("isolated client boundary loader was not found: " + reference);
  return loader();
}
const islands = ${
        rendererIslands
          ? "createFarmRendererIslandRuntime({ renderer: React, load, schedule: scheduleFarmIslandHydration })"
          : `createFarmIsolatedHydrationRuntime({
  ReactRuntime: React,
  hydrateRoot,
  load,
  schedule: scheduleFarmIslandHydration,
  wrap: (element) => element,${options.islandsMode || !options.islandTrees ? "" : `\n  loadTree: ${FARM_LAZY_SERVER_TREE_ISLAND},`}
})`
      };
`
    : ""
}
function hydratePage(container, element) {
  ${
    capabilities.hydrationFallback
      ? `try {
    return hydrateRoot(container, element);
  } catch (error) {
    // As on any page of a renderer with capabilities.hydrationFallback.
    console.error("[Farm.js] Hydration error; rendering the page on the client instead:", error);
    const root = createRoot(container);
    root.render(element);
    return root;
  }`
      : "return hydrateRoot(container, element);"
  }
}

/** Hydrates the document's error or not-found page. Resolves to what removes it again. */
export async function hydrateFarmStatusPage(runtime, props) {
  const status = props.__farmStatus;
  const container = document.getElementById("__farm_page__");
  const Page = status.page && pages[status.key] ? await pages[status.key]() : null;
  // A navigation can have replaced the page meanwhile.
  if (!container || !container.isConnected) return null;
  const session = await runtime.beginHydration({ container, mode: "hydrate" });
  let root = null;
  try {
    if (Page) {
      const page = React.createElement(Page, {
        ...createFarmStatusPageProps(props),
        searchParams: createFarmSearchParams(props.search || {}),
      });
      root = hydratePage(container, ${
        isReactRenderer(renderer)
          ? `restorePagePosition(React, container, ${wrapsGraph ? "wrapFarmIsolatedClientGraph(React, page)" : "page"})`
          : wrapsGraph
            ? "wrapFarmIsolatedClientGraph(React, page)"
            : "page"
      });
    }${islands ? "\n    if (status.islands) await islands.hydrate(document);" : ""}
    await runtime.completeHydration(session);
  } catch (error) {
    await runtime.failHydration(session, error);
    throw error;
  }
  return () => {${islands ? "\n    islands.dispose(container);" : ""}
    if (root) root.unmount();
  };
}
`;
}
