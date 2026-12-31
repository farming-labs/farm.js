// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/**
 * `island-jsx-props.test.tsx` in a browser: JSX that an async page, or a component of an MDX page,
 * passes to a client component.
 */
const FILES: Record<string, string> = {
  "src/app/layout.tsx": `import { Link } from "@farm.js/core/client";
export default function RootLayout({ children }) {
  return <html lang="en"><body><Link href="/tabs">tabs</Link>{children}</body></html>;
}`,
  "src/components/client.tsx": `"use client";
import { createContext, useContext, useState } from "react";
const TabsContext = createContext("none");
export function Tabs({ icon, children }) {
  const [open, setOpen] = useState(false);
  return (
    <TabsContext.Provider value="tabs">
      <button id="tabs" onClick={() => setOpen(!open)}>{open ? "open" : "closed"}</button>
      {icon}
      {open ? <section>{children}</section> : null}
    </TabsContext.Provider>
  );
}
export function Counter() {
  const [count, setCount] = useState(0);
  return <button id="counter" onClick={() => setCount(count + 1)}>{useContext(TabsContext)} {count}</button>;
}`,
  "src/app/page.tsx": `import { Counter } from "../components/client";
export const dynamic = "force-dynamic";
export default async function Page() { return <main><h1>start</h1><Counter /></main>; }`,
  "src/mdx.tsx": `import { Counter, Tabs } from "./components/client";
export const components = {
  Guide: ({ children }) => <Tabs icon={<i>icon</i>}>{children}<Counter /></Tabs>,
};`,
  "src/app/guide/page.mdx": "# Guide\n\n<Guide>server*late*</Guide>\n",
  ...Object.fromEntries(
    ["tabs/page", "not-found"].map((file) => [
      `src/app/${file}.tsx`,
      `import { Suspense } from "react";
import { Counter, Tabs } from "${file === "not-found" ? ".." : "../.."}/components/client";
export const dynamic = "force-dynamic";
async function Late() {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return <em>late</em>;
}
export default async function Page() {
  return (
    <main>
      <h1>${file}</h1>
      <Tabs icon={<i>icon</i>}><p>server</p><Late /><Counter /></Tabs>
      <Suspense fallback="loading"><Late /></Suspense>
    </main>
  );
}`,
    ]),
  ),
};

describe.each([
  ["farm dev", "development"],
  ["a production build", "production"],
] as const)("JSX that an async page passes to a client component (%s)", (_, mode) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  beforeAll(async () => {
    app = await startBrowserApp(FILES, mode, undefined, { mdx: { components: "./src/mdx.tsx" } });
  }, 120_000);

  async function expectTabs() {
    const { tab } = app!;
    await expect
      .poll(
        async () => {
          if ((await tab.textContent("#tabs")) !== "open") await tab.click("#tabs");
          return tab.textContent("#tabs");
        },
        { timeout: 10_000 },
      )
      .toBe("open");
    expect(await tab.textContent("i")).toBe("icon");
    expect(await tab.textContent("section")).toBe("serverlatetabs 0");
    await tab.click("#counter");
    expect(await tab.textContent("#counter")).toBe("tabs 1");
  }

  it.each(["tabs", "missing", "guide"])("hydrates the component (/%s)", async (path) => {
    if (!app) return;
    const { tab, origin } = app;
    const errors: string[] = [];
    const log = (error: Error) => errors.push(error.message);
    tab.on("pageerror", log);
    await tab.goto(`${origin}/${path}`, { waitUntil: "networkidle" });
    await expectTabs();
    tab.off("pageerror", log);
    expect(errors).toEqual([]);
  });

  it("hydrates it when a link opens the page", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/`, { waitUntil: "networkidle" });
    await tab.click('a[href="/tabs"]');
    await tab.waitForSelector("#tabs");
    await expectTabs();
  });

  it.runIf(mode === "production")("loads the code for it only where a page needs it", async () => {
    if (!app) return;
    const { tab, origin } = app;
    const load = async (path: string) => {
      // A page of its own: another test's page has the files in its cache.
      const page = await tab.context().browser()!.newPage();
      const loaded: string[] = [];
      page.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (pathname.endsWith(".js")) loaded.push(pathname);
      });
      const response = await page.goto(`${origin}${path}`, { waitUntil: "networkidle" });
      const html = await response!.text();
      await page.close();
      return { loaded, html };
    };
    const start = await load("/");
    const tabs = await load("/tabs");
    const extra = tabs.loaded.filter((file) => !start.loaded.includes(file));
    expect(extra).toHaveLength(1);
    // The HTML names it, so the browser fetches it with the others.
    expect(tabs.html).toContain(`<link rel="modulepreload" href="${extra[0]}"`);
  });
});
