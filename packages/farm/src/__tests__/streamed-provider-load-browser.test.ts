// @vitest-environment node

import { expect, it } from "vitest";
import { startBrowserApp } from "./browser-app";
import { providerApp, until, usePage } from "./streamed-provider-app";

/**
 * The layouts of a page under a client provider hydrate in one React root. That must not wait for
 * the slow content of the page, or of a layout: nothing on the page works until then.
 */
it.each(["development", "production"] as const)(
  "hydrates a page under a client provider before slow content arrives, in %s",
  async (mode) => {
    const app = await startBrowserApp(providerApp, mode);
    if (!app) return;
    const { tab, origin, documents } = app;
    const { errors, text, click, finish, open, context } = usePage(app);
    const load = (path: string) => tab.goto(origin + path, { waitUntil: "commit" });

    // The layout and the page work while slow parts of both still load. Each of them follows.
    await load("/");
    await click("before", "1");
    expect(await tab.locator("header").innerText()).toBe("menu loads");
    expect(await tab.locator("p").innerText()).toBe("late loads");
    await finish("late");
    await click("late", "1");
    await finish("menu");
    await click("menu", "1");
    expect(await tab.locator("i").innerText()).toBe("inner loads");
    await finish("inner");
    await click("inner", "1");
    await click("provider", "1");
    for (const name of ["menu", "before", "late", "inner"]) {
      expect(await context(name)).toBe("context 1");
      expect(await tab.locator(`button[name="${name}"]`).innerText()).toBe("1");
    }

    // What changed meanwhile stays, and late content gets the context as it is by then.
    await load("/item/1");
    await click("provider", "1");
    expect(await tab.locator("p").innerText()).toBe("loads 1");
    await finish("item1");
    await text("em", "item 1");
    expect(await context("item")).toBe("context 1");
    await finish("menu");
    await click("menu", "1");
    expect(await context("menu")).toBe("context 1");
    await click("item", "1");

    // A click on late content counts, also when its code is not there yet.
    const held: Array<() => void> = [];
    await tab.route(/held/, async (route) => {
      if (route.request().resourceType() === "script") {
        await new Promise<void>((resolve) => held.push(resolve));
      }
      await route.continue();
    });
    await load("/held");
    await click("beside", "1");
    await finish("held");
    await tab.locator('button[name="held"]').click(until);
    await tab.locator('button[name="held"]').click(until);
    await expect.poll(() => held.length, until).toBeGreaterThan(0);
    expect(await tab.locator('button[name="held"]').innerText()).toBe("0");
    for (const load of held.splice(0)) load();
    await text('button[name="held"]', "2");
    await finish("menu");

    // The rest of the document arrives while the client loads the code of the page.
    await load("/first");
    await tab.waitForSelector("#root[data-farm-island]");
    await expect.poll(() => held.length, until).toBeGreaterThan(0);
    await finish("menu");
    await finish("first");
    await tab.waitForFunction(() => document.readyState !== "loading");
    for (const load of held.splice(0)) load();
    for (const name of ["held", "second", "menu", "provider"]) await click(name, "1");
    await tab.unroute(/held/);

    // A page without a client component.
    await load("/plain/1");
    await click("provider", "1");
    await tab.locator('input[name="note"]').fill("mine");
    await finish("menu");
    await finish("plain1");
    await text("em", "plain 1");
    await finish("plain inner");
    await text("i", "inner");
    await finish("row");
    await text("td", "row");
    expect(await tab.locator("p, u").count()).toBe(0);
    expect(await tab.locator('input[name="note"]').inputValue()).toBe("mine");
    await click("provider", "2");
    expect(await tab.locator("em").innerText()).toBe("plain 1");

    // The layout hid it while its content arrived.
    await load("/plain/2");
    await click("shown", "false");
    await finish("plain2");
    await finish("row");
    await finish("menu");
    await finish("plain inner");
    await tab.waitForLoadState("networkidle");
    await click("shown", "true");
    await text("h1", "plain");
    await finish("plain2");
    await finish("row");
    await finish("menu");
    await finish("plain inner");
    await text("i", "inner");
    await text("td", "row");

    // Slow content in a client component that does not show it yet.
    for (const opens of ["before", "after"]) {
      await load("/hidden");
      await click("provider", "1");
      if (opens === "before") {
        await click("dialog", "true");
        await text("p", "loads");
      }
      await finish("hidden");
      await finish("menu");
      await tab.waitForFunction(() => document.readyState !== "loading");
      if (opens === "after") await click("dialog", "true");
      await click("inside", "1");
      expect(await context("inside")).toBe("context 1");
      expect(await tab.locator("p").count()).toBe(0);
      expect(await tab.locator('button[name="provider"]').innerText()).toBe("1");
    }

    // This one hydrates when it is whole. The clicks before count then.
    await load("/parts");
    await tab.locator('button[name="parts"]').click(until);
    await finish("menu");
    await finish("part");
    await text('button[name="parts"]', "1");
    expect(await tab.locator("em").innerText()).toBe("part");

    // A link that is opened meanwhile, and a page that turns out to be missing, or to have moved.
    await load("/");
    await click("before", "1");
    await open("/other");
    await text("h1", "other");
    await click("other", "1");
    await load("/missing");
    await click("missing", "1");
    await click("provider", "1");
    await finish("menu");
    await finish("missing");
    await text("h1", "not found");
    await click("provider", "2");
    expect(await tab.locator('meta[name="robots"][content="noindex"]').count()).toBe(1);
    await load("/moves");
    await click("moves", "1");
    await finish("menu");
    await finish("moves");
    await text("h1", "other");
    expect(new URL(tab.url()).pathname).toBe("/other");
    expect(errors).toEqual([]);
    expect(documents.length).toBeGreaterThan(0);
  },
  120_000,
);

