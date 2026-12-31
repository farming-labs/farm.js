// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { afterEach, expect, it } from "vitest";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import {
  createProductionFixture,
  resolveInstalledChromiumExecutable,
} from "./production-prebuilt-ssr-fixture";

/**
 * `farm dev` loads the module of a client page or slot when a navigation first shows it, which can
 * take a second. The server's HTML shows meanwhile, with working links. A navigation in that time
 * lost the layouts of the page, and the module that arrived late took its place.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const page = (name: string) => `export const dynamic = "force-dynamic";
export default function Page() { return <main><h1>${name}</h1></main>; }`;
const clientPage = (name: string) => `"use client";
import { useState } from "react";
export default function Page() {
  const [count, setCount] = useState(0);
  return <main><h1>${name}</h1><button id="count" onClick={() => setCount(count + 1)}>{count}</button></main>;
}`;
const slot = (value: string) => `export default function Slot() { return <p>${value}</p>; }`;

const FILES = {
  "src/app/layout.tsx": `export default function RootLayout({ children, modal }) {
  const paths = ["/a", "/b", "/photo", "/shop/x", "/shop/y", "/shop/z", "/desk/one", "/desk/two", "/desk/three"];
  return (
    <html lang="en">
      <body>
        <nav>{paths.map((path) => <a key={path} href={path}>{path}</a>)}</nav>
        <aside id="modal">{modal}</aside>
        {children}
      </body>
    </html>
  );
}`,
  "src/app/a/page.tsx": page("a"),
  "src/app/b/page.tsx": page("b"),
  "src/app/photo/page.tsx": page("photo"),
  "src/app/@modal/default.tsx": "export default function None() { return null; }",
  "src/app/@modal/(.)photo/page.tsx": `"use client";\n${slot("the photo")}`,
  // Layouts on the server, around a client page and a client slot.
  "src/app/shop/layout.tsx": `export default function ShopLayout({ children, panel }) {
  return <section><p id="layout">shop</p><aside id="panel">{panel}</aside>{children}</section>;
}`,
  "src/app/shop/x/page.tsx": page("x"),
  "src/app/shop/y/page.tsx": clientPage("y"),
  "src/app/shop/z/page.tsx": page("z"),
  "src/app/shop/@panel/x/page.tsx": slot("panel x"),
  "src/app/shop/@panel/y/page.tsx": slot("panel y"),
  "src/app/shop/@panel/z/page.tsx": `"use client";\n${slot("panel z")}`,
  // A layout that hydrates.
  "src/app/desk/layout.tsx": `"use client";
import { useEffect, useState } from "react";
export default function DeskLayout({ children }) {
  const [open, setOpen] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return <section>
    <button id="layout" data-hydrated={hydrated} onClick={() => setOpen(open + 1)}>desk {open}</button>
    {children}
  </section>;
}`,
  "src/app/desk/one/page.tsx": page("one"),
  "src/app/desk/two/page.tsx": clientPage("two"),
  "src/app/desk/three/page.tsx": page("three"),
};

async function openApp(start: string, serverComponents?: true) {
  const executablePath = await resolveInstalledChromiumExecutable();
  if (!executablePath) return null;
  const root = await createProductionFixture("late-modules");
  closers.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  for (const [file, source] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  // One React for the app and the dev server.
  for (const name of ["react", "react-dom"]) {
    const target = await fs.realpath(path.join(packageRoot, "node_modules", name));
    await fs.symlink(target, path.join(root, "node_modules", name), "junction");
  }
  const server = await createServer({
    root,
    images: { provider: "none" },
    telemetry: false,
    serverComponents,
  });
  closers.push(() => server.close());
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  const origin = `http://localhost:${address.port}`;
  const browser = await chromium.launch({ headless: true, executablePath });
  closers.push(() => browser.close());
  const tab = await browser.newPage();
  const errors: string[] = [];
  tab.on("pageerror", (error) => errors.push(error.message));
  const documents: string[] = [];
  tab.on("request", (request) => {
    if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
  });

  const shows = async (expected: Record<string, string>) => {
    for (const [selector, value] of Object.entries(expected)) {
      await expect
        .poll(() => tab.locator(selector).innerText({ timeout: 1_000 }), {
          message: `${selector} on ${tab.url()}`,
          timeout: 10_000,
        })
        .toBe(value);
    }
  };
  const open = async (pathname: string, expected: Record<string, string>) => {
    await tab.locator(`a[href="${pathname}"]`).click();
    await shows(expected);
  };
  /** Holds a module back: `requested` waits for its request, and `load` until it ran. */
  const hold = async (module: string) => {
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const requested = tab.waitForRequest((request) => request.url().includes(module));
    await tab.route(
      (url) => url.href.includes(module),
      async (route) => {
        await released;
        await route.continue();
      },
    );
    return {
      requested,
      async load() {
        const url = (await requested).url();
        release();
        // As text: Vitest rewrites an import() in this file.
        await tab.evaluate(
          `import(${JSON.stringify(url)}).then(() => new Promise((resolve) => setTimeout(resolve, 100)))`,
        );
      },
    };
  };

  await tab.goto(origin + start, { waitUntil: "networkidle" });
  return { documents, errors, hold, open, shows, tab };
}

