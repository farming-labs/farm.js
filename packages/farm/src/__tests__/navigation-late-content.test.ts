// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/**
 * Suspense content that resolves late is streamed after the page. React numbers it from the start in
 * every response and finds its place by that number, up to 300 ms after it arrives. A link opened in
 * that time, or while a layout still waited, left content out or put it in another one's place.
 * Content that came with the page moved into it only after the swap had looked for its islands.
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
  "/stay/v",
  "/stay/w",
  "/parts",
  "/rows",
  "/section#part",
  "/box",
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
  "src/components/where.tsx": `"use client";
import { useRouter } from "@farm.js/core/client";
export function Where() { return <em>{useRouter().pathname}</em>; }`,
  "src/app/start/page.tsx": page("start"),
  "src/app/one/page.tsx": page("one", late("one content", 120)),
  "src/app/two/page.tsx": page("two", late("two content", 120)),
  "src/app/slow/page.tsx": page("slow", late("slow content", 700)),
  "src/app/slower/page.tsx": page("slower", late("slower content", 1500)),
  "src/components/part.tsx": `import { Count } from "./count";
import { Late } from "./late";
export async function Part() { return <Late ms={120}><b>part</b><Count /></Late>; }`,
  "src/app/parts/page.tsx": `import { Suspense } from "react";
import { Part } from "../../components/part";
export const dynamic = "force-dynamic";
export default async function Page() {
  return <main><h1>parts</h1><Suspense fallback={<i>part waits</i>}><Part /></Suspense></main>;
}`,
  "src/app/rows/page.tsx": page(
    "rows",
    `<table><tbody><Suspense fallback={<tr><td><i>rows wait</i></td></tr>}>
      <Late ms={120}><tr><td><b>row</b></td></tr></Late>
    </Suspense></tbody></table>`,
  ),
  "src/app/section/page.tsx": page(
    "section",
    `<div style={{ height: 3000 }} />${late("section content", 500).replace("<b>", '<b id="part">')}<div style={{ height: 3000 }} />`,
  ),
  "src/components/box.tsx": `"use client";
import { useState } from "react";
export function Box({ children }) {
  const [count, setCount] = useState(0);
  return <div><button id="box" onClick={() => setCount(count + 1)}>{count}</button>{children}</div>;
}`,
  "src/app/box/page.tsx": page("box", `<Box>${late("box content", 500)}</Box>`)
    .replace("export default", "export default async")
    .replace("export const", 'import { Box } from "../../components/box";\nexport const'),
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
export default async function Layout({ children }) {
  return <section>
    ${late("side one", 60)}
    <Suspense fallback={<i>side two waits</i>}><Late ms={120}><b>side two</b><Count /></Late></Suspense>
    {children}
  </section>;
}`,
  "src/app/held/x/page.tsx": nested(page("x")),
  "src/app/held/y/page.tsx": nested(page("y")),
  "src/app/stay/layout.tsx": `import { Suspense } from "react";
import { Late } from "../../components/late";
import { Where } from "../../components/where";
export default async function Layout({ children }) {
  return <section>
    <Suspense fallback={<i>place waits</i>}><Late ms={700}><b>place</b><Where /></Late></Suspense>
    {children}
  </section>;
}`,
  "src/app/stay/v/page.tsx": nested(page("v")),
  "src/app/stay/w/page.tsx": nested(page("w")),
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
    // React removes the hidden elements as it shows their content.
    await expect.poll(() => app!.tab.locator('[id^="S:"]').count(), { timeout: 10_000 }).toBe(0);
  };

  /** Clicks until the button counts: its handler comes with hydration. */
  const expectCount = async () => {
    const button = app!.tab.locator("#count");
    await expect
      .poll(async () => (await button.click(), Number(await button.textContent())), {
        timeout: 10_000,
      })
      .toBeGreaterThan(0);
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

  // Only production clients have the router in the page.
  const ways = mode === "production" ? ["opened", "prefetched"] : ["opened"];
  it.each(ways)("hydrates late content of a page that is %s", async (how) => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    if (how === "prefetched") {
      // A page without client components loads the router with the first link someone reaches.
      await tab.hover('a[href="/parts"]');
      await tab.waitForFunction(() => "__FARM_SPA_ROUTER__" in window);
      await tab.evaluate(() => (window as any).__FARM_SPA_ROUTER__.prefetch("/parts"));
      await tab.waitForLoadState("networkidle");
    }
    await click("/parts");
    await expectContent("parts", "part");
    await expectCount();
  });

  it("scrolls to a section that arrives after the page", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    await click("/section#part");
    await expectContent("section", "section content");
    await expect
      .poll(() =>
        tab.locator("#part").evaluate((part) => Math.abs(part.getBoundingClientRect().top)),
      )
      .toBeLessThan(1);
  });

  it("keeps a click on a component that waits for its content", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    await click("/box");
    await tab.locator("#box").click();
    await expectContent("box", "box content");
    await expect.poll(() => tab.locator("#box").innerText(), { timeout: 10_000 }).toBe("1");
  });

  it("shows late rows of a table", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    await click("/rows");
    await expectContent("rows", "row");
  });

  it("hydrates late content of a layout that stays", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    await click("/held/x");
    await arrives("side two");
    await click("/held/y");
    await expectContent("side one", "side two", "y");
    await expectCount();
  });

  it("hydrates a component that the server rendered for the page before", async () => {
    if (!app) return;
    const { tab, origin } = app;
    const errors: string[] = [];
    const onError = (error: Error) => errors.push(error.message);
    tab.on("pageerror", onError);
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    await click("/stay/v");
    await shows("v");
    await click("/stay/w");
    await expectContent("place", "w");
    await expect.poll(() => tab.locator("em").innerText(), { timeout: 10_000 }).toBe("/stay/w");
    tab.off("pageerror", onError);
    expect(errors).toEqual([]);
  });
});
