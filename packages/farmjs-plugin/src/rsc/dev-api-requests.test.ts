import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import viteRsc from "@vitejs/plugin-rsc";
import { createServer, type ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { defineConfig } from "./index.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Waits for Vite to pre-bundle what it found so far. A server closed before that removes the files
 * the bundler is still writing, which rejects outside of any test.
 */
async function prebundled(server: ViteDevServer): Promise<void> {
  for (const { depsOptimizer } of Object.values(server.environments)) {
    await depsOptimizer?.scanProcessing;
    const found = Object.values(depsOptimizer?.metadata.discovered ?? {});
    await Promise.all(found.map((dependency) => dependency.processing));
  }
}

/**
 * `farm dev` of an RSC app, on a real Vite server configured as `farm dev` configures it. The
 * requests here belong to the app's API, so Farm.js answers them as in production, not Vite.
 */
describe("API requests under farm dev of an RSC app", () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function startDevServer(
    options: { basePath?: string; server?: Record<string, unknown> } = {},
  ): Promise<{ origin: string; server: ViteDevServer }> {
    const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-dev-api-requests-"));
    // Vite can still write its dependency cache for a moment after the server closed.
    cleanups.push(() =>
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    );
    const write = (file: string, source: string) => {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, source);
    };
    write("package.json", JSON.stringify({ name: "api-requests", private: true, type: "module" }));
    write("public/data.json", "{}");
    write(
      "src/app/layout.tsx",
      "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
    );
    write("src/app/page.tsx", "export default function Page() { return <main>Home</main>; }");
    write(
      "src/app/api/open/route.ts",
      `const headers = { "access-control-allow-origin": "https://client.example", "x-own": "1" };
export const OPTIONS = () => new Response(null, { status: 204, headers });
export const GET = () => Response.json({ ok: true }, { headers });`,
    );
    write("src/app/api/closed/route.ts", "export const GET = () => Response.json({ ok: true });");
    for (const packageName of [
      "@farm.js/core",
      "@vitejs/plugin-rsc",
      "better-call",
      "react",
      "react-dom",
      "react-server-dom-webpack",
      "rsc-html-stream",
      "vite",
    ]) {
      const source = [
        path.join(packageRoot, "node_modules", packageName),
        path.resolve(packageRoot, "../../examples/rsc-demo/node_modules", packageName),
      ].find((candidate) => existsSync(candidate));
      if (!source) throw new Error(`Missing fixture dependency: ${packageName}`);
      const target = path.join(root, "node_modules", packageName);
      mkdirSync(path.dirname(target), { recursive: true });
      symlinkSync(realpathSync(source), target, process.platform === "win32" ? "junction" : "dir");
    }

    const config = defineConfig({
      srcDir: "src",
      ...(options.basePath ? { basePath: options.basePath } : {}),
      plugins: viteRsc({
        serverHandler: false,
        entries: {
          rsc: "./.farm/rsc-entries/entry.rsc.tsx",
          ssr: "./.farm/rsc-entries/entry.ssr.tsx",
          client: "./.farm/rsc-entries/entry.browser.tsx",
        },
      }),
    });
    const server = await createServer({
      ...config,
      root,
      configFile: false,
      logLevel: "silent",
      customLogger: undefined,
      server: { ...config.server, ...options.server, host: "127.0.0.1", port: 0 },
    } as never);
    cleanups.push(async () => {
      await prebundled(server);
      await server.close();
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address !== "object") throw new Error("Dev server did not listen");
    return { origin: `http://127.0.0.1:${address.port}`, server };
  }

  const preflight = (origin: string) => ({
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "GET" },
  });

  it("runs a route's OPTIONS handler and answers 405 without one", async () => {
    const { origin } = await startDevServer();

    const own = await fetch(`${origin}/api/open`, preflight("https://client.example"));
    expect(own.status).toBe(204);
    expect(own.headers.get("x-own")).toBe("1");
    expect(own.headers.get("access-control-allow-origin")).toBe("https://client.example");
    expect(own.headers.get("access-control-allow-methods")).toBeNull();

    const none = await fetch(`${origin}/api/closed`, preflight("https://client.example"));
    expect(none.status).toBe(405);
    expect(none.headers.get("allow")).toBe("GET, HEAD");
  }, 60_000);

  it("adds no CORS header that production does not send", async () => {
    const { origin } = await startDevServer();
    const headers = { origin: "http://localhost:4100" };

    for (const pathname of ["/api/closed", "/api/missing", "/"]) {
      const response = await fetch(origin + pathname, { headers });
      expect(response.headers.get("access-control-allow-origin"), pathname).toBeNull();
      await response.body?.cancel();
    }
  }, 60_000);

  it("answers an unknown API route with JSON", async () => {
    const { origin } = await startDevServer();

    for (const method of ["GET", "POST"]) {
      const response = await fetch(`${origin}/api/missing`, { method });
      expect(response.status, method).toBe(404);
      expect(await response.json(), method).toEqual({
        error: "API route not found",
        pathname: "/api/missing",
      });
    }
  }, 60_000);

  it.each(["", "/console"])(
    "keeps Vite's CORS policy on the files Vite serves (basePath %j)",
    async (basePath) => {
      const { origin, server } = await startDevServer(basePath ? { basePath } : {});
      const base = server.config.base.replace(/\/$/, "");

      for (const pathname of ["/@vite/client", "/src/app/page.tsx", "/data.json"]) {
        const local = await fetch(origin + base + pathname, {
          headers: { origin: "http://localhost:4100" },
        });
        expect(local.status, pathname).toBe(200);
        expect(local.headers.get("access-control-allow-origin"), pathname).toBe(
          "http://localhost:4100",
        );
        await local.body?.cancel();

        const foreign = await fetch(origin + base + pathname, {
          headers: { origin: "https://client.example" },
        });
        expect(foreign.headers.get("access-control-allow-origin"), pathname).toBeNull();
        await foreign.body?.cancel();
      }
      const modulePreflight = await fetch(
        `${origin}${base}/@vite/client`,
        preflight("http://localhost:4100"),
      );
      expect(modulePreflight.status).toBe(204);
      expect(modulePreflight.headers.get("access-control-allow-origin")).toBe(
        "http://localhost:4100",
      );
    },
    60_000,
  );

  it("leaves an app's own vite.server.cors to Vite", async () => {
    const { origin } = await startDevServer({
      server: { cors: { origin: "https://client.example" } },
    });
    const response = await fetch(`${origin}/api/closed`, {
      headers: { origin: "https://client.example" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://client.example");
  }, 60_000);
});
