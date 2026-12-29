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

/** A dev server for an app with these files. */
async function startApp(files: Record<string, string>, serverComponents?: true) {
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
  const appFiles: Record<string, string> = {
    "package.json": '{"type":"module","private":true}',
    "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}`,
    ...files,
  };
  for (const [relativePath, source] of Object.entries(appFiles)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  const server = await createServer({
    root,
    images: { provider: "none" },
    telemetry: false,
    serverComponents,
  });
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
  return { origin, edit };
}

it("styles a server-only page's CSS module in dev and updates both kinds of page on an edit", async () => {
  const executablePath = await resolveChromium();
  if (!executablePath) return;
  const { origin, edit } = await startApp({
    // Server-only: nothing on the page hydrates.
    "src/app/plain/plain.module.css": ".scoped { color: rgb(1, 2, 3); }\n",
    "src/app/plain/page.tsx": `import styles from "./plain.module.css";
export default function Page() { return <h1 id="plain" className={styles.scoped}>plain</h1>; }`,
    // Hydrating: its JavaScript brings the CSS module too.
    "src/app/client/client.module.css": ".card { color: rgb(4, 5, 6); }\n",
    "src/app/client/page.tsx": `"use client";
import styles from "./client.module.css";
export default function Page() { return <h1 id="client" className={styles.card}>client</h1>; }`,
  });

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
    // The document links the module, so its JavaScript adds no second copy.
    expect(await clientPage.locator('link[href$="client.module.css?direct"]').count()).toBe(1);
    expect(await clientPage.locator('style[data-vite-dev-id$="client.module.css"]').count()).toBe(
      0,
    );
    // A rule removed from the module is gone after the update, from every copy on the page.
    await edit("src/app/client/client.module.css", ".card { background: rgb(0, 0, 0); }\n");
    await expect
      .poll(() => colorOf(clientPage, "#client"), { timeout: 10_000 })
      .not.toBe("rgb(4, 5, 6)");
  } finally {
    await browser.close();
  }
}, 120_000);

it("applies an edit to a CSS module in place and reloads the page when its class names change", async () => {
  const executablePath = await resolveChromium();
  if (!executablePath) return;
  const page = (name: string, directive = "") => `${directive}import styles from "./x.module.css";
export default function Page() { return <h1 id="${name}" className={styles.title}>${name}</h1>; }`;
  const { origin, edit } = await startApp({
    "src/app/plain/x.module.css": ".title { color: rgb(1, 1, 1); }\n",
    "src/app/plain/page.tsx": page("plain"),
    "src/app/client/x.module.css": ".title { color: rgb(2, 2, 2); }\n",
    "src/app/client/page.tsx": page("client", '"use client";\n'),
    "src/app/next/x.module.css": ".title { color: rgb(3, 3, 3); }\n",
    "src/app/next/page.tsx": page("next", '"use client";\n'),
    "src/base.module.css": ".base { color: rgb(4, 4, 4); }\n",
    "src/app/composed/x.module.css": '.title { composes: base from "../../base.module.css"; }\n',
    "src/app/composed/page.tsx": page("composed", '"use client";\n'),
  });
  const browser = await chromium.launch({ executablePath });
  const open = async (name: string) => {
    const tab = await browser.newPage();
    await tab.goto(`${origin}/${name}`);
    await tab.waitForFunction(() => Boolean((window as any).__FARM_SPA_ROUTER__));
    // A reload drops the mark.
    await tab.evaluate(() => Object.assign(window, { marked: true }));
    return tab;
  };
  const marked = (tab: Page) => tab.evaluate(() => (window as any).marked === true);
  const color = async (tab: Page, selector: string, value: string) =>
    expect.poll(() => colorOf(tab, selector).catch(() => ""), { timeout: 10_000 }).toBe(value);

  try {
    for (const name of ["plain", "client"]) {
      const tab = await open(name);
      await edit(`src/app/${name}/x.module.css`, ".title { color: rgb(9, 9, 9); }\n");
      await color(tab, `#${name}`, "rgb(9, 9, 9)");
      expect(await marked(tab), name).toBe(true);
      await tab.close();
    }

    // An in-app navigation brings the next page's stylesheet as a <style> element.
    const tab = await open("client");
    await tab.evaluate(() => (window as any).__FARM_SPA_ROUTER__.navigate("/next"));
    await color(tab, "#next", "rgb(3, 3, 3)");
    expect(await tab.locator('style[data-vite-dev-id$="next/x.module.css"]').count()).toBe(1);
    await edit("src/app/next/x.module.css", ".title { color: rgb(9, 9, 9); }\n");
    await color(tab, "#next", "rgb(9, 9, 9)");
    expect(await marked(tab)).toBe(true);

    // The page's HTML has the old name.
    await edit("src/app/next/x.module.css", ".renamed { color: rgb(9, 9, 9); }\n");
    await color(tab, "#next", "rgb(0, 0, 0)");
    expect(await marked(tab)).toBe(false);
    await tab.close();

    // The rules of a composed class are in the stylesheet that composes it.
    const composed = await open("composed");
    await color(composed, "#composed", "rgb(4, 4, 4)");
    await edit("src/base.module.css", ".base { color: rgb(9, 9, 9); }\n");
    await color(composed, "#composed", "rgb(9, 9, 9)");

    // Vite reports CSS it can't compile. The edit that fixes it brings the page back.
    await edit("src/base.module.css", ".base { color: rgb(8, 8, 8);\n");
    await edit("src/base.module.css", ".base { color: rgb(7, 7, 7); }\n");
    await color(composed, "#composed", "rgb(7, 7, 7)");
  } finally {
    await browser.close();
  }
}, 120_000);

