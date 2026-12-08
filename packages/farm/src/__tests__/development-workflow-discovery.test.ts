// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViteDevServer } from "vite";
import { createServer } from "../server/create-server";
import { logger } from "../utils";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();
const servers = new Set<ViteDevServer>();

afterEach(async () => {
  vi.restoreAllMocks();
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

/** An app with no workflow directory when `farm dev` starts. */
async function startApp(): Promise<{ origin: string; root: string }> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-workflows-")),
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
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  await fs.writeFile(
    path.join(root, "farm.config.ts"),
    `export default {
  images: { provider: "none" },
  telemetry: false,
  workflows: { allowUnsecured: true },
};`,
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
  return { origin: `http://localhost:${address.port}`, root };
}

const workflow = (fields: string) => `import { description } from "../lib/description";
export default { ${fields} description };
`;

describe("development workflow modules", () => {
  it("serves workflow modules added, edited, and removed while it runs", async () => {
    const { origin, root } = await startApp();
    const list = async () => {
      const response = await fetch(`${origin}/api/_farm/workflows`);
      return response.ok ? response.json() : response.status;
    };
    const run = async (id: string) => {
      const response = await fetch(`${origin}/api/_farm/workflows/${id}`, { method: "POST" });
      return response.ok ? response.json() : response.status;
    };

    expect(await list()).toBe(404);

    await writeModule(root, "src/lib/description.ts", `export const description = "Sync users.";`);
    await writeModule(root, "src/jobs/sync-users.ts", workflow("run: () => ({ synced: 1 }),"));
    await expect.poll(list, { timeout: 10_000 }).toEqual({
      workflows: [
        {
          id: "sync-users",
          description: "Sync users.",
          schedule: [],
          timezone: null,
          path: "/api/_farm/workflows/sync-users",
        },
      ],
    });
    expect(await run("sync-users")).toEqual({ id: "sync-users", ok: true, result: { synced: 1 } });

    // A new id and schedule replace the ones the module had.
    await writeModule(
      root,
      "src/jobs/sync-users.ts",
      workflow(`id: "user-sync", schedule: "0 * * * *", run: () => ({ synced: 2 }),`),
    );
    await expect.poll(list, { timeout: 10_000 }).toMatchObject({
      workflows: [{ id: "user-sync", schedule: ["0 * * * *"] }],
    });
    expect(await run("user-sync")).toEqual({ id: "user-sync", ok: true, result: { synced: 2 } });
    expect(await run("sync-users")).toBe(404);

    // A module the workflow imports.
    await writeModule(
      root,
      "src/lib/description.ts",
      `export const description = "Sync every user.";`,
    );
    await expect.poll(list, { timeout: 10_000 }).toMatchObject({
      workflows: [{ id: "user-sync", description: "Sync every user." }],
    });

    // A module that fails discovery keeps the workflows found before it.
    const warn = vi.spyOn(logger, "warn");
    await writeModule(
      root,
      "src/jobs/copy.ts",
      workflow(`id: "user-sync", run: () => ({ copied: true }),`),
    );
    await expect
      .poll(() => warn.mock.calls.map(([message]) => String(message)), { timeout: 10_000 })
      .toContainEqual(expect.stringContaining('Duplicate Farm workflow id "user-sync"'));
    expect(await list()).toMatchObject({ workflows: [{ id: "user-sync" }] });
    expect(await run("user-sync")).toEqual({ id: "user-sync", ok: true, result: { synced: 2 } });

    await fs.rm(path.join(root, "src/jobs/copy.ts"));
    await fs.rm(path.join(root, "src/jobs/sync-users.ts"));
    await expect.poll(list, { timeout: 10_000 }).toBe(404);
    expect(await run("user-sync")).toBe(404);
  }, 60_000);
});
