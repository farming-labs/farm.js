import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  interpolateRedirectDestination,
  RouteManager,
  shouldSuggestStaticRenderingForI18n,
} from "../routing/route-manager";
import { defineIntegration } from "../integrations";
import { REACT_RENDERER } from "../renderer";
import type { FarmConfig } from "../types";
import { matchRouteParts, matchRoutePrefixParts, splitRoutePath } from "../utils";

/** "/test" is not an absolute path on Windows, so resolve it per platform. */
const TEST_ROOT = path.resolve("/test");
const appPath = (...segments: string[]) => path.join(TEST_ROOT, "src", "app", ...segments);

// Mock the file system utilities
vi.mock("../utils", async () => {
  const actual = await vi.importActual<typeof import("../utils")>("../utils");
  return {
    ...actual,
    globFiles: vi.fn(),
    matchRouteParts: vi.fn(actual.matchRouteParts),
    matchRoutePrefixParts: vi.fn(actual.matchRoutePrefixParts),
    splitRoutePath: vi.fn(actual.splitRoutePath),
    resolveAppPath: vi.fn((root, ...paths) => `${root}/${paths.join("/")}`),
    logger: {
      info: vi.fn(),
      success: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  };
});

vi.mock("../routes.server", async () => {
  const actual = await vi.importActual<typeof import("../routes.server")>("../routes.server");
  return {
    ...actual,
    loadProgrammaticRouteManifests: vi.fn(actual.loadProgrammaticRouteManifests),
  };
});

describe("RouteManager", () => {
  let routeManager: RouteManager;
  let mockConfig: Required<FarmConfig>;
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  beforeEach(() => {
    mockConfig = {
      root: TEST_ROOT,
      srcDir: "src",
      outDir: "dist",
      basePath: "/",
      suppressLintOnLink: false,
      experimental: {
        serverComponents: true,
        serverActions: true,
      },
      mdx: {
        markdownRoutes: true,
        className: "farm-markdown",
      },
      vite: {},
    };
    routeManager = new RouteManager(mockConfig);
  });

  describe("matchRoute", () => {
    beforeEach(async () => {
      // Mock discovered routes
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return [
            "page.tsx",
            "about/page.tsx",
            "users/page.tsx",
            "users/[id]/page.tsx",
            "blog/[...slug]/page.tsx",
          ];
        }
        if (pattern.includes("layout")) {
          return ["layout.tsx", "users/layout.tsx"];
        }
        return [];
      });

      await routeManager.discoverRoutes();
    });

    it("should match root route", () => {
      const result = routeManager.matchRoute("/");
      expect(result.route).toBeTruthy();
      expect(result.params).toEqual({});
    });

    it("should match static routes", () => {
      const result = routeManager.matchRoute("/about");
      expect(result.route).toBeTruthy();
      expect(result.params).toEqual({});
    });

    it("should match dynamic routes", () => {
      const result = routeManager.matchRoute("/users/123");
      expect(result.route).toBeTruthy();
      expect(result.params).toEqual({ id: "123" });
    });

    it("should match catch-all routes", () => {
      const result = routeManager.matchRoute("/blog/2024/01/hello-world");
      expect(result.route).toBeTruthy();
      expect(result.params).toEqual({ slug: "2024/01/hello-world" });
    });

    it("should return null for non-matching routes", () => {
      const result = routeManager.matchRoute("/non-existent");
      expect(result.route).toBeNull();
    });

    it("matches an empty segment like production: dynamic routes only", () => {
      // Production looks static routes up by their exact path.
      for (const pathname of ["//about", "//about/", "//", "///"]) {
        expect(routeManager.matchRoute(pathname).route, pathname).toBeNull();
      }
      // Trailing slashes are trimmed first, there as here.
      expect(routeManager.matchRoute("/about//").route?.pattern).toBe("/about");
      expect(routeManager.matchRoute("//users/123").params).toEqual({ id: "123" });
      expect(routeManager.matchRoute("/users//123").params).toEqual({ id: "123" });
    });

    it("matches requests under the configured basePath like production routing", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["page.tsx", "about/page.tsx"];
        if (pattern.includes("layout")) return ["layout.tsx"];
        if (pattern.includes("loading")) return ["about/loading.tsx"];
        if (pattern.includes("error")) return ["about/error.tsx"];
        if (pattern.includes("sitemap")) return ["sitemap.ts"];
        return [];
      });
      const basePathManager = new RouteManager({ ...mockConfig, basePath: "/app" });
      await basePathManager.discoverRoutes();

      expect(basePathManager.matchRoute("/app").route?.pattern).toBe("/");
      expect(basePathManager.matchRoute("/app/").route?.pattern).toBe("/");
      expect(basePathManager.matchRoute("/app/about").route?.pattern).toBe("/about");
      expect(basePathManager.matchRoute("/app/about").layouts.map((l) => l.pattern)).toEqual(["/"]);
      expect(basePathManager.matchRoute("/application").route).toBeNull();
      expect(basePathManager.getMatchingLoading("/app/about")?.pattern).toBe("/about");
      expect(basePathManager.getMatchingError("/app/about")?.pattern).toBe("/about");
      expect(basePathManager.matchMetadataRoute("/app/sitemap.xml")?.metadata.kind).toBe("sitemap");
    });

    it("should find matching layouts", () => {
      const result = routeManager.matchRoute("/users/123");
      expect(result.layouts.length).toBeGreaterThan(0);
    });

    it("decodes the request pathname once while scanning pages and layouts", () => {
      vi.mocked(splitRoutePath).mockClear();

      const result = routeManager.matchRoute("/users/hello%20farm");

      expect(result.params).toEqual({ id: "hello farm" });
      expect(result.layouts.length).toBeGreaterThan(0);
      expect(splitRoutePath).toHaveBeenCalledTimes(1);
    });

    it("includes optional catch-all layouts, boundaries, and slot owners at the parent path", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["docs/[[...slug]]/page.tsx"];
        if (pattern.includes("layout")) {
          return ["layout.tsx", "docs/[[...slug]]/layout.tsx"];
        }
        if (pattern.includes("loading")) return ["docs/[[...slug]]/loading.tsx"];
        if (pattern.includes("error")) return ["docs/[[...slug]]/error.tsx"];
        if (pattern.includes("default")) {
          return ["docs/[[...slug]]/@panel/default.tsx"];
        }
        return [];
      });
      await routeManager.discoverRoutes();

      expect(routeManager.matchRoute("/docs").layouts.map((layout) => layout.pattern)).toContain(
        "/docs/[[...slug]]",
      );
      expect(routeManager.getMatchingLoading("/docs")?.pattern).toBe("/docs/[[...slug]]");
      expect(routeManager.getMatchingError("/docs")?.pattern).toBe("/docs/[[...slug]]");
      expect(routeManager.matchRoute("/docs").slots.map((slot) => slot.name)).toContain("panel");
    });

    it("prefers exact and more specific dynamic routes regardless of discovery order", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["[slug]/page.tsx", "docs/[[...parts]]/page.tsx", "about/page.tsx"];
        }
        return [];
      });
      await routeManager.discoverRoutes();

      expect(routeManager.matchRoute("/about/").route?.pattern).toBe("/about");
      expect(routeManager.matchRoute("/docs").route?.pattern).toBe("/docs/[[...parts]]");
      expect(routeManager.matchRoute("/docs/routing/production").route?.pattern).toBe(
        "/docs/[[...parts]]",
      );
      expect(routeManager.matchRoute("/contact").route?.pattern).toBe("/[slug]");
    });

    it("compares specificity at each route segment", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["[category]/settings/page.tsx", "shop/[item]/page.tsx"];
        }
        return [];
      });
      await routeManager.discoverRoutes();

      expect(routeManager.matchRoute("/shop/settings").route?.pattern).toBe("/shop/[item]");
    });

    it("prefers an exact page over an optional catch-all matching its empty case", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return [
            "page.tsx",
            "[[...slug]]/page.tsx",
            "shop/page.tsx",
            "shop/[id]/page.tsx",
            "shop/[[...filters]]/page.tsx",
          ];
        }
        return [];
      });
      await routeManager.discoverRoutes();

      expect(routeManager.matchRoute("/").route?.pattern).toBe("/");
      expect(routeManager.matchRoute("/shop").route?.pattern).toBe("/shop");
      expect(routeManager.matchRoute("/shop").params).toEqual({});
      expect(routeManager.matchRoute("/shop/42").route?.pattern).toBe("/shop/[id]");
      expect(routeManager.matchRoute("/shop/sale/red")).toMatchObject({
        route: { pattern: "/shop/[[...filters]]" },
        params: { filters: "sale/red" },
      });
      expect(routeManager.matchRoute("/blog/a/b")).toMatchObject({
        route: { pattern: "/[[...slug]]" },
        params: { slug: "blog/a/b" },
      });
    });

    it("prefers an exact dynamic parent over its optional catch-all's empty case", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["[category]/page.tsx", "[category]/[[...rest]]/page.tsx"];
        }
        return [];
      });
      await routeManager.discoverRoutes();

      expect(routeManager.matchRoute("/shoes")).toMatchObject({
        route: { pattern: "/[category]" },
        params: { category: "shoes" },
      });
      expect(routeManager.matchRoute("/shoes/red")).toMatchObject({
        route: { pattern: "/[category]/[[...rest]]" },
        params: { category: "shoes", rest: "red" },
      });
    });

    it("ranks required catch-alls above optional catch-alls", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["blog/[...slug]/page.tsx", "blog/[[...archive]]/page.tsx"];
        }
        return [];
      });
      await routeManager.discoverRoutes();

      expect(routeManager.matchRoute("/blog/2024/01").route?.pattern).toBe("/blog/[...slug]");
      expect(routeManager.matchRoute("/blog").route?.pattern).toBe("/blog/[[...archive]]");
    });
  });

  describe("discoverRoutes", () => {
    it("uses renderer component extensions for route discovery", async () => {
      const { globFiles } = await import("../utils");
      mockConfig.renderer = {
        name: "vue",
        vite: "@farm.js/vue/vite",
        server: "@farm.js/vue/server",
        client: "@farm.js/vue/client",
        componentExtensions: [".vue"],
      };
      routeManager = new RouteManager(mockConfig);
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["page.vue"];
        if (pattern.includes("layout")) return ["layout.vue"];
        return [];
      });

      await routeManager.discoverRoutes();

      expect(vi.mocked(globFiles).mock.calls.some(([pattern]) => pattern.includes("vue"))).toBe(
        true,
      );
      expect(routeManager.getRoutes().get("/")?.modulePath).toBe(appPath("page.vue"));
      expect(routeManager.getLayouts().get("/")?.modulePath).toBe(appPath("layout.vue"));
    });

    it("reuses compiled navigation metadata until route discovery invalidates it", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["page.tsx", "about/page.tsx"];
        if (pattern.includes("layout")) return ["layout.tsx"];
        return [];
      });

      await routeManager.discoverRoutes();
      const first = routeManager.generateClientManifest(mockConfig.root);
      const cached = routeManager.generateClientManifest(mockConfig.root);

      expect(cached).toBe(first);

      await routeManager.discoverRoutes();
      const refreshed = routeManager.generateClientManifest(mockConfig.root);

      expect(refreshed).not.toBe(first);
      expect(new Set(refreshed.routes.map((route) => route.pattern))).toEqual(
        new Set(["/", "/about"]),
      );
    });

    it("keeps the previous client manifest when an HMR rebuild cannot inspect edited source", async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "farm-route-manifest-refresh-"));
      temporaryDirectories.push(root);
      await mkdir(path.join(root, "src", "app", "demo"), { recursive: true });
      const pageFile = path.join(root, "src", "app", "demo", "page.tsx");
      const clientFile = path.join(root, "src", "app", "demo", "button.tsx");
      await writeFile(
        clientFile,
        `"use client";
export default function Button() { return <button>count</button>; }`,
      );
      await writeFile(
        pageFile,
        `import Button from "./button";
export default async function Page() { return <Button />; }`,
      );
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["demo/page.tsx"];
        return [];
      });
      mockConfig.root = root;
      mockConfig.renderer = REACT_RENDERER;
      routeManager = new RouteManager(mockConfig);
      await routeManager.discoverRoutes();

      const initial = routeManager.generateClientManifest(root);
      expect(initial.routes[0]).toMatchObject({ hasIsolatedClientBoundaries: true });

      await writeFile(
        clientFile,
        `"use client";
export const island = chooseStrategy();
export default function Button() { return <button>count</button>; }`,
      );
      expect(() => routeManager.regenerateClientManifest(root)).toThrow(/must be a static/);
      expect(routeManager.generateClientManifest(root)).toBe(initial);
      expect(routeManager.getIsolatedClientBoundaryModules(root)).toEqual(new Set([clientFile]));
    });

    it("preserves suppression details for async layouts that cannot become islands", async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "farm-route-async-layout-"));
      temporaryDirectories.push(root);
      await mkdir(path.join(root, "src", "app"), { recursive: true });
      const layoutFile = path.join(root, "src", "app", "layout.tsx");
      await writeFile(
        path.join(root, "src", "app", "widget.tsx"),
        `"use client";
export * from "./widget-implementation";`,
      );
      await writeFile(
        layoutFile,
        `import { Widget } from "./widget";
export default async function Layout({ children }) {
  return <><Widget />{children}</>;
}`,
      );
      await writeFile(
        path.join(root, "src", "app", "page.tsx"),
        "export default function Page() { return <main>home</main>; }",
      );
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["page.tsx"];
        if (pattern.includes("layout")) return ["layout.tsx"];
        return [];
      });
      mockConfig.root = root;
      mockConfig.renderer = REACT_RENDERER;
      routeManager = new RouteManager(mockConfig);
      await routeManager.discoverRoutes();

      expect(routeManager.generateClientManifest(root).layouts[0]).toMatchObject({
        shouldHydrate: false,
        suppressedAsyncHydration: true,
        suppressedAsyncHydrationReason: expect.stringMatching(
          /widget\.tsx uses an unsupported export shape$/,
        ),
      });
    });

    it("reports islands-mode pages whose client components cannot become islands", async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "farm-route-islands-error-"));
      temporaryDirectories.push(root);
      await mkdir(path.join(root, "src", "app"), { recursive: true });
      await writeFile(
        path.join(root, "src", "app", "row.tsx"),
        `"use client";\nexport function Row() { return <p>row</p>; }`,
      );
      // `export *` names the component only in another module, so it cannot become an island.
      await writeFile(
        path.join(root, "src", "app", "rows.tsx"),
        `"use client";\nexport * from "./row";`,
      );
      await writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `import { Row } from "./rows";\nexport default function Page() { return <main><Row /></main>; }`,
      );
      const { globFiles, logger } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) =>
        pattern.includes("page") ? ["page.tsx"] : [],
      );
      vi.mocked(logger.error).mockClear();
      mockConfig.root = root;
      mockConfig.renderer = REACT_RENDERER;
      mockConfig.experimental = { serverComponents: { mode: "islands" } };
      routeManager = new RouteManager(mockConfig);
      await routeManager.discoverRoutes();

      // The page renders without client JavaScript instead of shipping its module to the browser.
      expect(routeManager.generateClientManifest(root).routes[0]).toMatchObject({
        shouldHydrate: false,
      });
      expect(routeManager.getIslandsErrors(root)).toEqual([
        expect.stringMatching(/^\/: client boundary .*rows\.tsx uses an unsupported export shape/),
      ]);
      routeManager.regenerateClientManifest(root);
      // Development logs it once, not on every plan refresh.
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it("keeps an isolated layout when a sibling page needs route-wide hydration", async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "farm-route-local-hydration-"));
      temporaryDirectories.push(root);
      await mkdir(path.join(root, "src", "app", "fallback"), { recursive: true });
      await mkdir(path.join(root, "src", "components"), { recursive: true });
      await writeFile(
        path.join(root, "src", "components", "counter.tsx"),
        `'use client';\nexport default function Counter() { return null; }`,
      );
      await writeFile(
        path.join(root, "src", "components", "fallback.tsx"),
        `'use client';\nexport * from "./fallback-implementation";`,
      );
      await writeFile(
        path.join(root, "src", "app", "layout.tsx"),
        `import Counter from "../components/counter";\nexport default function Layout({ children }) { return <><Counter />{children}</>; }`,
      );
      await writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `export default function Page() { return null; }`,
      );
      await writeFile(
        path.join(root, "src", "app", "fallback", "page.tsx"),
        `import { Fallback } from "../../components/fallback";\nexport default function Page() { return <Fallback />; }`,
      );
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["page.tsx", "fallback/page.tsx"];
        if (pattern.includes("layout")) return ["layout.tsx"];
        return [];
      });
      mockConfig.root = root;
      mockConfig.experimental = {
        serverComponents: false,
        serverActions: false,
        isolatedClientHydration: "enabled",
      };
      routeManager = new RouteManager(mockConfig);
      await routeManager.discoverRoutes();

      const manifest = routeManager.generateClientManifest(root);
      expect(manifest.layouts).toEqual([
        expect.objectContaining({
          pattern: "/",
          shouldHydrate: false,
          hasIsolatedClientBoundaries: true,
        }),
      ]);
      expect(manifest.routes.find((route) => route.pattern === "/")).toMatchObject({
        shouldHydrate: false,
      });
      expect(manifest.routes.find((route) => route.pattern === "/fallback")).toMatchObject({
        shouldHydrate: true,
        renderPlan: { hydration: "route-island" },
      });
      expect(routeManager.getIsolatedClientBoundaryModules(root)).toEqual(
        new Set([path.join(root, "src", "components", "counter.tsx")]),
      );
    });

    it("enforces the isolated-root budget across every layout in a matched route", async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "farm-route-hydration-budget-"));
      temporaryDirectories.push(root);
      await mkdir(path.join(root, "src", "app", "safe"), { recursive: true });
      await mkdir(path.join(root, "src", "app", "overflow"), { recursive: true });
      await mkdir(path.join(root, "src", "components"), { recursive: true });

      const componentNames = [
        "root-one",
        "root-two",
        "safe-one",
        "safe-two",
        "overflow-one",
        "overflow-two",
        "overflow-three",
      ];
      await Promise.all(
        componentNames.map((name) =>
          writeFile(
            path.join(root, "src", "components", `${name}.tsx`),
            `'use client';\nexport default function Counter() { return <button>${name}</button>; }`,
          ),
        ),
      );
      await writeFile(
        path.join(root, "src", "app", "layout.tsx"),
        `import One from "../components/root-one";
import Two from "../components/root-two";
export default function Layout({ children }) { return <><One /><Two />{children}</>; }`,
      );
      await writeFile(
        path.join(root, "src", "app", "safe", "layout.tsx"),
        `import One from "../../components/safe-one";
import Two from "../../components/safe-two";
export default function Layout({ children }) { return <><One /><Two />{children}</>; }`,
      );
      await writeFile(
        path.join(root, "src", "app", "overflow", "layout.tsx"),
        `import One from "../../components/overflow-one";
import Two from "../../components/overflow-two";
import Three from "../../components/overflow-three";
export default function Layout({ children }) { return <><One /><Two /><Three />{children}</>; }`,
      );
      await Promise.all(
        ["page.tsx", "safe/page.tsx", "overflow/page.tsx"].map((file) =>
          writeFile(
            path.join(root, "src", "app", file),
            `export default function Page() { return <main>${file}</main>; }`,
          ),
        ),
      );

      const { globFiles, logger } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["page.tsx", "safe/page.tsx", "overflow/page.tsx"];
        }
        if (pattern.includes("layout")) {
          return ["layout.tsx", "safe/layout.tsx", "overflow/layout.tsx"];
        }
        return [];
      });
      vi.mocked(logger.warn).mockClear();
      mockConfig.root = root;
      mockConfig.experimental = {
        serverComponents: false,
        serverActions: false,
        isolatedClientHydration: "enabled",
      };
      routeManager = new RouteManager(mockConfig);
      await routeManager.discoverRoutes();

      const manifest = routeManager.generateClientManifest(root);
      const rootLayout = manifest.layouts.find((layout) => layout.pattern === "/");
      const safeLayout = manifest.layouts.find((layout) => layout.pattern === "/safe");
      const overflowLayout = manifest.layouts.find((layout) => layout.pattern === "/overflow");

      expect(rootLayout).toMatchObject({
        shouldHydrate: false,
        hasIsolatedClientBoundaries: true,
      });
      expect(rootLayout?.isolatedBoundaries).toHaveLength(2);
      expect(safeLayout).toMatchObject({
        shouldHydrate: false,
        hasIsolatedClientBoundaries: true,
      });
      expect(safeLayout?.isolatedBoundaries).toHaveLength(2);
      expect(overflowLayout).toMatchObject({ shouldHydrate: true });
      expect(overflowLayout?.hasIsolatedClientBoundaries).toBeUndefined();
      expect(overflowLayout?.isolatedBoundaries).toBeUndefined();
      expect(routeManager.getIsolatedClientBoundaryModules(root)).toEqual(
        new Set(
          ["root-one", "root-two", "safe-one", "safe-two"].map((name) =>
            path.join(root, "src", "components", `${name}.tsx`),
          ),
        ),
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          "the matched route /overflow can create 5 isolated roots, above the measured limit of 4",
        ),
      );
    });

    it("explains when a route-wide integration provider disables isolated roots", async () => {
      const { logger } = await import("../utils");
      vi.mocked(logger.warn).mockClear();
      mockConfig.experimental = {
        serverComponents: false,
        serverActions: false,
        isolatedClientHydration: "enabled",
      };
      mockConfig.integrations = {
        acme: defineIntegration({
          category: "custom",
          type: "acme",
          instance: {},
          providers: [
            {
              name: "acme",
              type: "client",
              component: { module: "@/components/acme-provider" },
            },
          ],
        }),
      };
      routeManager = new RouteManager(mockConfig);

      routeManager.generateClientManifest(mockConfig.root);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'not as islands, because integration provider "acme" doesn\'t declare `islands: true`',
        ),
      );

      // A provider that declares islands, under either name, keeps them.
      for (const flag of [{ islands: true }, { supportsIsolatedHydration: true }]) {
        vi.mocked(logger.warn).mockClear();
        mockConfig.integrations = {
          acme: defineIntegration({
            category: "custom",
            type: "acme",
            instance: {},
            providers: [
              {
                name: "acme",
                type: "client",
                component: { module: "@/components/acme-provider" },
                ...flag,
              },
            ],
          }),
        };
        new RouteManager(mockConfig).generateClientManifest(mockConfig.root);
        expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining("not as islands"));
      }
    });

    it("should discover page/layout/loading/error files", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["page.tsx", "about/page.tsx", "docs/page.mdx"];
        }
        if (pattern.includes("layout")) {
          return ["layout.tsx"];
        }
        if (pattern.includes("loading")) {
          return ["loading.tsx", "about/loading.tsx"];
        }
        if (pattern.includes("error")) {
          return ["error.tsx", "about/error.tsx"];
        }
        return [];
      });

      await routeManager.discoverRoutes();

      const routes = routeManager.getRoutes();
      const layouts = routeManager.getLayouts();
      const loadings = routeManager.getLoadings();
      const errors = routeManager.getErrors();

      expect(routes.size).toBe(3);
      expect(layouts.size).toBe(1);
      expect(loadings.size).toBe(2);
      expect(errors.size).toBe(2);
      expect(routes.get("/docs")?.modulePath).toBe(appPath("docs", "page.mdx"));
    });

    it("uses page.md as the markdown representation beside page.tsx", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["about/page.tsx", "about/page.md"];
        }
        return [];
      });

      await routeManager.discoverRoutes();

      expect(routeManager.getRoutes().get("/about")).toMatchObject({
        modulePath: appPath("about", "page.tsx"),
        markdownSourcePath: appPath("about", "page.md"),
      });
    });

    it("rejects multiple component pages for one route segment", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["about/page.tsx", "about/page.jsx"];
        }
        return [];
      });

      await expect(routeManager.discoverRoutes()).rejects.toThrow('Duplicate page route "/about"');
    });

    it("rejects dynamic page routes that match the same URL shape", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["users/[id]/page.tsx", "users/[slug]/page.tsx"];
        }
        return [];
      });

      await expect(routeManager.discoverRoutes()).rejects.toThrow(
        'Ambiguous page routes "/users/[id]" and "/users/[slug]" match the same URLs.',
      );
    });

    it("keeps colon and star page segments literal", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["users/:id/page.tsx", "users/[id]/page.tsx", "files/*path/page.tsx"];
        }
        return [];
      });

      await expect(routeManager.discoverRoutes()).resolves.toBeUndefined();
      expect(Array.from(routeManager.getRoutes().keys())).toEqual(
        expect.arrayContaining(["/users/:id", "/users/[id]", "/files/*path"]),
      );
    });

    it("rejects ambiguous markdown representations for one page", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["about/page.tsx", "about/page.md", "about/page.mdx"];
        }
        return [];
      });

      await expect(routeManager.discoverRoutes()).rejects.toThrow(
        'Duplicate markdown representation for page route "/about"',
      );
    });

    it("requires an intercepted URL to have a canonical page", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["feed/page.tsx", "feed/@modal/(.)photo/[id]/page.tsx"];
        }
        if (pattern.includes("layout")) {
          return ["feed/layout.tsx"];
        }
        return [];
      });

      await expect(routeManager.discoverRoutes()).rejects.toThrow(
        'targets "/feed/photo/[id]", but no canonical page exists',
      );
    });
  });

  describe("route groups", () => {
    it("registers grouped pages at their group-free URLs", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return [
            "(marketing)/page.tsx",
            "(marketing)/pricing/page.tsx",
            "(app)/dashboard/page.tsx",
          ];
        }
        if (pattern.includes("layout")) {
          return ["layout.tsx", "(app)/dashboard/layout.tsx"];
        }
        if (pattern.includes("loading")) {
          return ["(marketing)/pricing/loading.tsx"];
        }
        return [];
      });

      await routeManager.discoverRoutes();

      expect(new Set(routeManager.getRoutes().keys())).toEqual(
        new Set(["/", "/pricing", "/dashboard"]),
      );
      expect(routeManager.matchRoute("/").route?.modulePath).toBe(
        appPath("(marketing)", "page.tsx"),
      );
      expect(routeManager.matchRoute("/pricing").route?.pattern).toBe("/pricing");
      expect(routeManager.matchRoute("/dashboard").route?.pattern).toBe("/dashboard");

      // A layout is identified by its directory, so a grouped one keeps its group.
      const dashboard = routeManager.matchRoute("/dashboard");
      expect(dashboard.layouts.map((layout) => layout.pattern)).toEqual(["/", "/(app)/dashboard"]);
      expect(routeManager.getMatchingLoading("/pricing")?.route.filePath).toBe(
        "(marketing)/pricing/loading.tsx",
      );
    });

    it("rejects pages from different groups that collapse to one URL", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["(a)/x/page.tsx", "(b)/x/page.tsx"];
        }
        return [];
      });

      await expect(routeManager.discoverRoutes()).rejects.toThrow('Duplicate page route "/x"');
    });

    it("nests a group layout under the root layout for the group's routes only", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["(auth)/sign-in/page.tsx", "(auth)/sign-up/page.tsx", "dashboard/page.tsx"];
        }
        // Discovery order must not decide nesting: the root layout stays outermost.
        if (pattern.includes("layout")) return ["(auth)/layout.tsx", "layout.tsx"];
        return [];
      });

      await routeManager.discoverRoutes();

      expect(new Set(routeManager.getLayouts().keys())).toEqual(new Set(["/", "/(auth)"]));
      const layoutsFor = (pathname: string) =>
        routeManager.matchRoute(pathname).layouts.map((layout) => layout.modulePath);
      expect(layoutsFor("/sign-in")).toEqual([
        appPath("layout.tsx"),
        appPath("(auth)", "layout.tsx"),
      ]);
      expect(layoutsFor("/sign-up")).toEqual([
        appPath("layout.tsx"),
        appPath("(auth)", "layout.tsx"),
      ]);
      expect(layoutsFor("/dashboard")).toEqual([appPath("layout.tsx")]);
      // An unmatched URL cannot belong to a group, so only ungrouped layouts apply.
      expect(layoutsFor("/missing")).toEqual([appPath("layout.tsx")]);
      expect(routeManager.matchRoute("/sign-in").layouts.map((layout) => layout.pattern)).toEqual([
        "/",
        "/(auth)",
      ]);
    });

    it("gives sibling groups their own layouts without a shared root layout", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return [
            "(marketing)/page.tsx",
            "(marketing)/pricing/page.tsx",
            "(shop)/cart/page.tsx",
            "(shop)/cart/[id]/page.tsx",
          ];
        }
        if (pattern.includes("layout")) {
          return ["(marketing)/layout.tsx", "(shop)/layout.tsx", "(shop)/cart/layout.tsx"];
        }
        return [];
      });

      await routeManager.discoverRoutes();

      const patternsFor = (pathname: string) =>
        routeManager.matchRoute(pathname).layouts.map((layout) => layout.pattern);
      expect(patternsFor("/")).toEqual(["/(marketing)"]);
      expect(patternsFor("/pricing")).toEqual(["/(marketing)"]);
      expect(patternsFor("/cart")).toEqual(["/(shop)", "/(shop)/cart"]);
      expect(patternsFor("/cart/42")).toEqual(["/(shop)", "/(shop)/cart"]);
      expect(patternsFor("/missing")).toEqual([]);
    });

    it("resolves loading and error boundaries inside route groups", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["(auth)/sign-in/page.tsx", "dashboard/page.tsx"];
        if (pattern.includes("layout")) return ["layout.tsx", "(auth)/layout.tsx"];
        if (pattern.includes("loading")) return ["(auth)/loading.tsx", "loading.tsx"];
        if (pattern.includes("error")) return ["(auth)/error.tsx", "error.tsx"];
        return [];
      });

      await routeManager.discoverRoutes();

      expect(new Set(routeManager.getLoadings().keys())).toEqual(new Set(["/", "/(auth)"]));
      expect(new Set(routeManager.getErrors().keys())).toEqual(new Set(["/", "/(auth)"]));
      expect(routeManager.getMatchingLoading("/sign-in")?.pattern).toBe("/(auth)");
      expect(routeManager.getMatchingError("/sign-in")?.pattern).toBe("/(auth)");
      expect(routeManager.getMatchingLoading("/dashboard")?.pattern).toBe("/");
      expect(routeManager.getMatchingError("/dashboard")?.pattern).toBe("/");
      expect(routeManager.getMatchingError("/missing")?.pattern).toBe("/");

      const signIn = routeManager.matchRoute("/sign-in").route;
      expect(routeManager.getMatchingLoading("/sign-in", signIn)?.pattern).toBe("/(auth)");
      expect(routeManager.getMatchingError("/sign-in", null)?.pattern).toBe("/");
    });

    it("keeps the files of a dynamic folder to the pages inside it", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["teams/[id]/members/page.tsx", "teams/[id]/[tab]/page.tsx"];
        }
        if (pattern.includes("layout")) {
          return ["teams/[id]/layout.tsx", "teams/[id]/[tab]/layout.tsx"];
        }
        if (pattern.includes("loading")) return ["loading.tsx", "teams/[id]/[tab]/loading.tsx"];
        if (pattern.includes("error")) return ["error.tsx", "teams/[id]/[tab]/error.tsx"];
        return [];
      });

      await routeManager.discoverRoutes();

      const filesFor = (pathname: string) => ({
        layouts: routeManager.matchRoute(pathname).layouts.map((layout) => layout.pattern),
        loading: routeManager.getMatchingLoading(pathname)?.pattern,
        error: routeManager.getMatchingError(pathname)?.pattern,
      });
      expect(filesFor("/teams/1/activity")).toEqual({
        layouts: ["/teams/[id]", "/teams/[id]/[tab]"],
        loading: "/teams/[id]/[tab]",
        error: "/teams/[id]/[tab]",
      });
      expect(filesFor("/teams/1/members")).toEqual({
        layouts: ["/teams/[id]"],
        loading: "/",
        error: "/",
      });
    });

    it("ties a slot to the grouped layout in its directory", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["(app)/feed/page.tsx", "(app)/feed/@activity/page.tsx", "about/page.tsx"];
        }
        if (pattern.includes("layout")) return ["layout.tsx", "(app)/feed/layout.tsx"];
        return [];
      });

      await routeManager.discoverRoutes();

      const match = routeManager.matchRoute("/feed");
      const owner = match.layouts.at(-1)!;
      expect(owner.pattern).toBe("/(app)/feed");
      expect(match.slots).toEqual([
        expect.objectContaining({
          name: "activity",
          ownerPattern: "/feed",
          ownerDirectory: "/(app)/feed",
        }),
      ]);
    });

    it.each([
      ["layout", ["(auth)/layout.tsx", "(auth)/layout.jsx"], "/(auth)"],
      ["layout", ["layout.tsx", "layout.jsx"], "/"],
      ["loading", ["(auth)/loading.tsx", "(auth)/loading.jsx"], "/(auth)"],
      ["error", ["(auth)/error.tsx", "(auth)/error.jsx"], "/(auth)"],
    ])("still rejects two %s files for one directory (%j)", async (kind, files, pattern) => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (glob: string) => {
        if (glob.includes("page")) return ["(auth)/sign-in/page.tsx"];
        if (glob.includes(kind)) return files;
        return [];
      });

      await expect(routeManager.discoverRoutes()).rejects.toThrow(
        `Duplicate ${kind} route "${pattern}". Found both ${appPath(...files[0]!.split("/"))} and ${appPath(...files[1]!.split("/"))}.`,
      );
    });

    it("plans hydration for a client layout inside a group from its own routes", async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "farm-route-group-layout-"));
      temporaryDirectories.push(root);
      const appDir = path.join(root, "src", "app");
      await mkdir(path.join(appDir, "(auth)", "sign-in"), { recursive: true });
      await mkdir(path.join(appDir, "dashboard"), { recursive: true });
      await writeFile(
        path.join(appDir, "layout.tsx"),
        "export default function Layout({ children }) { return <main>{children}</main>; }",
      );
      await writeFile(
        path.join(appDir, "(auth)", "layout.tsx"),
        `"use client";\nexport default function AuthLayout({ children }) { return <section>{children}</section>; }`,
      );
      await writeFile(
        path.join(appDir, "(auth)", "sign-in", "page.tsx"),
        "export default function Page() { return <h1>Sign in</h1>; }",
      );
      await writeFile(
        path.join(appDir, "dashboard", "page.tsx"),
        "export default function Page() { return <h1>Dashboard</h1>; }",
      );
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["(auth)/sign-in/page.tsx", "dashboard/page.tsx"];
        if (pattern.includes("layout")) return ["layout.tsx", "(auth)/layout.tsx"];
        return [];
      });
      mockConfig.root = root;
      mockConfig.renderer = REACT_RENDERER;
      routeManager = new RouteManager(mockConfig);
      await routeManager.discoverRoutes();

      const manifest = routeManager.generateClientManifest(root);
      expect(manifest.layouts.find((layout) => layout.pattern === "/(auth)")).toMatchObject({
        shouldHydrate: true,
      });
      expect(manifest.routes.find((route) => route.pattern === "/sign-in")).toMatchObject({
        directory: "/(auth)/sign-in",
        renderPlan: { hydration: "layout-island" },
      });
      const dashboard = manifest.routes.find((route) => route.pattern === "/dashboard");
      expect(dashboard?.renderPlan.hydration).not.toBe("layout-island");
      expect(dashboard).not.toHaveProperty("directory");
    });
  });

  describe("named route slots", () => {
    beforeEach(async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return [
            "feed/page.tsx",
            "feed/photo/[id]/page.tsx",
            "feed/@activity/page.tsx",
            "feed/@modal/(.)photo/[id]/page.tsx",
          ];
        }
        if (pattern.includes("default")) {
          return ["feed/@modal/default.tsx"];
        }
        if (pattern.includes("layout")) {
          return ["layout.tsx", "feed/layout.tsx"];
        }
        return [];
      });

      await routeManager.discoverRoutes();
    });

    it("keeps slot pages out of the canonical page map", () => {
      expect(routeManager.getRoutes().size).toBe(2);
      expect(routeManager.getRouteSlots().size).toBe(3);
    });

    it("matches ordinary slot content and default fallbacks", () => {
      const match = routeManager.matchRoute("/feed");

      expect(match.slots.map((slot) => [slot.name, slot.fallback])).toEqual([
        ["activity", false],
        ["modal", true],
      ]);
    });

    it("uses an interception only when navigation provides a background route", () => {
      const direct = routeManager.matchRoute("/feed/photo/42");
      const intercepted = routeManager.matchRoute("/feed/photo/42", {
        interceptFrom: "/feed",
      });

      expect(direct.slots.find((slot) => slot.name === "modal")?.fallback).toBe(true);
      expect(intercepted.slots.find((slot) => slot.name === "modal")).toMatchObject({
        interception: true,
        fallback: false,
        params: { id: "42" },
      });
    });
  });

  describe("interceptions that target a URL outside their owner", () => {
    beforeEach(async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return [
            "feed/page.tsx",
            "login/page.tsx",
            "help/page.tsx",
            "feed/@modal/(..)login/page.tsx",
            "feed/@modal/(...)help/page.tsx",
          ];
        }
        if (pattern.includes("default")) return ["feed/@modal/default.tsx"];
        if (pattern.includes("layout")) return ["layout.tsx", "feed/layout.tsx"];
        return [];
      });

      await routeManager.discoverRoutes();
    });

    it.each(["/login", "/help"])(
      "select %s in the owner's slot when navigation starts under the owner",
      (pathname) => {
        // The feed layout, and with it the modal slot, stays on screen from /feed.
        expect(routeManager.matchRoute(pathname, { interceptFrom: "/feed" }).slots).toEqual([
          expect.objectContaining({
            name: "modal",
            ownerPattern: "/feed",
            interception: true,
            fallback: false,
          }),
        ]);
        expect(routeManager.matchRoute(pathname).slots).toEqual([]);
        expect(routeManager.matchRoute(pathname, { interceptFrom: "/outside" }).slots).toEqual([]);
      },
    );
  });

  describe("a (..) interception whose owner sits in a route group", () => {
    beforeEach(async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return [
            "feed/(tabs)/page.tsx",
            "login/page.tsx",
            "feed/(tabs)/@modal/(..)login/page.tsx",
          ];
        }
        if (pattern.includes("default")) return ["feed/(tabs)/@modal/default.tsx"];
        if (pattern.includes("layout")) return ["layout.tsx", "feed/(tabs)/layout.tsx"];
        return [];
      });

      await routeManager.discoverRoutes();
    });

    it("targets the route one level above the owner's URL", () => {
      // The owner is /feed, so (..)login is /login, not /feed/login.
      expect(routeManager.matchRoute("/login", { interceptFrom: "/feed" }).slots).toEqual([
        expect.objectContaining({ name: "modal", ownerPattern: "/feed", interception: true }),
      ]);
      expect(routeManager.matchRoute("/login").slots).toEqual([]);
    });
  });

  describe("route-level boundaries", () => {
    beforeEach(async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return [
            "page.tsx",
            "docs/page.tsx",
            "docs/getting-started/page.tsx",
            "users/[id]/page.tsx",
          ];
        }
        if (pattern.includes("layout")) {
          return ["layout.tsx"];
        }
        if (pattern.includes("loading")) {
          return [
            "loading.tsx",
            "docs/loading.tsx",
            "docs/getting-started/loading.tsx",
            "users/[id]/loading.tsx",
          ];
        }
        if (pattern.includes("error")) {
          return ["error.tsx", "docs/error.tsx", "users/[id]/error.tsx"];
        }
        return [];
      });

      await routeManager.discoverRoutes();
    });

    it("should return nearest matching loading boundary", () => {
      const nested = routeManager.getMatchingLoading("/docs/getting-started");
      expect(nested?.route.filePath).toBe("docs/getting-started/loading.tsx");

      const parent = routeManager.getMatchingLoading("/docs/plugins");
      expect(parent?.route.filePath).toBe("docs/loading.tsx");

      const dynamic = routeManager.getMatchingLoading("/users/42/settings");
      expect(dynamic?.route.filePath).toBe("users/[id]/loading.tsx");

      const root = routeManager.getMatchingLoading("/outside/known/pages");
      expect(root?.route.filePath).toBe("loading.tsx");
    });

    it("should return nearest matching error boundary", () => {
      const docs = routeManager.getMatchingError("/docs/getting-started");
      expect(docs?.route.filePath).toBe("docs/error.tsx");

      const dynamic = routeManager.getMatchingError("/users/42/profile");
      expect(dynamic?.route.filePath).toBe("users/[id]/error.tsx");

      const root = routeManager.getMatchingError("/outside/known/pages");
      expect(root?.route.filePath).toBe("error.tsx");

      const all = routeManager.getMatchingErrors("/users/42/profile");
      expect(all.map((entry) => entry.route.filePath)).toEqual([
        "users/[id]/error.tsx",
        "error.tsx",
      ]);
      // Neither file is client code, so the browser has no error page to show.
      expect(routeManager.getClientErrorPages("/users/42/profile", null)).toEqual([]);
    });
  });

  describe("metadata image routes", () => {
    it("discovers and matches opengraph-image and twitter-image files", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) {
          return ["page.tsx", "blog/[slug]/page.tsx"];
        }
        if (pattern.includes("opengraph-image")) {
          return [
            "opengraph-image.tsx",
            "blog/[slug]/opengraph-image.tsx",
            "blog/[slug]/twitter-image.tsx",
          ];
        }
        return [];
      });

      await routeManager.discoverRoutes();

      expect(routeManager.getMetadataImages().size).toBe(3);

      const exact = routeManager.matchMetadataImage("/blog/farm/opengraph-image");
      expect(exact?.image.pattern).toBe("/blog/[slug]");
      expect(exact?.params).toEqual({ slug: "farm" });
      expect(exact?.pagePath).toBe("/blog/farm");

      const nearest = routeManager.getMatchingMetadataImage("/blog/farm/comments", "opengraph");
      expect(nearest?.image.pattern).toBe("/blog/[slug]");
      expect(routeManager.resolveMetadataImagePath(nearest!.image, nearest!.params)).toBe(
        "/blog/farm/opengraph-image",
      );

      const twitter = routeManager.getMatchingMetadataImage("/blog/farm", "twitter");
      expect(twitter?.image.pattern).toBe("/blog/[slug]");
      expect(routeManager.resolveMetadataImagePath(twitter!.image, twitter!.params)).toBe(
        "/blog/farm/twitter-image",
      );
    });

    it("discovers static images and fingerprints their public route", async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "farm-static-route-"));
      temporaryDirectories.push(root);
      const appDirectory = path.join(root, "src", "app");
      await mkdir(path.join(appDirectory, "about"), { recursive: true });
      await writeFile(
        path.join(appDirectory, "about", "opengraph-image.png"),
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADUlEQVR42mNk+M/wHwAF/gL+X5WvWQAAAABJRU5ErkJggg==",
          "base64",
        ),
      );

      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["about/page.tsx"];
        if (pattern.includes("opengraph-image")) return ["about/opengraph-image.png"];
        return [];
      });

      const manager = new RouteManager({ ...mockConfig, root });
      await manager.discoverRoutes();

      const match = manager.getMatchingMetadataImage("/about", "opengraph");
      expect(match?.image.sourceType).toBe("static");
      expect(match?.image.staticInfo).toMatchObject({
        contentType: "image/png",
        width: 2,
        height: 1,
      });
      expect(manager.resolveMetadataImagePath(match!.image)).toMatch(
        /^\/about\/opengraph-image\?v=[a-f0-9]{16}$/,
      );
    });

    it("rejects a static image and module in the same route segment", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["about/page.tsx"];
        if (pattern.includes("opengraph-image")) {
          return ["about/opengraph-image.tsx", "about/opengraph-image.png"];
        }
        return [];
      });

      await expect(routeManager.discoverRoutes()).rejects.toThrow(
        'Duplicate opengraph-image route "/about"',
      );
    });
  });

  describe("application metadata routes", () => {
    it("discovers sitemap, robots, manifest, llms, and llms-full conventions", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("page")) return ["page.tsx", "shops/[shop]/page.tsx"];
        if (pattern.includes("sitemap")) {
          return [
            "sitemap.ts",
            "robots.js",
            "manifest.ts",
            "llms.ts",
            "llms-full.ts",
            "shops/[shop]/sitemap.ts",
          ];
        }
        return [];
      });

      await routeManager.discoverRoutes();

      expect(routeManager.getMetadataRoutes().size).toBe(6);
      expect(routeManager.matchMetadataRoute("/sitemap.xml")).toMatchObject({
        metadata: { kind: "sitemap", pattern: "/" },
        params: {},
        routePath: "/",
      });
      expect(routeManager.matchMetadataRoute("/robots.txt")?.metadata.kind).toBe("robots");
      expect(routeManager.matchMetadataRoute("/manifest.webmanifest")?.metadata.kind).toBe(
        "manifest",
      );
      expect(routeManager.matchMetadataRoute("/llms.txt")?.metadata).toMatchObject({
        kind: "llms",
        outputName: "llms.txt",
      });
      expect(routeManager.matchMetadataRoute("/llms-full.txt")?.metadata).toMatchObject({
        kind: "llms-full",
        outputName: "llms-full.txt",
      });

      const shopSitemap = routeManager.matchMetadataRoute("/shops/acme/sitemap.xml");
      expect(shopSitemap).toMatchObject({
        metadata: { kind: "sitemap", pattern: "/shops/[shop]" },
        params: { shop: "acme" },
        routePath: "/shops/acme",
      });
      expect(
        routeManager.resolveMetadataRoutePath(shopSitemap!.metadata, shopSitemap!.params),
      ).toBe("/shops/acme/sitemap.xml");

      const manifest = routeManager.getMatchingMetadataRoute("/shops/acme/products", "manifest");
      expect(manifest?.metadata.pattern).toBe("/");
      expect(routeManager.resolveMetadataRoutePath(manifest!.metadata, manifest!.params)).toBe(
        "/manifest.webmanifest",
      );
    });

    it("rejects duplicate metadata implementations in one route segment", async () => {
      const { globFiles } = await import("../utils");
      vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
        if (pattern.includes("sitemap")) return ["docs/sitemap.ts", "docs/sitemap.js"];
        return [];
      });

      await expect(routeManager.discoverRoutes()).rejects.toThrow(
        'Duplicate sitemap route "/docs"',
      );
    });
  });
});

