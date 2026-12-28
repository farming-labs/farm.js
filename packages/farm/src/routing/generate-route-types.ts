import * as path from "path";
import * as fs from "fs";
import { parseRoutePath } from "../utils";
import { isRouteSlotSegment, parseRouteSlotFile } from "./route-slots";
import type { ParsedRoute } from "../types";
import { discoverProgrammaticRoutePaths, type ProgrammaticRouteCache } from "../routes.server";
import type { FarmSourceRoot } from "../layers";
import { writeFileIfChanged } from "../write-file-if-changed";
import { resolveFarmComponentExtensions, type FarmRenderer } from "../renderer";
import { resolveFarmRendererRoutes } from "./renderer-routes";
import { scanAppTypeRouteFiles } from "./scan-app-dir";
import { withFarmSourceSnapshotOf, type FarmSourceSnapshotStore } from "../utils/source-snapshot";

function routeSegmentsToTsTypeLiteral(segments: string[]): string {
  if (segments.length === 0) return '"/"';
  const hasDynamic = segments.some((s) => s.startsWith("["));
  if (!hasDynamic) return JSON.stringify("/" + segments.join("/"));
  const parts = segments.map((s) => {
    if (s.startsWith("[[...") || s.startsWith("[...")) return "${string}";
    if (s.startsWith("[")) return "${string}";
    return s;
  });
  return "`/" + parts.join("/") + "`";
}

function routePatternToTsTypeLiterals(pattern: string): string[] {
  if (pattern === "/") return ['"/"'];

  let variants: string[][] = [[]];
  for (const segment of pattern.slice(1).split("/").filter(Boolean)) {
    if (segment.startsWith("[[...") && segment.endsWith("]]")) {
      variants = variants.flatMap((parts) => [parts, [...parts, segment]]);
    } else {
      variants = variants.map((parts) => [...parts, segment]);
    }
  }

  return variants.map(routeSegmentsToTsTypeLiteral);
}

function routePatternToRouteLiteral(pattern: string): string {
  return JSON.stringify(pattern);
}

function renderTypeUnion(values: readonly string[]): string {
  return values.length <= 1 ? values[0] || "never" : `\n  | ${values.join("\n  | ")}`;
}

function renderTypeAlias(name: string, value: string): string {
  return `export type ${name} =${value.startsWith("\n") ? "" : " "}${value};`;
}

function createRoutePattern(route: ParsedRoute): string {
  if (route.segments.length === 0) return "/";
  return (
    "/" +
    route.segments
      .map((seg) => {
        if (!seg.isDynamic) return seg.segment;
        if (seg.isCatchAll) return seg.isOptional ? `[[...${seg.segment}]]` : `[...${seg.segment}]`;
        return `[${seg.segment}]`;
      })
      .join("/")
  );
}

export interface GenerateRouteTypesOptions {
  root: string;
  srcDir?: string;
  outFile?: string;
  extraRoutes?: string[];
  /** Ordered layer roots followed by the project root. */
  sourceRoots?: readonly FarmSourceRoot[];
  /** When true, do not augment LinkDefaultRoute so Link href accepts any string (no route-type errors). */
  suppressLintOnLink?: boolean;
  /** Additional renderer-owned component extensions, such as `.vue` or `.svelte`. */
  componentExtensions?: readonly string[];
  /** The renderer, whose `routes()` (when it has one) decides which files are routes. */
  renderer?: Pick<FarmRenderer, "name" | "routes" | "componentExtensions">;
  /** @internal Reuse the build's directory listings and raw source text. */
  sourceSnapshot?: FarmSourceSnapshotStore;
}

const DEFAULT_OUT_FILE = "farm-routes.d.ts";

/**
 * Scan application route modules, generate page and module route unions,
 * and write a .d.ts file for typed Link hrefs and route component props.
 */
