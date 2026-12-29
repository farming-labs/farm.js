import * as fs from "node:fs";
import * as path from "node:path";
import type { Plugin } from "vite";
import { FONT_CSS_PREFIX } from "../font-vite";
import { isFarmDevStyleBlock } from "./dev-component-styles";
// Stylesheets the dev document must link beyond globals.css.
//
// The dev shell links `/src/app/globals.css` and nothing else, so CSS that
// enters through a JS import — `import "@fontsource-variable/geist"` in a
// layout, a component stylesheet, vendor CSS — never reaches the page: no
// error, just silently missing rules (farming-labs/farm.js#658). Vite's module
// graph knows every stylesheet the app touched; collecting it closes the gap.

/** The slice of Vite's ModuleNode this module reads, kept minimal for tests. */
export interface DevStyleModule {
  url?: string | null;
  id?: string | null;
  file?: string | null;
  /** What the module imports, in import order. */
  importedModules?: Iterable<DevStyleModule>;
  importers?: Iterable<DevStyleModule>;
}

/** A stylesheet the document links. */
export interface DevStylesheet {
  href: string;
  /** Its module id, by which Vite's client knows the link (`data-vite-dev-id`). */
  id: string;
}

/** The app's global stylesheet, `<srcDir>/app/globals.css`, which every page gets, imported or not. */
export function getFarmAppGlobalStylesheetFile(root: string, srcDir = "src"): string {
  return path.resolve(root, srcDir, "app", "globals.css");
}

/**
 * The URL of the app's `<srcDir>/app/globals.css`, or undefined when the app has
 * none. Dev links it only when it exists, as the production build imports it
 * only when it exists; an app without one gets no link rather than a 500.
 */
export function resolveDevGlobalStylesheetHref(root: string, srcDir = "src"): string | undefined {
  const file = getFarmAppGlobalStylesheetFile(root, srcDir);
  if (!fs.existsSync(file)) return undefined;
  return `/${path.relative(root, file).split(path.sep).join("/")}`;
}

/** The module id Vite gives the app's `globals.css`: its real path. */
export function resolveDevGlobalStylesheetId(root: string, srcDir = "src"): string | undefined {
  try {
    const file = fs.realpathSync.native(getFarmAppGlobalStylesheetFile(root, srcDir));
    return file.split(path.sep).join("/");
  } catch {
    return undefined;
  }
}

/** A stylesheet file, matched on the path before any query. */
const STYLE_EXTENSIONS = /\.(css|scss|sass|less|styl|stylus)$/;

/** Queries of a request for a stylesheet's text or address, which applies nothing: a module's
 * `?inline`, `?raw` and `?url` imports, and the `?direct` request of a `<link>`, the app's own too. */
const UNAPPLIED_STYLE_QUERY = /[?&](?:inline|raw|url|direct)(?:[&=]|$)/;

/** The stylesheet link the shell already emits by default; its own `@import`s
 * resolve inside that response, so neither it nor its query variants repeat here. */
const ALREADY_LINKED = "/src/app/globals.css";

/**
 * Whether `importer` has the stylesheet among its imports only to hear of edits to the file: the
 * stylesheet's own `?raw` module, or the list `@vitejs/plugin-rsc` makes of a module's stylesheets.
 */
function onlyWatches(importer: DevStyleModule, stylesheet: DevStyleModule): boolean {
  return (
    (importer.file != null && importer.file === stylesheet.file) ||
    importer.id?.startsWith("\0virtual:vite-rsc/css?") === true
  );
}

interface CollectDevStylesheetsOptions {
  cssModules?: boolean;
  /**
   * The files of the app's layouts, root first, then its pages: the order in which a production
   * build puts their stylesheets. A stylesheet they reach comes in import order.
   */
  routeFiles?: Iterable<string>;
}

/**
 * Stylesheets from the module graph that the document should link, deduped, in
 * the order of `routeFiles` and then by URL, for a deterministic head. With
 * `cssModules`, a CSS module (`.module.css`) is linked as `?direct`, which Vite
 * answers with the compiled stylesheet, hashed classes included: a server-only
 * page or server component that imports one has no client module to bring it.
 */
