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
 * slot in `farm dev`. A layout that hydrates lost its slots, and so did the layouts around it.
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
        <a href="/desk/one">one</a> <a href="/desk/two">two</a> <a href="/desk/three">three</a>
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
  // A layout that hydrates.
  "src/app/desk/layout.tsx": `"use client";
import { useState } from "react";
export default function DeskLayout({ children, panel, late }) {
  const [open, setOpen] = useState(0);
  return (
    <section>
      <button id="toggle" onClick={() => setOpen(open + 1)}>{open}</button>
      <aside id="panel">{open % 2 ? null : panel}</aside>
      <aside id="late">{open ? late : null}</aside>
      {children}
    </section>
  );
}`,
  "src/app/desk/one/page.tsx": page("one"),
  "src/app/desk/two/page.tsx": page("two"),
  "src/app/desk/three/page.tsx": page("three"),
  "src/app/@side/desk/one/page.tsx": text("side one"),
  "src/app/@side/desk/two/page.tsx": text("side two"),
  "src/app/desk/@panel/one/page.tsx": text("panel one"),
  // The layout shows this one later.
  "src/app/desk/@late/default.tsx": `"use client";
export default function Late() { return <p>late</p>; }`,
  "src/app/desk/@panel/two/page.tsx": `"use client";
import { useState } from "react";
export default function Slot() {
  const [count, setCount] = useState(0);
  return <button id="panel-count" onClick={() => setCount(count + 1)}>{"panel two " + count}</button>;
}`,
};

// Server slots with a client component, for the tests of an app with islands.
const pinned = (value: string, pin: string) => `import { Pin } from "${pin}";
export default function Slot() { return <div>${value} <Pin /></div>; }`;
const PINNED_FILES = {
  "src/pin.tsx": `"use client";
import { useState } from "react";
export function Pin() {
  const [count, setCount] = useState(0);
  return <button id="pin" onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  "src/app/@side/b/page.tsx": pinned("side b", "../../../pin"),
  "src/app/@side/desk/one/page.tsx": pinned("side one", "../../../../pin"),
  "src/app/@side/desk/two/page.tsx": pinned("side two", "../../../../pin"),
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

const MODES = [
  // The dev servers first: a production build leaves this process with React's production files.
  ["development", "the default engine", undefined],
  ["development", "islands mode", true],
  ["production", "the default engine", undefined],
  ["production", "islands mode", true],
] as const;

async function openApp(
  start: string,
  mode: "development" | "production",
  serverComponents?: true,
  files: Record<string, string> = FILES,
) {
  const executablePath = await resolveInstalledChromiumExecutable();
  if (!executablePath) return null;
  const root = await createProductionFixture("route-slots");
  closers.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  for (const [file, source] of Object.entries(files)) {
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
  const read = (selector: string) => tab.locator(selector).innerText({ timeout: 1_000 });
  const shows = async (slots: Record<string, string>, where: string) => {
    for (const [selector, value] of Object.entries(slots)) {
      await expect.poll(() => read(selector), { message: `${selector} on ${where}` }).toBe(value);
    }
  };
  const open = async (path: string, slots: Record<string, string>) => {
    await tab.locator(`a[href="${path}"]`).click();
    await expect.poll(() => read("h1"), { timeout: 15_000 }).toBe(path.split("/").pop());
    await shows(slots, path);
  };
  /** Clicks a counter until it hydrated and counts. */
  const count = async (selector: string) => {
    const before = await read(selector);
    await expect
      .poll(async () => {
        await tab.locator(selector).click();
        return read(selector);
      })
      .not.toBe(before);
    return await read(selector);
  };

  await tab.goto(origin + start, { waitUntil: "networkidle" });
  return { count, documents, errors, open, read, shows, tab };
}

it.each(MODES)(
  "shows the next page's slots in the layouts that stay, in %s with %s",
  async (mode, _, serverComponents) => {
    const app = await openApp("/a", mode, serverComponents);
    if (!app) return;
    const { documents, errors, open, read } = app;
    expect(await read("#side")).toBe("side a");
    const count = await app.count("#count");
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

it.each(MODES)(
  "keeps the slots of the layouts a page hydrates, in %s with %s",
  async (mode, _, serverComponents) => {
    const app = await openApp("/desk/one", mode, serverComponents, { ...FILES, ...PINNED_FILES });
    if (!app) return;
    const { documents, errors, open, read, shows, tab } = app;
    const one = { "#panel": "panel one" };
    await shows({ ...one, "#side": "side one 0" }, "/desk/one");
    const count = await app.count("#count");
    const pin = await app.count("#pin");
    // The layout hydrates with this click at the latest: closed, then open again.
    await expect
      .poll(async () => {
        if ((await read("#toggle")) === "0") await tab.locator("#toggle").click();
        return read("#toggle");
      })
      .toBe("1");
    await shows({ "#panel": "", "#late": "late", "#count": count, "#pin": pin }, "the closed desk");
    await tab.locator("#toggle").click();
    await shows({ ...one, "#toggle": "2", "#count": count, "#pin": pin }, "the open desk");
    const renders = Number(await read("#renders"));

    // The layout stays, and so does the slot that shows the same page.
    await open("/desk/two", { "#side": "side two 0", "#panel": "panel two 0" });
    await shows({ "#toggle": "2", "#count": count }, "/desk/two");
    expect(Number(await read("#renders"))).toBeGreaterThan(renders);
    expect(await app.count("#pin")).not.toBe("0");
    const counted = await app.count("#panel-count");
    expect(counted).not.toBe("panel two 0");
    // A slot the layout removes and shows again starts over, as any component does.
    await tab.locator("#toggle").click();
    await shows({ "#toggle": "3", "#panel": "" }, "the closed desk");
    await tab.locator("#toggle").click();
    await shows({ "#toggle": "4", "#panel": "panel two 0" }, "the open desk");
    expect(await app.count("#panel-count")).not.toBe("panel two 0");

    await open("/desk/one", { ...one, "#side": "side one 0", "#toggle": "4", "#count": count });
    // No page and no default.tsx: the slots go, and the layouts stay.
    await open("/desk/three", { "#side": "", "#panel": "", "#toggle": "4", "#count": count });
    await open("/desk/one", { ...one, "#side": "side one 0", "#toggle": "4", "#count": count });
    // To a page whose layouts stay on the server, and back.
    await open("/b", { "#side": "side b 0" });
    expect(await app.count("#pin")).not.toBe("0");
    await open("/desk/one", { ...one, "#side": "side one 0", "#toggle": "0" });
    expect(await app.count("#pin")).not.toBe("0");

    expect(documents).toEqual(["/desk/one"]);
    expect(errors).toEqual([]);
  },
  120_000,
);
