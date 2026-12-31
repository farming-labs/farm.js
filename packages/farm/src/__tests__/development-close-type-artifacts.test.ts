// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../server/create-server";
import { generateFarmTypeArtifacts } from "../type-artifacts";

vi.mock("../type-artifacts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../type-artifacts")>();
  return { ...actual, generateFarmTypeArtifacts: vi.fn(actual.generateFarmTypeArtifacts) };
});

const generate = vi.mocked(generateFarmTypeArtifacts);
const roots: string[] = [];

afterEach(async () => {
  generate.mockClear();
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

/** A dev server whose startup generated the types once, and the page file its tests report. */
async function start() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-close-types-")));
  roots.push(root);
  const page = path.join(root, "src", "app", "about", "page.tsx");
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  await fs.mkdir(path.dirname(page), { recursive: true });
  await fs.writeFile(page, "export default function Page() { return <p>about</p>; }");
  const server = await createServer({
    root,
    images: { provider: "none" },
    telemetry: false,
    vite: { server: { middlewareMode: true, ws: false, watch: null } },
  });
  expect(generate).toHaveBeenCalledTimes(1);
  return { page, server };
}

describe("type generation of a closed development server", () => {
  it("does not start for an edit reported just before the close", async () => {
    const { page, server } = await start();
    server.watcher.emit("add", page);
    await server.close();
    // A slow close lets the generation start and waits for it, as the next test checks.
    const generated = generate.mock.calls.length;
    // This timer starts after the one that would generate the types, and is longer.
    await delay(150);
    expect(generate).toHaveBeenCalledTimes(generated);

    server.watcher.emit("add", page);
    await delay(150);
    expect(generate).toHaveBeenCalledTimes(generated);
  }, 60_000);

  it("ends before close() resolves when it is already running", async () => {
    const { page, server } = await start();
    const events: string[] = [];
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    generate.mockImplementationOnce(async () => {
      await held;
      events.push("generated");
      return { apiRoutes: [], stalePaths: [] };
    });
    server.watcher.emit("add", page);
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));

    const closing = server.close().then(() => events.push("closed"));
    // A close that does not wait resolves first. One that does holds until the types are written.
    await Promise.race([closing, delay(500)]);
    finish();
    await closing;
    expect(events).toEqual(["generated", "closed"]);
  }, 60_000);
});
