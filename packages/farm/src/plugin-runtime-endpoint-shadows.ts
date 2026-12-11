import path from "node:path";
import type { ResolvedFarmAPIConfig } from "./api/config";
import type { APIRouteManager } from "./api/route-manager";
import { parseDynamicSegment } from "./api/route-pattern";
import { isFarmAPIPathname } from "./api/runtime";
import { resolveFarmAPIServerBasePath } from "./api/server-path";
import { normalizeFarmBasePath } from "./base-path";
import type { FarmPlugin } from "./plugin";
import { normalizeFarmPluginRuntimeEndpointPath } from "./plugin-runtime-endpoint";
import { parseProgrammaticRouteModuleId } from "./routes-shared";
import type { RouteManager } from "./routing/route-manager";
import { logger, toPosixPath } from "./utils";

function matchStaticAppRoute(
  pathname: string,
  pages: RouteManager,
  api: APIRouteManager,
  apiBasePath: string,
) {
  const apiRoute = api.matchRoute(pathname)?.route;
  if (apiRoute) {
    if (apiRoute.path.split("/").some(parseDynamicSegment)) return;
    return { kind: "API route", files: api.getSourceFiles(apiRoute.path) };
  }
  if (isFarmAPIPathname(pathname, apiBasePath)) return;
  const page = pages.matchRoute(pathname).route;
  if (page && !page.route.segments.some((segment) => segment.isDynamic)) {
    return {
      kind: "page",
      files: [parseProgrammaticRouteModuleId(page.modulePath)?.filePath ?? page.modulePath],
    };
  }
}

export function warnOnRuntimeEndpointShadows(
  plugins: readonly FarmPlugin[],
  config: { root: string; basePath?: string; api: ResolvedFarmAPIConfig },
  pages: RouteManager,
  api: APIRouteManager,
  previous?: ReadonlySet<string>,
): Set<string> {
  const current = new Set<string>();
  const basePath = normalizeFarmBasePath(config.basePath);
  const apiBasePath = resolveFarmAPIServerBasePath(config.api);
  for (const plugin of plugins) {
    for (const endpoint of plugin.runtime?.endpoints ?? []) {
      // Endpoint paths are app-relative even when their first segment repeats the base.
      const pathname =
        basePath +
        normalizeFarmPluginRuntimeEndpointPath(
          endpoint.path,
          `Farm plugin "${plugin.name}" runtime endpoint`,
        );
      // Dispatch compares the configured string to URL.pathname, including its percent escapes.
      if (new URL(pathname, "http://farm.local").pathname !== pathname) continue;
      const route = matchStaticAppRoute(pathname, pages, api, apiBasePath);
      if (!route) continue;

      for (const source of route.files) {
        const file = toPosixPath(path.relative(config.root, source));
        const message = `Plugin "${plugin.name}" runtime endpoint ${pathname} shadows app ${route.kind} ${file}.`;
        current.add(message);
        if (!previous?.has(message)) logger.warn(message);
      }
    }
  }
  return current;
}
