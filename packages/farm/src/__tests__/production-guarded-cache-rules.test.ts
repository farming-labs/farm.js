// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer, type ProductionServer } from "./production-server";

// A swr or cache route rule hands Farm.js a request without its cookies or headers, and lets
// visitors who arrive together share one answer. Neither suits a path middleware guards: a
// guard reading a session cookie refused everyone, and no two visitors may share its answer.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const FILES: Record<string, string> = {
  "package.json": '{"type":"module","private":true}',
  "farm.config.ts": `
import { defineConfig } from "@farm.js/core";

const signedIn = (request) => /(?:^|; )session=ann(?:;|$)/.test(request.headers.get("cookie") ?? "");
const requireSession = (ctx, next) => (signedIn(ctx.request) ? next() : ctx.redirect("/login"));

export default defineConfig({
  srcDir: "src",
  telemetry: false,
  images: { provider: "none" },
  routeRules: {
    "/account": { swr: 60 },
    "/files/**": { swr: 60 },
    "/first-only": { swr: 60 },
    "/shortcut": { swr: 60 },
    "/api/account": { swr: 60 },
    "/open": { swr: 60 },
    "/logged": { swr: 60 },
  },
  middleware: [
    { matcher: ["/account", "/inner", "/api/account"], handler: requireSession },
    {
      // Decides on something other than a header, as an IP allowlist does.
      matcher: "/first-only",
      handler(ctx) {
        globalThis.__guardCalls = (globalThis.__guardCalls ?? 0) + 1;
        if (globalThis.__guardCalls > 1) return ctx.text("REFUSED", 403);
      },
    },
    { matcher: "/shortcut", cache: "public", handler: (ctx) => ctx.rewrite("/inner") },
    { matcher: "/logged", cache: "public", handler() {} },
  ],
});
`,
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/files/middleware.ts": `
export function middleware(request) {
  if (!/session=ann/.test(request.headers.get("cookie") ?? "")) {
    return Response.redirect(new URL("/login", request.url), 308);
  }
}`,
  // Renders until /api/release answers, so another visitor can arrive while it does.
  "src/app/first-only/page.tsx": `
export default async function Page() {
  await new Promise((resolve) => { globalThis.__releaseFirst = resolve; });
  return <main>FIRST-VISITOR</main>;
}`,
  "src/app/api/release/route.ts": `
export function GET(request) {
  const waiting = Boolean(globalThis.__releaseFirst);
  if (new URL(request.url).searchParams.has("now")) globalThis.__releaseFirst?.();
  return Response.json({ waiting });
}`,
  "src/app/api/account/route.ts": `
export const GET = () => Response.json({ secret: "ACCOUNT-DATA" });`,
};

const page = (name: string) =>
  `export default function Page() { return <main>PAGE-${name}-{String(Math.random())}</main>; }`;
for (const name of ["account", "inner", "files", "files/deep", "open", "logged"]) {
  FILES[`src/app/${name}/page.tsx`] = page(name);
}

const INTEGRATION_FILES: Record<string, string> = {
  "package.json": FILES["package.json"],
  "src/app/layout.tsx": FILES["src/app/layout.tsx"],
  "src/app/team/page.tsx": page("team"),
  "farm.config.ts": `
import { defineConfig } from "@farm.js/core";
import { defineIntegration } from "@farm.js/core/integrations";

