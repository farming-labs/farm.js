// @vitest-environment node
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger, createServer, type UserConfig, type ViteDevServer } from "vite";
import {
  getFarmSsrDevEnvironmentOptions,
  loadFarmDevModule,
  silenceFarmSsrPreTransformErrors,
} from "../dev-module";
import { farmPlugin } from "../vite";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

/** A page whose first component finishes loading only once Vite has started on its second. */
async function createPageServer(files: Record<string, string>, config: UserConfig = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "farm-ssr-ahead-")));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), source);
  }
  const loads: string[] = [];
  let secondStarted!: () => void;
  const second = new Promise<void>((resolve) => (secondStarted = resolve));
  let overlapped = false;
  const errors: string[] = [];
  const customLogger = createLogger("silent");
  customLogger.error = (message) => void errors.push(message);
  const server: ViteDevServer = await createServer({
    root,
    configFile: false,
    envFile: false,
    appType: "custom",
    customLogger,
    ...config,
    server: { middlewareMode: true, ws: false, ...config.server },
    environments: { client: {}, ssr: getFarmSsrDevEnvironmentOptions(config) },
    plugins: [
      {
        name: "watch-loads",
        async load(id) {
          const name = path.basename(id);
          if (!/^(?:first|second)\.js$/.test(name)) return;
          loads.push(name);
          if (name === "second.js") secondStarted();
          else {
            const timeout = new Promise<false>((resolve) => setTimeout(resolve, 1000, false));
            overlapped = await Promise.race([second.then(() => true), timeout]);
          }
        },
      },
    ],
  });
  cleanup.push(() => server.close());
  silenceFarmSsrPreTransformErrors(server);
  return { server, loads, errors, overlapped: () => overlapped };
}

const page =
  'import { a } from "./first.js"; import { b } from "./second.js"; export default a + b;';

describe("compiling a page's server imports ahead of its render", () => {
  it("compiles a module's imports together and loads each once", async () => {
    const { server, loads, overlapped } = await createPageServer({
      "page.js": page,
      "first.js": "export const a = 1;",
      "second.js": "export const b = 2;",
    });
    expect((await loadFarmDevModule(server, "/page.js")).default).toBe(3);
    expect(overlapped()).toBe(true);
    expect(loads.sort()).toEqual(["first.js", "second.js"]);
  });

  it("leaves a component that does not compile to the render that imports it", async () => {
    const { server, errors } = await createPageServer({
      "page.js": page,
      "first.js": "export const a = 1;",
      "second.js": "export const b = {{;",
    });
    await expect(loadFarmDevModule(server, "/page.js")).rejects.toThrow(/Transform failed|parse/i);
    expect(errors).toEqual([]);
  });

  it("keeps the app's own setting", () => {
    const preTransform = (config: UserConfig) =>
      getFarmSsrDevEnvironmentOptions(config).dev?.preTransformRequests;
    expect(preTransform({})).toBe(true);
    expect(preTransform({ server: { preTransformRequests: false } })).toBe(false);
    expect(
      preTransform({
        server: { preTransformRequests: false },
        environments: { ssr: { dev: { preTransformRequests: true } } },
      }),
    ).toBe(true);
  });

  it("is on for `farm dev` and left alone for a build", async () => {
    const config = farmPlugin({}).config as unknown as (
      user: UserConfig,
      env: { command: "serve" | "build"; mode: string },
    ) => UserConfig | Promise<UserConfig>;
    const dev = await config.call({} as never, {}, { command: "serve", mode: "development" });
    expect(dev.environments?.ssr?.dev?.preTransformRequests).toBe(true);
    const build = await config.call({} as never, {}, { command: "build", mode: "production" });
    expect(build.environments).toBeUndefined();
  });

  it("keeps Vite's report for files the app lists to warm up", async () => {
    const warmupRequest = vi.fn();
    const server = {
      config: { server: { warmup: { ssrFiles: ["./src/heavy.ts"] } } },
      environments: { ssr: { warmupRequest } },
    } as unknown as ViteDevServer;
    silenceFarmSsrPreTransformErrors(server);
    expect(server.environments.ssr.warmupRequest).toBe(warmupRequest);
  });
});
