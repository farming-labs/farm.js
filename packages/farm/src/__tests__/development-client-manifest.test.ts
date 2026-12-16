// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HmrContext, ViteDevServer } from "vite";
import { type FarmClientRouteManifest, RouteManager } from "../routing/route-manager";
import {
  createFarmDevClientManifest,
  type FarmDevClientManifest,
  FARM_DEV_CLIENT_MANIFEST_MODULE,
  generateFarmDevClientManifestModule,
} from "../server/dev-client-manifest";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();
const servers = new Set<ViteDevServer>();

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...servers].map((server) => server.close()));
  servers.clear();
  await Promise.all(
    [...temporaryRoots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  temporaryRoots.clear();
});

async function writeModule(root: string, relativePath: string, source: string): Promise<string> {
  const filePath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, source);
  return filePath;
}

const plan = { version: 1, output: "html", navigation: "html-fragment", hydration: "none" };

function route(pattern: string, extra: Record<string, unknown> = {}) {
  return {
    pattern,
    modulePath: `/src/app${pattern === "/" ? "" : pattern}/page.tsx`,
    shouldHydrate: false,
    isClientComponent: false,
    islandStrategy: null,
    renderPlan: plan,
    segments: pattern
      .split("/")
      .filter(Boolean)
      .map((segment) => ({ segment, isDynamic: false })),
    ...extra,
  } as unknown as FarmClientRouteManifest["routes"][number];
}

function layout(pattern: string) {
  return {
    pattern,
    modulePath: `/src/app${pattern === "/" ? "" : pattern}/layout.tsx`,
    shouldHydrate: false,
    isClientComponent: false,
    islandStrategy: null,
  } as FarmClientRouteManifest["layouts"][number];
}

async function importManifest(code: string): Promise<FarmDevClientManifest> {
  const { getManifest, manifest } = await import(
    /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
  );
  expect(getManifest()).toBe(manifest);
  return manifest;
}

