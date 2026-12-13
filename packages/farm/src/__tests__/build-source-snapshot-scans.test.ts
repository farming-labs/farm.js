import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APITypeGenerator } from "../type-generator";
import { resolveConfig } from "../config";
import { RouteManager } from "../routing/route-manager";
import { scanRoutePatterns } from "../routing/generate-route-types";
import { scanAppRouteFiles } from "../routing/scan-app-dir";
import { discoverMiddlewareRoutes } from "../nitro/universal-build";
import { readRouteRenderingDirectiveFromFile } from "../ssg";
import { collectFarmServerBundledPackageInfo } from "../utils/client-component";
import {
  FarmSourceSnapshotStore,
  readFarmDirectoryEntries,
  readFarmSnapshotSource,
  withFarmSourceSnapshot,
  withFarmSourceSnapshotOf,
} from "../utils/source-snapshot";

const tempDirs: string[] = [];

function createTempProject(files: Record<string, string>): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-snapshot-scans-")));
  tempDirs.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(root, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("build source snapshot shared scans and source reads", () => {
  it("reuses directory listings across route, type, API, middleware, and package scans in untracked build snapshots", async () => {
    const root = createTempProject({
      "src/app/layout.tsx":
        "export default function Layout({ children }: any) { return children; }",
      "src/app/page.tsx": '"use ssg";\nexport default function Home() { return null; }',
      "src/app/docs/intro/page.mdx": "# Intro\n",
      "src/app/docs/middleware.ts": "export default function middleware() {}",
      "src/app/api/health/route.ts": "export function GET() { return new Response('ok'); }",
    });
    const appDir = path.join(root, "src", "app");
    const store = new FarmSourceSnapshotStore(false);

    const readdirSpy = vi.spyOn(fs, "readdirSync");

    const scanned = withFarmSourceSnapshot(
      () => scanAppRouteFiles(appDir, ["tsx", "ts", "jsx", "js"]),
      store,
    );
    expect(scanned.pageFiles).toEqual(["docs/intro/page.mdx", "page.tsx"]);
    const initialAppReaddirCalls = readdirSpy.mock.calls.filter(([dir]) =>
      String(dir).startsWith(appDir),
    ).length;
    expect(initialAppReaddirCalls).toBeGreaterThan(0);

    readdirSpy.mockClear();

    const routePatterns = await scanRoutePatterns({
      root,
      srcDir: "src",
      sourceSnapshot: store,
    });
    expect([...routePatterns.pages].sort()).toEqual(["/", "/docs/intro"]);

    const middlewareRoutes = await withFarmSourceSnapshotOf(store, () =>
      discoverMiddlewareRoutes(appDir),
    );
    expect(middlewareRoutes).toEqual([
      { path: "/docs", filePath: path.join(appDir, "docs", "middleware.ts") },
    ]);

    const apiRoutes = new APITypeGenerator(appDir, { sourceSnapshot: store }).scanAPIRoutes();
    expect(apiRoutes.map((route) => route.path)).toEqual(["/api/health"]);

    withFarmSourceSnapshotOf(store, () => collectFarmServerBundledPackageInfo(root));

    // Every directory under src/app was already listed during scanAppRouteFiles.
    const repeatAppReaddirCalls = readdirSpy.mock.calls.filter(([dir]) =>
      String(dir).startsWith(appDir),
    );
    expect(repeatAppReaddirCalls).toEqual([]);
  });

  it("drops cached directory listings after a tracked dev snapshot returns", () => {
    const root = createTempProject({
      "src/app/page.tsx": "export default function Home() { return null; }",
    });
    const appDir = path.join(root, "src", "app");
    const store = new FarmSourceSnapshotStore(true);

    const before = withFarmSourceSnapshot(() => readFarmDirectoryEntries(appDir), store);
    expect(before?.map((entry) => entry.name)).toEqual(["page.tsx"]);

    fs.mkdirSync(path.join(appDir, "about"), { recursive: true });
    fs.writeFileSync(
      path.join(appDir, "about", "page.tsx"),
      "export default function About() { return null; }",
    );

    const after = withFarmSourceSnapshot(() => readFarmDirectoryEntries(appDir), store);
    expect(after?.map((entry) => entry.name).sort()).toEqual(["about", "page.tsx"]);
  });

  it("reuses snapshot source text in readRouteRenderingDirectiveFromFile without rereading disk", () => {
    const root = createTempProject({
      "src/app/page.tsx": '"use ssg; 60";\nexport default function Home() { return null; }\n',
      "src/app/docs/page.mdx": "# Hello\n",
    });
    const pagePath = path.join(root, "src", "app", "page.tsx");
    const mdxPath = path.join(root, "src", "app", "docs", "page.mdx");
    const store = new FarmSourceSnapshotStore(false);

    withFarmSourceSnapshot(() => {
      expect(readFarmSnapshotSource(pagePath)).toContain('"use ssg; 60"');
      expect(readFarmSnapshotSource(mdxPath)).toBe("# Hello\n");
    }, store);

    const readSpy = vi.spyOn(fs, "readFileSync");
    const result = withFarmSourceSnapshotOf(store, () => ({
      pageDirective: readRouteRenderingDirectiveFromFile(pagePath),
      mdxDirective: readRouteRenderingDirectiveFromFile(mdxPath),
    }));

    expect(result.pageDirective).toEqual({
      ssg: true,
      ppr: false,
      dynamic: "force-static",
      revalidate: 60,
      directive: "use ssg; 60",
    });
    expect(result.mdxDirective).toBeUndefined();
    expect(readSpy).not.toHaveBeenCalled();
  });

  it("populates keepBuildSourceSnapshot during RouteManager.discoverRoutes so downstream build scans do not re-walk src/app", async () => {
    const root = createTempProject({
      "src/app/layout.tsx":
        "export default function Layout({ children }: any) { return children; }",
      "src/app/page.tsx": "export default function Home() { return null; }",
      "src/app/docs/intro/page.mdx": "# Intro\n",
      "src/app/docs/middleware.ts": "export default function middleware() {}",
      "src/app/api/health/route.ts": "export function GET() { return new Response('ok'); }",
    });
    const appDir = path.join(root, "src", "app");
    const config = await resolveConfig({ root });
    const routeManager = new RouteManager(config);
    routeManager.keepBuildSourceSnapshot();

    const readdirSpy = vi.spyOn(fs, "readdirSync");
    await routeManager.discoverRoutes();

    const store = routeManager.peekBuildSourceSnapshot();
    expect(store).toBeDefined();
    expect(
      readdirSpy.mock.calls.filter(([dir]) => String(dir).startsWith(appDir)).length,
    ).toBeGreaterThan(0);

    readdirSpy.mockClear();

    const routePatterns = await scanRoutePatterns({
      root,
      srcDir: "src",
      sourceSnapshot: store,
    });
    expect([...routePatterns.pages].sort()).toEqual(["/", "/docs/intro"]);

    const middlewareRoutes = await withFarmSourceSnapshotOf(store, () =>
      discoverMiddlewareRoutes(appDir),
    );
    expect(middlewareRoutes).toEqual([
      { path: "/docs", filePath: path.join(appDir, "docs", "middleware.ts") },
    ]);

    const apiRoutes = new APITypeGenerator(appDir, { sourceSnapshot: store }).scanAPIRoutes();
    expect(apiRoutes.map((route) => route.path)).toEqual(["/api/health"]);

    const repeatAppReaddirCalls = readdirSpy.mock.calls.filter(([dir]) =>
      String(dir).startsWith(appDir),
    );
    expect(repeatAppReaddirCalls).toEqual([]);
  });
});
