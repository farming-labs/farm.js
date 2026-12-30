import type { CodeSplittingOptions, OutputOptions } from "rolldown";
import { createFarmRouteChunkGroup, type FarmIslandRoutes } from "./client-route-chunks";
import { createFarmIslandsReactOutput } from "./islands-react-chunk";

/**
 * Shared client code under this many bytes of transformed source is copied into each chunk that
 * reads it instead of becoming a file of its own (Rolldown's
 * `codeSplitting.experimentalInlineCommonChunks`).
 *
 * Automatic chunking makes one chunk for each set of pages that reach a module, so an app whose
 * pages share components in different combinations builds hundreds of chunks under 2 KB, and a page
 * loads dozens of them. Each one is a request, which a CDN that bills per request and a browser on
 * HTTP/1.1 both pay for. On the client-chunking benchmark's 337 pages, a 4 KB limit cut a page's
 * script requests from 62 to 12. A real docs app has larger shared chunks, and kept 122 script
 * requests on a page at 4 KB against 68 at 32 KB, for 5% more JavaScript. Past 32 KB nearly every
 * file left is a dynamically imported module, which is never copied.
 */
export const FARM_CLIENT_INLINE_CHUNK_BYTES = 32 * 1024;

/**
 * With route chunks, a shared chunk stays a file once its copies beyond the first would add this
 * many bytes of transformed source (Rolldown's \`maxDuplicatedSize\`): its size times the number of
 * extra copies.
 *
 * In islands mode, a chunk the islands share is copied into each island's chunk and route chunk
 * that reads it. A page that loads several of those loads each copy, and a reader browsing pages
 * downloads it again on each. On a 765-page islands docs app, 524 pages loaded more JavaScript with
 * route chunks than without them until this bound; with it, 755 load less (median 13 KB brotli),
 * and the first-load JavaScript of all its docs pages together went from 1,362 KB gzip to 1,080 KB.
 * At 64 KB, those docs pages together were 1,119 KB. On the client-chunking benchmark, a route
 * loads 26 files instead of 16 and 1.6% more JavaScript, and the client output halves.
 *
 * Without route chunks, the bound costs more than it saves: the benchmark's pages loaded 33 files
 * instead of 6 and 17% more JavaScript.
 */
export const FARM_CLIENT_INLINE_CHUNK_DUPLICATED_BYTES = 32 * 1024;

/**
 * Chunks holding styles stay files: Vite's CSS plugin emits a style module's CSS from every chunk
 * that lists it, and a copied chunk is listed by each chunk that reads it.
 */
const STYLE_MODULE = /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss|sss)(?:\?|$)/;

/** The output options with which an app decides how the client build splits chunks. */
const CHUNKING_OPTIONS = [
  "manualChunks",
  "advancedChunks",
  "codeSplitting",
  "inlineDynamicImports",
] as const;

/**
 * Whether the bundler can copy common chunks into their readers with these output options: it
 * needs ES modules, separate chunks, and strict execution order, which it turns on unless the app
 * turned it off.
 */
function canInlineCommonChunks(options: OutputOptions): boolean {
  const format = options.format ?? "es";
  return (
    (format === "es" || format === "esm" || format === "module") &&
    options.strictExecutionOrder !== false &&
    !options.preserveModules
  );
}

export interface FarmClientChunksOptions {
  /** Copy small common chunks into the chunks that read them (the web client). */
  inlineCommonChunks: boolean;
  /** Put React in one chunk ({@link createFarmIslandsReactOutput}): islands mode with React. */
  islandsReact: boolean;
  /**
   * Islands mode's web client: the routes each island renders on. Modules islands share go into
   * one chunk per set of routes that load them ({@link createFarmRouteChunkGroup}).
   */
  islandRoutes?: FarmIslandRoutes;
  /** Islands that hydrate when their page loads, which can share a file (`collectFarmEagerIslands`). */
  eagerIslands?: ReadonlySet<string>;
  /**
   * Islands without known routes that render only on some of these routes, such as a dynamic
   * route's page islands (`collectFarmPartialIslandRoutes`).
   */
  partialIslandRoutes?: FarmIslandRoutes;
  /**
   * Module ids of the stylesheets the client entry imports, when a layout the client loads later
   * imports some of them too. Shared with it, those would get chunks of their own, whose CSS comes
   * before the entry's. In one chunk, all of them keep the entry's order.
   */
  entryStylesheets?: ReadonlySet<string>;
  /** The app's root, which the merged chunks' names are independent of. */
  root?: string;
}