describe("static rendering suggestions with i18n", () => {
  it("only suggests static rendering when locale selection is URL-stable", () => {
    expect(shouldSuggestStaticRenderingForI18n(undefined)).toBe(true);
    expect(
      shouldSuggestStaticRenderingForI18n({
        routing: "prefix-always",
        detection: ["cookie", "accept-language"],
      }),
    ).toBe(true);
    expect(
      shouldSuggestStaticRenderingForI18n({
        routing: "prefix-except-default",
        detection: ["url"],
      }),
    ).toBe(true);
    expect(
      shouldSuggestStaticRenderingForI18n({
        routing: "prefix-except-default",
        detection: ["url", "cookie"],
      }),
    ).toBe(false);
    expect(
      shouldSuggestStaticRenderingForI18n({
        routing: "none",
        detection: ["url"],
      }),
    ).toBe(false);
  });
});

describe("interpolateRedirectDestination", () => {
  it("interpolates every bracket and colon parameter form", () => {
    const params = { slug: "a/b", id: "42" };
    const catchAll = { slug: ["a", "b"] };

    expect(interpolateRedirectDestination("/new/[[...slug]]", params, catchAll)).toBe("/new/a/b");
    expect(interpolateRedirectDestination("/new/[...slug]", params, catchAll)).toBe("/new/a/b");
    expect(interpolateRedirectDestination("/new/[id]", params, catchAll)).toBe("/new/42");
    expect(interpolateRedirectDestination("/new/:slug*", params, catchAll)).toBe("/new/a/b");
    expect(interpolateRedirectDestination("/new/:id", params, catchAll)).toBe("/new/42");
  });

  it("encodes each value as one path segment unless catch-all segments are given", () => {
    expect(interpolateRedirectDestination("/[slug]", { slug: "//example.com" })).toBe(
      "/%2F%2Fexample.com",
    );
    expect(interpolateRedirectDestination("/:slug", { slug: "\\example.com" })).toBe(
      "/%5Cexample.com",
    );
    expect(
      interpolateRedirectDestination("/[...path]", { path: "a b//x/y" }, { path: ["a b//x", "y"] }),
    ).toBe("/a%20b%2F%2Fx/y");
  });
});

