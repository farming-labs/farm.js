// @vitest-environment node

import type { Route } from "@playwright/test";
import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/**
 * A page shows as soon as its HTML arrives. Its code and its late content follow. A click in that
 * time that did not replace the page stopped both for good: the page's own link again (a double
 * click), a link to another page and back, or a modal over it.
 */
const page = (name: string) => `export const dynamic = "force-dynamic";
export default function Page() { return <main><h1>${name}</h1></main>; }`;
const counter = (name: string, island: string) => `"use client";
import { useState } from "react";
export const island = "${island}";
export default function Page() {
  const [count, setCount] = useState(0);
  return <main><h1>${name}</h1><button id="count" data-code="slow-module" onClick={() => setCount(count + 1)}>{count}</button></main>;
}`;

const FILES = {
  "src/app/layout.tsx": `export default function RootLayout({ children, modal }) {
  const paths = ["/a", "/b", "/islands", "/client", "/waits", "/late", "/photo", "/shop/x", "/shop/z"];
  return (
    <html lang="en">
      <body>
        <nav>{paths.map((path) => <a key={path} href={path}>{path}</a>)}</nav>
        <aside id="modal">{modal}</aside>
        {children}
      </body>
    </html>
  );
}`,
  "src/components/like.tsx": `"use client";
import { useState } from "react";
export const island = "load";
export function Like() {
  const [count, setCount] = useState(0);
  return <button id="count" data-code="slow-module" onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  "src/app/a/page.tsx": page("a"),
  "src/app/b/page.tsx": page("b"),
  "src/app/islands/page.tsx": `import { Like } from "../../components/like";
export const dynamic = "force-dynamic";
export default function Page() { return <main><h1>islands</h1><Like /></main>; }`,
  "src/app/client/page.tsx": counter("client", "load"),
  "src/app/waits/page.tsx": counter("waits", "interaction"),
  "src/app/late/page.tsx": `import { Suspense } from "react";
export const dynamic = "force-dynamic";
async function Late() {
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  return <p id="late">late content</p>;
}
export default function Page() {
  return <main><h1>late</h1><Suspense fallback={<p id="late">loading</p>}><Late /></Suspense></main>;
}`,
  "src/app/photo/page.tsx": page("photo"),
  "src/app/@modal/default.tsx": "export default function None() { return null; }",
  "src/app/@modal/(.)photo/page.tsx": `"use client";
export default function Photo() { return <p>the photo</p>; }`,
  "src/app/shop/layout.tsx": `import { Like } from "../../components/like";
export default function ShopLayout({ children }) { return <section><Like />{children}</section>; }`,
  "src/app/shop/x/page.tsx": page("x"),
  "src/app/shop/z/page.tsx": page("z"),
};

describe.each([
  ["farm dev", "development", undefined],
  ["farm dev, islands mode", "development", true],
  ["a production build", "production", undefined],
  ["a production build, islands mode", "production", true],
] as const)("a page on screen keeps loading (%s)", (_, mode, serverComponents) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  beforeAll(async () => {
    app = await startBrowserApp(FILES, mode, serverComponents);
  }, 120_000);

  async function open(pathname: string) {
    const { tab, origin, documents } = app!;
    await tab.unrouteAll({ behavior: "ignoreErrors" });
    // The pointer over a button starts a page that waits for an interaction.
    await tab.mouse.move(0, 0);
    await tab.goto(origin + pathname, { waitUntil: "networkidle" });
    documents.length = 0;
    const text = (selector: string, value: string) =>
      expect
        .poll(() => tab.locator(selector).first().innerText({ timeout: 1_000 }), {
          message: `${selector} on ${tab.url()}`,
          timeout: 10_000,
        })
        .toBe(value);
    const hold = async (holds: (route: Route) => Promise<boolean> | boolean) => {
      let release = () => {};
      let requested = () => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      const request = new Promise<void>((resolve) => (requested = resolve));
      await tab.route("**/*", async (route) => {
        if (!(await holds(route))) return route.fallback();
        requested();
        await released;
        await route.fallback();
      });
      return { release, requested: request };
    };
    return {
      tab,
      text,
      click: (link: string) => tab.locator(`a[href="${link}"]`).click(),
      /** Holds the modules with a button back. */
      holdCode: () =>
        hold(async (route) => {
          if (route.request().resourceType() !== "script") return false;
          const response = await route.fetch().catch(() => null);
          return Boolean(response && (await response.text()).includes("slow-module"));
        }),
      /** Holds the navigation to a page back. */
      holdPage: (pathname: string) =>
        hold((route) => {
          const url = new URL(route.request().url());
          // `farm dev` asks for a page's data, islands mode and a build for the page.
          const asked = url.searchParams.get("path") ?? url.pathname;
          return route.request().resourceType() === "fetch" && asked === pathname;
        }),
      async shows(pathname: string, heading: string) {
        await tab.waitForURL((url) => url.pathname === pathname, { timeout: 10_000 });
        await text("h1", heading);
        expect(documents).toEqual([]);
      },
      async hydrated() {
        await expect
          .poll(
            async () => {
              await tab.locator("#count").click({ timeout: 1_000 });
              return Number(await tab.locator("#count").innerText());
            },
            { timeout: 10_000 },
          )
          .toBeGreaterThan(0);
        expect(documents).toEqual([]);
      },
    };
  }

  it.each(["/islands", "/client"])("whose link is clicked again: %s", async (link) => {
    if (!app) return;
    const { click, holdCode, hydrated, text } = await open("/a");
    const code = await holdCode();
    await click(link);
    await code.requested;
    await click(link);
    await text("h1", link.slice(1));
    code.release();
    await hydrated();
  });

  it.each(["/islands", "/client"])("while another one is on its way: %s", async (link) => {
    if (!app) return;
    const { click, holdCode, holdPage, hydrated, tab, text } = await open("/a");
    const code = await holdCode();
    const other = await holdPage("/b");
    await click(link);
    await code.requested;
    await text("h1", link.slice(1));
    await click("/b");
    await other.requested;
    await click(link);
    code.release();
    await hydrated();
    other.release();
    await text("h1", link.slice(1));
    expect(new URL(tab.url()).pathname).toBe(link);
  });

  it.each(["/islands", "/client", "/waits"])("below a modal: %s", async (link) => {
    if (!app) return;
    const { click, holdCode, hydrated, tab, text } = await open(link === "/waits" ? link : "/a");
    if (link === "/waits") {
      await click("/photo");
    } else {
      const code = await holdCode();
      await click(link);
      await code.requested;
      await text("h1", link.slice(1));
      await click("/photo");
      await text("#modal", "the photo");
      code.release();
    }
    await text("#modal", "the photo");
    await hydrated();
    await tab.goBack();
    await text("#modal", "");
    await hydrated();
  });

  it("whose late content arrives below a modal", async () => {
    if (!app) return;
    const { click, text } = await open("/a");
    await click("/late");
    await text("h1", "late");
    await click("/photo");
    await text("#modal", "the photo");
    await text("#late", "late content");
  });

  it("whose late content arrives while another page is on its way", async () => {
    if (!app) return;
    const { click, holdPage, text } = await open("/a");
    const other = await holdPage("/b");
    await click("/late");
    await text("h1", "late");
    await click("/b");
    await other.requested;
    await text("#late", "late content");
    other.release();
    await text("h1", "b");
  });

  it("as does a layout the next page keeps", async () => {
    if (!app) return;
    const { click, holdCode, hydrated, text } = await open("/client");
    const code = await holdCode();
    await click("/shop/x");
    await code.requested;
    await text("h1", "x");
    await click("/shop/z");
    await text("h1", "z");
    code.release();
    await hydrated();
  });

  describe("and the address names it", () => {
    /** Opens /a and then /b, and goes back to an /a that does not arrive yet. */
    async function goBackSlowly() {
      const page = await open("/a");
      await page.click("/b");
      await page.text("h1", "b");
      const back = await page.holdPage("/a");
      await page.tab.evaluate(() => history.back());
      await back.requested;
      return { ...page, back };
    }

    it("when its link is clicked while Back loads", async () => {
      if (!app) return;
      const page = await goBackSlowly();
      await page.click("/b");
      await page.shows("/b", "b");
      page.back.release();
      await page.shows("/b", "b");
    });

    it("when the link of the page that Back loads is clicked", async () => {
      if (!app) return;
      const page = await goBackSlowly();
      await page.click("/a");
      page.back.release();
      await page.shows("/a", "a");
    });

    it("when Back, another link and the page that Back loads follow each other", async () => {
      if (!app) return;
      const page = await goBackSlowly();
      const other = await page.holdPage("/islands");
      await page.click("/islands");
      await other.requested;
      await page.click("/a");
      page.back.release();
      await page.shows("/a", "a");
      other.release();
      await page.shows("/a", "a");
    });

    it.each([
      ["the modal's", "/photo", "the photo"],
      ["the page's below it", "/a", ""],
    ])("when a link leaves a modal, and then %s is clicked", async (_link, link, modal) => {
      if (!app) return;
      const page = await open("/a");
      await page.click("/photo");
      await page.text("#modal", "the photo");
      const other = await page.holdPage("/b");
      await page.click("/b");
      await other.requested;
      await page.click(link);
      await page.shows(link, "a");
      await page.text("#modal", modal);
      other.release();
      await page.shows(link, "a");
    });
  });
});
