// @vitest-environment node
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PluginOption } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startDevServer } from "../server/create-server";
import { logger } from "../utils";
import { getAvailablePort } from "./dev-server-port";

// The RSC pipeline needs @vitejs/plugin-rsc and the app's React server packages. A plain Vite
// server stands in for it here and serves the theme of the config it was created with. Like the
// pipeline's browser entry, it records whether src/client.ts existed when it was created.
vi.mock("../rsc-pipeline", () => ({
  farmAppUsesRscPipeline: () => true,
  resolveFarmRscCheckConfig: async (config: unknown) => config,
  createFarmRscDevServer: async (
    userConfig: { theme?: { default?: string } },
    options: { root: string; port?: number; plugins?: PluginOption[] },
  ) => {
    const { createServer } = await import("vite");
    return createServer({
      root: options.root,
      configFile: false,
      appType: "custom",
      logLevel: "silent",
      server: { port: options.port, strictPort: true },
      plugins: [
        ...(options.plugins ?? []),
        {
          name: "test:rsc-theme",
          configureServer(server) {
            const appClient = existsSync(path.join(options.root, "src", "client.ts"));
            server.middlewares.use((_req, res) => {
              res.setHeader("x-app-client", String(appClient));
              res.end(String(userConfig.theme?.default));
            });
          },
        },
      ],
    });
  },
}));

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => {});
  vi.restoreAllMocks();
});

const config = (theme: string) =>
  `export default { serverComponents: { mode: "rsc" }, theme: { default: ${JSON.stringify(theme)} } };\n`;

type DevServer = Awaited<ReturnType<typeof startDevServer>>;

async function start(files: Record<string, string>) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-rsc-restart-")));
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  );
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(root, name), text);

  const port = await getAvailablePort();
  const restarts: DevServer[] = [];
  const server = await startDevServer({ root }, port, {
    restartOnConfigChange: true,
    onRestart: (next) => restarts.push(next),
  });
  cleanups.push(() => (restarts.at(-1) ?? server).close());
  const theme = async () => (await fetch(`http://localhost:${port}/`)).text();
  return { root, server, restarts, theme, port };
}

describe("development server with serverComponents on a Farm config edit", () => {
  it("restarts on the same port and serves the edited config", async () => {
    const { root, server, restarts, theme } = await start({ "farm.config.ts": config("dark") });
    expect(await theme()).toBe("dark");

    const file = path.join(root, "farm.config.ts");
    await fs.writeFile(file, config("light"));
    // Reported as chokidar would: it can drop a second write to one file within its throttle.
    server.watcher.emit("change", file);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });

    expect(restarts[0]).not.toBe(server);
    expect(await theme()).toBe("light");
  }, 90_000);

  it("restarts for an edit to a module the config imports", async () => {
    const { root, server, restarts, theme } = await start({
      "theme.ts": 'export const theme = "dark";\n',
      "farm.config.ts":
        'import { theme } from "./theme";\nexport default { serverComponents: { mode: "rsc" }, theme: { default: theme } };\n',
    });
    expect(await theme()).toBe("dark");

    const file = path.join(root, "theme.ts");
    await fs.writeFile(file, 'export const theme = "light";\n');
    server.watcher.emit("change", file);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
  }, 90_000);

  it("restarts when src/client.ts is created or deleted, not when it is edited", async () => {
    const infos: string[] = [];
    vi.spyOn(logger, "info").mockImplementation((...args: unknown[]) => {
      infos.push(args.map(String).join(" "));
    });
    const { root, server, restarts, port } = await start({ "farm.config.ts": config("dark") });
    const appClient = async () =>
      (await fetch(`http://localhost:${port}/`)).headers.get("x-app-client");
    expect(await appClient()).toBe("false");

    const file = path.join(root, "src", "client.ts");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "export default { setup() {} };\n");
    server.watcher.emit("add", file);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await appClient()).toBe("true");

    // The entry imports the file, so the running server applies an edit as a module update.
    await fs.writeFile(file, "export default { setup() { return 1; } };\n");
    restarts[0]!.watcher.emit("change", file);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(restarts).toHaveLength(1);
    expect(infos.filter((info) => info.includes("Restarting the dev server"))).toHaveLength(1);

    // The page loaded the file from the server the delete restarts. That server sends the page no
    // reload of its own: the page would load again while no server listens.
    await restarts[0]!.environments.client.transformRequest("/src/client.ts");
    const send = vi.spyOn(restarts[0]!.environments.client.hot, "send");
    await fs.rm(file);
    restarts[0]!.watcher.emit("unlink", file);
    await vi.waitFor(() => expect(restarts).toHaveLength(2), { timeout: 30_000 });
    expect(await appClient()).toBe("false");
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "full-reload" }));
  }, 90_000);
});
