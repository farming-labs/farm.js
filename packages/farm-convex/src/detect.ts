import { component, readExtensionService } from "./component.js";
import { findComponentPackages, readConvexConfigSource } from "./homes.js";
import { KNOWN_COMPONENTS } from "./known.js";

import type { ConvexExtension, ConvexHomes } from "./types.js";

// Set by `farm build` in the server bundle: the components the build found.
declare const __FARM_CONVEX_COMPONENTS__: readonly string[] | undefined;

/** Bakes the components detected at build time into the server bundle. */
export const BUILT_COMPONENTS_DEFINE = "__FARM_CONVEX_COMPONENTS__";

function readBuiltComponents(): readonly string[] | undefined {
  return typeof __FARM_CONVEX_COMPONENTS__ === "undefined" ? undefined : __FARM_CONVEX_COMPONENTS__;
}

/**
 * The well-known component packages installed in convex.config.ts. A built server uses the list
 * its build read: it can run where the app's source is absent, such as a serverless function or a
 * container that holds only the build output.
 */
export function findInstalledComponents(root: string, functionsDirectory: string): string[] {
  const built = readBuiltComponents();
  if (built) return [...built];
  const source = readConvexConfigSource(root, functionsDirectory) ?? "";
  return findComponentPackages(source).filter((name) => Object.hasOwn(KNOWN_COMPONENTS, name));
}

/** The well-known components installed in convex.config.ts, minus services whose home is Farm.js. */
export function detectExtensions(
  root: string,
  functionsDirectory: string,
  homes: ConvexHomes,
): ConvexExtension[] {
  return findInstalledComponents(root, functionsDirectory)
    .map((name) => component(name))
    .filter((extension) => {
      const service = readExtensionService(extension);
      return !service || homes[service] !== "farm";
    });
}

/** An extension listed in `use` replaces the detected one for the same component. */
export function mergeExtensions(
  detected: readonly ConvexExtension[],
  explicit: readonly ConvexExtension[],
): ConvexExtension[] {
  const listed = new Set(explicit.map(({ component }) => component).filter(Boolean));
  return [...detected.filter(({ component }) => !listed.has(component)), ...explicit];
}
