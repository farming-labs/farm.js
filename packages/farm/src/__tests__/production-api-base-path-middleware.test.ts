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
  "/v2/api/admin/users",
  "/api/admin/users",
  "/v2/api/ping",
  "/v2/api/items/a%2Fb",
  "/lookup",
];

// The server reads its bundle once, so a fresh process fetches every path.
const PROBE_SOURCE = `
const { default: handler } = await import(process.env.FARM_TEST_FUNCTION_URL);
const results = {};
for (const pathname of ${JSON.stringify(PATHS)}) {
  globalThis.apiMatches = [];
  const response = await handler.fetch(new Request("https://acme.test" + pathname));
  results[pathname] = { status: response.status, body: await response.text(), matches: globalThis.apiMatches };
}
process.stdout.write(JSON.stringify(results));
`;

async function write(root: string, relativePath: string, source: string) {
  await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
  await fs.writeFile(path.join(root, relativePath), source);
}

describe("production api.basePath middleware", () => {
  it("guards the public API path and matches each allowed request once after middleware", async () => {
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
        'export default function middleware(ctx) { if (ctx.pathname === "/lookup") ctx.rewrite("/v2/api/items/rewritten"); }',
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
        "export function GET() { return Response.json({ ok: true }); }",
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
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          deploy: { target: "vercel" },
          api: { basePath: "/v2/api" },
          vite: {
            plugins: [
              {
                name: "count-api-matches",
                enforce: "pre",
                resolveId(id, importer) {
                  if (
                    id === "@farm.js/core/api/runtime" &&
                    importer === "\0virtual:farm-ssr-entry"
                  ) {
                    return path.join(root, probe);
                  }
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
      expect(JSON.parse(stdout)).toEqual({
        "/lookup": { status: 200, body: "rewritten", matches: ["/v2/api/items/rewritten"] },
        "/v2/api/items/a%2Fb": { status: 200, body: "a/b", matches: ["/v2/api/items/a%2Fb"] },
        "/v2/api/admin/users": { status: 401, body: "denied", matches: [] },
        "/api/admin/users": { status: 401, body: "denied", matches: [] },
        "/v2/api/ping": { status: 200, body: '{"ok":true}', matches: ["/v2/api/ping"] },
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
