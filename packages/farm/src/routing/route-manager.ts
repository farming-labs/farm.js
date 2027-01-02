import type { FarmSearchPreserveRoute } from "../client/search-preserve-routes";
import {
  readFarmServerComponentsConfig,
  resolveFarmServerComponentsMode,
} from "../server-components-mode";
import { getFarmServerTreeLayoutPatterns } from "./layout-selector";
import {
  compileFarmDevModule,
  getLoadedFarmDevModuleServer,
  loadFarmDevModule,
} from "../dev-module";
import type {
  FarmConfig,
  ParsedRoute,
  RouteModule,
  RouteSegment,
  LayoutModule,
  SSGCollectionResult,
} from "../types";
import {
  parseRoutePath,
  matchRoute,
  matchRouteParts,
  matchRoutePrefixParts,
  splitRoutePath,
  resolveAppPath,
  globFiles,
  logger,
  toRootRelativeUrlPath,
  toViteModuleId,
} from "../utils";
import {
  collectSSGPages,
  resolveRouteRenderingConfigFromFile,
  type PrerenderRuleSelection,
} from "../ssg";
import type {
  ProgrammaticPageRoute,
  ProgrammaticLayoutRoute,
  ProgrammaticRedirectRoute,
  ProgrammaticRouteSearchClientOptions,
} from "../routes";
import {
  createProgrammaticRouteModuleId,
  getProgrammaticRouteSearchClientOptions,
  normalizeProgrammaticRoutePath,
  parseProgrammaticRouteModuleId,
  parseProgrammaticRoutePath,
  trackProgrammaticRouteSources,
} from "../routes-shared";
import {
  createEvaluatedRouteGraph,
  mergeProgrammaticClientRoutes,
  resolveProgrammaticClientRoutes,
  type ProgrammaticClientRoutes,
} from "../programmatic-routes-client";
import { loadProgrammaticRouteManifests } from "../routes.server";
import {
  createFarmMarkdownRouteModuleFromFile,
  isFarmMarkdownPageFile,
  loadFarmMdxComponents,
  resolveFarmMdxComponentsModulePath,
  resolveMdxConfig,
} from "../app-markdown";
import fs from "fs";
import path from "path";
import type { ViteDevServer } from "vite";
import {
  describeIgnoredAppRouteFile,
  scanAppRouteFiles,
  type IgnoredAppRouteFileKind,
} from "./scan-app-dir";
import { toFileModuleUrl } from "../utils/file-module";
import {
  enforceFarmIsolatedHydrationRouteBudget,
  getClientModuleHydrationPlan,
  getClientModuleHydrationPlanKey,
  createMarkdownPageHydrationPlanner,
  getFarmClientHydrationPlanOptions,
  usesFarmServerTree,
  getClientModuleMetadata,
  getInstalledPackageDirectory,
  isFarmClientModulePlanUnchanged,
  isFarmServerModulePlanUnchanged,
  resolveFarmIsolatedClientHydrationMode,
  traceFarmSourceReadGroups,
  withFarmSourceSnapshot,
  type ClientModuleHydrationPlan,
  type IsolatedClientBoundaryReference,
} from "../utils/client-component";
import {
  RouteHydrationPlanDiskCache,
  computeRouteHydrationPlanEnvHash,
} from "../utils/route-hydration-plan-cache";
import { trackFarmWrittenClientReferences } from "../islands-package-references";
import { getIntegrationProviders, providerSupportsIslands } from "../integrations";
import type { MetadataImageKind } from "../metadata";
import type { FarmIslandStrategy } from "../island";
import type { FarmRendererServerModule } from "../renderer";
import { createFarmRouteRenderPlan, type FarmRouteRenderPlan } from "../navigation/render-plan";
import { getFarmAppDirectories, getFarmSourceRoots, type FarmSourceRoot } from "../layers";
import { resolveFarmNotFoundComponentPath } from "../not-found";
import {
  inspectStaticMetadataImage,
  isStaticMetadataImageFile,
  type StaticMetadataImageInfo,
} from "../static-metadata-image";
import {
  getFarmRouteRuntimeConfig,
  mergeFarmRouteRuntimeConfigs,
  normalizeFarmRouteRuntimeConfig,
  resolveFarmRouteRuleRuntimeConfig,
  resolveFarmRouteRuntimeConfig,
  type FarmRouteRuntimeConfig,
  type ResolvedFarmRouteRuntimeConfig,
} from "../route-runtime";
import {
  extractStaticRouteModuleConfig,
  type StaticRouteModuleConfigResult,
} from "./static-route-config";
import {
  localizeFarmHref,
  localizeFarmPathname,
  resolveFarmLocalePath,
  stripFarmLocaleFromPathname,
} from "../i18n/routing";
import type { ResolvedFarmI18nConfig } from "../i18n/types";
import { applyFarmBasePath, stripFarmBasePath } from "../base-path";
import { appendFarmRedirectQuery } from "../redirect-query";
import { encodeConfigRouteSegment } from "../plugins/route-pattern";
import { createRouteSlotContainerId, parseRouteSlotFile } from "./route-slots";
import {
  runWithLatestPackageClientBoundaryCache,
  runWithPackageClientBoundaryCacheFile,
} from "../utils/package-client-boundary-cache";
import {
  FarmSourceSnapshotStore,
  getFarmSourceStamp,
  withFarmSourceSnapshotAside,
} from "../utils/source-snapshot";
import {
  createRouteDirectoryPattern,
  formatRouteSegment,
  getRouteDirectoryDepth,
  getRouteFolderScope,
  isInRouteFolderScope,
  routeBoundaryCoversDirectory,
  type RouteFolderScope,
} from "./route-groups";
import {
  getFarmRendererComponentExtensions,
  isReactRenderer,
  type FarmRenderer,
} from "../renderer";
import type { ApplicationMetadataRouteKind } from "../metadata-route";
import { resolveFarmRendererRoutes } from "./renderer-routes";
import { setFarmRendererHydrationScope } from "../utils/renderer-hydration";
import type { FarmRendererHydration } from "../renderer";
import {
  AmbiguousRouteError,
  assertUniqueRouteParameters,
  compareRouteSpecificity,
  getRoutePatternShape,
  type RouteSegmentSpecificity,
} from "./specificity";

/**
 * A config whose renderer is resolved: `renderer: false` has become the internal no-renderer
 * descriptor, so runtime code always reads a `FarmRenderer`.
 */
export type FarmRendererResolvedConfig = Required<FarmConfig> & { renderer: FarmRenderer };

export interface IgnoredRouteFile {
  /** Absolute path of the file. */
  filePath: string;
  kind: IgnoredAppRouteFileKind;
}

// Files already reported, so rediscovery after each route edit does not repeat the warning.
const warnedIgnoredRouteFiles = new Set<string>();

function warnIgnoredRouteFile(
  projectRoot: string,
  source: FarmSourceRoot,
  filePath: string,
  kind: IgnoredAppRouteFileKind,
): void {
  if (warnedIgnoredRouteFiles.has(filePath)) return;
  warnedIgnoredRouteFiles.add(filePath);
  const { reason, action } = describeIgnoredAppRouteFile(kind, source.srcDir);
  const displayPath = path.relative(projectRoot, filePath).split(path.sep).join("/");
  logger.warn(`[Farm.js] ${displayPath} is ignored: ${reason} ${action}`);
}

interface RouteEntry {
  route: ParsedRoute;
  modulePath: string;
  markdownSourcePath?: string;
  /**
   * A page's URL pattern. Layouts, loading and error boundaries use their app
   * directory instead, route groups included (`/(auth)`), because a group adds
   * no URL segment and two of them can share one URL.
   */
  pattern: string;
  /** A page's directory pattern, set only when it differs from `pattern` (route groups). */
  directory?: string;
  source?: "file" | "programmatic";
  sourceRoot: string;
}

/** A layout in nesting order, with the folders that confine it, if any. */
interface OrderedLayoutEntry {
  entry: RouteEntry;
  scope: RouteFolderScope | null;
}

function getRouteEntryDirectory(entry: RouteEntry): string {
  return entry.directory ?? entry.pattern;
}

export interface RouteSlotEntry extends RouteEntry {
  name: string;
  ownerPattern: string;
  /**
   * The owning layout's pattern when route groups make it differ from
   * `ownerPattern` (a URL pattern); slots render into the layout with this pattern.
   */
  ownerDirectory?: string;
  interception: boolean;
  fallback: boolean;
  containerId: string;
}

export interface MatchedRouteSlot {
  name: string;
  ownerPattern: string;
  /** See `RouteSlotEntry.ownerDirectory`. */
  ownerDirectory?: string;
  containerId: string;
  interception: boolean;
  fallback: boolean;
  route: RouteSlotEntry;
  params: Record<string, string>;
}

export interface FarmClientRouteManifest {
  routes: Array<{
    pattern: string;
    /** The page's directory pattern when route groups make it differ from `pattern`. */
    directory?: string;
    modulePath: string;
    shouldHydrate: boolean;
    isClientComponent: boolean;
    islandStrategy: FarmIslandStrategy | null;
    hasIsolatedClientBoundaries?: true;
    isolatedBoundaries?: IsolatedClientBoundaryReference[];
    /** The async page renders as a server tree inside its hydrating layout's root. */
    serverTree?: true;
    renderPlan: FarmRouteRenderPlan;
    suppressedAsyncHydration?: true;
    /** Why an async page's client components could not become islands. */
    suppressedAsyncHydrationReason?: string;
    search?: ProgrammaticRouteSearchClientOptions;
    segments: Array<{
      segment: string;
      isDynamic: boolean;
      isCatchAll?: boolean;
      isOptional?: boolean;
    }>;
  }>;
  layouts: Array<{
    pattern: string;
    modulePath: string;
    shouldHydrate: boolean;
    isClientComponent: boolean;
    islandStrategy: FarmIslandStrategy | null;
    hasIsolatedClientBoundaries?: true;
    isolatedBoundaries?: IsolatedClientBoundaryReference[];
    suppressedAsyncHydration?: true;
    /** Why an async layout's client-side hydration could not become islands. */
    suppressedAsyncHydrationReason?: string;
    /** The browser rebuilds this layout from its server tree, not its module. */
    serverTree?: true;
  }>;
  slots: Array<{
    name: string;
    ownerPattern: string;
    pattern: string;
    modulePath: string;
    containerId: string;
    interception: boolean;
    fallback: boolean;
    shouldHydrate: boolean;
    isClientComponent: boolean;
    segments: RouteEntry["route"]["segments"];
  }>;
}

export function shouldSuggestStaticRenderingForI18n(
  i18n: Pick<ResolvedFarmI18nConfig, "routing" | "detection"> | undefined,
): boolean {
  return (
    !i18n ||
    i18n.routing === "prefix-always" ||
    (i18n.routing === "prefix-except-default" && i18n.detection.every((signal) => signal === "url"))
  );
}

interface MetadataImageEntry extends RouteEntry {
  kind: MetadataImageKind;
  fileName: "opengraph-image" | "twitter-image";
  sourceType: "module" | "static";
  staticInfo?: StaticMetadataImageInfo;
}

export interface ApplicationMetadataRouteEntry extends RouteEntry {
  kind: ApplicationMetadataRouteKind;
  fileName: "sitemap" | "robots" | "manifest" | "llms" | "llms-full";
  outputName: "sitemap.xml" | "robots.txt" | "manifest.webmanifest" | "llms.txt" | "llms-full.txt";
}

interface RedirectEntry {
  route: ParsedRoute;
  pattern: string;
  definition: ProgrammaticRedirectRoute;
}

function getRouteSpecificity(entry: RouteEntry): RouteSegmentSpecificity[] {
  return entry.route.segments.map((segment) => {
    if (!segment.isDynamic) return "static";
    if (!segment.isCatchAll) return "dynamic";
    return segment.isOptional ? "optional-catch-all" : "catch-all";
  });
}

function compareRouteEntries(left: RouteEntry, right: RouteEntry): number {
  return compareRouteSpecificity(getRouteSpecificity(left), getRouteSpecificity(right));
}

/** Files a hydration plan reads as modules (route modules of every renderer and their imports). */
const PLAN_SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const NODE_MODULES_SEGMENT = `${path.sep}node_modules${path.sep}`;

function realPathOutsideNodeModules(target: string): string | null {
  try {
    const real = fs.realpathSync(target);
    return real.includes(NODE_MODULES_SEGMENT) ? null : real;
  } catch {
    return null;
  }
}

/** How many pages past the one that runs Vite compiles at once. */
const COMPILE_AHEAD = 8;

/**
 * Manages route discovery and matching for the Farm.js application
 */
