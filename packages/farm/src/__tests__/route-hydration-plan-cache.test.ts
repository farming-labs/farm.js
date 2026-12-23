// @vitest-environment node

import nodeFs from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  findFarmClientOnlyImport,
  invalidateFarmClientOnlyScan,
  persistFarmClientOnlyScanCacheSync,
  useFarmClientOnlyScanCacheFile,
} from "../islands-react-server-exports";
import type { ClientModuleHydrationPlan } from "../utils/client-component";
import {
  RouteHydrationPlanDiskCache,
  computeRouteHydrationPlanEnvHash,
  resolveRouteHydrationPlanCacheFile,
} from "../utils/route-hydration-plan-cache";

function makePlan(overrides: Partial<ClientModuleHydrationPlan> = {}): ClientModuleHydrationPlan {
  return {
    isClientComponent: false,
    shouldHydrate: true,
    mode: "isolated",
    islandStrategy: "load",
    hasIsolatedClientBoundaries: true,
    isolatedBoundaries: [
      {
        modulePath: "/app/src/components/counter.tsx",
        exportName: "Counter",
        strategy: "load",
      },
    ],
    ...overrides,
  };
}

describe("RouteHydrationPlanDiskCache", () => {
  it("persists and restores plans including optional missing traced files", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-hydration-plan-cache-"));
    try {
      await fs.writeFile(path.join(tmpRoot, "package.json"), '{"name":"demo"}\n', "utf8");
      const pageFile = path.join(tmpRoot, "src", "app", "page.tsx");
      const missingJsConfig = path.join(tmpRoot, "jsconfig.json");
      await fs.mkdir(path.dirname(pageFile), { recursive: true });
      await fs.writeFile(pageFile, "export default function Page() { return null; }\n", "utf8");

      const cacheFile = resolveRouteHydrationPlanCacheFile(tmpRoot, ".farm");
      const envHash = computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-v1");

      const writer = new RouteHydrationPlanDiskCache(cacheFile);
      writer.load(envHash);
      const plan = makePlan();
      writer.persistSync(
        new Map([
          [
            `page:${pageFile}`,
            {
              plan,
              files: new Set([pageFile, missingJsConfig]),
              planKey: "plan-key-1",
            },
          ],
        ]),
      );

      // Fresh instance with the same envHash restores the plan and defensively clones boundaries.
      const reader = new RouteHydrationPlanDiskCache(cacheFile);
      reader.load(envHash);
      const restored = reader.restore(`page:${pageFile}`, "plan-key-1");
      expect(restored).toBeDefined();
      expect(restored!.plan).toEqual(plan);
      expect(restored!.files.has(pageFile)).toBe(true);
      expect(restored!.files.has(missingJsConfig)).toBe(true);
      restored!.plan.isolatedBoundaries.push({
        modulePath: "/mutated",
        exportName: "Mutated",
        strategy: "load",
      });
      const restoredAgain = reader.restore(`page:${pageFile}`, "plan-key-1");
      expect(restoredAgain!.plan.isolatedBoundaries).toHaveLength(1);

      // Creating the previously missing traced file invalidates the restored entry.
      await fs.writeFile(missingJsConfig, '{"compilerOptions":{}}\n', "utf8");
      const afterMissingCreated = new RouteHydrationPlanDiskCache(cacheFile);
      afterMissingCreated.load(envHash);
      expect(afterMissingCreated.restore(`page:${pageFile}`, "plan-key-1")).toBeUndefined();
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("invalidates on source edit, envHash change, planKey change, and skips islandsError plans", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-hydration-plan-invalidate-"));
    try {
      const pkgFile = path.join(tmpRoot, "package.json");
      const pageFile = path.join(tmpRoot, "src", "app", "about", "page.tsx");
      const badPageFile = path.join(tmpRoot, "src", "app", "bad", "page.tsx");
      await fs.mkdir(path.dirname(pageFile), { recursive: true });
      await fs.mkdir(path.dirname(badPageFile), { recursive: true });
      await fs.writeFile(pkgFile, '{"name":"demo"}\n', "utf8");
      await fs.writeFile(pageFile, "export default function About() { return null; }\n", "utf8");
      await fs.writeFile(badPageFile, "export default function Bad() { return null; }\n", "utf8");

      const cacheFile = resolveRouteHydrationPlanCacheFile(tmpRoot, ".farm");
      const envHash = computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-v1");

      const writer = new RouteHydrationPlanDiskCache(cacheFile);
      writer.load(envHash);
      writer.persistSync(
        new Map([
          [
            `page:${pageFile}`,
            {
              plan: makePlan(),
              files: new Set([pageFile]),
              planKey: "k1",
            },
          ],
          [
            `page:${badPageFile}`,
            {
              plan: makePlan({ islandsError: "cannot hydrate client hook" }),
              files: new Set([badPageFile]),
              planKey: "k-bad",
            },
          ],
        ]),
      );

      const check = new RouteHydrationPlanDiskCache(cacheFile);
      check.load(envHash);
      expect(check.restore(`page:${pageFile}`, "k1")).toBeDefined();
      expect(check.restore(`page:${pageFile}`, "k2")).toBeUndefined();
      expect(check.restore(`page:${badPageFile}`, "k-bad")).toBeUndefined();

      // Editing a tracked source file invalidates its entry.
      await fs.writeFile(
        pageFile,
        "export default function About() { return 'updated'; }\n",
        "utf8",
      );
      const afterEdit = new RouteHydrationPlanDiskCache(cacheFile);
      afterEdit.load(envHash);
      expect(afterEdit.restore(`page:${pageFile}`, "k1")).toBeUndefined();

      // Editing package.json changes computeRouteHydrationPlanEnvHash.
      await fs.writeFile(pkgFile, '{"name":"demo","version":"1.0.1"}\n', "utf8");
      const nextEnvHash = computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-v1");
      expect(nextEnvHash).not.toBe(envHash);

      // Corrupt cache JSON is ignored cleanly.
      await fs.writeFile(cacheFile, "{broken json", "utf8");
      const corruptReader = new RouteHydrationPlanDiskCache(cacheFile);
      corruptReader.load(nextEnvHash);
      expect(corruptReader.restore(`page:${pageFile}`, "k1")).toBeUndefined();
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("persists entries referencing freshly generated client references, rejects racing user edits without leaving orphaned paths, and returns verified fileStamps", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-hydration-plan-exempt-"));
    try {
      const oldTime = new Date(Date.now() - 60_000);
      const pageFile = path.join(tmpRoot, "src", "app", "page.tsx");
      const racingPageFile = path.join(tmpRoot, "src", "app", "racing", "page.tsx");
      const generatedRef = path.join(tmpRoot, ".farm", "client-references", "ui", "Button.tsx");
      await fs.mkdir(path.dirname(pageFile), { recursive: true });
      await fs.mkdir(path.dirname(racingPageFile), { recursive: true });
      await fs.mkdir(path.dirname(generatedRef), { recursive: true });
      await fs.writeFile(path.join(tmpRoot, "package.json"), '{"name":"demo"}\n', "utf8");
      await fs.writeFile(pageFile, "export default function Page() { return null; }\n", "utf8");
      await fs.utimes(pageFile, oldTime, oldTime);

      const plannedAt = Date.now();
      // Both files are written during the plan; only `generatedRef` is exempt.
      await fs.writeFile(
        generatedRef,
        '"use client";\nexport const Button = () => null;\n',
        "utf8",
      );
      await fs.writeFile(
        racingPageFile,
        "export default function Racing() { return null; }\n",
        "utf8",
      );

      const cacheFile = resolveRouteHydrationPlanCacheFile(tmpRoot, ".farm");
      const envHash = computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-exempt");

      const writer = new RouteHydrationPlanDiskCache(cacheFile);
      writer.load(envHash);
      writer.persistSync(
        new Map([
          [
            `page:${pageFile}`,
            {
              plan: makePlan(),
              files: new Set([pageFile, generatedRef]),
              planKey: "k-gen",
              plannedAt,
            },
          ],
          [
            `page:${racingPageFile}`,
            {
              plan: makePlan(),
              files: new Set([racingPageFile]),
              planKey: "k-race",
              plannedAt,
            },
          ],
        ]),
        { exemptRecentFiles: new Set([generatedRef]) },
      );

      const stored = JSON.parse(await fs.readFile(cacheFile, "utf8")) as {
        paths: Array<[string, number, number, number]>;
        entries: Record<string, { files: number[]; directories: number[] }>;
      };
      expect(Object.keys(stored.entries)).toEqual([`page:${pageFile}`]);
      // No orphaned paths from the rejected racing entry.
      expect(stored.paths.some(([p]) => p === racingPageFile)).toBe(false);

      const reader = new RouteHydrationPlanDiskCache(cacheFile);
      reader.load(envHash);
      const restored = reader.restore(`page:${pageFile}`, "k-gen");
      expect(restored).toBeDefined();
      expect(restored!.fileStamps.has(pageFile)).toBe(true);
      expect(restored!.fileStamps.has(generatedRef)).toBe(true);

      // Deleting the generated client reference invalidates the restored entry so it is recreated.
      await fs.rm(generatedRef);
      const afterDelete = new RouteHydrationPlanDiskCache(cacheFile);
      afterDelete.load(envHash);
      expect(afterDelete.restore(`page:${pageFile}`, "k-gen")).toBeUndefined();
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("keeps the envHash when a tool cache appears in node_modules, not when a package does", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-hydration-plan-env-"));
    try {
      await fs.writeFile(path.join(tmpRoot, "package.json"), '{"name":"demo"}\n', "utf8");
      const modules = path.join(tmpRoot, "node_modules");
      await fs.mkdir(path.join(modules, "react"), { recursive: true });
      const envHash = computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-v1");

      // The first dev server run creates Vite's dependency cache after the caches were loaded.
      await fs.mkdir(path.join(modules, ".vite", "deps"), { recursive: true });
      expect(computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-v1")).toBe(envHash);

      await fs.mkdir(path.join(modules, "lucide-react"));
      const installed = computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-v1");
      expect(installed).not.toBe(envHash);

      // `npm link lucide-react`: the package directory becomes a link to a local checkout.
      const checkout = path.join(tmpRoot, "lucide-checkout");
      await fs.mkdir(checkout);
      await fs.rm(path.join(modules, "lucide-react"), { recursive: true });
      await fs.symlink(checkout, path.join(modules, "lucide-react"), "junction");
      expect(computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-v1")).not.toBe(installed);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("changes the envHash when a linked package points at another checkout", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-hydration-plan-env-"));
    try {
      await fs.writeFile(path.join(tmpRoot, "package.json"), '{"name":"demo"}\n', "utf8");
      const modules = path.join(tmpRoot, "node_modules");
      await fs.mkdir(path.join(modules, "@acme"), { recursive: true });
      for (const checkout of ["widget-v1", "widget-v2", "ui-v1", "ui-v2"]) {
        await fs.mkdir(path.join(tmpRoot, checkout));
      }
      const relink = async (link: string, target: string) => {
        await fs.rm(link, { force: true, recursive: true });
        await fs.symlink(path.join(tmpRoot, target), link, "junction");
      };

      // `bun link widget` swaps only the link: no lockfile or package manager sentinel changes.
      await relink(path.join(modules, "widget"), "widget-v1");
      await relink(path.join(modules, "@acme", "ui"), "ui-v1");
      const linked = computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-v1");

      await relink(path.join(modules, "widget"), "widget-v2");
      const widgetRelinked = computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-v1");
      expect(widgetRelinked).not.toBe(linked);

      await relink(path.join(modules, "@acme", "ui"), "ui-v2");
      expect(computeRouteHydrationPlanEnvHash(tmpRoot, "ctx-v1")).not.toBe(widgetRelinked);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("client-only node_modules scan disk cache", () => {
  it("persists clean package scan verdicts and invalidates when a package file changes", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-client-only-cache-"));
    try {
      const pkgDir = path.join(tmpRoot, "node_modules", "safe-pkg");
      const entryFile = path.join(pkgDir, "index.js");
      const pageFile = path.join(tmpRoot, "src", "app", "page.tsx");
      const cacheFile = path.join(tmpRoot, ".farm", "cache", "client-only-scan.json");
      await fs.mkdir(pkgDir, { recursive: true });
      await fs.mkdir(path.dirname(pageFile), { recursive: true });
      await fs.writeFile(
        path.join(pkgDir, "package.json"),
        '{"name":"safe-pkg","main":"index.js"}\n',
        "utf8",
      );
      await fs.writeFile(entryFile, "export const answer = 42;\n", "utf8");

      const pageCode = 'import { answer } from "safe-pkg";\nexport default () => answer;\n';
      invalidateFarmClientOnlyScan();
      useFarmClientOnlyScanCacheFile(cacheFile);
      expect(findFarmClientOnlyImport(pageCode, pageFile)).toBeNull();
      persistFarmClientOnlyScanCacheSync();

      const saved = JSON.parse(await fs.readFile(cacheFile, "utf8")) as {
        entries: Record<string, unknown>;
      };
      expect(Object.keys(saved.entries).length).toBeGreaterThan(0);

      // Clear in-memory state and reload from a distinct cache file path check via re-use:
      invalidateFarmClientOnlyScan();
      useFarmClientOnlyScanCacheFile(path.join(tmpRoot, ".farm", "cache", "other.json"));
      useFarmClientOnlyScanCacheFile(cacheFile);
      expect(findFarmClientOnlyImport(pageCode, pageFile)).toBeNull();

      // Mutate the package file to import "client-only" and verify invalidation catches it.
      await fs.writeFile(entryFile, 'import "client-only";\nexport const answer = 42;\n', "utf8");
      invalidateFarmClientOnlyScan();
      useFarmClientOnlyScanCacheFile(path.join(tmpRoot, ".farm", "cache", "other2.json"));
      useFarmClientOnlyScanCacheFile(cacheFile);
      const violation = findFarmClientOnlyImport(pageCode, pageFile);
      expect(violation).not.toBeNull();
      expect(violation!.specifier).toBe("safe-pkg");
    } finally {
      invalidateFarmClientOnlyScan();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("scans again for cache entries that are not the shape it writes", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-client-only-shape-"));
    try {
      const pkgDir = path.join(tmpRoot, "node_modules", "safe-pkg");
      const pageFile = path.join(tmpRoot, "src", "app", "page.tsx");
      const cacheFile = path.join(tmpRoot, ".farm", "cache", "client-only-scan.json");
      await fs.mkdir(pkgDir, { recursive: true });
      await fs.writeFile(
        path.join(pkgDir, "package.json"),
        '{"name":"safe-pkg","main":"index.js"}\n',
        "utf8",
      );
      await fs.writeFile(path.join(pkgDir, "index.js"), "export const answer = 42;\n", "utf8");
      const pageCode = 'import { answer } from "safe-pkg";\nexport default () => answer;\n';
      invalidateFarmClientOnlyScan();
      useFarmClientOnlyScanCacheFile(cacheFile);
      expect(findFarmClientOnlyImport(pageCode, pageFile)).toBeNull();
      persistFarmClientOnlyScanCacheSync();

      // The current schema, version and install, with entries edited by hand.
      const saved = JSON.parse(await fs.readFile(cacheFile, "utf8")) as {
        paths: unknown[];
        entries: Record<string, unknown>;
      };
      const [entry] = Object.keys(saved.entries);
      saved.entries = {
        [entry!]: { files: null, directories: [] },
        [path.join(pkgDir, "other.js")]: 5,
        [path.join(pkgDir, "far.js")]: { files: [saved.paths.length], directories: [] },
      };
      await fs.writeFile(cacheFile, JSON.stringify(saved), "utf8");

      invalidateFarmClientOnlyScan();
      useFarmClientOnlyScanCacheFile(path.join(tmpRoot, ".farm", "cache", "other.json"));
      useFarmClientOnlyScanCacheFile(cacheFile);
      expect(findFarmClientOnlyImport(pageCode, pageFile)).toBeNull();
      persistFarmClientOnlyScanCacheSync();
      const rewritten = JSON.parse(await fs.readFile(cacheFile, "utf8")) as {
        entries: Record<string, { files: number[]; directories: number[] }>;
      };
      expect(Object.keys(rewritten.entries)).toEqual([entry]);
      expect(Array.isArray(rewritten.entries[entry!]!.files)).toBe(true);
    } finally {
      invalidateFarmClientOnlyScan();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("persists the scan of a package that workspace code imports", async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "farm-client-only-workspace-")),
    );
    const write = async (file: string, text: string) => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text, "utf8");
    };
    const freshScanner = async () => {
      vi.resetModules();
      return await import("../islands-react-server-exports");
    };
    try {
      // A pnpm workspace links `@fixture/ui` to its source, a UI library built on an icon package.
      const ui = path.join(root, "packages", "ui");
      await write(
        path.join(ui, "package.json"),
        '{"name":"@fixture/ui","exports":{"./callout":"./callout.js"}}',
      );
      await write(
        path.join(ui, "callout.js"),
        'import { Info } from "icons";\nexport const Callout = Info;\n',
      );
      const icons = path.join(root, "node_modules", "icons");
      await write(path.join(icons, "package.json"), '{"name":"icons","main":"index.js"}');
      await write(path.join(icons, "index.js"), 'export { Info } from "./info.js";\n');
      await write(path.join(icons, "info.js"), "export const Info = 1;\n");
      await fs.mkdir(path.join(root, "node_modules", "@fixture"), { recursive: true });
      await fs.symlink(ui, path.join(root, "node_modules", "@fixture", "ui"), "junction");
      const page = path.join(root, "src", "page.tsx");
      const code =
        'import { Callout } from "@fixture/ui/callout";\nexport default () => Callout;\n';
      await write(page, code);
      const cacheFile = path.join(root, ".farm", "cache", "client-only-scan.json");

      let scanner = await freshScanner();
      scanner.useFarmClientOnlyScanCacheFile(cacheFile, false, root);
      expect(scanner.findFarmClientOnlyImport(code, page)).toBeNull();
      scanner.persistFarmClientOnlyScanCacheSync();
      const saved = JSON.parse(await fs.readFile(cacheFile, "utf8")) as {
        entries: Record<string, unknown>;
      };
      expect(Object.keys(saved.entries)).toEqual([path.join(icons, "index.js")]);

      // The next dev server restores the icon package instead of reading its modules again
      // (resolving `icons` still reads its manifest).
      scanner = await freshScanner();
      scanner.useFarmClientOnlyScanCacheFile(cacheFile, false, root);
      const read = vi.spyOn(nodeFs, "readFileSync");
      try {
        expect(scanner.findFarmClientOnlyImport(code, page)).toBeNull();
        const moduleReads = read.mock.calls
          .map(([file]) => String(file))
          .filter((file) => file.startsWith(icons + path.sep) && file.endsWith(".js"));
        expect(moduleReads).toEqual([]);
      } finally {
        read.mockRestore();
      }

      // An edit inside the package still reaches the workspace import.
      await write(path.join(icons, "info.js"), 'import "client-only";\nexport const Info = 1;\n');
      scanner = await freshScanner();
      scanner.useFarmClientOnlyScanCacheFile(cacheFile, false, root);
      expect(scanner.findFarmClientOnlyImport(code, page)).toEqual({
        specifier: "@fixture/ui/callout",
        chain: [
          path.join(ui, "callout.js"),
          path.join(icons, "index.js"),
          path.join(icons, "info.js"),
        ],
      });
    } finally {
      vi.resetModules();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("persists where a package's export is defined, and traces it again once a file it read changes", async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "farm-export-trace-cache-")),
    );
    const write = async (file: string, text: string) => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text, "utf8");
    };
    const freshScanner = async () => {
      vi.resetModules();
      return await import("../islands-react-server-exports");
    };
    try {
      // An icon package's barrel re-exports each icon from a module of its own.
      const icons = path.join(root, "node_modules", "icons");
      await write(path.join(icons, "package.json"), '{"name":"icons","main":"index.js"}');
      await write(
        path.join(icons, "index.js"),
        'export { Info } from "./info.js";\nexport { Copy } from "./copy.js";\n',
      );
      await write(path.join(icons, "info.js"), "export const Info = 1;\n");
      await write(path.join(icons, "copy.js"), '"use client";\nexport const Copy = 1;\n');
      const page = path.join(root, "src", "page.tsx");
      await write(page, "export default () => null;\n");
      const cacheFile = path.join(root, ".farm", "cache", "client-only-scan.json");
      const barrelReads = (calls: unknown[][]) =>
        calls.map(([file]) => String(file)).filter((file) => file.startsWith(icons + path.sep));

      let scanner = await freshScanner();
      scanner.useFarmClientOnlyScanCacheFile(cacheFile, false, root);
      expect(scanner.isFarmPackageClientExport(page, "icons", "Info")).toBe(false);
      expect(scanner.isFarmPackageClientExport(page, "icons", "Copy")).toBe(true);
      scanner.persistFarmClientOnlyScanCacheSync();
      const saved = JSON.parse(await fs.readFile(cacheFile, "utf8")) as {
        exports: Record<string, { kind: string }>;
      };
      expect(saved.exports[`${path.join(icons, "index.js")}\0Info`]?.kind).toBe("server");
      expect(saved.exports[`${path.join(icons, "index.js")}\0Copy`]?.kind).toBe("client");

      // The next dev server or build answers without parsing the barrel or the icons again.
      scanner = await freshScanner();
      scanner.useFarmClientOnlyScanCacheFile(cacheFile, false, root);
      const read = vi.spyOn(nodeFs, "readFileSync");
      try {
        expect(scanner.isFarmPackageClientExport(page, "icons", "Info")).toBe(false);
        expect(scanner.isFarmPackageClientExport(page, "icons", "Copy")).toBe(true);
        expect(barrelReads(read.mock.calls).filter((file) => file.endsWith(".js"))).toEqual([]);
      } finally {
        read.mockRestore();
      }

      // An icon module that becomes a client module is traced again.
      await write(path.join(icons, "info.js"), '"use client";\nexport const Info = 1;\n');
      scanner = await freshScanner();
      scanner.useFarmClientOnlyScanCacheFile(cacheFile, false, root);
      expect(scanner.isFarmPackageClientExport(page, "icons", "Info")).toBe(true);
      expect(scanner.isFarmPackageClientExport(page, "icons", "Copy")).toBe(true);
      scanner.persistFarmClientOnlyScanCacheSync();

      // So is a barrel that now re-exports the name from elsewhere.
      await write(path.join(icons, "server-info.js"), "export const Info = 2;\n");
      await write(
        path.join(icons, "index.js"),
        'export { Info } from "./server-info.js";\nexport { Copy } from "./copy.js";\n',
      );
      scanner = await freshScanner();
      scanner.useFarmClientOnlyScanCacheFile(cacheFile, false, root);
      expect(scanner.isFarmPackageClientExport(page, "icons", "Info")).toBe(false);
    } finally {
      vi.resetModules();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("keeps no export trace that read a workspace file", async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "farm-export-trace-workspace-")),
    );
    const write = async (file: string, text: string) => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text, "utf8");
    };
    try {
      const ui = path.join(root, "packages", "ui");
      await write(path.join(ui, "package.json"), '{"name":"@fixture/ui","main":"index.js"}');
      await write(path.join(ui, "index.js"), "export const Button = 1;\n");
      await fs.mkdir(path.join(root, "node_modules", "@fixture"), { recursive: true });
      await fs.symlink(ui, path.join(root, "node_modules", "@fixture", "ui"), "junction");
      const page = path.join(root, "src", "page.tsx");
      await write(page, "export default () => null;\n");
      const cacheFile = path.join(root, ".farm", "cache", "client-only-scan.json");
      vi.resetModules();
      const scanner = await import("../islands-react-server-exports");
      scanner.useFarmClientOnlyScanCacheFile(cacheFile, false, root);
      expect(scanner.isFarmPackageClientExport(page, "@fixture/ui", "Button")).toBe(false);
      scanner.persistFarmClientOnlyScanCacheSync();
      const saved = nodeFs.existsSync(cacheFile)
        ? (JSON.parse(await fs.readFile(cacheFile, "utf8")) as { exports?: object })
        : {};
      expect(Object.keys(saved.exports ?? {})).toEqual([]);
    } finally {
      vi.resetModules();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("client-only scan disk cache across installs", () => {
  it("drops persisted verdicts when a reinstall relinks a package's dependency", async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "farm-client-only-relink-")),
    );
    const write = async (file: string, text: string) => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text, "utf8");
    };
    const freshScanner = async () => {
      vi.resetModules();
      return await import("../islands-react-server-exports");
    };
    try {
      // pnpm layout: node_modules/pkg -> .pnpm/pkg@1.0.0, whose `dep` links to dep@1.0.0.
      const store = path.join(root, "node_modules", ".pnpm");
      const pkgDir = path.join(store, "pkg@1.0.0", "node_modules", "pkg");
      await write(path.join(pkgDir, "package.json"), '{"name":"pkg","main":"index.js"}');
      await write(path.join(pkgDir, "index.js"), 'import { b } from "dep";\nexport const a = b;\n');
      const dep1 = path.join(store, "dep@1.0.0", "node_modules", "dep");
      await write(path.join(dep1, "package.json"), '{"name":"dep","main":"index.js"}');
      await write(path.join(dep1, "index.js"), "export const b = 1;\n");
      const dep2 = path.join(store, "dep@2.0.0", "node_modules", "dep");
      await write(path.join(dep2, "package.json"), '{"name":"dep","main":"index.js"}');
      await write(path.join(dep2, "index.js"), 'import "client-only";\nexport const b = 2;\n');
      const clientOnly = path.join(store, "dep@2.0.0", "node_modules", "client-only");
      await write(
        path.join(clientOnly, "package.json"),
        '{"name":"client-only","main":"index.js"}',
      );
      await write(path.join(clientOnly, "index.js"), "\n");
      await fs.symlink(pkgDir, path.join(root, "node_modules", "pkg"), "junction");
      const depLink = path.join(store, "pkg@1.0.0", "node_modules", "dep");
      await fs.symlink(dep1, depLink, "junction");
      await write(path.join(root, "pnpm-lock.yaml"), "dep: 1.0.0\n");
      await write(path.join(root, "node_modules", ".modules.yaml"), "dep: 1.0.0\n");
      const page = path.join(root, "src", "page.tsx");
      const code = 'import { a } from "pkg";\nexport default function Page() { return a; }\n';
      await write(page, code);
      const cacheFile = path.join(root, ".farm", "cache", "client-only-scan.json");

      let scanner = await freshScanner();
      scanner.useFarmClientOnlyScanCacheFile(cacheFile, false, root);
      expect(scanner.findFarmClientOnlyImport(code, page)).toBeNull();
      scanner.persistFarmClientOnlyScanCacheSync();

      // `pnpm up dep`: the lockfile changes and pkg's `dep` now links to dep@2.0.0.
      await fs.unlink(depLink);
      await fs.symlink(dep2, depLink, "junction");
      await write(path.join(root, "pnpm-lock.yaml"), "dep: 2.0.0\n");
      await write(path.join(root, "node_modules", ".modules.yaml"), "dep: 2.0.0\n");

      scanner = await freshScanner();
      scanner.useFarmClientOnlyScanCacheFile(cacheFile, false, root);
      expect(scanner.findFarmClientOnlyImport(code, page)).toMatchObject({ specifier: "pkg" });
    } finally {
      vi.resetModules();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("source snapshot helpers and isolated boundary subtree memoization", () => {
  it("validates isNormalizedPosixPath across edge cases and honors shouldCache in memoizeInFarmSourceSnapshot", async () => {
    const { isNormalizedPosixPath, memoizeInFarmSourceSnapshot, withFarmSourceSnapshot } =
      await import("../utils/source-snapshot");

    for (const valid of ["/", "/a", "/a/b/c.tsx", "/a/.env", "/a/..foo", "/a/..."]) {
      expect(isNormalizedPosixPath(valid), valid).toBe(true);
    }
    for (const invalid of [
      "",
      "a/b",
      "/a/",
      "//",
      "//a",
      "/a//b",
      "/.",
      "/a/.",
      "/./a",
      "/a/./b",
      "/..",
      "/a/..",
      "/../a",
      "/a/../b",
    ]) {
      expect(isNormalizedPosixPath(invalid), invalid).toBe(false);
    }

    let calls = 0;
    withFarmSourceSnapshot(() => {
      const first = memoizeInFarmSourceSnapshot(
        "test-conditional",
        "k",
        () => ({ count: ++calls, ok: false }),
        undefined,
        (value) => value.ok,
      );
      const second = memoizeInFarmSourceSnapshot(
        "test-conditional",
        "k",
        () => ({ count: ++calls, ok: true }),
        undefined,
        (value) => value.ok,
      );
      const third = memoizeInFarmSourceSnapshot(
        "test-conditional",
        "k",
        () => ({ count: ++calls, ok: true }),
        undefined,
        (value) => value.ok,
      );
      expect(first.count).toBe(1);
      expect(second.count).toBe(2);
      expect(third.count).toBe(2);
    });
  });

  it("does not leak partial cyclic subtree results across entry points inside withFarmSourceSnapshot", async () => {
    const { getClientModuleHydrationPlan, traceFarmSourceReadGroups, withFarmSourceSnapshot } =
      await import("../utils/client-component");
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-isolated-cycle-"));
    try {
      const srcDir = path.join(tmpRoot, "src");
      await fs.mkdir(path.join(srcDir, "components"), { recursive: true });
      await fs.mkdir(path.join(srcDir, "app", "a"), { recursive: true });
      await fs.mkdir(path.join(srcDir, "app", "b"), { recursive: true });

      const counterFile = path.join(srcDir, "components", "counter.tsx");
      const modA = path.join(srcDir, "components", "a.tsx");
      const modB = path.join(srcDir, "components", "b.tsx");
      const pageA = path.join(srcDir, "app", "a", "page.tsx");
      const pageB = path.join(srcDir, "app", "b", "page.tsx");

      await fs.writeFile(
        counterFile,
        '"use client";\nexport function Counter() { return <button>1</button>; }\n',
        "utf8",
      );
      await fs.writeFile(
        modA,
        'import { Counter } from "./counter";\nimport { HelperB } from "./b";\nexport function CompA() { return <div><Counter /><HelperB /></div>; }\n',
        "utf8",
      );
      await fs.writeFile(
        modB,
        'import { CompA } from "./a";\nexport function HelperB() { return <span>ok</span>; }\nexport function CompB() { return <CompA />; }\n',
        "utf8",
      );
      await fs.writeFile(
        pageA,
        'import { CompA } from "../../components/a";\nexport default function PageA() { return <CompA />; }\n',
        "utf8",
      );
      await fs.writeFile(
        pageB,
        'import { CompB } from "../../components/b";\nexport default function PageB() { return <CompB />; }\n',
        "utf8",
      );

      withFarmSourceSnapshot(() => {
        const planA = traceFarmSourceReadGroups(() =>
          getClientModuleHydrationPlan(pageA, tmpRoot, "isolated", {
            serverOwners: true,
          }),
        );
        const planB = traceFarmSourceReadGroups(() =>
          getClientModuleHydrationPlan(pageB, tmpRoot, "isolated", {
            serverOwners: true,
          }),
        );
        expect(planA.result.isolatedBoundaries.map((b) => b.modulePath)).toEqual([counterFile]);
        expect(planB.result.isolatedBoundaries.map((b) => b.modulePath)).toEqual([counterFile]);
      });
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
