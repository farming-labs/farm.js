import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { NetlifyDev } from "@netlify/dev";
import { Miniflare } from "miniflare";
import { afterAll, describe, expect, it } from "vitest";
import { build } from "../../packages/farm/src/build";
import { loadConfig, resolveConfig } from "../../packages/farm/src/config";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const corePackageRoot = path.join(workspaceRoot, "packages", "farm");
const fixtureRoots: string[] = [];

async function installEdgeDocsAdapterFixture(root: string): Promise<void> {
  const adapterRoot = path.join(root, "node_modules", "test-edge-docs-adapter");
  await fs.mkdir(adapterRoot, { recursive: true });
  await fs.writeFile(
    path.join(adapterRoot, "package.json"),
    JSON.stringify(
      {
        name: "test-edge-docs-adapter",
        type: "module",
        exports: {
          "./server": "./server.js",
          "./react": "./react.js",
          "./edge-compiler": "./edge-compiler.js",
        },
      },
      null,
      2,
    ),
  );
  await fs.writeFile(
    path.join(adapterRoot, "server.js"),
    `import "node:fs";
export const TEST_DOCS_NODE_SERVER_SENTINEL = true;
export function createFarmDocsRuntimeHandler() {
  throw new Error("The Node docs server must not be imported by an edge build.");
}
`,
  );
  await fs.writeFile(
    path.join(adapterRoot, "react.js"),
    `export function hydrateFarmDocs() {}
`,
  );
  await fs.writeFile(
    path.join(adapterRoot, "edge-compiler.js"),
    `const origin = "https://farm-docs-build.invalid";
const response = (body, contentType = "text/plain; charset=utf-8", status = 200) => ({
  status,
  statusText: status === 200 ? "OK" : "Not Found",
  headers: [["content-type", contentType]],
  body,
});

export function compileFarmDocsEdgeManifest(_config, options) {
  const guideMarkdown = "# Worker Guide\\n\\nThis content is precompiled for the Worker runtime.\\n\\ncanonical_url: \\"" + origin + "/docs/edge-guide\\"\\n";
  const guide = {
    title: "Worker Guide",
    url: "/docs/edge-guide",
    content: "Worker Guide This content is precompiled for the Worker runtime.",
    rawContent: guideMarkdown,
    sourcePath: "test-edge-docs:edge-guide",
  };
  return {
    protocol: 1,
    originPlaceholder: origin,
    entry: "/docs",
    apiPath: "/api/docs",
    routes: {
      "/docs": response(
        "<!doctype html><html><body><main>Edge Docs</main><script type=\\"module\\" src=\\"" + options.clientEntry + "\\"></script></body></html>",
        "text/html; charset=utf-8",
      ),
      "/docs/edge-guide": response(
        "<!doctype html><html><body><main>Worker Guide</main><script type=\\"module\\" src=\\"" + options.clientEntry + "\\"></script></body></html>",
        "text/html; charset=utf-8",
      ),
      "/docs/edge-guide.md": response(guideMarkdown, "text/markdown; charset=utf-8"),
      "/llms.txt": response("# Edge Runtime Docs\\n\\nWorker Guide\\n"),
      "/sitemap.xml": response(
        "<?xml version=\\"1.0\\"?><urlset><url><loc>" + origin + "/docs/edge-guide</loc></url></urlset>",
        "application/xml; charset=utf-8",
      ),
      "/robots.txt": response("Sitemap: " + origin + "/sitemap.xml\\n"),
      "/.well-known/agent.json": response(
        JSON.stringify({ name: "Edge Runtime Docs", baseUrl: origin, api: { docs: "/api/docs" } }),
        "application/json; charset=utf-8",
      ),
    },
    navigation: {
      "/docs/edge-guide": response(
        JSON.stringify({ data: { title: "Worker Guide", url: "/docs/edge-guide" } }),
        "application/json; charset=utf-8",
      ),
    },
    api: {
      static: {},
      markdown: { "edge-guide": response(guideMarkdown, "text/markdown; charset=utf-8") },
      empty: response("[]", "application/json; charset=utf-8"),
      post: response(JSON.stringify({ error: "Not Found" }), "application/json; charset=utf-8", 404),
      search: { pages: [guide], search: true, siteTitle: "Edge Runtime Docs", limit: 10 },
    },
  };
}
`,
  );
}

