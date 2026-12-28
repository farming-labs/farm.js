import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { UserConfig, ViteDevServer } from "vite";
import { describe, expect, it, vi } from "vitest";
import { warmUpRscDevEntries } from "./dev-warmup.js";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

describe("the RSC dev server's entries", () => {
  function createServer(transform: (url: string) => Promise<unknown> = async () => null) {
    const compiled: string[] = [];
    const environment = (name: string) => ({
      runner: { import: vi.fn() },
      warmupRequest: vi.fn(),
      moduleGraph: {
        getModuleByUrl: vi.fn(async (): Promise<object | undefined> => undefined),
      },
      transformRequest: vi.fn(async (url: string) => {
        compiled.push(`${name}:${url}`);
        return transform(url);
      }),
    });
    const httpServer = new EventEmitter();
    const environments = { rsc: environment("rsc"), ssr: environment("ssr") };
    const server = { httpServer, environments } as unknown as ViteDevServer;
    return { server, httpServer, environments, compiled };
  }
  const entries = { rsc: async () => "/entry.rsc.tsx", ssr: async () => "/entry.ssr.tsx" };

  it("are compiled once the server listens, and not run", async () => {
    const { server, httpServer, environments, compiled } = createServer();
    warmUpRscDevEntries(server, entries);
    expect(compiled).toEqual([]);

    httpServer.emit("listening");
    await vi.waitFor(() => expect(compiled).toEqual(["rsc:/entry.rsc.tsx", "ssr:/entry.ssr.tsx"]));
    expect(environments.rsc.runner.import).not.toHaveBeenCalled();
    expect(environments.ssr.runner.import).not.toHaveBeenCalled();
  });

  it("leave a module that does not compile to the request that imports it", async () => {
    const { server, httpServer, environments, compiled } = createServer(async (url) => {
      throw new Error(`cannot compile ${url}`);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    warmUpRscDevEntries(server, { ...entries, ssr: async () => Promise.reject(new Error("gone")) });
    httpServer.emit("listening");
    await vi.waitFor(() => expect(compiled).toEqual(["rsc:/entry.rsc.tsx"]));
    // Vite calls this for each import of a module it compiles.
    await expect(environments.ssr.warmupRequest("/page.tsx")).resolves.toBeUndefined();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("leave a changed module to the module runner", async () => {
    const { server, environments, compiled } = createServer();
    warmUpRscDevEntries(server, entries);
    const { rsc } = environments;
    rsc.moduleGraph.getModuleByUrl.mockResolvedValue({ lastInvalidationTimestamp: 0 });
    await rsc.warmupRequest("/page.tsx");
    rsc.moduleGraph.getModuleByUrl.mockResolvedValue({ lastInvalidationTimestamp: 1 });
    await rsc.warmupRequest("/changed.tsx");
    expect(compiled).toEqual(["rsc:/page.tsx"]);
  });
});

describe("compiling a server module's imports ahead of their use", () => {
  async function preTransformRequests(command: "serve" | "build", userConfig: UserConfig = {}) {
    const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-dev-warmup-"));
    try {
      linkRscFixtureDependencies(root);
      const configure = farmRsc().find((plugin) => plugin.name === "@farm.js/plugin/rsc:config")!
        .config as (config: object, env: object) => Promise<UserConfig>;
      const { environments } = await configure(
        { root, experimental: { serverComponents: true }, ...userConfig },
        { command, mode: command === "serve" ? "development" : "production" },
      );
      return ["rsc", "ssr"].map((name) => environments?.[name]?.dev?.preTransformRequests);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("is on in development, unless the app turns it off", async () => {
    expect(await preTransformRequests("serve")).toEqual([true, true]);
    expect(
      await preTransformRequests("serve", { server: { preTransformRequests: false } }),
    ).toEqual([false, false]);
    expect(
      await preTransformRequests("serve", {
        environments: { rsc: { dev: { preTransformRequests: false } } },
      }),
    ).toEqual([false, true]);
    expect(await preTransformRequests("build")).toEqual([undefined, undefined]);
  });
});