export async function generateRouteTypes(options: GenerateRouteTypesOptions): Promise<string> {
  const root = path.resolve(options.root);
  const srcDir = options.srcDir || "src";
  const outFile = options.outFile || DEFAULT_OUT_FILE;
  const outPath = path.isAbsolute(outFile) ? outFile : path.join(root, srcDir, outFile);
  const content = await createRouteTypeDeclarations(options, outPath);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileIfChanged(outPath, content);

  return outPath;
}

export async function createRouteTypeDeclarations(
  options: GenerateRouteTypesOptions,
  outPath: string,
  programmaticRoutes?: ProgrammaticRouteCache,
): Promise<string> {
  const { extraRoutes = [], suppressLintOnLink = false } = options;
  const { pages: patterns, modules: routeModulePatterns } = await scanRoutePatterns(
    options,
    programmaticRoutes,
  );

  for (const route of extraRoutes) {
    if (route.startsWith("/")) {
      patterns.add(route);
      routeModulePatterns.add(route);
    }
  }

  const sortedPatterns = Array.from(patterns).sort();
  const typeLiterals = Array.from(new Set(sortedPatterns.flatMap(routePatternToTsTypeLiterals)));
  const patternLiterals = sortedPatterns.map(routePatternToRouteLiteral);
  const routeModulePatternLiterals = Array.from(routeModulePatterns)
    .sort()
    .map(routePatternToRouteLiteral);

  const routePathType = suppressLintOnLink ? "string" : renderTypeUnion(typeLiterals);
  const routePatternType = suppressLintOnLink ? "string" : renderTypeUnion(patternLiterals);
  const routeModulePatternType = renderTypeUnion(routeModulePatternLiterals);
  const routeTypesImportPath = `./${path.basename(outPath).replace(/\.d\.ts$/, "")}`;
  const linkAugmentationBlock = suppressLintOnLink
    ? ""
    : `
declare module "@farm.js/core/client" {
  interface LinkDefaultRoute {
    _: import(${JSON.stringify(routeTypesImportPath)}).RoutePath;
    pattern: import(${JSON.stringify(routeTypesImportPath)}).RoutePattern;
  }
}

declare module "@farm.js/core" {
  interface LinkDefaultRoute {
    _: import(${JSON.stringify(routeTypesImportPath)}).RoutePath;
    pattern: import(${JSON.stringify(routeTypesImportPath)}).RoutePattern;
  }
  // Ensure root import ("@farm.js/core") uses the same typed Link signature as client entry.
  const Link: typeof import("@farm.js/core/client").Link;
}

// Internal declaration path used by @farm.js/core root type re-exports.
declare module "@farm.js/core/dist/client.js" {
  interface LinkDefaultRoute {
    _: import(${JSON.stringify(routeTypesImportPath)}).RoutePath;
    pattern: import(${JSON.stringify(routeTypesImportPath)}).RoutePattern;
  }
}
`;

  const routeModuleAugmentationBlock = `
declare global {
  namespace FarmJS {
    interface RouteRegistry {
      pattern: import(${JSON.stringify(routeTypesImportPath)}).RouteModulePattern;
    }
  }
}
`;

  const content = `/**
 * Auto-generated route types from src/app.
 * Link href and route component props are typed automatically from generated declarations.
 * Regenerated on dev start and when routes change.
 * Set suppressLintOnLink: true in farm.config.ts to accept any string on Link href.
 */
${renderTypeAlias("RoutePath", routePathType)}
${renderTypeAlias("RoutePattern", routePatternType)}
${renderTypeAlias("RouteModulePattern", routeModulePatternType)}${linkAugmentationBlock}${routeModuleAugmentationBlock}
`;

  return content;
}

/**
 * Mobile screen files next to a route's `page.tsx`: React Native (`page.native.tsx`,
 * `page.ios.tsx`, `page.android.tsx`) and platform (`page.kt`, `page.swift`). Layouts use the
 * first three.
 */
export interface PlatformRouteFiles {
  native?: string;
  ios?: string;
  android?: string;
  kt?: string;
  swift?: string;
}

