import fs from "node:fs/promises";
import path from "node:path";
import { toViteModuleId } from "../utils";

/**
 * The client modules a page needs before it can hydrate, listed in its document as
 * `<link rel="modulepreload">` so the browser fetches them alongside the entry.
 *
 * Without them the browser finds the entry's static imports only after the entry
 * has downloaded and parsed, and the page's own modules (a hydrating page, the
 * client components of its islands or server tree) only after the entry has run:
 * a round trip each. Vite writes the first list into an SPA's index.html.
 *
 * The links are low priority: on a page that imports many chunks they otherwise
 * compete with the stylesheet and fonts the first paint waits on.
 */
export interface FarmClientModulePreloadManifest {
  /** Client chunk file names, referenced by index below. */
  files: string[];
  /** The entry's static imports, directly or through another chunk. Every page loads them. */
  entry: number[];
  /**
   * The files in `entry` that the entry runs before any code of its own, which load at the entry
   * script's priority, not low. Under Rolldown's strict execution order, which copying small chunks
   * into their readers turns on, Rolldown's runtime is a chunk of its own that the entry imports.
   * When the entry's code is too large to copy, the entry chunk is also a stub that runs the chunk
   * holding the entry module.
   */
  entryCode?: number[];
  /**
   * The chunks of the modules the entry imports by itself to navigate (islands mode's router and
   * route table), and their static imports outside `entry`. Islands mode's boot fetches them with
   * the entry when a link starts it.
   */
  router: number[];
  /**
   * The chunks of the renderer modules the entry imports when it first renders or hydrates
   * (islands mode's React DOM and islx, RFC 0010), and their static imports outside `entry`.
   * Islands mode's boot fetches them with the entry unless a link that streams its page started it.
   */
  renderer?: number[];
  /**
   * The chunks of the module that renders a page or layout root, which islands mode's entry imports
   * when one hydrates or a navigation renders one (RFC 0013), and their static imports outside
   * `entry`.
   */
  root?: number[];
  /**
   * The chunks of islands mode's action client, which handles a server action call's result, and
   * their static imports outside `entry` and `renderer`. The entry imports it on the first call
   * (RFC 0013); a document whose markup holds an action reference loads it with its other modules.
   */
  actions?: number[];
  /**
   * The chunks of islands mode's server trees, which rebuild a page or layout root in the browser,
   * and their static imports outside `entry` and `renderer`. The islands runtime imports them with
   * the first one (RFC 0013); a document whose markup holds a server tree loads them with its other
   * modules.
   */
  serverTrees?: number[];
  /**
   * Each dynamically imported module's chunk and that chunk's static imports outside
   * `entry`, by the module id the client loads it with (`/src/app/page.tsx`).
   */
  modules: Record<string, number[]>;
  /**
   * When the build splits CSS by chunk, the stylesheets (indexes into `files`) of each module's
   * chunk and its static imports outside `entry`, by the same keys as `modules`. A document whose
   * page or markup loads the module links them, so its HTML is styled before any script runs. The
   * entry's own CSS is in `farm-client.css` (createFarmClientEntryStylesheetPlugin).
   */
  styles?: Record<string, number[]>;
}

/** Replaced in the server bundle once the client build has written the manifest. */
export const FARM_CLIENT_MODULE_PRELOADS_PLACEHOLDER = "__farm_client_module_preloads__";

export const FARM_CLIENT_MODULE_PRELOADS_FILE = "client-module-preloads.json";

/** The module id of the runtime Rolldown puts in a chunk of its own under strict execution order. */
const ROLLDOWN_RUNTIME_MODULE = "\0rolldown/runtime.js";

interface ClientBundleChunk {
  type: "chunk";
  fileName: string;
  name?: string;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  facadeModuleId?: string | null;
  moduleIds?: string[];
  imports?: string[];
  dynamicImports?: string[];
  viteMetadata?: { importedCss?: Set<string> };
}

// A runtime module can have its own dynamic entry or land in a shared chunk. Prefer the
// entry even if the shared chunk comes first. Only retain matches for the requested modules.
function findRuntimeChunks(chunks: ClientBundleChunk[], groups: (string[] | undefined)[]) {
  const pending = new Set(groups.flatMap((ids) => ids ?? []).map((id) => path.resolve(id)));
  const found = new Map<string, ClientBundleChunk>();
  const match = (id: string, chunk: ClientBundleChunk) => {
    const key = path.resolve(id.split("?")[0]!);
    if (pending.delete(key)) found.set(key, chunk);
  };
  if (!pending.size) return found;
  for (const chunk of chunks) {
    if (!chunk.isDynamicEntry || !chunk.facadeModuleId) continue;
    match(chunk.facadeModuleId, chunk);
    if (!pending.size) return found;
  }
  for (const chunk of chunks) {
    if (chunk.isEntry) continue;
    for (const id of chunk.moduleIds ?? []) {
      match(id, chunk);
      if (!pending.size) return found;
    }
  }
  return found;
}