it("applies a root layout's styles before a nested layout's and the page's, as a build does", async () => {
  const executablePath = await resolveChromium();
  if (!executablePath) return;
  // By name, the page's stylesheet comes first and the root layout's last.
  const { origin } = await startApp({
    "src/app/globals.css": "h1 { color: rgb(1, 1, 1); margin: 1px; padding: 1px; top: 1px; }\n",
    "src/app/root.css": "h1 { margin: 2px; padding: 2px; top: 2px; }\n",
    "src/app/blog/nested.css": "h1 { padding: 3px; top: 3px; }\n",
    "src/app/blog/a.css": "h1 { top: 4px; }\n",
    // The root layout hydrates, so the browser loads its module and what that imports.
    "src/button.tsx": `"use client";
export function Button() { return <button type="button">Button</button>; }`,
    "src/app/layout.tsx": `import "./globals.css";
import "./root.css";
import { Button } from "../button";
export default function RootLayout({ children }) { return <div><Button />{children}</div>; }`,
    "src/app/blog/layout.tsx": `import "./nested.css";
export default function BlogLayout({ children }) { return <section>{children}</section>; }`,
    "src/app/blog/page.tsx": `import "./a.css";
export default function Page() { return <h1 id="blog">blog</h1>; }`,
  });

  const browser = await chromium.launch({ executablePath });
  try {
    for (const javaScriptEnabled of [false, true]) {
      const page = await (await browser.newContext({ javaScriptEnabled })).newPage();
      await page.goto(`${origin}/blog`);
      if (javaScriptEnabled) {
        await page.waitForFunction(() => Boolean((window as any).__FARM_SPA_ROUTER__));
      }
      expect(
        await page.locator("#blog").evaluate((element) => {
          const { color, margin, padding, top } = getComputedStyle(element);
          return { color, margin, padding, top };
        }),
      ).toEqual({ color: "rgb(1, 1, 1)", margin: "2px", padding: "3px", top: "4px" });
    }
  } finally {
    await browser.close();
  }
}, 60_000);

