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
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeViteDevServer } from "../../../farm/src/server/dev-lifecycle";
import { defineConfig, type FarmRscConfig } from "./index.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * `farm dev` of an RSC app, on a real Vite server configured as `farm dev` configures it. The
 * requests here belong to the app's API, so Farm.js answers them as in production, not Vite.
 */
describe("API requests under farm dev of an RSC app", () => {
  const cleanups: Array<() => unknown> = [];
  async function cleanUpFixture() {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  }
  afterEach(cleanUpFixture);

  type ServerOptions = {
    basePath?: string;
    middleware?: FarmRscConfig["middleware"];
    server?: Record<string, unknown>;
    files?: Record<string, string>;
  };

  function writeFixtureFile(root: string, file: string, source: string) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, source);
  }

  async function createDevServer(options: ServerOptions = {}): Promise<ViteDevServer> {
    const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-dev-api-requests-"));
    cleanups.push(() =>
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    );
    const write = (file: string, source: string) => writeFixtureFile(root, file, source);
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
    for (const [file, source] of Object.entries(options.files ?? {})) write(file, source);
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
      ...(options.middleware ? { middleware: options.middleware } : {}),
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
    // Vite can remove the optimizer's cache directory while vite-rsc-metafile is still writing.
    cleanups.push(() => closeViteDevServer(server, () => server.close()));
    return server;
  }

  async function startDevServer(options?: ServerOptions) {
    const server = await createDevServer(options);
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address !== "object") throw new Error("Dev server did not listen");
    const write = (file: string, source: string) =>
      writeFixtureFile(server.config.root, file, source);
    return { origin: `http://127.0.0.1:${address.port}`, server, write };
  }

  const preflight = (origin: string) => ({
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "GET" },
  });

  it("finishes client dependency optimization before removing the RSC fixture", async () => {
    const server = await createDevServer();
    const optimizer = server.environments.client.depsOptimizer!;
    await optimizer.init();
    // The scan starts the bundle, but no browser request is waiting for its files.
    await optimizer.scanProcessing;
    await cleanUpFixture();
    expect(optimizer.metadata.optimized).toHaveProperty("react");
    expect(existsSync(server.config.root)).toBe(false);
  }, 60_000);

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

  it("shares the app's modules between API routes and pages", async () => {
    const { origin } = await startDevServer({
      files: {
        "src/lib/store.ts": "export const items: string[] = [];",
        "src/app/api/items/route.ts": `import { items } from "../../../lib/store";
export async function POST(request) { items.push(await request.text()); return Response.json(items); }`,
        "src/app/page.tsx": `import { items } from "../lib/store";
export default function Page() { return <main>{"Items: " + items.join(",")}</main>; }`,
      },
    });

    expect(await (await fetch(`${origin}/`)).text()).toContain("Items: <");
    await fetch(`${origin}/api/items`, { method: "POST", body: "first" });
    const added = await fetch(`${origin}/api/items`, { method: "POST", body: "second" });
    expect(await added.json()).toEqual(["first", "second"]);
    expect(await (await fetch(`${origin}/`)).text()).toContain("Items: first,second");
  }, 60_000);

  it("runs middleware for API requests as for pages, once", async () => {
    const { origin } = await startDevServer({
      files: {
        "src/app/middleware.ts": `import { notFound, redirect } from "@farm.js/core/navigation";
export function middleware(request, context) {
  context.set("user", "ada");
  context.cookies.set("seen", "1");
  if (context.pathname === "/api/private") redirect("/login");
  if (context.pathname === "/api/hidden") notFound();
  if (context.pathname === "/api/broken") throw new Error("private middleware failure");
}`,
        "src/app/api/user/route.ts": `import { getMiddlewareContext } from "@farm.js/core/middleware";
export const GET = () => Response.json({ user: getMiddlewareContext().get("user") ?? null });`,
      },
    });
    const get = (pathname: string) => fetch(origin + pathname, { redirect: "manual" });

    const user = await get("/api/user");
    expect(await user.json()).toEqual({ user: "ada" });
    const redirected = await get("/api/private");
    expect(redirected.status).toBe(307);
    expect(redirected.headers.get("location")).toBe("/login");
    expect((await get("/api/hidden")).status).toBe(404);
    const broken = await get("/api/broken");
    expect(broken.status).toBe(500);
    expect(await broken.json()).toEqual({ error: "Internal Server Error" });
    for (const pathname of ["/api/user", "/api/missing"]) {
      const cookies = (await get(pathname)).headers.getSetCookie();
      expect(
        cookies.filter((cookie) => cookie.startsWith("seen=")),
        pathname,
      ).toHaveLength(1);
    }
  }, 60_000);

  it("guards API requests with config and file middleware in an app with a basePath", async () => {
    const { origin } = await startDevServer({
      basePath: "/console",
      // As `farm dev` passes the config below on.
      middleware: {
        matcher: "/api/admin/:path*",
        handler: () => new Response("Unauthorized", { status: 401 }),
      },
      files: {
        "farm.config.ts": `export default {
  middleware: {
    matcher: "/api/admin/:path*",
    handler: () => new Response("Unauthorized", { status: 401 }),
  },
};`,
        "src/app/api/admin/users/route.ts": "export const GET = () => Response.json(['ada']);",
        "src/app/api/team/middleware.ts": `export function middleware(request, context) {
  return new Response(context.pathname + " " + context.routePathname, { status: 403 });
}`,
        "src/app/api/team/route.ts": "export const GET = () => Response.json(['ada']);",
      },
    });

    for (const pathname of ["/console/api/admin/users", "/api/admin/users"]) {
      expect((await fetch(origin + pathname)).status, pathname).toBe(401);
    }
    for (const pathname of ["/console/api/team", "/api/team"]) {
      const team = await fetch(origin + pathname);
      expect(team.status, pathname).toBe(403);
      expect(await team.text()).toBe(`${pathname} /api/team`);
    }
    // API routes answer at api.basePath, which a basePath does not move.
    expect((await fetch(`${origin}/api/closed`)).status).toBe(200);
  }, 60_000);

  it("accepts a POST from another origin on an API route outside /api", async () => {
    const { origin } = await startDevServer({
      files: {
        "src/routes.ts": `import { createEndpoint } from "@farm.js/core/api";
export const paid = createEndpoint("/hooks/paid", { method: "POST" }, async () => Response.json({ ok: true }));`,
      },
    });
    const response = await fetch(`${origin}/hooks/paid`, {
      method: "POST",
      headers: { origin: "https://pay.example" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  }, 60_000);

  it("answers again once a file that failed to load is fixed", async () => {
    const { origin, server, write } = await startDevServer({ server: { watch: null } });
    const file = "src/app/api/closed/route.ts";
    const statusBecomes = (status: number) =>
      vi.waitFor(
        async () => {
          const response = await fetch(`${origin}/api/closed`);
          expect(response.status).toBe(status);
          return response.json();
        },
        { timeout: 10_000, interval: 5 },
      );

    await statusBecomes(200);
    // File watchers can coalesce rapid saves. Report the broken edit, then require the
    // failed module to reload on request even without a second event for the fix.
    for (let version = 1; version <= 4; version++) {
      write(file, `throw new Error("version ${version}"); export const GET = () => {};`);
      server.watcher.emit("change", path.join(server.config.root, file));
      expect(await statusBecomes(500)).toEqual({ error: "Internal Server Error" });
      write(file, `export const GET = () => Response.json({ version: ${version} });`);
      expect(await statusBecomes(200)).toEqual({ version });
    }
  }, 90_000);

  it("runs each save while requests keep coming", async () => {
    const { origin, server, write } = await startDevServer({ server: { watch: null } });
    const file = "src/app/api/closed/route.ts";
    // One event for each save, whatever the operating system reports.
    const save = (source: string) => {
      write(file, source);
      server.watcher.emit("change", path.join(server.config.root, file));
    };
    const read = async () => {
      const response = await fetch(`${origin}/api/closed`);
      return `${response.status} ${await response.text()}`;
    };
    const answers = (expected: string) =>
      vi.waitFor(async () => expect(await read()).toBe(expected), { timeout: 5_000, interval: 5 });
    await answers('200 {"ok":true}');

    const pending = new Set<Promise<unknown>>();
    const requests = setInterval(() => {
      if (pending.size > 6) return;
      const request = read().finally(() => pending.delete(request));
      pending.add(request);
    }, 5);
    try {
      for (let version = 1; version <= 20; version++) {
        save(`throw new Error("version ${version}"); export const GET = () => {};`);
        await answers('500 {"error":"Internal Server Error"}');
        save(`export const GET = () => Response.json({ version: ${version} });`);
        await answers(`200 {"version":${version}}`);
      }
    } finally {
      clearInterval(requests);
      await Promise.all(pending);
    }
  }, 120_000);
});
