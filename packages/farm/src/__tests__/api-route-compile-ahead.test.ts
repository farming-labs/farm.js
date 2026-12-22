// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ViteDevServer } from "vite";
import { APIRouteManager } from "../api/route-manager";

let appDir: string;
const names = Array.from({ length: 12 }, (_, index) => `r${String(index).padStart(2, "0")}`);

beforeEach(async () => {
  appDir = await mkdtemp(path.join(tmpdir(), "farm-api-ahead-"));
  for (const name of names) {
    await mkdir(path.join(appDir, "api", name), { recursive: true });
    await writeFile(path.join(appDir, "api", name, "route.ts"), "export {};");
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(appDir, { recursive: true, force: true });
});

function createServer(broken?: string) {
  const events: string[] = [];
  const name = (id: string) => path.basename(path.dirname(id));
  let running = 0;
  const server = {
    config: {},
    environments: {
      client: { pluginContainer: { buildStart: async () => void events.push("plugins") } },
      ssr: {
        async transformRequest(id: string) {
          events.push(`compile ${name(id)}`);
          if (name(id) === broken) throw new Error(`cannot compile ${broken}`);
          return null;
        },
        runner: {
          async import(id: string) {
            expect(++running).toBe(1);
            events.push(`run ${name(id)}`);
            await new Promise((resolve) => setImmediate(resolve));
            running--;
            if (name(id) === broken) throw new Error(`cannot compile ${broken}`);
            return { GET: () => new Response(name(id)) };
          },
        },
      },
    },
  };
  return { server: server as unknown as ViteDevServer, events };
}

it("compiles the next API routes while each one runs, in order", async () => {
  const { server, events } = createServer();
  const manager = new APIRouteManager(appDir, server);
  await manager.discoverRoutes();

  // Plugins start with the first load, so nothing is compiled ahead of it.
  expect(events.slice(0, 2)).toEqual(["plugins", "run r00"]);
  expect(events.filter((event) => event.startsWith("run"))).toEqual(
    names.map((name) => `run ${name}`),
  );
  for (const name of names.slice(1)) {
    const compiled = events.indexOf(`compile ${name}`);
    expect(compiled).toBeGreaterThan(-1);
    expect(compiled).toBeLessThan(events.indexOf(`run ${name}`));
  }
  expect(events).toHaveLength(1 + names.length + (names.length - 1));
  expect([...manager.getRoutes().keys()]).toEqual(names.map((name) => `/api/${name}`));
});

it("reports a route that does not compile once, when it is loaded", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const manager = new APIRouteManager(appDir, createServer("r05").server);
  await manager.discoverRoutes();
  expect(
    error.mock.calls
      .flat()
      .join(" ")
      .match(/cannot compile r05/g),
  ).toHaveLength(1);
  expect(manager.getRoutes().has("/api/r05")).toBe(false);
  expect(manager.getRoutes().size).toBe(names.length - 1);

  const strict = new APIRouteManager(appDir, createServer("r05").server, {
    throwOnLoadError: true,
  });
  await expect(strict.discoverRoutes()).rejects.toThrow("cannot compile r05");
});
