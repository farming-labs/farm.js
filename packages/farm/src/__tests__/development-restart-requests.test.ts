// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startDevServer } from "../server/create-server";
import { logger } from "../utils";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => {});
});

const config = (theme: string, server = "{}") => `export default {
  images: { provider: "none" },
  telemetry: false,
  theme: { default: ${JSON.stringify(theme)} },
  server: ${server},
};
`;

// /api/slow reports that it started, waits until the test releases it, and only then loads a
// module, through the module runner of the server that received the request.
type Gate = { started: boolean; release: () => void; released: Promise<void> };
const openGate = (): Gate => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const gate: Gate = { started: false, release, released };
  (globalThis as Record<symbol, unknown>)[Symbol.for("farm-restart-request-gate")] = gate;
  return gate;
};

async function createProject(server?: string) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-restart-requests-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  );
  await fs.mkdir(path.join(root, "node_modules"), { recursive: true });
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  const files: Record<string, string> = {
    "package.json": '{"private":true,"type":"module"}',
    "farm.config.ts": config("dark", server),
    "src/app/layout.tsx":
      "export default function Layout({ children }) { return <>{children}</>; }",
    "src/app/page.tsx": "export default function Page() { return <main>restart</main>; }",
    "src/late.ts": 'export const value = "late";',
    "src/app/api/slow/route.ts": `export async function GET() {
  const gate = globalThis[Symbol.for("farm-restart-request-gate")];
  gate.started = true;
  await gate.released;
  const { value } = await import("../../../late");
  return Response.json({ value });
}`,
    "src/app/api/events/route.ts": `export function GET() {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("data: open\\n\\n"));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}`,
  };
  for (const [file, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  return root;
}

type DevServer = Awaited<ReturnType<typeof startDevServer>>;

async function start(root: string) {
  const infos: string[] = [];
  vi.spyOn(logger, "info").mockImplementation((...args: unknown[]) => {
    infos.push(args.map(String).join(" "));
  });
  const port = await getAvailablePort();
  const restarts: DevServer[] = [];
  const server = await startDevServer({ root }, port, {
    restartOnConfigChange: true,
    onRestart: (next) => restarts.push(next),
  });
  cleanups.push(() => (restarts.at(-1) ?? server).close());
  const theme = async () => {
    const html = await (await fetch(`http://localhost:${port}/`)).text();
    return /data-theme="([^"]+)"/.exec(html)?.[1];
  };
  // Report the edit to the watcher as chokidar would; it can drop a write within its throttle.
  const editConfig = async (source: string) => {
    const file = path.join(root, "farm.config.ts");
    await fs.writeFile(file, source);
    (restarts.at(-1) ?? server).watcher.emit("change", file);
  };
  return { origin: `http://localhost:${port}`, infos, restarts, theme, editConfig };
}

describe("development server restart with requests in flight", () => {
  it("lets a request in flight finish before the server it reached closes", async () => {
    const { origin, infos, restarts, theme, editConfig } = await start(await createProject());
    const gate = openGate();
    const response = fetch(`${origin}/api/slow`);
    await vi.waitFor(() => expect(gate.started).toBe(true), { timeout: 30_000 });

    await editConfig(config("light"));
    await vi.waitFor(() => expect(infos.join("\n")).toContain("Waiting for 1 request to finish"), {
      timeout: 30_000,
    });
    expect(restarts).toHaveLength(0);
    gate.release();

    const result = await response;
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ value: "late" });
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
  }, 90_000);

  it("does not hold a restart for an open event stream", async () => {
    // A restart that waited for the stream would wait the whole five minutes.
    const server = '{ gracefulShutdownTimeout: "5m" }';
    const { origin, infos, restarts, theme, editConfig } = await start(await createProject(server));
    const events = await fetch(`${origin}/api/events`);
    const reader = events.body!.getReader();
    cleanups.push(() => reader.cancel());
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: open\n\n");

    await editConfig(config("light", server));
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(infos.join("\n")).not.toContain("Waiting for");
    expect(await theme()).toBe("light");
  }, 90_000);

  it("restarts once server.gracefulShutdownTimeout passes", async () => {
    const server = '{ gracefulShutdownTimeout: "200ms" }';
    const { origin, infos, restarts, theme, editConfig } = await start(await createProject(server));
    const gate = openGate();
    // The handler never gets released, so the restart closes its connection.
    const response = fetch(`${origin}/api/slow`).catch((error: unknown) => error);
    await vi.waitFor(() => expect(gate.started).toBe(true), { timeout: 30_000 });

    await editConfig(config("light", server));
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(infos.join("\n")).toContain("Waiting for 1 request to finish");
    expect(await response).toBeInstanceOf(Error);
    expect(await theme()).toBe("light");
  }, 90_000);
});