export class RouteManager {
  private config: FarmRendererResolvedConfig;
  private routes: Map<string, RouteEntry> = new Map();
  private staticRoutes: Map<string, RouteEntry> = new Map();
  private dynamicRoutes: RouteEntry[] = [];
  private pageRouteShapes: Map<string, RouteEntry> = new Map();
  private layouts: Map<string, RouteEntry> = new Map();
  private orderedLayouts: OrderedLayoutEntry[] = [];
  private routeSlots: Map<string, RouteSlotEntry> = new Map();
  private routeSlotOwnerSegments: Map<string, ParsedRoute["segments"]> = new Map();
  private loadings: Map<string, RouteEntry> = new Map();
  private errors: Map<string, RouteEntry> = new Map();
  private metadataImages: Map<string, MetadataImageEntry> = new Map();
  private metadataRoutes: Map<string, ApplicationMetadataRouteEntry> = new Map();
  private redirects: Map<string, RedirectEntry> = new Map();
  private programmaticPages: Map<string, ProgrammaticPageRoute> = new Map();
  private programmaticLayouts: Map<string, ProgrammaticLayoutRoute> = new Map();
  private programmaticClientRoutes: ProgrammaticClientRoutes = mergeProgrammaticClientRoutes([]);
  // The not-found page a renderer's `routes()` found: undefined when the renderer has no route
  // rules, so Farm's own `not-found` lookup applies.
  private rendererNotFoundPath: string | null | undefined;
  // The hydration settings each route rule returned, by file.
  private rendererRouteHydration = new Map<string, FarmRendererHydration>();
  private disposeRendererHydration: () => void = () => {};
  // The directories a renderer's route rules scan, and the files they mapped, absolute with `/`
  // separators.
  private rendererRouteDirs: string[] = [];
  private rendererRouteModules = new Set<string>();
  // Next.js route files under an app directory that Farm.js does not read, by absolute path.
  private ignoredRouteFiles: IgnoredRouteFile[] = [];
  private discovery: Promise<void> = Promise.resolve();
  private rendererRuntime?: FarmRendererServerModule;
  private viteServer?: ViteDevServer;
  private packageClientBoundaryCacheFile?: string;
  private clientManifestCache?: {
    projectRoot: string;
    manifest: FarmClientRouteManifest;
    isolatedClientBoundaryModules: ReadonlySet<string>;
    /** The plans of the error and not-found files, which hydrate as pages do. */
    statusPlans: ReadonlyMap<string, ClientModuleHydrationPlan>;
    islandsErrors: string[];
  };
  private reportedIslandsErrors = new Set<string>();
  // Each route module's hydration plan from the last plan, with the source files it read, so a dev
  // replan recomputes only the modules that read an edited file. Every replan used to read and
  // walk every route's import graph again, seconds on a large app, before an edit could update.
  private ownerPlans = new Map<
    string,
    {
      plan: ClientModuleHydrationPlan;
      files: ReadonlySet<string>;
      /** The getClientModuleHydrationPlanKey of a page or layout plan. */
      planKey?: string;
      /** When the plan began reading its files (`Date.now()`), for a computed plan. */
      plannedAt?: number;
    }
  >();
  // Outside the dev server: the size and mtime each source file the last plan read had when it was
  // read, so a production build can tell whether a route module's plan still holds.
  private planStamps = new Map<string, string>();
  private sourceChangeTracking = false;
  // planSourcePath of each file a plan read.
  private planSources = new Map<string, string | null>();
  // The watched paths of the files in a list a plan read whole (a cached package inspection's).
  private planGroupSources = new WeakMap<readonly string[], string[]>();
  // Whether each package directory under `node_modules` a plan read from links to a workspace.
  private linkedPackages = new Map<string, boolean>();
  // The source files plans read through a workspace package's `node_modules` link.
  private linkedSources = new Set<string>();
  // What the plans read, parsed and resolved, kept between dev plans while the files are unchanged.
  private sourceSnapshot?: FarmSourceSnapshotStore;
  // Source files edited since the last plan; null when the next plan must recompute every module.
  private editedSources: Set<string> | null = null;
  // Production builds can extract literal route config exports directly from source without
  // booting Vite's module runner for every route and layout.
  private staticRouteConfigExtraction = false;
  private staticRouteConfigCache = new Map<string, StaticRouteModuleConfigResult>();
  private routeConfigSourceCache = new Map<string, string | undefined>();
  private hydrationPlanCacheFile?: string;
  private hydrationPlanDiskCache?: RouteHydrationPlanDiskCache;
  private restoredPlanFileStamps = new Map<string, string>();

  constructor(config: FarmRendererResolvedConfig, viteServer?: ViteDevServer) {
    this.config = config;
    this.viteServer = viteServer;
    // Record where route definitions are made from the first module the server evaluates, so
    // the client build can keep every module that defines routes out of the browser.
    if (viteServer) trackProgrammaticRouteSources();
  }

  setRendererRuntime(rendererRuntime: FarmRendererServerModule): void {
    this.rendererRuntime = rendererRuntime;
  }

  /**
   * Discover all routes in the app directory.
   *
   * Requests keep matching the current routes until discovery finishes. Discovery awaits file and
   * module reads, and a dev server runs it again for each page or layout a watcher reports, so
   * clearing the tables first answered any request in between with a 404. Discoveries run one at
   * a time, so an older scan never replaces a newer one.
   */
  discoverRoutes(): Promise<void> {
    const discovery = this.discovery
      .catch(() => {})
      .then(async () => {
        const next = new RouteManager(this.config, this.viteServer);
        // Untracked build snapshots persist directory listings for downstream build consumers
        // (type artifacts, API discovery, middleware discovery). Tracked dev snapshots stay
        // unshared so rediscoveries after file creates/deletes always read fresh entries.
        if (!this.sourceChangeTracking && this.sourceSnapshot) {
          next.sourceSnapshot = this.sourceSnapshot;
        }
        await next.discoverInto();
        this.invalidateClientManifest();
        this.routes = next.routes;
        this.staticRoutes = next.staticRoutes;
        this.dynamicRoutes = next.dynamicRoutes;
        this.pageRouteShapes = next.pageRouteShapes;
        this.layouts = next.layouts;
        this.orderedLayouts = next.orderedLayouts;
        this.routeSlots = next.routeSlots;
        this.routeSlotOwnerSegments = next.routeSlotOwnerSegments;
        this.loadings = next.loadings;
        this.errors = next.errors;
        this.metadataImages = next.metadataImages;
        this.metadataRoutes = next.metadataRoutes;
        this.redirects = next.redirects;
        this.programmaticPages = next.programmaticPages;
        this.programmaticLayouts = next.programmaticLayouts;
        this.programmaticClientRoutes = next.programmaticClientRoutes;
        this.rendererNotFoundPath = next.rendererNotFoundPath;
        this.rendererRouteHydration = next.rendererRouteHydration;
        this.rendererRouteDirs = next.rendererRouteDirs;
        this.rendererRouteModules = next.rendererRouteModules;
        this.ignoredRouteFiles = next.ignoredRouteFiles;
        this.recordRendererHydration();
      });
    this.discovery = discovery;
    return discovery;
  }

  /**
   * Hands the client-module reader the renderer's hydration levels for this scan's pages and
   * layouts (`hydration` and route rules on the renderer descriptor).
   */
  private recordRendererHydration(): void {
    this.disposeRendererHydration();
    const renderer = this.config.renderer;
    const routeModules: Array<{
      modulePath: string;
      kind: "page" | "layout";
      hydration?: FarmRendererHydration;
    }> = [];
    for (const [kind, entries] of [
      ["page", this.routes.values()],
      ["layout", this.layouts.values()],
    ] as const) {
      for (const entry of entries) {
        if (entry.source === "programmatic") continue;
        routeModules.push({
          modulePath: entry.modulePath,
          kind,
          hydration: this.rendererRouteHydration.get(entry.modulePath),
        });
      }
    }
    this.disposeRendererHydration = setFarmRendererHydrationScope(
      getFarmSourceRoots(this.config).map((source) => source.root),
      renderer,
      routeModules,
    );
  }

  /**
   * Next.js route files (a nested `not-found`, `global-error`, `template`, or a `route.ts` outside
   * `app/api/`) the last discovery found and Farm.js does not read.
   */
  getIgnoredRouteFiles(): readonly IgnoredRouteFile[] {
    return this.ignoredRouteFiles;
  }

  /**
   * The not-found page a renderer's `routes()` mapped, null when it mapped none, or undefined when
   * the renderer has no route rules and Farm looks for `src/app/not-found.*` itself.
   */
  getRendererNotFoundPath(): string | null | undefined {
    return this.rendererNotFoundPath;
  }

  /**
   * Whether `file` is under a directory a renderer's route rules scan, where adding or removing a
   * file can change the routes.
   */
  isRendererRouteFile(file: string): boolean {
    if (this.rendererRouteDirs.length === 0) return false;
    const normalized = file.replace(/\\/g, "/");
    return this.rendererRouteDirs.some((dir) => normalized.startsWith(`${dir}/`));
  }

  /**
   * Whether `file` is a page, layout, loading, error or not-found file a renderer's route rules
   * mapped, where an edit can change what the route renders or whether it hydrates.
   */
  isRendererRouteModule(file: string): boolean {
    return (
      this.rendererRouteModules.size > 0 && this.rendererRouteModules.has(file.replace(/\\/g, "/"))
    );
  }

  /** Fill this manager's empty route tables. Only a fresh manager made by discoverRoutes runs it. */
  private async discoverInto(): Promise<void> {
    const programmaticClientRoutes: ProgrammaticClientRoutes[] = [];
    for (const source of getFarmSourceRoots(this.config)) {
      await this.discoverFileRoutes(source);
      await this.discoverProgrammaticRoutes(source, programmaticClientRoutes);
    }
    this.programmaticClientRoutes = mergeProgrammaticClientRoutes(programmaticClientRoutes);

    for (const slot of this.routeSlots.values()) {
      if (slot.interception && !this.pageRouteShapes.has(getRoutePatternShape(slot.pattern))) {
        throw new AmbiguousRouteError(
          `Intercepting route slot "${slot.name}" targets "${slot.pattern}", but no canonical page exists for that URL`,
        );
      }
    }

    this.routes = new Map(
      Array.from(this.routes.entries()).sort(([, left], [, right]) =>
        compareRouteEntries(left, right),
      ),
    );
    this.staticRoutes = new Map();
    this.dynamicRoutes = [];
    for (const routeEntry of this.routes.values()) {
      if (routeEntry.route.segments.some((segment) => segment.isDynamic)) {
        this.dynamicRoutes.push(routeEntry);
      } else {
        const key = routeEntry.route.segments.map((segment) => segment.segment).join("\0");
        if (!this.staticRoutes.has(key)) {
          this.staticRoutes.set(key, routeEntry);
        }
      }
    }
    this.metadataRoutes = new Map(
      Array.from(this.metadataRoutes.entries()).sort(([, left], [, right]) =>
        compareRouteEntries(left, right),
      ),
    );
    // Directory depth, groups included, so `(auth)/layout` nests inside the root
    // layout it shares a URL with. Without groups this is the URL depth.
    this.orderedLayouts = Array.from(this.layouts.values())
      .sort(
        (left, right) =>
          getRouteDirectoryDepth(left.pattern) - getRouteDirectoryDepth(right.pattern),
      )
      .map((entry) => ({ entry, scope: getRouteFolderScope(entry.pattern) }));
    for (const slot of this.routeSlots.values()) {
      if (!this.routeSlotOwnerSegments.has(slot.ownerPattern)) {
        this.routeSlotOwnerSegments.set(
          slot.ownerPattern,
          parseRoutePath(`${slot.ownerPattern}/page.tsx`).segments,
        );
      }
    }

    // Silent discovery - only log if verbose mode enabled
    if (process.env.FARM_VERBOSE) {
      logger.info(
        `Discovered ${this.routes.size} pages, ${this.layouts.size} layouts, and ${this.metadataRoutes.size} metadata routes`,
      );
    }

    if (process.env.FARM_VERBOSE) {
      this.logRoutes();
    }
  }

  /**
   * Find matching route for a given URL path
   */
  matchRoute(
    pathname: string,
    options: {
      interceptFrom?: string;
    } = {},
  ): {
    route: RouteEntry | null;
    params: Record<string, string>;
    layouts: RouteEntry[];
    slots: MatchedRouteSlot[];
  } {
    // Remove trailing slash except for root
    const routePathname = this.toRoutePathname(pathname);
    const normalizedPath = routePathname === "/" ? "/" : routePathname.replace(/\/$/, "");
    const pathParts = splitRoutePath(normalizedPath);
    // Production looks a static route up by its exact path, so a path with an empty segment
    // (`//about`, `/console//about`, `//`) reaches no static route; only dynamic routes,
    // matched segment by segment, skip the empty segment.
    const trimmedPathname = routePathname.replace(/\/+$/, "");
    const hasEmptySegment =
      trimmedPathname.includes("//") || (trimmedPathname === "" && routePathname.length > 1);
    // Find matching page route
    let matchedRoute: RouteEntry | null = null;
    let params: Record<string, string> = {};

    if (!hasEmptySegment) {
      const staticMatch = this.getStaticRoute(pathParts);
      if (staticMatch) {
        matchedRoute = staticMatch;
      }
    }

    if (!matchedRoute) {
      const dynamicMatch = this.matchDynamicRoute(pathParts);
      if (dynamicMatch) {
        matchedRoute = dynamicMatch.route;
        params = dynamicMatch.params;
      }
    }

    // Find all matching layouts (from root to specific)
    const layouts = this.findMatchingLayouts(pathParts, matchedRoute);
    const slots = this.findMatchingRouteSlots(normalizedPath, pathParts, options.interceptFrom);

    return {
      route: matchedRoute,
      params,
      layouts,
      slots,
    };
  }

  /**
   * Get all registered routes
   */
  getRoutes(): Map<string, RouteEntry> {
    return new Map(this.routes);
  }

