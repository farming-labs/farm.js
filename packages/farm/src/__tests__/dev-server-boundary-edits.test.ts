// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, expect, it } from "vitest";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

/**
 * An edit to a page or layout can change how the client components below it hydrate, and those are
 * compiled again. A server component that imports one kept the copy from before the edit, so a
 * provider and the component that reads its context no longer used the same context.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let root: string | undefined;
let server: ViteDevServer | undefined;

afterEach(async () => {
  await server?.close();
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  server = root = undefined;
});

const LAYOUT = `import { Theme } from "../components/theme";
import { Header } from "../components/header";
export default function RootLayout({ children }) {
  return <html lang="en"><body><Theme name="dark"><Header />{children}</Theme></body></html>;
}`;

const FILES = {
  "package.json": '{"type":"module","private":true}',
  "src/components/theme.tsx": `"use client";
import { createContext, useContext } from "react";
const Context = createContext(null);
export function Theme({ name, children }) {
  return <Context.Provider value={{ name }}>{children}</Context.Provider>;
}
export function ThemeName() { return <button>{useContext(Context).name}</button>; }`,
  "src/components/header.tsx": `import { ThemeName } from "./theme";
export function Header() { return <header><ThemeName /></header>; }`,
  "src/app/layout.tsx": LAYOUT,
  "src/app/page.tsx": `export const dynamic = "force-dynamic";
export default function Page() { return <main>page</main>; }`,
};

it("renders a page after an edit that changes how a client component hydrates", async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-boundary-")));
  for (const [file, source] of Object.entries(FILES)) {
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
  server = await createServer({ root, images: { provider: "none" }, telemetry: false });
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  const open = async (pathname: string) => {
    const response = await fetch(`http://localhost:${address.port}${pathname}`);
    const html = await response.text();
    const read = (pattern: RegExp) => pattern.exec(html)?.[1];
    return {
      status: response.status,
      layout: read(/data-layout="(\w+)"/),
      theme: read(/<button[^>]*>(\w*)/),
      html,
    };
  };
  const write = async (relativePath: string, source: string, event: "add" | "change") => {
    const file = path.join(root!, relativePath);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, source);
    // Chokidar can drop a quick second write to one file; tell Vite directly.
    server!.watcher.emit(event, file);
  };
  const shows = async (pathname: string, layout: string | undefined, theme: string) =>
    expect
      .poll(() => open(pathname), { timeout: 10_000 })
      .toMatchObject({ status: 200, layout, theme });

  await shows("/", undefined, "dark");
  // React cannot run an async layout in the browser, so its client components hydrate another way.
  const asyncLayout = LAYOUT.replace("function RootLayout", "async function RootLayout");
  const named = (name: string, source: string) =>
    source.replace("<body>", `<body data-layout="${name}">`);
  await write("src/app/layout.tsx", named("first", asyncLayout), "change");
  await shows("/", "first", "dark");
  await write("src/app/layout.tsx", named("second", LAYOUT), "change");
  await shows("/", "second", "dark");

  // A new layout can change it for the first one's components, too.
  await write(
    "src/app/shop/layout.tsx",
    `import { Theme } from "../../components/theme";
import { Header } from "../../components/header";
export default async function ShopLayout({ children }) {
  return <Theme name="light"><Header />{children}</Theme>;
}`,
    "add",
  );
  await write("src/app/shop/page.tsx", FILES["src/app/page.tsx"], "add");
  // The browser rebuilds the layout from a tree that names its client components.
  await expect
    .poll(async () => (await open("/shop")).html, { timeout: 10_000 })
    .toContain('"r":"/src/components/theme.tsx"');
  await shows("/", "second", "dark");
}, 60_000);