async function createProviderFixture(
  target: "cloudflare" | "netlify",
  options: { docs?: "builtin" | "adapter" } = {},
): Promise<{
  root: string;
  outputDir: string;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `farm-${target}-runtime-`));
  fixtureRoots.push(root);

  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(
    corePackageRoot,
    path.join(root, "node_modules", "@farm.js", "core"),
    "junction",
  );
  await fs.symlink(
    await fs.realpath(path.join(corePackageRoot, "node_modules", "react")),
    path.join(root, "node_modules", "react"),
    "junction",
  );
  await fs.symlink(
    await fs.realpath(path.join(corePackageRoot, "node_modules", "react-dom")),
    path.join(root, "node_modules", "react-dom"),
    "junction",
  );
  await fs.mkdir(path.join(root, "src", "app", "api", "runtime"), { recursive: true });
  await fs.mkdir(path.join(root, "public"), { recursive: true });
  if (options.docs) {
    if (options.docs === "adapter") await installEdgeDocsAdapterFixture(root);
    await fs.mkdir(path.join(root, "src", "app", "docs", "edge-guide"), { recursive: true });
    await fs.writeFile(
      path.join(root, "src", "app", "docs", "page.md"),
      `---\ntitle: Edge Docs\ndescription: Docs rendered inside workerd.\n---\n\n# Edge Docs\n\nFarm docs on Cloudflare.\n`,
    );
    await fs.writeFile(
      path.join(root, "src", "app", "docs", "edge-guide", "page.md"),
      `---\ntitle: Worker Guide\ndescription: Searchable Worker documentation.\n---\n\n# Worker Guide\n\nThis content is precompiled for the Worker runtime.\n`,
    );
  }
  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ private: true, type: "module" }, null, 2),
  );
  await fs.writeFile(
    path.join(root, "farm.config.ts"),
    `
import { apiMcp, defineTool } from ${JSON.stringify(path.join(workspaceRoot, "packages", "farm-mcp", "src", "index.ts"))};
import { z } from ${JSON.stringify(path.join(corePackageRoot, "node_modules", "zod", "index.js"))};
import { GET } from "./src/app/api/runtime/route";

export default {
  security: {
    csp: {
      policy: "script-src 'self'; object-src 'none'",
      nonce: true,
    },
  },
  plugins: [
    apiMcp({
      tools: [GET, defineTool({
        name: "whoami",
        inputSchema: z.object({ message: z.string().trim().min(1) }),
        outputSchema: z.object({ message: z.string(), subject: z.string(), aborted: z.boolean() }),
        execute: ({ message }, { authorization, signal }) => ({ message, subject: authorization.subject, aborted: signal.aborted }),
      })],
      authorize: ({ request, tools, server }) => {
        if (server.path !== "/api/mcp" || tools[0]?.name !== "get_runtime" || tools[1]?.kind !== "standalone") {
          throw new Error("Missing MCP policy context");
        }
        return {
          subject: "fixture",
          tools: request.headers.get("authorization") === "Bearer denied" ? [] : tools.map(tool => tool.name),
        };
      },
    }),
  ],
};
`.trim(),
  );
  await fs.writeFile(
    path.join(root, "src", "app", "layout.tsx"),
    `export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
  );
  await fs.writeFile(
    path.join(root, "src", "app", "stream-tail.tsx"),
    `export default function StreamTail() { return <span data-stream-tail="complete">stream complete</span>; }`,
  );
  // A client component whose dynamic import the client build splits into chunks/.
  await fs.writeFile(
    path.join(root, "src", "app", "client-chunk.tsx"),
    `"use client";
import { useEffect, useState } from "react";
export default function ClientChunk() {
  const [label, setLabel] = useState("client chunk pending");
  useEffect(() => { void import("./stream-tail").then(() => setLabel("client chunk loaded")); }, []);
  return <span data-client-chunk>{label}</span>;
}
`,
  );
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    `
import React, { lazy, Suspense } from "react";
import ClientChunk from "./client-chunk";

const StreamTail = lazy(() =>
  new Promise((resolve) => setTimeout(() => resolve(import("./stream-tail")), 25)),
);

export const ssg = true;

export default function Page() {
  return (
    <main data-provider-runtime=${JSON.stringify(target)}>
      Farm provider runtime
      <ClientChunk />
      <Suspense fallback={<span data-stream-tail="pending">stream pending</span>}>
        <StreamTail />
      </Suspense>
    </main>
  );
}
`.trim(),
  );
  await fs.writeFile(
    path.join(root, "src", "app", "api", "runtime", "route.ts"),
    `
import { createEndpoint } from "@farm.js/core/api";

export const GET = createEndpoint(
  "/api/runtime",
  {
    method: "GET",
    mcp: { name: "get_runtime", readOnlyHint: true },
  },
  ({ request }) => {
    return Response.json(
      {
        ok: true,
        query: new URL(request.url).searchParams.get("provider"),
      },
      {
        headers: {
          "set-cookie": "farm-runtime=verified; Path=/; HttpOnly; SameSite=Lax",
          "x-farm-runtime": "verified",
        },
      },
    );
  },
);
`.trim(),
  );
  await fs.writeFile(path.join(root, "public", "runtime-marker.txt"), `${target} static asset`);

  const userConfig = await loadConfig(root, undefined, "production");
  const config = await resolveConfig(
    {
      ...userConfig,
      root,
      srcDir: "src",
      images: { provider: "none" },
      telemetry: false,
      generateBuildId: () => `${target}-provider-runtime-test`,
      deploy: { target },
      ...(options.docs
        ? {
            docs: {
              adapter:
                options.docs === "adapter"
                  ? {
                      id: "test-edge-docs-adapter",
                      protocol: 1,
                      server: "test-edge-docs-adapter/server",
                      react: "test-edge-docs-adapter/react",
                      edgeCompiler: "test-edge-docs-adapter/edge-compiler",
                    }
                  : false,
              entry: "/docs",
              nav: { title: "Edge Runtime Docs" },
              search: { provider: "simple", enabled: true, maxResults: 10 },
              llmsTxt: true,
              sitemap: true,
              robots: true,
            },
          }
        : {}),
    },
    "production",
  );
  await build(config, { root, preset: config.deploy.preset });

  return {
    root,
    outputDir: path.resolve(root, config.deploy.outputDir),
  };
}

type CloudflareWorkerPreset = "cloudflare-pages" | "cloudflare-module";

type ImageRouteSource = {
  /** Adds a generated `opengraph-image` route. */
  metadataRoute?: true;
  /** Adds `/api/card`, which imports `ImageResponse` from this module. */
  apiRoute?: "@vercel/og" | "@farm.js/core/og";
};

/** Builds an app whose image routes render a 600x315 PNG with @vercel/og. */
async function createImageFixture(
  preset: CloudflareWorkerPreset | "netlify-edge",
  { metadataRoute, apiRoute }: ImageRouteSource,
): Promise<{ root: string; outputDir: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `farm-${preset}-image-`));
  fixtureRoots.push(root);

  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(
    corePackageRoot,
    path.join(root, "node_modules", "@farm.js", "core"),
    "junction",
  );
  for (const name of ["react", "react-dom", ...(apiRoute === "@vercel/og" ? [apiRoute] : [])]) {
    await fs.mkdir(path.dirname(path.join(root, "node_modules", name)), { recursive: true });
    await fs.symlink(
      await fs.realpath(path.join(corePackageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  await fs.mkdir(path.join(root, "src", "app", "api", "card"), { recursive: true });
  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ private: true, type: "module" }, null, 2),
  );
  await fs.writeFile(
    path.join(root, "src", "app", "layout.tsx"),
    `export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
  );
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    `export default function Page() { return <main>Cloudflare image runtime</main>; }`,
  );
  const image = `<div style={{ display: "flex", width: "100%", height: "100%", alignItems: "center", justifyContent: "center", background: "#09090b", color: "white", fontSize: 48 }}>Farm.js on workerd</div>`;
  if (metadataRoute) {
    await fs.writeFile(
      path.join(root, "src", "app", "opengraph-image.tsx"),
      `export const size = { width: 600, height: 315 };\n\nexport default function OpenGraphImage() { return ${image}; }\n`,
    );
  }
  if (apiRoute) {
    await fs.writeFile(
      path.join(root, "src", "app", "api", "card", "route.tsx"),
      `import { ImageResponse } from "${apiRoute}";\n\nexport function GET() { return new ImageResponse(${image}, { width: 600, height: 315 }); }\n`,
    );
  }

  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      images: { provider: "none" },
      telemetry: false,
      generateBuildId: () => `${preset}-image-test`,
      deploy: { target: preset === "netlify-edge" ? "netlify" : "cloudflare", preset },
    },
    "production",
  );
  await build(config, { root, preset });
  return { root, outputDir: path.resolve(root, config.deploy.outputDir) };
}

