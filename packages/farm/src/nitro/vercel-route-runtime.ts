import { constants as fsConstants } from "fs";
import path from "path";
import {
  createFarmRouteRuntimeKey,
  type FarmRouteRuntimeManifest,
  type FarmRouteRuntimeManifestEntry,
  type ResolvedFarmRouteRuntimeConfig,
} from "../route-runtime";

export interface FarmVercelRuntimeRoute {
  src: string;
  dest: string;
  headers?: Record<string, string>;
}

type FileSystemPromises = typeof import("fs/promises");

/** Materialize one Node function per distinct region/duration policy. */
export async function createFarmVercelRouteRuntimeFunctions(
  outputDir: string,
  manifest: FarmRouteRuntimeManifest,
  fs: FileSystemPromises,
  basePath = "/",
): Promise<FarmVercelRuntimeRoute[]> {
  const dynamicRoutes = manifest.routes.filter(
    (route) => route.rendering === "dynamic" && route.runtime !== "edge",
  );
  if (!dynamicRoutes.some(hasVercelFunctionControls)) return [];

  const configuredRoutes = dynamicRoutes
    .filter((route) => route.kind !== "rule" || hasVercelFunctionControls(route))
    .sort(compareRuntimeRoutes);
  if (configuredRoutes.length === 0) return [];

  const groups = new Map<
    string,
    { config: ResolvedFarmRouteRuntimeConfig; routes: FarmRouteRuntimeManifestEntry[] }
  >();

  for (const route of configuredRoutes) {
    const config = {
      runtime: route.runtime === "auto" ? "node" : route.runtime,
      regions: route.regions,
      maxDuration: route.maxDuration,
    } satisfies ResolvedFarmRouteRuntimeConfig;
    const key = createFarmRouteRuntimeKey(config);
    const group = groups.get(key) || { config, routes: [] };
    group.routes.push(route);
    groups.set(key, group);
  }

  const functionsDir = path.join(outputDir, "functions");
  const baseFunctionDir = path.join(functionsDir, "__nitro.func");
  const destinations = new Map<string, string>();
  let groupIndex = 0;

  for (const [key, group] of groups) {
    if (!group.config.regions?.length && !group.config.maxDuration) {
      destinations.set(key, "/__nitro");
      continue;
    }

    groupIndex += 1;
    const functionName = `__farm_runtime_${groupIndex}`;
    const functionDir = path.join(functionsDir, `${functionName}.func`);
    await fs.rm(functionDir, { recursive: true, force: true });
    await linkVercelFunctionFiles(baseFunctionDir, functionDir, fs);
    await configureVercelFunction(functionDir, group.config, fs);
    destinations.set(key, `/${functionName}`);
  }

  const routes: FarmVercelRuntimeRoute[] = [];
  const seenSources = new Set<string>();
  for (const route of configuredRoutes) {
    const src = farmRoutePatternToVercelSource(route.pattern, basePath);
    if (seenSources.has(src)) continue;
    seenSources.add(src);
    const key = createFarmRouteRuntimeKey({
      runtime: route.runtime === "auto" ? "node" : route.runtime,
      regions: route.regions,
      maxDuration: route.maxDuration,
    });
    // No CORS headers here: like every other target since #1450, CORS comes
    // from routeRules.cors or the app's own responses.
    routes.push({ src, dest: destinations.get(key) || "/__nitro" });
  }

  return routes;
}

const LINK_FALLBACK_CODES = new Set(["EXDEV", "EPERM", "ENOTSUP", "EMLINK"]);

/**
 * Hard-link a function's files into another function directory. Every copy differs only in
 * its `.vc-config.json`, which is copied because each function rewrites its own; a full copy
 * of a large server bundle cost seconds per function. Nitro's tracer links a package with two
 * versions by a relative symlink, which must stay relative so the copy resolves its own
 * node_modules once deployed.
 */
async function linkVercelFunctionFiles(
  source: string,
  target: string,
  fs: FileSystemPromises,
  root = true,
): Promise<void> {
  await fs.mkdir(target, { recursive: true });
  const entries = await fs.readdir(source, { withFileTypes: true });
  await Promise.all(
    entries.map(async (entry) => {
      const from = path.join(source, entry.name);
      const to = path.join(target, entry.name);
      if (entry.isDirectory()) return linkVercelFunctionFiles(from, to, fs, false);
      if (entry.isSymbolicLink()) return fs.cp(from, to, { verbatimSymlinks: true });
      if (root && entry.name === ".vc-config.json") return fs.copyFile(from, to);
      try {
        await fs.link(from, to);
      } catch (error) {
        if (!LINK_FALLBACK_CODES.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
        await fs.copyFile(from, to, fsConstants.COPYFILE_FICLONE);
      }
    }),
  );
}

export function farmRoutePatternToVercelSource(pattern: string, basePath = "/"): string {
  const normalized = normalizePattern(pattern);
  const normalizedBasePath = normalizeBasePath(basePath);
  if (normalized === "/") return normalizedBasePath || "/";

  let source = "";
  for (const segment of normalized.split("/").filter(Boolean)) {
    if (segment === "**" || /^\[\[\.\.\..+\]\]$/.test(segment)) {
      source += "(?:/(.*))?";
    } else if (/^\[\.\.\..+\]$/.test(segment)) {
      source += "/(.+)";
    } else if (segment === "*" || /^\[.+\]$/.test(segment)) {
      source += "/([^/]+)";
    } else {
      source += `/${escapeRegExp(segment)}`;
    }
  }

  if (!normalizedBasePath) return source || "/";
  return source === "/" ? normalizedBasePath : `${normalizedBasePath}${source}`;
}

async function configureVercelFunction(
  functionDir: string,
  config: ResolvedFarmRouteRuntimeConfig,
  fs: FileSystemPromises,
): Promise<void> {
  const configPath = path.join(functionDir, ".vc-config.json");
  const current = JSON.parse(await fs.readFile(configPath, "utf8"));
  const next = {
    ...current,
    ...(config.regions?.length ? { regions: config.regions } : {}),
    ...(config.maxDuration ? { maxDuration: config.maxDuration } : {}),
  };
  await fs.writeFile(configPath, `${JSON.stringify(next, null, 2)}\n`);
}

function hasVercelFunctionControls(route: FarmRouteRuntimeManifestEntry): boolean {
  return Boolean(route.regions?.length || route.maxDuration);
}

function compareRuntimeRoutes(
  left: FarmRouteRuntimeManifestEntry,
  right: FarmRouteRuntimeManifestEntry,
): number {
  const kindOrder = { page: 0, api: 0, metadata: 0, rule: 1 };
  const kindDifference = kindOrder[left.kind] - kindOrder[right.kind];
  if (kindDifference !== 0) return kindDifference;

  const specificityDifference =
    getPatternSpecificity(right.pattern) - getPatternSpecificity(left.pattern);
  return specificityDifference || left.pattern.localeCompare(right.pattern);
}

function getPatternSpecificity(pattern: string): number {
  return normalizePattern(pattern)
    .split("/")
    .filter(Boolean)
    .reduce((score, segment) => {
      if (segment === "**" || segment.startsWith("[[...")) return score + 1;
      if (segment === "*" || segment.startsWith("[...")) return score + 10;
      if (/^\[.+\]$/.test(segment)) return score + 50;
      return score + 100;
    }, 0);
}

function normalizePattern(value: string): string {
  const trimmed = value.trim();
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, "") : withSlash;
}

function normalizeBasePath(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "/") return "";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/g, "") || "/";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
