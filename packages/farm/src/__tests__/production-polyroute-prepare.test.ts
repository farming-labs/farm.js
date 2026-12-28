// @vitest-environment node

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { getAvailablePort } from "./dev-server-port";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...temporaryRoots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  temporaryRoots.clear();
});

async function writeModule(root: string, relativePath: string, source: string): Promise<void> {
  const filePath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, source);
}

// The module shape Polyroute gives a route file: the route object as the default export, and
// its `fetch` for each method. Each route says how often `prepare()` ran before it answered.
function polyrouteModule(prepare: string | null): string {
  return `let prepared = 0;
const route = {
  route: "route",
  fetch: async () => Response.json({ prepared }),${
    prepare === null
      ? ""
      : `
  prepare: async () => {
    prepared++;
    ${prepare}
  },`
  }
};
export default route;
export const fetch = route.fetch;
export const GET = route.fetch;`;
}

/** Build a `node-server` app whose Polyroute route files load as the given modules. */
async function buildApp(
  modules: Record<string, string>,
  files: Record<string, string> = {},
): Promise<string> {
  // Inside the package so the fixture resolves the framework through the workspace.
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-polyroute-prepare-"));
  temporaryRoots.add(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  for (const file of Object.keys(modules)) {
    await writeModule(root, path.posix.join("src/app", file), "// loaded by the fixture plugin");
  }
  for (const [file, source] of Object.entries(files)) {
    await writeModule(root, path.posix.join("src/app", file), source);
  }
  const config = await resolveConfig(
    {
      root,
      renderer: false,
      vite: {
        plugins: [
          {
            name: "polyroute",
            enforce: "pre",
            load(id) {
              const file = Object.keys(modules).find((name) => id.endsWith(`/src/app/${name}`));
              return file === undefined ? undefined : modules[file];
            },
          },
        ],
      },
    },
    "production",
  );
  await build(config, { root, preset: "node-server" });
  return path.join(root, ".farm/.output/server");
}

describe("Polyroute routes in a production server", () => {
  it("prepares each route before the server listens", async () => {
    const serverDir = await buildApp(
      {
        "api/rust/route.rs": polyrouteModule(""),
        "api/go/route.go": polyrouteModule('throw new Error("no memory left");'),
        "api/python/route.py": polyrouteModule(""),
        "api/blood/route.blood": polyrouteModule(""),
        // A Polyroute release from before prepare().
        "api/older/route.rs": polyrouteModule(null),
      },
      {
        "api/typescript/route.ts": `export function GET() { return Response.json({ ok: true }); }`,
      },
    );

    const server = await startProductionServer(serverDir);
    try {
      const read = async (pathname: string) => {
        const response = await fetch(server.origin + pathname);
        expect(response.status, pathname).toBe(200);
        return response.json();
      };
      await expect(read("/api/rust")).resolves.toEqual({ prepared: 1 });
      await expect(read("/api/python")).resolves.toEqual({ prepared: 1 });
      await expect(read("/api/blood")).resolves.toEqual({ prepared: 1 });
      // A failed prepare() doesn't stop the server. The route starts on its first request.
      await expect(read("/api/go")).resolves.toEqual({ prepared: 1 });
      expect(server.output()).toContain(
        "[Farm] Couldn't prepare route /api/go before listening; its first request will try again:",
      );
      expect(server.output()).toContain("no memory left");
      // A Polyroute release without prepare() still serves.
      await expect(read("/api/older")).resolves.toEqual({ prepared: 0 });
      await expect(read("/api/typescript")).resolves.toEqual({ ok: true });
    } finally {
      await server.stop();
    }
  }, 180_000);

  // Windows has no POSIX signals: child.kill("SIGTERM") maps to TerminateProcess, so the
  // graceful path never runs there.
  it("stops when a shutdown signal arrives while a route prepares", async (ctx) => {
    if (process.platform === "win32") ctx.skip();
    const serverDir = await buildApp({
      "api/rust/route.rs": polyrouteModule(
        'console.log("route:preparing");\n    await new Promise(() => setInterval(() => {}, 1_000));',
      ),
    });

    const server = spawn(process.execPath, [path.join(serverDir, "index.mjs")], {
      cwd: serverDir,
      env: { ...process.env, HOST: "127.0.0.1", PORT: String(await getAvailablePort()) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      server.once("exit", (code, signal) => resolve({ code, signal })),
    );
    try {
      await new Promise<void>((resolve, reject) => {
        const onData = (chunk: Buffer) => {
          output += chunk;
          if (output.includes("route:preparing")) resolve();
        };
        server.stdout.on("data", onData);
        server.stderr.on("data", onData);
        void exited.then(() => reject(new Error(`The server exited during startup:\n${output}`)));
      });

      server.kill("SIGTERM");
      const exit = await Promise.race([
        exited,
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error(`The server didn't stop:\n${output}`)), 5_000),
        ),
      ]);
      expect(exit).toEqual({ code: 0, signal: null });
      expect(output).not.toContain("Listening on");
    } finally {
      if (server.exitCode === null) server.kill("SIGKILL");
    }
  }, 180_000);
});
