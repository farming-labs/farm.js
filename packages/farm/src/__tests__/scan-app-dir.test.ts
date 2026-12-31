import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  scanAppRouteFiles,
  scanAppTypeRouteFiles,
  scanFarmRscIgnoredRouteFiles,
} from "../routing/scan-app-dir";

const tempDirs: string[] = [];

function createTempAppDir(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "farm-scan-app-dir-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("scanAppRouteFiles", () => {
  const exts = ["tsx", "ts", "jsx", "js"];

  it("discovers pages, layouts, loading, error, slot defaults, and metadata files in sorted POSIX order", () => {
    const appDir = createTempAppDir({
      "layout.tsx": "",
      "page.tsx": "",
      "loading.tsx": "",
      "error.tsx": "",
      "opengraph-image.tsx": "",
      "twitter-image.png": "",
      "sitemap.ts": "",
      "robots.js": "",
      "manifest.ts": "",
      "llms.ts": "",
      "llms-full.ts": "",
      "docs/intro/page.mdx": "",
      "docs/guide/page.md": "",
      "(marketing)/about/page.tsx": "",
      "(marketing)/about/layout.tsx": "",
      "dashboard/@modal/(.)photo/[id]/page.tsx": "",
      "dashboard/@modal/default.tsx": "",
      "dashboard/default.tsx": "",
      ".hidden/page.tsx": "",
      ".secret.tsx": "",
      "notes/page.txt": "",
      "notes/sitemap.tsx": "",
    });

    const result = scanAppRouteFiles(appDir, exts);

    expect(result.pageFiles).toEqual([
      "(marketing)/about/page.tsx",
      "dashboard/@modal/(.)photo/[id]/page.tsx",
      "docs/guide/page.md",
      "docs/intro/page.mdx",
      "page.tsx",
    ]);
    expect(result.slotDefaultFiles).toEqual(["dashboard/@modal/default.tsx"]);
    expect(result.layoutFiles).toEqual(["(marketing)/about/layout.tsx", "layout.tsx"]);
    expect(result.loadingFiles).toEqual(["loading.tsx"]);
    expect(result.errorFiles).toEqual(["error.tsx"]);
    expect(result.metadataImageFiles).toEqual(["opengraph-image.tsx", "twitter-image.png"]);
    expect(result.metadataRouteFiles).toEqual([
      "llms-full.ts",
      "llms.ts",
      "manifest.ts",
      "robots.js",
      "sitemap.ts",
    ]);
  });

  it("reports Next.js route files Farm.js ignores", () => {
    const appDir = createTempAppDir({
      "layout.tsx": "",
      "page.tsx": "",
      "not-found.tsx": "",
      "global-error.tsx": "",
      "template.tsx": "",
      "blog/page.tsx": "",
      "blog/not-found.tsx": "",
      "blog/template-card.tsx": "",
      "feed.xml/route.ts": "",
      "api/x/route.ts": "",
      "dashboard/@slot/default.tsx": "",
      "loose/template.tsx": "",
      "nested/global-error.tsx": "",
      "_lib/route.ts": "",
      "blog/_parts/not-found.tsx": "",
    });

    const result = scanAppRouteFiles(appDir, exts);

    expect(result.ignoredFiles).toEqual([
      { path: "blog/not-found.tsx", kind: "not-found" },
      { path: "feed.xml/route.ts", kind: "route" },
      { path: "global-error.tsx", kind: "global-error" },
      { path: "template.tsx", kind: "template" },
    ]);
    expect(result.slotDefaultFiles).toEqual(["dashboard/@slot/default.tsx"]);
    expect(result.pageFiles).toEqual(["blog/page.tsx", "page.tsx"]);
  });

  describe("a middleware file outside the app directory", () => {
    const guard = "export function middleware(request) {}";
    const scan = (
      files: Record<string, string>,
      options: Parameters<typeof scanAppRouteFiles>[2] = {},
    ) => {
      const root = createTempAppDir({ "src/app/page.tsx": "", ...files });
      return scanAppRouteFiles(path.join(root, "src/app"), exts, { root, ...options }).ignoredFiles;
    };

    it.each([
      ["src/middleware.ts", guard, "../middleware.ts"],
      ["middleware.ts", guard, "../../middleware.ts"],
      ["src/middleware.js", "export default async (request) => {};", "../middleware.js"],
      ["src/middleware.ts", 'export { auth as middleware } from "./auth";', "../middleware.ts"],
      ["src/middleware.ts", "export const middleware = withAuth();", "../middleware.ts"],
      [
        "src/proxy.ts",
        'import { NextResponse } from "next/server";\nexport async function proxy(request) {}',
        "../proxy.ts",
      ],
      [
        "src/proxy.ts",
        'export function proxy(request) {}\nexport const config = { matcher: "/admin" };',
        "../proxy.ts",
      ],
    ])("reports %s with %j", (file, source, reported) => {
      expect(scan({ [file]: source })).toEqual([{ path: reported, kind: "middleware" }]);
    });

    it("does not report a module that only has the name", () => {
      const helper = "export const withUser = (handler) => handler;";
      expect(scan({ "src/middleware.ts": helper, "src/proxy.ts": helper })).toEqual([]);
      expect(scan({ "src/proxy.ts": "export function proxy(request) {}" })).toEqual([]);
      expect(scan({ "src/lib/middleware.ts": guard })).toEqual([]);
    });

    it("does not report a file the app's middleware can import", () => {
      const files = { "src/middleware.ts": guard };
      expect(scan({ ...files, "src/app/middleware.ts": 'export * from "../middleware";' })).toEqual(
        [],
      );
      expect(scan({ ...files, "src/app/admin/middleware.ts": guard })).toEqual([]);
      expect(scan(files, { middleware: [{ handler: async () => {} }] })).toEqual([]);
      expect(scan(files, { middleware: { matcher: "/admin" } })).toHaveLength(1);
    });
  });

  it("does not report the configured not-found component or renderer-owned routes", () => {
    const appDir = createTempAppDir({
      "page.tsx": "",
      "ui/not-found.tsx": "",
      "feed.xml/route.ts": "",
    });

    expect(
      scanAppRouteFiles(appDir, exts, {
        notFoundComponent: path.join(appDir, "ui/not-found.tsx"),
      }).ignoredFiles,
    ).toEqual([{ path: "feed.xml/route.ts", kind: "route" }]);
    expect(scanAppRouteFiles(appDir, exts, { rendererOwnedCoreRoutes: true }).ignoredFiles).toEqual(
      [],
    );
  });

  it("limits pages to @slot subtrees and skips core route conventions when rendererOwnedCoreRoutes is true", () => {
    const appDir = createTempAppDir({
      "page.tsx": "",
      "layout.tsx": "",
      "loading.tsx": "",
      "error.tsx": "",
      "dashboard/@sidebar/page.tsx": "",
      "dashboard/@sidebar/default.tsx": "",
      "opengraph-image.png": "",
      "sitemap.ts": "",
    });

    const result = scanAppRouteFiles(appDir, exts, { rendererOwnedCoreRoutes: true });

    expect(result.pageFiles).toEqual(["dashboard/@sidebar/page.tsx"]);
    expect(result.slotDefaultFiles).toEqual(["dashboard/@sidebar/default.tsx"]);
    expect(result.layoutFiles).toEqual([]);
    expect(result.loadingFiles).toEqual([]);
    expect(result.errorFiles).toEqual([]);
    expect(result.metadataImageFiles).toEqual(["opengraph-image.png"]);
    expect(result.metadataRouteFiles).toEqual(["sitemap.ts"]);
  });

  it("follows symlinked directories and guards against symlink cycles", () => {
    const appDir = createTempAppDir({
      "page.tsx": "",
    });
    const externalDir = createTempAppDir({
      "page.tsx": "",
    });

    try {
      fs.symlinkSync(externalDir, path.join(appDir, "linked"), "dir");
      fs.symlinkSync(appDir, path.join(appDir, "loop"), "dir");
    } catch {
      // Skip symlink assertions on environments that disallow directory symlinks.
      return;
    }

    const result = scanAppRouteFiles(appDir, exts);
    expect(result.pageFiles).toContain("page.tsx");
    expect(result.pageFiles).toContain("linked/page.tsx");
  });

  it("walks every symlink alias of one directory, as the globs did", () => {
    const root = createTempAppDir({
      "app/page.tsx": "",
      "content/page.tsx": "",
      "content/intro/page.tsx": "",
    });
    const appDir = path.join(root, "app");
    try {
      fs.symlinkSync(path.join(root, "content"), path.join(appDir, "latest"), "dir");
      fs.symlinkSync(path.join(root, "content"), path.join(appDir, "v1"), "dir");
      fs.symlinkSync(appDir, path.join(appDir, "loop"), "dir");
    } catch {
      // Skip symlink assertions on environments that disallow directory symlinks.
      return;
    }

    // tinyglobby's result for this tree: each alias, and the loop walked once.
    const expected = [
      "latest/intro/page.tsx",
      "latest/page.tsx",
      "loop/latest/intro/page.tsx",
      "loop/latest/page.tsx",
      "loop/page.tsx",
      "loop/v1/intro/page.tsx",
      "loop/v1/page.tsx",
      "page.tsx",
      "v1/intro/page.tsx",
      "v1/page.tsx",
    ];
    expect(scanAppRouteFiles(appDir, exts).pageFiles).toEqual(expected);
    expect(
      scanAppTypeRouteFiles(appDir, exts).routeModuleFiles.filter((file) =>
        file.endsWith("page.tsx"),
      ),
    ).toEqual(expected);
  });

  it("returns empty arrays for a missing directory", () => {
    const missing = path.join(os.tmpdir(), `farm-missing-app-${Date.now()}`);
    expect(scanAppRouteFiles(missing, exts)).toEqual({
      pageFiles: [],
      slotDefaultFiles: [],
      layoutFiles: [],
      loadingFiles: [],
      errorFiles: [],
      metadataImageFiles: [],
      metadataRouteFiles: [],
      ignoredFiles: [],
    });
  });
});

