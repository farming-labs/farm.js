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
 * `@tailwindcss/vite` has the app's stylesheet watch every source file it scans, which puts each of
 * them in the browser's module graph. Farm took that for a module the browser runs, so an edit to
 * a component or data file that only the server uses left the open page as it was.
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
  "src/app/globals.css": '@import "tailwindcss";\n',
  "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}`,
  "src/title.ts": 'export const title = "Plants";\n',
  "src/card.tsx": 'export const Card = () => <p id="card" className="pt-4">Card</p>;\n',
  "src/app/page.tsx": `import { Card } from "../card";
import { title } from "../title";
export default function Page() { return <main><h1 id="title">{title}</h1><Card /></main>; }`,
};

it.each([
  ["the default engine", undefined],
  ["islands mode", true as const],
])(
  "shows edits to server-only files of an app with Tailwind in %s",
  async (_, serverComponents) => {
    const executablePath = await resolveChromium();
    if (!executablePath) return;
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-tailwind-")));
    for (const [file, source] of Object.entries(FILES)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source);
    }
    for (const [name, target] of [
      ["@farm.js/core", packageRoot],
      ...["react", "react-dom", "tailwindcss", "@tailwindcss/vite"].map((dependency) => [
        dependency,
        path.join(packageRoot, "node_modules", dependency),
      ]),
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
    const edit = async (relativePath: string, source: string) => {
      const file = path.join(root!, relativePath);
      await fs.writeFile(file, source);
      // Chokidar can drop a quick second write to one file; tell Vite directly.
      server!.watcher.emit("change", file);
    };

    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      const paddingOf = () =>
        page.locator("#card").evaluate((element) => getComputedStyle(element).paddingTop);
      await page.goto(`http://localhost:${address.port}/`);
      await expect.poll(paddingOf).toBe("16px");

      await edit("src/title.ts", 'export const title = "Trees";\n');
      await expect.poll(() => page.textContent("#title"), { timeout: 10_000 }).toBe("Trees");
      // A class the app did not use before.
      await edit("src/card.tsx", FILES["src/card.tsx"].replace("pt-4", "pt-7"));
      await expect.poll(paddingOf, { timeout: 10_000 }).toBe("28px");
    } finally {
      await browser.close();
    }
  },
);
