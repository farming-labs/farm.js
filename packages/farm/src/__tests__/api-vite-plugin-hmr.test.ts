// @vitest-environment node

import { mkdir, mkdtemp, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { farmApiPlugin } from "../api/vite-plugin";

const tempDirs = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...tempDirs].map(async (dir) => {
      await rm(dir, { recursive: true, force: true });
      tempDirs.delete(dir);
    }),
  );
});

async function createHMRHarness(options: { withRootPost?: boolean } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "farm-api-hmr-"));
  tempDirs.add(root);
  const routeDir = path.join(root, "src", "api", "users");
  const routeFile = path.join(routeDir, "route.ts");
  const rootRoutesFile = path.join(root, "src", "routes.ts");
  await mkdir(routeDir, { recursive: true });
  await writeFile(routeFile, "export {};\n");
  if (options.withRootPost) await writeFile(rootRoutesFile, "export {};\n");

  let routeModule: Record<string, unknown> = {
    GET: async () => new Response("users"),
  };
  const rootPostEndpoint = {
    __path: "/api/users",
    __method: "POST",
    handler: async () => new Response("root-post"),
  };
  const ssrLoadModule = vi.fn(async (filePath: string) =>
    filePath === routeFile ? routeModule : { users: rootPostEndpoint },
  );
  const plugin = farmApiPlugin() as any;
  const server: any = {
    config: { root },
    environments: { ssr: { runner: { import: ssrLoadModule } } },
    moduleGraph: { invalidateModule: vi.fn() },
    middlewares: { use() {} },
    watcher: { on() {} },
  };

  await plugin.configureServer(server);
  await server.__farmApi__.waitForDiscovery();

  return {
    plugin,
    rootPostEndpoint,
    routeFile,
    server,
    ssrLoadModule,
    failNextLoad(error: Error) {
      ssrLoadModule.mockRejectedValueOnce(error);
    },
    setRouteModule(next: Record<string, unknown>) {
      routeModule = next;
    },
  };
}

describe("standalone API route HMR", () => {
  it("removes a cached route after its last method export is deleted", async () => {
    const harness = await createHMRHarness();
    expect(harness.server.__farmApi__.getRoutes().has("/api/users")).toBe(true);
    harness.setRouteModule({});

    await harness.plugin.handleHotUpdate({
      file: harness.routeFile,
      modules: [],
      server: harness.server,
    });

    expect(harness.server.__farmApi__.getRoutes().has("/api/users")).toBe(false);
    expect(harness.server.__farmApi__.getHandler()).toBeNull();
  });

  it("removes a cached route when its file disappears", async () => {
    const harness = await createHMRHarness();
    await unlink(harness.routeFile);

    await harness.plugin.handleHotUpdate({
      file: harness.routeFile,
      modules: [],
      server: harness.server,
    });

    expect(harness.server.__farmApi__.getRoutes().has("/api/users")).toBe(false);
    expect(harness.server.__farmApi__.getHandler()).toBeNull();
    expect(harness.ssrLoadModule).toHaveBeenCalledTimes(1);
  });

  it("keeps the last-good route when the updated module fails to load", async () => {
    const harness = await createHMRHarness();
    harness.failNextLoad(new Error("syntax error"));

    await harness.plugin.handleHotUpdate({
      file: harness.routeFile,
      modules: [],
      server: harness.server,
    });

    expect(harness.server.__farmApi__.getRoutes().has("/api/users")).toBe(true);
    expect(harness.server.__farmApi__.getHandler()).not.toBeNull();
  });

  it("preserves handlers from another source when the last file export is deleted", async () => {
    const harness = await createHMRHarness({ withRootPost: true });
    harness.setRouteModule({});

    await harness.plugin.handleHotUpdate({
      file: harness.routeFile,
      modules: [],
      server: harness.server,
    });

    const route = harness.server.__farmApi__.getRoutes().get("/api/users");
    expect(route?.methods).toEqual(["POST"]);
    expect(route?.endpoints.POST).toBe(harness.rootPostEndpoint);
    expect(harness.server.__farmApi__.getHandler()).not.toBeNull();
  });

  it("preserves handlers from another source when the route file disappears", async () => {
    const harness = await createHMRHarness({ withRootPost: true });
    await unlink(harness.routeFile);

    await harness.plugin.handleHotUpdate({
      file: harness.routeFile,
      modules: [],
      server: harness.server,
    });

    const route = harness.server.__farmApi__.getRoutes().get("/api/users");
    expect(route?.methods).toEqual(["POST"]);
    expect(route?.endpoints.POST).toBe(harness.rootPostEndpoint);
    expect(harness.server.__farmApi__.getHandler()).not.toBeNull();
  });
});

describe("API route files created or deleted in a running Vite dev server", () => {
  it("serves a created route file and stops serving a deleted one", async () => {
    const { createServer } = await import("vite");
    const { getAvailablePort } = await import("./dev-server-port");
    // Vite resolves the root; a watcher reports paths under it.
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "farm-api-watch-")));
    tempDirs.add(root);
    await mkdir(path.join(root, "src", "api"), { recursive: true });
    const port = await getAvailablePort();
    // Vite runs `handleHotUpdate` for an edit only; the test reports each file event itself.
    const server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      appType: "custom",
      server: { port, strictPort: true, watch: null, hmr: false },
      plugins: [farmApiPlugin()],
    });
    try {
      await server.listen();
      await (server as any).__farmApi__.waitForDiscovery();
      const request = async (pathname: string) => {
        const response = await fetch(`http://localhost:${port}${pathname}`);
        return `${response.status} ${await response.text()}`;
      };
      const routeDir = path.join(root, "src", "api", "created");
      const routeFile = path.join(routeDir, "route.js");
      const rootRoutesFile = path.join(root, "src", "routes.js");
      expect(await request("/api/created")).toMatch(/^404/);

      await mkdir(routeDir);
      await writeFile(routeFile, `export const GET = () => new Response("one");\n`);
      server.watcher.emit("add", routeFile);
      await vi.waitFor(async () => expect(await request("/api/created")).toBe("200 one"));

      await unlink(routeFile);
      server.watcher.emit("unlink", routeFile);
      await vi.waitFor(async () => expect(await request("/api/created")).toMatch(/^404/));

      await writeFile(routeFile, `export const GET = () => new Response("two");\n`);
      server.watcher.emit("add", routeFile);
      await vi.waitFor(async () => expect(await request("/api/created")).toBe("200 two"));

      const routes = () => (server as any).__farmApi__.getRoutes() as Map<string, unknown>;
      await writeFile(
        rootRoutesFile,
        `export const root = { __path: "/api/root", __method: "GET", handler: () => new Response("root") };\n`,
      );
      server.watcher.emit("add", rootRoutesFile);
      await vi.waitFor(() => expect(routes().has("/api/root")).toBe(true));

      await unlink(rootRoutesFile);
      server.watcher.emit("unlink", rootRoutesFile);
      await vi.waitFor(() => expect(routes().has("/api/root")).toBe(false));
      expect(routes().has("/api/created")).toBe(true);
    } finally {
      await server.close();
    }
  }, 60_000);
});
