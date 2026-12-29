// @vitest-environment node

import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, expect, it, vi } from "vitest";
import { farmDevSavedFilesPlugin } from "../dev-module";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

/**
 * An editor that saves in place empties the file, then writes it. The watcher can report the edit
 * in between. `farm dev` reloaded the page then: an error page for an empty data file, or an
 * element without the class it composes from an empty stylesheet. The reload for the content could
 * reach the browser before the new page's socket was open, and the page stayed that way.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let root: string | undefined;
let server: ViteDevServer | undefined;

afterEach(async () => {
  await server?.close();
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  server = root = undefined;
});

it.each([
  ["the default engine", undefined],
  ["islands mode", true as const],
])(
  "updates once a file saved in place has its content in %s",
  async (_, serverComponents) => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-saved-")));
    const data = path.join(root, "src/data.json");
    for (const [file, source] of Object.entries({
      "package.json": '{"type":"module","private":true}',
      "src/data.json": '{"text":"before"}',
      "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}`,
      "src/app/page.tsx": `import data from "../data.json";
export default function Page() { return <h1>{data.text}</h1>; }`,
    })) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source);
    }
    for (const [name, target] of [
      ["@farm.js/core", packageRoot],
      ["react", path.join(packageRoot, "node_modules/react")],
      ["react-dom", path.join(packageRoot, "node_modules/react-dom")],
    ]) {
      const link = path.join(root, "node_modules", name!);
      await fs.mkdir(path.dirname(link), { recursive: true });
      await fs.symlink(await fs.realpath(target!), link, "junction");
    }

    // What the file holds when the update reaches the other plugins, and then the page.
    const contents: string[] = [];
    server = await createServer({
      root,
      images: { provider: "none" },
      telemetry: false,
      serverComponents,
      vite: {
        plugins: [
          {
            name: "test:read-on-update",
            hotUpdate({ file }) {
              if (path.resolve(file) === data) contents.push(readFileSync(file, "utf8"));
            },
          },
        ],
      },
    });
    await server.listen(await getAvailablePort());
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    const read = async () => (await fetch(`http://localhost:${address.port}/`)).text();
    expect(await read()).toContain("before");

    const file = await fs.open(data, "w");
    server.watcher.emit("change", data);
    // A slow disk: long enough for the update to go ahead with the empty file.
    await new Promise((resolve) => setTimeout(resolve, 30));
    await file.writeFile('{"text":"after"}');
    await file.close();

    await expect.poll(() => contents.length, { timeout: 10_000 }).toBeGreaterThan(0);
    await expect.poll(read, { timeout: 10_000 }).toContain("after");
    expect(contents).not.toContain("");
  },
  60_000,
);

it("does not wait for a file that has content", () => {
  // Between Vite dropping the file's modules and the module runner's reload, a request would start
  // to render and fail when the reload clears its modules. Even one await makes room for it.
  const { handler } = farmDevSavedFilesPlugin().hotUpdate as {
    handler(update: { type: string; file: string; read(): Promise<string> }): unknown;
  };
  const read = vi.fn(async () => "");
  const file = fileURLToPath(import.meta.url);
  expect(handler({ type: "update", file, read })).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});
