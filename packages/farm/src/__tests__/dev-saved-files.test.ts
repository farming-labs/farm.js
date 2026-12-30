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

/** Serves an app and returns how to read one of its pages. */
async function startApp(files: Record<string, string>, config: Record<string, unknown>) {
  const app = (root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-saved-")),
  ));
  for (const [file, source] of Object.entries({
    "package.json": '{"type":"module","private":true}',
    "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}`,
    ...files,
  })) {
    await fs.mkdir(path.dirname(path.join(app, file)), { recursive: true });
    await fs.writeFile(path.join(app, file), source);
  }
  for (const [name, target] of [
    ["@farm.js/core", packageRoot],
    ["react", path.join(packageRoot, "node_modules/react")],
    ["react-dom", path.join(packageRoot, "node_modules/react-dom")],
  ]) {
    const link = path.join(app, "node_modules", name!);
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(await fs.realpath(target!), link, "junction");
  }
  server = await createServer({
    root: app,
    images: { provider: "none" },
    telemetry: false,
    ...config,
  });
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  const read = async (page: string) =>
    (await fetch(`http://localhost:${address.port}${page}`)).text();
  return { root: app, server, read };
}

/** Saves `file` as an editor does on a slow disk: long enough for the update to go ahead empty. */
async function saveInPlace(watcher: ViteDevServer["watcher"], file: string, content: string) {
  const handle = await fs.open(file, "w");
  watcher.emit("change", file);
  await new Promise((resolve) => setTimeout(resolve, 30));
  await handle.writeFile(content);
  await handle.close();
}

it.each([
  ["the default engine", undefined],
  ["islands mode", true as const],
])(
  "updates once a file saved in place has its content in %s",
  async (_, serverComponents) => {
    // What the file holds when the update reaches the other plugins, and then the page.
    const contents: string[] = [];
    const app = await startApp(
      {
        "src/data.json": '{"text":"before"}',
        "src/app/page.tsx": `import data from "../data.json";
export default function Page() { return <h1>{data.text}</h1>; }`,
      },
      {
        serverComponents,
        vite: {
          plugins: [
            {
              name: "test:read-on-update",
              hotUpdate({ file }: { file: string }) {
                if (path.basename(file) === "data.json") contents.push(readFileSync(file, "utf8"));
              },
            },
          ],
        },
      },
    );
    expect(await app.read("/")).toContain("before");

    await saveInPlace(app.server.watcher, path.join(app.root, "src/data.json"), '{"text":"after"}');

    await expect.poll(() => contents.length, { timeout: 10_000 }).toBeGreaterThan(0);
    await expect.poll(() => app.read("/"), { timeout: 10_000 }).toContain("after");
    expect(contents).not.toContain("");
  },
  60_000,
);

it("reloads a docs page outside src/app once its file has its content", async () => {
  // Such a page is no module: Farm.js reloads the browser for it, and the docs runtime then reads
  // the file again.
  const app = await startApp(
    {
      "src/app/page.tsx": "export default function Page() { return <h1>home</h1>; }",
      "content/docs/guide.md": "# Guide\n\nThe first guide.",
    },
    { docs: { entry: "/docs", contentDir: "content/docs", search: false } },
  );
  const guide = path.join(app.root, "content/docs/guide.md");
  expect(await app.read("/docs/guide")).toContain("The first guide.");
  // What the file holds as each reload is sent.
  const contents: string[] = [];
  const send = app.server.ws.send.bind(app.server.ws) as (payload: unknown) => void;
  app.server.ws.send = ((payload: { type?: string }) => {
    if (payload.type === "full-reload") contents.push(readFileSync(guide, "utf8"));
    send(payload);
  }) as typeof app.server.ws.send;

  await saveInPlace(app.server.watcher, guide, "# Guide\n\nThe edited guide.");

  await expect.poll(() => contents.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(await app.read("/docs/guide")).toContain("The edited guide.");
  expect(contents).not.toContain("");
}, 60_000);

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
