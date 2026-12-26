import { mergeAPIRoutes, type MergeAPIRoutesOptions, type MountedRoute } from "./merge-routes";
import { resolvePluginRoutes, type PluginRoutesFactory } from "./route";

export type { PluginAPIDispatch } from "./merge-routes";

/** The same registration step is used by dev discovery and the production bundle. */
export function mergePluginAPIRoutes(
  existing: readonly MountedRoute[],
  plugins: readonly { name: string; routes?: PluginRoutesFactory }[],
  expected?: readonly { path: string; methods: readonly string[] }[],
  options: MergeAPIRoutesOptions = {},
): Array<MountedRoute & { filePath: string }> {
  return mergeAPIRoutes(
    existing,
    (api) => resolvePluginRoutes(plugins, { api }),
    expected,
    options,
  );
}
