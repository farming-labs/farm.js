import fs from "node:fs";
import path from "node:path";
import type { FarmMiddlewareConfig } from "../middleware/types";
import { readFarmDirectoryEntries } from "../utils/source-snapshot";

export interface ScannedAppRouteFiles {
  pageFiles: string[];
  slotDefaultFiles: string[];
  layoutFiles: string[];
  loadingFiles: string[];
  errorFiles: string[];
  metadataImageFiles: string[];
  metadataRouteFiles: string[];
  /** Next.js route files Farm.js does not read, so they can be reported instead of dropped. */
  ignoredFiles: IgnoredAppRouteFile[];
}

/** A Next.js App Router file kind that Farm.js does not read. */
export type IgnoredAppRouteFileKind =
  | "not-found"
  | "global-error"
  | "template"
  | "route"
  | "middleware";

export interface IgnoredAppRouteFile {
  /** POSIX path relative to the app directory (`../middleware.ts` for one next to it). */
  path: string;
  kind: IgnoredAppRouteFileKind;
}

const ROUTE_HANDLER_EXTS = new Set(["ts", "tsx", "js", "jsx"]);

/**
 * Why Farm.js ignores an `IgnoredAppRouteFile` and what to do instead, as the Next.js migration
 * guide gives it. `srcDir` names the source directory in the advice (`src`).
 */
