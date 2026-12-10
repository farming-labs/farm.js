// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config";
import { buildFarmRsc } from "../rsc-pipeline";
import { startProductionServer, type ProductionServer } from "./production-server";

// notFound() and redirect() are control flow, not render errors: on the RSC pipeline the server
// answers them with a 404 or a redirect, and logs no render error for them.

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
  "package.json": '{"name":"rsc-navigation-log","version":"1.0.0","type":"module","private":true}',
  "farm.config.ts": `export default { deploymentId: "fixed", serverComponents: { mode: "rsc" } };`,
  "src/app/layout.tsx": `export default function Layout({ children }) {
  return <html><body>{children}</body></html>;
}`,
  "src/app/page.tsx": `export default function Page() {
  return <main>home</main>;
}`,
  // Synchronous pages run inside the RSC render, so their notFound() and redirect() reach SSR.
  "src/app/missing/page.tsx": `import { notFound } from "@farm.js/core/navigation";
export default function Page() {
  notFound();
}`,
  "src/app/moved/page.tsx": `import { redirect } from "@farm.js/core/navigation";
export default function Page() {
  redirect("/");
}`,
  // A boundary that fails after the shell streams is a real render error.
  "src/app/broken/page.tsx": `import { Suspense } from "react";
export const dynamic = "force-dynamic";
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
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-rsc-navigation-log-"));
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
  it("logs a failed boundary but not a page's notFound() or redirect()", async () => {
    const root = await createApp();
    await buildApp(root);
    // srvx prints the listen line the helper waits for only while TEST is unset; vitest sets it.
    const server = await startProductionServer(path.join(root, OUTPUT, "server"), {
      env: { NODE_ENV: "production", TEST: "" },
    });
    servers.add(server);

    expect((await fetch(`${server.origin}/missing`)).status).toBe(404);
    const moved = await fetch(`${server.origin}/moved`, { redirect: "manual" });
    expect(moved.status).toBe(307);
    expect(moved.headers.get("location")).toBe("/");

    // A boundary that throws still logs. The server writes every log to stderr in order, so once
    // this one arrives, a log from the requests above would be there too.
    await (await fetch(`${server.origin}/broken`)).text();
    await vi.waitFor(() => expect(server.output()).toContain("[RSC] SSR render error"));
    expect(server.output()).not.toContain("FARM_NOT_FOUND");
    expect(server.output()).not.toContain("FARM_REDIRECT");
  }, 300_000);
});