  /**
   * The pages whose programmatic definition declares `search.preserve`, for Farm links to carry
   * those params from the current URL. Read from the evaluated routes files, without planning.
   */
  getSearchPreserveRoutes(): FarmSearchPreserveRoute[] {
    const routes: FarmSearchPreserveRoute[] = [];
    for (const entry of this.routes.values()) {
      const preserve = getProgrammaticRouteSearchClientOptions(
        this.programmaticPages.get(entry.modulePath)?.search,
      )?.preserve;
      if (!preserve?.length) continue;
      routes.push({
        pattern: entry.pattern,
        segments: entry.route.segments.map((seg) => ({
          segment: seg.segment,
          isDynamic: seg.isDynamic,
          isCatchAll: seg.isCatchAll,
          isOptional: seg.isOptional,
        })),
        search: { preserve: [...preserve] },
      });
    }
    return routes;
  }

  /**
   * Get all registered layouts
   */
  getLayouts(): Map<string, RouteEntry> {
    return new Map(this.layouts);
  }

  getRouteSlots(): Map<string, RouteSlotEntry> {
    return new Map(this.routeSlots);
  }

  /** The layouts that wrap a registered page, root first. */
  getRouteLayouts(pattern: string): RouteEntry[] {
    const routeEntry = this.routes.get(pattern);
    return routeEntry ? this.findMatchingLayouts(splitRoutePath(pattern), routeEntry) : [];
  }

  /**
   * @internal Allow production builds to extract literal route config exports statically from
   * source files instead of booting the Vite module runner for every page and layout.
   */
  enableStaticRouteConfigExtraction(): void {
    this.staticRouteConfigExtraction = true;
  }

  /** @internal Seed a pre-read route module source so config/SSG inspection avoids re-reading it. */
  seedRouteConfigSource(modulePath: string, source: string): void {
    if (this.staticRouteConfigExtraction) {
      this.routeConfigSourceCache.set(modulePath, source);
    }
  }

  /** @internal Read a route module's source, reusing the build's snapshot and config cache. */
  async readRouteSourceForConfig(modulePath: string): Promise<string | undefined> {
    if (
      modulePath.includes("?") ||
      this.programmaticPages.has(modulePath) ||
      this.programmaticLayouts.has(modulePath)
    ) {
      return undefined;
    }

    if (this.staticRouteConfigExtraction && this.routeConfigSourceCache.has(modulePath)) {
      return this.routeConfigSourceCache.get(modulePath);
    }

    const resolvedPath = path.resolve(modulePath);
    const snapshotSource = this.sourceSnapshot?.peekSource(resolvedPath);
    if (snapshotSource !== undefined) {
      if (this.staticRouteConfigExtraction) {
        this.routeConfigSourceCache.set(modulePath, snapshotSource);
      }
      return snapshotSource;
    }

    const source = await fs.promises.readFile(modulePath, "utf8").catch(() => undefined);
    if (this.staticRouteConfigExtraction) {
      this.routeConfigSourceCache.set(modulePath, source);
    }
    return source;
  }

  /**
   * @internal Load a route or layout module's config exports, extracting literal exports
   * statically in production builds when provably equivalent and falling back to Vite evaluation
   * for dynamic configs or `getStaticPaths`/`generateStaticParams`.
   */
  async loadRouteConfigModule(
    modulePath: string,
    options?: { kind?: "page" | "layout"; needStaticPaths?: boolean },
  ): Promise<{ module: RouteModule; source?: string }> {
    const kind = options?.kind ?? "page";
    const literal = await this.readLiteralRouteConfig(modulePath, options?.needStaticPaths);
    if (literal) return literal;

    const loaded =
      kind === "layout"
        ? ((await this.loadLayoutModule(modulePath)) as unknown as RouteModule)
        : await this.loadRouteModule(modulePath);
    return { module: loaded };
  }

  /** The config a route file writes as literals, or `undefined` when its module has to run. */
  private async readLiteralRouteConfig(
    modulePath: string,
    needStaticPaths?: boolean,
  ): Promise<{ module: RouteModule; source?: string } | undefined> {
    if (
      !this.staticRouteConfigExtraction ||
      this.programmaticPages.has(modulePath) ||
      this.programmaticLayouts.has(modulePath)
    ) {
      return undefined;
    }
    const source = await this.readRouteSourceForConfig(modulePath);
    if (source === undefined) return undefined;

    let extracted = this.staticRouteConfigCache.get(modulePath);
    if (!extracted) {
      extracted = extractStaticRouteModuleConfig(modulePath, source);
      this.staticRouteConfigCache.set(modulePath, extracted);
    }
    if (extracted.status !== "resolved" || (needStaticPaths && extracted.hasStaticPathsExport)) {
      return undefined;
    }
    return { module: extracted.config as RouteModule, source };
  }

  /** Compiles a page that `loadRouteConfigModule` loads soon, unless its config is all literals. */
  private async compileRouteConfigModule(
    modulePath: string,
    needStaticPaths: boolean,
  ): Promise<void> {
    if (
      !this.viteServer ||
      this.programmaticPages.has(modulePath) ||
      isFarmMarkdownPageFile(modulePath) ||
      (await this.readLiteralRouteConfig(modulePath, needStaticPaths))
    ) {
      return;
    }
    await compileFarmDevModule(this.viteServer, modulePath);
  }

  /** Resolve route rules, inherited layouts, and the page export in precedence order. */
  async resolveRouteRuntimeConfig(
    pattern: string,
    options?: {
      routeModule?: RouteModule;
      layoutConfigCache?: Map<string, FarmRouteRuntimeConfig>;
    },
  ): Promise<ResolvedFarmRouteRuntimeConfig> {
    const routeEntry = this.routes.get(pattern);
    if (!routeEntry) {
      throw new Error(`Cannot resolve runtime configuration for unknown route "${pattern}"`);
    }

    const inherited = resolveFarmRouteRuleRuntimeConfig(pattern, this.config.routeRules);
    const layouts = this.findMatchingLayouts(splitRoutePath(pattern), routeEntry);
    const layoutConfigs: FarmRouteRuntimeConfig[] = [];

    for (const layout of layouts) {
      let normalizedLayoutConfig = options?.layoutConfigCache?.get(layout.modulePath);
      if (!normalizedLayoutConfig) {
        const { module: layoutModule } = await this.loadRouteConfigModule(layout.modulePath, {
          kind: "layout",
        });
        normalizedLayoutConfig = normalizeFarmRouteRuntimeConfig(
          getFarmRouteRuntimeConfig(layoutModule),
          `Layout "${layout.pattern}"`,
        );
        options?.layoutConfigCache?.set(layout.modulePath, normalizedLayoutConfig);
      }
      layoutConfigs.push(normalizedLayoutConfig);
    }

    const routeModule =
      options?.routeModule ?? (await this.loadRouteConfigModule(routeEntry.modulePath)).module;
    const routeConfig = normalizeFarmRouteRuntimeConfig(
      getFarmRouteRuntimeConfig(routeModule),
      `Route "${pattern}"`,
    );

    return resolveFarmRouteRuntimeConfig(
      mergeFarmRouteRuntimeConfigs(inherited, ...layoutConfigs, routeConfig),
      `Route "${pattern}"`,
    );
  }

  /**
   * Get all route-level loading boundaries.
   */
  getLoadings(): Map<string, RouteEntry> {
    return new Map(this.loadings);
  }

  /**
   * Get all route-level error boundaries.
   */
  getErrors(): Map<string, RouteEntry> {
    return new Map(this.errors);
  }

  getMetadataImages(): Map<string, MetadataImageEntry> {
    return new Map(this.metadataImages);
  }

  getMetadataRoutes(): Map<string, ApplicationMetadataRouteEntry> {
    return new Map(this.metadataRoutes);
  }

  getRedirects(): ProgrammaticRedirectRoute[] {
    return Array.from(this.redirects.values()).map((entry) => entry.definition);
  }

  matchRedirect(
    pathname: string,
    search = "",
  ): {
    redirect: ProgrammaticRedirectRoute;
    destination: string;
    statusCode: number;
    params: Record<string, string>;
  } | null {
    const i18n = this.getI18nConfig();
    const localeMatch = i18n ? resolveFarmLocalePath(pathname, i18n) : undefined;
    const routePathname = localeMatch?.pathname || this.toRoutePathname(pathname);
    const normalizedPath = routePathname === "/" ? "/" : routePathname.replace(/\/$/, "");
    const urlParts = splitRoutePath(normalizedPath);
    // A literal first segment that is not this path's cannot match. Root redirects and
    // parameter or catch-all heads are still tested, and the first real match still wins.
    const head = urlParts[0];

    for (const redirectEntry of this.redirects.values()) {
      const first = redirectEntry.route.segments[0];
      if (first && !first.isDynamic && first.segment !== head) continue;
      const match = matchRouteParts(urlParts, redirectEntry.route.segments);
      if (!match.matches) continue;

      const statusCode =
        redirectEntry.definition.statusCode || (redirectEntry.definition.permanent ? 308 : 307);

      return {
        redirect: redirectEntry.definition,
        destination: appendFarmRedirectQuery(
          this.localizeRedirectDestination(
            interpolateRedirectDestination(
              redirectEntry.definition.destination,
              match.params,
              getCatchAllParamSegments(redirectEntry.route.segments, urlParts),
            ),
            localeMatch?.locale,
          ),
          search,
        ),
        statusCode,
        params: match.params,
      };
    }

    return null;
  }

  /**
   * Return the nearest matching loading boundary for a pathname. Pass the page
   * `matchRoute` selected when it is known (`null` for none); otherwise the page is
   * matched only if a boundary inside a route group needs it.
   */
  getMatchingLoading(pathname: string, route?: RouteEntry | null): RouteEntry | null {
    return this.findBoundaries(this.toRoutePathname(pathname), this.loadings, route)[0] ?? null;
  }

  /**
   * Return the nearest matching error boundary for a pathname. `route` works as it
   * does for `getMatchingLoading`.
   */
  getMatchingError(pathname: string, route?: RouteEntry | null): RouteEntry | null {
    return this.getMatchingErrors(pathname, route)[0] ?? null;
  }

  /** Every matching error boundary, nearest first: one above renders when a nearer one fails. */
  getMatchingErrors(pathname: string, route?: RouteEntry | null): RouteEntry[] {
    return this.findBoundaries(this.toRoutePathname(pathname), this.errors, route);
  }

  matchMetadataImage(pathname: string): {
    image: MetadataImageEntry;
    params: Record<string, string>;
    pagePath: string;
  } | null {
    const routePathname = this.toRoutePathname(pathname);
    const normalizedPath = routePathname === "/" ? "/" : routePathname.replace(/\/$/, "");
    const suffix = getMetadataImageSuffix(normalizedPath);
    if (!suffix) return null;

    const pagePath = normalizedPath.slice(0, -suffix.fileName.length - 1) || "/";

    for (const imageEntry of this.metadataImages.values()) {
      if (imageEntry.kind !== suffix.kind) continue;

      const match = matchRoute(pagePath, imageEntry.route.segments);
      if (!match.matches) continue;

      return {
        image: imageEntry,
        params: match.params,
        pagePath,
      };
    }

    return null;
  }

  matchMetadataRoute(pathname: string): {
    metadata: ApplicationMetadataRouteEntry;
    params: Record<string, string>;
    routePath: string;
  } | null {
    const routePathname = this.toRoutePathname(pathname);
    const normalizedPath = routePathname === "/" ? "/" : routePathname.replace(/\/$/, "");
    const suffix = getApplicationMetadataRouteSuffix(normalizedPath);
    if (!suffix) return null;

    const routePath = normalizedPath.slice(0, -suffix.outputName.length - 1) || "/";
    for (const metadata of this.metadataRoutes.values()) {
      if (metadata.kind !== suffix.kind) continue;
      const match = matchRoute(routePath, metadata.route.segments);
      if (!match.matches) continue;
      return { metadata, params: match.params, routePath };
    }

    return null;
  }

  getMatchingMetadataRoute(
    pathname: string,
    kind: ApplicationMetadataRouteKind,
  ): {
    metadata: ApplicationMetadataRouteEntry;
    params: Record<string, string>;
    routePath: string;
  } | null {
    const routePathname = this.toRoutePathname(pathname);
    const normalizedPath = routePathname === "/" ? "/" : routePathname.replace(/\/$/, "");
    const pathSegments = normalizedPath.split("/").filter(Boolean);
    let bestMatch: {
      metadata: ApplicationMetadataRouteEntry;
      params: Record<string, string>;
      routePath: string;
    } | null = null;

    for (const metadata of this.metadataRoutes.values()) {
      if (metadata.kind !== kind || metadata.route.segments.length > pathSegments.length) continue;
      const routePath =
        metadata.route.segments.length === 0
          ? "/"
          : `/${pathSegments.slice(0, metadata.route.segments.length).join("/")}`;
      const match = matchRoute(routePath, metadata.route.segments);
      if (!match.matches) continue;
      if (!bestMatch || metadata.route.segments.length > bestMatch.metadata.route.segments.length) {
        bestMatch = { metadata, params: match.params, routePath };
      }
    }

    return bestMatch;
  }

  resolveMetadataRoutePath(
    metadata: ApplicationMetadataRouteEntry,
    params: Record<string, string> = {},
  ): string {
    const routePath = routeSegmentsToPath(metadata.route.segments, params);
    return routePath === "/" ? `/${metadata.outputName}` : `${routePath}/${metadata.outputName}`;
  }

