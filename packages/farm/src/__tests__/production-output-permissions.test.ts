// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer, type StartProductionServerOptions } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const config = {
  srcDir: "src",
  images: { provider: "none" },
  telemetry: false,
  docs: { adapter: false, entry: "/docs", contentDir: "src/app/docs" },
};

const files = (root: string): Record<string, string> => ({
  "package.json": JSON.stringify({ private: true, type: "module" }),
  "farm.config.ts": `export default ${JSON.stringify(config)};\n`,
  "public/favicon.svg": `<svg xmlns="http://www.w3.org/2000/svg"></svg>`,
  "src/app/layout.tsx": `export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n`,
  "src/app/page.tsx": `export default function Page() { return <h1>Rendered from the output</h1>; }\n`,
  "src/app/docs/page.md": "# Guide\n",
  "src/app/api/access/route.ts": `
import { readFile, writeFile } from "node:fs/promises";

const attempt = (operation) => operation.then(() => "allowed", (error) => error.code);

export async function GET() {
  return Response.json({
    token: process.env.FARM_TEST_TOKEN ?? null,
    readSource: await attempt(readFile(${JSON.stringify(path.join(root, "package.json"))})),
    writeOutput: await attempt(writeFile(new URL("./written.txt", import.meta.url), "x")),
  });
}
`,
});

// The server used to look for the app's favicon in its source folder. A runtime that refuses the
// read stopped it before it listened.
describe("a node-server build that may read only its own output", () => {
  let root = "";
  let output = "";

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(packageRoot, ".tmp-production-output-permissions-"));
    output = path.join(root, ".farm", ".output");
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    // Junctions need no Windows privilege; the type is ignored on POSIX.
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    for (const [file, source] of Object.entries(files(root))) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source.trim());
    }
    const userConfig = await loadConfig(root, undefined, "production");
    const resolved = await resolveConfig({ ...userConfig, root }, "production");
    await build(resolved, { root, preset: "node-server" });
  }, 180_000);

  afterAll(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function expectServes(options: StartProductionServerOptions, token: string | null) {
    const server = await startProductionServer(path.join(output, "server"), {
      ...options,
      env: { FARM_TEST_TOKEN: "secret" },
    });
    try {
      const page = await fetch(`${server.origin}/`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Rendered from the output");

      // Public files sit beside the server's folder, not in it.
      const favicon = await fetch(`${server.origin}/favicon.svg`);
      expect(favicon.status).toBe(200);
      expect(await favicon.text()).toContain("<svg");

      // The build found the favicon: the server may not read the folder it came from.
      const docs = await fetch(`${server.origin}/docs`, { headers: { accept: "text/html" } });
      expect(await docs.text()).toContain('<link rel="icon" href="/favicon.svg"');

      const access = await fetch(`${server.origin}/api/access`);
      expect(await access.json()).toEqual({
        token,
        readSource: "ERR_ACCESS_DENIED",
        writeOutput: "ERR_ACCESS_DENIED",
      });
    } finally {
      await server.stop();
    }
    return server.process;
  }

  it("serves under Node's permission model", async () => {
    await expectServes(
      {
        args: [
          "--permission",
          `--allow-fs-read=${output}`,
          // Node 25 and newer also ask for the network.
          ...(process.allowedNodeEnvironmentFlags.has("--allow-net") ? ["--allow-net"] : []),
        ],
      },
      "secret",
    );
  }, 60_000);
});
