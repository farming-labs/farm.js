// @vitest-environment node

import { tracingChannel } from "node:diagnostics_channel";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLogger, createServer, type Plugin, type UserConfig, type ViteDevServer } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFarmProjectModuleSsrEnvironment } from "../build/project-module-runner";

const servers: ViteDevServer[] = [];
const roots: string[] = [];

beforeEach(() => {
  // Vite can still bind port 24678 with HMR disabled. Catch the attempt even when the port is free.
  const listen = tracingChannel("net.server.listen").asyncStart;
  const onListen = vi.fn().mockName("net.Server.listen");
  listen.subscribe(onListen);
  return () => {
    listen.unsubscribe(onListen);
    expect(onListen).not.toHaveBeenCalled();
  };
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((server) => server.close()));
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/** A server whose `virtual:slow` module loads only when `release` is called. */
async function slowModuleServer(useFarmEnvironment: boolean) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-project-runner-"));
  roots.push(root);
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slow: Plugin = {
    name: "slow-module",
    resolveId: (id) => (id === "virtual:slow" ? "\0virtual:slow" : undefined),
    async load(id) {
      if (id !== "\0virtual:slow") return;
      await released;
      return "export const value = 42;";
    },
  };
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    plugins: [slow],
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    ...(useFarmEnvironment
      ? { environments: { ssr: await createFarmProjectModuleSsrEnvironment() } }
      : {}),
  });
  servers.push(server);
  const runner = (server.environments.ssr as { runner: { import(id: string): Promise<any> } })
    .runner;
  return { runner, release };
}

describe("build project module runner", () => {
  it("waits for a module the busy build has not answered within 60 s", async () => {
    const { runner, release } = await slowModuleServer(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const loaded = runner.import("virtual:slow");
    await vi.advanceTimersByTimeAsync(61_000);
    release();
    await expect(loaded).resolves.toMatchObject({ value: 42 });
  });

  it("maps stack traces through the runner instead of Node's process-wide source maps", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-project-runner-"));
    roots.push(root);
    // TypeScript types and blank lines shift the compiled code, so only a mapped stack names line 9.
    fs.writeFileSync(
      path.join(root, "stack.ts"),
      `interface Probe {
  label: string;
}

type Probes = Probe[];

export function stack(): string | undefined {
  const probes: Probes = [{ label: "stack" }];
  return new Error(probes[0]!.label).stack;
}
`,
    );
    const server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      appType: "custom",
      server: { middlewareMode: true, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
      environments: { ssr: await createFarmProjectModuleSsrEnvironment() },
    });
    servers.push(server);
    const runner = (
      server.environments.ssr as {
        runner: { import(id: string): Promise<any>; options: { sourcemapInterceptor: unknown } };
      }
    ).runner;

    const { stack } = await runner.import("/stack.ts");

    expect(stack()).toMatch(/stack\.ts:9:\d+/);
    // Vite's default server module runner uses "node".
    expect(runner.options.sourcemapInterceptor).toBe("prepareStackTrace");
  });

  /** A page whose first import finishes loading only once Vite has started on its second. */
  async function pageServer(second: string, config: UserConfig = {}) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-project-runner-")));
    roots.push(root);
    fs.writeFileSync(
      path.join(root, "page.js"),
      'import { a } from "./first.js"; import { b } from "./second.js"; export default a + b;',
    );
    fs.writeFileSync(path.join(root, "first.js"), "export const a = 1;");
    fs.writeFileSync(path.join(root, "second.js"), second);
    const loads: string[] = [];
    let started!: () => void;
    const secondStarted = new Promise<void>((resolve) => (started = resolve));
    let together = false;
    const errors: string[] = [];
    const customLogger = createLogger("silent");
    customLogger.error = (message) => void errors.push(message);
    const server = await createServer({
      root,
      configFile: false,
      customLogger,
      appType: "custom",
      plugins: [
        {
          name: "watch-loads",
          async load(id) {
            const name = path.basename(id);
            if (name !== "first.js" && name !== "second.js") return;
            loads.push(name);
            if (name === "second.js") return started();
            const timeout = new Promise<false>((resolve) => setTimeout(resolve, 1000, false));
            together = await Promise.race([secondStarted.then(() => true), timeout]);
          },
        },
      ],
      server: { ...config.server, middlewareMode: true, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
      environments: { ssr: await createFarmProjectModuleSsrEnvironment(config) },
    });
    servers.push(server);
    const { runner } = server.environments.ssr as unknown as {
      runner: { import(id: string): Promise<any> };
    };
    return { runner, loads, errors, together: () => together };
  }

  it("compiles a page's imports together and loads each once", async () => {
    const { runner, loads, together } = await pageServer("export const b = 2;");
    expect((await runner.import("/page.js")).default).toBe(3);
    expect(together()).toBe(true);
    expect(loads.sort()).toEqual(["first.js", "second.js"]);
  });

  it("keeps the app's setting for compiling imports ahead", async () => {
    const { runner, together } = await pageServer("export const b = 2;", {
      server: { preTransformRequests: false },
    });
    expect((await runner.import("/page.js")).default).toBe(3);
    expect(together()).toBe(false);
  });

  it("leaves an import that does not compile to the load that needs it", async () => {
    const { runner, errors } = await pageServer("export const b = {{;");
    await expect(runner.import("/page.js")).rejects.toThrow(/Transform failed|parse/i);
    expect(errors).toEqual([]);
  });

  it("is what Vite's default runner fails on", async () => {
    const { runner, release } = await slowModuleServer(false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const loaded = runner.import("virtual:slow");
    const settled = loaded.catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(61_000);
    release();
    expect(String(await settled)).toMatch(/timed out after 60000ms/);
  });
});
