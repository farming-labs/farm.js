// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { afterEach, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { startBrowserApp } from "./browser-app";
import { getAvailablePort } from "./dev-server-port";
import {
  createProductionFixture,
  resolveInstalledChromiumExecutable,
} from "./production-prebuilt-ssr-fixture";
import { startProductionServer } from "./production-server";

/**
 * A `redirect()` or `notFound()` below a Suspense boundary can come after the response started. A
 * document then recovers with a script, which a client navigation doesn't run: a page opened with a
 * link stayed on its fallback.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const latePage = (name: string, call: string) => `import { Suspense } from "react";
import { notFound, redirect } from "@farm.js/core/navigation";
export const dynamic = "force-dynamic";
async function Late() {
  await new Promise((resolve) => setTimeout(resolve, 150));
  ${call};
}
export default function Page() {
  return <main><h1>${name}</h1><Suspense fallback={<p>waiting</p>}><Late /></Suspense></main>;
}`;

const SERVER_FILES = {
  // The document is Farm.js's, so a navigation takes the page out of its layout.
  "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return (
    <div>
      <a href="/">home</a> <a href="/gone">gone</a> <a href="/moved">moved</a> <a href="/lost">lost</a>
      {children}
    </div>
  );
}`,
  "src/app/not-found.tsx": `export default function NotFound() { return <main><h1>nothing here</h1></main>; }`,
  "src/app/page.tsx": `export default function Page() { return <main><h1>home</h1></main>; }`,
  "src/app/target/page.tsx": `export default function Page() { return <main><h1>target</h1></main>; }`,
  "src/app/gone/page.tsx": latePage("gone", "notFound()"),
  "src/app/moved/page.tsx": latePage("moved", 'redirect("/target?from=moved")'),
};
const CLIENT_FILES = {
  ...SERVER_FILES,
  // A page that hydrates, where only the server finds nothing.
  "src/app/lost/page.tsx": `"use client";
import { Suspense, use } from "react";
import { notFound } from "@farm.js/core/navigation";
export const dynamic = "force-dynamic";
let data;
function Late() {
  data ??= new Promise((resolve) => setTimeout(resolve, 150)).then(() => setTimeout(() => (data = undefined), 50));
  use(data);
  notFound();
}
export default function Page() {
  return <main><h1>lost</h1><Suspense fallback={<p>waiting</p>}><Late /></Suspense></main>;
}`,
};

// A client component in the layout, which every page keeps.
const ISLAND_FILES = {
  ...SERVER_FILES,
  "src/components/counter.tsx": `"use client";
import { useState } from "react";
export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  "src/app/layout.tsx": SERVER_FILES["src/app/layout.tsx"]
    .replace("export", 'import { Counter } from "../components/counter";\nexport')
    .replace("<div>", "<div><Counter />"),
};

async function serve(root: string, mode: "development" | "production", serverComponents?: true) {
  const options = {
    root,
    images: { provider: "none" as const },
    telemetry: false,
    serverComponents,
  };
  if (mode === "development") {
    const server = await createServer(options);
    closers.push(() => server.close());
    await server.listen(await getAvailablePort());
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    return `http://localhost:${address.port}`;
  }
  const config = await resolveConfig({ ...options, srcDir: "src" }, "production");
  await build(config, { root, preset: "node-server" });
  const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
  closers.push(() => server.stop());
  return server.origin;
}

it.each([
  ["development", "an app without client components", SERVER_FILES],
  ["development", "an app with a page that hydrates", CLIENT_FILES],
  ["production", "an app without client components", SERVER_FILES],
  ["production", "an app with a page that hydrates", CLIENT_FILES],
  // The page shows before its late content arrives.
  ["development", "islands mode", ISLAND_FILES, true],
  ["production", "islands mode", ISLAND_FILES, true],
] as const)(
  "follows a late redirect or not-found after a link, in %s in %s",
  async (mode, _, files, serverComponents?: true) => {
    const executablePath = await resolveInstalledChromiumExecutable();
    if (!executablePath) return;
    const root = await createProductionFixture("late-navigation-links");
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
    const origin = await serve(root, mode, serverComponents);
    const browser = await chromium.launch({ headless: true, executablePath });
    closers.push(() => browser.close());
    const tab = await browser.newPage();
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const documents: string[] = [];
    tab.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(request.url());
    });
    const main = () => tab.locator("main").innerText({ timeout: 1_000 });
    const address = () => tab.url().slice(origin.length);
    const robots = tab.locator('meta[name="robots"][content="noindex"]');
    const open = async (href: string, text: string) => {
      await tab.locator(`a[href="${href}"]`).click();
      await expect.poll(main, { message: href, timeout: 15_000 }).toBe(text);
    };

    await tab.goto(origin, { waitUntil: "networkidle" });
    await open("/moved", "target");
    expect(address()).toBe("/target?from=moved");
    // The page that redirected is not in the history.
    await tab.goBack();
    await expect.poll(main, { timeout: 15_000 }).toBe("home");
    expect(address()).toBe("/");

    await tab.waitForLoadState("networkidle");
    const loaded = documents.length;
    await open("/gone", "nothing here");
    expect(address()).toBe("/gone");
    await expect.poll(() => robots.count()).toBe(1);
    // farm dev loads a document instead.
    if (mode === "production") expect(documents).toHaveLength(loaded);
    await open("/", "home");
    expect(await robots.count()).toBe(0);

    if ("src/app/lost/page.tsx" in files) {
      await open("/lost", "nothing here");
      expect(address()).toBe("/lost");
      await tab.waitForLoadState("networkidle");
      expect(await main()).toBe("nothing here");
    }
    expect(errors).toEqual([]);
  },
  120_000,
);

// A prefetched page is whole: the redirect or the not-found page came with it.
it.each(["development", "production"] as const)(
  "follows a late redirect or not-found of a prefetched page, in islands mode in %s",
  async (mode) => {
    const app = await startBrowserApp(ISLAND_FILES, mode, true);
    if (!app) return;
    const { tab, origin } = app;
    const main = () => tab.locator("main").innerText({ timeout: 1_000 });
    for (const [href, text, address] of [
      ["/moved", "target", "/target?from=moved"],
      ["/gone", "nothing here", "/gone"],
    ]) {
      await tab.goto(origin, { waitUntil: "networkidle" });
      // The router loads with the first link that someone reaches.
      await tab.hover('a[href="/"]');
      await tab.waitForFunction(() => "__FARM_SPA_ROUTER__" in window);
      await tab.evaluate((path) => (window as any).__FARM_SPA_ROUTER__.prefetch(path), href);
      await tab.locator(`a[href="${href}"]`).click();
      await expect.poll(main, { message: href, timeout: 10_000 }).toBe(text);
      expect(tab.url().slice(origin.length)).toBe(address);
    }
  },
  120_000,
);

// Islands mode starts the client while a page still streams, so a link can leave it before its end.
it.each([
  ["development", "without client components"],
  ["development", "with client components"],
  ["production", "without client components"],
  ["production", "with client components"],
] as const)(
  "keeps the page that a link opened when the one before it ends, in islands mode in %s, %s",
  async (mode, kind) => {
    const slow = (name: string, call: string) => latePage(name, call).replace("150", "2_500");
    const files: Record<string, string> = {
      ...(kind === "with client components" ? ISLAND_FILES : SERVER_FILES),
      "src/app/gone/page.tsx": slow("gone", "notFound()"),
      "src/app/moved/page.tsx": slow("moved", 'redirect("/target")'),
    };
    const pages = ["gone", "moved"];
    if (kind === "with client components") {
      // Also in a page that waits for its end to hydrate.
      files["src/app/late/page.tsx"] = CLIENT_FILES["src/app/lost/page.tsx"]
        .replaceAll("lost", "late")
        .replace("150", "2_500")
        .replace("use(data);", 'if (typeof window === "undefined") use(data);')
        .replace("notFound();\n", "return null;\n");
      pages.push("late");
    }
    const app = await startBrowserApp(files, mode, true);
    if (!app) return;
    const { tab, origin, documents } = app;
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const main = () => tab.locator("main").innerText();
    for (const name of pages) {
      await tab.goto(`${origin}/${name}`, { waitUntil: "commit" });
      await tab.waitForFunction(() => "__FARM_SPA_ROUTER__" in window);
      documents.length = 0;
      await tab.locator('a[href="/"]').click();
      await expect.poll(main, { timeout: 2_000 }).toBe("home");
      expect(await tab.evaluate(() => document.readyState)).toBe("loading");

      await tab.waitForLoadState("networkidle");
      expect(await main(), name).toBe("home");
      expect(await tab.locator('meta[name="robots"][content="noindex"]').count()).toBe(0);
      if (kind === "with client components") {
        await tab.locator("button").first().click();
        await expect.poll(() => tab.locator("button").first().innerText()).toBe("1");
      }
      expect(documents).toEqual([]);
      expect(errors).toEqual([]);
    }
  },
  120_000,
);
