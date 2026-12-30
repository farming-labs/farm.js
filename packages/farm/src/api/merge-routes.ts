import { toNativeWebRequest } from "../web-request";
import type {
  PluginLocalAPI,
  PluginLocalAPIEndpoint,
  PluginRoutes,
  PluginRoutesFactory,
  RouteMethod,
} from "./route";
import { invokeAPIRouteEndpoint } from "./runtime";
import { registerAPIRouteShape } from "./route-shape";

export interface MountedRoute {
  path: string;
  methods: string[];
  endpoints: Record<string, any>;
  filePath?: string;
  pluginMethods?: string[];
}

export interface MergeAPIRoutesOptions {
  bodySizeLimit?: number;
  /**
   * Sends a plugin's `api.get(...).invoke()` call through the app's request pipeline, so the
   * endpoint's middleware, integration guards and route rules run for its own path as they do
   * for a direct request. Without it the endpoint is called directly.
   */
  dispatch?: PluginAPIDispatch;
}

/** Adds the routes plugins declare to the app's own, and rejects any that conflict. */
export function mergeAPIRoutes(
  existing: readonly MountedRoute[],
  resolvePluginRoutes: (api: PluginLocalAPI) => PluginRoutes,
  expected?: readonly { path: string; methods: readonly string[] }[],
  options: MergeAPIRoutesOptions = {},
): Array<MountedRoute & { filePath: string }> {
  const routes = new Map<string, MountedRoute & { filePath: string }>();
  const shapes = new Map();
  for (const route of existing) {
    registerAPIRouteShape(shapes, route.path, route.filePath || route.path, "app");
    routes.set(route.path, {
      ...route,
      filePath: route.filePath || "",
      methods: [...route.methods],
      endpoints: { ...route.endpoints },
    });
  }
  const api = createPluginLocalAPI(existing, options.bodySizeLimit, options.dispatch);
  for (const definition of resolvePluginRoutes(api)) {
    registerAPIRouteShape(shapes, definition.path, `plugin:${definition.path}`, "app");
    let route = routes.get(definition.path);
    if (route?.methods.includes(definition.method)) {
      throw new Error(
        `Duplicate API route for ${definition.method} ${definition.path}. Plugin routes cannot override app or other plugin endpoints.`,
      );
    }
    if (!route) {
      route = { path: definition.path, filePath: "", methods: [], endpoints: {} };
      routes.set(definition.path, route);
    }
    route.methods.push(definition.method);
    route.pluginMethods = [...(route.pluginMethods ?? []), definition.method];
    route.endpoints[definition.method] = definition.endpoint;
  }
  const result = [...routes.values()];
  if (expected) {
    const signature = (entries: readonly { path: string; methods: readonly string[] }[]) =>
      entries
        .map(({ path, methods }) => `${path}:${[...methods].sort().join(",")}`)
        .sort()
        .join("\n");
    const actualSignature = signature(result);
    const expectedSignature = signature(expected);
    if (actualSignature !== expectedSignature) {
      throw new Error(
        "Plugin API routes changed between build and runtime. Route paths and methods must be stable across environments; rebuild the app.\n" +
          `Expected:\n${expectedSignature || "(none)"}\nReceived:\n${actualSignature || "(none)"}`,
      );
    }
  }
  return result;
}

const DISPATCH_DROPPED_HEADERS = [
  "accept-encoding",
  "connection",
  "content-length",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

/** Runs a request for an app endpoint through the app's own request pipeline. */
export type PluginAPIDispatch = (request: Request) => Response | Promise<Response>;

function createPluginLocalAPI(
  routes: readonly MountedRoute[],
  bodySizeLimit?: number,
  dispatch?: PluginAPIDispatch,
): PluginLocalAPI {
  const endpoints = new Map<string, PluginLocalAPIEndpoint>();
  for (const route of routes) {
    for (const method of route.methods) {
      const normalizedMethod = method.toUpperCase() as RouteMethod;
      const endpoint = route.endpoints[normalizedMethod];
      if (typeof endpoint !== "function") continue;
      const descriptor: PluginLocalAPIEndpoint = Object.freeze({
        path: route.path,
        method: normalizedMethod,
        input: Object.freeze({
          body: endpoint.__types?.body,
          query: endpoint.__types?.query,
          params: endpoint.__types?.params,
          headers: endpoint.__types?.headers,
        }),
        output: endpoint.__output,
        mcp:
          endpoint.__mcp === true
            ? true
            : endpoint.__mcp
              ? Object.freeze({ ...endpoint.__mcp })
              : undefined,
        async invoke(request: Request, params: Readonly<Record<string, string | string[]>> = {}) {
          if (!dispatch)
            return invokeAPIRouteEndpoint(endpoint, request, { ...params }, bodySizeLimit);
          // A fresh request: the outer one's hop-by-hop framing does not apply, and the caller
          // reads the body itself, so it must not arrive compressed.
          const headers = new Headers(request.headers);
          for (const name of DISPATCH_DROPPED_HEADERS) headers.delete(name);
          return dispatch(new Request(toNativeWebRequest(request), { headers }));
        },
      });
      endpoints.set(`${normalizedMethod} ${route.path}`, descriptor);
    }
  }
  const listedEndpoints = Object.freeze(Array.from(endpoints.values()));

  return Object.freeze({
    available: true,
    get(method: RouteMethod, path: string) {
      return endpoints.get(`${method.toUpperCase()} ${path}`);
    },
    list() {
      return listedEndpoints;
    },
  });
}

type MergePluginAPIRoutes = typeof import("./plugin-route-runtime").mergePluginAPIRoutes;

/**
 * `mergePluginAPIRoutes` for `farm dev` and `farm build`. The route factory plugins are given
 * loads better-call and all of zod, about 30 ms of a build, so only an app with a plugin that
 * declares routes loads it.
 */
export async function loadMergePluginAPIRoutes(
  plugins: readonly { routes?: PluginRoutesFactory }[],
): Promise<MergePluginAPIRoutes> {
  if (plugins.some((plugin) => plugin.routes)) {
    return (await import("./plugin-route-runtime")).mergePluginAPIRoutes;
  }
  return (existing, _plugins, expected, options) =>
    mergeAPIRoutes(existing, () => [], expected, options);
}
