// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { afterEach, expect, it } from "vitest";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

/**
 * A CSS module that a server-only page imports has no client module to bring its stylesheet, so
 * `farm dev` links it (as `?direct`, the compiled stylesheet), as a production build puts it in
 * the app's stylesheet. Before, dev linked it only in islands mode, and the page was unstyled.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();
const servers = new Set<ViteDevServer>();

afterEach(async () => {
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

const colorOf = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => getComputedStyle(element).color);

it("styles a server-only page's CSS module in dev and updates both kinds of page on an edit", async () => {
  const executablePath = await resolveChromium();
  if (!executablePath) return;

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-css-modules-")));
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
  const files: Record<string, string> = {
    "package.json": '{"type":"module","private":true}',
    "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}`,
    // Server-only: nothing on the page hydrates.
    "src/app/plain/plain.module.css": ".scoped { color: rgb(1, 2, 3); }\n",
    "src/app/plain/page.tsx": `import styles from "./plain.module.css";
export default function Page() { return <h1 id="plain" className={styles.scoped}>plain</h1>; }`,
    // Hydrating: its JavaScript brings the CSS module too.
    "src/app/client/client.module.css": ".card { color: rgb(4, 5, 6); }\n",
    "src/app/client/page.tsx": `"use client";
import styles from "./client.module.css";
export default function Page() { return <h1 id="client" className={styles.card}>client</h1>; }`,
  };
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  const server = await createServer({ root, images: { provider: "none" }, telemetry: false });
  servers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  const origin = `http://localhost:${address.port}`;
  const edit = async (relativePath: string, source: string) => {
    const file = path.join(root, relativePath);
    await fs.writeFile(file, source);
    // Chokidar can drop a quick second write to one file; tell Vite directly.
    server.watcher.emit("change", file);
  };

  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage();
    await page.goto(`${origin}/plain`);
    expect(await colorOf(page, "#plain")).toBe("rgb(1, 2, 3)");
    await edit("src/app/plain/plain.module.css", ".scoped { color: rgb(7, 8, 9); }\n");
    await expect.poll(() => colorOf(page, "#plain"), { timeout: 10_000 }).toBe("rgb(7, 8, 9)");

    await page.close();

    // Its own tab: the edit above can still be reloading the first one.
    const clientPage = await browser.newPage();
    await clientPage.goto(`${origin}/client`);
    await clientPage.waitForFunction(() => Boolean((window as any).__FARM_SPA_ROUTER__));
    expect(await colorOf(clientPage, "#client")).toBe("rgb(4, 5, 6)");
    // The document links the module too, beside the copy its JavaScript adds.
    expect(await clientPage.locator('link[href$="client.module.css?direct"]').count()).toBe(1);
    // A rule removed from the module is gone after the update, from every copy on the page.
    await edit("src/app/client/client.module.css", ".card { background: rgb(0, 0, 0); }\n");
    await expect
      .poll(() => colorOf(clientPage, "#client"), { timeout: 10_000 })
      .not.toBe("rgb(4, 5, 6)");
  } finally {
    await browser.close();
  }
}, 120_000);
