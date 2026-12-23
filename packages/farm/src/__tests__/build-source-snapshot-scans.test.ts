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
import {
  farmRelativeImportFiles,
  resolveFarmPackageDefaultEntry,
  traceFarmExport,
} from "../islands-react-server-exports";
import { inferFarmRouteRootStrategy } from "../island-inference";
import { ensureFarmPackageClientReference } from "../islands-package-references";
import { readRouteRenderingDirectiveFromFile } from "../ssg";
import {
  collectFarmServerBundledPackageInfo,
  isFarmPackageClientBoundary,
  resolveImportedModule,
} from "../utils/client-component";
import {
  FarmSourceSnapshotStore,
  readFarmDirectoryEntries,
  readFarmPackageManifest,
  readFarmSnapshotSource,
  traceFarmSourceReads,
  withFarmSourceSnapshot,
  withFarmSourceSnapshotAside,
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
  it("checks and reads a package manifest once across route transforms without keeping their sources", () => {
    const root = createTempProject({
      "node_modules/kit/package.json": '{"main":"./index.js"}',
      "node_modules/kit/index.js": "export const value = 1;",
      "src/a.ts": 'import "kit";',
      "src/b.ts": 'import "kit";',
    });
    const manifest = path.join(root, "node_modules/kit/package.json");
    const store = new FarmSourceSnapshotStore(false);
    const exists = vi.spyOn(fs, "existsSync");
    const read = vi.spyOn(fs, "readFileSync");
    const traces = ["a", "b"].map((name) => {
      const file = path.join(root, "src", name + ".ts");
      const trace = withFarmSourceSnapshotOf(store, () =>
        traceFarmSourceReads(() => {
          readFarmSnapshotSource(file);
          return resolveImportedModule(file, "kit", root).path;
        }),
      );
      expect(trace.result).toBe(path.join(root, "node_modules/kit/index.js"));
      expect(store.peekSource(file)).toBeUndefined();
      return trace.files;
    });
    expect(withFarmSourceSnapshot(() => readFarmPackageManifest(manifest), store)).toEqual({
      main: "./index.js",
    });
    expect(read.mock.calls.filter(([file]) => file === manifest)).toHaveLength(1);
    expect(exists.mock.calls.filter(([file]) => file === manifest)).toHaveLength(1);
    for (const files of traces) expect(files).toContain(manifest);
  });

  it("shares package paths, extension probes and export kinds across route transforms, and retries misses", () => {
    const root = createTempProject({
      "node_modules/kit/package.json": '{"main":"./index.js"}',
      "node_modules/kit/index.js": 'export { Button } from "./button.js";\nexport const size = 1;',
      "node_modules/kit/button.js": '"use client";\nexport function Button() {}',
      "src/a.ts": 'import { Button } from "kit";',
      "src/b.ts": 'import { Button } from "kit";',
    });
    const kit = path.join(root, "node_modules/kit");
    const entry = path.join(kit, "index.js");
    const store = new FarmSourceSnapshotStore(false);
    const realpath = vi.spyOn(fs, "realpathSync");
    const stat = vi.spyOn(fs, "statSync");
    const later = path.join(root, "src/later");
    const transform = (name: string) =>
      withFarmSourceSnapshotOf(store, () => {
        const file = path.join(root, "src", name + ".ts");
        return {
          boundary: isFarmPackageClientBoundary(file, "kit", root),
          button: traceFarmExport(entry, "Button"),
          size: traceFarmExport(entry, "size"),
          later: resolveImportedModule(file, "./later", root).path,
        };
      });
    const first = transform("a");
    const calls = (spy: typeof realpath | typeof stat, target: string) =>
      spy.mock.calls.filter(([file]) => String(file) === target).length;
    const kitRealpaths = calls(realpath, kit);
    const entryStats = calls(stat, entry);
    expect(kitRealpaths).toBeGreaterThan(0);
    expect(entryStats).toBeGreaterThan(0);
    expect(first).toEqual({ boundary: true, button: "client", size: "server", later: null });

    // A file the first transform missed appears before the second, which finds it.
    fs.writeFileSync(`${later}.ts`, "export {};");
    expect(transform("b")).toEqual({ ...first, later: `${later}.ts` });
    expect(calls(realpath, kit)).toBe(kitRealpaths);
    expect(calls(stat, entry)).toBe(entryStats);
  });

  it("checks a route owner's files and the app's aliases once per build, and once per dev plan", () => {
    const root = createTempProject({
      "tsconfig.json": '{"compilerOptions":{"paths":{"~/*":["./src/*"]}}}',
      "src/app/layout.tsx":
        'import { Like } from "~/like";\nexport default function Layout({ children }) { return <Like>{children}</Like>; }',
      "src/like.tsx":
        '"use client";\nimport { useState } from "react";\nexport function Like({ children }) {\n  const [on, set] = useState(false);\n  return <button onClick={() => set(!on)}>{children}</button>;\n}',
    });
    const layout = path.join(root, "src/app/layout.tsx");
    const tsconfig = path.join(root, "tsconfig.json");
    const like = path.join(root, "src/like.tsx");
    const statsPerPlan = (plan: (operation: () => unknown) => unknown) => {
      // Each plan (a route's transform or the SSR entry's) asks for the layout every route shares.
      const infer = () => inferFarmRouteRootStrategy([layout], root);
      expect(plan(infer)).toMatchObject({ strategy: "interaction", files: [like] });
      const stat = vi.spyOn(fs, "statSync");
      expect(plan(infer)).toMatchObject({ strategy: "interaction", files: [like] });
      expect(plan(() => resolveImportedModule(layout, "~/like", root).path)).toBe(like);
      const calls = (file: string) => stat.mock.calls.filter(([target]) => target === file).length;
      const counts = [calls(tsconfig), calls(layout), calls(like)];
      stat.mockRestore();
      return counts;
    };

    const build = new FarmSourceSnapshotStore(false);
    expect(statsPerPlan((operation) => withFarmSourceSnapshotOf(build, operation))).toEqual([
      0, 0, 0,
    ]);
    // The dev server's files can change between plans, so each plan checks their stamps again.
    const dev = new FarmSourceSnapshotStore();
    for (const count of statsPerPlan((operation) => withFarmSourceSnapshot(operation, dev))) {
      expect(count).toBeGreaterThan(0);
    }
  });

  it("keeps a relative import's file for the rest of a build, and retries misses", () => {
    const root = createTempProject({
      "src/a.tsx": "",
      "src/b.tsx": "",
      "src/button.tsx": "export {};",
    });
    const button = path.join(root, "src/button.tsx");
    const later = path.join(root, "src/later.ts");
    const code = 'import "./button";\nimport "./later";';
    const stats = (plan: (operation: () => string[]) => string[]) => {
      const transform = (name: string) =>
        plan(() => farmRelativeImportFiles(code, path.join(root, "src", name + ".tsx")));
      expect(transform("a")).toEqual([button]);
      // A file a module missed may be written before the next one asks.
      fs.writeFileSync(later, "export {};");
      const stat = vi.spyOn(fs, "statSync");
      expect(transform("b")).toEqual([button, later]);
      const count = stat.mock.calls.filter(([file]) => file === button).length;
      stat.mockRestore();
      fs.rmSync(later);
      return count;
    };

    const build = new FarmSourceSnapshotStore(false);
    expect(stats((operation) => withFarmSourceSnapshotOf(build, operation))).toBe(0);
    // The dev server's files can be deleted between plans, so each plan resolves them again.
    const dev = new FarmSourceSnapshotStore();
    expect(stats((operation) => withFarmSourceSnapshot(operation, dev))).toBeGreaterThan(0);
  });

  it("checks a package client reference once per build, and once per dev plan", () => {
    const root = createTempProject({
      "node_modules/kit/package.json": '{"name":"kit","main":"./index.js"}',
      "node_modules/kit/index.js": "export function Button() {}",
    });
    const reads = (plan: (operation: () => string) => string) => {
      const ensure = () => ensureFarmPackageClientReference(root, "kit", "Button");
      const file = plan(ensure);
      const source = fs.readFileSync(file, "utf8");
      expect(source).toContain('"use client";');
      const read = vi.spyOn(fs, "readFileSync");
      const write = vi.spyOn(fs, "writeFileSync");
      // Each later plan or transform that imports the export asks for its reference again.
      expect(plan(ensure)).toBe(file);
      expect(plan(ensure)).toBe(file);
      const count = read.mock.calls.filter(([target]) => target === file).length;
      expect(write).not.toHaveBeenCalled();
      read.mockRestore();
      write.mockRestore();
      expect(fs.readFileSync(file, "utf8")).toBe(source);
      fs.rmSync(path.join(root, ".farm"), { recursive: true, force: true });
      return count;
    };

    const build = new FarmSourceSnapshotStore(false);
    expect(reads((operation) => withFarmSourceSnapshotOf(build, operation))).toBe(0);
    // A build still writes a reference that was removed since an earlier plan wrote it.
    const file = withFarmSourceSnapshotOf(build, () =>
      ensureFarmPackageClientReference(root, "kit", "Button"),
    );
    fs.rmSync(file);
    withFarmSourceSnapshotOf(build, () => ensureFarmPackageClientReference(root, "kit", "Button"));
    expect(fs.readFileSync(file, "utf8")).toContain('"use client";');
    fs.rmSync(path.join(root, ".farm"), { recursive: true, force: true });
    // The dev server's references can change between plans, so each plan checks the file.
    const dev = new FarmSourceSnapshotStore();
    expect(reads((operation) => withFarmSourceSnapshot(operation, dev))).toBe(2);
  });

  it("keeps looking for a nearer package even when the outer manifest is known", () => {
    const root = createTempProject({
      "app/node_modules/@test/kit/package.json":
        '{"main":"./outer.js","exports":{"./ui/*":{"browser":"./*.js"}}}',
      "app/node_modules/@test/kit/outer.js": "",
      "app/node_modules/@test/kit/button.js": "",
      "linked/node_modules/@test/kit/index.js": "",
      "linked/node_modules/@test/kit/inner.js": "",
    });
    const app = path.join(root, "app");
    const outer = path.join(app, "node_modules/@test/kit");
    const outerManifest = path.join(outer, "package.json");
    const inner = path.join(root, "linked/node_modules/@test/kit");
    const manifest = path.join(inner, "package.json");
    const store = new FarmSourceSnapshotStore(false);
    const page = path.join(root, "linked/page.tsx");
    const resolve = () => resolveImportedModule(page, "@test/kit", app).path;
    const transform = () => withFarmSourceSnapshotOf(store, resolve);
    withFarmSourceSnapshot(() => readFarmPackageManifest(outerManifest), store);
    const exists = vi.spyOn(fs, "existsSync");

    // A cached miss cannot establish presence, and a malformed nearer manifest still wins.
    withFarmSourceSnapshotOf(store, () => {
      expect(readFarmPackageManifest(manifest)).toBeNull();
      expect(resolve()).toBe(path.join(outer, "outer.js"));
      expect(resolveImportedModule(page, "@test/kit/ui/button", app).path).toBe(
        path.join(outer, "button.js"),
      );
    });
    expect(exists).not.toHaveBeenCalledWith(outerManifest);
    fs.writeFileSync(manifest, "{");
    expect(transform()).toBe(path.join(inner, "index.js"));
    fs.writeFileSync(manifest, '{"main":"./inner.js"}');
    expect(transform()).toBe(path.join(inner, "inner.js"));
    expect(transform()).toBe(path.join(inner, "inner.js"));
    expect(exists.mock.calls.filter(([file]) => file === manifest)).toHaveLength(4);
  });

  it("checks the filesystem in tracked plans, isolated checks and after clearing a build", () => {
    const root = createTempProject({
      "node_modules/kit/package.json": '{"main":"./before.js"}',
      "node_modules/kit/before.js": "",
      "node_modules/kit/after.js": "",
    });
    const manifest = path.join(root, "node_modules/kit/package.json");
    const resolve = () => resolveImportedModule(path.join(root, "src/page.ts"), "kit", root).path;
    const store = new FarmSourceSnapshotStore(false);
    withFarmSourceSnapshot(() => readFarmPackageManifest(manifest), store);
    const exists = vi.spyOn(fs, "existsSync");
    const before = path.join(root, "node_modules/kit/before.js");
    expect(withFarmSourceSnapshotAside(store, resolve)).toBe(before);
    expect(
      withFarmSourceSnapshot(() => {
        readFarmPackageManifest(manifest);
        return resolve();
      }, new FarmSourceSnapshotStore()),
    ).toBe(before);
    store.clear();
    fs.writeFileSync(manifest, '{"main":"./after.js"}');
    expect(withFarmSourceSnapshotOf(store, resolve)).toBe(
      path.join(root, "node_modules/kit/after.js"),
    );
    expect(exists.mock.calls.filter(([file]) => file === manifest)).toHaveLength(3);
  });

  it("shares a plan's manifest but resolves each installed copy and export condition separately", () => {
    const root = createTempProject({
      "node_modules/kit/package.json": '{"exports":{"browser":"./web.js","default":"./node.js"}}',
      "node_modules/kit/web.js": "",
      "node_modules/kit/node.js": "",
      "workspace/kit/package.json": '{"main":"./other.js"}',
      "workspace/kit/other.js": "",
    });
    const nested = path.join(root, "nested/node_modules");
    fs.mkdirSync(nested, { recursive: true });
    fs.symlinkSync(path.join(root, "workspace/kit"), path.join(nested, "kit"), "junction");
    const store = new FarmSourceSnapshotStore(false);
    const manifest = path.join(root, "node_modules/kit/package.json");
    const read = vi.spyOn(fs, "readFileSync");
    withFarmSourceSnapshot(() => readFarmPackageManifest(manifest), store);
    const entry = (dir: string, condition: string) =>
      withFarmSourceSnapshotOf(store, () =>
        resolveFarmPackageDefaultEntry(path.join(root, dir, "page.tsx"), "kit", [condition]),
      );
    expect(entry("src", "browser")).toBe(path.join(root, "node_modules/kit/web.js"));
    expect(entry("src", "default")).toBe(path.join(root, "node_modules/kit/node.js"));
    expect(entry("nested", "browser")).toBe(path.join(root, "workspace/kit/other.js"));
    expect(read.mock.calls.filter(([file]) => file === manifest)).toHaveLength(1);
  });

  it("keeps an isolated check from populating the build's manifest cache", () => {
    const root = createTempProject({ "package.json": '{"name":"before"}' });
    const file = path.join(root, "package.json");
    const store = new FarmSourceSnapshotStore(false);
    const read = () => readFarmPackageManifest(file);
    expect(withFarmSourceSnapshotAside(store, read)).toEqual({ name: "before" });
    fs.writeFileSync(file, '{"name":"after"}');
    expect(withFarmSourceSnapshotOf(store, read)).toEqual({ name: "after" });
  });

  it("retries failed reads and isolates a build from later builds, clearing and tracked plans", () => {
    const root = createTempProject({});
    const file = path.join(root, "package.json");
    const build = new FarmSourceSnapshotStore(false);
    const dev = new FarmSourceSnapshotStore();
    const read = () => readFarmPackageManifest(file);
    expect(withFarmSourceSnapshotOf(build, read)).toBeNull();
    fs.writeFileSync(file, "{");
    expect(withFarmSourceSnapshotOf(build, read)).toBeNull();
    fs.writeFileSync(file, "[]");
    expect(() =>
      withFarmSourceSnapshotOf(build, () => {
        read();
        throw new Error("transform failed");
      }),
    ).toThrow("transform failed");
    fs.writeFileSync(file, '{"name":"one"}');
    expect(withFarmSourceSnapshotOf(build, read)).toEqual({ name: "one" });
    expect(withFarmSourceSnapshot(read, dev)).toEqual({ name: "one" });
    fs.writeFileSync(file, '{"name":"two"}');
    expect(withFarmSourceSnapshotOf(new FarmSourceSnapshotStore(false), read)).toEqual({
      name: "two",
    });
    expect(withFarmSourceSnapshot(read, dev)).toEqual({ name: "two" });
    expect(read()).toEqual({ name: "two" });
    expect(withFarmSourceSnapshotOf(build, read)).toEqual({ name: "one" });
    build.clear();
    expect(withFarmSourceSnapshotOf(build, read)).toEqual({ name: "two" });
  });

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

  it("reuses a dev listing while its folder is unchanged, and lists a changed or recent one again", () => {
    const root = createTempProject({
      "src/app/page.tsx": "export default function Home() { return null; }",
    });
    const appDir = path.join(root, "src", "app");
    const listings = () => {
      const readdir = vi.spyOn(fs, "readdirSync");
      // A dev plan, and a scan outside one (middleware, server packages).
      const names = [
        withFarmSourceSnapshot(
          () => readFarmDirectoryEntries(appDir),
          new FarmSourceSnapshotStore(),
        ),
        readFarmDirectoryEntries(appDir),
      ].map((entries) => entries?.map((entry) => entry.name).sort());
      const count = readdir.mock.calls.filter(([dir]) => dir === appDir).length;
      readdir.mockRestore();
      return { names, count };
    };

    // A folder changed within the last two seconds may share its mtime with a later change.
    expect(listings()).toEqual({ names: [["page.tsx"], ["page.tsx"]], count: 2 });
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(appDir, old, old);
    readFarmDirectoryEntries(appDir);
    expect(listings()).toEqual({ names: [["page.tsx"], ["page.tsx"]], count: 0 });

    // A new entry changes the folder's stamp.
    fs.writeFileSync(path.join(appDir, "layout.tsx"), "export default function L() {}");
    fs.utimesSync(appDir, old, new Date(Date.now() - 30_000));
    expect(listings().names).toEqual([
      ["layout.tsx", "page.tsx"],
      ["layout.tsx", "page.tsx"],
    ]);
    fs.rmSync(appDir, { recursive: true });
    expect(readFarmDirectoryEntries(appDir)).toBeNull();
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
