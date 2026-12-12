import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { styleText } from "node:util";
import { definePlugin } from "@farm.js/core/plugin";

import { BUILT_COMPONENTS_DEFINE, findInstalledComponents } from "./detect.js";
import { checkServiceHomes } from "./homes.js";

import type { ConvexDevOptions, ConvexDevState, ConvexFarmConfigView } from "./types.js";
import type { ConvexPluginInput } from "./types.js";

const OUTPUT_LABEL = "convex │ ";
const CONVEX_PLUGIN_NAME = "farm:convex";

export function resolveDevOptions(
  dev: boolean | ConvexDevOptions | undefined,
): ConvexDevOptions | undefined {
  if (dev === false) return undefined;
  return dev === true || dev === undefined ? {} : dev;
}

/**
 * The convex CLI script installed in the app. Farm runs it with its own Node rather than through
 * the node_modules/.bin shim, which on Windows is a .cmd file that only cmd.exe can run, and
 * cmd.exe splits a project path that contains a space.
 */
function findConvexCli(root: string): string | undefined {
  const packageDirectory = path.join(root, "node_modules", "convex");
  let bin: unknown;
  try {
    bin = JSON.parse(readFileSync(path.join(packageDirectory, "package.json"), "utf8")).bin;
  } catch {
    return undefined;
  }
  const script = typeof bin === "string" ? bin : (bin as Record<string, unknown> | null)?.convex;
  if (typeof script !== "string") return undefined;
  const cliPath = path.join(packageDirectory, script);
  return existsSync(cliPath) ? cliPath : undefined;
}

function readEnvironmentFile(root: string): string {
  try {
    return readFileSync(path.join(root, ".env.local"), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
    throw error;
  }
}

// Before a deployment is chosen, convex dev asks questions on the terminal, so it keeps it.
export function isDeploymentChosen(root: string): boolean {
  if (process.env.CONVEX_DEPLOYMENT || process.env.CONVEX_AGENT_MODE) return true;
  return /^CONVEX_DEPLOYMENT=\S/m.test(readEnvironmentFile(root));
}

function writeLabelledLines(source: NodeJS.ReadableStream, target: NodeJS.WriteStream): void {
  const label = styleText("dim", OUTPUT_LABEL, { stream: target });
  createInterface({ input: source, crlfDelay: Infinity }).on("line", (line) => {
    target.write(`${label}${line}\n`);
  });
}

export function startConvexDev(
  root: string,
  options: ConvexDevOptions,
  state: ConvexDevState,
): void {
  const cliPath = findConvexCli(root);
  if (!cliPath) {
    console.warn(
      "[farm:convex] convex is not installed in this app, so `convex dev` was not started.",
    );
    return;
  }
  const labelOutput = isDeploymentChosen(root);
  const child = spawn(process.execPath, [cliPath, "dev", ...(options.args ?? [])], {
    cwd: root,
    stdio: labelOutput ? ["inherit", "pipe", "pipe"] : "inherit",
    env: labelOutput && process.stdout.isTTY ? { ...process.env, FORCE_COLOR: "1" } : process.env,
  });
  state.child = child;
  if (labelOutput && child.stdout && child.stderr) {
    writeLabelledLines(child.stdout, process.stdout);
    writeLabelledLines(child.stderr, process.stderr);
  }
  const stopWithFarm = () => stopConvexDev(state);
  process.once("exit", stopWithFarm);
  child.once("exit", () => {
    process.off("exit", stopWithFarm);
    // A runner that exits late must not forget the one that replaced it.
    if (state.child === child) state.child = undefined;
  });
}

export function stopConvexDev(state: ConvexDevState | undefined): void {
  if (!state?.child || state.child.exitCode !== null) return;
  stopConvexProcess(state.child);
  state.child = undefined;
}

/**
 * Stop convex dev and what it started. Windows has no SIGINT for another process, and kill() ends
 * only that one process, so taskkill ends the whole tree there.
 */
export function stopConvexProcess(
  child: ChildProcess,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === "win32" && child.pid !== undefined) {
    const result = spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    if (!result.error && result.status === 0) return;
  }
  child.kill("SIGINT");
}

interface ConvexDevRunner extends ConvexDevState {
  /** The arguments it started with; an edit that changes them starts it again. */
  args: string;
}

const RUNNERS = Symbol.for("@farm.js/convex/dev-runners");

