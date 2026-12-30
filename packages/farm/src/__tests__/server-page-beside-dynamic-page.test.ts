// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer } from "./production-server";
import { resolveChromium } from "./root-document-app";

/**
 * The production client's route table holds only the pages the client runs something for. At
 * `/pricing`, a server page, it found the client page `[slug]` and rendered that over the page.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots
      .splice(0)
      .map((root) =>
        fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
      ),
  );
});

async function createApp(): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-server-page-beside-dynamic-"));
  roots.push(root);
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
    "farm.config.ts": `export default { images: { provider: "none" }, telemetry: false };`,
    "src/app/layout.tsx": `import { Link } from "@farm.js/core/client";
export default function Layout({ children }) {
  return <><nav><Link href="/pricing">Pricing</Link><Link href="/hello">Hello</Link></nav>{children}</>;
}`,
    "src/app/pricing/page.tsx": `export default function Pricing() { return <h1>Pricing</h1>; }`,
    "src/app/[slug]/page.tsx": `"use client";
import { useState } from "react";
export default function Page({ params }) {
  const [count, setCount] = useState(0);
  return <><h1>{"Page " + params.slug}</h1><button onClick={() => setCount(count + 1)}>{count}</button></>;
}`,
  };
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  return root;
}

describe("a server page next to a dynamic client page", () => {
  it("keeps the server page on a load, a link and Back", async () => {
    const executablePath = await resolveChromium();
    if (!executablePath) return;
    const root = await createApp();
    const config = await resolveConfig(
      { ...(await loadConfig(root, undefined, "production")), root, srcDir: "src" },
      "production",
    );
    await build(config, { root, preset: "node-server" });
    const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const headings: string[] = [];
      await page.exposeFunction("reportHeading", (heading: string) => {
        if (headings.at(-1) !== heading) headings.push(heading);
      });
      await page.addInitScript(() => {
        new MutationObserver(() => {
          const heading = document.querySelector("h1")?.textContent;
          if (heading) (window as any).reportHeading(heading);
        }).observe(document, { childList: true, subtree: true, characterData: true });
      });

      await page.goto(`${server.origin}/pricing`, { waitUntil: "networkidle" });
      await page.click('a[href="/hello"]');
      await page.waitForFunction(() => document.querySelector("h1")?.textContent === "Page hello");
      // The dynamic page still hydrates.
      await expect
        .poll(async () => {
          await page.click("button");
          return Number(await page.textContent("button"));
        })
        .toBeGreaterThan(0);
      await page.click('a[href="/pricing"]');
      await page.waitForURL("**/pricing");
      await page.waitForLoadState("networkidle");
      await page.click('a[href="/hello"]');
      await page.waitForFunction(() => document.querySelector("h1")?.textContent === "Page hello");
      await page.goBack();
      await page.waitForFunction(() => document.querySelector("h1")?.textContent === "Pricing");
      await page.waitForLoadState("networkidle");

      expect(headings).toEqual(["Pricing", "Page hello", "Pricing", "Page hello", "Pricing"]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await server.stop();
    }
  }, 120_000);
});