/**
 * Builds an app whose API route reports what server code reads from the
 * worker's environment: Farm's typed env, `process.env` in the handler and at
 * module scope, the `CRON_SECRET` check, and a storage mount on the `FARM_CACHE`
 * KV binding. `FARM_RUNTIME_SECRET` is set while building, so Farm leaves it out
 * of the bundle and reads it where the server runs.
 */
async function createCloudflareEnvFixture(
  preset: CloudflareWorkerPreset,
): Promise<{ outputDir: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `farm-${preset}-env-`));
  fixtureRoots.push(root);

  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(
    corePackageRoot,
    path.join(root, "node_modules", "@farm.js", "core"),
    "junction",
  );
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(corePackageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  await fs.mkdir(path.join(root, "src", "app", "api", "runtime-env"), { recursive: true });
  await fs.mkdir(path.join(root, "src", "lib"), { recursive: true });
  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ private: true, type: "module" }, null, 2),
  );
  await fs.writeFile(
    path.join(root, "src", "app", "layout.tsx"),
    `export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
  );
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    `export default function Page() { return <main>Cloudflare env runtime</main>; }`,
  );
  await fs.writeFile(
    path.join(root, "src", "lib", "module-env.ts"),
    // Packages import these without using them in a worker (Better Auth's telemetry does), and a
    // module the worker does not have stops it from starting.
    `import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import { Client } from "legacy-client";
export const nodeModules = [typeof fs.existsSync, typeof http.request, typeof os.platform, new Client().name];
export const moduleScopeSecret = process.env.FARM_RUNTIME_SECRET ?? null;\n`,
  );
  await fs.writeFile(
    path.join(root, "src", "app", "api", "runtime-env", "route.ts"),
    `
import { authorizeCronRequest } from "@farm.js/core/cron";
import { getEnv } from "@farm.js/core/env";
import { getStorage } from "@farm.js/core/storage";
import { moduleScopeSecret, nodeModules } from "../../../lib/module-env";

export async function GET(request: Request) {
  let storage: unknown;
  try {
    await getStorage("cache").setItem("probe", "stored");
    storage = await getStorage("cache").getItem("probe");
  } catch (error) {
    storage = { error: error instanceof Error ? error.message : String(error) };
  }
  return Response.json({
    getEnv: getEnv("FARM_RUNTIME_SECRET") ?? null,
    processEnv: process.env.FARM_RUNTIME_SECRET ?? null,
    moduleScope: moduleScopeSecret,
    nodeModules,
    cronAuthorized: await authorizeCronRequest(request),
    storage,
  });
}
`.trim(),
  );
  // A client as ws writes its own: a class that extends the one `require("events")` returns.
  const clientRoot = path.join(root, "node_modules", "legacy-client");
  await fs.mkdir(clientRoot);
  await fs.writeFile(
    path.join(clientRoot, "package.json"),
    `{"name":"legacy-client","version":"1.0.0"}`,
  );
  await fs.writeFile(
    path.join(clientRoot, "index.js"),
    `const EventEmitter = require("events");
const tty = require("tty");
exports.Client = class Client extends EventEmitter {
  constructor() {
    super();
    this.on("name", (name) => (this.name = name));
    this.emit("name", "client " + tty.isatty(1));
  }
};
`,
  );
  // An installed plugin package imports the core, as @farm.js/devtools does.
  const pluginRoot = path.join(root, "node_modules", "@farm.js", "test-plugin");
  await fs.mkdir(pluginRoot, { recursive: true });
  await fs.writeFile(
    path.join(pluginRoot, "package.json"),
    JSON.stringify({ name: "@farm.js/test-plugin", type: "module", exports: "./index.js" }),
  );
  await fs.writeFile(
    path.join(pluginRoot, "index.js"),
    `import { definePlugin } from "@farm.js/core/plugin";
export const testPlugin = () => definePlugin({ name: "test:plugin" });
`,
  );
  // The built server reads `storage` from farm.config.ts, and loads the plugin with it.
  await fs.writeFile(
    path.join(root, "farm.config.ts"),
    `
import { testPlugin } from "@farm.js/test-plugin";
export default {
  plugins: [testPlugin()],
  env: { server: { FARM_RUNTIME_SECRET: (value: string | undefined) => value } },
  storage: { mounts: { cache: { driver: "cloudflare-kv-binding", binding: "FARM_CACHE" } } },
};
`.trim(),
  );

  const buildValue = process.env.FARM_RUNTIME_SECRET;
  process.env.FARM_RUNTIME_SECRET = "build-value";
  try {
    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig(
      {
        ...userConfig,
        root,
        srcDir: "src",
        images: { provider: "none" },
        telemetry: false,
        generateBuildId: () => `${preset}-env-test`,
        deploy: { target: "cloudflare", preset },
      },
      "production",
    );
    await build(config, { root, preset });
    return { outputDir: path.resolve(root, config.deploy.outputDir) };
  } finally {
    if (buildValue === undefined) delete process.env.FARM_RUNTIME_SECRET;
    else process.env.FARM_RUNTIME_SECRET = buildValue;
  }
}

/**
 * Calls the netlify-edge function the way Netlify Edge Functions do, from a copy
 * outside the app. Netlify bundles a bare import in an edge function from the
 * app's node_modules with Node conditions, which load @vercel/og's Node build
 * away from its wasm and font files, so the function must not need node_modules.
 */
async function requestIsolatedNetlifyEdgeFunction(
  root: string,
  requestPaths: string[],
): Promise<Response[]> {
  const functionDir = await fs.mkdtemp(path.join(os.tmpdir(), "farm-netlify-edge-function-"));
  fixtureRoots.push(functionDir);
  await fs.cp(path.join(root, ".netlify", "v1", "edge-functions", "server"), functionDir, {
    recursive: true,
  });
  const script = `
const { default: handler } = await import(process.argv[1]);
const responses = [];
for (const requestPath of process.argv.slice(2)) {
  const response = await handler(new Request(new URL(requestPath, "https://farm-runtime.test")), { ip: "127.0.0.1" });
  responses.push({
    status: response.status,
    headers: [...response.headers],
    body: Buffer.from(await response.arrayBuffer()).toString("base64"),
  });
}
process.stdout.write(JSON.stringify(responses));
`;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      script,
      pathToFileURL(path.join(functionDir, "server.mjs")).href,
      ...requestPaths,
    ],
    { cwd: functionDir, maxBuffer: 16 * 1024 * 1024 },
  );
  return (
    JSON.parse(stdout) as { status: number; headers: [string, string][]; body: string }[]
  ).map(
    ({ status, headers, body }) => new Response(Buffer.from(body, "base64"), { status, headers }),
  );
}

function createCloudflareWorkerRuntime(preset: CloudflareWorkerPreset, outputDir: string) {
  const workerDirectory = path.join(
    outputDir,
    preset === "cloudflare-pages" ? "_worker.js" : "server",
  );
  return new Miniflare({
    compatibilityDate: "2026-07-01",
    compatibilityFlags: ["nodejs_compat"],
    modules: true,
    modulesRoot: workerDirectory,
    // Wrangler's and Pages' default rules: a `.wasm` file loads as a precompiled module.
    modulesRules: [
      { type: "ESModule", include: ["**/*.js", "**/*.mjs"] },
      { type: "CompiledWasm", include: ["**/*.wasm"] },
    ],
    scriptPath: path.join(
      workerDirectory,
      preset === "cloudflare-pages" ? "index.js" : "index.mjs",
    ),
  });
}

/**
 * Builds a cloudflare-module app with a `cron` entry whose route records the
 * job name in a storage mount on the `CRON_KV` binding.
 */
async function createCloudflareCronFixture(): Promise<{ outputDir: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-cloudflare-module-cron-"));
  fixtureRoots.push(root);

  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(
    corePackageRoot,
    path.join(root, "node_modules", "@farm.js", "core"),
    "junction",
  );
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(corePackageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  await fs.mkdir(path.join(root, "src", "app", "api", "cron", "ping"), { recursive: true });
  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ private: true, type: "module" }, null, 2),
  );
  await fs.writeFile(
    path.join(root, "src", "app", "layout.tsx"),
    `export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
  );
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    `export default function Page() { return <main>Cloudflare cron runtime</main>; }`,
  );
  await fs.writeFile(
    path.join(root, "src", "app", "api", "cron", "ping", "route.ts"),
    `
import { cronRoute } from "@farm.js/core/cron";
import { getStorage } from "@farm.js/core/storage";

export const GET = cronRoute(async (request: Request) => {
  await getStorage("cron").setItem("ping", request.headers.get("x-farm-cron-name"));
  return Response.json({ ok: true });
});
`.trim(),
  );
  await fs.writeFile(
    path.join(root, "farm.config.ts"),
    `
export default {
  cron: { ping: { schedule: "*/5 * * * *", path: "/api/cron/ping" } },
  storage: { mounts: { cron: { driver: "cloudflare-kv-binding", binding: "CRON_KV" } } },
};
`.trim(),
  );

  const userConfig = await loadConfig(root, undefined, "production");
  const config = await resolveConfig(
    {
      ...userConfig,
      root,
      srcDir: "src",
      images: { provider: "none" },
      telemetry: false,
      generateBuildId: () => "cloudflare-module-cron-test",
      deploy: { target: "cloudflare", preset: "cloudflare-module" },
    },
    "production",
  );
  await build(config, { root, preset: "cloudflare-module" });
  return { outputDir: path.resolve(root, config.deploy.outputDir) };
}

