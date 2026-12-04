// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startDevServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

// The RSC pipeline needs @vitejs/plugin-rsc and the app's React server packages. A plain Vite
// server stands in for it here and serves the theme of the config it was created with.
vi.mock("../rsc-pipeline", () => ({
  farmAppUsesRscPipeline: () => true,
  resolveFarmRscCheckConfig: async (config: unknown) => config,
  createFarmRscDevServer: async (
    userConfig: { theme?: { default?: string } },
    options: { root: string; port?: number },
  ) => {
    const { createServer } = await import("vite");
    return createServer({
      root: options.root,
      configFile: false,
      appType: "custom",
      logLevel: "silent",
      server: { port: options.port, strictPort: true },
      plugins: [
        {
          name: "test:rsc-theme",
          configureServer(server) {
            server.middlewares.use((_req, res) => res.end(String(userConfig.theme?.default)));
          },
        },
      ],
    });
  },
}));

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => {});
});

const config = (theme: string) =>
  `export default { serverComponents: { mode: "rsc" }, theme: { default: ${JSON.stringify(theme)} } };\n`;

describe("development server with serverComponents on a Farm config edit", () => {
  it("restarts on the same port and serves the edited config", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-rsc-restart-")));
    cleanups.push(() =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    );
    await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
    const file = path.join(root, "farm.config.ts");
    await fs.writeFile(file, config("dark"));

    const port = await getAvailablePort();
    type DevServer = Awaited<ReturnType<typeof startDevServer>>;
    const restarts: DevServer[] = [];
    const server = await startDevServer({ root }, port, {
      restartOnConfigChange: true,
      onRestart: (next) => restarts.push(next),
    });
    cleanups.push(() => (restarts.at(-1) ?? server).close());
    const theme = async () => (await fetch(`http://localhost:${port}/`)).text();
    expect(await theme()).toBe("dark");

    await fs.writeFile(file, config("light"));
    // Reported as chokidar would: it can drop a second write to one file within its throttle.
    server.watcher.emit("change", file);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });

    expect(restarts[0]).not.toBe(server);
    expect(await theme()).toBe("light");
  }, 90_000);
});
