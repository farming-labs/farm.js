// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { afterEach, expect, it } from "vitest";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

/**
 * A component that a client page runs in the browser and a server page renders. Vite's hot update
 * reaches only the browser's copy, so after the client page had been open once, an edit left every
 * page that shows the component as server HTML as it was.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let root: string | undefined;
let server: ViteDevServer | undefined;

afterEach(async () => {
  await server?.close();
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  server = root = undefined;
});

/** Runs where Chromium is installed; CI's FARM_REQUIRE_TEST_BROWSER=1 makes a missing one fail. */
async function resolveChromium(): Promise<string | null> {
  const configured = process.env.FARM_TEST_CHROMIUM_EXECUTABLE_PATH;
  if (configured) return configured;
  try {
    const executablePath = chromium.executablePath();
    await fs.access(executablePath);
    return executablePath;
  } catch (error) {
    if (process.env.FARM_REQUIRE_TEST_BROWSER === "1") throw error;
    return null;
  }
}

const FILES = {
  "package.json": '{"type":"module","private":true}',
  "src/card.tsx": 'export const Card = () => <p id="card">Card</p>;\n',
  "src/badge.tsx": 'export const Badge = () => <b className="badge">Badge</b>;\n',
  "src/app/layout.tsx": `import { Badge } from "../badge";
export default function RootLayout({ children }) {
  return <html lang="en"><body><Badge />{children}</body></html>;
}`,
  "src/app/page.tsx": `import { Card } from "../card";
export default function Page() { return <main><Card /></main>; }`,
  "src/app/live/page.tsx": `"use client";
import { useState } from "react";
import { Badge } from "../../badge";
import { Card } from "../../card";
export default function Page() {
  const [count, setCount] = useState(0);
  return <main><button id="count" onClick={() => setCount(count + 1)}>{count}</button><Card /><Badge /></main>;
}`,
  "src/menu.module.css": ".menu { color: rgb(1, 2, 3); }",
  "src/menu.tsx": `"use client";
import { useState } from "react";
import styles from "./menu.module.css";
export function Menu() {
  const [open, setOpen] = useState(false);
  return <button id="menu" className={styles.menu} onClick={() => setOpen(!open)}>Menu {open ? "open" : "closed"}</button>;
}`,
  "src/app/menu/page.tsx": `import { Menu } from "../../menu";
export default function Page() { return <main><Menu /></main>; }`,
  "src/app/shell/layout.tsx": `"use client";
import { useState } from "react";
export default function Shell({ children }) {
  const [open, setOpen] = useState(false);
  return <section><button onClick={() => setOpen(!open)}>{open ? "Close" : "Open"}</button>{children}</section>;
}`,
  "src/app/shell/page.tsx": `import { Card } from "../../card";
export default function Page() { return <main><Card /></main>; }`,
};

it.each([
  ["the default engine", undefined],
  ["islands mode", true as const],
])(
  "shows an edit to a component that a client page runs on the pages the server renders in %s",
  async (_, serverComponents) => {
    const executablePath = await resolveChromium();
    if (!executablePath) return;
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-shared-")));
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
    server = await createServer({
      root,
      images: { provider: "none" },
      telemetry: false,
      serverComponents,
    });
    await server.listen(await getAvailablePort());
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    const origin = `http://localhost:${address.port}`;
    const edit = async (relativePath: string, source: string) => {
      const file = path.join(root!, relativePath);
      await fs.writeFile(file, source);
      // Chokidar can drop a quick second write to one file; tell Vite directly.
      server!.watcher.emit("change", file);
    };

    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      const count = page.locator("#count");
      const card = page.locator("#card");
      const openLivePage = async () => {
        await page.goto(`${origin}/live`, { waitUntil: "networkidle" });
        await count.click();
        await expect.poll(() => count.textContent(), { timeout: 15_000 }).toBe("1");
      };
      const editCard = async (text: string) => {
        await edit("src/card.tsx", FILES["src/card.tsx"].replace(">Card<", `>${text}<`));
        await expect.poll(() => card.textContent(), { timeout: 10_000 }).toBe(text);
      };

      // The browser runs the component from here on.
      await openLivePage();
      await page.goto(`${origin}/`, { waitUntil: "networkidle" });
      await editCard("On a server page");

      await page.goto(`${origin}/shell`, { waitUntil: "networkidle" });
      await editCard("Under a client layout");

      await page.goto(`${origin}/`, { waitUntil: "networkidle" });
      await edit("src/badge.tsx", FILES["src/badge.tsx"].replace(">Badge<", ">In a layout<"));
      await expect.poll(() => page.textContent(".badge"), { timeout: 10_000 }).toBe("In a layout");

      // The page that runs it takes the update in place and keeps its state.
      await openLivePage();
      await editCard("In the browser");
      expect(await count.textContent()).toBe("1");

      // In islands mode a client component waits for the first use of the page. Vite knows it from
      // an earlier visit, and sends an update for code that this page does not run yet.
      const menu = page.locator("#menu");
      await page.goto(`${origin}/menu`, { waitUntil: "networkidle" });
      await menu.click();
      await expect.poll(() => menu.textContent(), { timeout: 15_000 }).toBe("Menu open");
      await page.goto(`${origin}/menu`, { waitUntil: "networkidle" });
      await edit("src/menu.tsx", FILES["src/menu.tsx"].replace(">Menu {", ">List {"));
      await expect.poll(() => menu.textContent(), { timeout: 10_000 }).toBe("List closed");
      await page.waitForLoadState("networkidle");
      await edit("src/menu.module.css", ".menu { color: rgb(4, 5, 6); }");
      await expect
        .poll(() => menu.evaluate((element) => getComputedStyle(element).color), {
          timeout: 10_000,
        })
        .toBe("rgb(4, 5, 6)");
      await menu.click();
      await expect.poll(() => menu.textContent(), { timeout: 15_000 }).toBe("List open");
    } finally {
      await browser.close();
    }
  },
  120_000,
);
