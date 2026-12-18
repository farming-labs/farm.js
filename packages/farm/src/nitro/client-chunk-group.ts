import { isAbsolute, normalize, resolve, sep } from "node:path";
import type { CodeSplittingGroup, ModuleInfo } from "rolldown";

const RENDERER =
  /[/\\]node_modules[/\\](?:react|react-dom|scheduler|preact|vue|solid-js|svelte|@vue|@farm\.js)[/\\]/;
const SCRIPT = /\.[cm]?[jt]sx?$/;

function isModulePath(id: string): boolean {
  return isAbsolute(id) && !id.includes("\0") && !/[?#]/.test(id);
}

function moduleKey(id: string): string {
  return sep === "\\" ? id.replace(/\\/g, "/") : id;
}

export interface FarmClientChunkGroupOptions {
  root: string;
  starts: readonly (readonly string[])[];
}

// Accept separate browser entries or siblings loaded by a single registry. Another importer
// could start one of the siblings without the others.
function registry(info: ModuleInfo): string | undefined {
  if (info.importers.length) return;
  if (info.isEntry) return info.dynamicImporters.length === 0 ? "" : undefined;
  if (info.dynamicImporters.length === 1) return info.dynamicImporters[0];
}

/**
 * Group side-effect-free leaves shared by entries that always start together.
 * Use only with complete startup sets and strict execution order in an ES client build.
 * @experimental
 */
export function createFarmClientChunkGroup({
  root,
  starts,
}: FarmClientChunkGroupOptions): CodeSplittingGroup {
  // A bit per startup set keeps both the equality and the subset check independent of
  // how many entries each response starts.
  const readers = new Map<string, bigint>();
  if (!Array.isArray(starts) || starts.length === 0) {
    throw new TypeError("Supply at least one startup set in `experimental.clientChunkGroups`.");
  }
  for (const [index, start] of starts.entries()) {
    if (!Array.isArray(start) || start.length === 0) {
      throw new TypeError(
        `List the client entries that load together in \`experimental.clientChunkGroups[${index}]\`.`,
      );
    }
    const bit = 1n << BigInt(index);
    for (const id of start) {
      if (typeof id !== "string" || !id.trim() || !isModulePath(resolve(root, id))) {
        throw new TypeError(
          `Use module paths without queries in \`experimental.clientChunkGroups[${index}]\`.`,
        );
      }
      const key = moduleKey(resolve(root, id));
      readers.set(key, (readers.get(key) ?? 0n) | bit);
    }
  }
  const groups = new Map<bigint, { name: string; entry: string }>();
  for (const [entry, states] of readers) {
    if (!groups.has(states)) groups.set(states, { name: `farm-shared-${groups.size}`, entry });
  }

  return {
    debugName: "farm-shared-client",
    // Append after app groups so they win ties at the default priority.
    priority: 0,
    includeDependenciesRecursively: false,
    maxSize: 128 * 1024,
    maxModuleSize: 64 * 1024,
    // A static import can disappear during tree shaking. At least two entries must still use the leaf.
    minShareCount: 2,
    name(id, context) {
      if (!SCRIPT.test(id) || !isModulePath(id) || RENDERER.test(id) || readers.has(moduleKey(id)))
        return null;
      const leaf = context.getModuleInfo(id);
      if (
        !leaf ||
        leaf.inputFormat !== "es" ||
        leaf.moduleSideEffects !== false ||
        leaf.isEntry ||
        leaf.importedIds.length ||
        leaf.dynamicallyImportedIds.length ||
        leaf.dynamicImporters.length ||
        leaf.importers.length < 2
      )
        return null;

      // Every possible eager reader needs the same startup set, even if some imports
      // disappear during tree shaking. The share count guarantees at least one is left
      // when there is at most one lazy action.
      let states: bigint | undefined;
      let source: string | undefined;
      let action: ModuleInfo | undefined;
      for (const importer of leaf.importers) {
        const info = context.getModuleInfo(importer);
        if (!info) return null;
        const eager = readers.get(moduleKey(importer));
        if (eager === undefined) {
          if (action || info.isEntry || info.importers.length || !info.dynamicImporters.length)
            return null;
          action = info;
          continue;
        }
        const parent = registry(info);
        if (
          parent === undefined ||
          (states !== undefined && (eager !== states || parent !== source))
        )
          return null;
        states = eager;
        source = parent;
      }
      if (states === undefined) return null;
      const group = groups.get(states)!;
      // Vite uses forward slashes, but Rolldown can key the Windows graph by native paths.
      const entry =
        context.getModuleInfo(group.entry) ??
        (sep === "\\" ? context.getModuleInfo(normalize(group.entry)) : null);
      if (!entry || registry(entry) !== source) return null;

      for (const caller of action?.dynamicImporters ?? []) {
        const origins = readers.get(moduleKey(caller));
        if (origins === undefined || (origins & states) !== origins) return null;
        const info = context.getModuleInfo(caller);
        if (!info || registry(info) !== source) return null;
      }
      return group.name;
    },
  };
}
