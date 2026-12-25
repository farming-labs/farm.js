import { realpathSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import { exactIdPattern } from "../utils/hook-filters";

const MARKDOWN_PAGE_MODULE_PREFIX = "virtual:farm-markdown-pages/";

const MARKDOWN_COMPILER_ID = "\0virtual:farm-markdown-compiler";

/**
 * Whether the server can't compile a Markdown page itself: it runs the result with `new Function`,
 * which Cloudflare's runtime refuses.
 */
export function needsCompiledFarmMarkdownPages(preset: string): boolean {
  return preset.startsWith("cloudflare");
}

/**
 * How much Markdown one module holds. Loading a page loads the pages beside it, which costs little,
 * while a module of its own for each page made the build of a large site several times slower.
 */
const MARKDOWN_MODULE_SOURCE_LENGTH = 64 * 1024;

interface FarmMarkdownPageSource {
  body: string;
  filePath: string;
}

interface FarmMarkdownPageModules {
  /** The source of each module, by id: the pages it exports, by export name. */
  modules: ReadonlyMap<string, ReadonlyMap<string, FarmMarkdownPageSource>>;
  /** Where the compiled code of a page with this body is, or undefined for a page left out. */
  find(body: string): { id: string; exportName: string } | undefined;
}

/**
 * Puts pages into modules, in the order of their files, so that the pages of a section share one.
 * Pages with the same text share their code.
 */
export function groupFarmMarkdownPages(
  pages: readonly FarmMarkdownPageSource[],
): FarmMarkdownPageModules {
  const modules = new Map<string, Map<string, FarmMarkdownPageSource>>();
  const locations = new Map<string, { id: string; exportName: string }>();
  let current: Map<string, FarmMarkdownPageSource> | undefined;
  let id = "";
  let length = 0;
  const byFile = [...pages].sort((a, b) => (a.filePath < b.filePath ? -1 : 1));
  for (const page of byFile) {
    if (locations.has(page.body)) continue;
    if (!current || length + page.body.length > MARKDOWN_MODULE_SOURCE_LENGTH) {
      id = `${MARKDOWN_PAGE_MODULE_PREFIX}${modules.size}`;
      current = new Map();
      modules.set(id, current);
      length = 0;
    }
    const exportName = `page${current.size}`;
    current.set(exportName, page);
    length += page.body.length;
    locations.set(page.body, { id, exportName });
  }
  return { modules, find: (body) => locations.get(body) };
}

/**
 * Serves the modules of `groupFarmMarkdownPages`. Each export is the function that
 * `createFarmMarkdownRouteModule` would create from the page's code.
 */
export function farmMarkdownPageModulesPlugin(options: {
  pages: FarmMarkdownPageModules;
  /** Code the build compiled off the main thread; a page missing from it is compiled here. */
  precompiled: Promise<ReadonlyMap<string, string>> | undefined;
  /**
   * Called for a page that does not compile, which then fails when it renders, as it does on a
   * server that compiles it. Without it the page stops the build.
   */
  onCompileError?: (message: string) => void;
}): Plugin {
  const { modules } = options.pages;
  const compile = async (page: FarmMarkdownPageSource): Promise<string> => {
    const precompiled = (await options.precompiled)?.get(page.body);
    if (precompiled !== undefined) return precompiled;
    const { compileFarmMarkdownPage } = await import("../app-markdown-runtime");
    try {
      return await compileFarmMarkdownPage(page.body);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const message = `[Farm.js] ${page.filePath} does not compile: ${reason}`;
      if (!options.onCompileError) throw new Error(message);
      options.onCompileError(message);
      return `throw new Error(${JSON.stringify(message)});`;
    }
  };
  return {
    name: "farm-markdown-page-modules",
    resolveId: {
      filter: { id: exactIdPattern([...modules.keys()]) },
      handler(id) {
        return modules.has(id) ? `\0${id}` : null;
      },
    },
    load: {
      filter: { id: exactIdPattern([...modules.keys()].map((id) => `\0${id}`)) },
      async handler(id) {
        const pages = modules.get(id.slice(1));
        if (!pages) return null;
        const exports = await Promise.all(
          // The code reads its options from `arguments`, as the body of a function.
          Array.from(
            pages,
            async ([name, page]) =>
              `export async function ${name}() {\n${await compile(page)}\n}\n`,
          ),
        );
        return { code: exports.join(""), map: null };
      },
    },
  };
}

/**
 * Leaves the Markdown compiler, half a megabyte of JavaScript, out of a server that has the compiled
 * code of every page.
 */
export function farmOmitMarkdownCompilerPlugin(coreRoot: string): Plugin {
  const core = `${realpathSync(coreRoot).split(path.sep).join("/")}/`;
  return {
    name: "farm-omit-markdown-compiler",
    enforce: "pre",
    resolveId: {
      // The built package imports a chunk, whose name ends in a hash.
      filter: { id: /^\.\/app-markdown-compiler(?:-[A-Z0-9]+)?(?:\.[cm]?js)?$/ },
      handler(id, importer) {
        return importer?.split("\\").join("/").startsWith(core) ? MARKDOWN_COMPILER_ID : null;
      },
    },
    load: {
      filter: { id: exactIdPattern([MARKDOWN_COMPILER_ID]) },
      handler() {
        return `export async function compileMarkdownPageBody() {
  throw new Error("[Farm.js] This server has no Markdown compiler: the build compiled every page.");
}
`;
      },
    },
  };
}
