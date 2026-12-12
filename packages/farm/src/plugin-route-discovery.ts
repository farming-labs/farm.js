import type { APIRouteManager } from "./api/route-manager";
import type { PluginManager, RouteDiscoveredPayload } from "./plugin";
import type { RouteManager } from "./routing/route-manager";

export async function emitPageRouteDiscovery(plugins: PluginManager, routeManager: RouteManager) {
  const discovered = plugins.hasHook("routeDiscovered");
  const generated = plugins.hasHook("routesGenerated");
  if (!discovered && !generated) return;

  const routes: RouteDiscoveredPayload[] = [];
  for (const [pattern, entry] of routeManager.getRoutes()) {
    routes.push({ kind: "page", pattern, modulePath: entry.modulePath });
  }
  for (const [pattern, entry] of routeManager.getLayouts()) {
    routes.push({ kind: "layout", pattern, modulePath: entry.modulePath });
  }

  if (discovered) {
    for (const route of routes) {
      await plugins.runHookParallel("routeDiscovered", route);
    }
  }
  if (generated) {
    await plugins.runHookParallel("routesGenerated", {
      routes,
      pageCount: routes.filter((route) => route.kind === "page").length,
      layoutCount: routes.filter((route) => route.kind === "layout").length,
    });
  }
}

export async function emitAPIRouteDiscovery(
  plugins: PluginManager,
  apiRouteManager: APIRouteManager,
) {
  if (!plugins.hasHook("apiRouteDiscovered")) return;
  for (const { path, filePath, methods } of apiRouteManager.getRoutes().values()) {
    await plugins.runHookParallel("apiRouteDiscovered", { path, filePath, methods: [...methods] });
  }
}
