import { AsyncLocalStorage } from "async_hooks";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getClientModuleHydrationPlan,
  getClientModuleMetadata,
  getMarkdownPageHydrationPlan,
  isFarmPackageClientBoundary,
  resolveImportedModule,
  withFarmSourceSnapshot,
} from "../utils/client-component";
import { resolveConfig } from "../config";
import { RouteManager } from "../routing/route-manager";
import {
  FarmSourceSnapshotStore,
  farmSourceSnapshotPathKey,
  isNormalizedPosixPath,
  memoizeInFarmSourceSnapshot,
  noteFarmSourceRead,
  noteFarmSourceReads,
  traceFarmSourceReadGroups,
  traceFarmSourceReads,
  withFarmSourceSnapshotAside,
  withFarmSourceSnapshotOf,
} from "../utils/source-snapshot";
import { ensureFarmPackageClientReference } from "../islands-package-references";
import { isFarmPackageClientExport } from "../islands-react-server-exports";
import { farmIslandContainersPlugin, farmPlugin } from "../vite";
import {
  dropLatestPackageClientBoundaryCache,
  runWithPackageClientBoundaryCacheFile,
  usePackageClientBoundaryCacheFile,
  withPackageClientBoundaryCache,
} from "../utils/package-client-boundary-cache";

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  dropLatestPackageClientBoundaryCache();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
}

/**
 * An app whose pages reach package client components through barrels, subpath exports that share
 * internal files, deferred island strategies, a cycle, and server-only packages.
 */
function createProject(): { root: string; cacheFile: string; modules: string[] } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-package-boundary-")));
  tempDirs.push(root);
  const icons = Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => [
      `node_modules/ui-kit/dist/icons/icon-${index}.js`,
      `export default function Icon${index}() { return null; }\n`,
    ]),
  );
  writeFiles(root, {
    "node_modules/ui-kit/package.json": JSON.stringify({
      name: "ui-kit",
      exports: {
        ".": { import: "./dist/index.js" },
        "./extra": "./dist/extra.js",
        "./icons": "./dist/icons/index.js",
      },
    }),
    "node_modules/ui-kit/dist/index.js":
      'export * from "./button.js";\nexport { Card } from "./card/index.js";\nexport * from "./icons/index.js";\n',
    "node_modules/ui-kit/dist/button.js":
      '"use client";\nexport const island = "visible";\nexport function Button() { return null; }\n',
    "node_modules/ui-kit/dist/card/index.js":
      'import { Body } from "./body";\nexport function Card() { return Body(); }\n',
    "node_modules/ui-kit/dist/card/body/index.js": "export function Body() { return null; }\n",
    "node_modules/ui-kit/dist/extra.js":
      'import { Button } from "./button.js";\nimport { cycle } from "./cycle-a.js";\nexport function Extra() { return [Button, cycle]; }\n',
    "node_modules/ui-kit/dist/cycle-a.js":
      'import { b } from "./cycle-b.js";\nexport const cycle = b;\n',
    "node_modules/ui-kit/dist/cycle-b.js":
      'import { cycle } from "./cycle-a.js";\nexport const b = () => cycle;\n',
    "node_modules/ui-kit/dist/icons/index.js": Object.keys(icons)
      .map(
        (file) =>
          `export { default as ${path.basename(file, ".js").replace("-", "")} } from "./${path.basename(file)}";`,
      )
      .join("\n"),
    ...icons,
    "node_modules/server-utils/package.json": JSON.stringify({
      name: "server-utils",
      main: "./lib/index.js",
    }),
    "node_modules/server-utils/lib/index.js":
      'export * from "./format";\nimport "ui-kit";\nexport const ok = true;\n',
    "node_modules/server-utils/lib/format/index.js":
      "export const format = (value) => String(value);\n",
    "src/components/toolbar.tsx":
      'import { Button } from "ui-kit";\nimport { Extra } from "ui-kit/extra";\nexport function Toolbar() { return <><Button /><Extra /></>; }\n',
    "src/components/client-nav.tsx":
      '"use client";\nimport { Icon1 } from "ui-kit/icons";\nexport function ClientNav() { return <Icon1 />; }\n',
    "src/app/layout.tsx":
      'import { Toolbar } from "../components/toolbar";\nexport default function Layout({ children }) { return <><Toolbar />{children}</>; }\n',
    "src/app/page.tsx":
      'import { Card } from "ui-kit";\nimport { format } from "server-utils";\nexport default function Page() { return <Card>{format(1)}</Card>; }\n',
    "src/app/docs/page.tsx":
      'import { ClientNav } from "../../components/client-nav";\nimport { Extra } from "ui-kit/extra";\nimport { Button } from "ui-kit";\nexport default async function Docs() { return <><ClientNav /><Extra /><Button /></>; }\n',
    "src/app/blog/page.tsx":
      'import { ClientNav } from "../../components/client-nav";\nimport { ok } from "server-utils";\nexport default function Blog() { return ok ? <ClientNav /> : null; }\n',
    "src/app/about/page.tsx":
      'import { format } from "server-utils";\nexport default function About() { return format(1); }\n',
    "src/mdx-components.tsx":
      'import { Icon2 } from "ui-kit/icons";\nimport { ClientNav } from "./components/client-nav";\nexport const components = { Icon2, ClientNav };\n',
  });
  const modules = [
    "layout.tsx",
    "page.tsx",
    "docs/page.tsx",
    "blog/page.tsx",
    "about/page.tsx",
  ].map((file) => path.join(root, "src", "app", file));
  return { root, cacheFile: path.join(root, ".farm", "cache", "client-boundaries.json"), modules };
}

/** Every plan a production build computes for the project, in the order it computes them. */
function planProject(root: string, modules: string[]) {
  return {
    metadata: modules.map((modulePath) => getClientModuleMetadata(modulePath, root)),
    off: modules.map((modulePath) =>
      getClientModuleHydrationPlan(modulePath, root, "off", { asyncOwnerIslands: true }),
    ),
    enabled: modules.map((modulePath) =>
      getClientModuleHydrationPlan(modulePath, root, "enabled", { asyncOwnerIslands: true }),
    ),
    islands: modules.map((modulePath) =>
      getClientModuleHydrationPlan(modulePath, root, "off", {
        asyncOwnerIslands: true,
        serverOwners: true,
        serverTreeLayouts: true,
      }),
    ),
    markdown: getMarkdownPageHydrationPlan(
      path.join(root, "src", "mdx-components.tsx"),
      root,
      "off",
      {
        asyncOwnerIslands: true,
      },
    ),
  };
}

function planInBuild(root: string, modules: string[], cacheFile: string) {
  return withPackageClientBoundaryCache(async () => {
    usePackageClientBoundaryCacheFile(cacheFile);
    return planProject(root, modules);
  });
}

function countPackageReads(): { reads: string[] } {
  const reads: string[] = [];
  const readFileSync = fs.readFileSync;
  vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: []) => {
    if (typeof file === "string" && file.includes(`${path.sep}node_modules${path.sep}`)) {
      if (!file.endsWith(".json")) reads.push(file);
    }
    return readFileSync.call(fs, file, ...rest);
  }) as typeof fs.readFileSync);
  return { reads };
}

/** A fixture module's client components in a list, which the island grows to. */
function inList(code: string): string {
  return code.replace("<>", "<ul>").replace("</>", "</ul>");
}

/** The island containers transform after `configResolved`, with its hook filter. */
function islandContainersTransform(root: string, plugins: unknown[]) {
  const plugin = farmIslandContainersPlugin({
    root,
    experimental: { serverComponents: { mode: "islands" } },
  });
  (plugin.configResolved as (config: unknown) => void)({ root, plugins });
  return plugin.transform as {
    filter: { code: RegExp };
    handler: (code: string, id: string) => { code: string } | null;
  };
}

