import fs from "node:fs";
import path from "node:path";
import { readFarmDirectoryEntries } from "../utils/source-snapshot";

export interface ScannedAppRouteFiles {
  pageFiles: string[];
  slotDefaultFiles: string[];
  layoutFiles: string[];
  loadingFiles: string[];
  errorFiles: string[];
  metadataImageFiles: string[];
  metadataRouteFiles: string[];
}

export interface ScannedAppTypeRouteFiles {
  routeModuleFiles: string[];
  platformRouteFiles: string[];
}

const METADATA_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
const METADATA_ROUTE_NAMES = new Set(["sitemap", "robots", "manifest", "llms", "llms-full"]);
const METADATA_ROUTE_EXTS = new Set(["ts", "js"]);
const PLATFORM_FILE_RE =
  /^(?:(?:page|layout)\.(?:native|ios|android)\.(?:tsx|ts|jsx|js)|page\.(?:kt|swift))$/;

/** Whether a file name such as `robots.ts` or `llms-full.js` is an application metadata route. */
export function isAppMetadataRouteFileName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return (
    dot > 0 &&
    METADATA_ROUTE_NAMES.has(name.slice(0, dot)) &&
    METADATA_ROUTE_EXTS.has(name.slice(dot + 1))
  );
}

function walkAppDirectory(
  appDir: string,
  onFile: (relativePosixPath: string, fileName: string, inSlotSubtree: boolean) => void,
): void {
  // The real directories of the symlinks on the path from `appDir` to the one being walked.
  // Reaching one of them again through a symlink is a loop. Two links to the same directory
  // elsewhere (`latest` and `v1` aliases of one content folder) are two routes and are both
  // walked, as tinyglobby did.
  const linkedAncestors = new Set<string>();

  const walk = (absDir: string, relPrefix: string, inSlotSubtree: boolean) => {
    const entries = readFarmDirectoryEntries(absDir);
    if (!entries) return;

    for (const entry of entries) {
      const name = entry.name;
      // Match tinyglobby's default `dot: false` behavior (skip dotfiles/dotdirs, keep `(.)` etc.).
      if (name.startsWith(".")) continue;

      const relPath = relPrefix ? `${relPrefix}/${name}` : name;

      if (entry.isDirectory()) {
        walk(path.join(absDir, name), relPath, inSlotSubtree || name.startsWith("@"));
        continue;
      }

      if (entry.isFile()) {
        onFile(relPath, name, inSlotSubtree);
        continue;
      }

      if (entry.isSymbolicLink()) {
        const fullPath = path.join(absDir, name);
        const stat = fs.statSync(fullPath, { throwIfNoEntry: false });
        if (!stat) continue;
        if (stat.isDirectory()) {
          let realDir: string;
          try {
            realDir = fs.realpathSync(fullPath);
          } catch {
            continue;
          }
          if (linkedAncestors.has(realDir)) continue;
          linkedAncestors.add(realDir);
          try {
            walk(fullPath, relPath, inSlotSubtree || name.startsWith("@"));
          } finally {
            linkedAncestors.delete(realDir);
          }
        } else if (stat.isFile()) {
          onFile(relPath, name, inSlotSubtree);
        }
      }
    }
  };

  walk(appDir, "", false);
}

/**
 * Single-pass recursive scan of an `app/` directory replacing 7 separate glob traversals in
 * `RouteManager.discoverFromAppDir`. All returned lists are POSIX relative paths sorted
 * lexicographically to match `globFiles` determinism.
 */
export function scanAppRouteFiles(
  appDir: string,
  componentExtensions: readonly string[],
  options?: { rendererOwnedCoreRoutes?: boolean },
): ScannedAppRouteFiles {
  const componentExts = new Set(componentExtensions);
  const pageExts = new Set([...componentExtensions, "md", "mdx"]);
  const rendererOwned = options?.rendererOwnedCoreRoutes === true;

  const pageFiles: string[] = [];
  const slotDefaultFiles: string[] = [];
  const layoutFiles: string[] = [];
  const loadingFiles: string[] = [];
  const errorFiles: string[] = [];
  const metadataImageFiles: string[] = [];
  const metadataRouteFiles: string[] = [];

  walkAppDirectory(appDir, (relPath, name, inSlotSubtree) => {
    const dot = name.lastIndexOf(".");
    if (dot <= 0) return;
    const base = name.slice(0, dot);
    const ext = name.slice(dot + 1);

    if (base === "page") {
      if (pageExts.has(ext) && (!rendererOwned || inSlotSubtree)) {
        pageFiles.push(relPath);
      }
      return;
    }

    if (base === "default") {
      if (inSlotSubtree && componentExts.has(ext)) {
        slotDefaultFiles.push(relPath);
      }
      return;
    }

    if (!rendererOwned) {
      if (base === "layout" && componentExts.has(ext)) {
        layoutFiles.push(relPath);
        return;
      }
      if (base === "loading" && componentExts.has(ext)) {
        loadingFiles.push(relPath);
        return;
      }
      if (base === "error" && componentExts.has(ext)) {
        errorFiles.push(relPath);
        return;
      }
    }

    if (
      (base === "opengraph-image" || base === "twitter-image") &&
      (componentExts.has(ext) || METADATA_IMAGE_EXTS.has(ext))
    ) {
      metadataImageFiles.push(relPath);
      return;
    }

    if (isAppMetadataRouteFileName(name)) {
      metadataRouteFiles.push(relPath);
    }
  });

  pageFiles.sort();
  slotDefaultFiles.sort();
  layoutFiles.sort();
  loadingFiles.sort();
  errorFiles.sort();
  metadataImageFiles.sort();
  metadataRouteFiles.sort();

  return {
    pageFiles,
    slotDefaultFiles,
    layoutFiles,
    loadingFiles,
    errorFiles,
    metadataImageFiles,
    metadataRouteFiles,
  };
}

/**
 * Single-pass recursive scan for route type generation (`scanRoutePatterns`), replacing
 * `tinyglobby` traversals of `src/app`.
 */
export function scanAppTypeRouteFiles(
  appDir: string,
  componentExtensions: readonly string[],
  options?: { includeRouteModules?: boolean; includePlatformFiles?: boolean },
): ScannedAppTypeRouteFiles {
  const routeModuleExts = new Set([...componentExtensions, "md", "mdx"]);
  const includeRouteModules = options?.includeRouteModules !== false;
  const includePlatformFiles = options?.includePlatformFiles === true;

  const routeModuleFiles: string[] = [];
  const platformRouteFiles: string[] = [];

  if (!includeRouteModules && !includePlatformFiles) {
    return { routeModuleFiles, platformRouteFiles };
  }

  walkAppDirectory(appDir, (relPath, name) => {
    if (includePlatformFiles && PLATFORM_FILE_RE.test(name)) {
      platformRouteFiles.push(relPath);
      return;
    }
    if (!includeRouteModules) return;
    const dot = name.lastIndexOf(".");
    if (dot <= 0) return;
    const base = name.slice(0, dot);
    if (base !== "page" && base !== "layout" && base !== "loading" && base !== "error") return;
    const ext = name.slice(dot + 1);
    if (routeModuleExts.has(ext)) {
      routeModuleFiles.push(relPath);
    }
  });

  routeModuleFiles.sort();
  platformRouteFiles.sort();
  return { routeModuleFiles, platformRouteFiles };
}