  getMatchingMetadataImage(
    pathname: string,
    kind: MetadataImageKind,
  ): {
    image: MetadataImageEntry;
    params: Record<string, string>;
  } | null {
    const routePathname = this.toRoutePathname(pathname);
    const normalizedPath = routePathname === "/" ? "/" : routePathname.replace(/\/$/, "");
    const pathSegments = normalizedPath.split("/").filter(Boolean);
    let bestMatch: {
      image: MetadataImageEntry;
      params: Record<string, string>;
    } | null = null;

    for (const imageEntry of this.metadataImages.values()) {
      if (imageEntry.kind !== kind) continue;
      if (imageEntry.route.segments.length > pathSegments.length) continue;

      const candidatePath =
        imageEntry.route.segments.length === 0
          ? "/"
          : `/${pathSegments.slice(0, imageEntry.route.segments.length).join("/")}`;
      const match = matchRoute(candidatePath, imageEntry.route.segments);
      if (!match.matches) continue;

      if (!bestMatch || imageEntry.route.segments.length > bestMatch.image.route.segments.length) {
        bestMatch = {
          image: imageEntry,
          params: match.params,
        };
      }
    }

    return bestMatch;
  }

  resolveMetadataImagePath(image: MetadataImageEntry, params: Record<string, string> = {}): string {
    const pagePath = routeSegmentsToPath(image.route.segments, params);
    const imagePath = pagePath === "/" ? `/${image.fileName}` : `${pagePath}/${image.fileName}`;
    return image.staticInfo ? `${imagePath}?v=${image.staticInfo.hash}` : imagePath;
  }

  /**
   * Generate the compiled route decisions consumed by SPA navigation.
   * Requests still fetch route data, but never inspect component source.
   */
  generateClientManifest(projectRoot: string = this.config.root): FarmClientRouteManifest {
    const normalizedProjectRoot = path.resolve(projectRoot);
    if (this.clientManifestCache?.projectRoot === normalizedProjectRoot) {
      return this.clientManifestCache.manifest;
    }
    const cacheFile = this.packageClientBoundaryCacheFile;
    // One plan reads each shared module once, however many routes import it.
    const compute = () => {
      try {
        return withFarmSourceSnapshot(
          () => this.computeClientManifest(normalizedProjectRoot),
          this.sourceSnapshot,
        );
      } catch (error) {
        // A plan that failed partway read some edits and kept the plans of the route modules it
        // did not reach, so what it read no longer tells what changed since the last plan that
        // finished: the next one recomputes every route module.
        this.forgetSourceReads();
        throw error;
      }
    };
    return cacheFile ? runWithPackageClientBoundaryCacheFile(cacheFile, compute) : compute();
  }

  /**
   * @internal The dev server reports every watched change (`noteSourceChange`), so a replan can
   * reuse the plan of each route module that read none of the edited files. Without tracking,
   * every plan recomputes every module.
   */
  trackSourceChanges(): void {
    this.sourceChangeTracking = true;
    this.sourceSnapshot ??= new FarmSourceSnapshotStore();
  }

  /**
   * @internal A production build edits no source while it runs, so what the plan reads, parses and
   * resolves as the app initializes stays valid for the build's later analyses of the same modules:
   * the route tables' plans and the bundles' package import rewrites (takeBuildSourceSnapshot).
   */
  keepBuildSourceSnapshot(): void {
    if (this.sourceChangeTracking) return;
    this.sourceSnapshot ??= new FarmSourceSnapshotStore(false);
  }

  /**
   * @internal Reads the snapshot keepBuildSourceSnapshot kept without handing ownership away, so
   * discovery, type generation, and build entry prep can share cached directory listings and files.
   */
  peekBuildSourceSnapshot(): FarmSourceSnapshotStore | undefined {
    if (this.sourceChangeTracking) return undefined;
    return this.sourceSnapshot;
  }

  /**
   * @internal Hands the snapshot keepBuildSourceSnapshot kept to the build, which clears it once
   * its bundles are written; later plans start without one. Undefined on the dev server.
   */
  takeBuildSourceSnapshot(): FarmSourceSnapshotStore | undefined {
    if (this.sourceChangeTracking) return undefined;
    const store = this.sourceSnapshot;
    this.sourceSnapshot = undefined;
    return store;
  }

  /**
   * @internal A watched file changed. An edit to a script narrows the next replan to the route
   * modules that read it; a script added or removed (where an import may now resolve), or a
   * changed JSON file (a package manifest or tsconfig paths), replans everything. Other files
   * (stylesheets, Markdown, assets) are not read by plans.
   */
  noteSourceChange(file: string, event: "create" | "update" | "delete"): void {
    // Declarations (Farm writes src/farm.d.ts as the server starts) are never read as modules.
    if (file.endsWith(".d.ts")) return;
    if (PLAN_SOURCE.test(file)) {
      if (event === "update") {
        this.editedSources?.add(path.resolve(file));
        return;
      }
    } else if (!/\.jsonc?$/.test(file)) {
      return;
    }
    this.forgetSourceReads();
  }

  /** Forgets what plans read, so the next plan recomputes every route module. */
  private forgetSourceReads(): void {
    this.editedSources = null;
    this.sourceSnapshot?.clear();
    this.planSources.clear();
    this.planGroupSources = new WeakMap();
    this.linkedPackages.clear();
    this.linkedSources.clear();
    this.staticRouteConfigCache.clear();
    this.routeConfigSourceCache.clear();
  }

  /**
   * @internal Whether an edit to `file` leaves the current plan as it is (isPlanNeutralEdit). The
   * next replan reads it again (the watcher reported it).
   */
  isEditPlanNeutral(file: string): boolean {
    // Declarations (Farm writes src/farm.d.ts as the server starts) are never read as modules.
    if (file.endsWith(".d.ts")) return true;
    if (!this.sourceChangeTracking || !this.editedSources || !this.clientManifestCache) {
      return false;
    }
    const resolved = path.resolve(file);
    return this.isPlanNeutralEdit(resolved, this.sourceSnapshot?.peekSource(resolved));
  }

  /**
   * Whether an edit to `file`, which the last plan read as `previous`, leaves every plan as it was:
   * a client module whose directive, island and hydrate exports, export shape and imports the edit
   * kept, or a server module whose imports, exports and uses of what it imports the edit kept (its
   * markup text, attributes and logic changed). A workspace package's file is read through its
   * `node_modules` link as well, where its imports resolve from another path, so it replans.
   */
  private isPlanNeutralEdit(file: string, previous: string | undefined): boolean {
    if (previous === undefined) return false;
    // Reuse what the plans parsed and resolved; no plan reads the previous text again, so keep
    // its parses out of the snapshot.
    return withFarmSourceSnapshotAside(
      this.sourceSnapshot,
      () =>
        isFarmClientModulePlanUnchanged(file, previous) ||
        (!file.includes(NODE_MODULES_SEGMENT) &&
          !this.linkedSources.has(file) &&
          isFarmServerModulePlanUnchanged(file, previous)),
    );
  }

  /**
   * A route module's plan: the last one when it read none of `edited`, recomputed otherwise.
   * Callers get a copy, since the route budget rewrites a plan's fields in place.
   */
  private planRouteModule(
    key: string,
    edited: ReadonlySet<string> | null,
    compute: () => ClientModuleHydrationPlan,
    planKey?: string,
  ): ClientModuleHydrationPlan {
    const previous = this.ownerPlans.get(key);
    if (previous && edited && ![...edited].some((file) => previous.files.has(file))) {
      return {
        ...previous.plan,
        isolatedBoundaries: previous.plan.isolatedBoundaries.map((boundary) => ({ ...boundary })),
      };
    }
    if (!edited && planKey && this.hydrationPlanDiskCache) {
      const restored = this.hydrationPlanDiskCache.restore(key, planKey);
      if (restored) {
        const stampTarget = this.sourceChangeTracking
          ? this.restoredPlanFileStamps
          : this.planStamps;
        for (const source of restored.files) {
          if (!stampTarget.has(source)) {
            stampTarget.set(source, restored.fileStamps.get(source) ?? getFarmSourceStamp(source));
          }
        }
        // Its stamps matched just now; a later save must keep it out of the next persist.
        this.ownerPlans.set(key, { ...restored, plannedAt: Date.now() });
        return {
          ...restored.plan,
          isolatedBoundaries: restored.plan.isolatedBoundaries.map((boundary) => ({ ...boundary })),
        };
      }
    }
    const plannedAt = Date.now();
    const { result, files, groups } = traceFarmSourceReadGroups(compute);
    // Installed packages do not change while the dev server runs (an install restarts it or
    // changes a package.json, which replans everything), and an icon barrel alone is thousands of
    // files per route module, so only source files are kept.
    const sources = new Set<string>();
    for (const file of files) {
      const source = this.planSourcePath(file);
      if (source) sources.add(source);
    }
    for (const group of groups) {
      for (const source of this.planGroupSourcePaths(group)) sources.add(source);
    }
    if (!this.sourceChangeTracking) {
      for (const source of sources) {
        if (!this.planStamps.has(source)) this.planStamps.set(source, getFarmSourceStamp(source));
      }
    } else {
      for (const source of sources) {
        this.restoredPlanFileStamps.delete(source);
      }
    }
    this.hydrationPlanDiskCache?.markDirty();
    this.ownerPlans.set(key, { plan: result, files: sources, planKey, plannedAt });
    return {
      ...result,
      isolatedBoundaries: result.isolatedBoundaries.map((boundary) => ({ ...boundary })),
    };
  }

  /**
   * @internal The plans of the pages and layouts the last client manifest planned, by
   * getClientModuleHydrationPlanKey, so a production build plans each route module once. A plan
   * that read a source file changed since then is left out, as is every plan of the dev server,
   * which replans after edits. Installed packages are not compared: they do not change during a
   * build.
   */
  getRouteModuleHydrationPlans(): Map<string, ClientModuleHydrationPlan> {
    const plans = new Map<string, ClientModuleHydrationPlan>();
    if (this.sourceChangeTracking || !this.clientManifestCache) return plans;
    const unchanged = new Map<string, boolean>();
    const isUnchanged = (file: string) => {
      let result = unchanged.get(file);
      if (result === undefined) {
        result = this.planStamps.get(file) === getFarmSourceStamp(file);
        unchanged.set(file, result);
      }
      return result;
    };
    for (const { plan, files, planKey } of this.ownerPlans.values()) {
      if (planKey && [...files].every(isUnchanged)) plans.set(planKey, plan);
    }
    return plans;
  }

  /**
   * planSourcePath of each file in `group`, a list every route module that imports one package
   * reads whole, mapped once per list instead of once per route module.
   */
  private planGroupSourcePaths(group: readonly string[]): string[] {
    let sources = this.planGroupSources.get(group);
    if (!sources) {
      sources = [];
      for (const file of group) {
        const source = this.planSourcePath(file);
        if (source) sources.push(source);
      }
      this.planGroupSources.set(group, sources);
    }
    return sources;
  }

  /**
   * The path the watcher reports for a file a plan read: itself, or the real path of a workspace
   * package's source read through its `node_modules` link. Null for an installed package's file.
   * Package managers link whole package directories, so one realpath of the directory rules out an
   * installed package; a plan reads thousands of files of an icon package.
   */
  private planSourcePath(file: string): string | null {
    // Every route module that imports a package reads the same files of it, so each file is
    // answered once: a replan after an edit to a shared component maps them again for each route.
    let source = this.planSources.get(file);
    if (source !== undefined) return source;
    source = file;
    const index = file.lastIndexOf(NODE_MODULES_SEGMENT);
    if (index !== -1) {
      const directory = getInstalledPackageDirectory(file, index + NODE_MODULES_SEGMENT.length);
      let linked = this.linkedPackages.get(directory);
      if (linked === undefined) {
        linked = realPathOutsideNodeModules(directory) !== null;
        this.linkedPackages.set(directory, linked);
      }
      source = linked ? realPathOutsideNodeModules(file) : null;
      if (source) this.linkedSources.add(source);
    }
    this.planSources.set(file, source);
    return source;
  }

  /**
   * @internal Keep package client-boundary inspections in `file` between plans, as the dev server
   * does. Without it, each plan outside a production build reads every package's sources again.
   */
  usePackageClientBoundaryCacheFile(file: string): void {
    this.packageClientBoundaryCacheFile = file;
  }

  /**
   * @internal Persist stamped route hydration plans in `file` across `farm dev` and `farm build`
   * restarts so unchanged routes skip re-walking their import graphs on startup.
   */
  useHydrationPlanCacheFile(file: string): void {
    this.hydrationPlanCacheFile = file;
  }

  /**
   * @internal Run `operation` (synchronous) with the package inspections of the latest plan, as
   * the dev server's transforms and renders inspect the packages a module imports. Without a cache
   * file (outside the dev server), it runs as it is.
   */
  inspectPackages<T>(operation: () => T): T {
    const file = this.packageClientBoundaryCacheFile;
    return file ? runWithLatestPackageClientBoundaryCache(file, operation) : operation();
  }

