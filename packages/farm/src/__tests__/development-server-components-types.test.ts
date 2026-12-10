// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startDevServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

// The RSC pipeline needs @vitejs/plugin-rsc and the app's React server packages. A plain Vite
// server stands in for it: the types come from Farm's dev server around it, not from the pipeline.
vi.mock("../rsc-pipeline", () => ({
  farmAppUsesRscPipeline: () => true,
  resolveFarmRscCheckConfig: async (config: unknown) => config,
  createFarmRscDevServer: async (
    _userConfig: unknown,
    options: { root: string; port?: number },
  ) => {
    const { createServer } = await import("vite");
    return createServer({
      root: options.root,
      configFile: false,
      appType: "custom",
      logLevel: "silent",
      server: { port: options.port, strictPort: true },
    });
  },
}));

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => {});
});

const page = "export default function Page() { return null; }\n";

async function write(file: string, text: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

async function read(file: string) {
  return fs.readFile(file, "utf8").catch(() => "");
}

describe("development server with serverComponents", () => {
  it.each([
    ["restarting on a config edit", true],
    ["started once", false],
  ])(
    "writes the route and API types as it starts and as routes change, %s",
    async (_name, restartOnConfigChange) => {
      const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-rsc-types-")));
      cleanups.push(() =>
        fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
      );
      await write(path.join(root, "package.json"), '{"private":true,"type":"module"}');
      await write(
        path.join(root, "farm.config.ts"),
        'export default { serverComponents: { mode: "rsc" } };\n',
      );
      await write(path.join(root, "src/app/page.tsx"), page);
      await write(path.join(root, "src/app/before/page.tsx"), page);

      const server = await startDevServer({ root }, await getAvailablePort(), {
        restartOnConfigChange,
      });
      cleanups.push(() => server.close());
      const routeTypes = path.join(root, "src/farm.d.ts");
      const apiClient = path.join(root, "src/lib/api.generated.ts");

      // A page that existed before the server started.
      await vi.waitFor(async () => expect(await read(routeTypes)).toContain('"/before"'), {
        timeout: 30_000,
      });

      const added = path.join(root, "src/app/added/page.tsx");
      await write(added, page);
      server.watcher.emit("add", added);
      await vi.waitFor(async () => expect(await read(routeTypes)).toContain('"/added"'), {
        timeout: 30_000,
      });

      const route = path.join(root, "src/app/api/hello/route.ts");
      await write(route, "export function GET() { return Response.json({ ok: true }); }\n");
      server.watcher.emit("add", route);
      await vi.waitFor(async () => expect(await read(apiClient)).toContain("/api/hello"), {
        timeout: 30_000,
      });

      await fs.rm(added);
      server.watcher.emit("unlink", added);
      await vi.waitFor(async () => expect(await read(routeTypes)).not.toContain('"/added"'), {
        timeout: 30_000,
      });
      expect(await read(routeTypes)).toContain('"/before"');
    },
    90_000,
  );
});
