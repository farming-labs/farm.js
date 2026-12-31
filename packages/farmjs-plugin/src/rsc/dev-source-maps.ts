import path from "node:path";
import type { Plugin, TransformResult } from "vite";

const REACT_FILE =
  /\/node_modules\/(?:react|react-dom|react-server-dom-webpack|@vitejs\/plugin-rsc\/dist\/vendor\/react-server-dom)\//;

/** Names code in stack traces, as a source map would. Whitespace ends the name in V8. */
function nameSource(code: string, name: string): string {
  return `${code}\n//# sourceURL=${name.replace(/\s/g, encodeURIComponent)}`;
}

/**
 * Replaces the source map of a pre-bundled file that holds only React with the file's name. The
 * bundle reads like React's own build, and Vite and Node.js both work through these maps, the
 * largest of an app, on every start. Other packages keep theirs, and so does React when Vite's
 * cache is not in `node_modules`, by which React and Farm.js know the frames to leave out of a
 * stack trace.
 */
export function dropReactSourceMap(result: TransformResult, file: string): void {
  const sources = result.map && "sources" in result.map ? result.map.sources : [];
  const directory = path.posix.dirname(file);
  if (
    sources.length > 0 &&
    file.includes("/node_modules/") &&
    sources.every((source) => source && REACT_FILE.test(path.posix.join(directory, source)))
  ) {
    result.code = nameSource(result.code, file);
    result.map = null;
  }
}

/**
 * Leaves out the source maps of the entries this plugin generates. No file holds their source, and
 * each transform of the largest module of an app added a map to combine.
 */
export function rscDevEntrySourceMaps(entries: readonly string[]): Plugin {
  return {
    name: "@farm.js/plugin/rsc:dev-entry-source-maps",
    apply: "serve",
    enforce: "post",
    transform: {
      order: "post",
      handler(code, id) {
        if (!entries.includes(id)) return;
        // Vite's way to say that code has no source map.
        return { code: nameSource(code, id.replace("\0", "")), map: { mappings: "" } };
      },
    },
  };
}