  private computeClientManifest(normalizedProjectRoot: string): FarmClientRouteManifest {
    const toUrlPath = (absolutePath: string) => {
      const rootRelative = toRootRelativeUrlPath(absolutePath, normalizedProjectRoot);
      if (rootRelative !== undefined) return rootRelative;
      if (path.isAbsolute(absolutePath)) {
        const normalized = absolutePath.replace(/\\/g, "/");
        return normalized.startsWith("/") ? `/@fs${normalized}` : `/@fs/${normalized}`;
      }
      return absolutePath;
    };

    const integrationProviders = getIntegrationProviders(this.config.integrations).filter(
      (provider) => provider.component || provider.type === "clerk",
    );
    const unsupportedIntegrationProvider = integrationProviders.find(
      (provider) => !providerSupportsIslands(provider),
    );
    if (
      this.config.experimental?.isolatedClientHydration === "enabled" &&
      resolveFarmServerComponentsMode(readFarmServerComponentsConfig(this.config)) !== "rsc" &&
      unsupportedIntegrationProvider
    ) {
      logger.warn(
        `[Farm.js] Client components hydrate with their route, not as islands, because integration provider "${unsupportedIntegrationProvider.name}" doesn't declare \`islands: true\`.`,
      );
    }
    const isolatedMode = resolveFarmIsolatedClientHydrationMode(
      this.config.experimental?.isolatedClientHydration,
      {
        serverComponents:
          resolveFarmServerComponentsMode(readFarmServerComponentsConfig(this.config)) === "rsc",
        hasUnsupportedIntegrationProvider: Boolean(unsupportedIntegrationProvider),
      },
    );
    const planOptions = getFarmClientHydrationPlanOptions(
      this.config.renderer,
      Boolean(unsupportedIntegrationProvider),
    );
    const islandsMode =
      resolveFarmServerComponentsMode(readFarmServerComponentsConfig(this.config)) === "islands";
    const markdownComponentsPath = resolveFarmMdxComponentsModulePath(
      resolveMdxConfig(this.config.mdx),
      normalizedProjectRoot,
    );
    // Reuse the plans of route modules that read no file edited since the last plan: the edits the
    // watcher reported, and any file whose size or mtime changed (one outside its watch, such as
    // a workspace package module no request has loaded yet).
    const changed = this.sourceSnapshot?.refresh(this.editedSources ?? []);
    let edited: Set<string> | null = null;
    if (this.sourceChangeTracking && this.editedSources && this.ownerPlans.size > 0) {
      edited = new Set();
      for (const [file, previous] of changed ?? []) {
        // An edit that keeps what plans read of a module (its markup, state, handlers) leaves every
        // plan as it was.
        if (this.isPlanNeutralEdit(file, previous)) continue;
        const source = this.planSourcePath(file);
        if (source) edited.add(source);
      }
      if (this.restoredPlanFileStamps.size > 0) {
        for (const [file, stamp] of this.restoredPlanFileStamps) {
          if (getFarmSourceStamp(file) !== stamp) {
            this.restoredPlanFileStamps.delete(file);
            edited.add(file);
          }
        }
      }
    }
    if (!edited) {
      this.ownerPlans.clear();
      this.planStamps.clear();
      this.restoredPlanFileStamps.clear();
      if (this.hydrationPlanCacheFile) {
        const contextKey = JSON.stringify({
          root: normalizedProjectRoot,
          isolatedMode,
          islandsMode,
          renderer: this.config.renderer.name,
          unsupportedIntegrationProvider: Boolean(unsupportedIntegrationProvider),
          markdownComponentsPath: markdownComponentsPath ?? null,
          srcDir: this.config.srcDir,
          layers: this.config.layers ?? null,
        });
        const envHash = computeRouteHydrationPlanEnvHash(normalizedProjectRoot, contextKey);
        this.hydrationPlanDiskCache = new RouteHydrationPlanDiskCache(this.hydrationPlanCacheFile);
        this.hydrationPlanDiskCache.load(envHash);
      } else {
        this.hydrationPlanDiskCache = undefined;
      }
    }
    const {
      result: { layoutEntries, routeEntries, statusPlans },
      written: writtenClientReferences,
    } = trackFarmWrittenClientReferences(() => {
      const layoutPlanOptions = { ...planOptions, layout: true, serverTreeLayouts: islandsMode };
      const plannedLayouts = Array.from(this.layouts.values()).map((entry) => ({
        entry,
        metadata: this.planRouteModule(
          `layout:${entry.modulePath}`,
          edited,
          () =>
            getClientModuleHydrationPlan(
              entry.modulePath,
              normalizedProjectRoot,
              isolatedMode,
              layoutPlanOptions,
            ),
          getClientModuleHydrationPlanKey(
            entry.modulePath,
            normalizedProjectRoot,
            isolatedMode,
            layoutPlanOptions,
          ),
        ),
      }));

      // A Markdown page's client components come from the configured MDX components module.
      const markdownComponentsPlan = createMarkdownPageHydrationPlanner(
        markdownComponentsPath,
        normalizedProjectRoot,
        isolatedMode,
        { ...planOptions, packageReferences: islandsMode },
      );
      const markdownPlanKey = `markdown:${markdownComponentsPath ?? "none"}:${normalizedProjectRoot}:${isolatedMode}:${islandsMode}`;
      // Planned once for every Markdown page; each page gets its own copy for the route budget.
      let markdownPlan: ClientModuleHydrationPlan | undefined;
      const markdownPagePlan = () => {
        const base = (markdownPlan ??= this.planRouteModule(
          "markdown",
          edited,
          markdownComponentsPlan,
          markdownPlanKey,
        ));
        return {
          ...base,
          isolatedBoundaries: base.isolatedBoundaries.map((boundary) => ({ ...boundary })),
        };
      };
      const pagePlanOptions = { ...planOptions, serverOwners: islandsMode };
      const planPage = (modulePath: string) =>
        this.planRouteModule(
          `page:${modulePath}`,
          edited,
          () =>
            getClientModuleHydrationPlan(
              modulePath,
              normalizedProjectRoot,
              isolatedMode,
              pagePlanOptions,
            ),
          getClientModuleHydrationPlanKey(
            modulePath,
            normalizedProjectRoot,
            isolatedMode,
            pagePlanOptions,
          ),
        );
      const plannedRoutes = Array.from(this.routes.values()).map((entry) => ({
        entry,
        metadata: isFarmMarkdownPageFile(entry.modulePath)
          ? markdownPagePlan()
          : planPage(entry.modulePath),
      }));
      const statusPlans = new Map(
        this.listStatusPageFiles().map((modulePath) => [modulePath, planPage(modulePath)]),
      );
      return { layoutEntries: plannedLayouts, routeEntries: plannedRoutes, statusPlans };
    });
    // Every Markdown page shares the components module, so one warning covers them all.
    const markdownFallback = routeEntries.find(
      ({ entry, metadata }) => isFarmMarkdownPageFile(entry.modulePath) && metadata.fallbackReason,
    );
    if (markdownFallback) {
      logger.warn(
        `[Farm.js] client components in Markdown pages stay static: ${markdownFallback.metadata.fallbackReason}.`,
      );
    }
    const markdownStaticPackages = routeEntries.find(
      ({ entry, metadata }) =>
        isFarmMarkdownPageFile(entry.modulePath) && metadata.staticPackageBoundaries,
    )?.metadata.staticPackageBoundaries;
    if (markdownStaticPackages) {
      logger.info(
        `[Farm.js] Markdown pages render client components from ${markdownStaticPackages.join(", ")} as static HTML: package client components cannot be isolated yet.`,
      );
    }
    for (const { entry, metadata } of [...layoutEntries, ...routeEntries]) {
      if (isFarmMarkdownPageFile(entry.modulePath) || !metadata.staticPackageBoundaries) continue;
      logger.info(
        `[Farm.js] ${entry.pattern} renders client components from ${metadata.staticPackageBoundaries.join(", ")} as static HTML: package client components cannot be isolated yet.`,
      );
    }

    // Pages are compared by directory so a layout inside a route group applies
    // only to the pages in that group.
    enforceFarmIsolatedHydrationRouteBudget(
      layoutEntries.map(({ entry, metadata }) => ({
        pattern: entry.pattern,
        depth: getRouteDirectoryDepth(entry.pattern),
        metadata,
      })),
      routeEntries.map(({ entry, metadata }) => ({
        pattern: getRouteEntryDirectory(entry),
        depth: getRouteDirectoryDepth(getRouteEntryDirectory(entry)),
        metadata,
      })),
      routeBoundaryCoversDirectory,
      { serverOwners: islandsMode },
    );

    for (const { entry, metadata } of [...layoutEntries, ...routeEntries]) {
      if (!metadata.costGuardExceeded) continue;
      logger.warn(
        `[Farm.js] isolated hydration kept route-wide for ${entry.modulePath}: ${metadata.fallbackReason}.`,
      );
    }
    if (isolatedMode === "analyze") {
      for (const { entry, metadata } of [...layoutEntries, ...routeEntries]) {
        if (!metadata.isolatedHydrationEligible) continue;
        logger.info(
          `[Farm.js] isolated hydration analysis: ${entry.modulePath} can keep ${metadata.isolatedBoundaries.length} client ${metadata.isolatedBoundaries.length === 1 ? "boundary" : "boundaries"} while excluding its server owner from the browser graph.`,
        );
      }
    }

    const routes = routeEntries.map(({ entry, metadata }) => {
      const programmaticPage = this.programmaticPages.get(entry.modulePath);
      const layoutShouldHydrate = layoutEntries.some(
        ({ entry: layout, metadata: layoutMetadata }) =>
          layoutMetadata.shouldHydrate &&
          routeBoundaryCoversDirectory(layout.pattern, getRouteEntryDirectory(entry)),
      );
      return {
        pattern: entry.pattern,
        ...(entry.directory ? { directory: entry.directory } : {}),
        modulePath: toUrlPath(entry.modulePath),
        shouldHydrate: metadata.shouldHydrate,
        isClientComponent: metadata.isClientComponent,
        islandStrategy: metadata.islandStrategy,
        ...(metadata.hasIsolatedClientBoundaries
          ? {
              hasIsolatedClientBoundaries: true as const,
              isolatedBoundaries: metadata.isolatedBoundaries.map((boundary) => ({
                ...boundary,
                modulePath: toUrlPath(boundary.modulePath),
              })),
            }
          : {}),
        ...(usesFarmServerTree(metadata) ? { serverTree: true as const } : {}),
        renderPlan: createFarmRouteRenderPlan({
          pageShouldHydrate: metadata.shouldHydrate,
          layoutShouldHydrate,
          islandStrategy: metadata.islandStrategy,
        }),
        suppressedAsyncHydration: metadata.suppressedAsyncHydration,
        ...(metadata.suppressedAsyncHydration && metadata.fallbackReason
          ? { suppressedAsyncHydrationReason: metadata.fallbackReason }
          : {}),
        search: getProgrammaticRouteSearchClientOptions(programmaticPage?.search),
        segments: entry.route.segments.map((seg) => ({
          segment: seg.segment,
          isDynamic: seg.isDynamic,
          isCatchAll: seg.isCatchAll,
          isOptional: seg.isOptional,
        })),
      };
    });

    // The server layouts that a hydrating layout's root renders rebuild from their trees.
    const treeLayoutPatterns = getFarmServerTreeLayoutPatterns(
      layoutEntries.map(({ entry, metadata }) => ({
        pattern: entry.pattern,
        shouldHydrate: metadata.shouldHydrate,
        serverTreeLayout: metadata.serverTreeLayout,
        runsOnServer: metadata.runsOnServer,
      })),
      islandsMode,
    );
    const layouts = layoutEntries.map(({ entry, metadata }) => ({
      pattern: entry.pattern,
      modulePath: toUrlPath(entry.modulePath),
      shouldHydrate: metadata.shouldHydrate,
      isClientComponent: metadata.isClientComponent,
      islandStrategy: metadata.islandStrategy,
      ...(metadata.hasIsolatedClientBoundaries
        ? {
            hasIsolatedClientBoundaries: true as const,
            isolatedBoundaries: metadata.isolatedBoundaries.map((boundary) => ({
              ...boundary,
              modulePath: toUrlPath(boundary.modulePath),
            })),
          }
        : {}),
      ...(treeLayoutPatterns.has(entry.pattern) ? { serverTree: true as const } : {}),
      suppressedAsyncHydration: metadata.suppressedAsyncHydration,
      ...(metadata.suppressedAsyncHydration && metadata.fallbackReason
        ? { suppressedAsyncHydrationReason: metadata.fallbackReason }
        : {}),
    }));

    const slots = Array.from(this.routeSlots.values()).map((entry) => {
      const metadata = getClientModuleMetadata(entry.modulePath, normalizedProjectRoot);
      return {
        name: entry.name,
        ownerPattern: entry.ownerPattern,
        pattern: entry.pattern,
        modulePath: toUrlPath(entry.modulePath),
        containerId: entry.containerId,
        interception: entry.interception,
        fallback: entry.fallback,
        // In islands mode a server slot stays on the server; its client components are islands.
        shouldHydrate: metadata.shouldHydrate && (!islandsMode || metadata.isClientComponent),
        isClientComponent: metadata.isClientComponent,
        segments: entry.route.segments,
      };
    });

    // A server slot's client components are islands, as a server page's are.
    const slotPlans = islandsMode
      ? Array.from(this.routeSlots.values()).map((entry) => ({
          metadata: getClientModuleHydrationPlan(
            entry.modulePath,
            normalizedProjectRoot,
            isolatedMode,
            { ...planOptions, serverOwners: true },
          ),
        }))
      : [];
    const isolatedClientBoundaryModules = new Set<string>();
    const statusEntries = [...statusPlans.values()].map((metadata) => ({ metadata }));
    for (const { metadata } of [
      ...layoutEntries,
      ...routeEntries,
      ...slotPlans,
      ...statusEntries,
    ]) {
      // A server-tree layout's client components load from its tree, as islands do.
      if (!metadata.hasIsolatedClientBoundaries && !metadata.serverTreeLayout) continue;
      for (const boundary of metadata.isolatedBoundaries) {
        isolatedClientBoundaryModules.add(path.resolve(boundary.modulePath));
      }
    }

    // Such a page renders without client JavaScript; `farm build` fails on it (getIslandsErrors).
    const islandsErrors = [
      ...layoutEntries.flatMap(({ entry, metadata }) =>
        metadata.islandsError ? [`layout ${entry.pattern}: ${metadata.islandsError}.`] : [],
      ),
      ...routeEntries.flatMap(({ entry, metadata }) =>
        metadata.islandsError ? [`${entry.pattern}: ${metadata.islandsError}.`] : [],
      ),
    ];
    for (const error of islandsErrors) {
      if (this.reportedIslandsErrors.has(error)) continue;
      this.reportedIslandsErrors.add(error);
      logger.error(`[Farm.js] islands mode cannot hydrate ${error}`);
    }

    const manifest = { routes, layouts, slots };
    if (this.hydrationPlanDiskCache) {
      if (edited && edited.size > 0) this.hydrationPlanDiskCache.markDirty();
      this.hydrationPlanDiskCache.persistSync(this.ownerPlans, {
        exemptRecentFiles: writtenClientReferences,
      });
    }
    // The next replan starts from this one.
    this.editedSources = this.sourceChangeTracking ? new Set() : null;
    this.clientManifestCache = {
      projectRoot: normalizedProjectRoot,
      manifest,
      isolatedClientBoundaryModules,
      statusPlans,
      islandsErrors,
    };
    return manifest;
  }

