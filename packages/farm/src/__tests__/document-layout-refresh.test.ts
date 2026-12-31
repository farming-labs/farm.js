// @vitest-environment node

import { expect, it } from "vitest";
import { startBrowserApp } from "./browser-app";

/**
 * A root layout that renders `<html>` kept its first output after `router.refresh()` and after a
 * server action: it has no element of its own to replace. A widget and a portal are in its DOM too.
 */
const FILES = {
  "src/ui.tsx": `"use client";
import { useRouter } from "@farm.js/core/navigation";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
export function Refresh() {
  const router = useRouter();
  const [target, setTarget] = useState(null);
  useEffect(() => setTarget(document.getElementById("portal")), []);
  return (
    <>
      <button id="refresh" onClick={() => router.refresh()}>refresh</button>
      {target && createPortal(<b>portal</b>, target)}
    </>
  );
}
export function Cart({ count }) {
  const [clicks, setClicks] = useState(0);
  return <button id="cart" onClick={() => setClicks(clicks + 1)}>{count + "/" + clicks}</button>;
}`,
  "src/app/layout.tsx": `import { Suspense } from "react";
LAYOUT_IMPORT
let renders = 0;
async function Late({ count }) {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return <em>late {count}</em>;
}
export default function RootLayout({ children }) {
  const count = ++renders;
  return (
    <html lang="en">
      <body>
        <header id="header" className={"bar " + (count % 2 ? "odd" : "even")} data-count={count}>
          Items: <b id="count">{count}</b>
          <input id="search" />
        </header>
        {count % 2 ? <aside>Offer</aside> : null}
        <ul>{Array.from({ length: count % 3 }, (_, item) => <li key={item}>{item}</li>)}</ul>
        <Suspense fallback={<i>loading</i>}><Late count={count} /></Suspense>
        LAYOUT_ISLAND
        <div id="portal" />
        <div id="widget" />
        <span id="year" />
        <script dangerouslySetInnerHTML={{ __html: 'document.getElementById("year").textContent = "2026"' }} />
        <main>{children}</main>
        <footer>{count} items</footer>
      </body>
    </html>
  );
}`,
  "src/app/page.tsx": `import { Refresh } from "../ui";
export const dynamic = "force-dynamic";
export default function Page() { return <p>page <Refresh /><a href="/next">next</a></p>; }`,
  "src/app/next/page.tsx": `import { Refresh } from "../../ui";
export const dynamic = "force-dynamic";
export default function Page() { return <p>next <Refresh /></p>; }`,
};

it.each([
  ["development", false],
  ["development", true],
  ["production", false],
  ["production", true],
] as const)(
  "updates what the server changed in a root layout that renders <html>, in %s (islands: %s)",
  async (mode, islands) => {
    const layout = FILES["src/app/layout.tsx"]
      .replace("LAYOUT_IMPORT", islands ? 'import { Cart } from "../ui";' : "")
      .replace("LAYOUT_ISLAND", islands ? "<Cart count={count} />" : "");
    const app = await startBrowserApp(
      { ...FILES, "src/app/layout.tsx": layout },
      mode,
      islands || undefined,
    );
    if (!app) return;
    const { tab, origin, documents } = app;
    const read = () =>
      tab.evaluate(() => {
        const text = (selector: string) => document.querySelector(selector)?.textContent ?? null;
        const header = document.querySelector<HTMLElement>("#header")!;
        return {
          count: Number(text("#count")),
          header: [Array.from(header.classList).sort().join(" "), Number(header.dataset.count)],
          offer: text("aside"),
          items: document.querySelectorAll("li").length,
          late: text("em"),
          cart: text("#cart"),
          footer: text("footer"),
          // What the browser added.
          typed: document.querySelector("input")!.value,
          focused: document.activeElement?.id,
          widget: text("#widget"),
          portal: text("#portal"),
          year: text("#year"),
        };
      });
    const layoutWith = (count: number) => ({
      count,
      header: [`bar ${count % 2 ? "odd" : "even"} scrolled`, count],
      offer: count % 2 ? "Offer" : null,
      items: count % 3,
      late: `late ${count}`,
      cart: islands ? `${count}/1` : null,
      footer: `${count} items`,
      typed: "shoes",
      focused: "search",
      widget: "chat",
      portal: "portal",
      year: "2026",
    });
    const refresh = async () => {
      const { count } = await read();
      await tab.evaluate(() => document.getElementById("refresh")!.click());
      const settled = async () => {
        const next = await read();
        return next.count > count && next.portal ? next : null;
      };
      await expect.poll(settled, { timeout: 15_000 }).toBeTruthy();
      return (await settled())!;
    };

    await tab.goto(origin, { waitUntil: "networkidle" });
    await expect.poll(async () => (await read()).portal, { timeout: 15_000 }).toBe("portal");
    if (islands) await tab.locator("#cart").click();
    await tab.locator("#search").fill("shoes");
    await tab.evaluate(() => {
      document.getElementById("widget")!.innerHTML = "<div>chat</div>";
      document.getElementById("header")!.classList.add("scrolled");
    });
    if (islands) await expect.poll(async () => (await read()).cart).toMatch(/\/1$/);
    for (let time = 0; time < 4; time++) {
      const layoutNow = await refresh();
      expect(layoutNow).toEqual(layoutWith(layoutNow.count));
    }
    // A link keeps the layout, and a refresh of the next page updates it.
    const before = await read();
    await tab.locator('a[href="/next"]').click();
    await expect.poll(() => tab.locator("main p").innerText()).toContain("next");
    expect((await read()).count).toBe(before.count);
    await tab.locator("#search").focus();
    const layoutNow = await refresh();
    expect(layoutNow).toEqual(layoutWith(layoutNow.count));
    expect(documents).toHaveLength(1);
  },
  300_000,
);

it.each(["development", "production"] as const)(
  "keeps one copy of the late content of a root layout that renders <html> after links, in %s",
  async (mode) => {
    const app = await startBrowserApp(
      {
        ...FILES,
        "src/app/layout.tsx": `import { Suspense } from "react";
let renders = 0;
async function Late() {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return <em>late {++renders}</em>;
}
export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <Suspense fallback={<i>loading</i>}><Late /></Suspense>
        <a href="/">home</a>
        <main>{children}</main>
      </body>
    </html>
  );
}`,
      },
      mode,
    );
    if (!app) return;
    const { tab, origin, documents } = app;
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    await tab.goto(origin, { waitUntil: "networkidle" });
    const late = await tab.locator("em").allTextContents();
    expect(late).toHaveLength(1);
    for (const [href, text] of [
      ["/next", "next"],
      ["/", "page"],
    ]) {
      await tab.locator(`a[href="${href}"]`).first().click();
      await expect.poll(() => tab.locator("main p").innerText()).toContain(`${text} refresh`);
      expect(await tab.locator("em").allTextContents()).toEqual(late);
    }
    expect(errors).toEqual([]);
    expect(documents).toHaveLength(1);
  },
  300_000,
);