describe("package client-boundary cache", () => {
  it("plans identically without the cache, cold, and warm from the persisted file", async () => {
    const { root, cacheFile, modules } = createProject();
    const uncached = planProject(root, modules);
    // The fixture exercises package boundaries, async-owner islands, and route-wide fallbacks.
    expect(uncached.metadata.map((plan) => plan.shouldHydrate)).toEqual([
      true,
      true,
      false,
      true,
      false,
    ]);
    expect(uncached.off[2]).toMatchObject({ staticPackageBoundaries: ["ui-kit/extra", "ui-kit"] });
    expect(uncached.metadata[0].islandStrategy).toBe("visible");

    const cold = await planInBuild(root, modules, cacheFile);
    expect(fs.existsSync(cacheFile)).toBe(true);
    const { reads } = countPackageReads();
    const warm = await planInBuild(root, modules, cacheFile);

    expect(cold).toEqual(uncached);
    expect(warm).toEqual(uncached);
    expect(reads).toEqual([]);
  });

  it("inspects each package entry graph once per build and visited context", async () => {
    const { root, cacheFile, modules } = createProject();
    const icon = path.join(root, "node_modules", "ui-kit", "dist", "icons", "icon-7.js");
    const button = path.join(root, "node_modules", "ui-kit", "dist", "button.js");

    const uncached = countPackageReads();
    planProject(root, modules);
    // Narrowed barrel inspection never reads unimported sibling files (`icon-7.js`), while
    // uncached traversals repeatedly re-read shared entry targets such as `button.js`.
    expect(uncached.reads.filter((file) => file === icon)).toHaveLength(0);
    const uncachedButtonReads = uncached.reads.filter((file) => file === button).length;
    expect(uncachedButtonReads).toBeGreaterThanOrEqual(8);
    vi.restoreAllMocks();

    const build = countPackageReads();
    await planInBuild(root, modules, cacheFile);
    expect(build.reads.filter((file) => file === icon)).toHaveLength(0);
    expect(build.reads.filter((file) => file === button).length).toBeLessThanOrEqual(3);
    const readsPerFile = new Map<string, number>();
    for (const file of build.reads) readsPerFile.set(file, (readsPerFile.get(file) ?? 0) + 1);
    expect(Math.max(...readsPerFile.values())).toBeLessThanOrEqual(3);
    expect(build.reads.length).toBeLessThan(uncached.reads.length / 3);
  });

  it("inspects a package linked into two node_modules directories once, by its real path", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-package-links-")));
    tempDirs.push(root);
    // pnpm installs a package once and links it beside each workspace package that depends on it.
    const installed = path.join(
      root,
      "node_modules",
      ".pnpm",
      "icons@1.0.0",
      "node_modules",
      "icons",
    );
    writeFiles(root, {
      "node_modules/.pnpm/icons@1.0.0/node_modules/icons/package.json": JSON.stringify({
        name: "icons",
        main: "./index.js",
      }),
      "node_modules/.pnpm/icons@1.0.0/node_modules/icons/index.js": 'export * from "./star.js";\n',
      "node_modules/.pnpm/icons@1.0.0/node_modules/icons/star.js":
        '"use client";\nexport function Star() { return null; }\n',
      "workspace/ui/badge.tsx":
        'import { Star } from "icons";\nexport function Badge() { return <Star />; }\n',
      "src/app/page.tsx":
        'import { Star } from "icons";\nexport default function Home() { return <Star />; }\n',
      "src/app/badge/page.tsx":
        'import { Badge } from "../../../workspace/ui/badge";\nexport default function Page() { return <Badge />; }\n',
    });
    fs.symlinkSync(installed, path.join(root, "node_modules", "icons"), "junction");
    fs.mkdirSync(path.join(root, "workspace", "ui", "node_modules"));
    fs.symlinkSync(
      installed,
      path.join(root, "workspace", "ui", "node_modules", "icons"),
      "junction",
    );
    const modules = ["page.tsx", path.join("badge", "page.tsx")].map((file) =>
      path.join(root, "src", "app", file),
    );
    const uncached = modules.map((modulePath) => getClientModuleMetadata(modulePath, root));

    const { reads } = countPackageReads();
    const planned = await withPackageClientBoundaryCache(async () =>
      modules.map((modulePath) => getClientModuleMetadata(modulePath, root)),
    );
    expect(planned).toEqual(uncached);
    expect(planned.map((plan) => plan.shouldHydrate)).toEqual([true, true]);
    // The home page reaches the package through the app's link, the badge through the UI package's.
    expect(reads).toEqual([path.join(installed, "index.js"), path.join(installed, "star.js")]);
  });

  it("reinspects a package whose file changed size, content, or directory listing", async () => {
    const { root, cacheFile, modules } = createProject();
    const dist = path.join(root, "node_modules", "ui-kit", "dist");
    await planInBuild(root, modules, cacheFile);

    // Size changes: the button stops being a client component.
    fs.writeFileSync(path.join(dist, "button.js"), "export function Button() { return null; }\n");
    let warm = await planInBuild(root, modules, cacheFile);
    expect(warm).toEqual(planProject(root, modules));
    expect(warm.metadata[0].shouldHydrate).toBe(false);

    // npm writes every package file with one fixed mtime, so a same-size rewrite keeps size and
    // mtime: only ctime changes.
    const button = path.join(dist, "button.js");
    const fixed = new Date("1985-10-26T08:15:00Z");
    fs.utimesSync(button, fixed, fixed);
    await planInBuild(root, modules, cacheFile);
    const { size } = fs.statSync(button);
    const sameSize = '"use client";export function Button(){}'.padEnd(size - 1, " ") + "\n";
    expect(Buffer.byteLength(sameSize)).toBe(size);
    fs.writeFileSync(button, sameSize);
    fs.utimesSync(button, fixed, fixed);
    expect(fs.statSync(button).mtimeMs).toBe(fixed.getTime());
    warm = await planInBuild(root, modules, cacheFile);
    expect(warm).toEqual(planProject(root, modules));
    expect(warm.metadata[0].shouldHydrate).toBe(true);

    // A new file that `./format` now resolves to ahead of format/index.js, with no file changed.
    fs.writeFileSync(
      path.join(root, "node_modules", "server-utils", "lib", "format.js"),
      '"use client";\nexport const format = (value) => String(value);\n',
    );
    warm = await planInBuild(root, modules, cacheFile);
    expect(warm).toEqual(planProject(root, modules));
    expect(warm.metadata[4].shouldHydrate).toBe(true);
  });

  it.each([
    ["not JSON", "{not json"],
    ["truncated", '{"schema":1,"farm":"'],
    ["another schema", JSON.stringify({ schema: 0, farm: "x", paths: [], entries: {} })],
  ])("ignores a cache file that is %s", async (_name, contents) => {
    const { root, cacheFile, modules } = createProject();
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, contents);

    expect(await planInBuild(root, modules, cacheFile)).toEqual(planProject(root, modules));
    expect(() => JSON.parse(fs.readFileSync(cacheFile, "utf8"))).not.toThrow();
  });

  it("ignores persisted entries with an invalid shape", async () => {
    const { root, cacheFile, modules } = createProject();
    await planInBuild(root, modules, cacheFile);
    const stored = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    const variants = Object.values(stored.entries).flat() as Array<Record<string, any>>;
    expect(variants.length).toBeGreaterThan(0);
    variants.forEach((entry, index) => {
      if (index % 2 === 0) entry.result.shouldHydrate = "yes";
      else entry.files = [stored.paths.length + 1];
    });
    fs.writeFileSync(cacheFile, JSON.stringify(stored));

    expect(await planInBuild(root, modules, cacheFile)).toEqual(planProject(root, modules));
  });

  it("rereads package sources on every inspection outside a production build", () => {
    const { root, cacheFile, modules } = createProject();
    expect(getClientModuleMetadata(modules[0], root).shouldHydrate).toBe(true);
    fs.writeFileSync(
      path.join(root, "node_modules", "ui-kit", "dist", "button.js"),
      "export function Button() { return null; }\n",
    );
    expect(getClientModuleMetadata(modules[0], root).shouldHydrate).toBe(false);
    expect(fs.existsSync(cacheFile)).toBe(false);
  });

  it("shares inspections across a dev plan and reads no package again on restart", async () => {
    const { root, cacheFile, modules } = createProject();
    const uncached = countPackageReads();
    const expected = planProject(root, modules);
    vi.restoreAllMocks();

    const cold = countPackageReads();
    expect(
      runWithPackageClientBoundaryCacheFile(cacheFile, () => planProject(root, modules)),
    ).toEqual(expected);
    // Written before the plan returns, so a dev server stopped right after startup keeps it.
    expect(fs.existsSync(cacheFile)).toBe(true);
    expect(cold.reads.length).toBeLessThan(uncached.reads.length / 3);
    vi.restoreAllMocks();

    const warm = countPackageReads();
    expect(
      runWithPackageClientBoundaryCacheFile(cacheFile, () => planProject(root, modules)),
    ).toEqual(expected);
    expect(warm.reads).toEqual([]);
  });

  it("reads a package again when it changes between dev plans", () => {
    const { root, cacheFile, modules } = createProject();
    const plan = () =>
      runWithPackageClientBoundaryCacheFile(cacheFile, () => planProject(root, modules));
    expect(plan().metadata[0].shouldHydrate).toBe(true);

    // A dependency reinstalled while the dev server runs.
    fs.writeFileSync(
      path.join(root, "node_modules", "ui-kit", "dist", "button.js"),
      "export function Button() { return null; }\n",
    );
    const replanned = plan();
    expect(replanned).toEqual(planProject(root, modules));
    expect(replanned.metadata[0].shouldHydrate).toBe(false);
  });

  it("uses the build's cache inside a build scope", async () => {
    const { root, cacheFile, modules } = createProject();
    const devCacheFile = path.join(root, ".farm", "cache", "dev.json");
    const plan = await withPackageClientBoundaryCache(async () => {
      usePackageClientBoundaryCacheFile(cacheFile);
      return runWithPackageClientBoundaryCacheFile(devCacheFile, () => planProject(root, modules));
    });
    expect(plan).toEqual(planProject(root, modules));
    expect(fs.existsSync(cacheFile)).toBe(true);
    expect(fs.existsSync(devCacheFile)).toBe(false);
  });

  it("keeps a route manager's plans in the dev cache file", async () => {
    const { root, cacheFile } = createProject();
    const config = await resolveConfig({ root, srcDir: "src" }, "development");
    const routeManager = new RouteManager(config);
    await routeManager.discoverRoutes();
    const uncached = routeManager.generateClientManifest(root);
    expect(fs.existsSync(cacheFile)).toBe(false);

    routeManager.usePackageClientBoundaryCacheFile(cacheFile);
    expect(routeManager.regenerateClientManifest(root)).toEqual(uncached);
    expect(fs.existsSync(cacheFile)).toBe(true);

    // A replan after a source edit, as the dev server makes, reads no package again.
    const { reads } = countPackageReads();
    expect(routeManager.regenerateClientManifest(root)).toEqual(uncached);
    expect(reads).toEqual([]);
  });

  it("reuses the latest dev plan's inspections in transforms until a watched change", async () => {
    const { root, cacheFile, modules } = createProject();
    const config = await resolveConfig({ root, srcDir: "src" }, "development");
    const routeManager = new RouteManager(config);
    await routeManager.discoverRoutes();
    routeManager.usePackageClientBoundaryCacheFile(cacheFile);
    routeManager.generateClientManifest(root);

    // A transform asks whether each package a module imports is a client boundary.
    const toolbar = path.join(root, "src", "components", "toolbar.tsx");
    const inspect = () =>
      routeManager.inspectPackages(() => isFarmPackageClientBoundary(toolbar, "ui-kit", root));
    const { reads } = countPackageReads();
    expect(inspect()).toBe(true);
    expect(inspect()).toBe(true);
    expect(reads).toEqual([]);
    vi.restoreAllMocks();

    // A dependency reinstalled while the dev server runs, then the change the watcher reports.
    fs.writeFileSync(
      path.join(root, "node_modules", "ui-kit", "dist", "button.js"),
      "export function Button() { return null; }\n",
    );
    dropLatestPackageClientBoundaryCache();
    expect(inspect()).toBe(isFarmPackageClientBoundary(toolbar, "ui-kit", root));
    expect(modules.length).toBeGreaterThan(0);
  });

  it("saves what transforms inspect after the plan, so the next dev server reads no package again", async () => {
    const { root, cacheFile } = createProject();
    // A package only a page's own module imports: no route module reaches it, so no plan does.
    writeFiles(root, {
      "node_modules/late-kit/package.json":
        '{"name":"late-kit","type":"module","exports":{".":"./index.js"}}',
      "node_modules/late-kit/index.js": '"use client";\nexport function Late() { return null; }\n',
      "src/components/late.tsx":
        'import { Late } from "late-kit";\nexport function Wrap() { return <Late />; }\n',
    });
    const importer = path.join(root, "src", "components", "late.tsx");
    const config = await resolveConfig({ root, srcDir: "src" }, "development");
    const routeManager = new RouteManager(config);
    await routeManager.discoverRoutes();
    routeManager.usePackageClientBoundaryCacheFile(cacheFile);
    routeManager.generateClientManifest(root);
    const saved = () => fs.readFileSync(cacheFile, "utf8").includes("late-kit");
    expect(saved()).toBe(false);

    vi.useFakeTimers();
    try {
      const inspect = () =>
        routeManager.inspectPackages(() => isFarmPackageClientBoundary(importer, "late-kit", root));
      expect(inspect()).toBe(true);
      // Written after the renders that learned it, not during one.
      expect(saved()).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(saved()).toBe(true);

      // The next dev server.
      dropLatestPackageClientBoundaryCache();
      const { reads } = countPackageReads();
      expect(inspect()).toBe(true);
      expect(reads).toEqual([]);
      vi.restoreAllMocks();

      // An entry saved before a package changes is not used: the package is read again.
      dropLatestPackageClientBoundaryCache();
      fs.writeFileSync(
        path.join(root, "node_modules", "late-kit", "index.js"),
        "export function Late() { return null; }\n",
      );
      expect(inspect()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the latest dev cache warm across ordinary app edits while invalidating dependency, config, and linked workspace edits", async () => {
    const { root, cacheFile } = createProject();
    // Add a symlinked workspace package outside node_modules to verify realpath invalidation.
    const linkedPkgDir = path.join(root, "packages", "linked-ui");
    writeFiles(root, {
      "packages/linked-ui/package.json": JSON.stringify({
        name: "linked-ui",
        main: "./dist/index.js",
      }),
      "packages/linked-ui/dist/index.js": 'export * from "./badge.js";\n',
      "packages/linked-ui/dist/badge.js":
        '"use client";\nexport function Badge() { return null; }\n',
      "src/components/linked-consumer.tsx":
        'import { Badge } from "linked-ui";\nexport function LinkedConsumer() { return <Badge />; }\n',
    });
    fs.symlinkSync(linkedPkgDir, path.join(root, "node_modules", "linked-ui"), "junction");

    const config = await resolveConfig({ root, srcDir: "src" }, "development");
    const routeManager = new RouteManager(config);
    await routeManager.discoverRoutes();
    routeManager.usePackageClientBoundaryCacheFile(cacheFile);
    routeManager.generateClientManifest(root);

    const toolbar = path.join(root, "src", "components", "toolbar.tsx");
    const linkedConsumer = path.join(root, "src", "components", "linked-consumer.tsx");
    const inspectUiKit = () =>
      routeManager.inspectPackages(() => isFarmPackageClientBoundary(toolbar, "ui-kit", root));
    const inspectLinked = () =>
      routeManager.inspectPackages(() =>
        isFarmPackageClientBoundary(linkedConsumer, "linked-ui", root),
      );

    expect(inspectUiKit()).toBe(true);
    expect(inspectLinked()).toBe(true);

    // Editing an ordinary app source file outside inspected packages must not drop latestDevCache
    // or force re-reading the persisted cache / re-statting transitive node_modules files.
    const readFileSyncSpy = vi.spyOn(fs, "readFileSync");
    const statSyncSpy = vi.spyOn(fs, "statSync");
    dropLatestPackageClientBoundaryCache(path.join(root, "src", "app", "page.tsx"));
    expect(inspectUiKit()).toBe(true);
    expect(inspectLinked()).toBe(true);
    expect(readFileSyncSpy).not.toHaveBeenCalledWith(cacheFile, "utf8");
    const transitiveStats = statSyncSpy.mock.calls.filter(
      ([target]) =>
        typeof target === "string" &&
        (target.endsWith("button.js") || target.includes(`${path.sep}icons${path.sep}`)),
    );
    expect(transitiveStats).toEqual([]);
    vi.restoreAllMocks();

    // Editing a linked workspace package via its real path outside node_modules drops the cache.
    const linkedBadge = path.join(linkedPkgDir, "dist", "badge.js");
    fs.writeFileSync(linkedBadge, "export function Badge() { return null; }\n");
    dropLatestPackageClientBoundaryCache(linkedBadge);
    expect(inspectLinked()).toBe(false);

    // Editing a dependency inside node_modules drops the cache immediately.
    const buttonFile = path.join(root, "node_modules", "ui-kit", "dist", "button.js");
    fs.writeFileSync(buttonFile, "export function Button() { return null; }\n");
    dropLatestPackageClientBoundaryCache(buttonFile);
    expect(inspectUiKit()).toBe(false);

    // Editing package.json or tsconfig.json drops the cache so resolution changes take effect.
    expect(inspectUiKit()).toBe(false);
    const cacheReadSpy = vi.spyOn(fs, "readFileSync");
    dropLatestPackageClientBoundaryCache(path.join(root, "package.json"));
    expect(inspectUiKit()).toBe(false);
    expect(cacheReadSpy).toHaveBeenCalledWith(cacheFile, "utf8");
  });

  it("gives the island containers transform the latest dev plan's inspections", async () => {
    const { root, cacheFile } = createProject();
    const experimental = { serverComponents: { mode: "islands" as const } };
    const config = await resolveConfig({ root, srcDir: "src", experimental }, "development");
    const routeManager = new RouteManager(config);
    await routeManager.discoverRoutes();
    routeManager.usePackageClientBoundaryCacheFile(cacheFile);
    routeManager.generateClientManifest(root);

    const transformer = (plugins: unknown[]) => {
      const { handler } = islandContainersTransform(root, plugins);
      return (file: string) => handler(inList(fs.readFileSync(file, "utf8")), file);
    };
    const farm = {
      name: "farm",
      api: { inspectPackages: <T>(operation: () => T) => routeManager.inspectPackages(operation) },
    };
    const transform = transformer([farm]);
    const files = ["src/components/toolbar.tsx", "src/app/page.tsx", "src/app/docs/page.tsx"].map(
      (file) => path.join(root, file),
    );
    const expected = files.map(transformer([]));

    // Each server module the dev server transforms reads none of the packages the plan inspected.
    const { reads } = countPackageReads();
    expect(files.map(transform)).toEqual(expected);
    expect(reads).toEqual([]);
  });

  it("gives a build's transforms the build's inspections, though Rolldown runs them outside it", async () => {
    const { root, cacheFile } = createProject();
    const experimental = { serverComponents: { mode: "islands" as const } };
    const transformer = (plugins: unknown[]) => {
      const { handler } = islandContainersTransform(root, plugins);
      return (file: string) => handler(inList(fs.readFileSync(file, "utf8")), file);
    };
    // Both import `ui-kit` and `ui-kit/extra`.
    const files = ["src/components/toolbar.tsx", "src/app/docs/page.tsx"].map((file) =>
      path.join(root, file),
    );
    const expected = files.map(transformer([]));

    // Rolldown calls a build's plugin hooks from native code, in no async context of the build.
    const outsideBuild = AsyncLocalStorage.snapshot();
    const transformed = await withPackageClientBoundaryCache(async () => {
      usePackageClientBoundaryCacheFile(cacheFile);
      const transform = transformer([farmPlugin({ root, experimental })]);
      const { reads } = countPackageReads();
      return files.map((file) => {
        const before = reads.length;
        const code = outsideBuild(() => transform(file));
        return { code, readPackageFiles: reads.length > before };
      });
    });
    expect(transformed.map(({ code }) => code)).toEqual(expected);
    // The second module reads none of the packages the first one's inspections read.
    expect(transformed.map(({ readPackageFiles }) => readPackageFiles)).toEqual([true, false]);
    // And the next build starts from them.
    expect(Object.keys(JSON.parse(fs.readFileSync(cacheFile, "utf8")).entries)).not.toEqual([]);
  });

  it("skips a server module with no container element before reading the packages it imports", () => {
    const { root } = createProject();
    const transform = islandContainersTransform(root, []);
    const file = path.join(root, "src", "app", "docs", "page.tsx");
    const code = fs.readFileSync(file, "utf8");

    // The bundler does not call the transform for it, only for its client components in a list.
    expect(transform.filter.code.test(code)).toBe(false);
    expect(transform.filter.code.test(inList(code))).toBe(true);
    // Called anyway, it returns before reading `ui-kit`, which the module imports.
    const { reads } = countPackageReads();
    expect(transform.handler(code, file)).toBeNull();
    expect(reads).toEqual([]);
    expect(transform.handler(inList(code), file)?.code).toContain("<__FarmIslandContainer__><ul>");
    expect(reads).not.toEqual([]);
  });
});

