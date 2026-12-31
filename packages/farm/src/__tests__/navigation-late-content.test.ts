// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/**
 * Suspense content that resolves late is streamed after the page. React numbers it from the start in
 * every response and finds its place by that number, up to 300 ms after it arrives. A link opened in
 * that time, or while a layout still waited, left content out or put it in another one's place.
 */
const page = (title: string, content = "") => `import { Suspense } from "react";
import { Late } from "../../components/late";
export const dynamic = "force-dynamic";
export default function Page() { return <main><h1>${title}</h1>${content}</main>; }`;
const nested = (source: string) => source.replace("../../", "../../../");
const late = (text: string, ms: number) =>
  `<Suspense fallback={<i>${text} waits</i>}><Late ms={${ms}}><b>${text}</b></Late></Suspense>`;
const links = [
  "/start",
  "/one",
  "/two",
  "/slow",
  "/slower",
  "/lay/first",
  "/lay/late",
  "/held/x",
  "/held/y",
];

const FILES = {
  "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body>
    <nav>{${JSON.stringify(links)}.map((path) => <a key={path} href={path}>{path}</a>)}</nav>
    {children}
  </body></html>;
}`,
  "src/components/late.tsx": `export async function Late({ ms, children }) {
  await new Promise((resolve) => setTimeout(resolve, ms));
  return children;
}`,
  "src/components/count.tsx": `"use client";
import { useState } from "react";
export const island = "load";
export function Count() {
  const [count, setCount] = useState(0);
  return <button id="count" onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  "src/app/start/page.tsx": page("start"),
  "src/app/one/page.tsx": page("one", late("one content", 120)),
  "src/app/two/page.tsx": page("two", late("two content", 120)),
  "src/app/slow/page.tsx": page("slow", late("slow content", 700)),
  "src/app/slower/page.tsx": page("slower", late("slower content", 1500)),
  // The first response waits for the layout's content, and the next one has it at once.
  "src/app/lay/layout.tsx": `import { Suspense } from "react";
import { Late } from "../../components/late";
let visits = 0;
export default function Layout({ children }) {
  return <section><Suspense fallback={<i>side waits</i>}>
    <Late ms={visits++ % 2 === 0 ? 1500 : 0}><b>side content</b></Late>
  </Suspense>{children}</section>;
}`,
  "src/app/lay/first/page.tsx": nested(page("first")),
  "src/app/lay/late/page.tsx": nested(page("late", late("late content", 400))),
  // React holds the second part back after the first.
  "src/app/held/layout.tsx": `import { Suspense } from "react";
import { Count } from "../../components/count";
import { Late } from "../../components/late";
export default function Layout({ children }) {
  return <section>
    ${late("side one", 60)}
    <Suspense fallback={<i>side two waits</i>}><Late ms={120}><b>side two</b><Count /></Late></Suspense>
    {children}
  </section>;
}`,
  "src/app/held/x/page.tsx": nested(page("x")),
  "src/app/held/y/page.tsx": nested(page("y")),
};

describe.each([
  ["farm dev", "development", undefined],
  ["farm dev, islands mode", "development", true],
  ["a production build", "production", undefined],
  ["a production build, islands mode", "production", true],
] as const)("late content and navigations (%s)", (_, mode, serverComponents) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  beforeAll(async () => {
    app = await startBrowserApp(FILES, mode, serverComponents);
  }, 120_000);

  const click = (path: string) =>
    app!.tab.locator(`a[href="${path}"]`).evaluate((link) => (link as HTMLElement).click());
  const shows = (title: string) =>
    app!.tab.waitForFunction((text) => document.querySelector("h1")?.textContent === text, title);
  /** Waits until late content is in the page, shown or held back by React. */
  const arrives = (text: string) =>
    app!.tab.waitForFunction(
      (part) =>
        Array.from(document.querySelectorAll("b")).some((node) => node.textContent === part),
      text,
      { polling: 5 },
    );
  const expectContent = async (...parts: string[]) => {
    await expect
      .poll(() => app!.tab.locator("h1:visible, b:visible, i:visible").allTextContents(), {
        timeout: 10_000,
      })
      .toEqual(parts);
    expect(await app!.tab.locator('[id^="S:"]').count()).toBe(0);
  };

  it("shows the content of the page a reader comes back to at once", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    await click("/one");
    await arrives("one content");
    await click("/two");
    await arrives("two content");
    await click("/one");
    await expectContent("one", "one content");
  });

  it("shows no content of a page left while it was loading", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/slow`, { waitUntil: "commit" });
    await shows("slow");
    await click("/slower");
    await shows("slower");
    await expectContent("slower", "slower content");
  });

  it("fills the place of a layout that stays, and the page's own", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    await click("/lay/first");
    await shows("first");
    await click("/lay/late");
    await expectContent("side content", "late", "late content");
  });

  it.runIf(serverComponents)("hydrates late content of a layout that stays", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    await click("/held/x");
    await arrives("side two");
    await click("/held/y");
    await expectContent("side one", "side two", "y");
    await expect
      .poll(
        async () => {
          await tab.locator("#count").click();
          return Number(await tab.locator("#count").textContent());
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
  });
});
