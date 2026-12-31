// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/**
 * A page that a link opens shows before its code has loaded, and people scroll while the next page
 * loads. The router scrolled only once that code had run, so the page showed where the last one was
 * scrolled, and it moved a reader who had scrolled by then. The site scrolls smoothly, which is for
 * moves within a page: a page that opens is in its place at once.
 */
const controls = `import { Controls } from "../../components/controls";
export const dynamic = "force-dynamic";
`;
const FILES = {
  "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en" style={{ scrollBehavior: "smooth" }}><body>{children}</body></html>;
}`,
  "src/components/controls.tsx": `"use client";
import { useRouter } from "@farm.js/core/navigation";
export const island = "load";
export function Controls() {
  const router = useRouter();
  return (
    <nav style={{ position: "fixed", top: 0 }}>
      <button id="open" onClick={() => router.push("/slow")}>open</button>
      <button id="section" onClick={() => router.push("/slow#section")}>section</button>
      <button id="next" onClick={() => router.push("/next")}>next</button>
      <button id="replace" onClick={() => router.replace("/next", { scroll: false })}>replace</button>
    </nav>
  );
}`,
  "src/app/first/page.tsx": `${controls}export default function Page() {
  return <main style={{ height: 4000 }}><h1>first</h1><Controls /></main>;
}`,
  "src/app/next/page.tsx": `${controls}export default function Page() {
  return <main style={{ height: 4000 }}><h1>next</h1></main>;
}`,
  "src/app/slow/page.tsx": `"use client";
import { useState } from "react";
export const island = "load";
export default function Page() {
  const [count, setCount] = useState(0);
  return (
    <main data-code="slow-module" style={{ height: 4000 }}>
      <h1>slow</h1>
      <button id="count" style={{ position: "fixed", top: 0 }} onClick={() => setCount(count + 1)}>{count}</button>
      <h2 id="section" style={{ position: "absolute", top: 1500, margin: 0 }}>Section</h2>
    </main>
  );
}`,
};

describe.each([
  ["farm dev", "development", undefined],
  ["farm dev, islands mode", "development", true],
  ["a production build", "production", undefined],
  ["a production build, islands mode", "production", true],
] as const)("scrolling while a page loads (%s)", (_, mode, serverComponents) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  beforeAll(async () => {
    app = await startBrowserApp(FILES, mode, serverComponents);
  }, 120_000);

  /** Opens the first page, scrolled to 900. Holds back the slow page's code, or the next page. */
  async function open(held: "code" | "page") {
    const { tab, origin, documents } = app!;
    await tab.unrouteAll({ behavior: "ignoreErrors" });
    tab.setDefaultTimeout(8_000);
    await tab.goto(`${origin}/first`, { waitUntil: "networkidle" });
    let release = () => {};
    let requested = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const loading = new Promise<void>((resolve) => (requested = resolve));
    await tab.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (route.request().resourceType() === "script") {
        if (held === "code") {
          const response = await route.fetch().catch(() => null);
          if (response && (await response.text()).includes("slow-module")) await released;
        }
      } else if (held === "page" && (url.searchParams.get("path") ?? url.pathname) === "/next") {
        requested();
        await released;
      }
      await route.fallback();
    });
    await scroll(900);
    documents.length = 0;
    return { tab, documents, release, loading };
  }
  const scrollY = () => app!.tab.evaluate(() => Math.round(window.scrollY));
  const scroll = (top: number) =>
    app!.tab.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), top);
  const shows = (title: string) => app!.tab.waitForSelector(`h1:text-is("${title}")`);

  it.each([
    ["the top", "#open", 0],
    ["a section", "#section", 1500],
  ])("shows a page at %s before its code has loaded", async (_, link, top) => {
    if (!app) return;
    const { tab, documents, release } = await open("code");
    await tab.locator(link).click();
    await shows("slow");
    expect(await scrollY()).toBe(top);

    // The reader goes on, and stays there when the page's code runs.
    await scroll(400);
    release();
    await expect
      .poll(
        async () => {
          await tab.locator("#count").click({ timeout: 1_000 });
          return Number(await tab.locator("#count").innerText());
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
    expect(await scrollY()).toBe(400);
    expect(documents).toEqual([]);
  });

  it("leaves the reader's place when it replaces the page without scrolling", async () => {
    if (!app) return;
    const { tab, documents, release, loading } = await open("page");
    await tab.locator("#replace").click();
    await loading;
    await scroll(300);
    release();
    await shows("next");
    await tab.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(await scrollY()).toBe(300);
    expect(documents).toEqual([]);
  });

  it("leaves the page on screen where it is while Back loads", async () => {
    if (!app) return;
    const { tab, documents, release, loading } = await open("page");
    release();
    await tab.locator("#next").click();
    await loading;
    await shows("next");
    await scroll(1200);
    // Chromium's own move for the entry then takes one frame.
    await tab.evaluate(() => (document.documentElement.style.scrollBehavior = "auto"));
    let show = () => {};
    const held = new Promise<void>((resolve) => (show = resolve));
    await tab.route(/first/, async (route) => {
      await held;
      await route.fallback();
    });
    // The first page was left at 900.
    await tab.evaluate(() => history.back());
    await tab.waitForURL("**/first");
    await tab.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    expect(await tab.locator("h1").innerText()).toBe("next");
    expect(await scrollY()).toBe(1200);
    show();
    await shows("first");
    expect(await scrollY()).toBe(900);
    expect(documents).toEqual([]);
  });

  it("goes back to where the reader left the page", async () => {
    if (!app) return;
    const { tab, documents, release, loading } = await open("page");
    await tab.locator("#next").click();
    await loading;
    await scroll(300);
    release();
    await shows("next");
    expect(await scrollY()).toBe(0);
    // Chromium scrolls for the entry too, as smoothly as the CSS says. Only the router counts here.
    await tab.evaluate(() => (document.documentElement.style.scrollBehavior = "auto"));
    await tab.goBack();
    await shows("first");
    expect(await scrollY()).toBe(300);
    expect(documents).toEqual([]);
  });
});
