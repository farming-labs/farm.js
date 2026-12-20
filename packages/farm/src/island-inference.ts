import fs from "node:fs";
import path from "node:path";
import { inferStrategy } from "@farm.js/islx/compiler";
import { parseAst } from "rolldown/parseAst";
import type { FarmIslandStrategy } from "./island";
import { routeBoundaryCoversDirectory } from "./routing/route-groups";
import {
  collectFarmRenderedClientModules,
  getIslandStrategyExport,
  resolveImportedModule,
} from "./utils/client-component";
import {
  farmSourceSnapshotPathKey,
  hasActiveFarmSourceSnapshot,
  isFarmBuildSourceSnapshot,
  memoizeInFarmSourceSnapshot,
  noteFarmSourceReads,
  traceFarmSourceReadGroups,
} from "./utils/source-snapshot";

/**
 * Islands mode: the hydration an island gets when its module sets no `island` export (RFC 0003,
 * section 11). An island whose client code does nothing until it is clicked renders the same before
 * and after hydration, so it waits for an interaction: the click (or submit) is held and replayed
 * once it hydrates, and a press or focus starts hydrating it early. Anything the analysis cannot
 * prove keeps `"load"`: an effect, a ref, a handler other than a click or submit, a form field,
 * a spread onto an element, a class, a module that runs code as it loads, or an import from a
 * package other than React.
 */
export interface FarmIslandInference {
  /** `"interaction"` when the island can wait; null to keep `"load"`. */
  strategy: "interaction" | null;
  /** The source files the result depends on, the module itself included. */
  files: string[];
  /** Why the island keeps `"load"`, for diagnostics. */
  reason?: string;
  /** A route root only: a client module in it declares its own `island` strategy. */
  declared?: boolean;
}

const PARSE_LANGS = new Map([
  [".tsx", "tsx"],
  [".ts", "ts"],
  [".jsx", "jsx"],
  [".js", "jsx"],
  [".mjs", "js"],
]);

function parseFarmIslandSource(file: string, code: string) {
  const lang = PARSE_LANGS.get(path.extname(file));
  if (!lang) throw new Error(`${path.basename(file)} is not a script module`);
  return parseAst(code, { lang: lang as "tsx" }) as never;
}

function modifiedAt(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return -1;
  }
}

// Inferences by module, valid while none of the files they read changes.
const inferences = new Map<
  string,
  { stamps: Array<[string, number]>; result: FarmIslandInference }
>();

function inferStampedIslandStrategy(file: string, root?: string): FarmIslandInference {
  const cached = inferences.get(file);
  if (cached && cached.stamps.every(([read, stamp]) => modifiedAt(read) === stamp)) {
    noteFarmSourceReads(cached.result.files);
    return cached.result;
  }
  let code: string;
  try {
    code = fs.readFileSync(file, "utf8");
  } catch {
    return { strategy: null, files: [file], reason: `${path.basename(file)} could not be read` };
  }
  const result: FarmIslandInference = inferStrategy(file, code, {
    parse: parseFarmIslandSource,
    resolve: (specifier, importer) => {
      const resolved = resolveImportedModule(importer, specifier, root);
      return resolved.local ? resolved.path : null;
    },
  });
  noteFarmSourceReads(result.files);
  inferences.set(file, {
    stamps: result.files.map((read) => [read, modifiedAt(read)]),
    result,
  });
  return result;
}

/**
 * Infers the hydration of the islands `filePath` exports (a `"use client"` module) with islx's
 * checks (`inferStrategy`), resolving the app's imports, aliases included, as Farm does.
 */
export function inferFarmIslandStrategy(filePath: string, root?: string): FarmIslandInference {
  const file = farmSourceSnapshotPathKey(filePath);
  if (hasActiveFarmSourceSnapshot()) {
    return memoizeInFarmSourceSnapshot(
      "island-strategy",
      `${root ? farmSourceSnapshotPathKey(root) : ""}\0${file}`,
      () => inferStampedIslandStrategy(file, root),
      () => false,
    );
  }
  return inferStampedIslandStrategy(file, root);
}

interface RouteOwnerInference {
  missingReason?: string;
  declared?: boolean;
  cannotWait?: boolean;
  loadReason?: string;
  files: string[];
}

interface RouteOwnerCacheEntry {
  stamps: Array<[string, number]>;
  tracedFiles: readonly string[];
  tracedGroups: ReadonlyArray<readonly string[]>;
  result: RouteOwnerInference;
}

// Per-owner inferences by root and owner module, valid while none of the files they read changes.
// Caching per owner instead of per full route tuple lets every route sharing a hydrating layout
// reuse that layout's inference, stamps, and package-barrel analysis.
const routeOwnerInferences = new Map<string, RouteOwnerCacheEntry>();