export default defineConfig({
  srcDir: "src",
  telemetry: false,
  images: { provider: "none" },
  routeRules: { "/team": { swr: 60 } },
  integrations: {
    team: defineIntegration({
      category: "auth",
      type: "team",
      middleware: [
        {
          matcher: "/team",
          handler(request) {
            if (!/session=ann/.test(request.headers.get("cookie") ?? "")) {
              return new Response("TEAM-ONLY", { status: 403 });
            }
          },
        },
      ],
    }),
  },
});
`,
};

const roots: string[] = [];

// Serves the function Vercel runs for every request, one at a time or together.
const VERCEL_SERVER = `
import http from "node:http";
import server from "../output/functions/__nitro.func/index.mjs";
const { PORT } = process.env;
http.createServer(async (req, res) => {
  const request = new Request("http://" + req.headers.host + req.url, { headers: req.headers });
  const response = await (server.fetch ?? server)(request, { waitUntil() {} });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(PORT, "127.0.0.1", () => console.log("Listening on http://127.0.0.1:" + PORT));
`;

type Preset = "node-server" | "vercel";

async function start(files: Record<string, string>, preset: Preset): Promise<ProductionServer> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-guarded-cache-rules-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const [file, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  const config = await resolveConfig(
    { ...(await loadConfig(root, undefined, "production")), root },
    "production",
  );
  await build(config, { root, preset });
  if (preset === "node-server") {
    return startProductionServer(path.join(root, ".farm", ".output", "server"));
  }
  const served = path.join(root, ".vercel", "served");
  await fs.mkdir(served);
  await fs.writeFile(path.join(served, "index.mjs"), VERCEL_SERVER);
  return startProductionServer(served);
}

async function request(server: ProductionServer, pathname: string, headers = {}) {
  const response = await fetch(`${server.origin}${pathname}`, {
    headers: { accept: "text/html", ...headers },
    redirect: "manual",
  });
  return {
    status: response.status,
    location: response.headers.get("location"),
    cache: response.headers.get("cache-control"),
    stored: response.headers.get("x-cache"),
    body: await response.text(),
  };
}

const ANN = { cookie: "session=ann" };

describe.each<Preset>(["node-server", "vercel"])("built for %s", (preset) => {
  let app: ProductionServer;
  let integrationApp: ProductionServer;
  const get = (pathname: string, headers: Record<string, string> = {}, server = app) =>
    request(server, pathname, headers);

  beforeAll(async () => {
    app = await start(FILES, preset);
    integrationApp = await start(INTEGRATION_FILES, preset);
  }, 240_000);

  afterAll(async () => {
    // Windows refuses to remove an output while its server still holds it as its cwd.
    await Promise.all([app?.stop(), integrationApp?.stop()]);
    for (const root of roots) {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  describe("a guarded path under a swr route rule", () => {
    it.each([
      ["config middleware", "/account", "PAGE-account"],
      ["config middleware on an API route", "/api/account", "ACCOUNT-DATA"],
      ["a middleware file", "/files", "PAGE-files"],
      ["a middleware file above the page", "/files/deep", "PAGE-files/deep"],
      ["an integration", "/team", "PAGE-team"],
      ["the target of a ctx.rewrite()", "/shortcut", "PAGE-inner"],
    ])("lets a signed-in visitor through: %s", async (guard, pathname, marker) => {
      const server = guard === "an integration" ? integrationApp : app;
      // Whoever comes first, each visitor gets the guard's answer to their own request.
      for (const headers of [{}, ANN, {}, ANN]) {
        const response = await get(pathname, headers, server);
        if (headers === ANN) {
          expect(response, server.output()).toMatchObject({
            status: 200,
            cache: "private, no-store",
          });
          expect(response.body).toContain(marker);
        } else {
          expect([307, 308, 403]).toContain(response.status);
          expect(response.body).not.toContain(marker);
        }
        expect(response.stored).not.toBe("HIT");
      }
    });

    it("answers visitors who arrive together one by one", async () => {
      const first = get("/first-only");
      while (!JSON.parse((await get("/api/release")).body).waiting) await delay(20);
      const second = get("/first-only");
      // A second visitor sharing the first one's answer waits for it.
      await Promise.race([second, delay(1_000)]);
      await get("/api/release?now");

      expect((await first).body).toContain("FIRST-VISITOR");
      expect(await second).toMatchObject({ status: 403, body: "REFUSED" });
    });
  });

  describe("a path no guard matches under a swr route rule", () => {
    it.each(["/open", "/logged"])("keeps its stored copy: %s", async (pathname) => {
      const first = await get(pathname, ANN);
      const second = await get(pathname);
      expect(first.status, app.output()).toBe(200);
      expect(second.stored).toBe("HIT");
      expect(second.body).toBe(first.body);
      expect(second.cache).toBe("public, max-age=60, s-maxage=60");
    });
  });
});
