// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ViteDevServer } from "vite";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

// A docs page's URL answers HTML or Markdown depending on Accept, so a shared cache must key it
// on Accept. An adapter's page did not say so, and only a page that is also an app route got
// `Vary: Accept` from Markdown negotiation: a CDN served the cached HTML to agents asking for
// Markdown on farmjs.dev/docs/0.1, a docs root with no app routes.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();
const servers = new Set<ViteDevServer>();

afterEach(async () => {
  await Promise.all([...servers].map((server) => server.close()));
  servers.clear();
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

async function startDocsAdapterApp(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-docs-vary-"));
  temporaryRoots.add(root);

  await fs.mkdir(path.join(root, "node_modules"), { recursive: true });
  for (const pkg of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", pkg)),
      path.join(root, "node_modules", pkg),
      "junction",
    );
  }
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  await writeModule(root, "docs/guide.md", "---\ntitle: Guide\n---\n# Guide\n");
  const adapterServer = path.join(root, "docs-adapter/server.mjs");
  await writeModule(
    root,
    "docs-adapter/server.mjs",
    `export function createFarmDocsRuntimeHandler() {
  return async (request) => {
    if (new URL(request.url).pathname !== "/docs/guide") return null;
    if (request.headers.get("accept")?.includes("text/markdown")) {
      return new Response("# Guide", {
        headers: { "Content-Type": "text/markdown; charset=utf-8", Vary: "Accept" },
      });
    }
    return new Response(
      '<!doctype html><html><head></head><body><main data-docs-page="guide">Guide</main></body></html>',
      { headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  };
}`,
  );
  await fs.writeFile(
    path.join(root, "farm.config.ts"),
    `export default {
  docs: {
    enabled: true,
    entry: "/docs",
    contentDir: "docs",
    adapter: { id: "test-docs", protocol: 1, server: ${JSON.stringify(adapterServer)}, react: "react" },
  },
  images: { provider: "none" },
};`,
  );
  await writeModule(
    root,
    "src/app/layout.tsx",
    `import React from "react";
export default function Layout({ children }) { return <>{children}</>; }`,
  );
  await writeModule(
    root,
    "src/app/page.tsx",
    `import React from "react";
export default function Page() { return <main>home</main>; }`,
  );

  const server = await createServer({ root });
  servers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  return `http://localhost:${address.port}`;
}

describe("development docs adapter pages", () => {
  it("key the page on Accept, since its URL also answers Markdown", async () => {
    const origin = await startDocsAdapterApp();

    const page = await fetch(`${origin}/docs/guide`, { headers: { accept: "text/html" } });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain('data-docs-page="guide"');
    expect(page.headers.get("vary")).toMatch(/(^|,\s*)Accept(\s*,|$)/);

    const markdown = await fetch(`${origin}/docs/guide`, {
      headers: { accept: "text/markdown" },
    });
    expect(markdown.headers.get("content-type")).toContain("text/markdown");
    expect(await markdown.text()).toBe("# Guide");
  }, 60_000);
});
