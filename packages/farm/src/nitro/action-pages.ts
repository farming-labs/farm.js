import fs from "node:fs/promises";
import path from "node:path";
import { toViteModuleId } from "../utils";

/**
 * Which prerendered pages can post a server action.
 *
 * The browser posts an action to the URL of the page it is on. Cloudflare Pages answers a page that
 * `_routes.json` excludes from its file, and a file refuses a POST (405), so such a page has to
 * reach the worker. The client build knows which modules can call an action, and a page's HTML names
 * the modules it loads.
 */
export interface FarmActionCallers {
  /** Any page can post an action, whatever its HTML names. */
  everyPage: boolean;
  /** Each is in the HTML (or the RSC payload) of a page that can post an action. */
  markers: string[];
}

/** Written next to the build output (not into the public client directory). */
const FARM_ACTION_CALLERS_FILE = "client-action-callers.json";

interface ModuleGraph {
  getModuleInfo(id: string): {
    importers: readonly string[];
    dynamicImporters: readonly string[];
    meta?: Record<string, unknown>;
  } | null;
}

/**
 * Follows the client build's imports up from its server action modules, to the modules the browser
 * loads for the pages that need them.
 *
 * `loaderOf` tells how an importer loads what it imports: `"page"` for the generated module that
 * loads a page's modules by name, `"entry"` for code that runs on every page, and undefined for any
 * other module, which the walk goes through. A walk that ends at a module nothing imports has met an
 * entry too.
 */
export function findFarmActionCallers(
  graph: ModuleGraph,
  actions: Iterable<string>,
  loaderOf: (importer: string, dynamic: boolean) => "page" | "entry" | undefined,
): { modules: Set<string>; everyPage: boolean } {
  const modules = new Set<string>();
  let everyPage = false;
  // A Set also visits what is added to it during the loop, once.
  const callers = new Set(actions);
  for (const id of callers) {
    const info = graph.getModuleInfo(id);
    if (!info) continue;
    if (info.importers.length + info.dynamicImporters.length === 0) everyPage = true;
    for (const [importers, dynamic] of [
      [info.importers, false],
      [info.dynamicImporters, true],
    ] as const) {
      for (const importer of importers) {
        const loader = loaderOf(importer, dynamic);
        if (loader === "page") modules.add(id);
        else if (loader === "entry") everyPage = true;
        else callers.add(importer);
      }
    }
  }
  return { modules, everyPage };
}

export async function writeFarmActionCallers(
  buildDir: string,
  callers: FarmActionCallers,
): Promise<void> {
  await fs.mkdir(buildDir, { recursive: true });
  await fs.writeFile(path.join(buildDir, FARM_ACTION_CALLERS_FILE), JSON.stringify(callers));
}

/** What the client build wrote, or null when there is none. */
export async function readFarmActionCallers(buildDir: string): Promise<FarmActionCallers | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(buildDir, FARM_ACTION_CALLERS_FILE), "utf8"));
  } catch {
    return null;
  }
}

/**
 * Tells whether a prerendered page can post an action, from the files the build wrote for it
 * (`filesOf`, relative to `publicDir`): its HTML, and its payload in the RSC pipeline.
 */
export function createFarmActionPageTest(options: {
  callers: FarmActionCallers | null;
  publicDir: string;
  filesOf: (page: string) => readonly string[];
}): (page: string) => Promise<boolean> {
  const { callers, publicDir, filesOf } = options;
  return async (page) => {
    if (!callers) return false;
    if (callers.everyPage) return true;
    if (callers.markers.length === 0) return false;
    for (const file of filesOf(page)) {
      const source = await fs.readFile(path.join(publicDir, file), "utf8");
      if (callers.markers.some((marker) => source.includes(marker))) return true;
    }
    return false;
  };
}

/** Marks a compiled `"use server"` module for the client build (`ModuleInfo.meta`). */
export const FARM_SERVER_ACTION_MODULE_META = { farmServerActions: true } as const;

/**
 * An action in the props of a page's client component (islx's `{"$":"a",...}`), or a form that
 * posts one without JavaScript (its `$F_REF_` field).
 */
const ISLX_ACTION_REFERENCES = ['"$":"a"', 'name="$F_REF_'];

/** Client build plugin that records what `createFarmActionPageTest` reads. */
export function createFarmActionCallersPlugin(options: {
  root: string;
  buildDir: string;
  /** Holds the generated entry, which imports the modules of pages, layouts and islands by name. */
  entryDir: string;
  /** A page can run modules that its HTML does not name. */
  unnamedModules: boolean;
}) {
  const isEntryModule = (id: string) => path.dirname(path.resolve(id)) === options.entryDir;
  return {
    name: "farm-action-callers",
    enforce: "post" as const,
    async generateBundle(
      this: ModuleGraph & { getModuleIds(): Iterable<string> },
      _output: unknown,
      bundle: Record<
        string,
        { type: string; facadeModuleId?: string | null; moduleIds?: string[] }
      >,
    ) {
      const actions = [...this.getModuleIds()].filter(
        (id) => this.getModuleInfo(id)?.meta?.farmServerActions === true,
      );
      const { modules, everyPage } = findFarmActionCallers(this, actions, (importer, dynamic) =>
        isEntryModule(importer) ? (dynamic ? "page" : "entry") : undefined,
      );
      const markers = [...ISLX_ACTION_REFERENCES];
      for (const id of modules) {
        // An island's HTML names its module, and a page that hydrates preloads its module's chunk.
        const file = id.split("?")[0]!;
        if (path.isAbsolute(file)) markers.push(`"${toViteModuleId(file, options.root)}"`);
        for (const [fileName, { facadeModuleId, moduleIds }] of Object.entries(bundle)) {
          if (facadeModuleId === id || moduleIds?.includes(id)) markers.push(fileName);
        }
      }
      await writeFarmActionCallers(options.buildDir, {
        everyPage: everyPage || (options.unnamedModules && modules.size > 0),
        markers,
      });
    },
  };
}
