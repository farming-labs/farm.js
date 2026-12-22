import * as fs from "node:fs";
import * as path from "node:path";
import type { Plugin } from "vite";
import { FONT_CSS_PREFIX } from "../font-vite";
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

/** A stylesheet file, matched on the path before any query: a component's style block (a `.vue` or
 * `.svelte` file with a `lang.css` query) comes with the component's own JavaScript. */
const STYLE_EXTENSIONS = /\.(css|scss|sass|less|styl|stylus)$/;

/** The stylesheet link the shell already emits by default; its own `@import`s
 * resolve inside that response, so neither it nor its query variants repeat here. */
const ALREADY_LINKED = "/src/app/globals.css";

/**
 * Stylesheet URLs from the module graph that the document should link,
 * deduped and sorted for a deterministic head. With `cssModules`, a CSS module
 * (`.module.css`) is linked as `?direct`, which Vite answers with the compiled
 * stylesheet, hashed classes included: a server-only page or server component
 * that imports one has no client module to bring it. A client module's copy and
 * the link are the same rules, and Vite updates both on an edit.
 */
export function collectDevStylesheetUrls(
  modules: Iterable<DevStyleModule>,
  alreadyLinked: string = ALREADY_LINKED,
  options: { cssModules?: boolean } = {},
): string[] {
  const seen = new Set<string>();
  for (const mod of modules) {
    const rawFile = mod.id ?? mod.file;
    if (!rawFile) continue;
    const queryIndex = rawFile.indexOf("?");
    const file = queryIndex === -1 ? rawFile : rawFile.slice(0, queryIndex);
    if (!STYLE_EXTENSIONS.test(file)) continue;
    const cssModule = file.includes(".module.");
    if (cssModule && !options.cssModules) continue;
    const url = mod.url;
    if (!url || !url.startsWith("/")) continue;
    const urlQueryIndex = url.indexOf("?");
    const bare = urlQueryIndex === -1 ? url : url.slice(0, urlQueryIndex);
    if (bare === alreadyLinked) continue;
    seen.add(cssModule ? `${bare}?direct` : bare);
  }
  if (seen.size === 0) return [];
  if (seen.size === 1) return [seen.values().next().value!];
  return [...seen].sort();
}

/** A stylesheet file Vite compiles. Requests with a query (`?inline`, `?raw`, `?url`, `?direct`,
 * a framework's style block) are left out: those return the CSS. */
const SERVER_STYLESHEET_FILE = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)$/;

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
