import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";

import { spawnSync, type ChildProcess } from "node:child_process";

import {
  createConvexPlugin,
  isDeploymentChosen,
  resolveDevOptions,
  startConvexDev,
  stopConvexDev,
  stopConvexProcess,
} from "../dev.js";

import type { ConvexDevState } from "../types.js";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: vi.fn(),
}));

// Runs in the app's directory, like convex dev.
const FAKE_CONVEX = `const { appendFileSync, writeFileSync } = require("node:fs");
process.on("SIGINT", () => {
  writeFileSync("stopped.txt", "stopped\\n");
  process.exit(0);
});
writeFileSync("arguments.txt", process.argv.slice(2).join(" ") + "\\n");
appendFileSync("starts.txt", process.argv.slice(2).join(" ") + "\\n");
console.log("Convex functions ready!");
console.error("function failed");
setInterval(() => {}, 1000);
`;

// The directory name has a space, which a Windows cmd.exe shim would split apart.
function createAppWithFakeConvex(): string {
  const root = mkdtempSync(path.join(tmpdir(), "farm convex dev "));
  const packageDirectory = path.join(root, "node_modules", "convex");
  mkdirSync(path.join(packageDirectory, "bin"), { recursive: true });
  writeFileSync(
    path.join(packageDirectory, "package.json"),
    JSON.stringify({ name: "convex", bin: { convex: "bin/main.js" } }),
  );
  writeFileSync(path.join(packageDirectory, "bin", "main.js"), FAKE_CONVEX);
  return root;
}

function waitFor(check: () => boolean): Promise<void> {
  return vi.waitFor(() => expect(check()).toBe(true), { timeout: 5000, interval: 50 });
}

function readTextFile(filePath: string): string {
  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
    throw error;
  }
}

describe("resolveDevOptions", () => {
  it("runs convex dev unless the app turns it off", () => {
    expect(resolveDevOptions(undefined)).toEqual({});
    expect(resolveDevOptions(true)).toEqual({});
    expect(resolveDevOptions(false)).toBeUndefined();
    expect(resolveDevOptions({ args: ["--tail-logs", "disable"] })).toEqual({
      args: ["--tail-logs", "disable"],
    });
  });
});

describe("isDeploymentChosen", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("waits for a deployment before labelling output, so first-run questions keep the terminal", () => {
    vi.stubEnv("CONVEX_DEPLOYMENT", "");
    vi.stubEnv("CONVEX_AGENT_MODE", "");
    const root = mkdtempSync(path.join(tmpdir(), "farm-convex-env-"));
    expect(isDeploymentChosen(root)).toBe(false);
    writeFileSync(path.join(root, ".env.local"), "CONVEX_DEPLOYMENT=dev:superb-impala-637\n");
    expect(isDeploymentChosen(root)).toBe(true);
  });

  it("treats a deployment from the environment as chosen", () => {
    vi.stubEnv("CONVEX_AGENT_MODE", "anonymous");
    expect(isDeploymentChosen(mkdtempSync(path.join(tmpdir(), "farm-convex-env-")))).toBe(true);
  });
});

