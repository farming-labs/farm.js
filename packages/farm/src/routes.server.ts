import { existsSync, readFileSync, statSync } from "fs";
import { join, relative, resolve } from "path";
import {
  isTestSourceFile,
  PROGRAMMATIC_ROUTE_FILE_NAMES,
  normalizeProgrammaticRoutePath,
} from "./routes-shared";
import type { ProgrammaticRouteManifest } from "./routes";
import { extractProgrammaticPageCallPathLiterals } from "./route-call-scanner";
import type { FarmSourceSnapshotStore } from "./utils/source-snapshot";

export interface LoadedProgrammaticRouteManifest {
  filePath: string;
  manifest: ProgrammaticRouteManifest;
}

export async function loadProgrammaticRouteManifests(options: {
  root: string;
  srcDir?: string;
  loadModule: (filePath: string) => Promise<Record<string, any>>;
}): Promise<LoadedProgrammaticRouteManifest[]> {
  const manifests: LoadedProgrammaticRouteManifest[] = [];
  const routeFiles = findProgrammaticRouteFiles(options.root, options.srcDir);
  if (routeFiles.length === 0) return manifests;

  const { getProgrammaticRouteManifest } = await import("./routes");

  for (const filePath of routeFiles) {
    const mod = await options.loadModule(filePath);
    const manifest = getProgrammaticRouteManifest(mod);
    if (manifest) {
      manifests.push({ filePath, manifest });
    }
  }

  return manifests;
}

export function findProgrammaticRouteFiles(root: string, srcDir = "src"): string[] {
  return findProgrammaticRouteFilesInDir(join(root, srcDir));
}

export function findProgrammaticRouteFilesInDir(srcRoot: string): string[] {
  const files: string[] = [];

  for (const fileName of PROGRAMMATIC_ROUTE_FILE_NAMES) {
    const filePath = join(srcRoot, fileName);
    if (existsSync(filePath)) {
      files.push(filePath);
    }
  }

  return files;
}

/** @internal One dev server's extracted paths, including helpers that declare no pages. */
export type ProgrammaticRouteCache = Map<string, { stamp: string; paths: string[] }>;

function sourceStamp(file: string): string {
  const stat = statSync(file);
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

/** @internal The dev package scan already reads these helpers before type generation. */
export function readForProgrammaticRouteCache(
  cache: ProgrammaticRouteCache,
  file: string,
  read: (file: string) => string | null,
): string | null {
  let stamp: string;
  try {
    stamp = sourceStamp(file);
  } catch {
    // The package scan tolerates missing files. Leave the type generator its own read.
    return read(file);
  }
  const source = read(file);
  if (source !== null) {
    // Only discovery knows which files count. Validate paths there, never in the package scan.
    cache.set(file, { stamp, paths: extractProgrammaticPageCallPathLiterals(source) });
  }
  return source;
}

function readPageLiterals(
  file: string,
  cache?: ProgrammaticRouteCache,
  build?: FarmSourceSnapshotStore,
): string[] {
  if (!cache) {
    const source = build && build.peekSource(file);
    return extractProgrammaticPageCallPathLiterals(
      source === undefined ? readFileSync(file, "utf8") : source,
    );
  }

  // The watcher can miss an edit or deliver it after a scan has started.
  const key = resolve(file);
  const stamp = sourceStamp(key);
  const previous = cache.get(key);
  if (previous && previous.stamp === stamp) return previous.paths;
  const paths = extractProgrammaticPageCallPathLiterals(readFileSync(key, "utf8"));
  cache.set(key, { stamp, paths });
  return paths;
}

export async function discoverProgrammaticRoutePaths(
  root: string,
  srcDir = "src",
  cache?: ProgrammaticRouteCache,
  sourceSnapshot?: FarmSourceSnapshotStore,
): Promise<string[]> {
  const paths = new Set<string>();
  const files = new Set([
    ...findProgrammaticRouteFiles(root, srcDir),
    ...(await findProgrammaticRouteSourceFiles(join(root, srcDir))),
  ]);

  // Only a build's sources stay fixed between planning and type generation.
  const build = sourceSnapshot && !sourceSnapshot.tracked ? sourceSnapshot : undefined;
  for (const filePath of files) {
    for (const routePath of readPageLiterals(filePath, cache, build)) {
      paths.add(normalizeProgrammaticRoutePath(routePath));
    }
  }

  return Array.from(paths).sort();
}

async function findProgrammaticRouteSourceFiles(srcRoot: string): Promise<string[]> {
  if (!existsSync(srcRoot)) {
    return [];
  }

  try {
    const { glob } = await import("tinyglobby");
    const files = await glob("**/*.{ts,tsx,js,jsx}", {
      cwd: srcRoot,
      absolute: true,
      expandDirectories: false,
      ignore: [
        "**/*.d.ts",
        "**/node_modules/**",
        "**/.*/**",
        "farm-routes.d.ts",
        "farm-env.d.ts",
        "lib/api.generated.ts",
      ],
    });
    return files.filter((file) => !isTestSourceFile(relative(srcRoot, file)));
  } catch {
    return [];
  }
}
