// @vitest-environment node

import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "fs/promises";
import { execFile } from "node:child_process";
import { EventEmitter, on } from "node:events";
import { tmpdir } from "os";
import path from "path";
import { transform } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import {
  createFarmBunServerEntry,
  createFarmCompileCacheLauncher,
  createFarmNodeServerEntry,
  FARM_DESKTOP_ENV_MODULE_SOURCE,
  FARM_NODE_ENV_MODULE_SOURCE,
  FARM_SERVER_MODULE_FILE,
} from "../nitro/node-server-entry";
import {
  installFarmCompileCacheLauncher,
  prewarmFarmCompileCache,
  startFarmCompileCacheWarmer,
} from "../nitro/compile-cache";
import { resolveFarmServerConfig } from "../server-http";

describe("Farm production Node entry", () => {
  it.each(["node", "bun"])("distinguishes a blank port from port zero (%s)", (runtime) => {
    const options = {
      nitroEntryFile: "nitro-entry.mjs",
      server: resolveFarmServerConfig({}),
      websocketAdapterModule: `crossws/adapters/${runtime}`,
    };
    const source =
      runtime === "node"
        ? createFarmNodeServerEntry({ ...options, nodeAdapterModule: "srvx/node" })
        : createFarmBunServerEntry({ ...options, bunAdapterModule: "srvx/bun" });
    // Run the generated settings without requiring port 3000 to be free on the test host.
    const settings = source.slice(
      source.indexOf("const configuredPort ="),
      source.indexOf("const host = process.env.NITRO_HOST"),
    );
    const port = new Function("process", settings + "\nreturn port;");
    expect(port({ env: {} })).toBe(3000);
    expect(port({ env: { PORT: "" } })).toBe(3000);
    expect(port({ env: { PORT: "  " } })).toBe(3000);
    expect(port({ env: { PORT: "0" } })).toBe(0);
    expect(port({ env: { NITRO_PORT: " ", PORT: "8080" } })).toBe(8080);
    expect(port({ env: { NITRO_PORT: "0", PORT: "8080" } })).toBe(0);
  });

  it("configures timeouts, eager startup, draining, and shutdown disposal", async () => {
    const source = createFarmNodeServerEntry({
      nitroEntryFile: "nitro-entry.mjs",
      nodeAdapterModule: "srvx/node",
      server: resolveFarmServerConfig({
        headersTimeout: "12s",
        requestTimeout: "2m",
        keepAliveTimeout: "8s",
        gracefulShutdownTimeout: "40s",
      }),
      websocketAdapterModule: "crossws/adapters/node",
    });

    await expect(transform(source, { loader: "js", format: "esm" })).resolves.toBeDefined();
    expect(source).toContain('import "#nitro/virtual/polyfills"');
    expect(source).toContain('from "#nitro/runtime/app"');
    expect(source).toContain('from "#nitro/runtime/runtime-config"');
    expect(source).not.toContain('from "nitro/app"');
    expect(source).not.toContain('from "nitro/runtime-config"');
    expect(source).toContain('from "#nitro/runtime/shutdown"');
    expect(source).not.toContain('from "nitro/runtime"');
    expect(source).toContain("nodeServer.headersTimeout = farmServerConfig.headersTimeout");
    expect(source).toContain("nodeServer.requestTimeout = farmServerConfig.requestTimeout");
    expect(source).toContain("nodeServer.keepAliveTimeout = farmServerConfig.keepAliveTimeout");
    expect(source).toContain("startupSignalPromise");
    expect(source).toContain("await Promise.race([");
    expect(source).toContain("() => farmProductionLifecycle.start()");
    // Native routes start before the server listens, and a shutdown signal still cuts it short.
    expect(source).toContain(
      ".then(() => farmProductionLifecycle.start())\n      .then(() => farmPrepareNativeRoutes()),\n    startupSignalPromise,",
    );
    expect(source).toContain("farmProductionLifecycle.forceClose(startupSignal)");
    expect(source).toContain("Forced runtime shutdown during startup timed out");
    expect(source).toContain("farmProductionLifecycle.beginDrain(signal)");
    expect(source).toContain('useNitroHooks().hook("close"');
    expect(source).toContain("setupCloseHooks(server)");
    expect(source).toContain("trapUnhandledErrors()");
    expect(source).toContain("startScheduleRunner({ waitUntil: server.waitUntil })");
    expect(source).toContain("wsAdapter({ resolve: resolveWebsocketHooks })");
    expect(source).toContain("await server.serve()");
    expect(source).toContain("void server.close(true)");
    expect(source).toContain('from "./nitro-entry.mjs"');
  });

  it("reads the shutdown timeout without writing to the environment", () => {
    const options = {
      nitroEntryFile: "nitro-entry.mjs",
      server: resolveFarmServerConfig({ gracefulShutdownTimeout: "40s" }),
    };
    const node = createFarmNodeServerEntry({
      ...options,
      nodeAdapterModule: "srvx/node",
      websocketAdapterModule: "crossws/adapters/node",
    });
    const bun = createFarmBunServerEntry({
      ...options,
      bunAdapterModule: "srvx/bun",
      websocketAdapterModule: "crossws/adapters/bun",
    });
    for (const source of [node, bun]) {
      const start = source.indexOf("const farmServerConfig =");
      const shutdown = source.indexOf("const shutdownConfig =", start);
      const end = source.indexOf("};\n", shutdown);
      expect(start).toBeGreaterThan(-1);
      expect(shutdown).toBeGreaterThan(start);
      expect(end).toBeGreaterThan(shutdown);
      const settings = source.slice(start, end + 3);
      const timeout = new Function(
        "process",
        `"use strict";\n${settings}\nreturn shutdownConfig.timeout;`,
      );
      // A runtime with a permission model, such as Ruld, refuses a write to a variable it
      // was not told to grant, which stopped the server before it listened.
      const read = (env: Record<string, string>) => timeout({ env: Object.freeze(env) });
      expect(read({})).toBe(40_000);
      expect(read({ NITRO_SHUTDOWN_TIMEOUT: "" })).toBe(40_000);
      expect(read({ NITRO_SHUTDOWN_TIMEOUT: "1500" })).toBe(1_500);
      expect(read({ NITRO_SHUTDOWN_TIMEOUT: "soon" })).toBe(30_000);
    }
  });

  it("defers Nitro router and hook imports until fallback when directFetch is enabled", async () => {
    const source = createFarmNodeServerEntry({
      nitroEntryFile: "nitro-entry.mjs",
      directEntryFile: "farm-direct-runtime.mjs",
      nodeAdapterModule: "srvx/node",
      server: resolveFarmServerConfig({}),
      websocketAdapterModule: "crossws/adapters/node",
      basePath: "/app",
      directFetch: true,
    });

    await expect(transform(source, { loader: "js", format: "esm" })).resolves.toBeDefined();
    expect(source).toContain('from "./farm-direct-runtime.mjs"');
    expect(source).not.toContain('from "./nitro-entry.mjs"');
    expect(source).not.toContain('from "#nitro/runtime/app"');
    expect(source).not.toContain('from "#nitro/runtime/runtime-config"');
    expect(source).not.toContain('from "#nitro/runtime/error/hooks"');
    expect(source).not.toContain('from "#nitro/runtime/shutdown"');
    expect(source).not.toContain('from "#nitro/runtime/task"');
    expect(source).toContain('import("#nitro/runtime/app")');
    expect(source).toContain('import("#nitro/runtime/runtime-config")');
    expect(source).toContain('import("crossws/adapters/node")');
    expect(source).toContain('process.env.NITRO_APP_BASE_URL ?? "/app"');
    expect(source).toContain("farmDirectFetch(request, req, res, server.waitUntil)");
  });

  it.each(["drain", "close", "error"])(
    "settles a backpressured direct response on %s",
    async (event) => {
      const source = createFarmNodeServerEntry({
        nitroEntryFile: "nitro-entry.mjs",
        nodeAdapterModule: "srvx/node",
        server: resolveFarmServerConfig({}),
        websocketAdapterModule: "crossws/adapters/node",
        directFetch: true,
      });
      const helpers = source.slice(
        source.indexOf("function sendFarmDirectErrorResponse"),
        source.indexOf("const farmServerConfig"),
      );
      const streamBody = new Function(helpers + "\nreturn streamFarmDirectBody;")();
      const cancel = vi.fn(() => new Promise<void>(() => {}));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Uint8Array.of(1));
          controller.enqueue(Uint8Array.of(2));
          controller.close();
        },
        cancel,
      });
      const res = Object.assign(new EventEmitter(), {
        destroyed: false,
        writableEnded: false,
        write: vi.fn().mockReturnValueOnce(false).mockReturnValue(true),
        end: vi.fn(),
      });
      const activeResponses = new Set([res]);
      const registrations = on(res, "newListener");
      const sending = streamBody(body, res, activeResponses, {}, () => false);
      for await (const [name] of registrations) {
        if (name === "drain") break;
      }
      expect(res.listenerCount("drain")).toBe(1);
      expect(activeResponses.has(res)).toBe(true);
      expect(res.write.mock.calls).toEqual([[Uint8Array.of(1)]]);

      if (event === "error") res.emit("error", new Error("socket failed"));
      else res.emit(event);
      await sending;

      expect(activeResponses.has(res)).toBe(false);
      expect(res.eventNames()).toEqual([]);
      if (event === "drain") {
        expect(res.write.mock.calls).toEqual([[Uint8Array.of(1)], [Uint8Array.of(2)]]);
        expect(res.end).toHaveBeenCalledOnce();
        expect(cancel).not.toHaveBeenCalled();
      } else {
        expect(cancel).toHaveBeenCalledOnce();
        expect(body.locked).toBe(false);
        expect(res.write).toHaveBeenCalledOnce();
        expect(res.end).not.toHaveBeenCalled();
      }
    },
  );

  it("gives the Bun entry Farm's startup and shutdown instead of srvx's", async () => {
    const source = createFarmBunServerEntry({
      nitroEntryFile: "nitro-entry.mjs",
      bunAdapterModule: "srvx/bun",
      server: resolveFarmServerConfig({ gracefulShutdownTimeout: "40s" }),
      websocketAdapterModule: "crossws/adapters/bun",
    });

    await expect(transform(source, { loader: "js", format: "esm" })).resolves.toBeDefined();
    expect(source).toContain('import { serve } from "srvx/bun"');
    expect(source).toContain('from "crossws/adapters/bun"');
    expect(source).not.toContain("farm-node-env.mjs");
    expect(source).not.toContain("nodeServer");
    // srvx's own handler would keep an idle server alive for a second and skip Farm's lifecycle.
    expect(source).toContain("gracefulShutdown: false");
    expect(source).toContain("() => farmProductionLifecycle.start()");
    expect(source).toContain(".then(() => farmPrepareNativeRoutes())");
    expect(source).toContain("farmProductionLifecycle.beginDrain(signal)");
    expect(source).toContain('useNitroHooks().hook("close"');
    expect(source).toContain("setupCloseHooks(server)");
    expect(source).toContain("void server.close(true)");
    expect(source).toContain("if (shutdownConfig.forceExit) process.exit(process.exitCode || 0)");
    expect(source).toContain("ws.handleUpgrade(request, request.runtime.bun.server)");
    expect(source).toContain('from "./nitro-entry.mjs"');
  });

  it.each(["node", "bun"] as const)(
    "exports start() and guards every request in a desktop entry (%s)",
    async (runtime) => {
      const options = {
        nitroEntryFile: "nitro-entry.mjs",
        server: resolveFarmServerConfig({}),
        websocketAdapterModule: `crossws/adapters/${runtime}`,
      };
      const create = (desktop?: { basePath: string; guardModule: string }) =>
        runtime === "node"
          ? createFarmNodeServerEntry({ ...options, nodeAdapterModule: "srvx/node", desktop })
          : createFarmBunServerEntry({ ...options, bunAdapterModule: "srvx/bun", desktop });
      const web = create();
      const source = create({
        basePath: "/notes",
        guardModule: "@farm.js/core/internal/desktop-guard",
      });

      await expect(transform(source, { loader: "js", format: "esm" })).resolves.toBeDefined();
      // platform() must read "desktop" in every module, so the env module comes first.
      expect(source.trimStart().startsWith('import "./farm-desktop-env.mjs";')).toBe(true);
      expect(source).toContain(
        'import { createFarmDesktopGuard } from "@farm.js/core/internal/desktop-guard"',
      );
      expect(source).toContain("export function start(options = {})");
      expect(source).toContain('basePath: "/notes"');
      expect(source).toContain("farmDesktopGuard(request) ??");
      // Nothing starts on import, and the user's HOST and PORT never apply.
      expect(source).not.toContain("process.env.PORT");
      expect(source).not.toContain("process.env.HOST");
      expect(source).toContain("const port = options.port ?? 0;");
      expect(source).toContain('const host = options.host || "127.0.0.1";');
      expect(source).toContain('stop: () => (shutdownPromise ||= shutdown("stop", false))');
      expect(source).toContain("shutdownConfig.forceExit && exitProcess");
      expect(source).toContain('"farm:ready " + JSON.stringify({ port: server.port })');
      if (runtime === "node") {
        // WebSocket upgrades skip srvx's fetch, so they get their own guard check.
        expect(source).toMatch(/nodeServer\.on\("upgrade"[\s\S]*farmDesktopGuard\(\{/);
      }

      // A web entry carries none of it.
      for (const marker of [
        "farmDesktop",
        "desktop-guard",
        "farm:ready",
        "export function start",
      ]) {
        expect(web).not.toContain(marker);
      }
    },
  );

  it("marks the desktop platform before NODE_ENV defaults apply", () => {
    const env: Record<string, string | undefined> = {};
    new Function("process", FARM_DESKTOP_ENV_MODULE_SOURCE)({ env });
    expect(env).toEqual({ FARM_PLATFORM: "desktop", NODE_ENV: "production" });
  });

  it("sets NODE_ENV to production unless the deployment set one", () => {
    const run = (initial: string | undefined) => {
      const env: Record<string, string | undefined> = { NODE_ENV: initial };
      new Function("process", FARM_NODE_ENV_MODULE_SOURCE)({ env });
      return env.NODE_ENV;
    };
    expect(run(undefined)).toBe("production");
    expect(run("")).toBe("production");
    expect(run("staging")).toBe("staging");
  });
});

describe("Farm production compile-cache launcher", () => {
  const fs = { mkdir, readFile, rename, rm, writeFile } as typeof import("fs/promises");

  it("loads the server dynamically, so the cache is enabled before it compiles", async () => {
    const source = createFarmCompileCacheLauncher(FARM_SERVER_MODULE_FILE);

    await expect(transform(source, { loader: "js", format: "esm" })).resolves.toBeDefined();
    // A static import is compiled before any statement here runs, which writes no cache
    // entries at all. Only a dynamic import can come after enableCompileCache.
    expect(source).toContain('await import("./farm-server.mjs")');
    expect(source).not.toMatch(/^import .*farm-server\.mjs/m);
    expect(source.indexOf("enableCompileCache")).toBeLessThan(
      source.indexOf('import("./farm-server.mjs")'),
    );
  });

  it("leaves a deployment's own NODE_COMPILE_CACHE alone and never throws", () => {
    const source = createFarmCompileCacheLauncher(FARM_SERVER_MODULE_FILE);
    expect(source).toContain("if (!process.env.NODE_COMPILE_CACHE)");
    expect(source).toContain("try {");
    // Portable where Node has it, so the build's entries match wherever the output is copied;
    // Node 22 throws on the options object and takes the directory alone.
    expect(source).toContain("enableCompileCache?.({ directory, portable: true });");
    expect(source).toContain("enableCompileCache?.(directory);");
  });

  it("sets NODE_ENV before any module of the server loads", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "farm-launcher-"));
    const run = (nodeEnv: string | undefined) =>
      new Promise<string>((resolve, reject) => {
        const env = { ...process.env, NODE_ENV: nodeEnv };
        if (nodeEnv === undefined) delete env.NODE_ENV;
        execFile(process.execPath, ["index.mjs"], { cwd: dir, env }, (error, stdout) =>
          error ? reject(error) : resolve(stdout.trim()),
        );
      });
    try {
      // A chunk evaluates before the entry that imports it, wherever the import is written.
      await writeFile(path.join(dir, "chunk.mjs"), "console.log(process.env.NODE_ENV);\n");
      await writeFile(path.join(dir, "index.mjs"), 'import "./chunk.mjs";\n');
      expect(await installFarmCompileCacheLauncher(dir, fs)).toBe(true);

      expect(await run(undefined)).toBe("production");
      expect(await run("")).toBe("production");
      expect(await run("staging")).toBe("staging");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("moves Nitro's server aside and keeps index.mjs as the entry hosts invoke", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "farm-launcher-"));
    try {
      await writeFile(path.join(dir, "index.mjs"), "export default { nitro: true };\n");
      await mkdir(path.join(dir, ".compile-cache"), { recursive: true });
      await writeFile(path.join(dir, ".compile-cache", "stale.bin"), "stale");

      expect(await installFarmCompileCacheLauncher(dir, fs)).toBe(true);

      expect(await readFile(path.join(dir, FARM_SERVER_MODULE_FILE), "utf8")).toBe(
        "export default { nitro: true };\n",
      );
      const entry = await readFile(path.join(dir, "index.mjs"), "utf8");
      expect(entry).toContain('await import("./farm-server.mjs")');
      // A cache from the previous build describes code this one replaced. The folder stays,
      // empty, so the server's first start changes nothing else in the output.
      expect(await readdir(path.join(dir, ".compile-cache"))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not wrap the launcher in itself when a build reuses the directory", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "farm-launcher-"));
    try {
      await writeFile(path.join(dir, "index.mjs"), "export default {};\n");
      expect(await installFarmCompileCacheLauncher(dir, fs)).toBe(true);
      const launcher = await readFile(path.join(dir, "index.mjs"), "utf8");

      expect(await installFarmCompileCacheLauncher(dir, fs)).toBe(false);
      expect(await readFile(path.join(dir, "index.mjs"), "utf8")).toBe(launcher);
      expect(await readFile(path.join(dir, FARM_SERVER_MODULE_FILE), "utf8")).toBe(
        "export default {};\n",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("prints the error of a server that cannot start, not a minified line of its bundle", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "farm-launcher-"));
    const run = (args: string[]) =>
      new Promise<{ code: unknown; stdout: string; stderr: string }>((resolve) => {
        execFile(process.execPath, args, { cwd: dir }, (error, stdout, stderr) =>
          resolve({ code: error?.code ?? 0, stdout, stderr }),
        );
      });
    try {
      // A bundle's longest line can be over 100 KB, and a pipe takes 64 KB of it before Node exits.
      const minified = `const app = "${"x".repeat(200_000)}"; `;
      const start = "if (globalThis.beforeStart) globalThis.beforeStart(); ";
      const crash = 'throw new Error("STRIPE_SECRET_KEY is missing");\n';
      await writeFile(path.join(dir, "index.mjs"), minified + start + crash);
      expect(await installFarmCompileCacheLauncher(dir, fs)).toBe(true);

      const crashed = await run(["index.mjs"]);
      expect(crashed.code).toBe(1);
      expect(crashed.stderr).toContain("Error: STRIPE_SECRET_KEY is missing");
      expect(crashed.stderr).toContain("farm-server.mjs:1:");
      expect(crashed.stderr.length).toBeLessThan(5_000);

      // Error reporters listen for uncaught errors. Theirs is the only handler that runs.
      await writeFile(
        path.join(dir, "reporter.mjs"),
        `globalThis.beforeStart = () => process.on("uncaughtException", (error) => {
          console.log("reported " + error.message);
          process.exit(7);
        });\n`,
      );
      const reported = await run(["--import", "./reporter.mjs", "index.mjs"]);
      expect(reported).toEqual({
        code: 7,
        stdout: "reported STRIPE_SECRET_KEY is missing\n",
        stderr: "",
      });

      // `farm start` imports the entry and reports a failure itself.
      await writeFile(
        path.join(dir, "importer.mjs"),
        'await import("./index.mjs").catch((error) => console.log("caught " + error.message));\n',
      );
      expect(await run(["importer.mjs"])).toEqual({
        code: 0,
        stdout: "caught STRIPE_SECRET_KEY is missing\n",
        stderr: "",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("reports nothing to do when a preset emitted no index.mjs", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "farm-launcher-"));
    try {
      expect(await installFarmCompileCacheLauncher(dir, fs)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Farm production compile-cache prewarm", () => {
  const fs = { mkdir, readFile, rename, rm, writeFile } as typeof import("fs/promises");

  /** A built server whose every module records that it ran, with a lazy chunk and a broken one. */
  async function makeBuiltServer(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), "farm-compile-cache-"));
    const ran = (name: string) =>
      `import { writeFileSync } from "node:fs";\n` +
      `writeFileSync(new URL(${JSON.stringify(`./ran-${name}`)}, import.meta.url), "");\n`;
    await mkdir(path.join(dir, "chunks"));
    await writeFile(
      path.join(dir, "index.mjs"),
      `import "./chunks/app.mjs";\n${ran("server")}` +
        `export const lazy = () => import("./chunks/lazy.mjs");\nexport default {};\n`,
    );
    await writeFile(path.join(dir, "chunks", "app.mjs"), ran("app").replaceAll("./ran", "../ran"));
    await writeFile(
      path.join(dir, "chunks", "lazy.mjs"),
      ran("lazy").replaceAll("./ran", "../ran"),
    );
    // A chunk for an optional provider SDK the app never installed: it never loads at runtime.
    await writeFile(
      path.join(dir, "chunks", "optional.mjs"),
      'import "farm-test-optional-sdk-that-is-not-installed";\nexport {};\n',
    );
    expect(await installFarmCompileCacheLauncher(dir, fs)).toBe(true);
    return dir;
  }

  it("compiles every module of the built server without running any of it", async () => {
    const dir = await makeBuiltServer();
    try {
      const warmed = await prewarmFarmCompileCache(dir, fs);

      expect(warmed).toMatchObject({
        status: "compiled",
        modules: 3,
        skipped: [path.join("chunks", "optional.mjs")],
      });
      expect((await readdir(dir)).filter((name) => name.startsWith("ran-"))).toEqual([]);
      expect(await readdir(path.join(dir, ".compile-cache"))).not.toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("is read by the server's first start, from wherever a portable cache is copied", async () => {
    const dir = await makeBuiltServer();
    const copy = await mkdtemp(path.join(tmpdir(), "farm-compile-cache-copy-"));
    try {
      const warmed = await prewarmFarmCompileCache(dir, fs);
      expect(warmed.status).toBe("compiled");
      // Node 22 keys entries by absolute path, so there the output has to start where it was built.
      const serverDir = warmed.status === "compiled" && warmed.portable ? copy : dir;
      if (serverDir === copy) await cp(dir, copy, { recursive: true });

      const env: NodeJS.ProcessEnv = { ...process.env, NODE_DEBUG_NATIVE: "COMPILE_CACHE" };
      delete env.NODE_COMPILE_CACHE;
      delete env.NODE_DISABLE_COMPILE_CACHE;
      delete env.NODE_OPTIONS;
      const stderr = await new Promise<string>((resolve, reject) => {
        execFile(process.execPath, [path.join(serverDir, "index.mjs")], { env }, (error, _, err) =>
          error ? reject(error) : resolve(err),
        );
      });

      expect(stderr).toMatch(/farm-server\.mjs was accepted/);
      expect(stderr).toMatch(/chunks\/app\.mjs was accepted/);
      expect(await readdir(serverDir)).toContain("ran-server");
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(copy, { recursive: true, force: true });
    }
  }, 30_000);

  it("starts before there is a server and compiles the one it is given", async () => {
    const warmer = startFarmCompileCacheWarmer();
    const dir = await makeBuiltServer();
    try {
      expect(await warmer.warm(dir, fs)).toMatchObject({ status: "compiled", modules: 3 });
      expect(await readdir(path.join(dir, ".compile-cache"))).not.toEqual([]);
    } finally {
      warmer.stop();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("leaves the folder empty when its process ended early", async () => {
    const warmer = startFarmCompileCacheWarmer();
    const dir = await makeBuiltServer();
    try {
      warmer.stop();
      expect(await warmer.warm(dir, fs)).toMatchObject({ status: "failed" });
      expect(await readdir(path.join(dir, ".compile-cache"))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("leaves the folder empty when NODE_DISABLE_COMPILE_CACHE turns the cache off", async () => {
    const dir = await makeBuiltServer();
    vi.stubEnv("NODE_DISABLE_COMPILE_CACHE", "1");
    try {
      expect(await prewarmFarmCompileCache(dir, fs)).toMatchObject({ status: "off" });
      expect(await readdir(path.join(dir, ".compile-cache"))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