describe("stopConvexProcess", () => {
  afterEach(() => vi.mocked(spawnSync).mockReset());

  function fakeChild() {
    return { pid: 4321, kill: vi.fn() } as unknown as ChildProcess & { kill: Mock };
  }

  it("ends the whole process tree with taskkill on Windows", () => {
    vi.mocked(spawnSync).mockReturnValue({ status: 0 } as ReturnType<typeof spawnSync>);
    const child = fakeChild();
    stopConvexProcess(child, "win32");
    expect(spawnSync).toHaveBeenCalledWith("taskkill", ["/pid", "4321", "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("still ends convex itself when taskkill cannot run", () => {
    vi.mocked(spawnSync).mockReturnValue({
      status: null,
      error: new Error("spawnSync taskkill ENOENT"),
    } as unknown as ReturnType<typeof spawnSync>);
    const child = fakeChild();
    stopConvexProcess(child, "win32");
    expect(child.kill).toHaveBeenCalledWith("SIGINT");
  });

  it("interrupts convex dev on macOS and Linux", () => {
    const child = fakeChild();
    stopConvexProcess(child, "linux");
    expect(spawnSync).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith("SIGINT");
  });
});

describe.skipIf(process.platform === "win32")("convex dev runner", () => {
  const state: ConvexDevState = {};

  afterEach(() => stopConvexDev(state));

  it("starts convex dev with the app's arguments and stops it on shutdown", async () => {
    const root = createAppWithFakeConvex();
    startConvexDev(root, { args: ["--typecheck", "disable"] }, state);
    await waitFor(
      () => readTextFile(path.join(root, "arguments.txt")).trim() === "dev --typecheck disable",
    );
    stopConvexDev(state);
    await waitFor(() => readTextFile(path.join(root, "stopped.txt")).trim() === "stopped");
    expect(state.child).toBeUndefined();
  });

  it("labels each line convex prints once a deployment is chosen", async () => {
    const root = createAppWithFakeConvex();
    writeFileSync(path.join(root, ".env.local"), "CONVEX_DEPLOYMENT=dev:superb-impala-637\n");
    const printed: string[] = [];
    const record = (chunk: string | Uint8Array) => printed.push(String(chunk)) > 0;
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(record);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(record);
    startConvexDev(root, {}, state);
    await waitFor(() => printed.length === 2);
    stdout.mockRestore();
    stderr.mockRestore();
    expect(printed.toSorted()).toEqual([
      "convex │ Convex functions ready!\n",
      "convex │ function failed\n",
    ]);
  });

  it("keeps one convex dev through farm dev restarts and stops it with the last server", async () => {
    const root = createAppWithFakeConvex();
    const startServer = (dev: { args?: string[] }) => {
      const plugin = createConvexPlugin({
        dev,
        homes: {},
        functionsDirectory: "convex",
        extensions: [],
      });
      (plugin.configure as (config: object, context: object) => void)(
        { root, integrations: {} },
        {},
      );
      const shutdownHooks: Array<() => void> = [];
      const lifecycle = { onShutdown: (hook: () => void) => shutdownHooks.push(hook) };
      const viteServer: { __farmRestarting?: boolean } = {};
      const server = plugin.dev?.server as (vite: object, context: object) => void;
      const close = plugin.runtime?.close as (context: object) => void;
      server(viteServer, { state: {}, lifecycle });
      return {
        // What Farm.js does to a server it closes for a restart, then closes it.
        restart: () => {
          viteServer.__farmRestarting = true;
          shutdownHooks.forEach((hook) => hook());
          close({ state: {} });
        },
        shutdown: () => shutdownHooks.forEach((hook) => hook()),
      };
    };
    const starts = () => readTextFile(path.join(root, "starts.txt")).trim().split("\n");
    const first = startServer({});
    await waitFor(() => readTextFile(path.join(root, "starts.txt")).trim() === "dev");

    // A config or .env edit closes the server and runs the plugin again from the new config.
    first.restart();
    const second = startServer({});
    expect(starts()).toEqual(["dev"]);
    expect(readTextFile(path.join(root, "stopped.txt"))).toBe("");

    // Edited arguments start it again with them.
    second.restart();
    const third = startServer({ args: ["--tail-logs", "disable"] });
    await waitFor(() => starts().length === 2);
    expect(starts()).toEqual(["dev", "dev --tail-logs disable"]);

    third.shutdown();
    await waitFor(() => readTextFile(path.join(root, "stopped.txt")).trim() === "stopped");
  });

  it("stops convex dev when an edit removes convex() from the config", async () => {
    const root = createAppWithFakeConvex();
    const startServer = () => {
      const plugin = createConvexPlugin({
        dev: {},
        homes: {},
        functionsDirectory: "convex",
        extensions: [],
      });
      (plugin.configure as (config: object, context: object) => void)(
        { root, integrations: {} },
        {},
      );
      const shutdownHooks: Array<() => void> = [];
      const lifecycle = { onShutdown: (hook: () => void) => shutdownHooks.push(hook) };
      const viteServer: { __farmRestarting?: boolean; __farmNextConfig?: object } = {};
      const server = plugin.dev?.server as (vite: object, context: object) => void;
      const close = plugin.runtime?.close as (context: object) => void;
      server(viteServer, { state: {}, lifecycle });
      // What Farm.js does to a server it closes for a restart into `next`, then closes it.
      return (next: { plugins: Array<{ name: string }> }) => {
        viteServer.__farmRestarting = true;
        viteServer.__farmNextConfig = next;
        shutdownHooks.forEach((hook) => hook());
        close({ state: {} });
      };
    };
    const first = startServer();
    await waitFor(() => readTextFile(path.join(root, "starts.txt")).trim() === "dev");

    // The edited config still has convex(): the next server's plugin takes convex dev over.
    first({ plugins: [{ name: "farm:other" }, { name: "farm:convex" }] });
    const second = startServer();
    expect(readTextFile(path.join(root, "starts.txt")).trim()).toBe("dev");
    expect(readTextFile(path.join(root, "stopped.txt"))).toBe("");

    // The next edit removes it: no plugin takes convex dev over, so this one stops it.
    second({ plugins: [{ name: "farm:other" }] });
    await waitFor(() => readTextFile(path.join(root, "stopped.txt")).trim() === "stopped");
  });

  it("stops the convex dev an earlier config started when an edit turns it off", async () => {
    const root = createAppWithFakeConvex();
    const plugin = (dev: { args?: string[] } | undefined) => {
      const created = createConvexPlugin({
        dev,
        homes: {},
        functionsDirectory: "convex",
        extensions: [],
      });
      (created.configure as (config: object, context: object) => void)(
        { root, integrations: {} },
        {},
      );
      return created.dev?.server as (vite: object, context: object) => void;
    };
    const lifecycle = { onShutdown: () => () => {} };
    plugin({})({ __farmRestarting: true }, { state: {}, lifecycle });
    await waitFor(() => readTextFile(path.join(root, "starts.txt")).trim() === "dev");
    plugin(undefined)({}, { state: {}, lifecycle });
    await waitFor(() => readTextFile(path.join(root, "stopped.txt")).trim() === "stopped");
  });

  it("warns and carries on when convex is not installed", () => {
    const root = mkdtempSync(path.join(tmpdir(), "farm-convex-missing-"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    startConvexDev(root, {}, state);
    expect(state.child).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("convex is not installed"));
    warn.mockRestore();
  });
});
