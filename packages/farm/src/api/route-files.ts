/** The experimental Rust, Go, and Python conventions are active only where Vite loaded Polyroute. */
export function hasPolyroutePlugin(plugins?: readonly { name: string }[]): boolean {
  return plugins?.some((plugin) => plugin.name === "polyroute") === true;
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
 * Route entries Polyroute compiles. A Go route's other files and `go.mod`, and
 * the Python modules a `route.py` imports, are not entries.
 */
export function isPolyrouteRouteFileName(fileName: string): boolean {
  return fileName === "route.rs" || fileName === "route.go" || fileName === "route.py";
}

/**
 * TypeScript's name for the declaration file of an arbitrary-extension module:
 * `route.d.rs.ts` declares what `route.rs` exports.
 */
export function getPolyrouteRouteDeclarationFileName(routeFileName: string): string {
  return routeFileName.replace(/^route\./, "route.d.") + ".ts";
}

export function isPolyrouteRouteDeclarationFileName(fileName: string): boolean {
  return (
    fileName === "route.d.rs.ts" || fileName === "route.d.go.ts" || fileName === "route.d.py.ts"
  );
}

export function isFarmAPIRouteFileName(fileName: string, polyroute = false): boolean {
  if (polyroute && isPolyrouteRouteFileName(fileName)) return true;
  return /^route\.(?:ts|tsx|js|jsx)$/.test(fileName);
}