  /**
   * Rebuild route metadata transactionally for HMR. If a file is temporarily
   * invalid while it is being edited, keep the last usable plan so unrelated
   * updates and the next repair can still compare against it.
   *
   * @internal
   */
  regenerateClientManifest(projectRoot: string = this.config.root): FarmClientRouteManifest {
    const previousCache = this.clientManifestCache;
    this.clientManifestCache = undefined;
    try {
      return this.generateClientManifest(projectRoot);
    } catch (error) {
      this.clientManifestCache = previousCache;
      throw error;
    }
  }

  /**
   * Where each programmatic page and layout's component lives, read from the evaluated routes
   * files. The client build imports those modules instead of the routes files.
   */
  getProgrammaticClientRoutes(): ProgrammaticClientRoutes {
    return this.programmaticClientRoutes;
  }

  /** The routes files (`src/routes.tsx`) the current programmatic pages and layouts came from. */
  getProgrammaticRouteFiles(): Set<string> {
    const files = new Set<string>();
    for (const modulePath of [
      ...this.programmaticPages.keys(),
      ...this.programmaticLayouts.keys(),
    ]) {
      const parsed = parseProgrammaticRouteModuleId(modulePath);
      if (parsed) files.add(parsed.filePath);
    }
    return files;
  }

  /** @internal Client modules selected by the compiled hydration ownership plan. */
  getIsolatedClientBoundaryModules(projectRoot: string = this.config.root): ReadonlySet<string> {
    const normalizedProjectRoot = path.resolve(projectRoot);
    this.generateClientManifest(normalizedProjectRoot);
    return this.clientManifestCache?.isolatedClientBoundaryModules ?? new Set();
  }

  /** @internal Whether the browser rebuilds a layout from its server tree. */
  hasServerTreeLayouts(projectRoot: string = this.config.root): boolean {
    return this.generateClientManifest(projectRoot).layouts.some((layout) => layout.serverTree);
  }

  /** The app's error and not-found files. */
  private listStatusPageFiles(): string[] {
    const notFoundPath = resolveFarmNotFoundComponentPath(
      this.config,
      getFarmAppDirectories(this.config),
      this.getRendererNotFoundPath(),
    );
    return [
      ...Array.from(this.errors.values(), (entry) => entry.modulePath),
      ...(notFoundPath ? [notFoundPath] : []),
    ];
  }

  /** @internal What the browser runs of an error or not-found file. */
  getStatusPagePlan(
    modulePath: string,
    projectRoot: string = this.config.root,
  ): ClientModuleHydrationPlan | undefined {
    this.generateClientManifest(path.resolve(projectRoot));
    return this.clientManifestCache?.statusPlans.get(modulePath);
  }

  /** @internal The error pages the browser can show when the page at `pathname` fails there. */
  getClientErrorPages(
    pathname: string,
    route: RouteEntry | null,
    projectRoot: string = this.config.root,
  ): Array<{ pattern: string; modulePath: string }> {
    return this.getMatchingErrors(pathname, route)
      .filter((entry) => this.getStatusPagePlan(entry.modulePath, projectRoot)?.shouldHydrate)
      .map((entry) => ({
        pattern: entry.pattern,
        modulePath: toViteModuleId(entry.modulePath, projectRoot),
      }));
  }

  /**
   * @internal Islands-mode pages with a client component that cannot become an island. Hydrating
   * such a page whole would ship its server code to the browser, so it stays static instead.
   */
  getIslandsErrors(projectRoot: string = this.config.root): readonly string[] {
    this.generateClientManifest(path.resolve(projectRoot));
    return this.clientManifestCache?.islandsErrors ?? [];
  }

  /**
   * Invalidate build-time route metadata after a page or layout changes in dev.
   * Navigation requests reuse the cached manifest and never inspect source files.
   */
  invalidateClientManifest(): void {
    this.clientManifestCache = undefined;
    this.staticRouteConfigCache.clear();
    this.routeConfigSourceCache.clear();
  }

  /**
   * Load a route module dynamically
   */
  async loadRouteModule(modulePath: string): Promise<RouteModule> {
    try {
      const programmaticPage = this.programmaticPages.get(modulePath);
      if (programmaticPage) {
        const { createRouteModuleFromProgrammaticPage } = await import("../routes");
        return createRouteModuleFromProgrammaticPage(programmaticPage, this.rendererRuntime);
      }

      if (isFarmMarkdownPageFile(modulePath)) {
        const mdxConfig = resolveMdxConfig(this.config.mdx);
        const viteServer = this.viteServer;
        return await createFarmMarkdownRouteModuleFromFile(modulePath, {
          // Loaded on render: the route runtime manifest only reads metadata and rendering config.
          components: () =>
            loadFarmMdxComponents(mdxConfig, {
              root: this.config.root,
              loadModule: viteServer
                ? (componentModulePath) => loadFarmDevModule(viteServer, componentModulePath)
                : undefined,
            }),
          config: mdxConfig,
          renderer: isReactRenderer(this.config.renderer) ? undefined : this.rendererRuntime,
        });
      }

      if (this.viteServer) {
        const module = await loadFarmDevModule(this.viteServer, modulePath);
        return module as RouteModule;
      } else {
        const module = await import(/* @vite-ignore */ modulePath);
        return module as RouteModule;
      }
    } catch (error) {
      logger.error(`Failed to load route module: ${modulePath}`);
      throw error;
    }
  }

  /**
   * Load a layout module dynamically
   */
  async loadLayoutModule(modulePath: string): Promise<LayoutModule> {
    try {
      const programmaticLayout = this.programmaticLayouts.get(modulePath);
      if (programmaticLayout) {
        const { createLayoutModuleFromProgrammaticLayout } = await import("../routes");
        return createLayoutModuleFromProgrammaticLayout(programmaticLayout) as LayoutModule;
      }

      if (this.viteServer) {
        const module = await loadFarmDevModule(this.viteServer, modulePath);
        return module as LayoutModule;
      } else {
        const module = await import(/* @vite-ignore */ modulePath);
        return module as LayoutModule;
      }
    } catch (error) {
      logger.error(`Failed to load layout module: ${modulePath}`);
      throw error;
    }
  }

  /**
   * Create a route pattern from parsed route
   */
  private createRoutePattern(route: ParsedRoute): string {
    if (route.segments.length === 0) return "/";

    return "/" + route.segments.map(formatRouteSegment).join("/");
  }

  private registerPageRoute(entry: RouteEntry): void {
    assertUniqueRouteParameters(entry.pattern);
    const shape = getRoutePatternShape(entry.pattern);
    const existing = this.pageRouteShapes.get(shape);

    if (existing && existing.pattern !== entry.pattern) {
      if (existing.sourceRoot === entry.sourceRoot) {
        throw new Error(
          `Ambiguous page routes "${existing.pattern}" and "${entry.pattern}" match the same URLs. Found ${existing.modulePath} and ${entry.modulePath}. Keep only one route for this URL shape.`,
        );
      }
      this.routes.delete(existing.pattern);
    }

    this.routes.set(entry.pattern, entry);
    this.pageRouteShapes.set(shape, entry);
  }

