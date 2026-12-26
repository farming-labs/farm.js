// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import { startProductionServer } from "./production-server";

/**
 * `notFound()` and `redirect()` come from `@farm.js/core/navigation`, which also exports React's
 * router hooks and so imports React. An app on another renderer doesn't install React, so a page
 * that called `notFound()` answered 500 in development ("Cannot find package 'react'") and failed
 * `farm build`. The monorepo hid it: core's own node_modules has React, so every test resolved it.
 * These tests check what the entry resolves to, and that the build output never imports React.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];
const servers: ViteDevServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(
    roots
      .splice(0)
      .map((root) =>
        fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
      ),
  );
});

const renderer = {
  name: "plain",
  vite: "plain-renderer/vite",
  server: "plain-renderer/server",
  client: "plain-renderer/client",
  capabilities: { functionComponents: true },
};

const rendererFiles: Record<string, string> = {
  "package.json": JSON.stringify({
    name: "plain-renderer",
    type: "module",
    exports: {
      ".": "./index.js",
      "./server": "./server.js",
      "./client": "./client.js",
      "./vite": "./vite.js",
    },
  }),
  "index.js": `export const Fragment = Symbol.for("plain.fragment");
export function Suspense(props) { return props.children; }
export function createElement(type, props, ...children) {
  const rest = { ...props };
  if (children.length > 0) rest.children = children.length === 1 ? children[0] : children;
  return { $$plain: true, type, props: rest };
}
export function isValidElement(value) {
  return typeof value === "object" && value !== null && value.$$plain === true;
}
export function renderToString(node) {
  if (node == null || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(renderToString).join("");
  if (!isValidElement(node)) return String(node);
  const { type, props } = node;
  if (type === Fragment) return renderToString(props.children);
  if (typeof type === "function") return renderToString(type(props));
  return "<" + type + ">" + renderToString(props.children) + "</" + type + ">";
}
`,
  "server.js": `export { Fragment, Suspense, createElement, isValidElement, renderToString } from "./index.js";
export const name = "plain";
`,
  "client.js": `export { Fragment, Suspense, createElement, isValidElement } from "./index.js";
export function createRoot() { return { render() {}, unmount() {} }; }
export function hydrateRoot() { return createRoot(); }
`,
  "vite.js": "export function createFarmRendererPlugin() { return []; }\n",
};

async function createApp(
  config: Record<string, unknown>,
  appFiles: Record<string, string> = {},
): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-navigation-without-react-"));
  roots.push(root);
  const coreLink = path.join(root, "node_modules", "@farm.js", "core");
  await fs.mkdir(path.dirname(coreLink), { recursive: true });
  await fs.symlink(await fs.realpath(packageRoot), coreLink, "junction");
  const files: Record<string, string> = {
    "package.json": '{"type":"module","private":true}',
    "farm.config.ts": `export default ${JSON.stringify({ ...config, images: { provider: "none" }, telemetry: false })};\n`,
    "src/app/crops/[name]/page.js": `import { createElement as h } from "plain-renderer";
import { notFound } from "@farm.js/core/navigation";
export default function Crop({ params }) {
  if (params.name !== "wheat") notFound();
  return h("p", null, "Crop: " + params.name);
}
`,
    ...appFiles,
    ...Object.fromEntries(
      Object.entries(rendererFiles).map(([file, source]) => [
        `node_modules/plain-renderer/${file}`,
        source,
      ]),
    ),
  };
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  return root;
}

async function resolveEntry(
  server: ViteDevServer,
  root: string,
  entry = "@farm.js/core/navigation",
) {
  const page = path.join(root, "src", "app", "crops", "[name]", "page.js");
  const resolve = async (environment: "client" | "ssr") => {
    const { pluginContainer, depsOptimizer } = server.environments[environment];
    const id = (await pluginContainer.resolveId(entry, page))?.id ?? "";
    // The browser gets a pre-bundled copy: compare the entry it was made from.
    const prebundled = depsOptimizer?.metadata.depInfoList.find(
      ({ file }) => file === id.split("?", 1)[0],
    );
    return path
      .relative(packageRoot, prebundled?.src ?? id)
      .split(path.sep)
      .join("/");
  };
  return { client: await resolve("client"), ssr: await resolve("ssr") };
}

async function listFiles(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const file = path.join(directory, entry.name);
      return entry.isDirectory() ? listFiles(file) : [file];
    }),
  );
  return nested.flat();
}

/** Builds the app in `root` and returns the modules that import React in a Vite build. */
async function buildAndCollectReactImports(root: string): Promise<string[]> {
  const config = await resolveConfig(
    { ...(await loadConfig(root, undefined, "production")), root, srcDir: "src" },
    "production",
  );
  const reactImports: string[] = [];
  config.vite = {
    ...config.vite,
    plugins: [
      ...(config.vite?.plugins ?? []),
      {
        name: "test:react-imports",
        enforce: "pre",
        resolveId(id: string, importer?: string) {
          if (/^react(?:-dom)?(?:\/|$)/.test(id)) reactImports.push(`${importer} -> ${id}`);
          return null;
        },
      },
    ],
  };
  await build(config, { root, preset: "node-server" });
  return reactImports;
}