/**
 * Collect the manifest from a finished client bundle. Returns null when the bundle
 * has no such entry.
 */
export function collectFarmClientModulePreloads(
  bundle: Record<string, { type: string }>,
  options: {
    root: string;
    entryName: string;
    routerModules?: string[];
    rootModules?: string[];
    rendererModules?: string[];
    actionModules?: string[];
    serverTreeModules?: string[];
    /** Whether a module is imported dynamically, from the bundler's module info. */
    isDynamicallyImported?: (moduleId: string) => boolean;
  },
): FarmClientModulePreloadManifest | null {
  const chunks = Object.values(bundle).filter(
    (output): output is ClientBundleChunk => output.type === "chunk",
  );
  const entry = chunks.find((chunk) => chunk.isEntry && chunk.name === options.entryName);
  if (!entry) return null;
  const byFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));

  const files: string[] = [];
  const indexOf = new Map<string, number>();
  const index = (fileName: string) => {
    let value = indexOf.get(fileName);
    if (value === undefined) {
      value = files.push(fileName) - 1;
      indexOf.set(fileName, value);
    }
    return value;
  };
  // Static imports in import order, skipping what `loaded` already holds.
  const staticImports = (
    chunk: ClientBundleChunk,
    loaded: Set<string>,
    into: string[],
    styles?: Set<string>,
  ) => {
    for (const fileName of chunk.imports ?? []) {
      if (loaded.has(fileName)) continue;
      const imported = byFile.get(fileName);
      if (!imported) continue;
      loaded.add(fileName);
      into.push(fileName);
      staticImports(imported, loaded, into, styles);
    }
    // Vite's split CSS follows execution order. A chunk's imports run before it.
    if (styles && chunk.viteMetadata?.importedCss) {
      for (const style of chunk.viteMetadata.importedCss) styles.add(style);
    }
    return into;
  };

  const entryFiles = staticImports(entry, new Set([entry.fileName]), []);
  const entryLoaded = new Set([entry.fileName, ...entryFiles]);
  const entryModule = entry.facadeModuleId;
  const stubEntry = entry.moduleIds?.length === 0 && Boolean(entryModule);
  const entryCodeFiles = entryFiles.filter((fileName) => {
    const ids = byFile.get(fileName)?.moduleIds;
    if (!ids) return false;
    if (ids.length === 1 && ids[0] === ROLLDOWN_RUNTIME_MODULE) return true;
    return stubEntry && ids.some((id) => id === entryModule || id === ROLLDOWN_RUNTIME_MODULE);
  });
  const modules: Record<string, number[]> = {};
  const moduleStyles: Record<string, number[]> = {};
  const addModule = (id: string, chunk: ClientBundleChunk) => {
    const moduleId = id.split("?")[0]!;
    if (!path.isAbsolute(moduleId)) return;
    const key = toViteModuleId(moduleId, options.root);
    if (modules[key]) return;
    const loaded = new Set(entryLoaded);
    loaded.add(chunk.fileName);
    const styles = new Set<string>();
    modules[key] = staticImports(chunk, loaded, [chunk.fileName], styles).map(index);
    if (styles.size > 0) moduleStyles[key] = Array.from(styles, index);
  };
  for (const chunk of chunks) {
    if (!chunk.isDynamicEntry || !chunk.facadeModuleId || entryLoaded.has(chunk.fileName)) {
      continue;
    }
    addModule(chunk.facadeModuleId, chunk);
  }
  // Under strict execution order, a module imported dynamically and also statically lands in a
  // common chunk without a facade, which the client imports dynamically and then initializes.
  if (options.isDynamicallyImported) {
    const dynamicTargets = new Set(chunks.flatMap((chunk) => chunk.dynamicImports ?? []));
    for (const chunk of chunks) {
      if (chunk.facadeModuleId || !dynamicTargets.has(chunk.fileName)) continue;
      if (entryLoaded.has(chunk.fileName)) continue;
      for (const id of chunk.moduleIds ?? []) {
        if (options.isDynamicallyImported(id)) addModule(id, chunk);
      }
    }
  }

  const runtimeChunks = findRuntimeChunks(chunks, [
    options.rendererModules,
    options.rootModules,
    options.actionModules,
    options.serverTreeModules,
    options.routerModules,
  ]);
  // The chunks of these dynamically imported modules, and their static imports outside `entry` and
  // what `before` holds.
  const dynamicFiles = (moduleIds: string[] | undefined, before: string[] = []) => {
    const into: string[] = [];
    const loaded = new Set([...entryLoaded, ...before]);
    for (const moduleId of moduleIds ?? []) {
      const chunk = runtimeChunks.get(path.resolve(moduleId));
      if (!chunk || loaded.has(chunk.fileName)) continue;
      loaded.add(chunk.fileName);
      into.push(chunk.fileName);
      staticImports(chunk, loaded, into);
    }
    return into;
  };
  const rendererFiles = dynamicFiles(options.rendererModules);
  const rootFiles = dynamicFiles(options.rootModules);
  // A call needs a hydrated island, so the renderer has loaded before it.
  const actionFiles = dynamicFiles(options.actionModules, rendererFiles);
  // A server tree rebuilds inside a root the renderer renders.
  const serverTreeFiles = dynamicFiles(options.serverTreeModules, rendererFiles);

  return {
    files,
    entry: entryFiles.map(index),
    ...(entryCodeFiles.length > 0 ? { entryCode: entryCodeFiles.map(index) } : {}),
    router: dynamicFiles(options.routerModules).map(index),
    ...(rendererFiles.length > 0 ? { renderer: rendererFiles.map(index) } : {}),
    ...(rootFiles.length > 0 ? { root: rootFiles.map(index) } : {}),
    ...(actionFiles.length > 0 ? { actions: actionFiles.map(index) } : {}),
    ...(serverTreeFiles.length > 0 ? { serverTrees: serverTreeFiles.map(index) } : {}),
    modules,
    ...(Object.keys(moduleStyles).length > 0 ? { styles: moduleStyles } : {}),
  };
}