  private async discoverFileRoutes(source: FarmSourceRoot): Promise<void> {
    const appDir = resolveAppPath(source.root, source.srcDir, "app");
    const componentExtensions = getFarmRendererComponentExtensions(this.config.renderer).map(
      (extension) => extension.slice(1),
    );
    // A renderer's route rules name the page, layout, loading and error files, and the URL each
    // one serves. Route parsing reads each as Farm's folders would name it (`blog/[slug]/page.leaf`)
    // while its module path stays the file itself.
    const rendererRoutes = await resolveFarmRendererRoutes({
      renderer: this.config.renderer,
      root: source.root,
      srcDir: source.srcDir,
    });
    const routeModulePaths = new Map<string, string>();
    const modulePathOf = (file: string) => routeModulePaths.get(file) ?? path.join(appDir, file);
    const rendererFiles = (kind: "page" | "layout" | "loading" | "error") =>
      (rendererRoutes?.entries ?? [])
        .filter((entry) => entry.kind === kind)
        .map((entry) => {
          routeModulePaths.set(entry.routeFile, entry.modulePath);
          if (entry.hydration.hydrate !== undefined || entry.hydration.strategy !== undefined) {
            this.rendererRouteHydration.set(entry.modulePath, entry.hydration);
          }
          return entry.routeFile;
        });
    if (rendererRoutes) {
      this.rendererRouteDirs.push(rendererRoutes.dir.replace(/\\/g, "/"));
      for (const entry of rendererRoutes.entries) {
        this.rendererRouteModules.add(entry.modulePath.replace(/\\/g, "/"));
      }
      const notFound = rendererRoutes.entries.find((entry) => entry.kind === "not-found");
      // A later source root (the app over its layers) replaces an earlier one's page.
      if (notFound || this.rendererNotFoundPath === undefined) {
        this.rendererNotFoundPath = notFound?.modulePath ?? null;
      }
    }
    const useMockGlobFiles = typeof (globFiles as { mock?: unknown }).mock === "object";
    let pageFiles: string[];
    let slotDefaultFiles: string[];
    let layoutFiles: string[];
    let loadingFiles: string[];
    let errorFiles: string[];
    let metadataImageFiles: string[];
    let metadataRouteFiles: string[];

    if (useMockGlobFiles) {
      const componentGlob = componentExtensions.join(",");
      const safeGlob = async (pattern: string) => {
        try {
          return await globFiles(pattern, appDir);
        } catch {
          return [];
        }
      };
      // Named slots stay in src/app's folders either way.
      pageFiles = rendererRoutes
        ? [...rendererFiles("page"), ...(await safeGlob(`**/@*/**/page.{${componentGlob},md,mdx}`))]
        : await safeGlob(`**/page.{${componentGlob},md,mdx}`);
      slotDefaultFiles = await safeGlob(`**/@*/**/default.{${componentGlob}}`);
      layoutFiles = rendererRoutes
        ? rendererFiles("layout")
        : await safeGlob(`**/layout.{${componentGlob}}`);
      loadingFiles = rendererRoutes
        ? rendererFiles("loading")
        : await safeGlob(`**/loading.{${componentGlob}}`);
      errorFiles = rendererRoutes
        ? rendererFiles("error")
        : await safeGlob(`**/error.{${componentGlob}}`);
      metadataImageFiles = await safeGlob(
        `**/{opengraph-image,twitter-image}.{${componentGlob},png,jpg,jpeg,gif,webp}`,
      );
      metadataRouteFiles = await safeGlob("**/{sitemap,robots,manifest,llms,llms-full}.{ts,js}");
    } else {
      const notFoundComponent = this.config.notFound?.component?.trim();
      const scan = () =>
        scanAppRouteFiles(appDir, componentExtensions, {
          rendererOwnedCoreRoutes: Boolean(rendererRoutes),
          notFoundComponent: notFoundComponent
            ? path.resolve(this.config.root, notFoundComponent)
            : undefined,
          root: source.root,
          middleware: this.config.middleware,
        });
      const scanned = this.sourceSnapshot
        ? withFarmSourceSnapshot(scan, this.sourceSnapshot)
        : scan();
      // Named slots stay in src/app's folders either way.
      pageFiles = rendererRoutes
        ? [...rendererFiles("page"), ...scanned.pageFiles]
        : scanned.pageFiles;
      slotDefaultFiles = scanned.slotDefaultFiles;
      layoutFiles = rendererRoutes ? rendererFiles("layout") : scanned.layoutFiles;
      loadingFiles = rendererRoutes ? rendererFiles("loading") : scanned.loadingFiles;
      errorFiles = rendererRoutes ? rendererFiles("error") : scanned.errorFiles;
      metadataImageFiles = scanned.metadataImageFiles;
      metadataRouteFiles = scanned.metadataRouteFiles;
      for (const ignored of scanned.ignoredFiles) {
        const filePath = path.join(appDir, ignored.path);
        this.ignoredRouteFiles.push({ filePath, kind: ignored.kind });
        warnIgnoredRouteFile(this.config.root, source, filePath, ignored.kind);
      }
    }

    const canonicalPageGroups = new Map<
      string,
      {
        route: ParsedRoute;
        files: string[];
      }
    >();
    for (const file of pageFiles.filter((candidate) => parseRouteSlotFile(candidate) === null)) {
      const route = parseRoutePath(file);
      const pattern = this.createRoutePattern(route);
      const group = canonicalPageGroups.get(pattern);
      if (group) {
        group.files.push(file);
      } else {
        canonicalPageGroups.set(pattern, {
          route,
          files: [file],
        });
      }
    }

    for (const [pattern, group] of canonicalPageGroups) {
      const componentFiles = group.files.filter((file) => !isFarmMarkdownPageFile(file));
      const markdownFiles = group.files.filter(isFarmMarkdownPageFile);
      if (componentFiles.length > 1) {
        throw new Error(
          `Duplicate page route "${pattern}". Found ${componentFiles
            .map(modulePathOf)
            .join(" and ")}.`,
        );
      }
      if (markdownFiles.length > 1) {
        throw new Error(
          `Duplicate markdown representation for page route "${pattern}". Found ${markdownFiles
            .map(modulePathOf)
            .join(" and ")}.`,
        );
      }

      const componentFile = componentFiles[0];
      const markdownFile = markdownFiles[0];
      const primaryFile = componentFile || markdownFile;
      if (!primaryFile) continue;

      const modulePath = modulePathOf(primaryFile);
      const existing = this.routes.get(pattern);
      if (existing?.sourceRoot === source.root) {
        throw new Error(
          `Duplicate page route "${pattern}". Found both ${existing.modulePath} and ${modulePath}.`,
        );
      }
      this.registerPageRoute({
        route: group.route,
        modulePath,
        ...(markdownFile
          ? {
              markdownSourcePath: modulePathOf(markdownFile),
            }
          : {}),
        pattern,
        ...getPageDirectoryField(group.route, pattern),
        source: "file",
        sourceRoot: source.root,
      });
    }

    for (const [kind, files, target] of [
      ["layout", layoutFiles, this.layouts],
      ["loading", loadingFiles, this.loadings],
      ["error", errorFiles, this.errors],
    ] as const) {
      for (const file of files) {
        const route = parseRoutePath(file);
        const modulePath = modulePathOf(file);
        // Keyed by directory: `(auth)/layout.tsx` and `layout.tsx` share the URL "/".
        const pattern = createRouteDirectoryPattern(route);
        const existing = target.get(pattern);
        if (existing?.sourceRoot === source.root) {
          throw new Error(
            `Duplicate ${kind} route "${pattern}". Found both ${existing.modulePath} and ${modulePath}.`,
          );
        }
        target.set(pattern, {
          route,
          modulePath,
          pattern,
          source: "file",
          sourceRoot: source.root,
        });
      }
    }

    for (const file of [...pageFiles, ...slotDefaultFiles]) {
      const slot = parseRouteSlotFile(file);
      if (!slot) continue;

      const modulePath = path.join(appDir, file);
      const pattern = this.createRoutePattern(slot.route);
      const ownerPattern = this.createRoutePattern(slot.ownerRoute);
      const ownerDirectory = createRouteDirectoryPattern(slot.ownerRoute);
      const key = `${ownerPattern}:${slot.name}:${slot.interception ? "intercept" : "slot"}:${
        slot.fallback ? "default" : pattern
      }`;
      const existing = this.routeSlots.get(key);
      if (existing?.sourceRoot === source.root) {
        throw new Error(
          `Duplicate route slot "${slot.name}" for "${pattern}". Found both ${existing.modulePath} and ${modulePath}.`,
        );
      }

      this.routeSlots.set(key, {
        route: slot.route,
        modulePath,
        pattern,
        source: "file",
        sourceRoot: source.root,
        name: slot.name,
        ownerPattern,
        ...(ownerDirectory === ownerPattern ? {} : { ownerDirectory }),
        interception: slot.interception,
        fallback: slot.fallback,
        containerId: createRouteSlotContainerId(slot.name, ownerPattern),
      });
    }

    for (const file of metadataImageFiles) {
      const fileBase = path.basename(file, path.extname(file));
      const kind: MetadataImageKind = fileBase === "twitter-image" ? "twitter" : "opengraph";
      const fileName = kind === "twitter" ? "twitter-image" : "opengraph-image";
      const route = parseRoutePath(file);
      const modulePath = path.join(appDir, file);
      const pattern = this.createRoutePattern(route);
      const key = `${kind}:${pattern}`;
      const existing = this.metadataImages.get(key);
      const sourceType = isStaticMetadataImageFile(file) ? "static" : "module";

      if (existing?.sourceRoot === source.root) {
        throw new Error(
          `Duplicate ${fileName} route "${pattern}". Found both ${existing.modulePath} and ${modulePath}. Keep only one static image or module per route segment.`,
        );
      }

      const staticInfo =
        sourceType === "static" ? await inspectStaticMetadataImage(modulePath) : undefined;

      this.metadataImages.set(key, {
        route,
        modulePath,
        pattern,
        kind,
        fileName,
        sourceType,
        staticInfo,
        source: "file",
        sourceRoot: source.root,
      });
    }

    for (const file of metadataRouteFiles) {
      const descriptor = getApplicationMetadataRouteDescriptor(
        path.basename(file, path.extname(file)),
      );
      if (!descriptor) continue;
      const route = parseRoutePath(file);
      const modulePath = path.join(appDir, file);
      const pattern = this.createRoutePattern(route);
      const key = `${descriptor.kind}:${pattern}`;
      const existing = this.metadataRoutes.get(key);

      if (existing?.sourceRoot === source.root) {
        throw new Error(
          `Duplicate ${descriptor.fileName} route "${pattern}". Found both ${existing.modulePath} and ${modulePath}. Keep only one .ts or .js metadata route per segment.`,
        );
      }

      this.metadataRoutes.set(key, {
        route,
        modulePath,
        pattern,
        ...descriptor,
        source: "file",
        sourceRoot: source.root,
      });
    }
  }

  private async discoverProgrammaticRoutes(
    source: FarmSourceRoot,
    clientRoutes: ProgrammaticClientRoutes[],
  ): Promise<void> {
    if (this.viteServer) trackProgrammaticRouteSources();
    const manifests = await loadProgrammaticRouteManifests({
      root: source.root,
      srcDir: source.srcDir,
      loadModule: (filePath) => this.loadProgrammaticRoutesModule(filePath),
    });

    if (manifests.length === 0) return;
    const loadedViteServer = getLoadedFarmDevModuleServer(this.viteServer);
    const graph = loadedViteServer ? createEvaluatedRouteGraph(loadedViteServer) : undefined;
    for (const { filePath, manifest } of manifests) {
      if (graph) {
        clientRoutes.push(
          resolveProgrammaticClientRoutes({
            graph,
            routesFile: toRealPath(filePath),
            routes: manifest.routes,
            normalizeRoutePath: normalizeProgrammaticRoutePath,
          }),
        );
      }
      for (const definition of manifest.routes) {
        if (definition.kind === "page") {
          const route = parseProgrammaticRoutePath(definition.path, "page");
          const pattern = this.createRoutePattern(route);
          const existing = this.routes.get(pattern);

          if (existing?.sourceRoot === source.root) {
            throw new Error(
              `Duplicate page route "${pattern}". Found both ${existing.modulePath} and programmatic route in ${filePath}.`,
            );
          }

          const modulePath = createProgrammaticRouteModuleId(filePath, "page", definition.path);
          this.programmaticPages.set(modulePath, definition);
          this.registerPageRoute({
            route,
            modulePath,
            pattern,
            ...getPageDirectoryField(route, pattern),
            source: "programmatic",
            sourceRoot: source.root,
          });
        }

        if (definition.kind === "layout") {
          const route = parseProgrammaticRoutePath(definition.path, "layout");
          const pattern = createRouteDirectoryPattern(route);
          const existing = this.layouts.get(pattern);
          if (existing?.sourceRoot === source.root) {
            throw new Error(
              `Duplicate layout route "${pattern}". Found both ${existing.modulePath} and programmatic route in ${filePath}.`,
            );
          }
          const modulePath = createProgrammaticRouteModuleId(filePath, "layout", definition.path);
          this.programmaticLayouts.set(modulePath, definition);
          this.layouts.set(pattern, {
            route,
            modulePath,
            pattern,
            source: "programmatic",
            sourceRoot: source.root,
          });
        }

        if (definition.kind === "redirect") {
          const route = parseProgrammaticRoutePath(definition.source, "page");
          const pattern = this.createRoutePattern(route);
          this.redirects.set(pattern, {
            route,
            pattern,
            definition,
          });
        }
      }
    }
  }

  private async loadProgrammaticRoutesModule(filePath: string): Promise<Record<string, any>> {
    if (this.viteServer) {
      const viteRoot = this.viteServer.config?.root || this.config.root || process.cwd();
      return await loadFarmDevModule(this.viteServer, toViteModuleId(filePath, viteRoot));
    }

    return await import(/* @vite-ignore */ toFileModuleUrl(filePath));
  }

  /**
   * Find all layouts that should wrap a given path. A layout inside a route group or a
   * dynamic folder wraps only the pages in it, so it needs the selected page.
   */
  private findMatchingLayouts(
    pathnameParts: readonly string[],
    route: RouteEntry | null,
  ): RouteEntry[] {
    const matchingLayouts: RouteEntry[] = [];
    // A literal first segment that differs from the path cannot be a prefix. Root layouts
    // (no segments) and dynamic or catch-all heads are still tested.
    const head = pathnameParts[0];

    for (const { entry, scope } of this.orderedLayouts) {
      const first = entry.route.segments[0];
      if (first && !first.isDynamic && first.segment !== head) continue;
      if (!matchRoutePrefixParts(pathnameParts, entry.route.segments)) continue;
      if (scope !== null && !isInRouteFolderScope(route && getRouteEntryDirectory(route), scope)) {
        continue;
      }
      matchingLayouts.push(entry);
    }

    return matchingLayouts;
  }

  private getStaticRoute(pathnameParts: readonly string[]): RouteEntry | null {
    if (this.staticRoutes.size === 0) return null;
    const key =
      pathnameParts.length === 0
        ? ""
        : pathnameParts.length === 1
          ? pathnameParts[0]!
          : pathnameParts.join("\0");
    const candidate = this.staticRoutes.get(key);
    if (!candidate) return null;
    const segments = candidate.route.segments;
    if (segments.length !== pathnameParts.length) return null;
    for (let index = 0; index < segments.length; index++) {
      if (segments[index]!.segment !== pathnameParts[index]) return null;
    }
    return candidate;
  }

  private matchPageRoute(pathnameParts: readonly string[]): RouteEntry | null {
    const staticMatch = this.getStaticRoute(pathnameParts);
    if (staticMatch) return staticMatch;
    return this.matchDynamicRoute(pathnameParts)?.route ?? null;
  }

  /**
   * A dynamic route whose first segment is a literal cannot match a path that starts with
   * something else. Parameter and catch-all heads still run, in the ranked order, so a
   * root `[[...slug]]` keeps winning only when it is already the first match.
   */
  private matchDynamicRoute(
    pathParts: readonly string[],
  ): { route: RouteEntry; params: Record<string, string> } | null {
    const head = pathParts[0];
    for (const routeEntry of this.dynamicRoutes) {
      const first = routeEntry.route.segments[0];
      if (first && !first.isDynamic && first.segment !== head) continue;
      const match = matchRouteParts(pathParts, routeEntry.route.segments);
      if (match.matches) return { route: routeEntry, params: match.params };
    }
    return null;
  }

  private findMatchingRouteSlots(
    pathname: string,
    pathnameParts: readonly string[],
    interceptFrom?: string,
  ): MatchedRouteSlot[] {
    if (this.routeSlots.size === 0) return [];
    const normalizedFrom = interceptFrom
      ? this.toRoutePathname(new URL(interceptFrom, "http://farm.local").pathname)
      : undefined;
    const normalizedFromParts = normalizedFrom ? splitRoutePath(normalizedFrom) : undefined;
    const groups = new Map<string, RouteSlotEntry[]>();
    for (const entry of this.routeSlots.values()) {
      // A `(..)` or `(...)` interception targets a URL outside its owner, whose layout stays on
      // screen from the page the navigation started at.
      if (
        !this.matchesRoutePrefix(pathname, entry.ownerPattern, pathnameParts) &&
        !(
          entry.interception &&
          normalizedFrom !== undefined &&
          this.matchesRoutePrefix(normalizedFrom, entry.ownerPattern, normalizedFromParts)
        )
      ) {
        continue;
      }
      const key = `${entry.ownerPattern}:${entry.name}`;
      const entries = groups.get(key) ?? [];
      entries.push(entry);
      groups.set(key, entries);
    }

    const matches: MatchedRouteSlot[] = [];

    for (const entries of groups.values()) {
      const candidates = entries
        .filter((entry) => !entry.fallback)
        .filter(
          (entry) =>
            !entry.interception ||
            (normalizedFrom !== undefined &&
              this.matchesRoutePrefix(normalizedFrom, entry.ownerPattern, normalizedFromParts)),
        )
        .map((entry) => ({
          entry,
          match: matchRouteParts(pathnameParts, entry.route.segments),
        }))
        .filter((candidate) => candidate.match.matches)
        .sort((left, right) => {
          if (left.entry.interception !== right.entry.interception) {
            return left.entry.interception ? -1 : 1;
          }
          return compareRouteEntries(left.entry, right.entry);
        });

      const selected = candidates[0];
      if (selected) {
        matches.push({
          name: selected.entry.name,
          ownerPattern: selected.entry.ownerPattern,
          ...(selected.entry.ownerDirectory
            ? { ownerDirectory: selected.entry.ownerDirectory }
            : {}),
          containerId: selected.entry.containerId,
          interception: selected.entry.interception,
          fallback: false,
          route: selected.entry,
          params: selected.match.params,
        });
        continue;
      }

      const fallback = entries.find((entry) => entry.fallback);
      if (fallback) {
        matches.push({
          name: fallback.name,
          ownerPattern: fallback.ownerPattern,
          ...(fallback.ownerDirectory ? { ownerDirectory: fallback.ownerDirectory } : {}),
          containerId: fallback.containerId,
          interception: false,
          fallback: true,
          route: fallback,
          params: {},
        });
      }
    }

    return matches.sort((left, right) => {
      const ownerDifference = left.route.route.segments.length - right.route.route.segments.length;
      return ownerDifference || left.name.localeCompare(right.name);
    });
  }