describe("RouteManager markdown route modules", () => {
  const counterKey = "__farmMarkdownComponentsLoads";
  let root: string;

  beforeEach(async () => {
    // Inside the package, where the test runner can import the fixture's components module.
    root = await mkdtemp(path.join(process.cwd(), ".tmp-markdown-components-"));
    await mkdir(path.join(root, "src", "app", "guide"), { recursive: true });
    await writeFile(
      path.join(root, "src", "app", "guide", "page.md"),
      ["---", "title: Guide", "---", "# Guide", "", "<Callout>Read me</Callout>"].join("\n"),
    );
    // Counts its evaluations, as a components module that imports most of the app would cost.
    await writeFile(
      path.join(root, "markdown-components.mjs"),
      [
        `globalThis.${counterKey} = (globalThis.${counterKey} ?? 0) + 1;`,
        `export default { Callout: (props) => "callout: " + props.children };`,
      ].join("\n"),
    );
    delete (globalThis as Record<string, unknown>)[counterKey];
  });

  afterEach(async () => {
    delete (globalThis as Record<string, unknown>)[counterKey];
    await rm(root, { recursive: true, force: true });
  });

  it("loads the MDX components when the page renders, not when its module loads", async () => {
    const manager = new RouteManager({
      root,
      srcDir: "src",
      mdx: { markdownRoutes: true, components: "./markdown-components.mjs" },
    } as Required<FarmConfig>);
    const modulePath = path.join(root, "src", "app", "guide", "page.md");

    // The route runtime manifest and SSG load every page's module for its metadata and
    // rendering config; neither renders it.
    const routeModule = await manager.loadRouteModule(modulePath);
    expect(routeModule.metadata).toMatchObject({ title: "Guide" });
    expect((globalThis as Record<string, unknown>)[counterKey]).toBeUndefined();

    const { renderToStaticMarkup } = await import("react-dom/server");
    const html = renderToStaticMarkup(await (routeModule.default as any)({}));
    expect(html).toContain("callout: Read me");
    expect((globalThis as Record<string, unknown>)[counterKey]).toBe(1);
  });
});