/**
 * Client build plugin that writes the manifest next to the build output (not into
 * the public client directory). It always writes, so a rebuild replaces an earlier
 * manifest.
 *
 * It runs after Vite's CSS plugin, whose `generateBundle` deletes the chunks that hold
 * only stylesheets (their CSS moves to the stylesheets of the chunks that import them) and drops
 * them from every chunk's `imports`. Read before that, the manifest listed those chunks, and documents
 * preloaded files the build never wrote.
 */
export function createFarmClientModulePreloadPlugin(options: {
  root: string;
  buildDir: string;
  entryName: string;
  routerModules?: string[];
  rootModules?: string[];
  /** Specifiers the entry imports its renderer with, resolved from `rendererImporter`. */
  rendererImports?: string[];
  /** Specifiers of islands mode's action client, resolved from `rendererImporter`. */
  actionImports?: string[];
  /** Specifiers of islands mode's server trees, resolved from `rendererImporter`. */
  serverTreeImports?: string[];
  rendererImporter?: string;
}) {
  return {
    name: "farm-client-module-preloads",
    enforce: "post" as const,
    async generateBundle(
      this: {
        resolve(source: string, importer?: string): Promise<{ id: string } | null>;
        getModuleInfo(id: string): { dynamicImporters: readonly string[] } | null;
      },
      _output: unknown,
      bundle: Record<string, { type: string }>,
    ) {
      // Resolved as the build resolved them, so they name the same files as the chunks' modules.
      const resolve = async (specifiers: string[] | undefined) => {
        const ids: string[] = [];
        for (const specifier of specifiers ?? []) {
          const resolved = await this.resolve(specifier, options.rendererImporter);
          if (resolved) ids.push(resolved.id);
        }
        return ids;
      };
      const rendererModules = await resolve(options.rendererImports);
      const actionModules = await resolve(options.actionImports);
      const serverTreeModules = await resolve(options.serverTreeImports);
      await fs.mkdir(options.buildDir, { recursive: true });
      await fs.writeFile(
        path.join(options.buildDir, FARM_CLIENT_MODULE_PRELOADS_FILE),
        JSON.stringify(
          collectFarmClientModulePreloads(bundle, {
            ...options,
            rendererModules,
            actionModules,
            serverTreeModules,
            isDynamicallyImported: (id) =>
              (this.getModuleInfo(id)?.dynamicImporters.length ?? 0) > 0,
          }),
        ),
      );
    },
  };
}

/** Read the manifest a client build wrote, or null when there is none. */
export async function readFarmClientModulePreloads(
  buildDir: string,
): Promise<FarmClientModulePreloadManifest | null> {
  try {
    return JSON.parse(
      await fs.readFile(path.join(buildDir, FARM_CLIENT_MODULE_PRELOADS_FILE), "utf8"),
    ) as FarmClientModulePreloadManifest | null;
  } catch {
    return null;
  }
}

/**
 * The manifest as the contents of a JavaScript string literal of any quote style,
 * for the server bundle's placeholder.
 */
export function encodeFarmClientModulePreloads(
  manifest: FarmClientModulePreloadManifest | null,
): string {
  return encodeFarmBuildJSONPlaceholder(manifest);
}

/**
 * A value as JSON in the contents of a JavaScript string literal of any quote style, for a
 * server bundle placeholder that the server reads with `JSON.parse`.
 */
export function encodeFarmBuildJSONPlaceholder(value: unknown): string {
  return JSON.stringify(JSON.stringify(value))
    .slice(1, -1)
    .replace(/'/g, "\\u0027")
    .replace(/`/g, "\\u0060")
    .replace(/\$/g, "\\u0024")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
