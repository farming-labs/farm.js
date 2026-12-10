// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config";
import { buildFarmRsc } from "../rsc-pipeline";
import { startProductionServer, type ProductionServer } from "./production-server";

// A browser that leaves a page while it streams closes the connection. The HTML render on the RSC
// pipeline stops there; that is not a render error, and the server should not log one.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const exampleModules = path.resolve(packageRoot, "../../examples/server-components/node_modules");
const roots = new Set<string>();
const servers = new Set<ProductionServer>();

afterEach(async () => {
  await Promise.all([...servers].map((server) => server.stop()));
  servers.clear();
  await Promise.all(
    [...roots].map((root) => fs.rm(root, { recursive: true, force: true, maxRetries: 10 })),
  );
  roots.clear();
});

const FILES: Record<string, string> = {
  "package.json": '{"name":"rsc-disconnect","version":"1.0.0","type":"module","private":true}',
  "farm.config.ts": `export default { deploymentId: "fixed", serverComponents: { mode: "rsc" } };`,
  "src/app/layout.tsx": `export default function Layout({ children }) {
  return <html><body>{children}</body></html>;
}`,
  // The shell streams first; the boundary resolves 500 ms later.
  "src/app/page.tsx": `import { Suspense } from "react";
async function Slow() {
  await new Promise((resolve) => setTimeout(resolve, 500));
  return <p>slow content</p>;
}
export default function Page() {
  return (
    <main>
      <h1>shell</h1>
      <Suspense fallback={<p>loading</p>}>
        <Slow />
      </Suspense>
    </main>
  );
}`,
  // A boundary that fails after the shell streams is a real render error.
  "src/app/broken/page.tsx": `import { Suspense } from "react";
async function Broken() {
  await new Promise((resolve) => setTimeout(resolve, 50));
  throw new Error("boundary failed");
}
export default function Page() {
  return (
    <main>
      <Suspense fallback={<p>loading</p>}>
        <Broken />
      </Suspense>
    </main>
  );
}`,
};

async function link(root: string, name: string, target: string) {
  const destination = path.join(root, "node_modules", ...name.split("/"));
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.symlink(await fs.realpath(target), destination, "junction");
}

async function createApp(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-rsc-disconnect-"));
  roots.add(root);
  await link(root, "@farm.js/core", packageRoot);
  for (const name of [
    "@farm.js/plugin",
    "@vitejs/plugin-rsc",
    "react-server-dom-webpack",
    "react",
    "react-dom",
    "vite",
  ]) {
    await link(root, name, path.join(exampleModules, ...name.split("/")));
  }
  for (const [file, source] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  return root;
}

const OUTPUT = path.join(".farm", ".output");

async function buildApp(root: string) {
  // As `farm build` runs it: vitest sets NODE_ENV to "test", which builds React's development JSX.
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const userConfig = await loadConfig(root, undefined, "production");
    await buildFarmRsc(userConfig as Record<string, unknown>, {
      root,
      preset: "node-server",
      outputDir: OUTPUT,
    });
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
}

describe("a production server on the RSC pipeline", () => {
  it("logs a failed boundary but not a client that leaves while a page streams", async () => {
    const root = await createApp();
    await buildApp(root);
    // srvx prints the listen line the helper waits for only while TEST is unset; vitest sets it.
    const server = await startProductionServer(path.join(root, OUTPUT, "server"), {
      env: { NODE_ENV: "production", TEST: "" },
    });
    servers.add(server);

    // Read the shell, then leave while the boundary is still pending.
    const leaving = new AbortController();
    const response = await fetch(`${server.origin}/`, { signal: leaving.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let shell = "";
    while (!shell.includes("loading")) {
      const { done, value } = await reader.read();
      if (done) break;
      shell += decoder.decode(value, { stream: true });
    }
    expect(shell).toContain("loading");
    expect(shell).not.toContain("slow content");
    leaving.abort();
    await reader.closed.catch(() => {});

    const full = await (await fetch(`${server.origin}/`)).text();
    expect(full).toContain("slow content");

    // A boundary that throws still logs. The server writes both logs to stderr in order, so once
    // this one arrives, a log from the earlier disconnect would be there too.
    await (await fetch(`${server.origin}/broken`)).text();
    await vi.waitFor(() => expect(server.output()).toContain("[RSC] SSR render error"));
    expect(server.output()).not.toContain("destination stream");
  }, 300_000);
});