describe("incremental dev replans", () => {
  async function plannedProject(islands = false, files: Record<string, string> = {}) {
    const project = createProject();
    writeFiles(project.root, files);
    const config = await resolveConfig(
      {
        root: project.root,
        srcDir: "src",
        ...(islands ? { experimental: { serverComponents: { mode: "islands" as const } } } : {}),
      },
      "development",
    );
    const fresh = async () => {
      const manager = new RouteManager(config);
      await manager.discoverRoutes();
      return manager.generateClientManifest(project.root);
    };
    const routeManager = new RouteManager(config);
    await routeManager.discoverRoutes();
    routeManager.trackSourceChanges();
    routeManager.generateClientManifest(project.root);
    return { ...project, routeManager, fresh };
  }

  function countSourceReads(): string[] {
    const reads: string[] = [];
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...rest: []
    ) => {
      if (typeof file === "string") reads.push(file);
      return readFileSync.call(fs, file, ...rest);
    }) as typeof fs.readFileSync);
    return reads;
  }

  it("replans only the route modules that read an edited file, as a full plan would", async () => {
    const { root, routeManager, fresh } = await plannedProject();
    const clientNav = path.join(root, "src", "components", "client-nav.tsx");
    fs.writeFileSync(
      clientNav,
      '"use client";\nimport { Icon1 } from "ui-kit/icons";\nexport const island = "idle";\nexport function ClientNav() { return <Icon1 />; }\n',
    );
    routeManager.noteSourceChange(clientNav, "update");
    const reads = countSourceReads();
    const replanned = routeManager.regenerateClientManifest(root);
    vi.restoreAllMocks();
    expect(replanned).toEqual(await fresh());
    expect(replanned.routes.find((route) => route.pattern === "/docs")).toMatchObject({
      isolatedBoundaries: [expect.objectContaining({ islandStrategy: "idle" })],
    });
    // Every module the edit did not change is answered from the kept snapshot.
    expect(new Set(reads.filter((file) => file.startsWith(path.join(root, "src"))))).toEqual(
      new Set([clientNav]),
    );
  });

  it("needs no replan for an edit inside a client component that keeps what plans read", async () => {
    const { root, routeManager, fresh } = await plannedProject();
    const clientNav = path.join(root, "src", "components", "client-nav.tsx");
    const original = fs.readFileSync(clientNav, "utf8");
    // The route types the dev server writes as it starts are not modules a plan reads.
    const types = path.join(root, "src", "farm.d.ts");
    fs.writeFileSync(types, "export {};\n");
    routeManager.noteSourceChange(types, "create");
    expect(routeManager.isEditPlanNeutral(types)).toBe(true);
    fs.writeFileSync(
      clientNav,
      original.replace("return <Icon1 />", "return <nav><Icon1 /></nav>"),
    );
    routeManager.noteSourceChange(clientNav, "update");
    expect(routeManager.isEditPlanNeutral(clientNav)).toBe(true);
    // The plan it keeps is the one a full plan makes.
    expect(routeManager.generateClientManifest(root)).toEqual(await fresh());

    // A deferred strategy changes what the plan reads.
    fs.writeFileSync(
      clientNav,
      original.replace("export function", 'export const island = "idle";\nexport function'),
    );
    expect(routeManager.isEditPlanNeutral(clientNav)).toBe(false);
  });

  it("needs no replan for an edit inside a server component that keeps what plans read", async () => {
    const { root, routeManager, fresh } = await plannedProject();
    const toolbar = path.join(root, "src", "components", "toolbar.tsx");
    const original = fs.readFileSync(toolbar, "utf8");
    fs.writeFileSync(
      toolbar,
      original.replace(
        "return <><Button /><Extra /></>",
        'return <><header className="toolbar">Toolbar v2</header><Button /><Extra /></>',
      ),
    );
    routeManager.noteSourceChange(toolbar, "update");
    expect(routeManager.isEditPlanNeutral(toolbar)).toBe(true);
    expect(routeManager.generateClientManifest(root)).toEqual(await fresh());

    // Rendering a client component a data-dependent number of times changes what the plan reads.
    const edited = fs.readFileSync(toolbar, "utf8");
    fs.writeFileSync(
      toolbar,
      original.replace(
        "return <><Button /><Extra /></>",
        "return <>{[1, 2].map(() => <Button />)}<Extra /></>",
      ),
    );
    expect(routeManager.isEditPlanNeutral(toolbar)).toBe(false);
    fs.writeFileSync(toolbar, edited);

    // A replan for another reason keeps every route module's plan: it reads the edited file alone.
    const reads = countSourceReads();
    const replanned = routeManager.regenerateClientManifest(root);
    vi.restoreAllMocks();
    expect(replanned).toEqual(await fresh());
    expect(new Set(reads.filter((file) => file.startsWith(path.join(root, "src"))))).toEqual(
      new Set([toolbar]),
    );
  });

  // Each edit lands on the plan the edits before it left; whether the dev server keeps a plan or
  // replans, it is the plan a fresh dev server makes of the files as they are.
  for (const islands of [false, true]) {
    it(`keeps or replans as a fresh plan would across edits to server modules${islands ? " in islands mode" : ""}`, async () => {
      const { root, routeManager, fresh } = await plannedProject(islands);
      const toolbar = path.join(root, "src", "components", "toolbar.tsx");
      const layout = path.join(root, "src", "app", "layout.tsx");
      const docs = path.join(root, "src", "app", "docs", "page.tsx");
      const read = (file: string) => fs.readFileSync(file, "utf8");
      const toolbarSource = read(toolbar);
      const layoutSource = read(layout);
      const docsSource = read(docs);
      const body = "return <><Button /><Extra /></>";
      const edits: Array<{ file: string; source: string; neutral?: boolean }> = [
        {
          file: toolbar,
          source: toolbarSource.replace(body, "return <><b>Tools</b>: <Button /><Extra /></>"),
          neutral: true,
        },
        {
          // Its client components no longer stand where a table or a list renders the toolbar.
          file: toolbar,
          source: toolbarSource.replace(body, "return <nav>Tools: <Button /><Extra /></nav>"),
          neutral: false,
        },
        {
          file: toolbar,
          source: toolbarSource.replace(body, 'return <nav id="tools"><Button /><Extra /></nav>'),
          neutral: true,
        },
        {
          file: toolbar,
          source: toolbarSource.replace(
            body,
            'return <nav data-x="1">Don\'t <Button /> {/* <Extra /> */}<Extra /></nav>',
          ),
        },
        {
          file: toolbar,
          source: toolbarSource.replace(
            body,
            'return <nav title="export * from \'ui-kit\'">import x from "y"<Button /><Extra /></nav>',
          ),
        },
        {
          file: toolbar,
          source: toolbarSource.replace(
            body,
            "return <table><tbody><tr><td><Button /></td></tr></tbody></table>",
          ),
        },
        {
          file: toolbar,
          source: toolbarSource.replace(body, "return <Button icon={<Extra />} />"),
        },
        {
          file: toolbar,
          source: toolbarSource.replace(
            body,
            "return <>{[1, 2].map((n) => <Button key={n} />)}<Extra /></>",
          ),
          neutral: false,
        },
        {
          file: toolbar,
          source: toolbarSource.replace(body, "return <><Button /><Extra /><Button /></>"),
        },
        {
          file: toolbar,
          source: toolbarSource.replace(
            "export function",
            "export default async function Main() { return null; }\nexport function",
          ),
        },
        {
          file: toolbar,
          source: `import { ClientNav } from "./client-nav";\n${toolbarSource.replace(body, "return <><Button /><ClientNav /></>")}`,
          neutral: false,
        },
        { file: toolbar, source: `${toolbarSource}export const hydrate = true;\n`, neutral: false },
        { file: toolbar, source: `"use client";\n${toolbarSource}`, neutral: false },
        {
          file: toolbar,
          source: toolbarSource.replace(body, "return <><Button /><Extra /></> // v3"),
        },
        {
          file: layout,
          source: layoutSource.replace(
            "<><Toolbar />{children}</>",
            "<><Toolbar /><p>Docs</p>{children}</>",
          ),
          neutral: true,
        },
        {
          file: layout,
          source: layoutSource.replace("export default function", "export default async function"),
        },
        {
          file: docs,
          source: docsSource.replace(
            "<><ClientNav /><Extra /><Button /></>",
            "<><p>Docs</p><ClientNav /><Extra /><Button /></>",
          ),
          neutral: true,
        },
        {
          file: docs,
          source: docsSource.replace("export default async function", "export default function"),
          neutral: false,
        },
        { file: docs, source: 'export { default } from "../blog/page";\n', neutral: false },
        { file: toolbar, source: toolbarSource },
        { file: layout, source: layoutSource },
        { file: docs, source: docsSource },
      ];
      for (const [index, edit] of edits.entries()) {
        fs.writeFileSync(edit.file, edit.source);
        routeManager.noteSourceChange(edit.file, "update");
        const neutral = routeManager.isEditPlanNeutral(edit.file);
        if (edit.neutral !== undefined) expect([index, neutral]).toEqual([index, edit.neutral]);
        const plan = neutral
          ? routeManager.generateClientManifest(root)
          : routeManager.regenerateClientManifest(root);
        expect([index, plan]).toEqual([index, await fresh()]);
      }
    });
  }

  it("sees an edit the watcher did not report", async () => {
    const { root, routeManager, fresh } = await plannedProject();
    const clientNav = path.join(root, "src", "components", "client-nav.tsx");
    fs.writeFileSync(
      clientNav,
      '"use client";\nimport { Icon1 } from "ui-kit/icons";\nexport const island = "visible";\nexport function ClientNav() { return <Icon1 />; }\n',
    );
    const future = new Date(Date.now() + 5_000);
    fs.utimesSync(clientNav, future, future);
    const replanned = routeManager.regenerateClientManifest(root);
    expect(replanned).toEqual(await fresh());
    expect(replanned.routes.find((route) => route.pattern === "/docs")).toMatchObject({
      isolatedBoundaries: [expect.objectContaining({ islandStrategy: "visible" })],
    });
  });

  it("replans every route module after a plan fails partway", async () => {
    const { root, routeManager, fresh } = await plannedProject(false, {
      "src/components/widget.tsx": '"use client";\nexport function Widget() { return null; }\n',
      "src/components/counter.tsx": '"use client";\nexport function Counter() { return null; }\n',
      "src/components/footer.tsx":
        'import { Widget } from "./widget";\nexport function Footer() { return <footer><Widget /></footer>; }\n',
      "src/app/a/page.tsx":
        'import { Footer } from "../../components/footer";\nimport { Counter } from "../../components/counter";\nexport default function A() { return <><Footer /><Counter /></>; }\n',
      "src/app/b/page.tsx":
        'import { Footer } from "../../components/footer";\nexport default function B() { return <Footer />; }\n',
    });
    const counter = path.join(root, "src", "components", "counter.tsx");
    const footer = path.join(root, "src", "components", "footer.tsx");
    const counterSource = fs.readFileSync(counter, "utf8");
    const edit = (file: string, source: string) => {
      fs.writeFileSync(file, source);
      routeManager.noteSourceChange(file, "update");
    };

    // A half-typed strategy fails the plan.
    edit(
      counter,
      counterSource.replace("export function", 'export const island = "idl";\nexport function'),
    );
    expect(() => routeManager.regenerateClientManifest(root)).toThrow();
    // This plan reads the new footer for /a, fails at the counter again and never reaches /b.
    edit(footer, "export function Footer() { return <footer>plain</footer>; }\n");
    expect(() => routeManager.regenerateClientManifest(root)).toThrow();
    // The plan the dev server kept is the one from before the failures, so no edit keeps it.
    edit(footer, "export function Footer() { return <footer>plain v2</footer>; }\n");
    expect(routeManager.isEditPlanNeutral(footer)).toBe(false);

    edit(counter, counterSource);
    expect(routeManager.regenerateClientManifest(root)).toEqual(await fresh());
  });

  it("replans every route module after a source file is added", async () => {
    const { root, routeManager, fresh } = await plannedProject();
    const added = path.join(root, "src", "components", "added.tsx");
    fs.writeFileSync(added, "export const added = true;\n");
    routeManager.noteSourceChange(added, "create");
    const reads = countSourceReads();
    const replanned = routeManager.regenerateClientManifest(root);
    vi.restoreAllMocks();
    expect(replanned).toEqual(await fresh());
    expect(reads).toContain(path.join(root, "src", "app", "about", "page.tsx"));
  });

  it("replans after an edit to a linked workspace package, resolving each package link once", async () => {
    const { root } = createProject();
    const badge = path.join(root, "workspace", "linked-ui", "index.js");
    writeFiles(root, {
      "workspace/linked-ui/package.json": JSON.stringify({ name: "linked-ui", main: "./index.js" }),
      "workspace/linked-ui/index.js": "export function Badge() { return null; }\n",
      "src/app/linked/page.tsx":
        'import { Badge } from "linked-ui";\nexport default function Linked() { return <Badge />; }\n',
    });
    fs.symlinkSync(path.dirname(badge), path.join(root, "node_modules", "linked-ui"), "junction");
    const config = await resolveConfig({ root, srcDir: "src" }, "development");
    const fresh = async () => {
      const manager = new RouteManager(config);
      await manager.discoverRoutes();
      return manager.generateClientManifest(root);
    };
    const routeManager = new RouteManager(config);
    await routeManager.discoverRoutes();
    routeManager.trackSourceChanges();
    const realpaths: string[] = [];
    const realpathSync = fs.realpathSync;
    vi.spyOn(fs, "realpathSync").mockImplementation(((file: fs.PathLike, ...rest: []) => {
      realpaths.push(String(file));
      return realpathSync.call(fs, file, ...rest);
    }) as typeof fs.realpathSync);
    const planned = routeManager.generateClientManifest(root);
    vi.restoreAllMocks();
    // The plan read every file of ui-kit's icon barrel, and resolved only the package directory.
    const uiKit = path.join(root, "node_modules", "ui-kit");
    expect(realpaths.filter((file) => file.startsWith(`${uiKit}${path.sep}`))).toEqual([]);

    fs.writeFileSync(
      badge,
      '"use client";\nexport const island = "idle";\nexport function Badge() { return null; }\n',
    );
    routeManager.noteSourceChange(badge, "update");
    const replanned = routeManager.regenerateClientManifest(root);
    expect(replanned).not.toEqual(planned);
    expect(replanned).toEqual(await fresh());
  });

  it("resolves each package entry's real path once, and none when an edit replans", async () => {
    const { root } = createProject();
    const badge = path.join(root, "workspace", "linked-ui", "index.js");
    writeFiles(root, {
      "workspace/linked-ui/package.json": JSON.stringify({ name: "linked-ui", main: "./index.js" }),
      "workspace/linked-ui/index.js": "export function Badge() { return null; }\n",
      "src/app/linked/page.tsx":
        'import { Badge } from "linked-ui";\nexport default function Linked() { return <Badge />; }\n',
      "src/app/linked/again/page.tsx":
        'import { Badge } from "linked-ui";\nexport default function Again() { return <Badge />; }\n',
    });
    fs.symlinkSync(path.dirname(badge), path.join(root, "node_modules", "linked-ui"), "junction");
    // Islands mode resolves the packages a server module imports, to write client references.
    const config = await resolveConfig(
      { root, srcDir: "src", experimental: { serverComponents: { mode: "islands" } } },
      "development",
    );
    const routeManager = new RouteManager(config);
    await routeManager.discoverRoutes();
    routeManager.trackSourceChanges();
    const realpaths: string[] = [];
    const realpathSync = fs.realpathSync;
    vi.spyOn(fs, "realpathSync").mockImplementation(((file: fs.PathLike, ...rest: []) => {
      realpaths.push(path.relative(root, String(file)));
      return realpathSync.call(fs, file, ...rest);
    }) as typeof fs.realpathSync);
    routeManager.generateClientManifest(root);
    const count = (file: string) => realpaths.filter((entry) => entry === file).length;
    // Several route modules import each package.
    expect(count(path.join("node_modules", "ui-kit", "dist", "index.js"))).toBe(1);
    expect(count(path.join("node_modules", "server-utils", "lib", "index.js"))).toBe(1);

    // The docs and blog pages replan, importing the same packages from the same directories.
    realpaths.length = 0;
    const clientNav = path.join(root, "src", "components", "client-nav.tsx");
    fs.writeFileSync(
      clientNav,
      '"use client";\nimport { Icon1 } from "ui-kit/icons";\nexport const island = "idle";\nexport function ClientNav() { return <Icon1 />; }\n',
    );
    routeManager.noteSourceChange(clientNav, "update");
    const replanned = routeManager.regenerateClientManifest(root);
    vi.restoreAllMocks();
    expect(realpaths).toEqual([]);
    const manager = new RouteManager(config);
    await manager.discoverRoutes();
    expect(replanned).toEqual(manager.generateClientManifest(root));
  });

  it("maps each file plans read to its watched path once, however many route modules read it", async () => {
    const { root } = createProject();
    const config = await resolveConfig({ root, srcDir: "src" }, "development");
    const routeManager = new RouteManager(config);
    await routeManager.discoverRoutes();
    routeManager.trackSourceChanges();
    // The layout, the home page, the docs page and both server-utils pages read ui-kit's entry.
    const uiKit = path.join(root, "node_modules", "ui-kit", "dist", "index.js");
    const segment = `${path.sep}node_modules${path.sep}`;
    const lastIndexOf = String.prototype.lastIndexOf;
    let lookups = 0;
    vi.spyOn(String.prototype, "lastIndexOf").mockImplementation(function (
      this: string,
      ...args: [string, number?]
    ) {
      // The package inspection also finds the entry's package directory, to read it by real path.
      if (
        args[0] === segment &&
        String(this) === uiKit &&
        /\bplanSourcePath\b/.test(String(new Error().stack))
      ) {
        lookups++;
      }
      return Reflect.apply(lastIndexOf, this, args);
    });
    routeManager.generateClientManifest(root);
    expect(lookups).toBe(1);

    // The docs and blog pages replan; the docs page reads ui-kit's entry again.
    const clientNav = path.join(root, "src", "components", "client-nav.tsx");
    fs.writeFileSync(
      clientNav,
      '"use client";\nimport { Icon1 } from "ui-kit/icons";\nexport const island = "idle";\nexport function ClientNav() { return <Icon1 />; }\n',
    );
    routeManager.noteSourceChange(clientNav, "update");
    const replanned = routeManager.regenerateClientManifest(root);
    vi.restoreAllMocks();
    expect(lookups).toBe(1);
    const manager = new RouteManager(config);
    await manager.discoverRoutes();
    expect(replanned).toEqual(manager.generateClientManifest(root));
  });

  it("maps the files of a package inspection once per plan, however many route modules reuse it", async () => {
    const { root, cacheFile } = createProject();
    const iconRow = path.join(root, "src", "components", "icon-row.tsx");
    writeFiles(root, {
      "src/components/icon-row.tsx":
        'import { Icon3 } from "ui-kit/icons";\nexport function IconRow() { return <Icon3 />; }\n',
      ...Object.fromEntries(
        Array.from({ length: 6 }, (_, index) => [
          `src/app/icons-${index}/page.tsx`,
          'import { IconRow } from "../../components/icon-row";\nexport default function Icons() { return <IconRow />; }\n',
        ]),
      ),
    });
    const config = await resolveConfig({ root, srcDir: "src" }, "development");
    const routeManager = new RouteManager(config);
    await routeManager.discoverRoutes();
    routeManager.trackSourceChanges();
    routeManager.usePackageClientBoundaryCacheFile(cacheFile);
    routeManager.generateClientManifest(root);

    // The six icon pages replan, and each reuses the inspection of ui-kit's icon barrel.
    const icon = path.join(root, "node_modules", "ui-kit", "dist", "icons", "index.js");
    const planSources = (routeManager as unknown as { planSources: Map<string, unknown> })
      .planSources;
    const get = Map.prototype.get;
    let lookups = 0;
    vi.spyOn(Map.prototype, "get").mockImplementation(function (
      this: Map<unknown, unknown>,
      key: unknown,
    ) {
      if (this === planSources && key === icon) lookups++;
      return Reflect.apply(get, this, [key]);
    });
    fs.writeFileSync(
      iconRow,
      'import { Icon4 } from "ui-kit/icons";\nexport function IconRow() { return <Icon4 />; }\n',
    );
    routeManager.noteSourceChange(iconRow, "update");
    const replanned = routeManager.regenerateClientManifest(root);
    vi.restoreAllMocks();
    expect(lookups).toBe(1);
    const manager = new RouteManager(config);
    await manager.discoverRoutes();
    expect(replanned).toEqual(manager.generateClientManifest(root));
  });

  it("replans every route module without tracking", async () => {
    const { root, routeManager } = await plannedProject();
    const config = await resolveConfig({ root, srcDir: "src" }, "development");
    const untracked = new RouteManager(config);
    await untracked.discoverRoutes();
    untracked.generateClientManifest(root);
    const reads = countSourceReads();
    untracked.regenerateClientManifest(root);
    vi.restoreAllMocks();
    expect(reads).toContain(path.join(root, "src", "app", "about", "page.tsx"));
    expect(routeManager).toBeDefined();
  });

  it("parses a workspace package's entry once in a plan, however many routes import it", async () => {
    const entry = "// linked-ui\nexport function Badge() { return null; }\n";
    const plan = async (routes: string[]) => {
      const { root } = createProject();
      const ui = path.join(root, "workspace", "linked-ui");
      writeFiles(root, {
        "workspace/linked-ui/package.json": JSON.stringify({
          name: "linked-ui",
          main: "./index.js",
        }),
        "workspace/linked-ui/index.js": entry,
        ...Object.fromEntries(
          routes.map((route) => [
            `src/app/${route}/page.tsx`,
            'import { Badge } from "linked-ui";\nexport default function Page() { return <Badge />; }\n',
          ]),
        ),
      });
      fs.symlinkSync(ui, path.join(root, "node_modules", "linked-ui"), "junction");
      const config = await resolveConfig(
        { root, srcDir: "src", experimental: { serverComponents: { mode: "islands" } } },
        "development",
      );
      const routeManager = new RouteManager(config);
      await routeManager.discoverRoutes();
      // Parsing a module's client metadata checks its source for a `hydrate` export.
      const includes = String.prototype.includes;
      let parses = 0;
      vi.spyOn(String.prototype, "includes").mockImplementation(function (
        this: string,
        search: string,
        position?: number,
      ) {
        if (search === "hydrate" && String(this) === entry) parses++;
        return includes.call(this, search, position);
      });
      routeManager.generateClientManifest(root);
      vi.restoreAllMocks();
      return parses;
    };
    const one = await plan(["a"]);
    const three = await plan(["a", "b", "c"]);
    expect(one).toBeGreaterThan(0);
    expect(three).toBe(one);
  });

  it("reads a shared module's import bindings once in a plan, however many routes reach it", async () => {
    const plan = async (routes: string[]) => {
      const { root } = createProject();
      writeFiles(root, {
        "src/components/shared-widget.tsx":
          '"use client";\nexport function SharedWidget() { return null; }\n',
        "src/components/shared-panel.tsx":
          'import { SharedWidget } from "./shared-widget";\nexport function SharedPanel() { return <SharedWidget />; }\n',
        ...Object.fromEntries(
          routes.map((route) => [
            `src/app/${route}/page.tsx`,
            'import { SharedPanel } from "../../components/shared-panel";\nexport default function Page() { return <SharedPanel />; }\n',
          ]),
        ),
      });
      const config = await resolveConfig(
        { root, srcDir: "src", experimental: { serverComponents: { mode: "islands" } } },
        "development",
      );
      const routeManager = new RouteManager(config);
      await routeManager.discoverRoutes();
      // Reading a module's import bindings collects each specifier's names from a set.
      const from = Array.from;
      let reads = 0;
      vi.spyOn(Array, "from").mockImplementation(((...args: Parameters<typeof Array.from>) => {
        if (args[0] instanceof Set && args[0].has("SharedWidget")) reads++;
        return from.apply(Array, args);
      }) as typeof Array.from);
      routeManager.generateClientManifest(root);
      vi.restoreAllMocks();
      return reads;
    };
    const one = await plan(["a"]);
    const three = await plan(["a", "b", "c"]);
    expect(one).toBeGreaterThan(0);
    expect(three).toBe(one);
  });
});

