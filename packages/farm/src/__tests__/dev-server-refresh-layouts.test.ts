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
 * A refresh renders the layouts on screen again. The router named them to the server as ones to
 * leave out, so the default engine kept their old output, and islands mode, which looks for each
 * of them in the answer, dropped them from the page. A redirect to a client page did the same.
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
  "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body><header id="header">Plants</header>{children}</body></html>;
}`,
  "src/app/shop/layout.tsx": `export default function ShopLayout({ children }) {
  globalThis.__shopRenders = (globalThis.__shopRenders ?? 0) + 1;
  return <section><p id="renders">{globalThis.__shopRenders}</p>{children}</section>;
}`,
  "src/app/shop/page.tsx": `"use client";
import { useRouter } from "@farm.js/core/navigation";
export default function Page() {
  const router = useRouter();
  return <main><h1>Shop</h1><button id="refresh" onClick={() => router.refresh()}>Refresh</button></main>;
}`,
  "src/app/shop/list/page.tsx": `export default function Page() {
  return <main><h1>List</h1><a id="old" href="/shop/old">Old address</a></main>;
}`,
  "src/app/shop/old/page.tsx": `import { redirect } from "@farm.js/core/navigation";
export default function Page() { redirect("/shop"); }`,
};

it.each([
  ["the default engine", undefined],
  ["islands mode", true as const],
])(
  "keeps the layouts of the page and renders them again on a refresh and a redirect in %s",
  async (_, serverComponents) => {
    const executablePath = await resolveChromium();
    if (!executablePath) return;
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-refresh-")));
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

    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
      });
      const renders = async () => Number(await page.textContent("#renders", { timeout: 1_000 }));

      await page.goto(`http://localhost:${address.port}/shop/list`, { waitUntil: "networkidle" });
      let shown = await renders();
      await page.click("#old");
      await page.locator("h1", { hasText: "Shop" }).waitFor();
      await expect.poll(renders, { timeout: 10_000 }).toBeGreaterThan(shown);
      expect(await page.textContent("#header")).toBe("Plants");

      shown = await renders();
      await page.click("#refresh");
      await expect.poll(renders, { timeout: 10_000 }).toBeGreaterThan(shown);
      expect(await page.textContent("#header")).toBe("Plants");
      expect(await page.textContent("h1")).toBe("Shop");
      // Neither loaded a document.
      expect(documents).toEqual(["/shop/list"]);
    } finally {
      await browser.close();
    }
  },
  120_000,
);
