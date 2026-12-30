// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../server/create-server";
import { logger } from "../utils";
import { getAvailablePort } from "./dev-server-port";

/**
 * `farm dev` sent error and not-found pages without a client entry, so nothing on them ran in the
 * browser: not `reset()`, and not the layouts' client components. They now hydrate as an app page
 * does (status-page.ts). Production is covered by the browser suites.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();
const servers = new Set<ViteDevServer>();

afterEach(async () => {
  vi.restoreAllMocks();
  delete (globalThis as { __farmTestRecovered?: boolean }).__farmTestRecovered;
  await Promise.all([...servers].map((server) => server.close()));
  servers.clear();
  await Promise.all(
    [...temporaryRoots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  temporaryRoots.clear();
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

const files: Record<string, string> = {
  "package.json": '{"type":"module","private":true}',
  "src/app/counter.tsx": `"use client";
import { useState } from "react";
export function Counter({ name }) {
  const [count, setCount] = useState(0);
  return <button data-counter={name} onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  "src/app/layout.tsx": `import { Counter } from "./counter";
export default function RootLayout({ children }) {
  return <div><Counter name="layout" />{children}</div>;
}`,
  "src/app/page.tsx": "export default function Page() { return <main>home page</main>; }",
  "src/app/broken/page.tsx": `export const dynamic = "force-dynamic";
export default function Broken() {
  if (!globalThis.__farmTestRecovered) throw new TypeError("broken page");
  return <main>recovered page</main>;
}`,
  "src/app/error.tsx": `"use client";
import { Counter } from "./counter";
export default function ErrorPage({ error, reset }) {
  return (
    <main>
      <p data-error>{error instanceof Error ? error.name + ": " + error.message : "no error"}</p>
      <Counter name="page" />
      <button data-reset onClick={() => reset()}>Try again</button>
    </main>
  );
}`,
  "src/app/crash/button.tsx": `"use client";
import { useState } from "react";
export function CrashButton() {
  const [failed, setFailed] = useState(false);
  if (failed) throw new Error("crashed in the browser");
  return <button data-crash onClick={() => setFailed(true)}>crash</button>;
}`,
  "src/app/crash/page.tsx": `"use client";
import { CrashButton } from "./button";
export default function CrashPage() {
  return <main>crash page <CrashButton /></main>;
}`,
  "src/app/not-found.tsx": `import { Counter } from "./counter";
export default function NotFound() {
  return <main>not found page<Counter name="page" /></main>;
}`,
};

async function startApp(config: Record<string, unknown>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-status-page-"));
  temporaryRoots.add(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  const server = await createServer({
    root,
    images: { provider: "none" },
    telemetry: false,
    ...config,
  });
  servers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  return `http://localhost:${address.port}`;
}

/**
 * Opens a page and clicks each counter once, before any script of the page can run. The page holds
 * the clicks, and each counts once when it hydrates.
 */
async function openAndClickEarly(page: Page, url: string, names: string[]) {
  let release!: () => void;
  const clicked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() === "script") await clicked;
    await route.continue();
  });
  const counter = (name: string) => page.locator(`[data-counter="${name}"]`);
  try {
    const response = await page.goto(url, { waitUntil: "commit" });
    for (const name of names) await counter(name).click();
    for (const name of names) expect(await counter(name).textContent()).toBe("0");
    release();
    for (const name of names) {
      await expect.poll(() => counter(name).textContent(), { timeout: 20_000 }).toBe("1");
    }
    return response?.status();
  } finally {
    release();
  }
}

describe("error and not-found pages in farm dev", () => {
  for (const [name, config] of [
    ["the default engine", {}],
    ["islands mode", { serverComponents: true }],
  ] as const) {
    it(`run in the browser with their layouts in ${name}`, async () => {
      const executablePath = await resolveChromium();
      if (!executablePath) return;
      vi.spyOn(logger, "error").mockImplementation(() => {});
      const origin = await startApp(config);
      const browser = await chromium.launch({ executablePath });
      try {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));

        expect(await openAndClickEarly(page, `${origin}/broken`, ["page", "layout"])).toBe(500);
        expect(await page.locator("[data-error]").textContent()).toBe("TypeError: broken page");

        (globalThis as { __farmTestRecovered?: boolean }).__farmTestRecovered = true;
        await page.locator("[data-reset]").click();
        await expect.poll(() => page.locator("main").textContent()).toBe("recovered page");

        const missing = `${origin}/no-such-page`;
        expect(await openAndClickEarly(page, missing, ["page", "layout"])).toBe(404);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }, 120_000);

    it(`shows for a page that fails in the browser, until an edit, in ${name}`, async () => {
      const executablePath = await resolveChromium();
      if (!executablePath) return;
      const origin = await startApp(config);
      const root = [...temporaryRoots].at(-1)!;
      const browser = await chromium.launch({ executablePath });
      try {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(`${origin}/crash`);
        const main = page.locator("#root main");
        // Islands mode replays the first click after hydration. Retrying the click can leave
        // Playwright waiting for a button the error page has already replaced.
        const crash = page.locator("[data-crash]");
        const failed = "Error: crashed in the browser0Try again";
        await crash.dispatchEvent("click");
        await expect.poll(() => main.textContent(), { timeout: 20_000 }).toBe(failed);
        expect(await page.locator('[data-counter="layout"]').count()).toBe(1);
        // Error monitoring sees it, as an error nothing caught.
        expect(errors).toEqual(["crashed in the browser"]);

        // The error overlay covers the page, so its buttons take no pointer.
        await page.locator("[data-reset]").dispatchEvent("click");
        await expect.poll(() => main.textContent()).toBe("crash page crash");

        await crash.dispatchEvent("click");
        await expect.poll(() => main.textContent()).toBe(failed);
        const button = path.join(root, "src/app/crash/button.tsx");
        await fs.writeFile(
          button,
          files["src/app/crash/button.tsx"]!.replace(">crash<", ">fixed<"),
        );
        await expect.poll(() => main.textContent(), { timeout: 20_000 }).toBe("crash page fixed");
      } finally {
        await browser.close();
      }
    }, 120_000);
  }
});
