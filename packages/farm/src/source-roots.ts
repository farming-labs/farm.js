import path from "node:path";
import type { ResolvedFarmLayer } from "./layers";

export interface FarmSourceRoot {
  name: string;
  root: string;
  srcDir: string;
  layer: boolean;
}

/**
 * Returns ordered layer roots followed by the project root without loading the
 * full layer resolver or bundler dependencies.
 */
export function getFarmSourceRoots(config: {
  root?: string;
  srcDir?: string;
  layers?: readonly ResolvedFarmLayer[];
}): FarmSourceRoot[] {
  const roots: FarmSourceRoot[] = (config.layers ?? []).map((layer) => ({
    name: layer.name,
    root: layer.root,
    srcDir: layer.srcDir,
    layer: true,
  }));

  roots.push({
    name: "project",
    root: path.resolve(config.root || process.cwd()),
    srcDir: config.srcDir || "src",
    layer: false,
  });

  return roots;
}

export function getFarmAppDirectories(config: {
  root?: string;
  srcDir?: string;
  layers?: readonly ResolvedFarmLayer[];
}): string[] {
  return getFarmSourceRoots(config).map((source) => path.join(source.root, source.srcDir, "app"));
}

export function getFarmLayerAliases(
  layers: readonly ResolvedFarmLayer[] | undefined,
): Record<string, string> {
  return Object.fromEntries(
    (layers ?? []).map((layer) => [`#layers/${layer.name}`, path.join(layer.root, layer.srcDir)]),
  );
}
