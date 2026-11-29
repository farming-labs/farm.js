// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig, type FarmUserConfig } from "../config";
import type { FarmVercelRoute } from "../nitro/vercel-assets";
import { logger } from "../utils";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function buildVercelApp(files: Record<string, string>, userConfig: FarmUserConfig = {}) {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-vercel-static-not-found-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  const write = async (relativePath: string, source: string) => {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  };
  await write("package.json", '{"type":"module","private":true}');
  await write(
    "src/app/layout.tsx",
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  );
  await write("src/app/page.tsx", "export default function Home() { return <main>home</main>; }");
  for (const [relativePath, source] of Object.entries(files)) await write(relativePath, source);

  const info = vi.spyOn(logger, "info");
  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      telemetry: false,
      deploy: { target: "vercel" },
      ...userConfig,
      experimental: { staticNotFound: true, ...userConfig.experimental },
    },
    "production",
  );
  await build(config, { root, preset: "vercel" });
  const outputDir = path.resolve(root, config.deploy.outputDir);
  const { routes } = JSON.parse(await fs.readFile(path.join(outputDir, "config.json"), "utf8")) as {
    routes: FarmVercelRoute[];
  };
  const logs = info.mock.calls.map(([message]) => String(message));
  return { root, outputDir, routes, logs };
}

// Where Vercel's routing sends a request that no static file answers: the first route after
// the filesystem handler whose `src` (matched without regard to case) and conditions match.
function routeAfterFilesystem(routes: FarmVercelRoute[], pathname: string, accept = "text/html") {
  const filesystem = routes.findIndex((route) => route.handle === "filesystem");
  return routes.slice(filesystem + 1).find((route) => {
    if (!route.src || !new RegExp(`^${route.src}$`, "i").test(pathname)) return false;
    return (route.has ?? []).every(
      (condition) => !condition.value || new RegExp(`^${condition.value}$`, "i").test(accept),
    );
  });
}

