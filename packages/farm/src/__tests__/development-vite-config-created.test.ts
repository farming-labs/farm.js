// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViteDevServer } from "vite";
import { createServer } from "../server/create-server";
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

/** An app with no vite.config when the dev server starts. */
async function startApp(): Promise<{ origin: string; root: string; server: ViteDevServer }> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-vite-config-")),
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
    `export default { images: { provider: "none" }, telemetry: false };`,
  );
  await fs.mkdir(path.join(root, "src/app"), { recursive: true });
  await fs.writeFile(
    path.join(root, "src/app/page.tsx"),
    `import React from "react";
export default function Page() { return <main>home</main>; }`,
  );

  // The port goes in the config, as `farm dev --port` puts it: Vite's restart listens on that one.
  const port = await getAvailablePort();
  const server = await createServer({ root }, { port });
  servers.add(server);
  await server.listen(port);
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  return { origin: `http://localhost:${address.port}`, root, server };
}

// A Vite plugin that answers /__probe, so a request shows whether the dev server loaded it.
const viteConfig = (answer: string) => `export default {
  plugins: [
    {
      name: "probe",
      configureServer(server) {
        server.middlewares.use((request, response, next) =>
          request.url === "/__probe" ? response.end(${JSON.stringify(answer)}) : next(),
        );
      },
    },
  ],
};
`;

describe("development vite.config", () => {
  it("loads a vite.config created while the dev server runs", async () => {
    const { origin, root, server } = await startApp();
    const probe = async () => {
      const response = await fetch(`${origin}/__probe`);
      return response.ok ? response.text() : response.status;
    };
    expect(await probe()).toBe(404);

    // A config that fails to load keeps the running server, and the next save is loaded.
    const errors = vi.spyOn(server.config.logger, "error");
    await fs.writeFile(path.join(root, "vite.config.mjs"), "export default {\n");
    await vi.waitFor(
      () =>
        expect(errors.mock.calls.map(([message]) => String(message))).toContainEqual(
          expect.stringContaining("server restart failed"),
        ),
      { timeout: 30_000 },
    );
    expect(await probe()).toBe(404);

    await fs.writeFile(path.join(root, "vite.config.mjs"), viteConfig("created"));
    await expect.poll(probe, { timeout: 30_000 }).toBe("created");

    // From then on Vite watches the file it loaded, as for a config the app started with.
    await fs.writeFile(path.join(root, "vite.config.mjs"), viteConfig("edited"));
    await expect.poll(probe, { timeout: 30_000 }).toBe("edited");
  }, 90_000);
});
