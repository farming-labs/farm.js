// @vitest-environment node

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const execFileAsync = promisify(execFile);
const PATHS = [
  "/",
  "/v2/api/admin/users",
  "/api/admin/users",
  "/v2/api/ping",
  "/v2/api/items/a%2Fb",
  "/v2/api/items/from",
  "/lookup",
];

// The server reads its bundle once, so a fresh process fetches every path.
const PROBE_SOURCE = `
const { default: handler } = await import(process.env.FARM_TEST_FUNCTION_URL);
const results = {};
globalThis.apiEvents = [];
for (const pathname of ${JSON.stringify(PATHS)}) {
  globalThis.apiMatches = [];
  const response = await handler.fetch(new Request("https://acme.test" + pathname));
  results[pathname] = { status: response.status, body: await response.text(), matches: globalThis.apiMatches };
}
globalThis.apiMatches = [];
const ping = "https://acme.test/v2/api/ping";
await handler.fetch(new Request(ping, { method: "POST" }));
const inactive = globalThis.apiEvents.splice(0);
await handler.fetch(new Request(ping + "?subscribe"));
await handler.fetch(new Request(ping, { method: "POST" }));
globalThis.unsubscribe();
const active = globalThis.apiEvents.splice(0);
await handler.fetch(new Request(ping));
process.stdout.write(JSON.stringify({ results, inactive, active, disposed: globalThis.apiEvents }));
`;

async function write(root: string, relativePath: string, source: string) {
  await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
  await fs.writeFile(path.join(root, relativePath), source);
}

describe.each([false, true])("production api.basePath middleware (rewrites %s)", (rewrites) => {
  it("guards the public API path, matches once and emits only observed dispatch events", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-production-api-base-path-"));
    try {
      await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
      await fs.symlink(
        packageRoot,
        path.join(root, "node_modules", "@farm.js", "core"),
        "junction",
      );
      for (const name of ["react", "react-dom"]) {
        await fs.symlink(
          await fs.realpath(path.join(packageRoot, "node_modules", name)),
          path.join(root, "node_modules", name),
          "junction",
        );
      }
      await write(root, "package.json", '{"type":"module","private":true}');
      await write(
        root,
        "src/app/layout.tsx",
        "export default function Layout({ children }) { return <main>{children}</main>; }",
      );
      await write(
        root,
        "src/app/page.tsx",
        "export default function Page() { return <p>home</p>; }",
      );
      await write(
        root,
        "src/app/middleware.ts",
        `export default function middleware(ctx) {
          if (ctx.pathname === "/lookup") ctx.rewrite("/v2/api/items/rewritten");
          if (ctx.pathname === "/v2/api/items/from") ctx.rewrite("/v2/api/items/to");
        }`,
      );
      await write(
        root,
        "src/app/api/admin/middleware.ts",
        'export default function guard() { return new Response("denied", { status: 401 }); }',
      );
      await write(
        root,
        "src/app/api/admin/users/route.ts",
        'export function GET() { return Response.json(["secret"]); }',
      );
      await write(
        root,
        "src/app/api/ping/route.ts",
        `
        import { onFarmEvent } from "@farm.js/core/observability";
        export function GET(request) {
          if (request.url.endsWith("?subscribe")) globalThis.unsubscribe = onFarmEvent(() => {});
          return Response.json({ ok: true });
        }
      `,
      );

      await write(
        root,
        "src/app/api/items/[id]/route.ts",
        "export async function GET(request, { params }) { return new Response((await params).id); }",
      );

      // Count calls at the real API matcher boundary, independent of page and middleware matching.
      const probe = "count-matches.ts";
      await write(
        root,
        probe,
        `
        export * from "@farm.js/core/api/runtime";
        import { createStaticAPIRouteMatcherAtBasePath as createMatcher } from "@farm.js/core/api/runtime";
        export function createStaticAPIRouteMatcherAtBasePath(...args) {
          const match = createMatcher(...args);
          return (pathname) => {
            globalThis.apiMatches.push(pathname);
            return match(pathname);
          };
        }
      `,
      );
      // Count attempts to emit, including events that have no listeners.
      await write(
        root,
        "count-events.ts",
        `
        export * from "@farm.js/core/internal/production-runtime";
        import { emitFarmEvent as emit } from "@farm.js/core/internal/production-runtime";
        export function emitFarmEvent(event) {
          if (event.type === "route.matched" || event.type.startsWith("api.")) {
            globalThis.apiEvents.push([event.type, event.status]);
          }
          return emit(event);
        }
      `,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          deploy: { target: "vercel" },
          api: { basePath: "/v2/api" },
          rewrites: () =>
            rewrites
              ? [
                  { source: "/lookup", destination: "/v2/api/items/configured" },
                  { source: "/v2/api/:path*", destination: "/v2/api/items/fallback" },
                ]
              : [],
          vite: {
            plugins: [
              {
                name: "count-api-dispatch",
                enforce: "pre",
                resolveId(id, importer) {
                  if (importer !== "\0virtual:farm-ssr-entry") return;
                  if (id === "@farm.js/core/api/runtime") return path.join(root, probe);
                  if (id === "@farm.js/core/internal/production-runtime")
                    return path.join(root, "count-events.ts");
                },
              },
            ],
          },
        },
        "production",
      );
      await build(config, { root, preset: "vercel" });
      const functionUrl = pathToFileURL(
        path.resolve(root, config.deploy.outputDir, "functions", "__nitro.func", "index.mjs"),
      ).href;

      const { stdout } = await execFileAsync(
        process.execPath,
        ["--input-type=module", "--eval", PROBE_SOURCE],
        { env: { ...process.env, FARM_TEST_FUNCTION_URL: functionUrl } },
      );
      const { results, inactive, active, disposed } = JSON.parse(stdout);
      expect(inactive).toEqual([]);
      expect(active).toEqual([
        ["api.request.complete", 200],
        ["route.matched", null],
        ["api.request.start", null],
        ["api.request.complete", 405],
      ]);
      expect(disposed).toEqual([]);
      const probed = (pathname: string) => (rewrites ? [pathname] : []);
      const target = rewrites ? "configured" : "rewritten";
      expect(results).toEqual({
        "/": { status: 200, body: expect.stringContaining("home"), matches: ["/"] },
        "/lookup": {
          status: 200,
          body: target,
          matches: [...probed("/lookup"), `/v2/api/items/${target}`],
        },
        "/v2/api/items/from": {
          status: 200,
          body: "to",
          matches: [...probed("/v2/api/items/from"), "/v2/api/items/to"],
        },
        "/v2/api/items/a%2Fb": { status: 200, body: "a/b", matches: ["/v2/api/items/a%2Fb"] },
        "/v2/api/admin/users": {
          status: 401,
          body: "denied",
          matches: probed("/v2/api/admin/users"),
        },
        "/api/admin/users": { status: 401, body: "denied", matches: probed("/api/admin/users") },
        "/v2/api/ping": { status: 200, body: '{"ok":true}', matches: ["/v2/api/ping"] },
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