describe("experimental.staticNotFound on Vercel", () => {
  it("serves the built not-found page to a URL no route answers", async () => {
    const { outputDir, routes, logs } = await buildVercelApp(
      {
        "src/app/not-found.tsx":
          "export default function NotFound() { return <main>custom missing page</main>; }",
        "src/app/blog/[slug]/page.tsx":
          "export default function Post({ params }) { return <main>post {params.slug}</main>; }",
        "src/app/api/hello/route.ts":
          'export function GET() { return Response.json({ hello: "world" }); }',
        "src/app/dashboard/middleware.ts":
          "export default function middleware() { return Response.redirect(new URL('https://farm.test/login')); }",
      },
      {
        redirects: [{ source: "/old/:slug", destination: "/blog/:slug", permanent: true }],
        server: { health: { livenessPath: "/healthz", readinessPath: "/readyz" } },
      },
    );

    expect(logs).toContain("📄 Serving the not-found page as a file to missing URLs");
    const notFoundHtml = await fs.readFile(path.join(outputDir, "static", "404.html"), "utf8");
    expect(notFoundHtml).toContain("custom missing page");
    expect(routes.at(-1)).toEqual({ src: "/.*", dest: "/404.html", status: 404 });

    for (const pathname of [
      "/",
      "/blog/hello",
      "/blog/hello/",
      "/api/hello",
      "/api/anything/else",
      "/old/post",
      "/dashboard",
      "/dashboard/settings",
      "/healthz",
      "/readyz",
      "/robots.txt",
      "/sitemap.xml",
      "/llms.txt",
      "/mcp",
      "/_farm/image",
      "/.well-known/farmjs.json",
      "/missing.md",
      "/blog/a/b.md",
    ]) {
      expect(routeAfterFilesystem(routes, pathname)?.dest, pathname).toBe("/__nitro");
    }
    for (const pathname of ["/wp-login.php", "/.env", "/blog/a/b", "/oldish", "/missing"]) {
      expect(routeAfterFilesystem(routes, pathname)?.dest, pathname).toBe("/404.html");
    }
    // Agents still get the server's Markdown 404.
    expect(routeAfterFilesystem(routes, "/missing", "text/markdown")?.dest).toBe("/__nitro");

    const { default: handler } = await import(
      /* @vite-ignore */ pathToFileURL(
        path.join(outputDir, "functions", "__nitro.func", "index.mjs"),
      ).href
    );
    const markdown = await handler.fetch(
      new Request("https://farm.test/missing", { headers: { accept: "text/markdown" } }),
    );
    expect(markdown.status).toBe(404);
    expect(markdown.headers.get("content-type")).toContain("text/markdown");
  }, 180_000);

  it("sends paths that routes.ts gives API routes outside /api to the server", async () => {
    const { outputDir, routes, logs } = await buildVercelApp({
      "src/routes.ts": `import { defineRoutes } from "@farm.js/core";
export default defineRoutes(({ api }) => [
  api("/r/[item]", { GET: (request) => Response.json({ item: new URL(request.url).pathname }) }),
  api("/feed.xml", { GET: () => new Response("<rss />", { headers: { "content-type": "application/xml" } }) }),
]);`,
    });

    expect(logs).toContain("📄 Serving the not-found page as a file to missing URLs");
    for (const pathname of ["/r/button.json", "/r/button.json/", "/feed.xml"]) {
      expect(routeAfterFilesystem(routes, pathname)?.dest, pathname).toBe("/__nitro");
    }
    for (const pathname of ["/r", "/r/a/b", "/feed.xml.bak"]) {
      expect(routeAfterFilesystem(routes, pathname)?.dest, pathname).toBe("/404.html");
    }

    const { default: handler } = await import(
      /* @vite-ignore */ pathToFileURL(
        path.join(outputDir, "functions", "__nitro.func", "index.mjs"),
      ).href
    );
    const item = await handler.fetch(new Request("https://farm.test/r/button.json"));
    expect(item.status).toBe(200);
    expect(await item.json()).toEqual({ item: "/r/button.json" });
  }, 180_000);

  it("keeps missing URLs on the server when routes.ts gives an API route every path", async () => {
    const { routes, logs } = await buildVercelApp({
      "src/routes.ts": `import { defineRoutes } from "@farm.js/core";
export default defineRoutes(({ api }) => [
  api("/[...path]", { GET: () => new Response("proxied") }),
]);`,
    });

    expect(logs).toContain(
      "↪ Keeping missing URLs server-handled: experimental.staticNotFound is off because the API route `/[...path]` answers every path",
    );
    expect(routes.at(-1)).toEqual({ src: "/(.*)", dest: "/__nitro" });
  }, 180_000);

  it("writes the not-found page below the base path", async () => {
    const { outputDir, routes, logs } = await buildVercelApp(
      {
        "src/app/not-found.tsx":
          "export default function NotFound() { return <main>custom missing page</main>; }",
      },
      { basePath: "/app" },
    );

    expect(logs).toContain("📄 Serving the not-found page as a file to missing URLs");
    const notFoundHtml = await fs.readFile(
      path.join(outputDir, "static", "app", "404.html"),
      "utf8",
    );
    expect(notFoundHtml).toContain("custom missing page");
    expect(routes.at(-1)).toEqual({ src: "/.*", dest: "/app/404.html", status: 404 });
    for (const pathname of ["/app", "/app/", "/", "/api/x", "/app/mcp"]) {
      expect(routeAfterFilesystem(routes, pathname)?.dest, pathname).toBe("/__nitro");
    }
    expect(routeAfterFilesystem(routes, "/app/missing")?.dest).toBe("/app/404.html");
  }, 180_000);

  it("keeps missing URLs on the server when the not-found page reads cookies", async () => {
    const { outputDir, routes, logs } = await buildVercelApp({
      "src/app/not-found.tsx": `import { cookies } from "@farm.js/core/headers";
export default function NotFound() {
  return <main>missing for {cookies().get("user")?.value ?? "anonymous"}</main>;
}`,
    });

    expect(logs).toContain(
      "↪ Keeping missing URLs server-handled: experimental.staticNotFound is off because the not-found page reads cookies or headers",
    );
    await expect(fs.access(path.join(outputDir, "static", "404.html"))).rejects.toThrow();
    expect(routes.at(-1)).toEqual({ src: "/(.*)", dest: "/__nitro" });
  }, 180_000);

  it("keeps missing URLs on the server when a rewrite may match any path", async () => {
    const { routes, logs } = await buildVercelApp(
      {},
      { rewrites: [{ source: "/:path*", destination: "https://legacy.farm.test/:path*" }] },
    );

    expect(logs).toContain(
      "↪ Keeping missing URLs server-handled: experimental.staticNotFound is off because the rewrite source `/:path*` may match any path",
    );
    expect(routes.at(-1)).toEqual({ src: "/(.*)", dest: "/__nitro" });
  }, 180_000);
});
