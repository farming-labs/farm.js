import path from "path";
import type { ViteDevServer } from "vite";

function contains(directory: string, target: string): boolean {
  const relative = path.relative(directory, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * Watches the `paths` that Vite's own watch of the app root does not reach. Vite starts walking
 * the root as it creates the server, so adding a directory inside it walks that directory a second
 * time, on the thread that is about to render the first page. A path inside another of `paths` is
 * left to that one's watch for the same reason.
 */
export function watchPathsOutsideRoot(
  server: ViteDevServer,
  root: string,
  paths: Iterable<string>,
): void {
  const { experimental, server: options } = server.config;
  // `depth` counts from each added path, so a watch above a directory may not reach into it.
  const recursive = options?.watch?.depth === undefined;
  // Bundled dev leaves the root unwatched.
  const rootIsWatched = recursive && !experimental?.bundledDev;
  const added = [...new Set(paths)].filter(
    (target, _index, all) =>
      !(rootIsWatched && contains(root, target)) &&
      !(recursive && all.some((other) => other !== target && contains(other, target))),
  );
  if (added.length > 0) server.watcher.add(added);
}
