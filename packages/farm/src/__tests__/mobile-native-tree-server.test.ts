// @vitest-environment node

import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ViteDevServer } from "vite";
import { build } from "../build";
import { FARM_CLIENT_ROOT_ID } from "../client-root-exports";
import { resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots = new Set<string>();
const servers = new Set<ViteDevServer>();
const NATIVE = "application/vnd.farm.native+json";

afterEach(async () => {
  await Promise.all([...servers].map((server) => server.close()));
  servers.clear();
  await Promise.all(
    [...roots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  roots.clear();
});

const MOBILE = { id: "com.example.notes", server: "https://notes.example.com" };

async function createApp(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-native-tree-"));
  roots.add(root);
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
    "package.json": '{"private":true,"type":"module"}',
    "src/app/layout.tsx":
      'import "./globals.css";\nexport default function Layout({ children }) { return <div><nav>chrome</nav>{children}</div>; }',
    // The app's own CSS: a variable, dark mode, and a class.
    "src/app/globals.css": `:root { --ink: #123456; }
@media (prefers-color-scheme: dark) { :root { --ink: #abcdef; } }
.title { font-size: 26px; color: var(--ink); margin: 0 0 8px; }
`,
    "src/app/about/page.tsx": `export const mobile = { native: true };
export default function About() { return <h1 className="title">About</h1>; }
`,
    // An async page: its data loads on the server, as for the web page.
    "src/app/notes/page.tsx": `import { Link } from "@farm.js/core";
export const mobile = { native: true };
async function load() { return [{ id: 1, title: "First" }, { id: 2, title: "Second" }]; }
export default async function Notes() {
  const notes = await load();
  return (
    <main className="flex flex-col gap-2 p-4">
      <h1 className="text-2xl font-bold">Notes</h1>
      <ul>
        {notes.map((note) => <li key={note.id}><a href={"/notes/" + note.id}>{note.title}</a></li>)}
        <li><Link href="/about">About</Link></li>
      </ul>
    </main>
  );
}
`,
  };
  for (const [file, contents] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), contents);
  }
  return root;
}

function expectAboutTree(tree: any) {
  expect(tree.unsupported).toEqual([]);
  expect(tree.root.children[0]).toMatchObject({
    type: "Text",
    tag: "h1",
    style: { fontSize: 26, color: "#123456", marginBottom: 8 },
    dark: { color: "#abcdef" },
    children: ["About"],
  });
}

function expectNotesTree(tree: any) {
  expect(tree.unsupported).toEqual([]);
  expect(JSON.stringify(tree)).not.toContain("chrome");
  const main = tree.root.children[0];
  expect(main).toMatchObject({ type: "View", tag: "main", style: { rowGap: 8 } });
  expect(main.children[0]).toMatchObject({ type: "Text", tag: "h1", children: ["Notes"] });
  const links = main.children[1].children.map((item: any) => item.children[0].children[0]);
  expect(links).toEqual([
    expect.objectContaining({ href: "https://notes.example.com/notes/1", children: ["First"] }),
    expect.objectContaining({ href: "https://notes.example.com/notes/2", children: ["Second"] }),
    expect.objectContaining({ href: "https://notes.example.com/about", children: ["About"] }),
  ]);
}