/**
 * React shows what arrives within 0.3 s of the shell at the end of that time. In islands mode, the
 * page hydrates when it is whole, and the document is complete before React shows all of it.
 */
it.each(["development", "production"] as const)(
  "hydrates a page in islands mode whose slow content arrives soon, in %s",
  async (mode) => {
    const client = "src/components/client.tsx";
    const files = {
      ...providerApp,
      // With an effect, it hydrates at load rather than with the first click.
      [client]: providerApp[client]
        .replace("useContext, useState", "useContext, useEffect, useState")
        .replace(
          "const [shown,",
          `useEffect(() => { document.documentElement.dataset.live = "yes"; }, []);
  const [shown,`,
        ),
    };
    const app = await startBrowserApp(files, mode, true);
    if (!app) return;
    const { tab, origin } = app;
    const { errors, text, click, finish, context } = usePage(app);
    const load = async (path: string, ...slow: string[]) => {
      await tab.goto(origin + path, { waitUntil: "commit" });
      for (const name of slow) await finish(name);
      await tab.waitForSelector('html[data-live="yes"]', until);
    };

    await load("/", "late", "menu", "inner");
    await click("provider", "1");
    for (const name of ["menu", "before", "late", "inner"]) {
      await click(name, "1");
      expect(await context(name)).toBe("context 1");
    }

    await load("/item/1", "item1", "menu");
    await click("item", "1");

    // A page without a client component comes back as it was.
    await load("/plain/1", "plain1", "menu", "plain inner", "row");
    await click("shown", "false");
    await click("shown", "true");
    await text("i", "inner");
    await text("td", "row");
    expect(await tab.locator("p, u").count()).toBe(0);
    expect(errors).toEqual([]);
  },
  120_000,
);

// Without an effect, such a page hydrates with the first click on it, which has to wait for the rest.
it.each(["development", "production"] as const)(
  "keeps the clicks on a page in islands mode that still streams, in %s",
  async (mode) => {
    const app = await startBrowserApp(providerApp, mode, true);
    if (!app) return;
    const { tab, origin } = app;
    const { errors, text, finish } = usePage(app);

    await tab.goto(origin, { waitUntil: "commit" });
    await tab.waitForFunction(() => "__FARM_SPA_ROUTER__" in window);
    for (const name of ["before", "before", "provider"]) {
      await tab.locator(`button[name="${name}"]`).click(until);
    }
    for (const name of ["late", "menu", "inner"]) await finish(name);
    await text('button[name="before"]', "2");
    await text('button[name="provider"]', "1");
    expect(errors).toEqual([]);
  },
  120_000,
);

/**
 * A server component that reads a context stays server HTML, whose client components hydrate once.
 * React holds slow content that arrives within 0.3 s, and then puts it into that HTML.
 */
