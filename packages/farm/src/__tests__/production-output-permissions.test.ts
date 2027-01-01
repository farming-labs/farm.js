// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer, type StartProductionServerOptions } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const hasRuld = spawnSync("ruld", ["--version"], { stdio: "ignore" }).status === 0;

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
  "src/app/docs/page.md": "# Guide\n\nWritten in the source folder.\n",
  "src/app/api/access/route.ts": `
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const attempt = (operation) => operation.then(() => "allowed", (error) => error.code);

export async function GET(request) {
  const service = new URL(request.url).searchParams.get("service");
  return Response.json({
    token: process.env.FARM_TEST_TOKEN ?? null,
    tokenListed: Object.keys(process.env).includes("FARM_TEST_TOKEN"),
    connect: await attempt(fetch(service)),
    runProgram: await attempt((async () => promisify(execFile)(process.execPath, ["--version"]))()),
    readSource: await attempt(readFile(${JSON.stringify(path.join(root, "package.json"))})),
    writeOutput: await attempt(writeFile(new URL("./written.txt", import.meta.url), "x")),
  });
}
`,
});

// The server used to look for the app's favicon in its source folder, and to write a variable of
// its own to the environment. A runtime that refuses either stopped it before it listened.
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

  /** Checks the app works, and that everything but `allowed` is refused. Returns the process. */
  async function expectServes(
    options: StartProductionServerOptions,
    allowed: { token: string | null; tokenListed: boolean; connect: string },
  ) {
    // A service the server has no reason to reach.
    const service = createServer((_request, response) => response.end("private"));
    await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
    const { port } = service.address() as AddressInfo;
    let server: Awaited<ReturnType<typeof startProductionServer>> | undefined;
    try {
      server = await startProductionServer(path.join(output, "server"), {
        ...options,
        env: { FARM_TEST_TOKEN: "secret" },
      });
      const page = await fetch(`${server.origin}/`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Rendered from the output");

      // Public files sit beside the server's folder, not in it.
      const favicon = await fetch(`${server.origin}/favicon.svg`);
      expect(favicon.status).toBe(200);
      expect(await favicon.text()).toContain("<svg");

      // The build found the favicon: the server may not read the folder it came from.
      const docs = await fetch(`${server.origin}/docs`, { headers: { accept: "text/html" } });
      const docsHtml = await docs.text();
      expect(docsHtml).toContain('<link rel="icon" href="/favicon.svg"');

      // The output carries the content, which pages, search, and llms.txt read.
      expect(docsHtml).toContain("Written in the source folder.");
      const search = await fetch(`${server.origin}/api/docs?query=source%20folder`);
      expect(await search.text()).toContain('"/docs');
      const llms = await fetch(`${server.origin}/llms-full.txt`);
      expect(await llms.text()).toContain("Written in the source folder.");

      const access = await fetch(
        `${server.origin}/api/access?service=${encodeURIComponent(`http://127.0.0.1:${port}/`)}`,
      );
      expect(await access.json()).toEqual({
        ...allowed,
        runProgram: "ERR_ACCESS_DENIED",
        readSource: "ERR_ACCESS_DENIED",
        writeOutput: "ERR_ACCESS_DENIED",
      });
    } finally {
      await server?.stop();
      await new Promise((resolve) => service.close(resolve));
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
      // Node's model covers neither variables nor, before Node 25, connections.
      { token: "secret", tokenListed: true, connect: "allowed" },
    );
  }, 60_000);

  // CI runs this on the Ruld version the deployment docs name.
  it.skipIf(!hasRuld)(
    "serves on Ruld with the grant the deployment docs give",
    async () => {
      const child = await expectServes(
        {
          command: "ruld",
          args: (port) => [
            "start",
            ...["--allow-fs-read", output],
            ...["--listen", String(port)],
            ...["--env", "HOST", "--env", "PORT", "--env", "NODE_ENV"],
          ],
        },
        // No flag grants the variable or the service.
        { token: null, tokenListed: false, connect: "ERR_ACCESS_DENIED" },
      );
      // SIGTERM drains and ends the server as on Node.
      expect(child.exitCode).toBe(0);
    },
    60_000,
  );
});