describe("native tier stylesheets in the production handler", () => {
  const source = readFileSync(path.join(packageRoot, "src/nitro/universal-build.ts"), "utf8");
  const placeholder = "JSON.parse(${JSON.stringify(FARM_NATIVE_STYLESHEETS_PLACEHOLDER)})";

  it("parses the embedded CSS once, on first use, not inside the per-request handler", () => {
    const start = source.indexOf("\nasync function resolveFarmRequestInContext(");
    const end = source.indexOf("\nasync function handleFarmPluginRequest(", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const perRequest = source.slice(start, end);
    expect(perRequest).toContain("loadStylesheet: (href) => getFarmNativeStylesheets()[href]");
    expect(perRequest).not.toContain(placeholder);
    expect(perRequest).not.toContain("FARM_NATIVE_STYLESHEETS_PLACEHOLDER");

    const moduleScope = source.slice(source.lastIndexOf("\n${", start), start);
    expect(moduleScope).toContain("config.mobileClient");
    expect(moduleScope).toContain("let farmNativeStylesheets;");
    expect(moduleScope).toContain(`return (farmNativeStylesheets ??= ${placeholder});`);
  });
});

describe("native tier screens from the web server", () => {
  it("uses the browser entry when a native page imports Link from @farm.js/core in development", async () => {
    const root = await createApp();
    const server = await createServer({
      root,
      images: { provider: "none" },
      mobile: MOBILE,
      vite: { server: { middlewareMode: true, ws: false, watch: null } },
    });
    servers.add(server);

    const { client } = server.environments;
    const url = "/src/app/notes/page.tsx";
    await client.transformRequest(url);
    const page = await client.moduleGraph.getModuleByUrl(url);
    expect(Array.from(page!.importedModules, (mod) => mod.id)).toContain(FARM_CLIENT_ROOT_ID);
  });

  it("answers in development, and only for apps with a mobile block", async () => {
    const root = await createApp();
    const start = async (config: object) => {
      const server = await createServer({ root, images: { provider: "none" }, ...config });
      servers.add(server);
      await server.listen(await getAvailablePort());
      const address = server.httpServer?.address();
      if (!address || typeof address === "string") throw new Error("Missing dev server address");
      return `http://localhost:${address.port}`;
    };

    const origin = await start({ mobile: MOBILE });
    const response = await fetch(`${origin}/notes`, {
      headers: { accept: NATIVE },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(`${NATIVE}; charset=utf-8`);
    const tree = await response.json();
    expectNotesTree({
      ...tree,
      // The dev server answers on localhost.
      root: JSON.parse(JSON.stringify(tree.root).replaceAll(origin, "https://notes.example.com")),
    });
    // The app's stylesheet, as the dev server serves it to the browser.
    expectAboutTree(
      await fetch(`${origin}/about`, { headers: { accept: NATIVE } }).then((about) => about.json()),
    );
    // The web page itself is unchanged.
    expect(await fetch(`${origin}/notes`).then((page) => page.text())).toContain(
      "<nav>chrome</nav>",
    );

    const web = await start({});
    const plain = await fetch(`${web}/notes`, { headers: { accept: NATIVE } });
    expect(plain.headers.get("content-type")).toContain("text/html");
  }, 60_000);

  it("answers from the production server", async () => {
    const root = await createApp();
    const config = await resolveConfig(
      {
        root,
        srcDir: "src",
        images: { provider: "none" },
        telemetry: false,
        deploy: { target: "vercel" },
        mobile: MOBILE,
      },
      "production",
    );
    await build(config, { root, preset: "vercel" });
    const functionRoot = path.resolve(root, config.deploy.outputDir, "functions", "__nitro.func");
    const { default: handler } = await import(
      /* @vite-ignore */ pathToFileURL(path.join(functionRoot, "index.mjs")).href
    );
    const response = await handler.fetch(
      new Request("https://notes.example.com/notes", { headers: { accept: NATIVE } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(`${NATIVE}; charset=utf-8`);
    expectNotesTree(await response.json());
    const about = await handler.fetch(
      new Request("https://notes.example.com/about", { headers: { accept: NATIVE } }),
    );
    expectAboutTree(await about.json());
    const page = await handler.fetch(new Request("https://notes.example.com/notes"));
    expect(await page.text()).toContain("<nav>chrome</nav>");
  }, 120_000);

  it("adds nothing to the production server of an app without a mobile block", async () => {
    const root = await createApp();
    const config = await resolveConfig(
      {
        root,
        srcDir: "src",
        images: { provider: "none" },
        telemetry: false,
        deploy: { target: "vercel" },
      },
      "production",
    );
    await build(config, { root, preset: "vercel" });
    const functionRoot = path.resolve(root, config.deploy.outputDir, "functions", "__nitro.func");
    const sources = await Promise.all(
      (await fs.readdir(functionRoot, { recursive: true }))
        .filter((file) => file.endsWith(".mjs"))
        .map((file) => fs.readFile(path.join(functionRoot, file), "utf8")),
    );
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      expect(source).not.toContain(NATIVE);
      expect(source).not.toContain("createFarmNativeTree");
    }
  }, 120_000);
});
