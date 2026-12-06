// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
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
});