/**
 * The `convex dev` each app root runs, for the whole `farm dev`. A config or `.env` edit restarts
 * the dev server, which runs this plugin again from the edited config; the new plugin takes over
 * the running process instead of interrupting it, since convex dev may still be pushing functions
 * or asking its setup questions. Kept on `globalThis` so a config reload that loads this module
 * again finds it.
 */
function devRunners(): Map<string, ConvexDevRunner> {
  const registry = globalThis as { [RUNNERS]?: Map<string, ConvexDevRunner> };
  return (registry[RUNNERS] ??= new Map());
}

function ensureDevRunner(root: string, options: ConvexDevOptions): void {
  const runners = devRunners();
  const args = JSON.stringify(options.args ?? []);
  const running = runners.get(root);
  if (running?.child && running.args === args) return;
  if (running) stopConvexDev(running);
  const runner: ConvexDevRunner = { args };
  runners.set(root, runner);
  startConvexDev(root, options, runner);
}

function nextServerRunsConvex(next: ConvexDevServerView["__farmNextConfig"]): boolean {
  return !next || Boolean(next.plugins?.some((plugin) => plugin.name === CONVEX_PLUGIN_NAME));
}

function stopDevRunner(root: string): void {
  const runners = devRunners();
  const runner = runners.get(root);
  if (!runner) return;
  runners.delete(root);
  stopConvexDev(runner);
}

/**
 * The server a dev hook got. Farm.js marks one it closes for a restart, with the config the next
 * server runs. A Farm.js release without `__farmNextConfig` leaves it unset.
 */
interface ConvexDevServerView {
  __farmRestarting?: boolean;
  __farmNextConfig?: { plugins?: ReadonlyArray<{ name?: string }> };
}

type ViteConfig = Record<string, unknown> & { define?: Record<string, unknown> };
type FarmConfigWithVite = { vite?: ViteConfig | ((config: ViteConfig) => ViteConfig) };

function withViteDefine<T extends object>(config: T, key: string, value: string): T {
  const { vite } = config as FarmConfigWithVite;
  const define = (options: ViteConfig = {}): ViteConfig => ({
    ...options,
    define: { ...options.define, [key]: value },
  });
  return {
    ...config,
    vite:
      typeof vite === "function" ? (options: ViteConfig) => define(vite(options)) : define(vite),
  };
}

export function createConvexPlugin(input: ConvexPluginInput) {
  let root = process.cwd();
  let devServer: ConvexDevServerView | undefined;
  const stop = () => {
    // The restarted server's plugin takes convex dev over; the last server stops it, and so does
    // a restart into a config without convex().
    if (devServer?.__farmRestarting && nextServerRunsConvex(devServer.__farmNextConfig)) return;
    stopDevRunner(root);
  };
  return definePlugin<ConvexDevState>({
    name: CONVEX_PLUGIN_NAME,
    configure(config, { isProd }) {
      const view = config as ConvexFarmConfigView;
      root = path.resolve(view.root ?? root);
      if (input.waitingForDeployment) return;
      checkServiceHomes({ ...view, root }, input.functionsDirectory, input.homes, input.extensions);
      if (!isProd || !input.detect) return;
      // The built server evaluates convex() again, where convex.config.ts may not exist.
      const components = findInstalledComponents(root, input.functionsDirectory);
      return withViteDefine(config, BUILT_COMPONENTS_DEFINE, JSON.stringify(components));
    },
    setup: () => ({}),
    dev: {
      server(viteServer, { lifecycle }) {
        devServer = viteServer as ConvexDevServerView;
        // farm dev restarts when convex dev writes the deployment to .env.local, and connects.
        if (input.waitingForDeployment) {
          console.warn(
            input.dev
              ? "[farm:convex] CONVEX_URL is not set yet. convex dev will create a deployment, and farm dev connects to it once it is in .env.local."
              : "[farm:convex] CONVEX_URL is not set. Run `npx convex dev` to create a deployment; farm dev connects to it once it is in .env.local.",
          );
        }
        if (!input.dev) {
          // An edit that turned the runner off stops the one an earlier config started.
          stopDevRunner(root);
          return;
        }
        ensureDevRunner(root, input.dev);
        lifecycle.onShutdown(stop);
      },
    },
    runtime: {
      close: stop,
    },
  });
}
