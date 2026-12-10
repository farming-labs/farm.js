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

const tag = (value: string) => `export const tag = "${value}";`;
const defaultConfig = 'export default { images: { provider: "none" }, telemetry: false };';

/** An app whose middleware sets a header from a module it imports. */
async function startApp(
  farmConfig = defaultConfig,
): Promise<{ origin: string; editTag: (source: string) => Promise<void> }> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-middleware-imports-")),
  );
  temporaryRoots.add(root);

  await fs.mkdir(path.join(root, "node_modules"), { recursive: true });
  for (const pkg of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", pkg)),
      path.join(root, "node_modules", pkg),
      "junction",
    );
  }
  const files: Record<string, string> = {
    "package.json": '{"private":true,"type":"module"}',
    "farm.config.ts": farmConfig,
    "src/lib/tag.ts": tag("a"),
    "src/app/page.tsx": `import React from "react";
export default function Page() { return <main>home</main>; }`,
    "src/app/api/ping/route.ts": 'export function GET() { return new Response("pong"); }',
    "src/app/middleware.ts": `import { tag } from "../lib/tag";
export function middleware(_request: Request, context: { headers: Headers }) {
  context.headers.set("x-tag", tag);
}`,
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
  const tagFile = path.join(root, "src/lib/tag.ts");
  const editTag = async (source: string) => {
    await fs.writeFile(tagFile, source);
    // Chokidar can drop a quick second write to one file; tell Vite directly.
    server.watcher.emit("change", tagFile);
  };
  return { origin: `http://localhost:${address.port}`, editTag };
}

/** The `x-tag` header the middleware sets on a page and an API route. */
async function readTags(origin: string) {
  return {
    page: (await fetch(`${origin}/`)).headers.get("x-tag"),
    api: (await fetch(`${origin}/api/ping`)).headers.get("x-tag"),
  };
}

describe("development middleware imports", () => {
  it("runs middleware with an edited module it imports", async () => {
    const { origin, editTag } = await startApp();
    const read = () => readTags(origin);

    expect(await read()).toEqual({ page: "a", api: "a" });

    await editTag(tag("b"));
    await expect.poll(read, { timeout: 30_000 }).toEqual({ page: "b", api: "b" });

    // A broken edit keeps the loaded middleware, and the next good edit still applies.
    await editTag("export const tag = ;");
    expect(await read()).toEqual({ page: "b", api: "b" });
    await editTag(tag("c"));
    await expect.poll(read, { timeout: 30_000 }).toEqual({ page: "c", api: "c" });
  }, 90_000);

  it("runs the latest save when it lands while the server graph loads the one before", async () => {
    // Each transform of tag.ts takes 500ms, as a module in a large app can. Vite evaluates the
    // server graph again after each save, so the second save lands while it still loads the first.
    const { origin, editTag } = await startApp(`export default {
  images: { provider: "none" },
  telemetry: false,
  vite: {
    plugins: [{
      name: "slow-tag",
      async transform(_code, id) {
        if (id.endsWith("/lib/tag.ts")) await new Promise((resolve) => setTimeout(resolve, 500));
      },
    }],
  },
};`);
    const read = () => readTags(origin);

    expect(await read()).toEqual({ page: "a", api: "a" });
    await editTag(tag("b"));
    await expect.poll(read, { timeout: 30_000 }).toEqual({ page: "b", api: "b" });
    await editTag(tag("c"));
    await expect.poll(read, { timeout: 30_000 }).toEqual({ page: "c", api: "c" });
  }, 90_000);
});
