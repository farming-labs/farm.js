// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { afterEach, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import {
  createProductionFixture,
  resolveInstalledChromiumExecutable,
} from "./production-prebuilt-ssr-fixture";
import { startProductionServer } from "./production-server";

/**
 * A layout two pages share stays on screen on a client navigation. Its `@name` slots are pages of
 * their own, though, and kept showing the first page's: a server slot in every mode, and a client
 * slot in `farm dev`.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const page = (name: string) => `export const dynamic = "force-dynamic";
export default function Page() { return <main><h1>${name}</h1></main>; }`;
const text = (value: string) => `export default function Slot() { return <p>${value}</p>; }`;

const FILES = {
  "src/app/layout.tsx": `export default function RootLayout({ children, side, tools, renders }) {
  return (
    <html lang="en">
      <body>
        <a href="/a">a</a> <a href="/b">b</a> <a href="/c">c</a> <a href="/shop/x">x</a> <a href="/shop/y">y</a>
        <aside id="side">{side}</aside>
        <aside id="tools">{tools}</aside>
        <aside id="renders">{renders}</aside>
        {children}
      </body>
    </html>
  );
}`,
  "src/app/a/page.tsx": page("a"),
  "src/app/b/page.tsx": page("b"),
  "src/app/c/page.tsx": page("c"),
  "src/app/@side/a/page.tsx": text("side a"),
  "src/app/@side/b/page.tsx": text("side b"),
  "src/app/@side/shop/x/page.tsx": text("side x"),
  "src/app/@side/shop/y/page.tsx": text("side y"),
  // The same client page on every route.
  "src/app/@tools/default.tsx": `"use client";
import { useState } from "react";
export default function Tools() {
  const [count, setCount] = useState(0);
  return <button id="count" onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  // The same server page on every route, with other content for each request.
  "src/app/@renders/default.tsx": `let renders = 0;
export default function Renders() { return <p>{(renders += 1)}</p>; }`,
  "src/app/shop/layout.tsx": `export default function ShopLayout({ children, panel }) {
  return <section><aside id="panel">{panel}</aside>{children}</section>;
}`,
  "src/app/shop/x/page.tsx": page("x"),
  "src/app/shop/y/page.tsx": page("y"),
  "src/app/shop/@panel/x/page.tsx": text("panel x"),
  "src/app/shop/@panel/y/page.tsx": `"use client";
export default function Slot() { return <p>panel y</p>; }`,
};

async function serve(root: string, mode: "development" | "production", serverComponents?: true) {
  const options = {
    root,
    images: { provider: "none" as const },
    telemetry: false,
    serverComponents,
  };
  if (mode === "production") {
    const config = await resolveConfig({ ...options, srcDir: "src" }, "production");
    await build(config, { root, preset: "node-server" });
    const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    closers.push(() => server.stop());
    return server.origin;
  }
  const server = await createServer(options);
  closers.push(() => server.close());
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  return `http://localhost:${address.port}`;
}

it.each([
  // The dev servers first: a production build leaves this process with React's production files.
  ["development", "the default engine", undefined],
  ["development", "islands mode", true],
  ["production", "the default engine", undefined],
  ["production", "islands mode", true],
] as const)(
  "shows the next page's slots in the layouts that stay, in %s with %s",
  async (mode, _, serverComponents) => {
    const executablePath = await resolveInstalledChromiumExecutable();
    if (!executablePath) return;
    const root = await createProductionFixture("route-slots");
    closers.push(() =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    );
    for (const [file, source] of Object.entries(FILES)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source);
    }
    // One React for the app and the dev server.
    for (const name of ["react", "react-dom"]) {
      const target = await fs.realpath(path.join(packageRoot, "node_modules", name));
      await fs.symlink(target, path.join(root, "node_modules", name), "junction");
    }
    const origin = await serve(root, mode, serverComponents);
    const browser = await chromium.launch({ headless: true, executablePath });
    closers.push(() => browser.close());
    const tab = await browser.newPage();
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const documents: string[] = [];
    tab.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
    });
    const read = (selector: string) => tab.locator(selector).textContent({ timeout: 1_000 });
    const open = async (path: string, slots: Record<string, string>) => {
      await tab.locator(`a[href="${path}"]`).click();
      await expect.poll(() => read("h1"), { timeout: 15_000 }).toBe(path.split("/").pop());
      for (const [selector, value] of Object.entries(slots)) {
        await expect.poll(() => read(selector), { message: `${selector} on ${path}` }).toBe(value);
      }
    };

    await tab.goto(`${origin}/a`, { waitUntil: "networkidle" });
    expect(await read("#side")).toBe("side a");
    await expect
      .poll(async () => {
        await tab.locator("#count").click();
        return Number(await read("#count"));
      })
      .toBeGreaterThan(0);
    const count = (await read("#count"))!;
    const renders = Number(await read("#renders"));

    // The slot whose page stays the same keeps its state.
    await open("/b", { "#side": "side b", "#count": count });
    expect(Number(await read("#renders"))).toBeGreaterThan(renders);
    await open("/shop/x", { "#side": "side x", "#panel": "panel x", "#count": count });
    await open("/shop/y", { "#side": "side y", "#panel": "panel y", "#count": count });
    await open("/shop/x", { "#side": "side x", "#panel": "panel x", "#count": count });
    // No page and no default.tsx: the layout renders again, without the slot.
    await open("/c", { "#side": "" });
    await open("/a", { "#side": "side a" });

    expect(documents).toEqual(["/a"]);
    expect(errors).toEqual([]);
  },
  120_000,
);
