// @vitest-environment node

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];
const children = new Set<ChildProcess>();

afterEach(async () => {
  await Promise.all(
    [...children].map(async (child) => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGTERM");
        await exited;
      }
    }),
  );
  children.clear();
  await Promise.all(
    roots
      .splice(0)
      .map((root) =>
        fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
      ),
  );
});

async function buildApp(): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-production-port-zero-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  const files: Record<string, string> = {
    "package.json": '{"type":"module","private":true}',
    "farm.config.ts": `export default { images: { provider: "none" }, telemetry: false };`,
    "src/app/layout.tsx": `export default function Layout({ children }) { return <main>{children}</main>; }`,
    "src/app/page.tsx": `export default function Home() { return <h1>Port zero</h1>; }`,
  };
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  const config = await resolveConfig(
    { ...(await loadConfig(root, undefined, "production")), root, srcDir: "src" },
    "production",
  );
  await build(config, { root, preset: "node-server" });
  return path.join(root, ".farm", ".output", "server");
}

/** Start the built entry with `PORT=0` and resolve with the port its `Listening on` line names. */
function listenOnPortZero(serverDirectory: string): Promise<number> {
  const child = spawn(process.execPath, [path.join(serverDirectory, "index.mjs")], {
    cwd: serverDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0", NITRO_PORT: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let output = "";
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`The server did not listen within 30 s.\n${output}`)),
      30_000,
    );
    const read = (chunk: Buffer) => {
      output += String(chunk);
      const port = /Listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1];
      if (port !== undefined) {
        clearTimeout(timeout);
        resolve(Number(port));
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`The server exited with ${code} before it listened.\n${output}`));
    });
  });
}

describe("the production Node entry", () => {
  it("binds a free port the operating system picks when PORT is 0", async () => {
    const serverDirectory = await buildApp();
    const ports = await Promise.all([
      listenOnPortZero(serverDirectory),
      listenOnPortZero(serverDirectory),
    ]);

    expect(new Set(ports).size).toBe(2);
    for (const port of ports) {
      expect(port).not.toBe(3000);
      const response = await fetch(`http://127.0.0.1:${port}/`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Port zero");
    }
  }, 240_000);
});
