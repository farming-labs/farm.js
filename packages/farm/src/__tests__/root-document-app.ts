import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { expect } from "vitest";

/**
 * Layouts that render `<html>` can differ between pages: each route group can have its own, and
 * `[lang]/layout.tsx` renders another document for each language. Client navigation between two of
 * them swapped the page inside the old `<html>` and `<body>`, and islands mode kept the whole old
 * layout. Such a link now loads the page. Links within one document still swap it.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

export async function removeRootDocumentApps(): Promise<void> {
  await Promise.all(
    roots
      .splice(0)
      .map((root) =>
        fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
      ),
  );
}

/** Runs where Chromium is installed; CI's FARM_REQUIRE_TEST_BROWSER=1 makes a missing one fail. */
export async function resolveChromium(): Promise<string | null> {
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

const links = ["/", "/about", "/admin", "/guide/en", "/guide/fr", "/guide/fr/setup"];

/** `clientComponent` decides which production client the build emits. */
export async function createRootDocumentApp(clientComponent: boolean): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-root-document-navigation-"));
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
  const page = (text: string) =>
    `export default function Page({ params }) { return <h1>{${JSON.stringify(text)}.replace("$", params.lang)}</h1>; }`;
  const files: Record<string, string> = {
    "package.json": '{"type":"module","private":true}',
    "farm.config.ts": `export default { images: { provider: "none" }, telemetry: false };`,
    "src/links.tsx": `import { Link } from "@farm.js/core/client";
${clientComponent ? 'import { Counter } from "./counter";\n' : ""}export function Links() {
  return <nav>{${JSON.stringify(links)}.map((href, index) => <Link key={href} id={"to-" + index} href={href}>{href}</Link>)}${clientComponent ? "<Counter />" : ""}</nav>;
}`,
    "src/counter.tsx": `"use client";
import { useState } from "react";
export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}`,
    "src/app/(site)/layout.tsx": `import { Links } from "../../links";
export default function Site({ children }) {
  return <html lang="en"><body className="site"><h2>Site</h2><Links />{children}</body></html>;
}`,
    "src/app/(site)/page.tsx": page("Home"),
    "src/app/(site)/about/page.tsx": page("About"),
    "src/app/(admin)/layout.tsx": `import { Links } from "../../links";
export default function Admin({ children }) {
  return <html lang="en"><body className="admin"><h2>Admin</h2><Links />{children}</body></html>;
}`,
    "src/app/(admin)/admin/page.tsx": page("Dashboard"),
    "src/app/guide/[lang]/layout.tsx": `import { Links } from "../../../links";
export default async function Guide({ children, params }) {
  const { lang } = await params;
  return <html lang={lang}><body className="guide"><h2>{"Guide " + lang}</h2><Links />{children}</body></html>;
}`,
    "src/app/guide/[lang]/page.tsx": page("Start $"),
    "src/app/guide/[lang]/setup/page.tsx": page("Setup $"),
  };
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  return root;
}

/** Follows links and Back between the app's documents. */
export async function checkRootDocumentNavigation(
  origin: string,
  executablePath: string,
): Promise<void> {
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    let documents = 0;
    page.on("request", (request) => {
      if (request.isNavigationRequest()) documents++;
    });
    /** The page after a step: its heading, its layout, and whether the document was loaded. */
    const after = async (step: () => Promise<unknown>, heading: string) => {
      const before = documents;
      await step();
      await page.waitForFunction(
        (text) =>
          document.readyState === "complete" && document.querySelector("h1")?.textContent === text,
        heading,
      );
      return {
        layout: await page.locator("h2").allTextContents(),
        html: await page.evaluate(
          () => `${document.documentElement.lang} ${document.body.className}`,
        ),
        loaded: documents > before,
      };
    };
    const go = (href: string) => () => page.click(`#to-${links.indexOf(href)}`);

    const site = { layout: ["Site"], html: "en site" };
    const admin = { layout: ["Admin"], html: "en admin" };
    const guide = (lang: string) => ({ layout: [`Guide ${lang}`], html: `${lang} guide` });
    expect(await after(() => page.goto(`${origin}/`), "Home")).toEqual({
      ...site,
      loaded: true,
    });
    for (const [href, heading, document, loaded] of [
      ["/about", "About", site, false],
      ["/admin", "Dashboard", admin, true],
      ["/guide/en", "Start en", guide("en"), true],
      ["/guide/fr", "Start fr", guide("fr"), true],
      ["/guide/fr/setup", "Setup fr", guide("fr"), false],
    ] as const) {
      expect(await after(go(href), heading), href).toEqual({ ...document, loaded });
    }
    expect(await after(() => page.goBack(), "Start fr")).toEqual({
      ...guide("fr"),
      loaded: false,
    });
    const back = await after(() => page.goBack(), "Start en");
    expect({ layout: back.layout, html: back.html }).toEqual(guide("en"));
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}