it.each(["development", "production"] as const)(
  "hydrates slow content that arrives soon inside server HTML, in %s",
  async (mode) => {
    const page = (content: string) => `import { Suspense } from "react";
import { Counter } from "../../components/client";
import { Section } from "../../components/section";
export const dynamic = "force-dynamic";
const later = (time) => new Promise((resolve) => setTimeout(resolve, time));
async function Late() {
  await later(120);
  return <Counter name="late" />;
}
async function Outer({ children }) {
  await later(20);
  return children;
}
export default async function Page() { return <main>${content}</main>; }`;
    const section = `<Section><Counter name="beside" /><Suspense fallback="loads"><Late /></Suspense></Section>`;
    const app = await startBrowserApp(
      {
        ...providerApp,
        "src/components/section.tsx": `import { createContext, useContext } from "react";
const Language = createContext("en");
export function Section({ children }) { return <section lang={useContext(Language)}>{children}</section>; }`,
        "src/app/soon/page.tsx": page(section),
        "src/app/nested/page.tsx": page(
          `<Suspense fallback="loads"><Outer>${section}</Outer></Suspense>`,
        ),
      },
      mode,
    );
    if (!app) return;
    const { tab, origin } = app;
    const { errors, click, finish } = usePage(app);

    for (const path of ["/soon", "/nested"]) {
      await tab.goto(origin + path, { waitUntil: "commit" });
      await tab.waitForSelector("main");
      await finish("menu");
      await tab.waitForSelector('section button[name="late"]', until);
      for (const name of ["late", "beside", "menu", "provider"]) await click(name, "1");
    }
    expect(errors).toEqual([]);
  },
  120_000,
);

/**
 * A client component that does not show its content, such as a closed dialog, has the server HTML of
 * it in a `<template>`. React's scripts do not find the place of slow content there.
 */
it.each(
  (["development", "production"] as const).flatMap((mode) =>
    ["a client provider", "a plain layout"].flatMap((layout) => [
      { mode, layout, engine: "the default engine" },
      { mode, layout, engine: "islands mode" },
    ]),
  ),
)(
  "keeps slow content inside a closed dialog, under $layout in $mode, with $engine",
  async ({ mode, layout, engine }) => {
    const app = await startBrowserApp(
      {
        ...providerApp,
        ...(layout === "a plain layout" && {
          "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}`,
        }),
        "src/components/section.tsx": `import { createContext, useContext } from "react";
const Language = createContext("en");
export function Section({ children }) { return <section lang={useContext(Language)}>{children}</section>; }`,
        "src/app/from/page.tsx": `import { Link } from "@farm.js/core/client";
export default async function Page() { return <Link href="/closed" prefetch={false}>open</Link>; }`,
        "src/app/closed/page.tsx": `import { Suspense } from "react";
import { Counter } from "../../components/client";
import { Dialog } from "../../components/dialog";
import { Section } from "../../components/section";
export const dynamic = "force-dynamic";
const later = (time) => new Promise((resolve) => setTimeout(resolve, time));
async function Inner() {
  await later(150);
  return <Counter name="inner" />;
}
async function Late() {
  await later(50);
  return <><Counter name="late" /><Suspense fallback="inner loads"><Inner /></Suspense></>;
}
export default async function Page() {
  return (
    <main>
      <Counter name="page" />
      <Dialog>
        <Section><Counter name="beside" /><Suspense fallback={<p>loads</p>}><Late /></Suspense></Section>
      </Dialog>
    </main>
  );
}`,
      },
      mode,
      engine === "islands mode" ? true : undefined,
      // The script that gives the content a place runs under a policy that needs a nonce.
      { security: { csp: { policy: "script-src 'self' 'strict-dynamic'", nonce: true } } },
    );
    if (!app) return;
    const { tab, origin, documents } = app;
    const { errors, text, click, finish } = usePage(app);
    const menu = layout === "a client provider" ? ["menu"] : [];

    for (const way of ["load", "link"]) {
      await tab.goto(origin + (way === "load" ? "/closed" : "/from"), { waitUntil: "commit" });
      for (const name of menu) await finish(name);
      if (way === "link") {
        await tab.waitForLoadState("networkidle");
        // The layout hydrates with this click, where it waits for one.
        if (layout === "a client provider") await click("provider", "1");
        await tab.locator('a[href="/closed"]').click(until);
        // A page with slow content in server HTML shows once its response is whole.
        for (const name of menu) await finish(name);
      }
      await tab.waitForSelector("main", until);
      await tab.waitForLoadState("networkidle");
      await click("dialog", "true");
      await text('button[name="inner"]', "0");
      for (const name of ["inner", "late", "beside", "page"]) await click(name, "1");
      expect(await tab.locator("p").count()).toBe(0);
    }
    expect(documents.length).toBe(2);
    expect(errors).toEqual([]);
  },
  120_000,
);
