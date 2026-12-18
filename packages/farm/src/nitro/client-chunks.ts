import type { CodeSplittingOptions, OutputOptions } from "rolldown";
import { createFarmClientChunkGroup, type FarmClientChunkGroupOptions } from "./client-chunk-group";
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
  startup?: FarmClientChunkGroupOptions;
}

/**
 * Sets how the production client build splits chunks, unless the app splits them itself.
 *
 * It reads the output options the bundler runs with, after every plugin's `config` hook has merged
 * into them, so chunking a Vite plugin sets counts as the app's own: the bundler ignores
 * `manualChunks` beside `codeSplitting`. An app that sets `codeSplitting: true` gets the bundler's
 * automatic chunking. An explicit startup group can extend that split after the app's groups.
 */
export function createFarmClientChunksPlugin(options: FarmClientChunksOptions) {
  // Keep functions out of the app config so the whole-build cache can fingerprint it.
  const startup = options.startup && createFarmClientChunkGroup(options.startup);
  return {
    name: "farm-client-chunks",
    enforce: "post" as const,
    outputOptions: {
      order: "post" as const,
      handler(output: OutputOptions): OutputOptions | null {
        const custom = CHUNKING_OPTIONS.some((key) => output[key] !== undefined);
        if (custom && !startup) return null;
        const compatible = canInlineCommonChunks(output);
        if (
          startup &&
          (!compatible ||
            output.codeSplitting === false ||
            output.manualChunks !== undefined ||
            output.advancedChunks !== undefined ||
            output.inlineDynamicImports !== undefined)
        )
          return null;

        const islands =
          !custom && options.islandsReact ? createFarmIslandsReactOutput() : undefined;
        const inline = !custom && options.inlineCommonChunks && compatible;
        if (!inline && !islands && !startup) return null;
        const split = custom ? output.codeSplitting : islands?.codeSplitting;
        const codeSplitting: CodeSplittingOptions = typeof split === "object" ? { ...split } : {};
        if (inline) {
          codeSplitting.experimentalInlineCommonChunks = {
            maxSize: FARM_CLIENT_INLINE_CHUNK_BYTES,
            exclude: STYLE_MODULE,
          };
        }
        if (startup) {
          // A manual group would turn modules that already inline back into a request.
          const minModuleSize = codeSplitting.experimentalInlineCommonChunks?.maxSize ?? 0;
          if (minModuleSize <= (startup.maxModuleSize ?? Infinity)) {
            codeSplitting.groups = [...(codeSplitting.groups ?? []), { ...startup, minModuleSize }];
          }
        }
        return {
          ...output,
          codeSplitting,
          ...(islands ? { postBanner: output.postBanner ?? islands.postBanner } : {}),
        };
      },
    },
  };
}