  private matchesRoutePrefix(
    pathname: string,
    pattern: string,
    pathnameParts: readonly string[] = splitRoutePath(pathname),
  ): boolean {
    if (pattern === "/") return true;
    const patternSegments =
      this.routeSlotOwnerSegments.get(pattern) ?? parseRoutePath(`${pattern}/page.tsx`).segments;
    return matchRoutePrefixParts(pathnameParts, patternSegments);
  }

  private findBoundaries(
    pathname: string,
    boundaries: Map<string, RouteEntry>,
    route?: RouteEntry | null,
  ): RouteEntry[] {
    const normalizedPath = pathname === "/" ? "/" : pathname.replace(/\/$/, "");
    const pathnameParts = splitRoutePath(normalizedPath);
    const matches: RouteEntry[] = [];
    let page = route;

    for (const boundaryEntry of boundaries.values()) {
      if (!matchRoutePrefixParts(pathnameParts, boundaryEntry.route.segments)) continue;
      const scope = getRouteFolderScope(boundaryEntry.pattern);
      if (scope !== null) {
        if (page === undefined) page = this.matchPageRoute(pathnameParts);
        if (!isInRouteFolderScope(page && getRouteEntryDirectory(page), scope)) continue;
      }
      matches.push(boundaryEntry);
    }

    // The deepest URL wins; a group boundary beats its parent at the same URL.
    return matches.sort(
      (a, b) =>
        b.route.segments.length - a.route.segments.length ||
        getRouteDirectoryDepth(b.pattern) - getRouteDirectoryDepth(a.pattern),
    );
  }

  /**
   * Log discovered routes for debugging
   */
  private logRoutes(): void {
    if (this.routes.size > 0) {
      logger.info("Registered routes:");
      for (const [pattern, entry] of this.routes) {
        console.log(`  ${pattern} -> ${entry.modulePath}`);
      }
    }

    if (this.layouts.size > 0) {
      logger.info("Registered layouts:");
      for (const [pattern, entry] of this.layouts) {
        console.log(`  ${pattern} -> ${entry.modulePath}`);
      }
    }
  }

  /** The page routes the docs runtime answers before Farm's own page rendering. */
  private getDocsAdapterRoutes():
    | { owns: (routePath: string) => boolean; prerender: boolean }
    | undefined {
    const docs = this.config.docs;
    if (!docs || typeof docs !== "object" || !docs.enabled) return undefined;
    // The docs runtime answers its paths before page routes, Farm's built-in renderer and an
    // adapter alike: config resolution stops an adapter whose UI the app's renderer cannot run.
    const entry = `/${String(docs.entry || "docs").replace(/^\/+|\/+$/g, "")}`;
    return {
      owns: (routePath) =>
        entry === "/" || routePath === entry || routePath.startsWith(`${entry}/`),
      prerender: docs.prerender === true,
    };
  }

  /**
   * Collect SSG pages for static generation
   *
   * Returns all pages marked with `export const ssg = true` along with
   * their pre-computed paths (for dynamic routes using getStaticPaths)
   */
  async collectSSGPages(
    options: {
      /** Also list pages the build may prerender: all of them, or those a route rule names. */
      staticCandidates?: boolean | PrerenderRuleSelection;
    } = {},
  ): Promise<SSGCollectionResult> {
    const routes = Array.from(this.routes.values()).map((entry) => ({
      path: entry.pattern,
      filePath: entry.modulePath,
      isDynamic: entry.route.segments.some((seg) => seg.isDynamic),
      pattern: entry.pattern,
    }));

    const i18n = this.getI18nConfig();
    const docsAdapterRoutes = this.getDocsAdapterRoutes();
    let loaded = 0;
    let next = 1;
    const result = await collectSSGPages(
      routes,
      async (filePath, route) => {
        loaded++;
        const { module } = await this.loadRouteConfigModule(filePath, {
          needStaticPaths: route.isDynamic,
        });
        // Pages run one at a time, in order, while Vite compiles the ones that follow.
        while (next < routes.length && next < loaded + COMPILE_AHEAD) {
          const ahead = routes[next++]!;
          void this.compileRouteConfigModule(ahead.filePath, ahead.isDynamic).catch(() => {});
        }
        return module;
      },
      {
        suggestStaticRendering: shouldSuggestStaticRenderingForI18n(i18n),
        ...(docsAdapterRoutes ? { docsAdapterRoutes } : {}),
        // A localized URL's render depends on the locale the request resolves, so i18n apps keep
        // every page that asks for nothing on the server.
        ...(options.staticCandidates && !i18n
          ? { staticCandidates: options.staticCandidates }
          : {}),
        ...(this.staticRouteConfigExtraction
          ? { readSource: (filePath) => this.readRouteSourceForConfig(filePath) }
          : {}),
      },
    );
    if (!i18n) {
      return result;
    }

    // A single static URL cannot safely vary by cookie or Accept-Language.
    // Keep locale-without-prefix pages dynamic so caches never pin one language.
    if (i18n.routing === "none") {
      return {
        ssg: [],
        ssr: Array.from(new Set([...result.ssr, ...result.ssg.map((page) => page.urlPath)])),
      };
    }

    return {
      ssg: result.ssg.flatMap((page) =>
        i18n.locales.map((locale) => ({
          ...page,
          urlPath: localizeFarmPathname(page.urlPath, locale, i18n),
        })),
      ),
      ssr: result.ssr.flatMap((routePath) =>
        i18n.locales.map((locale) => localizeFarmPathname(routePath, locale, i18n)),
      ),
    };
  }

  /** A request pathname as routes see it: without the basePath and, with i18n, the locale. */
  toRoutePathname(pathname: string): string {
    const i18n = this.getI18nConfig();
    // Locale stripping removes the basePath too; production strips it the same way.
    return i18n
      ? stripFarmLocaleFromPathname(pathname, i18n)
      : stripFarmBasePath(pathname, this.config.basePath);
  }

  private localizeRedirectDestination(destination: string, locale?: string): string {
    if (!destination.startsWith("/") || destination.startsWith("//")) {
      return destination;
    }
    const i18n = this.getI18nConfig();
    // Like the production entry: an app-relative destination stays inside the basePath.
    return locale && i18n
      ? localizeFarmHref(destination, locale, i18n)
      : this.config.basePath
        ? applyFarmBasePath(destination, this.config.basePath)
        : destination;
  }

  private getI18nConfig(): ResolvedFarmI18nConfig | undefined {
    const i18n = this.config.i18n;
    return i18n && typeof i18n === "object" && "enabled" in i18n && i18n.enabled ? i18n : undefined;
  }

  /**
   * Check if a route is SSG
   */
  async isRouteSSG(modulePath: string): Promise<boolean> {
    try {
      const mod = await this.loadRouteModule(modulePath);
      const rendering = await resolveRouteRenderingConfigFromFile(mod, modulePath);
      return rendering.ssg;
    } catch {
      return false;
    }
  }

  /**
   * Check if a route has ISR (Incremental Static Regeneration)
   */
  async hasRouteISR(modulePath: string): Promise<boolean> {
    try {
      const mod = await this.loadRouteModule(modulePath);
      const rendering = await resolveRouteRenderingConfigFromFile(mod, modulePath);
      return rendering.ssg && typeof rendering.revalidate === "number" && rendering.revalidate > 0;
    } catch {
      return false;
    }
  }

  /**
   * Get revalidation interval for a route
   */
  async getRouteRevalidateInterval(modulePath: string): Promise<number | undefined> {
    try {
      const mod = await this.loadRouteModule(modulePath);
      const rendering = await resolveRouteRenderingConfigFromFile(mod, modulePath);
      return rendering.revalidate;
    } catch {
      return undefined;
    }
  }
}

/** A page's directory pattern when route groups make it differ from its URL pattern. */
function getPageDirectoryField(route: ParsedRoute, pattern: string): { directory?: string } {
  const directory = createRouteDirectoryPattern(route);
  return directory === pattern ? {} : { directory };
}

/**
 * Substitute decoded route params into a redirect destination, encoding each path segment as the
 * production server does. `catchAllSegments` holds the decoded segments a catch-all consumed, so
 * a slash decoded from `%2F` stays inside its segment instead of becoming a separator.
 */
export function interpolateRedirectDestination(
  destination: string,
  params: Record<string, string>,
  catchAllSegments: Readonly<Record<string, readonly string[]>> = {},
): string {
  let result = destination;

  for (const [key, rawValue] of Object.entries(params)) {
    const segments = catchAllSegments[key];
    const value = segments
      ? segments.map(encodeConfigRouteSegment).join("/")
      : encodeConfigRouteSegment(rawValue);
    // Longest token first: [[...key]] contains [...key], which contains [key].
    result = replaceAll(result, `[[...${key}]]`, value);
    result = replaceAll(result, `[...${key}]`, value);
    result = replaceAll(result, `[${key}]`, value);
    result = replaceAll(result, `:${key}*`, value);
    result = replaceAll(result, `:${key}`, value);
  }

  return result;
}

/** The decoded segments a matched route's catch-all consumed; each earlier segment takes one. */
function getCatchAllParamSegments(
  segments: readonly RouteSegment[],
  urlParts: readonly string[],
): Record<string, readonly string[]> {
  const index = segments.findIndex((segment) => segment.isCatchAll);
  return index === -1 ? {} : { [segments[index].segment]: urlParts.slice(index) };
}

function getMetadataImageSuffix(pathname: string): {
  kind: MetadataImageKind;
  fileName: MetadataImageEntry["fileName"];
} | null {
  if (pathname === "/opengraph-image" || pathname.endsWith("/opengraph-image")) {
    return { kind: "opengraph", fileName: "opengraph-image" };
  }

  if (pathname === "/twitter-image" || pathname.endsWith("/twitter-image")) {
    return { kind: "twitter", fileName: "twitter-image" };
  }

  return null;
}

function getApplicationMetadataRouteDescriptor(fileName: string): {
  kind: ApplicationMetadataRouteKind;
  fileName: ApplicationMetadataRouteEntry["fileName"];
  outputName: ApplicationMetadataRouteEntry["outputName"];
} | null {
  if (fileName === "sitemap") {
    return { kind: "sitemap", fileName: "sitemap", outputName: "sitemap.xml" };
  }
  if (fileName === "robots") {
    return { kind: "robots", fileName: "robots", outputName: "robots.txt" };
  }
  if (fileName === "manifest") {
    return { kind: "manifest", fileName: "manifest", outputName: "manifest.webmanifest" };
  }
  if (fileName === "llms") {
    return { kind: "llms", fileName: "llms", outputName: "llms.txt" };
  }
  if (fileName === "llms-full") {
    return { kind: "llms-full", fileName: "llms-full", outputName: "llms-full.txt" };
  }
  return null;
}

function getApplicationMetadataRouteSuffix(pathname: string): {
  kind: ApplicationMetadataRouteKind;
  outputName: ApplicationMetadataRouteEntry["outputName"];
} | null {
  for (const fileName of ["sitemap", "robots", "manifest", "llms", "llms-full"] as const) {
    const descriptor = getApplicationMetadataRouteDescriptor(fileName)!;
    if (
      pathname === `/${descriptor.outputName}` ||
      pathname.endsWith(`/${descriptor.outputName}`)
    ) {
      return { kind: descriptor.kind, outputName: descriptor.outputName };
    }
  }
  return null;
}

function routeSegmentsToPath(
  segments: ParsedRoute["segments"],
  params: Record<string, string>,
): string {
  if (segments.length === 0) return "/";

  const parts: string[] = [];
  for (const segment of segments) {
    if (!segment.isDynamic) {
      parts.push(segment.segment);
      continue;
    }

    const value = params[segment.segment];
    if (!value && segment.isOptional) continue;
    if (!value) {
      parts.push(`[${segment.segment}]`);
      continue;
    }

    parts.push(...value.split("/").map((part) => encodeURIComponent(part)));
  }

  return `/${parts.join("/")}`;
}

function replaceAll(input: string, search: string, replacement: string): string {
  return input.split(search).join(replacement);
}

function toRealPath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return filePath;
  }
}
