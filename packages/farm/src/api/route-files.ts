/** The extensions of the languages Polyroute compiles routes from. */
const POLYROUTE_EXTENSIONS = ["rs", "go", "py", "blood"] as const;

/** The experimental Rust, Go, Python, and Blood conventions are active only where Vite loaded Polyroute. */
export function hasPolyroutePlugin(plugins?: readonly { name: string }[]): boolean {
  return plugins?.some((plugin) => plugin.name === "polyroute") === true;
}

/**
 * Whether a build for `preset` asks Polyroute to import its core modules: Cloudflare, whose Nitro
 * presets load `.wasm?module` imports as Worker modules. Other edge runtimes still read files.
 */
export function importsPolyrouteCoreModules(preset: string): boolean {
  return preset.startsWith("cloudflare");
}

/**
 * Asks Polyroute to import each route's core modules (`.wasm?module`) instead of reading them from
 * files beside the server bundle, for Cloudflare Workers, which can't read those files and refuse
 * to compile WebAssembly from bytes. Returns false when no loaded Polyroute release has
 * `api.setCoreModules`, so its routes still read files.
 */
export function usePolyrouteCoreModuleImports(
  plugins: readonly { name: string }[] | undefined,
  preset: string,
): boolean {
  const plugin = plugins?.find((entry) => entry.name === "polyroute") as
    | { api?: { setCoreModules?: unknown } }
    | undefined;
  const api = plugin?.api;
  if (typeof api?.setCoreModules !== "function") return false;
  try {
    (api.setCoreModules as (loading: "import") => void).call(api, "import");
  } catch (error) {
    // Polyroute names `experimental.coreModules`, which the app never set: Farm did.
    const rejection = new Error(
      `[Farm.js] For the ${preset} preset, Farm.js has Polyroute import each route's WebAssembly ` +
        'as a Worker module (`experimental.coreModules: "import"`), since a Worker can\'t read ' +
        "files. Polyroute's `experimental.workers` and `experimental.runtime: \"wasmtime\"` can't " +
        "run in a Worker, so remove them from polyroute() for Cloudflare builds. Polyroute " +
        `reported: ${error instanceof Error ? error.message : String(error)}`,
    );
    (rejection as Error & { cause?: unknown }).cause = error;
    throw rejection;
  }
  return true;
}

/**
 * The same check on `vite.plugins` as farm.config writes it, before Vite resolves
 * it: entries can be nested arrays, promises, or falsy.
 */
export async function hasPolyroutePluginOption(option: unknown): Promise<boolean> {
  const value = await option;
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (await hasPolyroutePluginOption(entry)) return true;
    }
    return false;
  }
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { name?: unknown }).name === "polyroute"
  );
}

/**
 * Route entries Polyroute compiles. A Go route's other files and `go.mod`, the
 * Python modules a `route.py` imports, and a Blood route's other files and
 * `package.blood` are not entries.
 */
export function isPolyrouteRouteFileName(fileName: string): boolean {
  return POLYROUTE_EXTENSIONS.some((extension) => fileName === `route.${extension}`);
}

/**
 * TypeScript's name for the declaration file of an arbitrary-extension module:
 * `route.d.rs.ts` declares what `route.rs` exports.
 */
export function getPolyrouteRouteDeclarationFileName(routeFileName: string): string {
  return routeFileName.replace(/^route\./, "route.d.") + ".ts";
}

export function isPolyrouteRouteDeclarationFileName(fileName: string): boolean {
  return POLYROUTE_EXTENSIONS.some((extension) => fileName === `route.d.${extension}.ts`);
}

export function isFarmAPIRouteFileName(fileName: string, polyroute = false): boolean {
  if (polyroute && isPolyrouteRouteFileName(fileName)) return true;
  return /^route\.(?:ts|tsx|js|jsx)$/.test(fileName);
}
