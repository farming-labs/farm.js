// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer, type ProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const hasDeno = spawnSync("deno", ["--version"], { stdio: "ignore" }).status === 0;

const files: Record<string, string> = {
  "package.json": JSON.stringify({ private: true, type: "module" }),
  "farm.config.ts": `export default ${JSON.stringify({ srcDir: "src", images: { provider: "none" }, telemetry: false })};\n`,
  "src/app/layout.tsx": `export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n`,
  "src/app/page.tsx": `export default function Page() { return <h1>Rendered on Deno</h1>; }\n`,
  "src/app/api/runtime/route.ts": `
export function GET() {
  return Response.json({ deno: typeof globalThis.Deno === "object" });
}
`,
};

// CI runs this on Deno 2.4.0, the oldest version the deployment docs support. Deno 2.9 and
// newer also load a builtin by its bare id, so only an older Deno fails when the server imports
// `zlib` instead of `node:zlib`.
describe.skipIf(!hasDeno)("a deno-server build on Deno", () => {
  let root = "";
  let server: ProductionServer | undefined;

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(packageRoot, ".tmp-production-deno-server-"));
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    // Junctions need no Windows privilege; the type is ignored on POSIX.
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source.trim());
    }
    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig({ ...userConfig, root }, "production");
    await build(config, { root, preset: "deno-server" });
    // The command the deployment docs give. srvx prints the line the helper waits for only
    // while `TEST` is unset.
    server = await startProductionServer(path.join(root, ".farm", ".output", "server"), {
      command: "deno",
      args: ["run", "--allow-read", "--allow-net", "--allow-env"],
      env: { TEST: "" },
    });
  }, 180_000);

  afterAll(async () => {
    await server?.stop();
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("serves a rendered page and an API route", async () => {
    const page = await fetch(`${server!.origin}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Rendered on Deno");

    const route = await fetch(`${server!.origin}/api/runtime`);
    expect(route.status).toBe(200);
    expect(await route.json()).toEqual({ deno: true });
  }, 60_000);
});