async function expectPngResponse(response: Response): Promise<void> {
  expect(response.status, await response.clone().text()).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  const bytes = Buffer.from(await response.arrayBuffer());
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from("89504e470d0a1a0a", "hex"));
  expect({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }).toEqual({
    width: 600,
    height: 315,
  });
}

async function expectEdgeDocsRuntime(
  request: (path: string, init?: RequestInit) => Promise<Response>,
  options: { navigation?: boolean } = {},
): Promise<void> {
  const page = await request("/docs");
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toContain("text/html");
  const html = await page.text();
  expect(html).toContain("Edge Docs");
  expect(html).not.toContain("farm-docs-build.invalid");

  const markdown = await request("/docs/edge-guide.md");
  expect(markdown.status).toBe(200);
  expect(markdown.headers.get("content-type")).toContain("text/markdown");
  const markdownBody = await markdown.text();
  expect(markdownBody).toContain("This content is precompiled for the Worker runtime.");
  expect(markdownBody).toContain('canonical_url: "https://farm-runtime.test/docs/edge-guide"');

  const search = await request("/api/docs?query=worker");
  expect(search.status).toBe(200);
  expect(await search.json()).toEqual(
    expect.arrayContaining([expect.objectContaining({ href: "/docs/edge-guide" })]),
  );

  if (options.navigation) {
    const navigation = await request("/docs/edge-guide", {
      headers: { "x-farm-docs-navigation": "1" },
    });
    expect(navigation.status).toBe(200);
    await expect(navigation.json()).resolves.toMatchObject({
      data: { title: "Worker Guide", url: "/docs/edge-guide" },
    });
  }

  const llms = await request("/llms.txt");
  expect(llms.status).toBe(200);
  expect(await llms.text()).toContain("Worker Guide");

  const sitemap = await request("/sitemap.xml");
  expect(sitemap.status).toBe(200);
  expect(await sitemap.text()).toContain("https://farm-runtime.test/docs/edge-guide");

  const robots = await request("/robots.txt");
  expect(robots.status).toBe(200);
  expect(await robots.text()).toContain("Sitemap: https://farm-runtime.test/sitemap.xml");

  const agent = await request("/.well-known/agent.json");
  expect(agent.status).toBe(200);
  await expect(agent.json()).resolves.toMatchObject({
    name: "Edge Runtime Docs",
    baseUrl: "https://farm-runtime.test",
    api: { docs: "/api/docs" },
  });
}