describe("RouteManager static route index", () => {
  it("matches static routes in O(1) without scanning while preserving empty-segment, encoded-slash, and dynamic fallback semantics", async () => {
    const { globFiles } = await import("../utils");
    const staticPages = Array.from({ length: 100 }, (_, i) => `docs/page-${i}/page.tsx`);
    vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
      if (pattern.includes("page")) {
        return [
          "page.tsx",
          "(marketing)/pricing/page.tsx",
          "a/b/page.tsx",
          "café/page.tsx",
          ...staticPages,
          "[slug]/page.tsx",
        ];
      }
      return [];
    });

    const manager = new RouteManager({
      root: TEST_ROOT,
      srcDir: "src",
    } as Required<FarmConfig>);
    await manager.discoverRoutes();

    vi.mocked(matchRouteParts).mockClear();
    expect(manager.matchRoute("/").route?.pattern).toBe("/");
    expect(manager.matchRoute("/pricing").route?.pattern).toBe("/pricing");
    expect(manager.matchRoute("/pricing/").route?.pattern).toBe("/pricing");
    expect(manager.matchRoute("/a/b").route?.pattern).toBe("/a/b");
    expect(manager.matchRoute("/caf%C3%A9").route?.pattern).toBe("/café");
    expect(manager.matchRoute("/docs/page-99").route?.pattern).toBe("/docs/page-99");
    expect(vi.mocked(matchRouteParts)).not.toHaveBeenCalled();

    // Empty segments never hit static routes; dynamic routes still match as before.
    expect(manager.matchRoute("//").route).toBeNull();
    const doubleSlash = manager.matchRoute("//pricing");
    expect(doubleSlash.route?.pattern).toBe("/[slug]");
    expect(doubleSlash.params).toEqual({ slug: "pricing" });

    // A single segment containing a decoded slash or NUL byte must not collide with static /a/b.
    const encodedSlash = manager.matchRoute("/a%2Fb");
    expect(encodedSlash.route?.pattern).toBe("/[slug]");
    expect(encodedSlash.params).toEqual({ slug: "a/b" });
    const encodedNul = manager.matchRoute("/a%00b");
    expect(encodedNul.route?.pattern).toBe("/[slug]");
    expect(encodedNul.params).toEqual({ slug: "a\0b" });

    // Missing paths only check dynamic routes, never the 100 static pages.
    vi.mocked(matchRouteParts).mockClear();
    expect(manager.matchRoute("/a/b/c").route).toBeNull();
    expect(vi.mocked(matchRouteParts)).toHaveBeenCalledTimes(1);
  });

  it("skips dynamic routes whose first literal cannot match, in registration order", async () => {
    const { globFiles } = await import("../utils");
    const docsPages = Array.from({ length: 40 }, (_, i) => `docs/section-${i}/[slug]/page.tsx`);
    vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
      if (pattern.includes("page")) {
        return ["[[...slug]]/page.tsx", ...docsPages, "blog/[slug]/page.tsx"];
      }
      return [];
    });

    const manager = new RouteManager({
      root: TEST_ROOT,
      srcDir: "src",
    } as Required<FarmConfig>);
    await manager.discoverRoutes();

    expect(manager.matchRoute("/blog/hello")).toMatchObject({
      route: { pattern: "/blog/[slug]" },
      params: { slug: "hello" },
    });
    expect(manager.matchRoute("/docs/section-0/post")).toMatchObject({
      route: { pattern: "/docs/section-0/[slug]" },
      params: { slug: "post" },
    });
    expect(manager.matchRoute("/other/x").route?.pattern).toBe("/[[...slug]]");

    vi.mocked(matchRouteParts).mockClear();
    expect(manager.matchRoute("/blog/hello").route?.pattern).toBe("/blog/[slug]");
    const heads = vi.mocked(matchRouteParts).mock.calls.map((call) => call[1][0]?.segment);
    expect(heads).toContain("blog");
    expect(heads).not.toContain("docs");
    expect(heads.length).toBeLessThan(5);
  });

  it("skips layouts and redirects whose literal first segment cannot match", async () => {
    const { globFiles } = await import("../utils");
    const { loadProgrammaticRouteManifests } = await import("../routes.server");
    const { defineRoutes } = await import("../routes");
    const docsLayouts = Array.from({ length: 40 }, (_, i) => `docs/section-${i}/layout.tsx`);
    vi.mocked(globFiles).mockImplementation(async (pattern: string) => {
      if (pattern.includes("page")) return ["blog/[slug]/page.tsx"];
      if (pattern.includes("layout")) {
        return [
          "layout.tsx",
          "[section]/layout.tsx",
          "[[...slug]]/layout.tsx",
          "blog/layout.tsx",
          ...docsLayouts,
        ];
      }
      return [];
    });

    const manifest = defineRoutes(({ redirect }) => [
      ...Array.from({ length: 40 }, (_, index) =>
        redirect(`/docs/section-${index}/[slug]`, `/archive/section-${index}/[slug]`),
      ),
      redirect("/docs/[slug]", "/archive/[slug]"),
      redirect("/[page]", "/p/[page]"),
      redirect("/[...rest]", "/all/[...rest]"),
    ]);
    const loadManifests = vi.mocked(loadProgrammaticRouteManifests);
    loadManifests.mockResolvedValue([
      { filePath: path.join(TEST_ROOT, "src", "routes.ts"), manifest },
    ]);

    const manager = new RouteManager({
      root: TEST_ROOT,
      srcDir: "src",
    } as Required<FarmConfig>);
    try {
      await manager.discoverRoutes();
    } finally {
      loadManifests.mockImplementation(
        (await vi.importActual<typeof import("../routes.server")>("../routes.server"))
          .loadProgrammaticRouteManifests,
      );
    }

    const matched = manager.matchRoute("/blog/hello");
    expect(matched.route?.pattern).toBe("/blog/[slug]");
    expect(matched.layouts.map((layout) => layout.pattern)).toEqual(["/", "/blog"]);

    vi.mocked(matchRoutePrefixParts).mockClear();
    expect(manager.matchRoute("/blog/hello").layouts.map((layout) => layout.pattern)).toEqual([
      "/",
      "/blog",
    ]);
    const layoutHeads = vi
      .mocked(matchRoutePrefixParts)
      .mock.calls.map((call) => call[1][0]?.segment);
    // Root (no segment), a param head, and a catch-all head are still tested. Docs is not.
    expect(layoutHeads).toEqual([undefined, "section", "slug", "blog"]);
    expect(layoutHeads).not.toContain("docs");

    // A literal `/docs/:slug` does not steal `/blog/hello`. The catch-all, which should, does.
    expect(manager.matchRedirect("/blog/hello")).toMatchObject({
      destination: "/all/blog/hello",
      statusCode: 307,
      params: { rest: "blog/hello" },
      redirect: { source: "/[...rest]" },
    });
    // `/:page` still matches when it is the one that should, ahead of the later catch-all.
    expect(manager.matchRedirect("/about")).toMatchObject({
      destination: "/p/about",
      statusCode: 307,
      params: { page: "about" },
      redirect: { source: "/[page]" },
    });
    // A literal head that does match is not skipped, and the first redirect still wins.
    expect(manager.matchRedirect("/docs/section-0/post")).toMatchObject({
      destination: "/archive/section-0/post",
      params: { slug: "post" },
      redirect: { source: "/docs/section-0/[slug]" },
    });
    expect(manager.matchRedirect("/docs/hello")).toMatchObject({
      destination: "/archive/hello",
      params: { slug: "hello" },
      redirect: { source: "/docs/[slug]" },
    });

    vi.mocked(matchRouteParts).mockClear();
    expect(manager.matchRedirect("/blog/hello")?.redirect.source).toBe("/[...rest]");
    const redirectHeads = vi.mocked(matchRouteParts).mock.calls.map((call) => call[1][0]?.segment);
    expect(redirectHeads).toEqual(["page", "rest"]);
    expect(redirectHeads).not.toContain("docs");
  });
});
