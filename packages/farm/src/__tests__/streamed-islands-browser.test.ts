// @vitest-environment node

import { expect, it } from "vitest";
import { startBrowserApp } from "./browser-app";

/**
 * A page sends its shell first and slow Suspense content later in the same document. Its islands
 * hydrate as they arrive: until then, a click on the ones that show already does nothing.
 */
const files = {
  "src/components/client.tsx": `"use client";
import { useEffect, useState } from "react";
export function Counter({ name }) {
  const [count, setCount] = useState(0);
  const [live, setLive] = useState(false);
  useEffect(() => setLive(true), []);
  return <button name={name} data-live={live} onClick={() => setCount(count + 1)}>{count}</button>;
}
export function Waiting() {
  useEffect(() => {
    document.documentElement.dataset.waiting = "yes";
    return () => { document.documentElement.dataset.waiting = "no"; };
  }, []);
  return <p>waiting</p>;
}`,
  "src/components/waits.tsx": `"use client";
import { useState } from "react";
export const island = "interaction";
export function Waits() {
  const [count, setCount] = useState(0);
  return <button name="waits" onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  "src/app/waits/page.tsx": `import { Waits } from "../../components/waits";
export const dynamic = "force-dynamic";
export default async function Page() { return <main><h1>waits</h1><Waits /></main>; }`,
  "src/lib/slow.ts": `export const slow = () => new Promise((resolve) => { globalThis.finishSlow = resolve; });`,
  "src/app/api/finish/route.ts": `export function GET(request) {
  globalThis.finishSlow(new URL(request.url).searchParams.get("then"));
  return Response.json(true);
}`,
  "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body><a href="/">home</a><a href="/other">other</a>{children}</body></html>;
}`,
  "src/app/page.tsx": `import { Suspense } from "react";
import { Counter, Waiting } from "../components/client";
import { slow } from "../lib/slow";
export const dynamic = "force-dynamic";
async function Slow() {
  await slow();
  return <Counter name="late" />;
}
export default async function Page() {
  return (
    <main>
      <Counter name="before" />
      <Suspense fallback={<Waiting />}><Slow /></Suspense>
      <Counter name="after" />
    </main>
  );
}`,
  "src/app/moves/page.tsx": `import { Suspense } from "react";
import { redirect } from "@farm.js/core/navigation";
import { Counter } from "../../components/client";
import { slow } from "../../lib/slow";
export const dynamic = "force-dynamic";
async function Slow() {
  await slow();
  redirect("/");
}
export default async function Page() {
  return <main><Counter name="moves" /><Suspense fallback="waiting"><Slow /></Suspense></main>;
}`,
  "src/app/kept/layout.tsx": `import { Suspense } from "react";
import { notFound, redirect } from "@farm.js/core/navigation";
import { Counter } from "../../components/client";
import { slow } from "../../lib/slow";
async function Side() {
  const then = await slow();
  if (then === "redirect") redirect("/other");
  if (then === "missing") notFound();
  return <b>side</b>;
}
export default async function Layout({ children }) {
  return <section><Counter name="layout" /><Suspense fallback="waiting"><Side /></Suspense>{children}</section>;
}`,
  ...Object.fromEntries(
    ["one", "two", "three"].map((name) => [
      `src/app/kept/${name}/page.tsx`,
      `import { Counter } from "../../../components/client";
export const dynamic = "force-dynamic";
export default async function Page() {
  return (
    <main>
      <h1>${name}</h1><Counter name="${name}" />
      <a href="/kept/one">one</a><a href="/kept/two">two</a><a href="/kept/three">three</a>
    </main>
  );
}`,
    ]),
  ),
  "src/app/other/page.tsx": `import { Counter } from "../../components/client";
export const dynamic = "force-dynamic";
export default async function Page() {
  return (
    <main>
      <h1>other</h1>
      <Counter name="other" />
      <form action="/other"><button name="sent" value="yes">send</button></form>
    </main>
  );
}`,
};

const engines = [
  ["the default engine", "development", undefined],
  ["the default engine", "production", undefined],
  ["islands mode", "development", true],
  ["islands mode", "production", true],
] as const;