describe("scanAppTypeRouteFiles", () => {
  const exts = ["tsx", "ts", "jsx", "js"];

  it("discovers route modules and optional platform files in one traversal", () => {
    const appDir = createTempAppDir({
      "page.tsx": "",
      "layout.tsx": "",
      "loading.tsx": "",
      "error.tsx": "",
      "docs/page.mdx": "",
      "mobile/page.native.tsx": "",
      "mobile/layout.ios.tsx": "",
      "mobile/page.android.ts": "",
      "mobile/page.swift": "",
      "mobile/page.kt": "",
      "ignored/helper.ts": "",
    });

    const withoutPlatform = scanAppTypeRouteFiles(appDir, exts);
    expect(withoutPlatform.routeModuleFiles).toEqual([
      "docs/page.mdx",
      "error.tsx",
      "layout.tsx",
      "loading.tsx",
      "page.tsx",
    ]);
    expect(withoutPlatform.platformRouteFiles).toEqual([]);

    const withPlatform = scanAppTypeRouteFiles(appDir, exts, { includePlatformFiles: true });
    expect(withPlatform.routeModuleFiles).toEqual(withoutPlatform.routeModuleFiles);
    expect(withPlatform.platformRouteFiles).toEqual([
      "mobile/layout.ios.tsx",
      "mobile/page.android.ts",
      "mobile/page.kt",
      "mobile/page.native.tsx",
      "mobile/page.swift",
    ]);

    const platformOnly = scanAppTypeRouteFiles(appDir, exts, {
      includeRouteModules: false,
      includePlatformFiles: true,
    });
    expect(platformOnly.routeModuleFiles).toEqual([]);
    expect(platformOnly.platformRouteFiles).toEqual(withPlatform.platformRouteFiles);
  });
});

