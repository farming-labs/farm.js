// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ViteDevServer } from "vite";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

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

const component = (label: string) => `import React from "react";
export function ProgPage() { return <main>{"page-${label}"}</main>; }`;
const handler = (label: string) => `export function GET() { return new Response("api-${label}"); }`;

/** An app whose `src/routes.tsx` defines a page or an API route from a module it imports. */
async function startApp(routes: string): Promise<{ origin: string; root: string }> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-programmatic-route-imports-")),
  );
  temporaryRoots.add(root);

  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  // routes.tsx imports defineRoutes from Farm.js.
  await fs.symlink(
    await fs.realpath(packageRoot),
    path.join(root, "node_modules", "@farm.js", "core"),
    "junction",
  );
  for (const pkg of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", pkg)),
      path.join(root, "node_modules", pkg),
      "junction",
    );
  }
  const files: Record<string, string> = {
    "package.json": '{"private":true,"type":"module"}',
    "farm.config.ts": 'export default { images: { provider: "none" }, telemetry: false };',
    "src/app/layout.tsx": `import React from "react";
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html><body>{children}</body></html>;
}`,
    "src/features/prog.tsx": component("a"),
    "src/features/feed.ts": handler("a"),
    "src/routes.tsx": routes,
  };
  for (const [file, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }

  const server = await createServer({ root });
  servers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  return { origin: `http://localhost:${address.port}`, root };
}

describe("development programmatic route imports", () => {
  it("renders an edited component that a routes file's page imports", async () => {
    const { origin, root } = await startApp(`import { defineRoutes } from "@farm.js/core";
import { ProgPage } from "./features/prog";
export default defineRoutes(({ page }) => [page("/prog", { component: ProgPage })]);`);
    const read = async () => /page-(\w)/.exec(await (await fetch(`${origin}/prog`)).text())?.[1];

    expect(await read()).toBe("a");

    await fs.writeFile(path.join(root, "src/features/prog.tsx"), component("b"));
    await expect.poll(read, { timeout: 30_000 }).toBe("b");
  }, 60_000);

  it("serves an edited handler that a routes file's API route imports", async () => {
    const { origin, root } = await startApp(`import { defineRoutes } from "@farm.js/core";
import { GET } from "./features/feed";
export default defineRoutes(({ api }) => [api("/feed", { GET })]);`);
    const read = async () => (await fetch(`${origin}/feed`)).text();

    expect(await read()).toBe("api-a");

    await fs.writeFile(path.join(root, "src/features/feed.ts"), handler("b"));
    await expect.poll(read, { timeout: 30_000 }).toBe("api-b");
  }, 60_000);
});