describe("@farm.js/core/navigation in an app on another renderer", () => {
  it("resolves to the entry without React, and notFound() answers 404 in development", async () => {
    const root = await createApp({ renderer });
    const server = await createServer({ root, renderer, images: { provider: "none" } });
    servers.push(server);
    await server.listen(await getAvailablePort());

    expect(await resolveEntry(server, root)).toEqual({
      client: "dist/internal/navigation-neutral.mjs",
      ssr: "dist/internal/navigation-neutral.mjs",
    });

    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    const origin = `http://localhost:${address.port}`;
    const found = await fetch(`${origin}/crops/wheat`);
    expect(found.status).toBe(200);
    expect(await found.text()).toContain("<p>Crop: wheat</p>");
    const missing = await fetch(`${origin}/crops/oats`);
    expect(missing.status).toBe(404);
    await missing.body?.cancel();
  }, 60_000);

  it("builds a server that never imports React, and notFound() answers 404", async () => {
    const root = await createApp({ renderer });
    const config = await resolveConfig(
      { ...(await loadConfig(root, undefined, "production")), root, srcDir: "src" },
      "production",
    );
    await build(config, { root, preset: "node-server" });

    const serverDir = path.join(root, ".farm", ".output", "server");
    const serverFiles = await listFiles(serverDir);
    expect(serverFiles.some((file) => file.split(path.sep).includes("react"))).toBe(false);
    for (const file of serverFiles.filter((name) => /\.m?js$/.test(name))) {
      const source = await fs.readFile(file, "utf8");
      expect(source, path.relative(serverDir, file)).not.toMatch(
        /\bfrom\s*["']react(?:-dom)?(?:\/[^"']*)?["']|import\(\s*["']react(?:-dom)?["']\s*\)/,
      );
    }

    const server = await startProductionServer(serverDir);
    try {
      const found = await fetch(`${server.origin}/crops/wheat`);
      expect(found.status).toBe(200);
      expect(await found.text()).toContain("<p>Crop: wheat</p>");
      const missing = await fetch(`${server.origin}/crops/oats`);
      expect(missing.status).toBe(404);
      await missing.body?.cancel();
    } finally {
      await server.stop();
    }
  }, 240_000);
});

/**
 * `@farm.js/core/i18n/client` has React hooks next to `t()` and `format`. A build's browser entry
 * imports it once `i18n` is configured, and so does what browser code gets for
 * `@farm.js/core/i18n/server`, so `farm build` failed in every localized app without React.
 */
describe("@farm.js/core/i18n/client in an app on another renderer", () => {
  const i18n = { locales: ["en", "fr"], defaultLocale: "en" };
  const appFiles = {
    "src/messages/en.json": '{"crop":"Wheat"}',
    "src/messages/fr.json": '{"crop":"Bl\u00e9"}',
    "src/app/market/page.js": `"use client";
import { createElement as h } from "plain-renderer";
import { format } from "@farm.js/core/i18n/client";
import { t } from "@farm.js/core/i18n/server";
export default function Market() {
  return h("p", null, t("crop") + ": " + format.currency(49, "EUR"));
}
`,
  };

  it("resolves to the entry without React in development", async () => {
    const root = await createApp({ renderer, i18n }, appFiles);
    const server = await createServer({ root, renderer, i18n, images: { provider: "none" } });
    servers.push(server);

    expect(await resolveEntry(server, root, "@farm.js/core/i18n/client")).toEqual({
      client: "dist/internal/i18n-client-neutral.mjs",
      ssr: "dist/internal/i18n-client-neutral.mjs",
    });
  }, 60_000);

  it("builds a localized app without importing React", async () => {
    const root = await createApp({ renderer, i18n }, appFiles);
    expect(await buildAndCollectReactImports(root)).toEqual([]);

    const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    try {
      const english = await fetch(`${server.origin}/market`);
      expect(await english.text()).toContain("<p>Wheat: \u20ac49.00</p>");
      const french = await fetch(`${server.origin}/fr/market`);
      expect(await french.text()).toContain("<p>Bl\u00e9: 49,00\u00a0\u20ac</p>");
    } finally {
      await server.stop();
    }
  }, 240_000);
});

/**
 * The package root exports React's components and hooks next to `defineRoutes()`, `notFound()` and
 * the rest of the server API, so a routes file, a page or an API route that imported any of it
 * failed `farm dev` and `farm build` in an app without React.
 */
describe("@farm.js/core in an app without React", () => {
  const appFiles = {
    "src/routes.js": `import { createEndpoint, defineRoutes } from "@farm.js/core";
export default defineRoutes(({ api }) => [
  api("/harvest.json", {
    GET: createEndpoint({ method: "GET" }, async () => Response.json({ tons: 7 })),
  }),
]);
`,
    "src/app/fields/[name]/page.js": `"use client";
import { createElement as h } from "plain-renderer";
import { notFound } from "@farm.js/core";
export default function Field({ params }) {
  if (params.name !== "north") notFound();
  return h("p", null, "Field: " + params.name);
}
`,
  };

  async function expectAnswers(origin: string) {
    const api = await fetch(`${origin}/harvest.json`);
    expect(await api.json()).toEqual({ tons: 7 });
    const found = await fetch(`${origin}/fields/north`);
    expect(await found.text()).toContain("<p>Field: north</p>");
    const missing = await fetch(`${origin}/fields/south`);
    expect(missing.status).toBe(404);
    await missing.body?.cancel();
  }

  it("resolves to the entry without React in development", async () => {
    const root = await createApp({ renderer }, appFiles);
    const server = await createServer({ root, renderer, images: { provider: "none" } });
    servers.push(server);
    await server.listen(await getAvailablePort());

    expect((await resolveEntry(server, root, "@farm.js/core")).ssr).toBe(
      "dist/internal/root-neutral.mjs",
    );
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    await expectAnswers(`http://localhost:${address.port}`);
  }, 60_000);

  it("builds an app without importing React", async () => {
    const root = await createApp({ renderer }, appFiles);
    expect(await buildAndCollectReactImports(root)).toEqual([]);

    const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    try {
      await expectAnswers(server.origin);
    } finally {
      await server.stop();
    }
  }, 240_000);

  it("resolves to the entry without React in a backend-only app", async () => {
    const root = await createApp({ renderer: false }, appFiles);
    await fs.rm(path.join(root, "src", "app"), { recursive: true });
    const server = await createServer({ root, renderer: false });
    servers.push(server);

    expect((await resolveEntry(server, root, "@farm.js/core")).ssr).toBe(
      "dist/internal/root-neutral.mjs",
    );
  }, 60_000);
});

/**
 * `@farm.js/core/client` exports `Link` and React hooks next to `createIntegrations()`,
 * `navigateTo()` and more, so a page that imported any of them failed in an app without React. A
 * build's browser entry imports it too once `cache.client.adapter` is set.
 */
describe("@farm.js/core/client in an app on another renderer", () => {
  const cache = { client: { adapter: "./src/cache-adapter" } };
  const appFiles = {
    "src/cache-adapter.js": `import { defineClientCacheAdapter } from "@farm.js/core/client";
const entries = new Map();
export default defineClientCacheAdapter({
  keys: async () => [...entries.keys()],
  get: async (key) => entries.get(key) ?? null,
  set: async (key, entry) => void entries.set(key, entry),
  delete: async (key) => void entries.delete(key),
  clear: async () => entries.clear(),
});
`,
    "src/app/market/page.js": `"use client";
import { createElement as h } from "plain-renderer";
import { createIntegrations, navigateTo } from "@farm.js/core/client";
export default function Market() {
  return h("p", null, [typeof createIntegrations, typeof navigateTo].join(" "));
}
`,
  };

  it("resolves to the entry without React in development", async () => {
    const root = await createApp({ renderer, cache }, appFiles);
    const server = await createServer({ root, renderer, cache, images: { provider: "none" } });
    servers.push(server);

    expect(await resolveEntry(server, root, "@farm.js/core/client")).toEqual({
      client: "dist/internal/client-neutral.mjs",
      ssr: "dist/internal/client-neutral.mjs",
    });
  }, 60_000);

  it("builds an app without importing React", async () => {
    const root = await createApp({ renderer, cache }, appFiles);
    expect(await buildAndCollectReactImports(root)).toEqual([]);

    const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    try {
      const response = await fetch(`${server.origin}/market`);
      expect(await response.text()).toContain("<p>function function</p>");
    } finally {
      await server.stop();
    }
  }, 240_000);
});

describe("@farm.js/core/navigation with React's API", () => {
  it("keeps the entry with React's hooks in a React app", async () => {
    const root = await createApp({});
    const server = await createServer({ root, images: { provider: "none" } });
    servers.push(server);

    expect(await resolveEntry(server, root)).toEqual({
      client: "dist/navigation.mjs",
      ssr: "dist/navigation.mjs",
    });
  }, 60_000);

  it("keeps the entry in a Preact app, whose plugin runs React's hooks on preact/compat", async () => {
    const preactRenderer = { ...renderer, name: "preact" };
    const root = await createApp({ renderer: preactRenderer });
    const server = await createServer({
      root,
      renderer: preactRenderer,
      images: { provider: "none" },
    });
    servers.push(server);

    expect(await resolveEntry(server, root)).toEqual({
      client: "dist/navigation.mjs",
      ssr: "dist/navigation.mjs",
    });
  }, 60_000);
});