it.each(engines)(
  "hydrates islands while the page still streams, with %s in %s",
  async (_, mode, serverComponents) => {
    const app = await startBrowserApp(files, mode, serverComponents);
    if (!app) return;
    const { tab, origin, documents } = app;
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const click = async (name: string) => {
      await tab.locator(`button[name="${name}"][data-live="true"]`).click();
      await expect.poll(() => tab.locator(`button[name="${name}"]`).innerText()).toBe("1");
    };
    const readyState = () => tab.evaluate(() => document.readyState);
    const waiting = () => tab.evaluate(() => document.documentElement.dataset.waiting);

    await tab.goto(origin, { waitUntil: "commit" });
    await click("before");
    await click("after");
    await expect.poll(waiting).toBe("yes");
    expect(await readyState()).toBe("loading");
    expect(await tab.locator("p").innerText()).toBe("waiting");

    await fetch(`${origin}/api/finish`);
    await click("late");
    // What waited is gone, and so are its effects. The others keep their state.
    await expect.poll(waiting).toBe("no");
    expect(await tab.locator("button").allInnerTexts()).toEqual(["1", "1", "1"]);

    // A link opens the next page at once, and the end of this one doesn't touch it. Only islands
    // mode shows a page that a client navigation opens as it streams, so elsewhere this loads a
    // document, which ends this one.
    await tab.goto(`${origin}/moves`, { waitUntil: "commit" });
    await click("moves");
    documents.length = 0;
    await tab.locator('a[href="/other"]').click();
    await click("other");
    if (serverComponents) expect(await readyState()).toBe("loading");
    await fetch(`${origin}/api/finish`);
    await tab.waitForLoadState("networkidle");
    expect(await tab.locator("h1").innerText()).toBe("other");
    expect(await tab.locator("button").allInnerTexts()).toEqual(["1", "send"]);
    expect(documents.map((url) => new URL(url).pathname)).toEqual(
      serverComponents ? [] : ["/other"],
    );
    expect(errors).toEqual([]);
  },
  120_000,
);

it.each(engines)(
  "keeps what a visitor does before the client has loaded, with %s in %s",
  async (_, mode, serverComponents) => {
    const app = await startBrowserApp(files, mode, serverComponents);
    if (!app) return;
    const { tab, origin } = app;
    const held: (() => Promise<void>)[] = [];
    let holds = true;
    await tab.route(/farm-client-|@farm\/client(-boot)?\.js/, async (route) => {
      if (holds) held.push(() => route.continue());
      else await route.continue();
    });
    const release = async () => {
      holds = false;
      for (const go of held.splice(0)) await go();
    };

    // In islands mode, a page whose components all wait starts with a small script of its own.
    for (const name of ["other", "waits"]) {
      const button = tab.locator(`button[name="${name}"]`);
      holds = true;
      await tab.goto(`${origin}/${name}`, { waitUntil: "commit" });
      await button.click();
      await button.click();
      expect(await button.innerText()).toBe("0");
      await release();
      await expect.poll(() => button.innerText(), { timeout: 10_000 }).toBe("2");
    }

    // A form outside of them needs no client.
    holds = true;
    await tab.goto(`${origin}/other`, { waitUntil: "commit" });
    await tab.locator('button[name="sent"]').click();
    await expect.poll(() => tab.url(), { timeout: 10_000 }).toBe(`${origin}/other?sent=yes`);
    await release();
  },
  120_000,
);

it.each(engines)(
  "shows a page that a link opens before its slow content arrives, with %s in %s",
  async (_, mode, serverComponents) => {
    const app = await startBrowserApp(files, mode, serverComponents);
    if (!app) return;
    const { tab, origin, documents } = app;
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const click = async (name: string) => {
      await tab.locator(`button[name="${name}"]`).click({ timeout: 10_000 });
      await expect.poll(() => tab.locator(`button[name="${name}"]`).innerText()).toBe("1");
    };
    const waiting = () => tab.evaluate(() => document.documentElement.dataset.waiting);

    await tab.goto(`${origin}/other`, { waitUntil: "networkidle" });
    documents.length = 0;
    await tab.locator('a[href="/"]').click();
    await click("before");
    await click("after");
    await expect.poll(waiting).toBe("yes");
    expect(new URL(tab.url()).pathname).toBe("/");
    expect(await tab.locator("p").innerText()).toBe("waiting");

    await fetch(`${origin}/api/finish`);
    await click("late");
    await expect.poll(waiting).toBe("no");
    expect(await tab.locator("button").allInnerTexts()).toEqual(["1", "1", "1"]);

    // The rest of a page that was left changes nothing on the next one.
    await tab.locator('a[href="/other"]').click();
    await click("other");
    await tab.locator('a[href="/"]').click();
    await click("before");
    await tab.locator('a[href="/other"]').click();
    await click("other");
    await fetch(`${origin}/api/finish`);
    await tab.waitForLoadState("networkidle");
    expect(await tab.locator("h1").innerText()).toBe("other");
    expect(await tab.locator('button[name="other"]').innerText()).toBe("1");
    expect(documents).toEqual([]);
    expect(errors).toEqual([]);
  },
  120_000,
);