describe("scanFarmRscIgnoredRouteFiles", () => {
  const exts = ["tsx", "ts", "jsx", "js"];

  it("lists the route files the RSC pipeline does not serve", () => {
    const appDir = createTempAppDir({
      "layout.tsx": "",
      "page.tsx": "",
      "template.tsx": "",
      "notes/page.md": "",
      "guide/page.mdx": "",
      "shop/layout.tsx": "",
      "shop/page.tsx": "",
      "shop/@aside/page.tsx": "",
      "shop/@aside/default.tsx": "",
      "shop/@aside/deals/page.mdx": "",
      "feed/@modal/(.)photo/[id]/page.tsx": "",
      "feed/page.tsx": "",
      "about/page.tsx": "",
    });

    expect(scanFarmRscIgnoredRouteFiles(appDir, exts)).toEqual([
      { path: "feed/@modal", kind: "slot" },
      { path: "guide/page.mdx", kind: "markdown-page" },
      { path: "notes/page.md", kind: "markdown-page" },
      { path: "shop/@aside", kind: "slot" },
      { path: "template.tsx", kind: "template" },
    ]);
  });

  it("lists nothing for an app the RSC pipeline serves whole", () => {
    const appDir = createTempAppDir({
      "layout.tsx": "",
      "page.tsx": "",
      "not-found.tsx": "",
      "blog/[slug]/page.tsx": "",
      "blog/loading.tsx": "",
      "blog/error.tsx": "",
      "api/x/route.ts": "",
    });

    expect(scanFarmRscIgnoredRouteFiles(appDir, exts)).toEqual([]);
  });
});