async function expectProviderRuntime(
  provider: "cloudflare" | "netlify",
  request: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<void> {
  const page = await request("/");
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toContain("text/html");
  const html = await page.text();
  expect(html).toContain(`data-provider-runtime="${provider}"`);
  expect(html).toContain('data-stream-tail="complete"');
  expect(html).not.toMatch(/<script\b[^>]*\bnonce\s*=/i);
  const policy = page.headers.get("content-security-policy");
  expect(policy).toContain("script-src 'self'");
  expect(policy).not.toContain("'nonce-");
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/(?:^|\s)src\s*=/i.test(match[1]!)) continue;
    // JSON data blocks never run, so they carry no nonce and need no hash.
    if (/type="application\/(?:ld\+)?json"/i.test(match[1]!)) continue;
    const hash = createHash("sha256").update(match[2]!).digest("base64");
    expect(policy).toContain(`'sha256-${hash}'`);
  }

  const api = await request(`/api/runtime?provider=${provider}`);
  expect(api.status, await api.clone().text()).toBe(200);
  expect(api.headers.get("x-farm-runtime")).toBe("verified");
  expect(api.headers.get("set-cookie")).toContain("farm-runtime=verified");
  await expect(api.json()).resolves.toEqual({ ok: true, query: provider });

  const asset = await request("/runtime-marker.txt");
  expect(asset.status).toBe(200);
  await expect(asset.text()).resolves.toBe(`${provider} static asset`);

  const missing = await request("/missing-provider-route");
  expect(missing.status).toBe(404);

  const mcp = await request("/api/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_runtime", arguments: {} },
    }),
  });
  expect(mcp.status, await mcp.clone().text()).toBe(200);
  const payload = await readMCPResponse(mcp);
  expect(payload.result.structuredContent).toEqual({ result: { ok: true, query: null } });

  const native = await request("/api/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "whoami", arguments: { message: " hello " } },
    }),
  });
  expect(native.status).toBe(200);
  expect((await readMCPResponse(native)).result.structuredContent).toEqual({
    result: { message: "hello", subject: "fixture", aborted: false },
  });

  for (const [method, name] of [
    ["tools/list", "get_runtime"],
    ["tools/call", "get_runtime"],
    ["tools/call", "whoami"],
  ]) {
    const denied = await request("/api/mcp", {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-11-25",
        authorization: "Bearer denied",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method,
        params: { name, arguments: { message: "hello" } },
      }),
    });
    expect(denied.status).toBe(200);
    const result = await readMCPResponse(denied);
    if (method === "tools/list") expect(result.result.tools).toEqual([]);
    else expect(result.error).toBeDefined();
  }
}

