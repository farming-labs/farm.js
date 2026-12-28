// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { chromium, type Page } from "@playwright/test";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { startProductionServer } from "./production-server";
import {
  collectHydrationErrors,
  createProductionFixture,
  resolveInstalledChromiumExecutable,
} from "./production-prebuilt-ssr-fixture";

// Every test here has a browser half that runs only where Chromium is installed. CI's Test job has no
// Chromium, so ci.yml runs this file again in a job that does. Keep a test without a browser half in
// another production-prebuilt-ssr file: here it would run twice.
describe("production prebuilt SSR output", () => {
  it("gives the docs runtime's pages in src/app/docs one client route, and hydrates the app", async () => {
    const root = await createProductionFixture();

    try {
      const appDir = path.join(root, "src", "app");
      await fs.mkdir(path.join(appDir, "about"), { recursive: true });
      await fs.mkdir(path.join(appDir, "docs", "guide"), { recursive: true });
      await fs.writeFile(
        path.join(appDir, "counter.tsx"),
        `
"use client";

import { useEffect, useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return (
    <button data-counter data-hydrated={hydrated ? "true" : "false"} onClick={() => setCount(count + 1)}>
      count:{count}
    </button>
  );
}
`.trim(),
      );
      await fs.writeFile(
        path.join(appDir, "layout.tsx"),
        `
import { Counter } from "./counter";

export default function RootLayout({ children }) {
  return (
    <div data-layout="root">
      <nav>
        <a href="/" data-nav="home">Home</a>
        <a href="/about" data-nav="about">About</a>
        <a href="/docs" data-nav="docs">Docs</a>
      </nav>
      <Counter />
      {children}
    </div>
  );
}
`.trim(),
      );
      await fs.writeFile(
        path.join(appDir, "page.tsx"),
        `export default function Page() { return <main>home page</main>; }`,
      );
      await fs.writeFile(
        path.join(appDir, "about", "page.tsx"),
        `export default function Page() { return <main>about page</main>; }`,
      );
      // The docs runtime's content, as the docs show it: src/app/docs is also the app's route tree.
      await fs.writeFile(path.join(appDir, "docs", "page.md"), `# Docs index\n\nThe docs index.`);
      await fs.writeFile(
        path.join(appDir, "docs", "guide", "page.md"),
        `# Docs guide\n\nA nested docs page.`,
      );

      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          docs: { entry: "/docs", search: false },
          images: { provider: "none" },
          generateBuildId: () => "docs-client-route-owner-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      // One route a URL: the docs runtime's, which answers its pages before any page route.
      const clientRouteTable = JSON.parse(
        await fs.readFile(path.join(root, ".farm", "client-route-table.json"), "utf8"),
      ) as Array<{ pattern: string; docs?: true }>;
      expect(clientRouteTable.map((route) => route.pattern).sort()).toEqual([
        "/",
        "/about",
        "/docs",
        "/docs/[...slug]",
      ]);
      expect(clientRouteTable.filter((route) => route.pattern.startsWith("/docs"))).toEqual([
        expect.objectContaining({ pattern: "/docs", docs: true }),
        expect.objectContaining({ pattern: "/docs/[...slug]", docs: true }),
      ]);

      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        const readBootRoutes = async (pathname: string) => {
          const html = await (await fetch(`${production.origin}${pathname}`)).text();
          const boot = html.match(/window\.__FARM_CLIENT_ROUTES__=([^;]*);/)?.[1];
          return { html, boot: boot ? JSON.parse(boot) : undefined };
        };
        // The server renders the docs runtime's page at these paths, and names its docs route.
        for (const [pathname, title, pattern] of [
          ["/docs", "Docs index", "/docs"],
          ["/docs/guide", "Docs guide", "/docs/[...slug]"],
        ]) {
          const { html, boot } = await readBootRoutes(pathname);
          expect(html).toContain(title);
          expect(html).toContain('id="nd-docs-layout"');
          expect(boot).toEqual({
            path: pathname,
            routes: [expect.objectContaining({ pattern, docs: true })],
          });
        }
        expect((await readBootRoutes("/about")).boot).toEqual({
          path: "/about",
          routes: [expect.objectContaining({ pattern: "/about" })],
        });

        const executablePath = await resolveInstalledChromiumExecutable();
        if (!executablePath) return;
        const browser = await chromium.launch({ headless: true, executablePath });
        try {
          const page = await browser.newPage();
          const routeTableErrors: string[] = [];
          const documentRequests: string[] = [];
          const hydrationErrors = collectHydrationErrors(page);
          page.on("console", (message) => {
            if (/route table|Ambiguous/i.test(message.text())) {
              routeTableErrors.push(message.text());
            }
          });
          page.on("pageerror", (error) => {
            if (/Ambiguous/i.test(error.message)) routeTableErrors.push(error.message);
          });
          page.on("request", (request) => {
            if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
              documentRequests.push(new URL(request.url()).pathname);
            }
          });
          const counter = page.locator("[data-counter]");
          const expectHydrated = async () => {
            await expect
              .poll(() => counter.getAttribute("data-hydrated"), { timeout: 15_000 })
              .toBe("true");
            await counter.click();
            await expect.poll(() => counter.textContent()).toBe("count:1");
          };
          const markDocument = () =>
            page.evaluate(() => {
              (window as typeof window & { __farmDocument?: string }).__farmDocument = "kept";
            });
          const documentMark = () =>
            page.evaluate(
              () => (window as typeof window & { __farmDocument?: string }).__farmDocument,
            );

          try {
            // The docs page hydrates the root layout around the docs runtime's page.
            await page.goto(`${production.origin}/docs`);
            await expect
              .poll(() => page.locator("#nd-page").textContent())
              .toContain("The docs index.");
            await expectHydrated();
            // React keeps the server's HTML: it draws the same tree around the docs page.
            expect(hydrationErrors).toEqual([]);

            // The docs runtime owns its document's links: another page loads as a document.
            await page.locator('[data-nav="about"]').click();
            await page.waitForURL(`${production.origin}/about`);
            await expect.poll(() => page.locator("main").textContent()).toBe("about page");
            await expectHydrated();

            // Between app pages, Farm's client navigates in the same document.
            await markDocument();
            documentRequests.length = 0;
            await page.locator('[data-nav="home"]').click();
            await page.waitForURL(`${production.origin}/`);
            await expect.poll(() => page.locator("main").textContent()).toBe("home page");
            await page.goBack();
            await page.waitForURL(`${production.origin}/about`);
            await expect.poll(() => page.locator("main").textContent()).toBe("about page");
            expect(await documentMark()).toBe("kept");
            expect(documentRequests).toEqual([]);

            // Back to a docs path, which the docs runtime renders as a document.
            await page.goBack();
            await page.waitForURL(`${production.origin}/docs`);
            await expect
              .poll(() => page.locator("#nd-page").textContent())
              .toContain("The docs index.");
            expect(documentRequests).toEqual(["/docs"]);
            await expectHydrated();
            expect(routeTableErrors).toEqual([]);
            expect(hydrationErrors).toEqual([]);
          } catch (error) {
            throw new Error(
              `${String(error)}\nRoute table errors:\n${routeTableErrors.join("\n")}\nHydration errors:\n${hydrationErrors.join("\n")}\nDocument requests: ${documentRequests.join(", ")}\nServer output:\n${production.output()}`,
            );
          }
        } finally {
          await browser.close();
        }
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("hydrates a docs page in a root layout that renders the document, under a base path", async () => {
    const root = await createProductionFixture();

    try {
      const appDir = path.join(root, "src", "app");
      const contentDir = path.join(root, "content", "docs");
      await fs.mkdir(path.join(contentDir, "guide"), { recursive: true });
      await fs.writeFile(
        path.join(appDir, "counter.tsx"),
        `
"use client";

import { useEffect, useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return (
    <button data-counter data-hydrated={hydrated ? "true" : "false"} onClick={() => setCount(count + 1)}>
      count:{count}
    </button>
  );
}
`.trim(),
      );
      await fs.writeFile(
        path.join(appDir, "layout.tsx"),
        `
import { Counter } from "./counter";

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <div data-layout="root">
          <Counter />
          {children}
        </div>
      </body>
    </html>
  );
}
`.trim(),
      );
      // Docs content outside the app's route tree: no app page shares its paths.
      await fs.writeFile(path.join(contentDir, "page.md"), `# Docs index\n\nThe docs index.`);
      await fs.writeFile(
        path.join(contentDir, "guide", "page.md"),
        `# Docs guide\n\nA nested docs page.`,
      );

      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          basePath: "/workspace",
          docs: { entry: "/docs", contentDir: "content/docs", search: false },
          images: { provider: "none" },
          generateBuildId: () => "docs-document-layout-hydration-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        // The layout's body opens #root, as on an app page; the docs runtime keeps its document.
        const html = await (await fetch(`${production.origin}/workspace/docs/guide`)).text();
        expect(html).toContain('<div id="root"><div data-layout="root">');
        expect(html.match(/<html[\s>]/gi)).toHaveLength(1);
        expect(html).toContain(
          '<div id="__farm_page__" data-farm-segment="page" data-farm-client="false"',
        );

        const executablePath = await resolveInstalledChromiumExecutable();
        if (!executablePath) return;
        const browser = await chromium.launch({ headless: true, executablePath });
        try {
          const page = await browser.newPage();
          const hydrationErrors = collectHydrationErrors(page);
          const counter = page.locator("[data-counter]");
          for (const pathname of ["/workspace/docs", "/workspace/docs/guide"]) {
            await page.goto(`${production.origin}${pathname}`);
            await expect
              .poll(() => counter.getAttribute("data-hydrated"), { timeout: 15_000 })
              .toBe("true");
            await counter.click();
            await expect.poll(() => counter.textContent()).toBe("count:1");
            expect(await page.locator("#nd-page").count()).toBe(1);
          }
          expect(hydrationErrors).toEqual([]);
        } finally {
          await browser.close();
        }
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  /**
   * An islands-mode app (`serverComponents: { mode: "islands" }`, unless `experimental` says
   * otherwise) whose root server layout wraps the built-in docs runtime's pages, with links to two
   * app pages and to /docs.
   */
  async function buildIslandsDocsFixture(
    name: string,
    files: Record<string, string>,
    experimental: Record<string, unknown> = { serverComponents: { mode: "islands" } },
  ): Promise<string> {
    const root = await createProductionFixture(name);
    const appDir = path.join(root, "src", "app");
    await fs.mkdir(path.join(appDir, "about"), { recursive: true });
    await fs.mkdir(path.join(appDir, "docs", "guide"), { recursive: true });
    await fs.writeFile(
      path.join(appDir, "page.tsx"),
      `export default function Page() { return <main>home page</main>; }`,
    );
    await fs.writeFile(
      path.join(appDir, "about", "page.tsx"),
      `export default function Page() { return <main>about page</main>; }`,
    );
    await fs.writeFile(path.join(appDir, "docs", "page.md"), `# Docs index\n\nThe docs index.`);
    await fs.writeFile(
      path.join(appDir, "docs", "guide", "page.md"),
      `# Docs guide\n\nA nested docs page.`,
    );
    for (const [file, source] of Object.entries(files)) {
      await fs.writeFile(path.join(appDir, file), source.trim());
    }
    const config = await resolveConfig(
      {
        root,
        srcDir: "src",
        docs: { entry: "/docs", search: false },
        images: { provider: "none" },
        telemetry: false,
        generateBuildId: () => `${name}-test`,
        experimental,
      },
      "production",
    );
    await build(config, { root, preset: "node-server" });
    return root;
  }

  const islandsDocsNav = `
<nav>
  <a href="/" data-nav="home">Home</a>
  <a href="/about" data-nav="about">About</a>
  <a href="/docs" data-nav="docs">Docs</a>
</nav>`;

  /**
   * Opens docs pages and app pages of an islands docs fixture in Chromium. `expectWorks` waits for
   * the layout's client component to hydrate and changes its state; after a client navigation
   * between app pages, `expectKept` checks that state is still there.
   */
  async function expectIslandsDocsLayoutInBrowser(
    production: Awaited<ReturnType<typeof startProductionServer>>,
    options: {
      expectWorks(page: Page): Promise<void>;
      expectKept(page: Page): Promise<void>;
    },
  ): Promise<void> {
    const executablePath = await resolveInstalledChromiumExecutable();
    if (!executablePath) return;
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
      const page = await browser.newPage();
      const hydrationErrors = collectHydrationErrors(page);
      const documentRequests: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
          documentRequests.push(new URL(request.url()).pathname);
        }
      });
      try {
        for (const pathname of ["/docs", "/docs/guide"]) {
          await page.goto(`${production.origin}${pathname}`);
          await options.expectWorks(page);
          expect(await page.locator("#nd-page").count()).toBe(1);
        }
        expect(hydrationErrors).toEqual([]);

        // The docs runtime owns its document's links: an app page loads as a document.
        await page.locator('[data-nav="about"]').click();
        await page.waitForURL(`${production.origin}/about`);
        await expect.poll(() => page.locator("main").textContent()).toBe("about page");
        await options.expectWorks(page);
        // Between app pages, the layout and its state stay in one document.
        documentRequests.length = 0;
        await page.locator('[data-nav="home"]').click();
        await page.waitForURL(`${production.origin}/`);
        await expect.poll(() => page.locator("main").textContent()).toBe("home page");
        await options.expectKept(page);
        expect(documentRequests).toEqual([]);
        expect(hydrationErrors).toEqual([]);
      } catch (error) {
        throw new Error(
          `${String(error)}\nHydration errors:\n${hydrationErrors.join("\n")}\nDocument requests: ${documentRequests.join(", ")}\nServer output:\n${production.output()}`,
        );
      }
    } finally {
      await browser.close();
    }
  }

  it("hydrates a docs page inside an islands server layout's provider tree", async () => {
    const root = await buildIslandsDocsFixture("islands-docs-provider-layout", {
      "theme.tsx": `
"use client";

import { createContext, useContext, useEffect, useState } from "react";

const ThemeContext = createContext(null);

export function ThemeProvider({ children }) {
  const [theme, setTheme] = useState("light");
  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>;
}

export function ThemeToggle() {
  const context = useContext(ThemeContext);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  if (!context) return <button data-theme-toggle data-hydrated="false">no provider</button>;
  return (
    <button
      data-theme-toggle
      data-hydrated={hydrated ? "true" : "false"}
      onClick={() => context.setTheme(context.theme === "light" ? "dark" : "light")}
    >
      theme:{context.theme}
    </button>
  );
}
`,
      // A server layout around a client provider, which hydrates as one server tree.
      "layout.tsx": `
import { ThemeProvider, ThemeToggle } from "./theme";

export default function RootLayout({ children }) {
  return (
    <ThemeProvider>
      <div data-layout="root">
        ${islandsDocsNav}
        <ThemeToggle />
        {children}
      </div>
    </ThemeProvider>
  );
}
`,
    });

    try {
      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        // The docs page renders inside the layout's server tree, which the browser rebuilds.
        const html = await (await fetch(`${production.origin}/docs/guide`)).text();
        expect(html).toContain('data-layout="root"');
        expect(html).toContain('<script type="f/tree"');
        expect(html.indexOf('data-layout="root"')).toBeLessThan(html.indexOf('id="nd-page"'));
        expect(html.match(/<html[\s>]/gi)).toHaveLength(1);

        const toggle = (page: Page) => page.locator("[data-theme-toggle]");
        await expectIslandsDocsLayoutInBrowser(production, {
          // The provider's consumer works.
          async expectWorks(page) {
            await expect
              .poll(() => toggle(page).getAttribute("data-hydrated"), { timeout: 15_000 })
              .toBe("true");
            await expect.poll(() => toggle(page).textContent()).toBe("theme:light");
            await toggle(page).click();
            await expect.poll(() => toggle(page).textContent()).toBe("theme:dark");
          },
          async expectKept(page) {
            expect(await toggle(page).textContent()).toBe("theme:dark");
          },
        });
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("wraps docs pages in an islands server layout with a leaf island, and hydrates it", async () => {
    const root = await buildIslandsDocsFixture("islands-docs-leaf-layout", {
      "counter.tsx": `
"use client";

import { useEffect, useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return (
    <button data-counter data-hydrated={hydrated ? "true" : "false"} onClick={() => setCount(count + 1)}>
      count:{count}
    </button>
  );
}
`,
      // A server layout whose only client component is a leaf island: it does not hydrate whole.
      "layout.tsx": `
import { Counter } from "./counter";

export default function RootLayout({ children }) {
  return (
    <div data-layout="root">
      ${islandsDocsNav}
      <Counter />
      {children}
    </div>
  );
}
`,
    });

    try {
      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        // The layout's chrome wraps the docs runtime's page, which keeps its own document.
        const html = await (await fetch(`${production.origin}/docs/guide`)).text();
        expect(html).toContain('<div data-layout="root">');
        expect(html).toContain("data-counter");
        expect(html.indexOf('data-layout="root"')).toBeLessThan(html.indexOf('id="nd-page"'));
        expect(html.match(/<html[\s>]/gi)).toHaveLength(1);

        const counter = (page: Page) => page.locator("[data-counter]");
        await expectIslandsDocsLayoutInBrowser(production, {
          // The island renders and hydrates.
          async expectWorks(page) {
            await expect
              .poll(() => counter(page).getAttribute("data-hydrated"), { timeout: 15_000 })
              .toBe("true");
            await counter(page).click();
            await expect.poll(() => counter(page).textContent()).toBe("count:1");
          },
          async expectKept(page) {
            expect(await counter(page).textContent()).toBe("count:1");
          },
        });
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  const docsLeafIslandCounter = `
"use client";

import { useEffect, useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return (
    <button data-counter data-hydrated={hydrated ? "true" : "false"} onClick={() => setCount(count + 1)}>
      count:{count}
    </button>
  );
}
`;

  /** The #root markup before the page's own content: the layouts and the page boundary. */
  function rootMarkupAroundPage(html: string): string {
    const start = html.indexOf('<div id="root">');
    const pageStart = html.indexOf('<div id="__farm_page__"', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(pageStart).toBeGreaterThan(start);
    return html.slice(start, html.indexOf(">", pageStart) + 1);
  }

  /**
   * Outside islands mode, a layout's leaf client components are islands of their own when
   * `isolatedClientHydration` plans them so, or when the layout is async (it never hydrates whole).
   * The layout wraps docs pages there too, in the markup an app page has.
   */
  it.each([
    {
      name: "isolated-hydration-docs-leaf-layout",
      layout: "export default function RootLayout",
      experimental: { isolatedClientHydration: "enabled" },
    },
    {
      name: "async-docs-leaf-layout",
      layout: "export default async function RootLayout",
      experimental: {},
    },
  ])(
    "wraps docs pages in a leaf-island layout without server components ($name)",
    async ({ name, layout, experimental }) => {
      const root = await buildIslandsDocsFixture(
        name,
        {
          "counter.tsx": docsLeafIslandCounter,
          // A server layout whose only client component is a leaf island: it does not hydrate whole.
          "layout.tsx": `
import { Counter } from "./counter";

${layout}({ children }) {
  return (
    <div data-layout="root">
      ${islandsDocsNav}
      <Counter />
      {children}
    </div>
  );
}
`,
        },
        experimental,
      );

      try {
        const production = await startProductionServer(
          path.join(root, ".farm", ".output", "server"),
        );
        try {
          // The docs page has the layout, its island, and the page boundary an app page has.
          const docsHtml = await (await fetch(`${production.origin}/docs/guide`)).text();
          const appHtml = await (await fetch(`${production.origin}/about`)).text();
          expect(docsHtml).toContain("<f-island ");
          expect(docsHtml.match(/<html[\s>]/gi)).toHaveLength(1);
          expect(rootMarkupAroundPage(docsHtml)).toBe(rootMarkupAroundPage(appHtml));

          const counter = (page: Page) => page.locator("[data-counter]");
          await expectIslandsDocsLayoutInBrowser(production, {
            // The island renders and hydrates.
            async expectWorks(page) {
              await expect
                .poll(() => counter(page).getAttribute("data-hydrated"), { timeout: 15_000 })
                .toBe("true");
              await counter(page).click();
              await expect.poll(() => counter(page).textContent()).toBe("count:1");
            },
            async expectKept(page) {
              expect(await counter(page).textContent()).toBe("count:1");
            },
          });
        } finally {
          await production.stop();
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("serves docs pages under a hydrating layout when a page has isolated islands", async () => {
    // A page island loads the isolated graph runtime, which has no server-tree layout renderer:
    // the docs wrapper referenced one anyway and answered 500.
    const root = await buildIslandsDocsFixture(
      "isolated-hydration-docs-hydrating-layout",
      {
        "counter.tsx": docsLeafIslandCounter,
        "layout.tsx": `
"use client";

import { Counter } from "./counter";

export default function RootLayout({ children }) {
  return (
    <div data-layout="root">
      ${islandsDocsNav}
      <Counter />
      {children}
    </div>
  );
}
`,
        "about/page.tsx": `
import { Counter } from "../counter";

export default function Page() {
  return <main>about page<Counter /></main>;
}
`,
      },
      { isolatedClientHydration: "enabled" },
    );

    try {
      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        const response = await fetch(`${production.origin}/docs/guide`);
        expect(response.status).toBe(200);
        expect(await response.text()).toContain(
          '<div id="__farm_page__" data-farm-segment="page" data-farm-client="false" data-farm-layout-client="true"',
        );

        const executablePath = await resolveInstalledChromiumExecutable();
        if (!executablePath) return;
        const browser = await chromium.launch({ headless: true, executablePath });
        try {
          const page = await browser.newPage();
          const hydrationErrors = collectHydrationErrors(page);
          const counter = page.locator('[data-layout="root"] > [data-counter]');
          await page.goto(`${production.origin}/docs/guide`);
          await expect
            .poll(() => counter.getAttribute("data-hydrated"), { timeout: 15_000 })
            .toBe("true");
          await counter.click();
          await expect.poll(() => counter.textContent()).toBe("count:1");
          expect(hydrationErrors).toEqual([]);
        } finally {
          await browser.close();
        }
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