describe("development client manifest", () => {
  it.each([0, 1, 63, 64, 100])("round-trips %i routes in matching order", async (count) => {
    const literal = { segment: "docs", isDynamic: false, isCatchAll: false, isOptional: false };
    const routes = [
      route("/"),
      route("/docs/new", {
        directory: "/(marketing)/docs/new",
        segments: [literal, { ...literal, segment: "new" }],
        search: { preserve: ["q"], stripDefaults: false, temporary: ["draft"] },
      }),
      route("/docs/:slug", {
        segments: [literal, { segment: "slug", isDynamic: true, isOptional: true }],
        isClientComponent: true,
        shouldHydrate: true,
        islandStrategy: "interaction",
        renderPlan: {
          ...plan,
          hydration: "route-island",
          islandStrategy: "interaction",
          cache: { mode: "revalidate", revalidate: 60 },
        },
      }),
      route("/docs/:rest*", {
        segments: [literal, { segment: "rest", isDynamic: true, isCatchAll: true }],
      }),
      route("/__proto__"),
      route('/quoted-"\\雪'),
      ...Array.from({ length: count }, (_, index) => route(`/notes/${index}`)),
    ].slice(0, count);
    const input: FarmClientRouteManifest = {
      routes,
      layouts: [{ ...layout("/(marketing)"), serverTree: true }],
      slots: [
        {
          name: "modal",
          ownerPattern: "/(marketing)",
          pattern: "/(marketing)/@modal",
          modulePath: "/src/app/(marketing)/@modal/page.tsx",
          containerId: "farm-slot-modal",
          interception: true,
          fallback: false,
          shouldHydrate: false,
          isClientComponent: false,
          segments: [],
        },
      ],
    };
    const options = { sharedAssets: [{ tag: "link", attrs: { href: "/app.css" } }] };
    const expected = createFarmDevClientManifest(input, options);
    const code = generateFarmDevClientManifestModule(input, options);
    const actual = await importManifest(code);
    // JSON leaves out undefined properties. Compare the exact wire shape, including key order.
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    if (count > 1) {
      expect(actual.routes["/"]!.assets).not.toBe(actual.routes["/docs/new"]!.assets);
      expect(actual.routes["/"]!.renderPlan).not.toBe(actual.routes["/docs/new"]!.renderPlan);
    }
  });

  it("keeps the entries a page boots with, and every route Link reads search options from", () => {
    const routes = Array.from({ length: 1000 }, (_, index) => route(`/docs/page-${index}`));
    routes.push(route("/search", { search: { preserve: ["locale"] } }));
    const manifest: FarmClientRouteManifest = {
      routes,
      layouts: [layout("/"), layout("/docs"), layout("/(marketing)"), layout("/blog")],
      slots: [
        {
          name: "modal",
          ownerPattern: "/docs",
          pattern: "/docs/@modal",
          modulePath: "/src/app/docs/@modal/page.tsx",
          containerId: "farm-slot-modal",
          interception: false,
          fallback: false,
          shouldHydrate: false,
          isClientComponent: false,
          segments: [],
        },
        {
          name: "aside",
          ownerPattern: "/blog",
          pattern: "/blog/@aside",
          modulePath: "/src/app/blog/@aside/page.tsx",
          containerId: "farm-slot-aside",
          interception: false,
          fallback: false,
          shouldHydrate: false,
          isClientComponent: false,
          segments: [],
        },
      ],
    };

    const full = createFarmDevClientManifest(manifest, { sharedAssets: [] });
    expect(Object.keys(full.routes)).toHaveLength(1001);
    expect(full.module).toBeUndefined();
    // A grouped layout matches its URL and stays inside its group, as production's does.
    expect(full.layouts["/(marketing)"]).toMatchObject({
      urlPattern: "/",
      groupScope: "/(marketing)",
    });

    const boot = createFarmDevClientManifest(manifest, {
      sharedAssets: [],
      boot: { routePattern: "/docs/page-500", layoutPatterns: ["/", "/docs"] },
    });
    expect(boot.module).toBe(FARM_DEV_CLIENT_MANIFEST_MODULE);
    expect(Object.keys(boot.routes)).toEqual(["/docs/page-500", "/search"]);
    expect(boot.routes["/docs/page-500"]).toEqual(full.routes["/docs/page-500"]);
    expect(Object.keys(boot.layouts)).toEqual(["/", "/docs"]);
    expect(boot.slots.map((slot) => slot.name)).toEqual(["modal"]);
    expect(JSON.stringify(boot).length).toBeLessThan(JSON.stringify(full).length / 100);
  });

  it("inlines only the current route in dev HTML and serves every route from the module", async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-client-manifest-")),
    );
    temporaryRoots.add(root);
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    await fs.symlink(
      await fs.realpath(packageRoot),
      path.join(root, "node_modules", "@farm.js", "core"),
      "junction",
    );
    for (const pkg of ["react", "react-dom"]) {
      await fs.symlink(
        await fs.realpath(path.join(packageRoot, "node_modules", pkg)),
        path.join(root, "node_modules", pkg),
        "junction",
      );
    }
    await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
    await writeModule(
      root,
      "src/app/layout.tsx",
      `export default function Layout({ children }) { return <main>{children}</main>; }`,
    );
    await writeModule(
      root,
      "src/app/docs/layout.tsx",
      `export default function DocsLayout({ children }) { return <section>{children}</section>; }`,
    );
    // Adding and removing a page crosses the compact module threshold in both directions.
    const pageCount = 63;
    for (let index = 0; index < pageCount; index++) {
      await writeModule(
        root,
        `src/app/docs/page-${index}/page.tsx`,
        `export default function Page() { return <h1>Doc ${index}</h1>; }`,
      );
    }

    const server = await createServer({
      root,
      images: { provider: "none" },
      vite: { optimizeDeps: { noDiscovery: true, include: [] } },
    } as never);
    servers.add(server);
    await server.listen(await getAvailablePort());
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    const origin = `http://localhost:${address.port}`;

    const html = await (await fetch(`${origin}/docs/page-7`)).text();
    expect(html).toContain("Doc 7");
    const inlined = JSON.parse(html.match(/window\.__FARM_MANIFEST__ = (.*);\n/)![1]!);
    // Before: every route's entry, so each document grew with the app.
    expect(Object.keys(inlined.routes)).toEqual(["/docs/page-7"]);
    expect(Object.keys(inlined.layouts).sort()).toEqual(["/", "/docs"]);
    expect(inlined.module).toBe("/@farm/manifest");

    const readModule = async () => {
      const response = await fetch(`${origin}${inlined.module}`);
      expect(response.status).toBe(200);
      const code = await response.text();
      // Without a source map, which would repeat the manifest several times over.
      expect(code).not.toContain("sourceMappingURL");
      const { routes } = await importManifest(code);
      return { routes, bytes: Buffer.byteLength(code) };
    };
    const full = await readModule();
    expect(Object.keys(full.routes)).toHaveLength(pageCount);
    expect(full.routes["/docs/page-7"]).toEqual(inlined.routes["/docs/page-7"]);

    // A page added while the server runs: the route refresh reloads open pages, whose client
    // reads the new route from the module.
    const send = vi.spyOn(server.ws, "send");
    const discovering = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const discover = RouteManager.prototype.discoverRoutes;
    vi.spyOn(RouteManager.prototype, "discoverRoutes").mockImplementationOnce(
      async function (this: RouteManager) {
        discovering.resolve();
        await resume.promise;
        return discover.call(this);
      },
    );
    const addedFile = await writeModule(
      root,
      "src/app/docs/added/page.tsx",
      `export default function Page() { return <h1>Added</h1>; }`,
    );
    try {
      await discovering.promise;
      // A save can deliver a change for the same file while its add is still being discovered.
      const hotUpdate = server.config.plugins.find(
        (plugin) => plugin.name === "farm",
      )?.handleHotUpdate;
      if (typeof hotUpdate !== "function") throw new Error("Missing Farm HMR handler");
      await hotUpdate({
        server,
        file: addedFile,
        modules: [],
        timestamp: Date.now(),
        read: () => fs.readFile(addedFile, "utf8"),
      } as HmrContext);
      expect(send).not.toHaveBeenCalledWith({ type: "full-reload", path: "*" });
    } finally {
      resume.resolve();
    }
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "full-reload", path: "*" }), {
      timeout: 20_000,
      interval: 50,
    });
    const added = await readModule();
    expect(Object.keys(added.routes)).toContain("/docs/added");
    expect(Object.keys(added.routes)).toHaveLength(pageCount + 1);
    expect(added.routes["/docs/page-7"]).toEqual(inlined.routes["/docs/page-7"]);
    expect(added.bytes).toBeLessThan(full.bytes);
    const addedHtml = await (await fetch(`${origin}/docs/added`)).text();
    expect(addedHtml).toContain("Added");
    expect(
      Object.keys(JSON.parse(addedHtml.match(/window\.__FARM_MANIFEST__ = (.*);\n/)![1]!).routes),
    ).toEqual(["/docs/added"]);
    send.mockClear();
    await fs.unlink(addedFile);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "full-reload", path: "*" }), {
      timeout: 20_000,
    });
    const removed = await readModule();
    expect(Object.keys(removed.routes)).not.toContain("/docs/added");
    expect(removed).toEqual(full);
  }, 60_000);
});
