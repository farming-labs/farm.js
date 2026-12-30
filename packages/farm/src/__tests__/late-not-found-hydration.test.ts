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
 * A `notFound()` after the response started puts the not-found page in the page's place
 * (late-navigation-recovery.ts). The page that threw must not hydrate over it: production did. The
 * layouts around it must: in `farm dev` they stayed dead.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

// Only the server finds nothing: a browser that renders this page shows it.
const CLIENT_PAGE = `"use client";
import { Suspense, use } from "react";
import { notFound } from "@farm.js/core/navigation";
export const dynamic = "force-dynamic";
let data;
function Item() {
  if (typeof window !== "undefined") return <b>the item</b>;
  data ??= new Promise((resolve) => setTimeout(resolve, 150)).then(() => {
    setTimeout(() => (data = undefined), 50);
  });
  use(data);
  notFound();
}
export default function Page() {
  return <main><Suspense fallback={<i>waiting</i>}><Item /></Suspense></main>;
}`;
const SERVER_PAGE = `import { Suspense } from "react";
import { notFound } from "@farm.js/core/navigation";
export const dynamic = "force-dynamic";
async function Item() {
  await new Promise((resolve) => setTimeout(resolve, 150));
  notFound();
}
export default function Page() {
  return <main><Suspense fallback={<i>waiting</i>}><Item /></Suspense></main>;
}`;

const FILES = {
  "src/app/layout.tsx": `export default function RootLayout({ children }) { return <div>{children}</div>; }`,
  "src/app/not-found.tsx": `export default function NotFound() {
  return <main>nothing here<form action="/"><input type="submit" value="Home" /></form></main>;
}`,
  "src/app/page.tsx": `export default function Page() { return <main>home</main>; }`,
  "src/app/gone/page.tsx": CLIENT_PAGE,
  "src/app/live/layout.tsx": `"use client";
import { useState } from "react";
export default function LiveLayout({ children }) {
  const [count, setCount] = useState(0);
  return <section><button onClick={() => setCount(count + 1)}>{count}</button>{children}</section>;
}`,
  "src/app/live/client/page.tsx": CLIENT_PAGE,
  "src/app/live/server/page.tsx": SERVER_PAGE,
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
  // The dev servers first: a production build leaves this process with React's production files.
  ["development", "the default engine", undefined],
  ["development", "islands mode", true],
  ["production", "the default engine", undefined],
  ["production", "islands mode", true],
] as const)(
  "keeps a late not-found page and hydrates the layouts around it, in %s with %s",
  async (mode, _, serverComponents) => {
    const executablePath = await resolveInstalledChromiumExecutable();
    if (!executablePath) return;
    const root = await createProductionFixture("late-not-found-hydration");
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

    const text = () => tab.locator("main").allInnerTexts();

    await tab.goto(`${origin}/gone`);
    await tab.waitForFunction(() => document.documentElement.dataset.farmHydrated === "true");
    expect(await text()).toEqual(["nothing here"]);
    // The document holds submits until its page hydrates, which this one never does.
    await tab.locator("input").click();
    await expect.poll(text, { timeout: 15_000 }).toEqual(["home"]);

    for (const pathname of ["/live/client", "/live/server"]) {
      await tab.goto(origin + pathname, { waitUntil: "networkidle" });
      // Islands mode hydrates the layout with this click.
      await tab.locator("section > button").click();
      await expect
        .poll(() => tab.locator("section > button").innerText(), {
          message: pathname,
          timeout: 15_000,
        })
        .toBe("1");
      expect(await text(), pathname).toEqual(["nothing here"]);
    }
    expect(errors).toEqual([]);
  },
  120_000,
);
