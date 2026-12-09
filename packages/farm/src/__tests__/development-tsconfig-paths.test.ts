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

const tsconfig = (target: string) =>
  JSON.stringify({
    compilerOptions: {
      jsx: "react-jsx",
      module: "esnext",
      moduleResolution: "bundler",
      paths: { "#lib/*": [`./src/${target}/*`] },
    },
  });

/** A page, an API route, and middleware that each import `#lib/value` through tsconfig `paths`. */
async function startApp(): Promise<{ origin: string; root: string }> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-tsconfig-paths-")),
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
    "farm.config.ts": `export default {
  images: { provider: "none" },
  telemetry: false,
  vite: { resolve: { tsconfigPaths: true } },
};`,
    "tsconfig.json": tsconfig("lib-a"),
    "src/lib-a/value.ts": 'export const value = "a";',
    "src/lib-b/value.ts": 'export const value = "b";',
    "src/app/page.tsx": `import React from "react";
import { value } from "#lib/value";
export default function Page() { return <main>{"page-" + value}</main>; }`,
    "src/app/api/value/route.ts": `import { value } from "#lib/value";
export function GET() { return Response.json({ value }); }`,
    "src/app/middleware.ts": `import { value } from "#lib/value";
export function middleware(_request: Request, context: { headers: Headers }) {
  context.headers.set("x-lib", value);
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
  return { origin: `http://localhost:${address.port}`, root };
}

describe("development tsconfig paths", () => {
  it("resolves imports through a paths target edited while the dev server runs", async () => {
    const { origin, root } = await startApp();
    const read = async () => {
      const page = await fetch(`${origin}/`);
      const api = await fetch(`${origin}/api/value`);
      return {
        page: /page-(\w)/.exec(await page.text())?.[1],
        api: ((await api.json()) as { value: string }).value,
        middleware: api.headers.get("x-lib"),
      };
    };

    expect(await read()).toEqual({ page: "a", api: "a", middleware: "a" });

    await fs.writeFile(path.join(root, "tsconfig.json"), tsconfig("lib-b"));
    await expect.poll(read, { timeout: 30_000 }).toEqual({ page: "b", api: "b", middleware: "b" });
  }, 60_000);
});
