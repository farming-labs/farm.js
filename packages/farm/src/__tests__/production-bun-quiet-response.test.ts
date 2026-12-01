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
const hasBun = spawnSync("bun", ["--version"], { stdio: "ignore" }).status === 0;

// Bun.serve closes a connection after 10 seconds without traffic unless told otherwise, and
// enforces it a few seconds late. Each wait here outlasts that.
const QUIET_MS = 15_000;

const files: Record<string, string> = {
  "package.json": JSON.stringify({ private: true, type: "module" }),
  "farm.config.ts": `export default ${JSON.stringify({ srcDir: "src", images: { provider: "none" }, telemetry: false })};\n`,
  "src/app/layout.tsx": `export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n`,
  // An event stream between two events.
  "src/app/api/quiet/route.ts": `
export function GET() {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode("first\\n"));
      await new Promise((resolve) => setTimeout(resolve, ${QUIET_MS}));
      controller.enqueue(encoder.encode("last\\n"));
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}
`,
  // A handler that reads its body, then works without sending anything.
  "src/app/api/slow/route.ts": `
export async function POST(request) {
  const input = await request.json();
  await new Promise((resolve) => setTimeout(resolve, ${QUIET_MS}));
  return Response.json({ echo: input.value });
}
`,
};

describe.skipIf(!hasBun)("a quiet response on a bun build", () => {
  let root = "";
  let server: ProductionServer | undefined;

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(packageRoot, ".tmp-production-bun-quiet-"));
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    // Junctions need no Windows privilege; the type is ignored on POSIX.
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source.trim());
    }
    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig({ ...userConfig, root }, "production");
    await build(config, { root, preset: "bun" });
    server = await startProductionServer(path.join(root, ".farm", ".output", "server"), {
      command: "bun",
    });
  }, 180_000);

  afterAll(async () => {
    await server?.stop();
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("stays open while a stream waits for its next chunk and while a handler works", async () => {
    // A closed connection shows up as a failed request or a cut-off body.
    const read = async (pathname: string, init?: RequestInit) => {
      try {
        const response = await fetch(`${server!.origin}${pathname}`, init);
        return { status: response.status, body: await response.text() };
      } catch (error) {
        return { status: 0, body: `failed: ${String(error)}` };
      }
    };
    const [stream, slow] = await Promise.all([
      read("/api/quiet"),
      read("/api/slow", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "kept" }),
      }),
    ]);

    expect(stream).toEqual({ status: 200, body: "first\nlast\n" });
    expect(slow).toEqual({ status: 200, body: '{"echo":"kept"}' });
  }, 60_000);
});