// Non-node_modules subset of each immutable read-group array returned by traceFarmSourceReadGroups,
// so large package barrels are filtered once per group rather than once per route owner.
const nonInstalledGroupFiles = new WeakMap<readonly string[], readonly string[]>();

function getNonInstalledGroupFiles(group: readonly string[]): readonly string[] {
  let filtered = nonInstalledGroupFiles.get(group);
  if (filtered === undefined) {
    const kept: string[] = [];
    for (let i = 0; i < group.length; i++) {
      const file = group[i]!;
      if (!isInstalledPackageFile(file)) kept.push(file);
    }
    filtered = kept;
    nonInstalledGroupFiles.set(group, filtered);
  }
  return filtered;
}

/**
 * @internal Forget the route root inferences a watched change can alter, as the dev server does
 * when a file changes. An update forgets the inferences that read the file: stamps see it too, but
 * a coarse mtime can miss one. A file added or removed (an import may resolve to it now), an
 * update to an installed package's file or a package manifest (neither is stamped), or a call
 * without a file forgets them all.
 */
export function invalidateFarmRouteRootInferences(
  file?: string,
  event?: "create" | "update" | "delete",
): void {
  const updated = file && event === "update" ? updatedSourcePaths(file) : null;
  if (!updated) {
    routeOwnerInferences.clear();
    return;
  }
  for (const [key, inference] of routeOwnerInferences) {
    if (inference.stamps.some(([read]) => updated.has(read))) routeOwnerInferences.delete(key);
  }
}

/** The paths an inference may have read `file` by, or null when the update can alter any of them. */
function updatedSourcePaths(file: string): Set<string> | null {
  const resolved = path.resolve(file);
  if (isInstalledPackageFile(resolved) || path.basename(resolved) === "package.json") return null;
  // Inferences read packages' files by their real path; the watcher may name one through a link.
  try {
    return new Set([resolved, fs.realpathSync(resolved)]);
  } catch {
    return null;
  }
}

function getStampedRouteOwnerInference(
  resolvedOwner: string,
  cacheKey: string,
  root?: string,
): RouteOwnerInference {
  const cached = routeOwnerInferences.get(cacheKey);
  if (cached && cached.stamps.every(([read, stamp]) => modifiedAt(read) === stamp)) {
    if (cached.tracedFiles.length > 0) noteFarmSourceReads(cached.tracedFiles);
    for (let i = 0; i < cached.tracedGroups.length; i++) {
      noteFarmSourceReads(cached.tracedGroups[i]!);
    }
    return cached.result;
  }
  const { result, files, groups } = traceFarmSourceReadGroups(() =>
    inferRouteOwner(resolvedOwner, root),
  );
  // Installed packages do not change while the app runs; stamping each file of an icon barrel
  // would make every check stat thousands of files.
  const read = new Set<string>();
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    if (!isInstalledPackageFile(file)) read.add(file);
  }
  for (let i = 0; i < groups.length; i++) {
    const kept = getNonInstalledGroupFiles(groups[i]!);
    for (let j = 0; j < kept.length; j++) read.add(kept[j]!);
  }
  for (let i = 0; i < result.files.length; i++) {
    const file = result.files[i]!;
    if (!isInstalledPackageFile(file)) read.add(file);
  }
  const stamps: Array<[string, number]> = [];
  for (const file of read) stamps.push([file, modifiedAt(file)]);
  routeOwnerInferences.set(cacheKey, {
    stamps,
    tracedFiles: files,
    tracedGroups: groups,
    result,
  });
  return result;
}

function getRouteOwnerInference(
  owner: string,
  resolvedRoot: string,
  root?: string,
): RouteOwnerInference {
  const resolvedOwner = farmSourceSnapshotPathKey(owner);
  const cacheKey = `${resolvedRoot}\n${resolvedOwner}`;
  if (hasActiveFarmSourceSnapshot()) {
    // A build's plans and entries all ask for each owner shared by their routes (a layout), and its
    // files cannot change while the build runs, so their stamps are checked once per build.
    return memoizeInFarmSourceSnapshot(
      "route-owner-inference",
      cacheKey,
      () => getStampedRouteOwnerInference(resolvedOwner, cacheKey, root),
      isFarmBuildSourceSnapshot,
    );
  }
  return getStampedRouteOwnerInference(resolvedOwner, cacheKey, root);
}

/**
 * Islands mode: whether a route that hydrates as one root (a layout around a client provider, or a
 * client page) can wait for an interaction. `owners` are the route modules inside that root, the
 * page and its layouts; every client component they render must be able to wait. Their server
 * output is the root's own, so the slot rule for islands does not apply.
 */
