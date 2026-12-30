// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { logger } from "../utils";

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const pageFile = "src/app/(ops)/status/page.tsx";
const page = "export default function Status() { return <p>app status</p>; }";
const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

async function fixture(basePath = "/") {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-endpoint-shadows-"));
  roots.push(root);
  const api = 'export function GET() { return new Response("app API"); }';
  const files = {
    "package.json": '{"private":true,"type":"module"}',
    "farm.config.ts": `import { defineIntegration } from "@farm.js/core";
    export default {
      basePath: ${JSON.stringify(basePath)},
      extends: ["./layers/base"],
      api: { basePath: "/backend" },
      i18n: { locales: ["en", "fr"], defaultLocale: "en" },
      telemetry: false,
      images: { provider: "none" },
      integrations: {
        platform: defineIntegration({
          category: "agent", type: "platform", instance: {}, serverRuntime: false,
          plugins: [{ name: "platform", runtime: {
            endpoints: [{ path: "/status", handler: () => new Response("dev only") }],
          } }],
        }),
      },
      plugins: [{
        name: "probes",
        routes: ({ route }) => [route.get("/api/plugin", { handler: () => "plugin route" })],
        runtime: { endpoints: [
          "/fr/status/", "/api/live", "/backend/live/", "/backend/ready",
          "/backend/plugin", "/backend/items/one", "/backend/files", "/blog/one", "/fr/été",
        ].map(path => ({ path, handler: () => new Response("runtime endpoint") })) },
      }],
    }`,
    [pageFile]: page,
    "src/app/blog/[slug]/page.tsx": page,
    "src/app/été/page.tsx": page,
    "src/app/api/live/route.ts": api,
    "layers/base/src/app/api/live/route.ts": `export const POST = () => new Response("layer API");
      export const PUT = POST;`,
    "src/app/api/ready/route.ts": api,
    "src/app/api/items/[id]/route.ts": api,
    "src/app/api/files/[[...rest]]/route.ts": api,
    "src/routes.ts": `import { createEndpoint } from "@farm.js/core/api";
      export const ready = createEndpoint("/backend/ready", {}, () => "explicit API");`,
    "layers/base/src/routes.ts": `import { createEndpoint } from "@farm.js/core/api";
      export const ready = createEndpoint("/backend/ready", {}, () => "replaced layer API");`,
    "src/messages/en.json": "{}",
    "src/messages/fr.json": "{}",
  };
  await fs.mkdir(path.join(root, "node_modules/@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules/@farm.js/core"), "junction");
  for (const [file, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  return root;
}

function observeShadows() {
  const warn = vi.spyOn(logger, "warn");
  return () =>
    warn.mock.calls
      .map(([message]) => message)
      .filter((message) => message.includes(" shadows app "))
      .sort();
}

const warning = (url: string, kind: string, file: string, plugin = "probes") =>
  `Plugin "${plugin}" runtime endpoint ${url} shadows app ${kind} ${file}.`;

it("warns for the exact app route served at each URL and warns again when a collision returns", async () => {
  const root = await fixture();
  const shadows = observeShadows();
  const dev = await createServer({
    root,
    vite: { server: { middlewareMode: true, ws: false, watch: null } },
  });
  const http = Fastify();
  try {
    const pageWarning = warning("/fr/status", "page", pageFile);
    const platformWarning = warning("/status", "page", pageFile, "platform");
    const initial = [
      pageWarning,
      platformWarning,
      warning("/api/live", "API route", "src/app/api/live/route.ts"),
      warning("/api/live", "API route", "layers/base/src/app/api/live/route.ts"),
      warning("/backend/live", "API route", "src/app/api/live/route.ts"),
      warning("/backend/live", "API route", "layers/base/src/app/api/live/route.ts"),
      warning("/backend/ready", "API route", "src/routes.ts"),
    ].sort();
    expect(shadows()).toEqual(initial);

    http.get("/*", (request, reply) => {
      reply.hijack();
      dev.middlewares(request.raw, reply.raw);
    });
    const response = await http.inject({ url: "/fr/status" });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe("runtime endpoint");

    const send = vi.spyOn(dev.ws, "send");
    const file = path.join(root, pageFile);
    const types = () => fs.readFile(path.join(root, "src/farm.d.ts"), "utf8");
    await fs.unlink(file);
    dev.watcher.emit("unlink", file);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "full-reload", path: "*" }));
    await expect.poll(types).not.toContain('"/status"');
    expect(shadows()).toEqual(initial);

    send.mockClear();
    await fs.writeFile(file, page);
    dev.watcher.emit("add", file);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "full-reload", path: "*" }));
    await expect.poll(types).toContain('"/status"');
    expect(shadows()).toEqual([...initial, pageWarning, platformWarning].sort());
  } finally {
    await http.close();
    await dev.close();
  }
});

it("warns at universal build discovery with the public path and serves the endpoint", async () => {
  const root = await fixture("/store");
  const shadows = observeShadows();
  const config = await resolveConfig(
    {
      ...(await loadConfig(root, undefined, "production")),
      root,
      deploy: { target: "vercel" },
    },
    "production",
  );
  await build(config, { root });
  expect(shadows()).toEqual([warning("/store/fr/status", "page", pageFile)]);
  const entry = path.join(root, config.deploy.outputDir, "functions/__nitro.func/index.mjs");
  // The child releases the built runtime's native modules before fixture cleanup on Windows.
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import assert from "node:assert/strict";
     const { default: handler } = await import(process.argv[1]);
     const response = await handler.fetch(new Request("http://localhost/store/fr/status"));
     assert.equal(response.status, 200);
     assert.equal(await response.text(), "runtime endpoint");`,
      pathToFileURL(entry).href,
    ],
    { cwd: root, timeout: 30_000 },
  );
}, 120_000);