it("links no stylesheet a page only reads as text or by its address, as a build does", async () => {
  const { origin } = await startApp({
    "src/email.css": "h1 { color: rgb(1, 1, 1); }\n",
    "src/source.css": "h1 { color: rgb(2, 2, 2); }\n",
    "src/print.css": "h1 { color: rgb(3, 3, 3); }\n",
    "src/applied.css": "h1 { color: rgb(4, 4, 4); }\n",
    "src/app/page.tsx": `import "../applied.css";
import email from "../email.css?inline";
import source from "../source.css?raw";
import print from "../print.css?url";
export default function Page() {
  return <h1 title={email + source}>home<link rel="stylesheet" href={print} media="print" /></h1>;
}`,
    "src/app/other/page.tsx": "export default function Page() { return <h1>other</h1>; }",
  });
  const links = async (pathname: string) => {
    const html = await (await fetch(origin + pathname)).text();
    return [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(([, href]) => href);
  };

  const home = await links("/");
  expect(home).toContain("/src/applied.css");
  // The page's own link, once.
  expect(home.filter((href) => href === "/src/print.css")).toHaveLength(1);
  expect(home.filter((href) => /email|source/.test(href))).toEqual([]);

  // The browser has requested what the page links.
  await fetch(`${origin}/src/print.css`, { headers: { accept: "text/css" } });
  expect((await links("/other")).filter((href) => /print|email|source/.test(href))).toEqual([]);
}, 60_000);

it("links the not-found page's styles before those of the pages, as a build does", async () => {
  const { origin } = await startApp({
    "src/missing.css": "h1 { color: rgb(1, 1, 1); }\n",
    "src/home.css": "h1 { color: rgb(2, 2, 2); }\n",
    "src/app/not-found.tsx": `import "../missing.css";
export default function NotFound() { return <h1>missing</h1>; }`,
    "src/app/page.tsx": `import "../home.css";
export default function Page() { return <h1>home</h1>; }`,
  });
  const read = async (pathname: string) => (await fetch(origin + pathname)).text();
  await read("/");
  await read("/nowhere");
  const links = [...(await read("/")).matchAll(/<link rel="stylesheet" href="([^"]+)"/g)];
  expect(links.map(([, href]) => href)).toEqual(["/src/missing.css", "/src/home.css"]);
}, 60_000);

it.each([
  ["the default engine", undefined],
  ["islands mode", true as const],
])("loads a page's stylesheets before a navigation shows it in %s", async (_, serverComponents) => {
  const executablePath = await resolveChromium();
  if (!executablePath) return;
  const { origin } = await startApp(
    {
      "src/app/page.tsx": `export default function Page() { return <a id="open" href="/styled">open</a>; }`,
      "src/app/styled/layout.css": "#styled { color: rgb(1, 1, 1); margin-top: 3px; }\n",
      "src/app/styled/layout.tsx": `import "./layout.css";
export default function Layout({ children }) { return <section>{children}</section>; }`,
      "src/app/styled/page.css": "#styled { color: rgb(1, 2, 3); }\n",
      "src/app/styled/page.module.css": ".padded { padding-top: 7px; }\n",
      "src/app/styled/page.tsx": `import "./page.css";
import styles from "./page.module.css";
export default function Page() { return <h1 id="styled" className={styles.padded}>styled</h1>; }`,
    },
    serverComponents,
  );

  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage();
    await page.goto(origin);
    // The server has not loaded the page yet, so this document cannot link its stylesheets.
    expect(await page.locator('link[href*="/styled/"]').count()).toBe(0);
    await page.evaluate(() => {
      const read = () => {
        const element = document.querySelector("#styled");
        if (!element || "shown" in window) return;
        const { color, marginTop, paddingTop } = getComputedStyle(element);
        Object.assign(window, { shown: { color, marginTop, paddingTop } });
      };
      new MutationObserver(read).observe(document, { childList: true, subtree: true });
    });
    // Slower than the page itself.
    await page.route(/styled\/.*\.css/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.continue();
    });
    await page.locator("#open").click();
    await page.locator("#styled").waitFor();
    // The page's own rules come after its layout's.
    expect(await page.evaluate(() => (window as unknown as { shown: unknown }).shown)).toEqual({
      color: "rgb(1, 2, 3)",
      marginTop: "3px",
      paddingTop: "7px",
    });
  } finally {
    await browser.close();
  }
});
