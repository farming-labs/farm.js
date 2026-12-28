import { routeBoundaryCoversDirectory } from "../routing/route-groups";
import { collectFarmServerStylesheets } from "../utils/client-component";

export interface FarmStyledRouteModule {
  modulePath: string;
  /** The route directory, groups included: `/blog`, `/(auth)/login`. */
  directory: string;
  /** Whether the client loads the module, and its stylesheets with it. */
  hydrates: boolean;
}

/**
 * The stylesheets the client entry imports, in cascade order: a layout's before those of the
 * layouts and pages inside it.
 *
 * The browser never loads a server-only layout or page, so the entry imports its stylesheets. A
 * layout that hydrates brings its own, but the browser gets those after the entry's: the root
 * layout's would override the ones of every server-only page. So the entry also imports those of a
 * hydrating layout with server-only styles inside it, ahead of them.
 */
export function collectFarmEntryStylesheets(
  layouts: readonly FarmStyledRouteModule[],
  pages: readonly FarmStyledRouteModule[],
  root: string,
  options: { reactServer: boolean },
): string[] {
  const depth = (layout: FarmStyledRouteModule) =>
    layout.directory.split("/").filter(Boolean).length;
  // By name, `blog/layout.tsx` comes before `layout.tsx`.
  const modules = [...[...layouts].sort((a, b) => depth(a) - depth(b)), ...pages];
  const hydratingModules = new Set<string>();
  const imported = modules.filter((module, index) => {
    if (!module.hydrates) return true;
    if (!layouts.includes(module)) return false;
    const inside = modules
      .slice(index + 1)
      .filter(
        (other) =>
          !other.hydrates && routeBoundaryCoversDirectory(module.directory, other.directory),
      )
      .map((other) => other.modulePath);
    if (collectFarmServerStylesheets(inside, root, options).length === 0) return false;
    hydratingModules.add(module.modulePath);
    return true;
  });
  return collectFarmServerStylesheets(
    imported.map((module) => module.modulePath),
    root,
    { ...options, hydratingModules },
  );
}
