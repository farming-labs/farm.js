// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...temporaryRoots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  temporaryRoots.clear();
});

// `plugins` skips false, null and undefined and flattens nested arrays. The production server
// reads the plugins from the config module itself, so it must do the same: a null entry used to
// crash the server when it loaded, and the plugins in a nested array never ran.
describe("plugins entries in the production server", () => {
  it("skips empty entries and runs plugins from nested arrays", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-prod-plugin-entries-"));
    temporaryRoots.add(root);
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    await fs.writeFile(path.join(root, "package.json"), '{"type":"module","private":true}');
    await fs.mkdir(path.join(root, "src", "app", "api", "ok"), { recursive: true });
    await fs.writeFile(
      path.join(root, "src", "app", "api", "ok", "route.ts"),
      "export function GET() { return new Response('ok'); }",
    );
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      `import { definePlugin } from "@farm.js/core";
const probe = (name: string) =>
  definePlugin({
    name,
    runtime: { endpoints: [{ path: "/" + name, handler: () => new Response(name + " ok") }] },
  });
const enabled = false;
export default {
  renderer: false,
  telemetry: false,
  images: { provider: "none" },
  plugins: [null, enabled && probe("disabled"), undefined, [probe("outer"), [probe("inner")]]],
};`,
    );

    const config = await resolveConfig(
      { ...(await loadConfig(root, undefined, "production")), root, srcDir: "src" },
      "production",
    );
    await build(config, { root, preset: "node-server" });

    const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    try {
      for (const name of ["outer", "inner"]) {
        const response = await fetch(`${server.origin}/${name}`);
        expect(response.status, server.output()).toBe(200);
        expect(await response.text()).toBe(`${name} ok`);
      }
    } finally {
      await server.stop();
    }
  }, 120_000);
});