describe("source snapshot", () => {
  it("plans the same and reads each shared module once across a plan's routes", () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-source-snapshot-")));
    tempDirs.push(root);
    const files: Record<string, string> = {
      "src/ui/index.ts": Array.from(
        { length: 8 },
        (_, index) => `export { Part${index} } from "./part-${index}";`,
      ).join("\n"),
      "src/ui/counter.tsx":
        '"use client";\nimport { useState } from "react";\nexport function Counter() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{n}</button>; }\n',
    };
    for (let index = 0; index < 8; index++) {
      files[`src/ui/part-${index}.tsx`] =
        `export function Part${index}({ children }) { return <div>{children}</div>; }\n`;
    }
    const pages: string[] = [];
    for (let index = 0; index < 12; index++) {
      const page = `src/app/page-${index}/page.tsx`;
      files[page] =
        `import { Part${index % 8} } from "../../ui";\nimport { Counter } from "../../ui/counter";\nexport default async function Page() { return <Part${index % 8}><Counter /></Part${index % 8}>; }\n`;
      pages.push(path.join(root, page));
    }
    writeFiles(root, files);
    const plan = () =>
      pages.map((page) =>
        getClientModuleHydrationPlan(page, root, "off", {
          asyncOwnerIslands: true,
          serverOwners: true,
        }),
      );
    const expected = plan();
    expect(expected.every((entry) => entry.isolatedBoundaries.length === 1)).toBe(true);

    const reads: string[] = [];
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...rest: []
    ) => {
      if (typeof file === "string") reads.push(file);
      return readFileSync.call(fs, file, ...rest);
    }) as typeof fs.readFileSync);
    expect(withFarmSourceSnapshot(plan)).toEqual(expected);
    const barrel = path.join(root, "src", "ui", "index.ts");
    const counter = path.join(root, "src", "ui", "counter.tsx");
    expect(reads.filter((file) => file === barrel)).toHaveLength(1);
    expect(reads.filter((file) => file === counter)).toHaveLength(1);
  });

  it("answers a later analysis from an earlier plan's store without adding to it", () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-source-snapshot-")));
    tempDirs.push(root);
    writeFiles(root, {
      "src/ui/index.ts": 'export { Counter } from "./counter";\n',
      "src/ui/counter.tsx":
        '"use client";\nimport { useState } from "react";\nexport function Counter() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{n}</button>; }\n',
      "src/app/a/page.tsx":
        'import { Counter } from "../../ui";\nexport default async function Page() { return <Counter />; }\n',
      "src/app/b/page.tsx":
        'import { Counter } from "../../ui";\nexport default async function Page() { return <main><Counter /></main>; }\n',
    });
    const plan = (page: string) =>
      getClientModuleHydrationPlan(path.join(root, "src/app", page, "page.tsx"), root, "off", {
        asyncOwnerIslands: true,
        serverOwners: true,
      });
    const expected = plan("b");
    // A build's store: filled by the route manager's plan, never stamped (nothing edits sources).
    const store = new FarmSourceSnapshotStore(false);
    withFarmSourceSnapshot(() => plan("a"), store);
    const size = () => [...store.entries.values()].reduce((total, scope) => total + scope.size, 0);
    const filled = size();
    expect(filled).toBeGreaterThan(0);

    const reads: string[] = [];
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...rest: []
    ) => {
      if (typeof file === "string") reads.push(file);
      return readFileSync.call(fs, file, ...rest);
    }) as typeof fs.readFileSync);
    expect(withFarmSourceSnapshotOf(store, () => plan("b"))).toEqual(expected);
    // The barrel and the client component come from the store; only the new page is read.
    expect(reads.filter((file) => file.startsWith(path.join(root, "src/ui")))).toEqual([]);
    expect(reads).toContain(path.join(root, "src/app/b/page.tsx"));
    expect(size()).toBe(filled);
  });

  it("checks each folder's node_modules, a package.json and the alias config once per plan", () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-plan-lookups-")));
    tempDirs.push(root);
    const pages = Array.from({ length: 10 }, (_, index) =>
      path.join(root, `src/app/page-${index}/page.tsx`),
    );
    writeFiles(root, {
      "package.json": '{"name":"app"}',
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@ui/*": ["./src/ui/*"] } } }),
      "src/ui/button.tsx": "export const Button = () => null;\n",
      "src/ui2/button.tsx": "export const Button = () => null;\n",
      "node_modules/kit/package.json": JSON.stringify({
        name: "kit",
        exports: { "./a": "./a.js", "./b": "./b.js" },
      }),
      "node_modules/kit/a.js": "export const a = 1;\n",
      "node_modules/kit/b.js": "export const b = 1;\n",
      ...Object.fromEntries(pages.map((page) => [path.relative(root, page), ""])),
    });
    const store = new FarmSourceSnapshotStore();
    const plan = () =>
      withFarmSourceSnapshot(
        () =>
          pages.map((page) =>
            ["kit/a", "kit/b", "@ui/button"].map(
              (specifier) => resolveImportedModule(page, specifier, root).path,
            ),
          ),
        store,
      );
    const exists = vi.spyOn(fs, "existsSync");
    const stat = vi.spyOn(fs, "statSync");
    const read = vi.spyOn(fs, "readFileSync");
    const calls = (spy: { mock: { calls: unknown[][] } }, file: string) =>
      spy.mock.calls.filter(([target]) => target === file).length;

    const ui = (directory: string) => path.join(root, directory, "button.tsx");
    const kit = (file: string) => path.join(root, "node_modules/kit", file);
    expect(plan()).toEqual(pages.map(() => [kit("a.js"), kit("b.js"), ui("src/ui")]));
    // Ten route folders resolve the package twice each: every folder on the way up is asked once.
    const inApp = exists.mock.calls.filter(
      ([target]) => typeof target === "string" && target.startsWith(path.join(root, "src/app")),
    );
    expect(inApp.length).toBe(pages.length + 1);
    expect(calls(read, kit("package.json"))).toBe(1);
    // Read and stamped by the alias check, then stamped once more as the plan finishes.
    expect(calls(stat, path.join(root, "tsconfig.json"))).toBeLessThanOrEqual(3);

    // Every resolution through an alias depends on the config, including the ones whose plan
    // reused the aliases another route module read: a changed tsconfig re-resolves them all.
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { paths: { "@ui/*": ["./src/ui2/*"] } } }),
    );
    store.refresh();
    expect(plan()).toEqual(pages.map(() => [kit("a.js"), kit("b.js"), ui("src/ui2")]));
  });

  it("runs a check aside from an active plan: from its store, adding and tracing nothing", () => {
    const store = new FarmSourceSnapshotStore();
    let computed = 0;
    const ask = (key: string) =>
      memoizeInFarmSourceSnapshot("check", key, () => {
        computed++;
        noteFarmSourceRead(`/app/src/${key}.tsx`);
        return key;
      });
    withFarmSourceSnapshot(() => ask("kept"), store);
    const size = () => [...store.entries.values()].reduce((total, scope) => total + scope.size, 0);
    const filled = size();
    const traced = withFarmSourceSnapshot(
      () =>
        traceFarmSourceReads(() =>
          withFarmSourceSnapshotAside(store, () => [ask("kept"), ask("new"), ask("new")]),
        ),
      store,
    );
    expect(traced.result).toEqual(["kept", "new", "new"]);
    // "kept" comes from the store; "new" is computed once and dropped when the check returns.
    expect(computed).toBe(2);
    expect(size()).toBe(filled);
    expect(traced.files).toEqual([]);
  });

  it("keeps a list of files noted whole in a grouped trace, and its files in any other", () => {
    const icons = ["/app/node_modules/ui/icon-1.js", "/app/node_modules/ui/icon-2.js"];
    const grouped = traceFarmSourceReadGroups(() => {
      noteFarmSourceRead("/app/src/page.tsx");
      noteFarmSourceReads(icons);
      noteFarmSourceReads(icons);
      return "planned";
    });
    expect(grouped.result).toBe("planned");
    expect(grouped.files).toEqual(["/app/src/page.tsx"]);
    // The list itself, once: a plan maps each list once however many route modules note it.
    expect(grouped.groups).toHaveLength(1);
    expect(grouped.groups[0]).toBe(icons);

    const flat = traceFarmSourceReads(() => noteFarmSourceReads(icons));
    expect(flat.files).toEqual(icons);

    // A trace inside a grouped one hands its reads to it: a memoized answer lists every file it
    // read, and a grouped trace inside a grouped one passes the list on whole.
    const nested = traceFarmSourceReadGroups(() => {
      const inner = traceFarmSourceReads(() => noteFarmSourceReads(icons));
      expect(inner.files).toEqual(icons);
      const innerGroups = traceFarmSourceReadGroups(() => noteFarmSourceReads(icons));
      expect(innerGroups.groups[0]).toBe(icons);
    });
    expect(nested.files).toEqual(icons);
    expect(nested.groups).toEqual([icons]);
    expect(nested.groups[0]).toBe(icons);

    const outer = traceFarmSourceReads(() =>
      traceFarmSourceReadGroups(() => noteFarmSourceReads(icons)),
    );
    expect(outer.files).toEqual(icons);
  });

  it("takes a normalized absolute path as its own key exactly when path.resolve would", () => {
    const paths = [
      "/",
      "/app",
      "/app/src/page.tsx",
      "/app/node_modules/.pnpm/ui@1.0.0/node_modules/ui/index.js",
      "/app/.farm/cache.json",
      "/app/..hidden/file.ts",
      "/app/file..ts",
      "/app/.../x",
      "/app/",
      "/app/.",
      "/app/..",
      "/app/./src",
      "/app/../src",
      "//app",
      "/app//src",
      "/.",
      "/..",
      "app/src",
      "./app",
      "",
      "C:\\app\\src",
    ];
    for (const file of paths) {
      expect([file, isNormalizedPosixPath(file)]).toEqual([
        file,
        path.posix.resolve(file) === file,
      ]);
    }

    // Plans key the same normalized paths many times over; only other spellings are resolved.
    const normalized = path.resolve("/app/src/page.tsx");
    const resolve = vi.spyOn(path, "resolve");
    expect(farmSourceSnapshotPathKey("/app/src/page.tsx")).toBe(normalized);
    expect(farmSourceSnapshotPathKey("/app/./src/page.tsx")).toBe(normalized);
    const calls = resolve.mock.calls.length;
    vi.restoreAllMocks();
    expect(calls).toBe(path.sep === "/" ? 1 : 2);
  });

  it("keys a file by one spelling, so a transform's Vite id finds what the plan stored", () => {
    // Vite's Windows ids use forward slashes; plans build paths with path.join (backslashes).
    expect(farmSourceSnapshotPathKey("C:/app/src/app/page.tsx", path.win32)).toBe(
      farmSourceSnapshotPathKey("C:\\app\\src\\app\\page.tsx", path.win32),
    );
    expect(farmSourceSnapshotPathKey("C:/app/src/app", path.win32)).toBe("C:\\app\\src\\app");

    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-source-snapshot-")));
    tempDirs.push(root);
    writeFiles(root, {
      "node_modules/toggle-kit/package.json": JSON.stringify({
        name: "toggle-kit",
        type: "module",
        exports: { ".": "./index.js" },
      }),
      "node_modules/toggle-kit/index.js":
        '"use client";\nexport function Toggle() { return null; }\n',
      "src/app/page.tsx":
        'import { Toggle } from "toggle-kit";\nexport default function Page() { return <Toggle />; }\n',
    });
    const page = path.join(root, "src/app/page.tsx");
    // The same file as another spelling: the plan's path and the id a transform gets differ.
    const id = `${root}/src/./app//page.tsx`;
    const ask = (importer: string) => ({
      boundary: isFarmPackageClientBoundary(importer, "toggle-kit", root),
      client: isFarmPackageClientExport(importer, "toggle-kit", "Toggle"),
    });
    const store = new FarmSourceSnapshotStore(false);
    const planned = withFarmSourceSnapshot(() => ask(page), store);
    expect(planned).toEqual({ boundary: true, client: true });

    const manifest = path.join(root, "node_modules/toggle-kit/package.json");
    const reads: string[] = [];
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...rest: []
    ) => {
      if (typeof file === "string") reads.push(file);
      return readFileSync.call(fs, file, ...rest);
    }) as typeof fs.readFileSync);
    expect(withFarmSourceSnapshotOf(store, () => ask(id))).toEqual(planned);
    // Both answers come from the plan's entries: the manifest is not read again.
    expect(reads.filter((file) => file === manifest)).toEqual([]);
  });

  it("checks a client reference file once in a plan, and again in the next plan", () => {
    const { root } = createProject();
    const reference = path.join(root, ".farm", "client-references", "ui-kit", "Button.tsx");
    const readFileSync = fs.readFileSync;
    let reads = 0;
    vi.spyOn(fs, "readFileSync").mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...rest: []
    ) => {
      if (file === reference) reads++;
      return readFileSync.call(fs, file, ...rest);
    }) as typeof fs.readFileSync);
    // Every route module that imports Button asks for its reference.
    const plan = () =>
      ["a", "b", "c"].map((route) =>
        ensureFarmPackageClientReference(
          root,
          "ui-kit",
          "Button",
          path.join(root, "src/app", route, "page.tsx"),
        ),
      );
    const store = new FarmSourceSnapshotStore(false);
    expect(withFarmSourceSnapshot(plan, store)).toEqual([reference, reference, reference]);
    expect(reads).toBe(1);

    // A reference removed between plans is written again.
    fs.rmSync(reference);
    withFarmSourceSnapshot(plan, store);
    expect(reads).toBe(2);
    expect(fs.existsSync(reference)).toBe(true);
  });

  it("traces a package export once in a plan, however many route directories import it", () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-source-snapshot-")));
    tempDirs.push(root);
    writeFiles(root, {
      "node_modules/icon-kit/package.json": JSON.stringify({
        name: "icon-kit",
        type: "module",
        exports: { ".": "./index.js" },
      }),
      "node_modules/icon-kit/index.js":
        'export { default as Book } from "./icons/book.js";\nexport { default as Code } from "./icons/code.js";\n',
      "node_modules/icon-kit/icons/book.js": "export default function Book() { return null; }\n",
      "node_modules/icon-kit/icons/code.js": "export default function Code() { return null; }\n",
    });
    const book = path.join(root, "node_modules/icon-kit/icons/book.js");
    const statSync = fs.statSync;
    let stats = 0;
    vi.spyOn(fs, "statSync").mockImplementation(((file: fs.PathLike, ...rest: []) => {
      if (file === book) stats++;
      return statSync.call(fs, file, ...rest);
    }) as typeof fs.statSync);
    const plan = (routes: string[]) => {
      stats = 0;
      const answers = withFarmSourceSnapshot(() =>
        routes.map((route) =>
          isFarmPackageClientExport(
            path.join(root, "src/app", route, "page.tsx"),
            "icon-kit",
            "Book",
          ),
        ),
      );
      return { answers, stats };
    };
    const one = plan(["a"]);
    const three = plan(["a", "b", "c"]);
    expect(three.answers).toEqual([false, false, false]);
    expect(one.stats).toBeGreaterThan(0);
    expect(three.stats).toBe(one.stats);
  });
});