export function inferFarmRouteRootStrategy(owners: string[], root?: string): FarmIslandInference {
  const resolvedRoot = root ? farmSourceSnapshotPathKey(root) : "";
  const ownerResults: RouteOwnerInference[] = [];
  for (const owner of owners) {
    const result = getRouteOwnerInference(owner, resolvedRoot, root);
    if (result.missingReason !== undefined) {
      return { strategy: null, files: [], reason: result.missingReason };
    }
    ownerResults.push(result);
  }
  for (const result of ownerResults) {
    if (result.declared) {
      return { strategy: null, files: [], declared: true };
    }
  }
  const files: string[] = [];
  for (const result of ownerResults) {
    files.push(...result.files);
    if (result.cannotWait) {
      return { strategy: null, files, reason: result.loadReason };
    }
  }
  return { strategy: "interaction", files };
}

const NODE_MODULES = "node_modules";
const NODE_MODULES_SEGMENT = `${path.sep}${NODE_MODULES}${path.sep}`;

/**
 * Whether a segment of `file` is `node_modules`. A route root's inference reads thousands of files
 * (an icon barrel), once per route, so this matches substrings instead of splitting each path.
 */
function isInstalledPackageFile(file: string): boolean {
  return (
    file.includes(NODE_MODULES_SEGMENT) ||
    file.startsWith(`${NODE_MODULES}${path.sep}`) ||
    file.endsWith(`${path.sep}${NODE_MODULES}`) ||
    file === NODE_MODULES
  );
}

function inferRouteOwner(owner: string, root?: string): RouteOwnerInference {
  const rendered = collectFarmRenderedClientModules(owner, root);
  if (!rendered) {
    return {
      missingReason: `${path.basename(owner)}: its client components could not be listed`,
      files: [],
    };
  }
  // A module that declares its strategy decides it, as it does for an island.
  for (const module of rendered) {
    let source: string | null = null;
    try {
      source = fs.readFileSync(module, "utf8");
    } catch {}
    if (getIslandStrategyExport(source) !== null) return { declared: true, files: [] };
  }
  const files: string[] = [];
  for (const module of rendered) {
    const result = inferFarmIslandStrategy(module, root);
    files.push(...result.files);
    if (!result.strategy) return { cannotWait: true, loadReason: result.reason, files };
  }
  return { files };
}

/**
 * The hydration strategy of a route's root: the strategies its page and layouts declare, when they
 * agree. In islands mode, when none declares one, a route that hydrates as one root (its page is a
 * client component, or a layout on it hydrates, such as a client provider) waits for an
 * interaction when every client component inside that root can (RFC 0003, section 11). The client
 * route table, the server's choice of entry and `farm dev` all read this.
 */
export function resolveFarmRouteRootStrategy(
  route: { modulePath: string; pattern: string; directory?: string },
  page: { shouldHydrate: boolean; islandStrategy: FarmIslandStrategy | null },
  layouts: Array<{
    pattern: string;
    modulePath: string;
    shouldHydrate: boolean;
    hasIsolatedClientBoundaries: boolean;
    islandStrategy: FarmIslandStrategy | null;
  }>,
  root: string,
  islandsMode: boolean,
): FarmIslandStrategy {
  const directory = route.directory ?? route.pattern;
  const matched: typeof layouts = [];
  let declared = page.islandStrategy;
  let layoutHydrates = false;
  for (const layout of layouts) {
    if (!layout.shouldHydrate && !layout.hasIsolatedClientBoundaries) continue;
    if (!routeBoundaryCoversDirectory(layout.pattern, directory)) continue;
    matched.push(layout);
    if (layout.shouldHydrate) layoutHydrates = true;
    if (layout.islandStrategy) {
      declared = declared && declared !== layout.islandStrategy ? "load" : layout.islandStrategy;
    }
  }
  // The plans report "load" for a hydrating module that declares nothing, so whether anything is
  // declared is read from the root's modules below.
  const combined = declared ?? "load";
  if (!islandsMode || (!page.shouldHydrate && !layoutHydrates)) return combined;
  const owners = [route.modulePath];
  if (layoutHydrates) {
    // Only a layout root needs its server ancestors. Replay the known matches
    // in layout order so each directory is checked at most once.
    let next = 0;
    for (const layout of layouts) {
      if (layout.shouldHydrate || layout.hasIsolatedClientBoundaries) {
        if (layout !== matched[next]) continue;
        next++;
      } else if (!routeBoundaryCoversDirectory(layout.pattern, directory)) continue;
      owners.push(layout.modulePath);
    }
  }
  const inference = inferFarmRouteRootStrategy(owners, root);
  if (inference.declared) return combined;
  return inference.strategy ?? "load";
}
