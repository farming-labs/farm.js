// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();
const devServers = new Set<ViteDevServer>();

afterEach(async () => {
  await Promise.all([...devServers].map((server) => server.close()));
  devServers.clear();
  await Promise.all(
    [...temporaryRoots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  temporaryRoots.clear();
});

// `plugins` skips false, null and undefined entries and flattens nested arrays, so
// `condition && plugin()` and plugin presets work. The production server reads the config
// module itself, so it must treat the entries the same way.
const CONFIG = `import { definePlugin } from "@farm.js/core";
const status = definePlugin({
  name: "test:status",
  runtime: { endpoints: [{ path: "/status", handler: () => new Response("status ok") }] },
});
const nested = definePlugin({
  name: "test:nested",
  runtime: { endpoints: [{ path: "/nested", handler: () => new Response("nested ok") }] },
});
const disabled = process.env.FARM_TEST_UNSET === "1";
export default {
  renderer: false,
  telemetry: false,
  images: { provider: "none" },
  plugins: [status, null, undefined, disabled && nested, [nested, [false]]],
};
`;

async function createApp(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-plugin-entries-"));
  temporaryRoots.add(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  await fs.mkdir(path.join(root, "src", "app", "api", "ping"), { recursive: true });
  await fs.writeFile(path.join(root, "package.json"), '{"type":"module","private":true}');
  await fs.writeFile(path.join(root, "farm.config.ts"), CONFIG);
  await fs.writeFile(
    path.join(root, "src", "app", "api", "ping", "route.ts"),
    `export function GET() { return new Response("pong"); }`,
  );
  return root;
}

async function readEndpoints(origin: string) {
  const answers: Record<string, string> = {};
  for (const pathname of ["/status", "/nested"]) {
    const response = await fetch(origin + pathname);
    answers[pathname] = `${response.status} ${await response.text()}`;
  }
  return answers;
}

const EXPECTED = { "/status": "200 status ok", "/nested": "200 nested ok" };

describe("plugins entries", () => {
  it("skips falsy entries and flattens nested arrays in farm dev", async () => {
    const root = await createApp();
    const server = await createServer({ root });
    devServers.add(server);
    await server.listen(await getAvailablePort());
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");

    expect(await readEndpoints(`http://localhost:${address.port}`)).toEqual(EXPECTED);
  }, 60_000);

  it("skips falsy entries and flattens nested arrays in the production server", async () => {
    const root = await createApp();
    const config = await resolveConfig(
      { ...(await loadConfig(root, undefined, "production")), root, srcDir: "src" },
      "production",
    );
    await build(config, { root, preset: "node-server" });
    const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    try {
      expect(await readEndpoints(server.origin)).toEqual(EXPECTED);
    } finally {
      await server.stop();
    }
  }, 180_000);
});