export interface ScannedRoutePatterns {
  pages: Set<string>;
  modules: Set<string>;
}

export interface ScannedPlatformRoutePatterns extends ScannedRoutePatterns {
  /** Absolute page file per file-based page pattern; a project file wins over a layer's. */
  pageFiles: Map<string, string>;
  /** Mobile screen files per page pattern, absolute paths. */
  nativePages: Map<string, PlatformRouteFiles>;
  /** Reserved `layout.native.tsx` files per app directory, such as `/(tabs)`, absolute paths. */
  nativeLayouts: Map<string, PlatformRouteFiles>;
  /**
   * Patterns whose only page is a `page.native.tsx` (RFC 0004, 7.3): native-only routes, in
   * mobile builds only, with no web page and no web fallback. Always a subset of `nativePages`.
   */
  nativeOnlyPages: Set<string>;
}

const PLATFORM_FILE =
  /^(?:(page|layout)\.(native|ios|android)\.(?:tsx|ts|jsx|js)|page\.(kt|swift))$/;

/**
 * Page and route module URL patterns from the app directory and programmatic routes files, as
 * the generated route types list them: `/notes/[id]`, route groups removed, slots skipped.
 * With `platformFiles` (mobile commands only) it also lists page files and the
 * `page.{native,ios,android}.tsx` screens next to them; web scans never look for them.
 */
export async function scanRoutePatterns(
  options: Pick<
    GenerateRouteTypesOptions,
    "root" | "srcDir" | "sourceRoots" | "componentExtensions" | "renderer" | "sourceSnapshot"
  > & { platformFiles: true },
): Promise<ScannedPlatformRoutePatterns>;
export async function scanRoutePatterns(
  options: Pick<
    GenerateRouteTypesOptions,
    "root" | "srcDir" | "sourceRoots" | "componentExtensions" | "renderer" | "sourceSnapshot"
  > & { platformFiles?: false },
  programmaticRoutes?: ProgrammaticRouteCache,
): Promise<ScannedRoutePatterns>;
export async function scanRoutePatterns(
  options: Pick<
    GenerateRouteTypesOptions,
    "root" | "srcDir" | "sourceRoots" | "componentExtensions" | "renderer" | "sourceSnapshot"
  > & { platformFiles?: boolean },
  programmaticRoutes?: ProgrammaticRouteCache,
): Promise<ScannedRoutePatterns | ScannedPlatformRoutePatterns> {
  const { root, srcDir = "src" } = options;
  const sourceRoots = options.sourceRoots ?? [{ name: "project", root, srcDir, layer: false }];
  const componentExtensions = resolveFarmComponentExtensions(options.componentExtensions).map(
    (extension) => extension.slice(1),
  );

  const pages = new Set<string>();
  const modules = new Set<string>();
  const pageFiles = new Map<string, string>();
  const nativePages = new Map<string, PlatformRouteFiles>();
  const nativeLayouts = new Map<string, PlatformRouteFiles>();

  for (const source of sourceRoots) {
    const appDir = path.join(source.root, source.srcDir, "app");
    // A renderer's route rules list the route files, each named as Farm's folders would name it.
    const rendererRoutes = options.renderer
      ? await resolveFarmRendererRoutes({
          renderer: options.renderer,
          root: source.root,
          srcDir: source.srcDir,
        })
      : null;
    if (rendererRoutes) {
      for (const entry of rendererRoutes.entries) {
        if (entry.kind === "not-found") continue;
        const pattern = createRoutePattern(parseRoutePath(entry.routeFile));
        modules.add(pattern);
        if (entry.kind === "page") {
          pages.add(pattern);
          if (options.platformFiles) pageFiles.set(pattern, entry.modulePath);
        }
      }
    }
    if (fs.existsSync(appDir)) {
      const scan = () =>
        scanAppTypeRouteFiles(appDir, componentExtensions, {
          includeRouteModules: !rendererRoutes,
          includePlatformFiles: options.platformFiles === true,
        });
      const scanned = options.sourceSnapshot
        ? withFarmSourceSnapshotOf(options.sourceSnapshot, scan)
        : scan();

      for (const file of scanned.routeModuleFiles) {
        if (parseRouteSlotFile(file)) continue;
        // A layout, loading or error file inside an @slot folder is no route module the runtime
        // matches: its pattern would carry the slot and interception folders.
        if (file.split(/[\\/]/).slice(0, -1).some(isRouteSlotSegment)) continue;
        const route = parseRoutePath(file);
        const pattern = createRoutePattern(route);
        modules.add(pattern);
        if (route.type === "page") {
          pages.add(pattern);
          if (options.platformFiles) pageFiles.set(pattern, path.join(appDir, file));
        }
      }

      if (options.platformFiles) {
        scanPlatformRouteFiles(appDir, scanned.platformRouteFiles, nativePages, nativeLayouts);
      }
    }

    for (const route of await discoverProgrammaticRoutePaths(
      source.root,
      source.srcDir,
      programmaticRoutes,
      options.sourceSnapshot,
    )) {
      pages.add(route);
      modules.add(route);
    }
  }

  if (!options.platformFiles) return { pages, modules };
  const nativeOnlyPages = new Set<string>();
  for (const [pattern, files] of nativePages) {
    if (pages.has(pattern)) continue;
    // A React Native page with no page.tsx is a native-only route (RFC 0004, 7.3): it exists in
    // mobile builds only, with no web page and no web fallback. `page.native.tsx` covers both
    // OSes; an OS or platform file alone would leave the route missing on the other OS, which
    // the shells' route config cannot express yet, so those still need a web page.
    if (files.native) {
      nativeOnlyPages.add(pattern);
      continue;
    }
    const file = path.relative(root, Object.values(files)[0]!);
    const dir = path.dirname(file);
    throw new Error(
      `${file.replace(/\\/g, "/")} has no web page next to it. Add ${path
        .join(dir, "page.tsx")
        .replace(/\\/g, "/")} (the route's web screen and fallback), or ${path
        .join(dir, "page.native.tsx")
        .replace(/\\/g, "/")} to make the route native-only on both OSes.`,
    );
  }
  return { pages, modules, pageFiles, nativePages, nativeLayouts, nativeOnlyPages };
}

