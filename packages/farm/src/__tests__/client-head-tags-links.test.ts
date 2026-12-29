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
 * React adds the `<title>` and `<meta>` of a client component to the head, and removes them with the
 * component. A navigation removed them first, so React failed to unmount the page: below a layout
 * that hydrates the page stayed on screen for good, and elsewhere the document loaded.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const layout = `export default function RootLayout({ children }) {
  return <div><a href="/">home</a> <a href="/counter">counter</a>{children}</div>;
}`;
const FILES = {
  "src/app/page.tsx": `export const metadata = { title: "Home", description: "home" };
export default function Page() { return <main>home</main>; }`,
  "src/app/counter/page.tsx": `"use client";
import { useState } from "react";
export default function Page() {
  const [count, setCount] = useState(0);
  return (
    <main>
      <title>{"Count " + count}</title>
      <meta name="description" content={"count " + count} />
      <button onClick={() => setCount(count + 1)}>{count}</button>
    </main>
  );
}`,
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
  ["development", "a server layout", layout],
  ["development", "a layout that hydrates", `"use client";\n${layout}`],
  ["production", "a server layout", layout],
  ["production", "a layout that hydrates", `"use client";\n${layout}`],
] as const)(
  "leaves a client page that renders its own head tags, in %s with %s",
  async (mode, _, rootLayout) => {
    const executablePath = await resolveInstalledChromiumExecutable();
    if (!executablePath) return;
    const root = await createProductionFixture("client-head-tags-links");
    closers.push(() =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    );
    for (const [file, source] of Object.entries({ ...FILES, "src/app/layout.tsx": rootLayout })) {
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
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const documents: string[] = [];
    tab.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(request.url());
    });
    const page = async () => [await tab.locator("main").innerText(), await tab.title()];

    await tab.goto(`${origin}/counter`, { waitUntil: "networkidle" });
    // Twice: a page that failed to unmount left the next one without its clicks.
    for (let visit = 0; visit < 2; visit++) {
      await tab.locator("button").click();
      await expect.poll(page, { timeout: 15_000 }).toEqual(["1", "Count 1"]);
      await tab.locator('a[href="/"]').click();
      await expect.poll(page, { timeout: 15_000 }).toEqual(["home", "Home"]);
      expect(await tab.locator('meta[name="description"]').getAttribute("content")).toBe("home");
      await tab.locator('a[href="/counter"]').click();
      await expect.poll(page, { timeout: 15_000 }).toEqual(["0", "Count 0"]);
    }
    expect(errors).toEqual([]);
    expect(documents).toHaveLength(1);
  },
  300_000,
);