const ENGINES = [
  ["the default engine", undefined],
  ["islands mode", true],
] as const;

it.each(ENGINES)(
  "keeps the layouts when a page is left while its module loads, with %s",
  async (_, serverComponents) => {
    const app = await openApp("/a", serverComponents);
    if (!app) return;
    const { documents, errors, hold, open, shows, tab } = app;
    const x = { h1: "x", "#layout": "shop", "#panel": "panel x" };

    const module = await hold("/src/app/shop/y/page.tsx");
    await open("/shop/y", { h1: "y", "#layout": "shop", "#panel": "panel y" });
    // Islands mode waits for this to load it.
    await tab.locator("#count").click();
    await module.requested;
    await open("/shop/x", x);
    await module.load();
    await shows(x);
    // The page works when it shows again.
    await open("/shop/y", { h1: "y", "#layout": "shop", "#panel": "panel y" });
    await tab.locator("#count").click();
    await shows({ "#count": "1" });

    expect(documents).toEqual(["/a"]);
    expect(errors).toEqual([]);
  },
  120_000,
);

it.each(ENGINES)(
  "leaves out a slot that is gone when its module loads, with %s",
  async (_, serverComponents) => {
    const app = await openApp("/a", serverComponents);
    if (!app) return;
    const { documents, errors, hold, open, shows, tab } = app;
    const x = { h1: "x", "#layout": "shop", "#panel": "panel x" };

    const panel = await hold("/src/app/shop/@panel/z/page.tsx");
    await open("/shop/z", { h1: "z", "#layout": "shop", "#panel": "panel z" });
    await panel.requested;
    await open("/shop/x", x);
    await panel.load();
    await shows(x);

    // An intercepted page shows once its module is there.
    const photo = await hold("/src/app/@modal/(.)photo/page.tsx");
    await open("/photo", x);
    await photo.requested;
    await open("/b", { h1: "b", "#modal": "" });
    await photo.load();
    await shows({ h1: "b", "#modal": "" });
    expect(new URL(tab.url()).pathname).toBe("/b");
    await open("/photo", { h1: "b", "#modal": "the photo" });

    expect(documents).toEqual(["/a"]);
    expect(errors).toEqual([]);
  },
  120_000,
);

it.each(ENGINES)(
  "keeps the newer page in a layout that hydrates, with %s",
  async (_, serverComponents) => {
    const app = await openApp("/desk/one", serverComponents);
    if (!app) return;
    const { documents, errors, hold, open, shows, tab } = app;
    const button = tab.locator('#layout[data-hydrated="true"]');
    expect(await button.innerText()).toBe("desk 0");
    await button.click();
    const layout = "desk 1";
    await expect.poll(() => button.innerText()).toBe(layout);

    const module = await hold("/src/app/desk/two/page.tsx");
    await tab.locator('a[href="/desk/two"]').click();
    await module.requested;
    await open("/desk/three", { h1: "three", "#layout": layout });
    await module.load();
    await shows({ h1: "three", "#layout": layout });
    await open("/desk/two", { h1: "two", "#layout": layout });
    await tab.locator("#count").click();
    await shows({ "#count": "1", "#layout": layout });

    expect(documents).toEqual(["/desk/one"]);
    expect(errors).toEqual([]);
  },
  120_000,
);