function scanPlatformRouteFiles(
  appDir: string,
  files: readonly string[],
  nativePages: Map<string, PlatformRouteFiles>,
  nativeLayouts: Map<string, PlatformRouteFiles>,
): void {
  // One layer's files replace an earlier layer's per route, like page files.
  const seen = new Map<string, string>();
  for (const file of [...files].sort()) {
    const normalized = file.replace(/\\/g, "/");
    const match = PLATFORM_FILE.exec(path.posix.basename(normalized));
    if (!match) continue;
    const kind = (match[1] ?? "page") as "page" | "layout";
    const platform = (match[2] ?? match[3]) as keyof PlatformRouteFiles;
    const twin = path.posix.join(path.posix.dirname(normalized), `${kind}.tsx`);
    if (kind === "page" && parseRouteSlotFile(twin)) continue;
    // Layouts key by directory: a group's layout and its parent's share a URL pattern.
    const dir = path.posix.dirname(normalized);
    const pattern =
      kind === "page" ? createRoutePattern(parseRoutePath(twin)) : dir === "." ? "/" : `/${dir}`;
    const key = `${kind}\0${pattern}\0${platform}`;
    const previous = seen.get(key);
    if (previous) {
      throw new Error(
        `Duplicate ${platform} ${kind} for "${pattern}": found ${previous} and ${normalized} in ` +
          `${appDir}. Keep one.`,
      );
    }
    seen.set(key, normalized);
    const target = kind === "page" ? nativePages : nativeLayouts;
    const entry = { ...target.get(pattern) };
    entry[platform] = path.join(appDir, normalized);
    target.set(pattern, entry);
  }
}
