// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { extractFarmFullDocument, markFarmDocumentLayouts } from "../server/full-document";
import { createServer } from "../server/create-server";
import type { FarmConfig } from "../types";
import { getAvailablePort } from "./dev-server-port";

/**
 * A root layout that renders `<html><body>` has no layout boundary element on the page, so dev
 * client navigation did not know the layout was already there: it swapped the page region for a
 * second copy of the whole layout, and every header or nav in it doubled. The document now names
 * such layouts, so navigation keeps them and swaps only the page.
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

/** Serves an app with these files in development and returns its origin. */
async function startApp(
  files: Record<string, string>,
  config: Partial<FarmConfig> = {},
): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-document-layout-"));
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

describe("a root layout that renders the document", () => {
  it("is named on the document it renders", () => {
    const markup =
      '<div style="display:contents"><div data-farm-layout-boundary="true" data-farm-layout-pattern="/" style="display:contents"><html lang="en"><body><main>page</main></body></html></div></div>';
    expect(extractFarmFullDocument(markFarmDocumentLayouts(markup))).toBe(
      `<html data-farm-document-layouts='["/"]' lang="en"><body><main>page</main></body></html>`,
    );
    // A layout that renders a fragment is left alone.
    const fragment =
      '<div data-farm-layout-boundary="true" data-farm-layout-pattern="/" style="display:contents"><main>page</main></div>';
    expect(markFarmDocumentLayouts(fragment)).toBe(fragment);
  });

  it("stays a single copy across dev client navigations", async () => {
    const executablePath = await resolveChromium();
    if (!executablePath) return;

    const origin = await startApp({
      "package.json": '{"type":"module","private":true}',
      "src/app/layout.tsx": `import { Link } from "@farm.js/core/client";
export default function RootLayout({ children }) {
  return <html lang="en"><body><nav><Link id="home" href="/">Home</Link> <Link id="about" href="/about">About</Link></nav><main style={{ height: 360 }}>{children}</main></body></html>;
}`,
      "src/app/page.tsx": "export default function Home() { return <h1>Home</h1>; }",
      "src/app/about/page.tsx":
        'export default function About() { return <h1 style={{ margin: 0, height: "100%" }}>About</h1>; }',
    });

    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      const navCount = () => page.locator("nav").count();
      await page.goto(`${origin}/`);
      await page.waitForFunction(() => Boolean((window as any).__FARM_SPA_ROUTER__));
      expect(await navCount()).toBe(1);
      // A full page load would clear this: the checks below hold for client navigations.
      await page.evaluate(() => ((window as any).__farmSameDocument = true));

      await page.click("#about");
      await page.waitForFunction(() => document.querySelector("h1")?.textContent === "About");
      expect(page.url()).toMatch(/\/about$/);
      expect(await page.locator("h1").evaluate((el) => el.clientHeight)).toBe(360);
      expect(await navCount()).toBe(1);

      await page.click("#home");
      await page.waitForFunction(() => document.querySelector("h1")?.textContent === "Home");
      expect(await navCount()).toBe(1);
      expect(await page.locator("h1").count()).toBe(1);
      expect(await page.evaluate(() => (window as any).__farmSameDocument)).toBe(true);
    } finally {
      await browser.close();
    }
  }, 120_000);

  // Islands mode reads the next page from its document, and Back reads page data, which leaves out
  // the layouts the page shows. The document did not name its root layout to that second swap, so
  // Back replaced everything around the page with nothing.
  it("stays when page data answers a navigation after a document did", async () => {
    const executablePath = await resolveChromium();
    if (!executablePath) return;

    const origin = await startApp(
      {
        "package.json": '{"type":"module","private":true}',
        "src/app/layout.tsx": `import { Link } from "@farm.js/core/client";
export default function RootLayout({ children }) {
  return <html lang="en"><body><nav><Link id="about" href="/about">About</Link> <Link id="client" href="/client">Client</Link></nav>{children}</body></html>;
}`,
        "src/app/page.tsx": "export default function Home() { return <h1>Home</h1>; }",
        "src/app/about/page.tsx": "export default function About() { return <h1>About</h1>; }",
        "src/app/client/page.tsx":
          '"use client";\nexport default function Client() { return <h1>Client</h1>; }',
      },
      { serverComponents: true },
    );

    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      const shows = async (heading: string) => {
        await page.waitForFunction(
          (text) => document.querySelector("h1")?.textContent === text,
          heading,
        );
        expect(await page.locator("h1").count()).toBe(1);
        expect(await page.locator("nav").count()).toBe(1);
      };
      await page.goto(`${origin}/`);
      // The router loads with the first click on a page without islands.
      await page.evaluate(() => ((window as any).__farmSameDocument = true));

      await page.click("#about");
      await shows("About");
      await page.goBack();
      await shows("Home");

      // A client page is read from page data too.
      await page.click("#about");
      await shows("About");
      await page.click("#client");
      await shows("Client");
      expect(await page.evaluate(() => (window as any).__farmSameDocument)).toBe(true);
    } finally {
      await browser.close();
    }
  }, 120_000);

  // A layout's params are part of what it renders: teams/[id]/layout.tsx shows its team.
  it.each([
    { engine: "the default engine", config: {} },
    { engine: "islands mode", config: { serverComponents: true } },
  ])(
    "keeps a dynamic layout until its params change, in $engine",
    async ({ config }) => {
      const executablePath = await resolveChromium();
      if (!executablePath) return;

      const paths = ["/", "/teams/1", "/teams/1/members", "/teams/2"];
      const origin = await startApp(
        {
          "package.json": '{"type":"module","private":true}',
          "src/app/layout.tsx": `import { Link } from "@farm.js/core/client";
export default function RootLayout({ children }) {
  return <html lang="en"><body><nav>${paths.map((path, index) => `<Link id="to-${index}" href="${path}">${path}</Link>`).join("")}</nav>{children}</body></html>;
}`,
          "src/app/page.tsx": "export default function Home() { return <h1>Home</h1>; }",
          "src/app/teams/[id]/layout.tsx":
            'export default function Team({ children, params }) { return <section><h2>Team {params.id}</h2><input id="note" />{children}</section>; }',
          "src/app/teams/[id]/page.tsx":
            "export default function Page({ params }) { return <h1>Team page {params.id}</h1>; }",
          "src/app/teams/[id]/members/page.tsx":
            "export default function Page({ params }) { return <h1>Members {params.id}</h1>; }",
        },
        config,
      );

      const browser = await chromium.launch({ executablePath });
      try {
        const page = await browser.newPage();
        const shows = async (heading: string, team: string | null) => {
          await page.waitForFunction(
            (text) => document.querySelector("h1")?.textContent === text,
            heading,
          );
          expect(await page.locator("h2").allTextContents()).toEqual(team ? [`Team ${team}`] : []);
          expect(await page.locator("nav").count()).toBe(1);
        };
        const go = (path: string) => page.click(`#to-${paths.indexOf(path)}`);
        await page.goto(`${origin}/teams/1`);
        await page.fill("#note", "typed");

        await go("/teams/1/members");
        await shows("Members 1", "1");
        expect(await page.inputValue("#note")).toBe("typed");

        await go("/teams/2");
        await shows("Team page 2", "2");
        expect(await page.inputValue("#note")).toBe("");

        // Back asks for the page again: under another team first, then where no team shows.
        await page.goBack();
        await shows("Members 1", "1");
        await go("/");
        await shows("Home", null);
        await page.goBack();
        await shows("Members 1", "1");
      } finally {
        await browser.close();
      }
    },
    120_000,
  );
});