it.each(engines)(
  "shows a page that is still prefetching, with %s in %s",
  async (_, mode, serverComponents) => {
    const app = await startBrowserApp(files, mode, serverComponents);
    if (!app) return;
    const { tab, origin, documents } = app;
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const click = async (name: string) => {
      await tab.locator(`button[name="${name}"]`).click({ timeout: 10_000 });
      await expect.poll(() => tab.locator(`button[name="${name}"]`).innerText()).toBe("1");
    };
    const requests: string[] = [];

    await tab.goto(`${origin}/other`, { waitUntil: "networkidle" });
    documents.length = 0;
    tab.on("request", (request) => {
      const url = new URL(request.url());
      // The default engine reads page data in `farm dev`.
      const page = url.searchParams.get("path") ?? url.pathname;
      if (request.headers()["f-stream"]) requests.push(page);
    });
    await tab.waitForFunction(() => "__FARM_SPA_ROUTER__" in window);
    await tab.evaluate(() => void (window as any).__FARM_SPA_ROUTER__.prefetch("/"));
    await expect.poll(() => requests, { timeout: 10_000 }).toEqual(["/"]);
    await tab.locator('a[href="/"]').click();
    await click("before");
    await click("after");
    expect(await tab.locator("p").innerText()).toBe("waiting");

    // The prefetch goes on when its page is left, and a second visit gets the same content.
    await tab.locator('a[href="/other"]').click();
    await click("other");
    await tab.locator('a[href="/"]').click();
    await click("before");
    await fetch(`${origin}/api/finish`);
    await click("late");
    expect(await tab.locator("button").allInnerTexts()).toEqual(["1", "1", "0"]);

    // The whole page is there now.
    await tab.locator('a[href="/other"]').click();
    await click("other");
    await tab.locator('a[href="/"]').click();
    await click("late");
    expect(await tab.locator("p").count()).toBe(0);
    expect(requests.filter((path) => path === "/")).toEqual(["/"]);
    expect(documents).toEqual([]);
    expect(errors).toEqual([]);
  },
  120_000,
);

// The routes load with the router, in a file of their own.
it("prefetches a page before the client has its routes, with islands mode in production", async () => {
  const app = await startBrowserApp(files, "production", true);
  if (!app) return;
  const { tab, origin } = app;
  const requests: string[] = [];
  tab.on("request", (request) => {
    if (request.headers()["f-stream"]) requests.push(new URL(request.url()).pathname);
  });
  const held: Array<() => void> = [];
  await tab.route(/farm-client-routes/, async (route) => {
    await new Promise<void>((resolve) => held.push(resolve));
    await route.continue();
  });

  await tab.goto(`${origin}/other`, { waitUntil: "networkidle" });
  await tab.waitForFunction(() => "__FARM_SPA_ROUTER__" in window);
  await tab.evaluate(() => void (window as any).__FARM_SPA_ROUTER__.prefetch("/"));
  await expect.poll(() => held.length, { timeout: 10_000 }).toBe(1);
  await tab.waitForFunction(() =>
    performance
      .getEntriesByType("resource")
      .some(({ name }) => name.includes("farm-client-router-")),
  );
  expect(requests).toEqual([]);
  held[0]!();
  await expect.poll(() => requests, { timeout: 10_000 }).toEqual(["/"]);
}, 120_000);

// The layout stays on screen, and the server runs it again.
it.each(engines)(
  "shows a page before the slow content of a layout that stays, with %s in %s",
  async (_, mode, serverComponents) => {
    const app = await startBrowserApp(files, mode, serverComponents);
    if (!app) return;
    const { tab, origin } = app;
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const click = async (name: string, count: string) => {
      await tab.locator(`button[name="${name}"]`).click({ timeout: 10_000 });
      await expect
        .poll(() => tab.locator(`button[name="${name}"]`).innerText(), { timeout: 10_000 })
        .toBe(count);
    };
    const finish = (then = "") => fetch(`${origin}/api/finish?then=${then}`);
    const open = (name: string) => tab.locator(`a[href="/kept/${name}"]`).click();
    const load = async () => {
      await tab.goto(`${origin}/kept/one`, { waitUntil: "commit" });
      await click("layout", "1");
      await finish();
      await tab.locator("b").waitFor();
      await tab.waitForLoadState("networkidle");
    };

    await load();
    await open("two");
    await click("two", "1");
    await finish();
    await tab.waitForLoadState("networkidle");
    await click("layout", "2");
    expect(await tab.locator("button").allInnerTexts()).toEqual(["2", "1"]);
    expect(await tab.locator("b").innerText()).toBe("side");

    // What its content ends with comes late, as on a first load.
    await open("three");
    await click("three", "1");
    await finish("redirect");
    await expect.poll(() => new URL(tab.url()).pathname, { timeout: 10_000 }).toBe("/other");

    await load();
    await open("two");
    await click("two", "1");
    await finish("missing");
    await expect.poll(() => tab.locator("h1").innerText(), { timeout: 10_000 }).toBe("404");
    expect(new URL(tab.url()).pathname).toBe("/kept/two");
    expect(errors).toEqual([]);
  },
  120_000,
);