/**
 * A `_headers` file as Wrangler hands it to the asset worker (assetConfig.headers), so
 * Miniflare applies the rules Nitro wrote for the Cloudflare output.
 */
async function readCloudflareHeaderRules(publicDir: string): Promise<{
  version: 2;
  rules: Record<string, { set: Record<string, string> }>;
}> {
  const rules: Record<string, { set: Record<string, string> }> = {};
  const source = await fs.readFile(path.join(publicDir, "_headers"), "utf8").catch(() => "");
  let current: Record<string, string> | undefined;
  for (const line of source.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      current = (rules[line.trim()] ??= { set: {} }).set;
      continue;
    }
    const separator = line.indexOf(":");
    if (current && separator > 0) {
      current[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
    }
  }
  return { version: 2, rules };
}

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** Hashed client files are cached for a year; public files keep revalidating. */
async function expectImmutableClientAssets(
  publicDir: string,
  request: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<void> {
  const files = (await fs.readdir(publicDir, { recursive: true })).map((file) =>
    file.split(path.sep).join("/"),
  );
  const entry = files.find((file) => /^farm-client-h[0-9a-f]+\.js$/.test(file));
  const chunk = files.find((file) => /^chunks\/.+-h[0-9a-f]+\.js$/.test(file));
  expect(entry, files.join(", ")).toBeDefined();
  expect(chunk, files.join(", ")).toBeDefined();
  for (const file of [entry!, chunk!]) {
    const response = await request(`/${file}`);
    expect(response.status, file).toBe(200);
    expect(response.headers.get("cache-control"), file).toBe(IMMUTABLE_CACHE_CONTROL);
  }
  for (const file of ["runtime-marker.txt", "farm-client.js"]) {
    const response = await request(`/${file}`);
    expect(response.status, file).toBe(200);
    expect(response.headers.get("cache-control") ?? "", file).not.toContain("immutable");
  }
}

async function readMCPResponse(response: Response): Promise<any> {
  const text = await response.text();
  if (!response.headers.get("content-type")?.startsWith("text/event-stream")) {
    return JSON.parse(text);
  }
  const data = text
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice("data: ".length);
  if (!data) throw new Error(`Missing MCP SSE data: ${text}`);
  return JSON.parse(data);
}

afterAll(async () => {
  if (process.env.FARM_KEEP_DEPLOY_RUNTIME_FIXTURES === "1") return;
  await Promise.all(fixtureRoots.map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("first-class provider runtime output", () => {
  it("runs the Cloudflare Pages output in workerd", async () => {
    const { root, outputDir } = await createProviderFixture("cloudflare", { docs: "builtin" });
    const workerDirectory = path.join(outputDir, "_worker.js");
    const runtime = new Miniflare({
      compatibilityDate: "2026-07-01",
      compatibilityFlags: ["nodejs_compat"],
      modules: true,
      modulesRoot: workerDirectory,
      scriptPath: path.join(workerDirectory, "index.js"),
      assets: {
        directory: outputDir,
        routerConfig: {
          has_user_worker: true,
        },
        assetConfig: { headers: await readCloudflareHeaderRules(outputDir) },
      },
    });

    try {
      await expectProviderRuntime("cloudflare", (requestPath, init) =>
        runtime.dispatchFetch(new URL(requestPath, "https://farm-runtime.test"), init),
      );
      await expectImmutableClientAssets(outputDir, (requestPath, init) =>
        runtime.dispatchFetch(new URL(requestPath, "https://farm-runtime.test"), init),
      );
      await expectEdgeDocsRuntime((requestPath, init) =>
        runtime.dispatchFetch(new URL(requestPath, "https://farm-runtime.test"), init),
      );

      const serverEntry = await fs.readFile(
        path.join(workerDirectory, "_virtual_farm-ssr-entry.mjs"),
        "utf8",
      );
      expect(serverEntry).toContain("farm-docs:edge-guide");
      expect(serverEntry).not.toContain(path.join(root, "src", "app", "docs"));
    } finally {
      await runtime.dispose();
    }
  }, 180_000);

  it("runs edge-capable adapter docs in the Cloudflare Worker", async () => {
    const { root, outputDir } = await createProviderFixture("cloudflare", { docs: "adapter" });
    const workerDirectory = path.join(outputDir, "_worker.js");
    const runtime = new Miniflare({
      compatibilityDate: "2026-07-01",
      compatibilityFlags: ["nodejs_compat"],
      modules: true,
      modulesRoot: workerDirectory,
      scriptPath: path.join(workerDirectory, "index.js"),
      assets: {
        directory: outputDir,
        routerConfig: {
          has_user_worker: true,
        },
      },
    });

    try {
      await expectEdgeDocsRuntime(
        (requestPath, init) =>
          runtime.dispatchFetch(new URL(requestPath, "https://farm-runtime.test"), init),
        { navigation: true },
      );

      const serverEntry = await fs.readFile(
        path.join(workerDirectory, "_virtual_farm-ssr-entry.mjs"),
        "utf8",
      );
      expect(serverEntry).toContain("test-edge-docs:edge-guide");
      expect(serverEntry).not.toContain(path.join(root, "src", "app", "docs"));
      expect(serverEntry).not.toContain("TEST_DOCS_NODE_SERVER_SENTINEL");
    } finally {
      await runtime.dispose();
    }
  }, 180_000);

  for (const [preset, label, source] of [
    ["cloudflare-pages", "a metadata route", { metadataRoute: true }],
    ["cloudflare-module", "a metadata route", { metadataRoute: true }],
    ["cloudflare-module", "a @vercel/og API route", { apiRoute: "@vercel/og" }],
    ["cloudflare-module", "a @farm.js/core/og API route", { apiRoute: "@farm.js/core/og" }],
    [
      "cloudflare-pages",
      "a metadata route and a @farm.js/core/og API route",
      { metadataRoute: true, apiRoute: "@farm.js/core/og" },
    ],
    [
      "cloudflare-module",
      "a metadata route and a @farm.js/core/og API route",
      { metadataRoute: true, apiRoute: "@farm.js/core/og" },
    ],
  ] as [CloudflareWorkerPreset, string, ImageRouteSource][]) {
    it(`renders an image from ${label} in the ${preset} worker`, async () => {
      const runtime = createCloudflareWorkerRuntime(
        preset,
        (await createImageFixture(preset, source)).outputDir,
      );
      try {
        for (const requestPath of [
          ...(source.metadataRoute ? ["/opengraph-image"] : []),
          ...(source.apiRoute ? ["/api/card"] : []),
        ]) {
          await expectPngResponse(
            await runtime.dispatchFetch(new URL(requestPath, "https://farm-runtime.test")),
          );
        }
      } finally {
        await runtime.dispose();
      }
    }, 180_000);
  }

  for (const preset of ["cloudflare-pages", "cloudflare-module"] as CloudflareWorkerPreset[]) {
    it(`reads the worker's bindings in the ${preset} worker at the generated compatibility settings`, async () => {
      const { outputDir } = await createCloudflareEnvFixture(preset);
      const workerDirectory = path.join(
        outputDir,
        preset === "cloudflare-pages" ? "_worker.js" : "server",
      );
      const entry = preset === "cloudflare-pages" ? "index.js" : "index.mjs";
      // Wrangler deploys with the settings Nitro writes here, not with the
      // newer date the other runtime tests boot at.
      const wrangler = JSON.parse(
        await fs.readFile(path.join(workerDirectory, "wrangler.json"), "utf8"),
      ) as { compatibility_date: string; compatibility_flags: string[] };
      // Every module, as Wrangler uploads them: storage drivers load through a
      // dynamic import that Miniflare cannot follow from the entry.
      const modules = (await fs.readdir(workerDirectory, { recursive: true }))
        .filter((file) => /\.m?js$/.test(file))
        .sort((a, b) => Number(b === entry) - Number(a === entry))
        .map((file) => ({ type: "ESModule" as const, path: path.join(workerDirectory, file) }));
      const runtime = new Miniflare({
        compatibilityDate: wrangler.compatibility_date,
        compatibilityFlags: wrangler.compatibility_flags,
        modulesRoot: workerDirectory,
        modules,
        bindings: { FARM_RUNTIME_SECRET: "runtime-value", CRON_SECRET: "cron-value" },
        kvNamespaces: ["FARM_CACHE"],
      });

      try {
        const response = await runtime.dispatchFetch("https://farm-runtime.test/api/runtime-env", {
          headers: { authorization: "Bearer cron-value", "accept-encoding": "identity" },
        });
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.json()).toEqual({
          getEnv: "runtime-value",
          processEnv: "runtime-value",
          moduleScope: "runtime-value",
          nodeModules: ["function", "function", "function", "client false"],
          cronAuthorized: true,
          storage: "stored",
        });
        const cache = await runtime.getKVNamespace("FARM_CACHE");
        expect(await cache.get("probe")).toBe("stored");
      } finally {
        await runtime.dispose();
      }
    }, 180_000);
  }

  for (const [label, source] of [
    [
      "a metadata route and a @farm.js/core/og API route",
      { metadataRoute: true, apiRoute: "@farm.js/core/og" },
    ],
    ["a @vercel/og API route", { apiRoute: "@vercel/og" }],
  ] as [string, ImageRouteSource][]) {
    it(`renders an image from ${label} in a self-contained netlify-edge function`, async () => {
      const { root } = await createImageFixture("netlify-edge", source);
      const server = await fs.readFile(
        path.join(root, ".netlify", "v1", "edge-functions", "server", "main.mjs"),
        "utf8",
      );
      expect(
        server.match(/from\s*["']@vercel\/og["']|import\(\s*["']@vercel\/og["']\s*\)/)?.[0],
      ).toBeUndefined();

      const requestPaths = [
        "/",
        ...(source.metadataRoute ? ["/opengraph-image"] : []),
        "/api/card",
      ];
      const [page, ...images] = await requestIsolatedNetlifyEdgeFunction(root, requestPaths);
      expect(page.status).toBe(200);
      for (const image of images) await expectPngResponse(image);
    }, 180_000);
  }

  it("runs the Netlify output through the Netlify request pipeline", async () => {
    const { root, outputDir } = await createProviderFixture("netlify");
    // Netlify Build and `netlify deploy` package functions from
    // `.netlify/functions-internal` without configuration, so a Git-connected site
    // deploys the server. @netlify/dev only scans the configured functions
    // directory, so point it at the same directory here.
    expect(outputDir).toBe(path.join(root, ".netlify", "functions-internal"));
    await fs.access(path.join(outputDir, "server", "server.mjs"));
    await fs.writeFile(
      path.join(root, "netlify.toml"),
      `[build]\npublish = "dist"\nfunctions = ".netlify/functions-internal"\n`,
    );
    const runtime = new NetlifyDev({
      projectRoot: root,
      blobs: { enabled: false },
      database: { enabled: false },
      edgeFunctions: { enabled: false },
      environmentVariables: { enabled: false },
      functions: { enabled: true },
      geolocation: { enabled: false },
      headers: { enabled: true },
      images: { enabled: false },
      redirects: { enabled: true },
      server: { enabled: false },
      staticFiles: { enabled: true },
      skipGitignore: true,
      serverAddress: null,
    });

    try {
      await runtime.start();
      const request = async (requestPath: string, init?: RequestInit) => {
        const response = await runtime.handle(
          new Request(new URL(requestPath, "https://farm-runtime.test"), init),
        );
        return response ?? new Response(null, { status: 404 });
      };
      await expectProviderRuntime("netlify", request);
      await expectImmutableClientAssets(path.join(root, "dist"), request);
    } finally {
      await runtime.stop();
    }
  }, 180_000);

  it("delivers a Cron Trigger to the cron route in the cloudflare-module worker", async () => {
    const { outputDir } = await createCloudflareCronFixture();
    const workerDirectory = path.join(outputDir, "server");
    const wrangler = JSON.parse(
      await fs.readFile(path.join(workerDirectory, "wrangler.json"), "utf8"),
    ) as { compatibility_date: string; compatibility_flags: string[]; triggers?: unknown };
    expect(wrangler.triggers).toEqual({ crons: ["*/5 * * * *"] });
    // Every module, as Wrangler uploads them: storage drivers load through a
    // dynamic import that Miniflare cannot follow from the entry.
    const modules = (await fs.readdir(workerDirectory, { recursive: true }))
      .filter((file) => /\.m?js$/.test(file))
      .sort((a, b) => Number(b === "index.mjs") - Number(a === "index.mjs"))
      .map((file) => ({ type: "ESModule" as const, path: path.join(workerDirectory, file) }));
    const runtime = new Miniflare({
      compatibilityDate: wrangler.compatibility_date,
      compatibilityFlags: wrangler.compatibility_flags,
      modulesRoot: workerDirectory,
      modules,
      bindings: { CRON_SECRET: "cron-value" },
      kvNamespaces: ["CRON_KV"],
    });

    try {
      const worker = await runtime.getWorker();
      const result = await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date() });
      expect(result.outcome).toBe("ok");
      const kv = await runtime.getKVNamespace("CRON_KV");
      expect(await kv.get("ping")).toBe("ping");
    } finally {
      await runtime.dispose();
    }
  }, 180_000);
});
