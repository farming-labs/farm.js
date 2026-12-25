import { createHash } from "node:crypto";
import type { Plugin } from "vite";
import { exactIdPattern } from "../utils/hook-filters";

const MARKDOWN_PAGE_MODULE_PREFIX = "virtual:farm-markdown-page/";

/**
 * Whether the build puts each Markdown page's compiled code in the server bundle. A server
 * otherwise compiles a page when it first renders and runs the result with `new Function`, which
 * Cloudflare's runtime refuses.
 */
export function bundlesFarmMarkdownPages(preset: string): boolean {
  return preset.startsWith("cloudflare");
}

/** The module that exports the compiled code of a page with this body. */
export function getFarmMarkdownPageModuleId(body: string): string {
  return `${MARKDOWN_PAGE_MODULE_PREFIX}${createHash("sha256").update(body).digest("hex").slice(0, 16)}`;
}

/**
 * Serves the modules of `getFarmMarkdownPageModuleId`. Each exports the function that
 * `createFarmMarkdownRouteModule` would create from the page's code.
 */
export function farmMarkdownPageModulesPlugin(options: {
  pages: ReadonlyArray<{ body: string; filePath: string }>;
  /** Code the build compiled off the main thread; a page missing from it is compiled here. */
  precompiled: Promise<ReadonlyMap<string, string>> | undefined;
}): Plugin {
  const pages = new Map(
    options.pages.map((page) => [`\0${getFarmMarkdownPageModuleId(page.body)}`, page]),
  );
  return {
    name: "farm-markdown-page-modules",
    resolveId: {
      filter: { id: exactIdPattern([...pages.keys()].map((id) => id.slice(1))) },
      handler(id) {
        return pages.has(`\0${id}`) ? `\0${id}` : null;
      },
    },
    load: {
      filter: { id: exactIdPattern([...pages.keys()]) },
      async handler(id) {
        const page = pages.get(id);
        if (!page) return null;
        let code = (await options.precompiled)?.get(page.body);
        if (code === undefined) {
          const { compileFarmMarkdownPage } = await import("../app-markdown-runtime");
          try {
            code = await compileFarmMarkdownPage(page.body);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            throw new Error(`[Farm.js] ${page.filePath} does not compile: ${reason}`);
          }
        }
        // The code reads its options from `arguments`, as the body of a function.
        return { code: `export default async function () {\n${code}\n}\n`, map: null };
      },
    },
  };
}
