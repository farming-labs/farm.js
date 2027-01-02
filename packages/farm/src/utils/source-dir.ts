import path from "path";

// Source scanners such as hydration planning receive only the project root.
// Config resolution records each project's `srcDir` and layers so Farm's `@/`
// and `#layers/<name>/` aliases follow them everywhere, the way the bundler
// aliases do. The registries live on globalThis because the CLI resolves config
// through core's CommonJS build and then imports the ESM build pipeline.
const FARM_PROJECT_SOURCE_DIRS = Symbol.for("farm.projectSourceDirs");
const FARM_PROJECT_LAYER_ALIASES = Symbol.for("farm.projectLayerAliases");

function getProjectSourceDirs(): Map<string, string> {
  const globalState = globalThis as typeof globalThis & {
    [FARM_PROJECT_SOURCE_DIRS]?: Map<string, string>;
  };
  return (globalState[FARM_PROJECT_SOURCE_DIRS] ??= new Map());
}

function getProjectLayerAliases(): Map<string, Readonly<Record<string, string>>> {
  const globalState = globalThis as typeof globalThis & {
    [FARM_PROJECT_LAYER_ALIASES]?: Map<string, Readonly<Record<string, string>>>;
  };
  return (globalState[FARM_PROJECT_LAYER_ALIASES] ??= new Map());
}

/** @internal Record the resolved `srcDir` and the aliases of the layers for a project root. */
export function setFarmProjectSourceDir(
  root: string,
  srcDir: string,
  layerAliases: Readonly<Record<string, string>> = {},
): void {
  getProjectSourceDirs().set(path.resolve(root), srcDir);
  getProjectLayerAliases().set(path.resolve(root), layerAliases);
}

/** @internal The source directory behind each `#layers/<name>` alias of a project root. */
export function getFarmProjectLayerAliases(root: string): Readonly<Record<string, string>> {
  return getProjectLayerAliases().get(path.resolve(root)) ?? {};
}

/** @internal The `srcDir` resolved for a project root, defaulting to `src`. */
export function getFarmProjectSourceDir(root: string): string {
  return getProjectSourceDirs().get(path.resolve(root)) ?? "src";
}