export function collectDevStylesheets(
  modules: Iterable<DevStyleModule>,
  alreadyLinked: string = ALREADY_LINKED,
  options: CollectDevStylesheetsOptions = {},
): DevStylesheet[] {
  const readStylesheet = (mod: DevStyleModule): DevStylesheet | null => {
    const rawFile = mod.id ?? mod.file;
    if (!rawFile) return null;
    const queryIndex = rawFile.indexOf("?");
    const file = queryIndex === -1 ? rawFile : rawFile.slice(0, queryIndex);
    const block = isFarmDevStyleBlock(rawFile);
    if (!block && !STYLE_EXTENSIONS.test(file)) return null;
    if (queryIndex !== -1 && UNAPPLIED_STYLE_QUERY.test(rawFile)) return null;
    const importers = [...(mod.importers ?? [])];
    if (block) {
      // A block an edit removed from its component is still in the graph, without an importer.
      return mod.url?.startsWith("/") && importers.length > 0
        ? { href: mod.url, id: rawFile }
        : null;
    }
    if (importers.length > 0 && importers.every((importer) => onlyWatches(importer, mod))) {
      return null;
    }
    const cssModule = file.includes(".module.");
    if (cssModule && !options.cssModules) return null;
    const url = mod.url;
    if (!url || !url.startsWith("/")) return null;
    const urlQueryIndex = url.indexOf("?");
    const bare = urlQueryIndex === -1 ? url : url.slice(0, urlQueryIndex);
    if (bare === alreadyLinked) return null;
    return { href: cssModule ? `${bare}?direct` : bare, id: file };
  };

  const found = new Map<string, DevStylesheet>();
  const routeFiles = new Map<string, DevStyleModule[]>();
  for (const file of options.routeFiles ?? []) routeFiles.set(file, []);
  for (const mod of modules) {
    if (mod.file) routeFiles.get(mod.file)?.push(mod);
    const stylesheet = readStylesheet(mod);
    if (stylesheet && !found.has(stylesheet.href)) found.set(stylesheet.href, stylesheet);
  }
  if (found.size <= 1) return [...found.values()];

  const ordered = new Map<string, DevStylesheet>();
  const visited = new Set<DevStyleModule>();
  const visit = (mod: DevStyleModule) => {
    if (visited.has(mod)) return;
    visited.add(mod);
    const href = readStylesheet(mod)?.href;
    const stylesheet = href === undefined ? undefined : found.get(href);
    if (stylesheet) ordered.set(stylesheet.href, stylesheet);
    for (const imported of mod.importedModules ?? []) visit(imported);
  };
  for (const routeModules of routeFiles.values()) routeModules.forEach(visit);
  for (const href of [...found.keys()].sort()) ordered.set(href, found.get(href)!);
  return [...ordered.values()];
}

/** The URLs of {@link collectDevStylesheets}. */
export function collectDevStylesheetUrls(
  modules: Iterable<DevStyleModule>,
  alreadyLinked: string = ALREADY_LINKED,
  options: CollectDevStylesheetsOptions = {},
): string[] {
  return collectDevStylesheets(modules, alreadyLinked, options).map(({ href }) => href);
}

/** A stylesheet file Vite compiles. Requests with a query (`?inline`, `?raw`, `?url`, `?direct`,
 * a framework's style block) are left out: those return the CSS. */
const SERVER_STYLESHEET_FILE = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)$/;

/** Whether `file` is a stylesheet Vite compiles, a CSS module included. */
export function isFarmStylesheetFile(file: string): boolean {
  return SERVER_STYLESHEET_FILE.test(file);
}

/**
 * In development Vite keeps no CSS from a plain stylesheet in the server environment: the module
 * is `export {}`, and the document links the stylesheet for the browser. Loading it empty there
 * skips PostCSS and Tailwind for output nothing reads, which on a docs app was about 200 ms of
 * Tailwind before the first page. CSS modules still compile for their class names, and the module
 * keeps its id and URL, so the document still links a stylesheet imported from JS. The stylesheets
 * font calls import load empty too: the document links `/@farm/fonts.css` for those fonts.
 */
export function farmDevServerStylesheetsPlugin(): Plugin {
  return {
    name: "farm:dev-server-stylesheets",
    apply: "serve",
    enforce: "pre",
    applyToEnvironment: (environment) => environment.config.consumer === "server",
    load: {
      filter: { id: SERVER_STYLESHEET_FILE },
      handler(id) {
        // Other plugins' virtual stylesheets keep their own load.
        if (id.startsWith("\0") && !id.startsWith(FONT_CSS_PREFIX)) return null;
        if (/\.module\.[^./]+$/.test(id)) return null;
        return "";
      },
    },
  };
}