export function describeIgnoredAppRouteFile(
  kind: IgnoredAppRouteFileKind,
  srcDir = "src",
): { reason: string; action: string } {
  switch (kind) {
    case "not-found":
      return {
        reason: `Farm.js reads only the root ${srcDir}/app/not-found file.`,
        action: "Move segment-specific UI into the page and render it when data is missing.",
      };
    case "global-error":
      return {
        reason: "Farm.js has no global-error boundary.",
        action: `Use a root ${srcDir}/app/error file; failures before page selection use the root boundary.`,
      };
    case "template":
      return {
        reason: "Farm.js has no template files.",
        action:
          'In a "use client" wrapper in the layout, render <div key={usePathname()}>{children}</div> to remount per navigation.',
      };
    case "route":
      return {
        reason: `Farm.js only discovers route handlers under ${srcDir}/app/api/.`,
        action: `Move it out of ${srcDir}/app and register it with defineRoutes in ${srcDir}/routes.ts.`,
      };
    case "middleware":
      return {
        reason: `Farm.js runs only middleware files inside ${srcDir}/app, so no request reaches it.`,
        action: `Move it to ${srcDir}/app/middleware.ts and export it as middleware(request).`,
      };
  }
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
  options?: {
    rendererOwnedCoreRoutes?: boolean;
    /** Absolute path of the configured `notFound.component`, which is never reported. */
    notFoundComponent?: string;
    /** The source root, to report a middleware file that is not in the app directory. */
    root?: string;
    /** The config's middleware, which may import such a file: then none is reported. */
    middleware?: FarmMiddlewareConfig;
  },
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
  const ignoredFiles: IgnoredAppRouteFile[] = [];
  // A `template.*` only matters in a route folder, so it is reported once the walk knows which
  // folders have a page or layout.
  const templateFiles: string[] = [];
  const routeDirs = new Set<string>();
  let hasMiddleware = false;
  const notFoundComponent = options?.notFoundComponent
    ? path.resolve(options.notFoundComponent)
    : undefined;

  walkAppDirectory(appDir, (relPath, name, inSlotSubtree) => {
    const dot = name.lastIndexOf(".");
    if (dot <= 0) return;
    const base = name.slice(0, dot);
    const ext = name.slice(dot + 1);
    if (base === "middleware" && ROUTE_HANDLER_EXTS.has(ext)) hasMiddleware = true;

    if (!rendererOwned) {
      if ((base === "page" && pageExts.has(ext)) || (base === "layout" && componentExts.has(ext))) {
        routeDirs.add(parentDir(relPath));
      } else {
        const kind = classifyIgnoredAppRouteFile(relPath, base, ext, componentExts);
        // Next.js private folders (`_lib`) are not routes, so their files are not reported.
        if (kind && !relPath.split("/").some((segment) => segment.startsWith("_"))) {
          if (kind === "template") {
            templateFiles.push(relPath);
          } else if (kind !== "not-found" || notFoundComponent !== path.resolve(appDir, relPath)) {
            ignoredFiles.push({ path: relPath, kind });
          }
          return;
        }
      }
    }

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
  for (const relPath of templateFiles) {
    if (routeDirs.has(parentDir(relPath))) ignoredFiles.push({ path: relPath, kind: "template" });
  }
  const hasConfigMiddleware = [options?.middleware ?? []]
    .flat()
    .some((entry) => "handler" in entry || "handlers" in entry);
  if (options?.root && !rendererOwned && !hasMiddleware && !hasConfigMiddleware) {
    for (const file of findOuterMiddlewareFiles(appDir, options.root)) {
      ignoredFiles.push({ path: file, kind: "middleware" });
    }
  }
  ignoredFiles.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );

  return {
    pageFiles,
    slotDefaultFiles,
    layoutFiles,
    loadingFiles,
    errorFiles,
    metadataImageFiles,
    metadataRouteFiles,
    ignoredFiles,
  };
}

/**
 * Next.js runs the `middleware.ts` next to the app directory (`proxy.ts` since Next.js 16). Such a
 * file never runs here, which leaves out a sign-in check without a word. Only a file that exports
 * what Next.js calls counts, since any module can have this name.
 */
function findOuterMiddlewareFiles(appDir: string, root: string): string[] {
  const files: string[] = [];
  for (const dir of new Set([path.dirname(path.resolve(appDir)), path.resolve(root)])) {
    for (const entry of readFarmDirectoryEntries(dir) ?? []) {
      const name = /^(middleware|proxy)\.[jt]sx?$/.exec(entry.name)?.[1];
      if (!name || !entry.isFile()) continue;
      const file = path.join(dir, entry.name);
      const source = fs.readFileSync(file, "utf8");
      const isCalled = new RegExp(
        String.raw`^\s*export\s+(?:default\b|(?:async\s+)?function\s+${name}\b|(?:const|let|var)\s+${name}\b|\{[^}]*\b${name}\b[^}]*\})`,
        "m",
      ).test(source);
      // A module about proxying is common, so this one also needs a sign of Next.js.
      const isNext =
        name === "middleware" ||
        /^\s*export\s+const\s+config\b/m.test(source) ||
        /from\s+["']next\/server["']/.test(source);
      if (isCalled && isNext) files.push(path.relative(appDir, file).split(path.sep).join("/"));
    }
  }
  return files;
}

/**
 * A route file the RSC pipeline (`serverComponents: { mode: "rsc" }`) does not serve: a Next.js
 * file Farm.js ignores everywhere, a named slot (`@name` folder), or a Markdown page.
 */
export type FarmRscIgnoredRouteFileKind = IgnoredAppRouteFileKind | "slot" | "markdown-page";

export interface FarmRscIgnoredRouteFile {
  /** POSIX path relative to the app directory; a slot's `@name` folder for `"slot"`. */
  path: string;
  kind: FarmRscIgnoredRouteFileKind;
}

/**
 * The app directory's files the RSC pipeline does not serve, sorted by path. The RSC entry
 * discovers `page`, `layout`, `loading` and `error` component files outside `@name` folders, so
 * those folders and `page.md`/`page.mdx` pages are left out without an error.
 */
export function scanFarmRscIgnoredRouteFiles(
  appDir: string,
  componentExtensions: readonly string[],
  options?: { notFoundComponent?: string },
): FarmRscIgnoredRouteFile[] {
  const scanned = scanAppRouteFiles(appDir, componentExtensions, options);
  const ignored: FarmRscIgnoredRouteFile[] = [...scanned.ignoredFiles];
  const slots = new Set<string>();
  for (const file of [
    ...scanned.pageFiles,
    ...scanned.slotDefaultFiles,
    ...scanned.layoutFiles,
    ...scanned.loadingFiles,
    ...scanned.errorFiles,
  ]) {
    const segments = file.split("/");
    const slot = segments.findIndex((segment) => segment.startsWith("@"));
    if (slot >= 0) slots.add(segments.slice(0, slot + 1).join("/"));
  }
  for (const slot of slots) ignored.push({ path: slot, kind: "slot" });
  for (const file of scanned.pageFiles) {
    if (/\.mdx?$/.test(file) && !file.split("/").some((segment) => segment.startsWith("@"))) {
      ignored.push({ path: file, kind: "markdown-page" });
    }
  }
  return ignored.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
}

/** Why the RSC pipeline leaves out a `FarmRscIgnoredRouteFile`, and what to do instead. */
export function describeFarmRscIgnoredRouteFile(
  kind: FarmRscIgnoredRouteFileKind,
  srcDir = "src",
): { reason: string; action: string } {
  switch (kind) {
    case "slot":
      return {
        reason: "The RSC pipeline renders no named slots yet, so the layout gets no prop for it.",
        action:
          'Render that content from the layout or a page, or use serverComponents: { mode: "islands" }, which renders slots.',
      };
    case "markdown-page":
      return {
        reason: "The RSC pipeline serves no page.md or page.mdx pages yet, so its URL answers 404.",
        action: 'Write the page as page.tsx, or use serverComponents: { mode: "islands" }.',
      };
    default:
      return describeIgnoredAppRouteFile(kind, srcDir);
  }
}

function parentDir(relPath: string): string {
  return relPath.slice(0, Math.max(0, relPath.lastIndexOf("/")));
}

function classifyIgnoredAppRouteFile(
  relPath: string,
  base: string,
  ext: string,
  componentExts: ReadonlySet<string>,
): IgnoredAppRouteFileKind | null {
  const nested = relPath.includes("/");
  if (base === "not-found") return nested && componentExts.has(ext) ? "not-found" : null;
  if (base === "global-error") return !nested && componentExts.has(ext) ? "global-error" : null;
  if (base === "template") return componentExts.has(ext) ? "template" : null;
  if (base === "route") {
    return ROUTE_HANDLER_EXTS.has(ext) && !relPath.startsWith("api/") ? "route" : null;
  }
  return null;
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
