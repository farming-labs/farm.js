// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer, type Plugin } from "vite";
import { expect, it, vi } from "vitest";
import { farmPlugin } from "../vite";
import { generateFarmTypeArtifacts } from "../type-artifacts";

vi.mock("../type-artifacts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../type-artifacts")>();
  return { ...original, generateFarmTypeArtifacts: vi.fn(original.generateFarmTypeArtifacts) };
});

// Stands in for Polyroute: Farm.js keys its native-route conventions on the plugin's name.
const polyroute: Plugin = {
  name: "polyroute",
  load(id) {
    if (id.endsWith("/route.rs")) return "export const GET = () => new Response('ok');";
  },
};

it("regenerates only the API client when a route declaration is deleted", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-native-route-declaration-"));
  const declarationPath = path.join(root, "src/app/api/primes/route.d.rs.ts");
  const apiTypesPath = path.join(root, "src/lib/api.generated.ts");
  await fs.mkdir(path.dirname(declarationPath), { recursive: true });
  await fs.writeFile(path.join(root, "src/app/api/primes/route.rs"), "// Rust\n");
  await fs.writeFile(
    declarationPath,
    'import type { TypedEndpoint } from "@farm.js/core/api";\nexport declare const GET: TypedEndpoint;\n',
  );
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [farmPlugin({ root, images: { provider: "none" }, telemetry: false }), polyroute],
    server: { middlewareMode: true },
  });
  const generate = vi.mocked(generateFarmTypeArtifacts);

  try {
    await vi.waitFor(
      async () => expect(await fs.readFile(apiTypesPath, "utf8")).toContain("typeof GET_primes"),
      { timeout: 10_000 },
    );
    generate.mockClear();

    await fs.rm(declarationPath);
    // Vite's watcher reports files under its resolved (real) root.
    server.watcher.emit(
      "unlink",
      path.join(server.config.root, "src/app/api/primes/route.d.rs.ts"),
    );

    await vi.waitFor(
      async () =>
        expect(await fs.readFile(apiTypesPath, "utf8")).toContain("get: TypedEndpoint<any, any>;"),
      { timeout: 10_000 },
    );
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0]![0]).toMatchObject({ polyroute: true, api: true, routes: false });
  } finally {
    await server.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 30_000);
