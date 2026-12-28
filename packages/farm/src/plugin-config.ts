import { inspect } from "node:util";
import type { FarmPlugin } from "./plugin";

/**
 * One entry of the top-level `plugins` config. Like Vite's `PluginOption`, `false`, `null` and
 * `undefined` are skipped, so `condition && plugin()` works, and nested arrays are flattened.
 */
export type FarmUserPluginOption =
  | FarmPlugin<any, any, any, any, unknown, false>
  | false
  | null
  | undefined
  | readonly FarmUserPluginOption[];

/** Keys only Vite or Rollup plugins use. Farm.js never calls them on a Farm.js plugin. */
const VITE_ONLY_KEYS = [
  "resolveId",
  "load",
  "transform",
  "transformIndexHtml",
  "configureServer",
  "configurePreviewServer",
  "handleHotUpdate",
  "hotUpdate",
  "generateBundle",
  "renderChunk",
  "writeBundle",
  "closeBundle",
  "apply",
];

/** Keys only Farm.js plugins use, including the deprecated Farm.js-only hooks. */
const FARM_ONLY_KEYS = [
  "configure",
  "setup",
  "runtime",
  "router",
  "render",
  "build",
  "dev",
  "client",
  "routes",
  "schema",
  "database",
  "dependsOn",
  "migrations",
  "init",
  "ready",
  "devServerCreated",
  "routeDiscovered",
  "routesGenerated",
  "middlewareDiscovered",
  "apiRouteDiscovered",
  "beforeRouteMatch",
  "afterRouteMatch",
  "beforeRender",
  "afterRender",
  "beforeApiHandler",
  "afterApiHandler",
  "onError",
  "hmrUpdate",
  "beforeBundle",
  "afterBundle",
  "beforeNitroBuild",
  "afterNitroBuild",
  "shutdown",
  "beforeRequest",
  "afterResponse",
  "transformHTML",
  "transformPage",
];

/**
 * Whether `plugin` declares `key`, read from its property descriptors so getters never run. A data
 * property set to `undefined` (such as `transformPage: options.transformPage`) is not a declaration.
 */
function declaresHook(plugin: object, key: string): boolean {
  for (let target: object | null = plugin; target; target = Object.getPrototypeOf(target)) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (descriptor) return "get" in descriptor || descriptor.value !== undefined;
  }
  return false;
}

function isVitePlugin(plugin: object): boolean {
  return (
    VITE_ONLY_KEYS.some((key) => key in plugin) && !FARM_ONLY_KEYS.some((key) => key in plugin)
  );
}

/**
 * Check the top-level `plugins` config. Falsy entries are dropped and nested arrays flattened.
 * Vite plugins are dropped with a warning that points to `vite.plugins`, since Farm.js would
 * otherwise skip them or call their shared hooks (`config`, `configResolved`, ...) with Farm.js
 * arguments. Anything else that is not a named object throws.
 */
export function normalizeFarmUserPlugins(
  plugins: readonly FarmUserPluginOption[] | null | undefined,
  logger: { warn(message: string): void },
): FarmPlugin<any, any, any, any, unknown, false>[] {
  if (plugins == null) return [];
  if (!Array.isArray(plugins)) throw new TypeError("plugins must be an array");

  const result: FarmPlugin<any, any, any, any, unknown, false>[] = [];
  plugins.forEach((entry, index) => {
    const vitePlugins: string[] = [];
    const visit = (value: unknown, path: string) => {
      if (value === false || value === null || value === undefined) return;
      if (Array.isArray(value)) {
        value.forEach((item, itemIndex) => visit(item, `${path}[${itemIndex}]`));
        return;
      }
      if (typeof value !== "object" || typeof (value as { name?: unknown }).name !== "string") {
        throw new TypeError(`${path} is invalid: expected a plugin object with a name`);
      }
      const plugin = value as FarmPlugin<any, any, any, any, unknown, false>;
      if (!plugin.name.trim()) throw new TypeError(`${path} requires a name`);
      if (isVitePlugin(plugin)) {
        vitePlugins.push(plugin.name);
        return;
      }
      const { enforce } = plugin;
      if (enforce !== undefined && enforce !== "pre" && enforce !== "post") {
        const value =
          typeof enforce === "string"
            ? JSON.stringify(enforce)
            : inspect(enforce, { customInspect: false });
        logger.warn(
          `[Farm.js] ${path} (${JSON.stringify(plugin.name)}) enforce ${value} is not "pre" or "post"; it runs in normal order.`,
        );
      }
      if (declaresHook(plugin, "transformPage")) {
        logger.warn(
          `[Farm.js] ${path} (${JSON.stringify(plugin.name)}) declares the deprecated \`transformPage\` hook, which Farm.js does not call when rendering pages. Use \`render.before\` to read request metadata before a page renders, or \`render.html\` to transform the rendered HTML; neither replaces the page component.`,
        );
      }
      result.push(plugin);
    };
    visit(entry, `plugins[${index}]`);

    if (vitePlugins.length > 0) {
      const names = vitePlugins.map((name) => `"${name}"`).join(", ");
      const what = vitePlugins.length === 1 ? "is a Vite plugin" : "holds Vite plugins";
      logger.warn(
        `[Farm.js] plugins[${index}] (${names}) ${what}, which Farm.js plugins cannot run. It was skipped; move it to \`vite.plugins\` in farm.config.ts.`,
      );
    }
  });
  return result;
}
