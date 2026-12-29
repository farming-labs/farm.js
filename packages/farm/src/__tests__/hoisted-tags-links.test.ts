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
 * React moves a page's stylesheets with a `precedence` and its async scripts out of the page. A
 * page opened with a link showed without them.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const page = (text: string, tags = "") => `export const dynamic = "force-dynamic";
export default function Page() { return <main>${tags}<h1>${text}</h1></main>; }`;

const SERVER_FILES = {
  "public/linked.css": "main h1 { color: rgb(1, 2, 3); }",
  "public/late.css": "main > h1 { color: rgb(3, 2, 1); }",
  "public/widget.js": "window.widgets = (window.widgets ?? 0) + 1;",
  "src/app/globals.css": "h1 { color: rgb(9, 9, 9); }",
  "src/app/layout.tsx": `import "./globals.css";
export default function RootLayout({ children }) {
  return (
    <div>
      <a href="/">home</a> <a href="/linked">linked</a> <a href="/inline">inline</a>{" "}
      <a href="/late">late</a> <a href="/script">script</a>
      {children}
    </div>
  );
}`,
  "src/app/page.tsx": page("home"),
  "src/app/linked/page.tsx": page(
    "linked",
    '<link rel="stylesheet" href="/linked.css" precedence="high" />',
  ),
  "src/app/inline/page.tsx": page(
    "inline",
    '<style href="inline" precedence="high">{"h1 { background: rgb(4, 5, 6); }"}</style>',
  ),
  "src/app/script/page.tsx": page("script", '<script async src="/widget.js" />'),
  "src/app/late/page.tsx": `import { Suspense } from "react";
export const dynamic = "force-dynamic";
async function Late() {
  await new Promise((resolve) => setTimeout(resolve, 150));
  return <h1><link rel="stylesheet" href="/late.css" precedence="high" />late</h1>;
}
export default function Page() {
  return <main><Suspense fallback={<p>waiting</p>}><Late /></Suspense></main>;
}`,
};
const CLIENT_FILES = {
  ...SERVER_FILES,
  "src/app/layout.tsx": `"use client";
${SERVER_FILES["src/app/layout.tsx"]}`,
};

async function serve(root: string, mode: "development" | "production") {
  if (mode === "development") {
    const server = await createServer({ root, images: { provider: "none" }, telemetry: false });
    closers.push(() => server.close());
    await server.listen(await getAvailablePort());
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    return `http://localhost:${address.port}`;
  }
  const config = await resolveConfig(
    { root, srcDir: "src", images: { provider: "none" }, telemetry: false },
    "production",
  );
  await build(config, { root, preset: "node-server" });
  const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
  closers.push(() => server.stop());
  return server.origin;
}

it.each([
  ["development", "a server layout", SERVER_FILES],
  ["development", "a layout that hydrates", CLIENT_FILES],
  ["production", "a server layout", SERVER_FILES],
  ["production", "a layout that hydrates", CLIENT_FILES],
] as const)(
  "shows a page opened with a link with its hoisted styles and scripts, in %s with %s",
  async (mode, _, files) => {
    const executablePath = await resolveInstalledChromiumExecutable();
    if (!executablePath) return;
    const root = await createProductionFixture("hoisted-tags-links");
    closers.push(() =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    );
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source);
    }
    // One React for the app and the dev server.
    for (const name of ["react", "react-dom"]) {
      const target = await fs.realpath(path.join(packageRoot, "node_modules", name));
      await fs.symlink(target, path.join(root, "node_modules", name), "junction");
    }
    const origin = await serve(root, mode);
    const browser = await chromium.launch({ headless: true, executablePath });
    closers.push(() => browser.close());
    const tab = await browser.newPage();
    const documents: string[] = [];
    tab.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(request.url());
    });
    // Slow enough to see a page that shows before its stylesheet.
    await tab.route("**/linked.css", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.continue();
    });
    // The page's text, and the first color and background it showed with.
    await tab.addInitScript(() => {
      const shown: Record<string, string[]> = {};
      Object.assign(window, { shown });
      const read = () => {
        // Late content waits in a hidden element until its stylesheet has loaded.
        const heading = document.querySelector("h1");
        if (heading?.textContent && heading.offsetParent) {
          const { color, backgroundColor } = getComputedStyle(heading);
          shown[heading.textContent] ??= [color, backgroundColor];
        }
        requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    });
    const open = async (name: string) => {
      await tab.locator(`a[href="/${name}"]`).click();
      const shown = () =>
        tab.evaluate((key) => (window as never as { shown: never }).shown[key], name);
      await expect.poll(shown, { message: name, timeout: 15_000 }).toBeTruthy();
      return shown();
    };

    await tab.goto(origin, { waitUntil: "networkidle" });
    expect(await open("inline")).toEqual(["rgb(9, 9, 9)", "rgb(4, 5, 6)"]);
    expect(await open("linked")).toEqual(["rgb(1, 2, 3)", "rgb(4, 5, 6)"]);
    expect(await open("late")).toEqual(["rgb(3, 2, 1)", "rgb(4, 5, 6)"]);
    await open("script");
    const widgets = () => tab.evaluate(() => (window as never as { widgets: number }).widgets);
    await expect.poll(widgets, { timeout: 15_000 }).toBe(1);
    // Again: nothing is added or run twice.
    await tab.locator('a[href="/inline"]').click();
    await expect.poll(() => tab.locator("h1").innerText()).toBe("inline");
    await tab.locator('a[href="/script"]').click();
    await expect.poll(() => tab.locator("h1").innerText()).toBe("script");
    expect(await widgets()).toBe(1);
    expect(await tab.locator("[data-precedence]").count()).toBe(3);
    expect(documents).toHaveLength(1);
  },
  300_000,
);