/**
 * Sets how the production client build splits chunks, unless the app splits them itself.
 *
 * It reads the output options the bundler runs with, after every plugin's `config` hook has merged
 * into them, so chunking a Vite plugin sets counts as the app's own: the bundler ignores
 * `manualChunks` beside `codeSplitting`. An app that sets `codeSplitting: true` gets the bundler's
 * automatic chunking.
 */
export function createFarmClientChunksPlugin(options: FarmClientChunksOptions) {
  // Modules the client imports dynamically, from the finished module graph.
  const dynamicallyImported = new Set<string>();
  return {
    name: "farm-client-chunks",
    enforce: "post" as const,
    buildStart() {
      dynamicallyImported.clear();
    },
    buildEnd(this: {
      getModuleIds(): Iterable<string>;
      getModuleInfo(id: string): { dynamicImporters: readonly string[] } | null;
    }) {
      for (const id of this.getModuleIds()) {
        if ((this.getModuleInfo(id)?.dynamicImporters.length ?? 0) > 0) dynamicallyImported.add(id);
      }
    },
    outputOptions: {
      order: "post" as const,
      handler(output: OutputOptions): OutputOptions | null {
        if (CHUNKING_OPTIONS.some((key) => output[key] !== undefined)) return null;
        const compatible = canInlineCommonChunks(output);
        const inline = options.inlineCommonChunks && compatible;
        const islands = options.islandsReact ? createFarmIslandsReactOutput() : undefined;
        // Captured modules leave their dependencies to other chunks, which needs strict execution
        // order: the same output requirements as copying.
        const routeGroup =
          options.islandRoutes && compatible
            ? createFarmRouteChunkGroup(
                options.islandRoutes,
                options.root ?? process.cwd(),
                options.eagerIslands,
                options.partialIslandRoutes,
              )
            : undefined;
        const { entryStylesheets } = options;
        if (!inline && !islands && !routeGroup && !entryStylesheets) return null;
        const groups = [
          ...(entryStylesheets
            ? [
                {
                  debugName: "entry-styles",
                  name: (id: string) => (entryStylesheets.has(id) ? "farm-client-styles" : null),
                },
              ]
            : []),
          ...((islands?.codeSplitting as CodeSplittingOptions | undefined)?.groups ?? []),
          ...(routeGroup ? [routeGroup] : []),
        ];
        const codeSplitting: CodeSplittingOptions = {
          ...(groups.length > 0 ? { groups } : {}),
          ...(inline
            ? {
                experimentalInlineCommonChunks: {
                  maxSize: FARM_CLIENT_INLINE_CHUNK_BYTES,
                  ...(routeGroup
                    ? { maxDuplicatedSize: FARM_CLIENT_INLINE_CHUNK_DUPLICATED_BYTES }
                    : {}),
                  // A module the client also imports dynamically (under strict execution order it
                  // has no facade chunk) keeps one chunk: a copy in a reader's chunk made that
                  // reader the chunk a document preloads for it, with all of the reader's imports.
                  exclude: [STYLE_MODULE, (id: string) => dynamicallyImported.has(id)],
                },
              }
            : {}),
        };
        return {
          ...output,
          ...(routeGroup ? { strictExecutionOrder: true } : {}),
          codeSplitting,
          ...(islands ? { postBanner: output.postBanner ?? islands.postBanner } : {}),
        };
      },
    },
  };
}
