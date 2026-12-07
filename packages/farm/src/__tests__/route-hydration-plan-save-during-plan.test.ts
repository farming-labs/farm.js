// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function createApp(files: Record<string, string>): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-plan-cache-stale-")));
  roots.push(root);
  write(path.join(root, "package.json"), '{"name":"app","type":"module"}');
  for (const [file, text] of Object.entries(files)) write(path.join(root, file), text);
  // Files saved a minute ago, so the first plan is kept on disk.
  const past = new Date(Date.now() - 60_000);
  const age = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) age(target);
      fs.utimesSync(target, past, past);
    }
  };
  age(root);
  return root;
}

const cacheFile = (root: string) => path.join(root, ".farm", "cache", "route-hydration-plans.json");

/** Plans the app as a new `farm dev` or `farm build` process would, with or without the cache. */
async function plan(root: string, useCache: boolean) {
  vi.resetModules();
  const { RouteManager } = await import("../routing/route-manager");
  const manager = new RouteManager({
    root,
    srcDir: "src",
    outDir: "dist",
    basePath: "/",
    renderer: { name: "react" },
    experimental: { serverComponents: false, isolatedClientHydration: "enabled" },
    mdx: { markdownRoutes: true },
    vite: {},
  } as never);
  if (useCache) manager.useHydrationPlanCacheFile(cacheFile(root));
  await manager.discoverRoutes();
  return manager
    .generateClientManifest(root)
    .routes.map((route) => ({
      pattern: route.pattern,
      shouldHydrate: route.shouldHydrate,
      islands: route.isolatedBoundaries?.length ?? 0,
    }))
    .sort((a, b) => a.pattern.localeCompare(b.pattern));
}

function persistedPlans(root: string): number {
  try {
    return Object.keys(JSON.parse(fs.readFileSync(cacheFile(root), "utf8")).entries ?? {}).length;
  } catch {
    return 0;
  }
}

const clientWidget = "'use client';\nexport function Widget() { return <button>x</button>; }\n";

describe("route hydration plans kept between runs", () => {
  it("keeps a plan whose files were not saved while it was planned", async () => {
    const root = createApp({
      "src/app/page.tsx":
        'import { Widget } from "../components/widget";\nexport default function Page() { return <Widget />; }\n',
      "src/components/widget.tsx": clientWidget,
    });
    const fresh = await plan(root, true);
    expect(persistedPlans(root)).toBeGreaterThan(0);
    expect(await plan(root, true)).toEqual(fresh);
  });

  it("does not keep a plan whose file was saved while it was planned", async () => {
    const widget = "src/components/widget.tsx";
    const root = createApp({
      "src/app/page.tsx":
        'import { Widget } from "../components/widget";\nexport default function Page() { return <Widget />; }\n',
      [widget]: "export function Widget() { return <b>x</b>; }\n",
    });
    const widgetFile = path.join(root, widget);
    // The editor saves widget.tsx right after the planner read it.
    const readFileSync = fs.readFileSync;
    let saved = false;
    vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest) => {
      const result = (readFileSync as (...args: unknown[]) => unknown)(file, ...rest);
      if (!saved && String(file) === widgetFile) {
        saved = true;
        fs.writeFileSync(widgetFile, clientWidget);
      }
      return result;
    }) as typeof fs.readFileSync);
    await plan(root, true);
    vi.restoreAllMocks();
    expect(saved).toBe(true);

    const fresh = await plan(root, false);
    expect(fresh).toContainEqual({ pattern: "/", shouldHydrate: false, islands: 1 });
    expect(await plan(root, true)).toEqual(fresh);
  });
});
