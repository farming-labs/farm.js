import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import viteRsc from "@vitejs/plugin-rsc";
import { createServer, type ViteDevServer } from "vite";
import { afterEach, expect, it, vi } from "vitest";
import farmRsc from "./index.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let root: string | undefined;
let server: ViteDevServer | undefined;

afterEach(async () => {
  await server?.close();
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  server = root = undefined;
});

/**
 * The module of a `?raw` import watches its file, which puts the plain file in Vite's module graph
 * too. `@vitejs/plugin-rsc` compiles every module of an edited file. Markdown and SQL do not
 * compile as code, which dropped the whole update: the page kept the old text until a restart.
 */
it("renders the new text of an edited file that a server component imports with ?raw", async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "farm-rsc-dev-raw-imports-")));
  mkdirSync(path.join(root, "src"));
  mkdirSync(path.join(root, "content"));
  const files = {
    "package.json": '{"name":"rsc-dev-raw-imports","private":true,"type":"module"}',
    "src/layout.tsx":
      "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
    "src/page.tsx": `import guide from "../content/guide.md?raw";
import query from "../content/query.sql?raw";
export default function Page() { return <main><p>{guide}</p><p>{query}</p></main>; }`,
    "content/guide.md": "# Guide",
    "content/query.sql": "select 1;",
  };
  for (const [file, source] of Object.entries(files)) {
    await writeFile(path.join(root, file), source);
  }
  for (const packageName of [
    "@farm.js/core",
    "@vitejs/plugin-rsc",
    "better-call",
    "react",
    "react-dom",
    "react-server-dom-webpack",
    "rsc-html-stream",
    "vite",
  ]) {
    const source = [
      path.join(packageRoot, "node_modules", packageName),
      path.resolve(packageRoot, "../farm/node_modules", packageName),
      path.resolve(packageRoot, "../../examples/rsc-demo/node_modules", packageName),
    ].find((candidate) => existsSync(candidate));
    if (!source) throw new Error(`Missing fixture dependency: ${packageName}`);
    const target = path.join(root, "node_modules", packageName);
    mkdirSync(path.dirname(target), { recursive: true });
    symlinkSync(realpathSync(source), target, process.platform === "win32" ? "junction" : "dir");
  }
  server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    srcDir: "src",
    experimental: { serverComponents: true },
    // The test reports each save, once: a second report of one hides the failure.
    server: { host: "127.0.0.1", port: 0, strictPort: false, watch: null },
    plugins: [
      ...farmRsc({ routesDir: "" }).filter(
        (plugin) => plugin.name !== "@farm.js/plugin/rsc:nitro-build",
      ),
      ...viteRsc({
        serverHandler: false,
        entries: {
          rsc: "./.farm/rsc-entries/entry.rsc.tsx",
          ssr: "./.farm/rsc-entries/entry.ssr.tsx",
          client: "./.farm/rsc-entries/entry.browser.tsx",
        },
      }),
    ],
  } as Parameters<typeof createServer>[0]);
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  const readPage = async () => {
    const response = await fetch(`http://127.0.0.1:${address.port}/`);
    return response.text();
  };
  const send = vi.spyOn(server.environments.client.hot, "send");
  const edit = async (file: string, source: string) => {
    send.mockClear();
    const target = path.join(root!, file);
    await writeFile(target, source);
    server!.watcher.emit("change", target);
    // As a browser does, load the page once the server has told of the edit: a request made while
    // the update runs can read the new file even when that update fails.
    await vi.waitFor(() => expect(send).toHaveBeenCalled(), { timeout: 5_000 });
    expect(send.mock.calls[0]![0]).toMatchObject({ type: "custom", event: "rsc:update" });
    expect(await readPage()).toContain(source);
  };

  const html = await readPage();
  expect(html).toContain("# Guide");
  expect(html).toContain("select 1;");
  await edit("content/guide.md", "# First edit");
  await edit("content/guide.md", "# Second edit");
  await edit("content/query.sql", "select 2;");
  await edit("content/query.sql", "select 3;");
}, 60_000);
