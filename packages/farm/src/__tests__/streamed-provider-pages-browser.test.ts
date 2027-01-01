// @vitest-environment node

import { expect, it } from "vitest";
import { startBrowserApp } from "./browser-app";

/**
 * A page under a layout with a client provider renders in that layout's React root, so that its
 * client components read the provider's context. Slow content of the page, or of the layout, must
 * not hold up the page that a link opens.
 */
const files = {
  "src/components/client.tsx": `"use client";
import { createContext, useContext, useState } from "react";
const Context = createContext("none");
export function Providers({ children }) {
  const [count, setCount] = useState(0);
  return (
    <Context.Provider value={"context " + count}>
      <button name="provider" onClick={() => setCount(count + 1)}>{count}</button>
      {children}
    </Context.Provider>
  );
}
export function Counter({ name }) {
  const [count, setCount] = useState(0);
  const context = useContext(Context);
  return <button name={name} title={context} onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  "src/lib/slow.ts": `const waiting = (globalThis.waiting ??= {});
export const slow = (name) => new Promise((resolve) => (waiting[name] ??= []).push(resolve));`,
  "src/app/api/finish/route.ts": `export function GET(request) {
  const name = new URL(request.url).searchParams.get("name");
  const waiting = globalThis.waiting?.[name] ?? [];
  const count = waiting.length;
  for (const resolve of waiting.splice(0)) resolve();
  return Response.json(count);
}`,
  "src/app/layout.tsx": `import { Suspense } from "react";
import { Link } from "@farm.js/core/client";
import { Counter, Providers } from "../components/client";
import { slow } from "../lib/slow";
async function Menu() {
  await slow("menu");
  return <b><Counter name="menu" /></b>;
}
export default async function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <header><Suspense fallback="menu loads"><Menu /></Suspense></header>
          {["/", "/other", "/item/1", "/item/2", "/plain/1", "/plain/2", "/text", "/parts", "/moves", "/missing"].map((href) => (
            <Link key={href} href={href} prefetch={false}>{href}</Link>
          ))}
          {children}
        </Providers>
      </body>
    </html>
  );
}`,
  "src/app/not-found.tsx": `export default function NotFound() { return <h1>not found</h1>; }`,
  "src/app/other/page.tsx": `import { Counter } from "../../components/client";
export const dynamic = "force-dynamic";
export default async function Page() { return <main><h1>other</h1><Counter name="other" /></main>; }`,
  "src/app/page.tsx": `import { Suspense } from "react";
import { Counter } from "../components/client";
import { slow } from "../lib/slow";
export const dynamic = "force-dynamic";
async function Inner() {
  await slow("inner");
  return <Counter name="inner" />;
}
async function Late() {
  await slow("late");
  return <><Counter name="late" /><Suspense fallback={<i>inner loads</i>}><Inner /></Suspense></>;
}
export default async function Page() {
  return (
    <main>
      <h1>home</h1>
      <Counter name="before" />
      <Suspense fallback={<p>late loads</p>}><Late /></Suspense>
    </main>
  );
}`,
  "src/app/item/[id]/page.tsx": `import { Suspense } from "react";
import { Counter } from "../../../components/client";
import { slow } from "../../../lib/slow";
export const dynamic = "force-dynamic";
async function Late({ id }) {
  await slow("item" + id);
  return <><em>item {id}</em><Counter name="item" /></>;
}
export default async function Page({ params }) {
  const { id } = await params;
  return <main><h1>{id}</h1><Suspense fallback={<p>loads {id}</p>}><Late id={id} /></Suspense></main>;
}`,
  // Pages without a client component: the layout holds them as HTML.
  "src/app/text/page.tsx": `export const dynamic = "force-dynamic";
export default async function Page() { return <main><h1>text</h1></main>; }`,
  "src/app/plain/[id]/page.tsx": `import { Suspense } from "react";
import { slow } from "../../../lib/slow";
export const dynamic = "force-dynamic";
async function Inner() {
  await slow("plain inner");
  return <i>inner</i>;
}
async function Late({ id }) {
  await slow("plain" + id);
  return <><em>plain {id}</em><Suspense fallback={<u>inner loads</u>}><Inner /></Suspense></>;
}
export default async function Page({ params }) {
  const { id } = await params;
  return (
    <main>
      <h1>plain</h1><input name="note" />
      <table><tbody><Suspense fallback={<tr><td>row loads</td></tr>}><Row /></Suspense></tbody></table>
      <Suspense fallback={<p>loads</p>}><Late id={id} /></Suspense>
    </main>
  );
}
async function Row() {
  await slow("row");
  return <tr><td>row</td></tr>;
}`,
  // A tree has no place inside HTML that it cannot describe, such as that of a component with a hook.
  "src/app/parts/page.tsx": `import { Suspense, useId } from "react";
import { Counter } from "../../components/client";
import { slow } from "../../lib/slow";
export const dynamic = "force-dynamic";
function Part({ children }) { return <section id={useId()}>{children}</section>; }
async function Late() {
  await slow("part");
  return <em>part</em>;
}
export default async function Page() {
  return (
    <main>
      <h1>parts</h1><Counter name="parts" />
      <Part><Suspense fallback={<p>loads</p>}><Late /></Suspense></Part>
    </main>
  );
}`,
  ...Object.fromEntries(
    [
      ["moves", 'redirect("/other")'],
      ["missing", "notFound()"],
    ].map(([name, call]) => [
      `src/app/${name}/page.tsx`,
      `import { Suspense } from "react";
import { notFound, redirect } from "@farm.js/core/navigation";
import { Counter } from "../../components/client";
import { slow } from "../../lib/slow";
export const dynamic = "force-dynamic";
async function Late() {
  await slow("${name}");
  ${call};
}
export default async function Page() {
  return <main><h1>${name}</h1><Counter name="${name}" /><Suspense fallback="loads"><Late /></Suspense></main>;
}`,
    ]),
  ),
};

it.each(["development", "production"] as const)(
  "shows a page under a client provider before slow content arrives, in %s",
  async (mode) => {
    const app = await startBrowserApp(files, mode);
    if (!app) return;
    const { tab, origin, documents } = app;
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const until = { timeout: 10_000 };
    const text = (selector: string) => expect.poll(() => tab.locator(selector).innerText(), until);
    const click = async (name: string, count: string) => {
      await tab.locator(`button[name="${name}"]`).click(until);
      await text(`button[name="${name}"]`).toBe(count);
    };
    // A request can reach the server after this asks: it goes on once something waited.
    const finish = (name: string) =>
      expect
        .poll(async () => (await fetch(`${origin}/api/finish?name=${name}`)).json(), until)
        .toBeGreaterThan(0);
    const open = (href: string) => tab.locator(`a[href="${href}"]`).click();
    const context = (name: string) => tab.locator(`button[name="${name}"]`).getAttribute("title");

    const loaded = tab.goto(`${origin}/other`, { waitUntil: "networkidle" });
    await finish("menu");
    await loaded;
    await click("provider", "1");
    await click("menu", "1");
    documents.length = 0;
    await tab.evaluate(() => {
      const header = document.querySelector("header")!;
      const seen = ((window as any).seen = [] as string[]);
      const observer = new MutationObserver(() => seen.push(header.innerText));
      observer.observe(header, { childList: true, subtree: true, characterData: true });
    });

    // The page and its fallback show at once. Each slow part follows, in the provider's context.
    await open("/");
    await text("h1").toBe("home");
    await click("before", "1");
    expect(await tab.locator("p").innerText()).toBe("late loads");
    await finish("late");
    await click("late", "1");
    expect(await tab.locator("p").count()).toBe(0);
    expect(await tab.locator("i").innerText()).toBe("inner loads");
    await click("provider", "2");
    await finish("inner");
    await click("inner", "1");
    for (const name of ["before", "late", "inner"]) expect(await context(name)).toBe("context 2");
    expect(await tab.locator('button[name="before"]').innerText()).toBe("1");

    // The same page for another item starts over, whatever arrives for the one before.
    await open("/item/1");
    await text("p").toBe("loads 1");
    await open("/item/2");
    await text("p").toBe("loads 2");
    await finish("item1");
    await finish("item2");
    await click("item", "1");
    expect(await tab.locator("em").innerText()).toBe("item 2");

    // The rest of a page that was left changes nothing on the next one.
    await open("/");
    await click("before", "1");
    await open("/item/1");
    await finish("late");
    await finish("item1");
    await text("em").toBe("item 1");
    expect(await tab.locator("h1").innerText()).toBe("1");

    // The layout stays with its state. Its slow part never goes back to the fallback.
    await fetch(`${origin}/api/finish?name=menu`);
    await tab.waitForLoadState("networkidle");
    expect(await tab.locator('button[name="menu"]').innerText()).toBe("1");
    expect(await tab.locator('button[name="provider"]').innerText()).toBe("2");
    expect(await tab.evaluate(() => (window as any).seen.join())).not.toContain("menu loads");

    // A page without a client component. The header still loads, and holds up neither of them.
    await open("/text");
    await text("h1").toBe("text");
    await open("/plain/1");
    await text("p").toBe("loads");
    expect(await tab.locator("td").innerText()).toBe("row loads");
    await tab.locator('input[name="note"]').fill("mine");
    await finish("plain1");
    await text("em").toBe("plain 1");
    await text("u").toBe("inner loads");
    await finish("plain inner");
    await text("i").toBe("inner");
    await finish("row");
    await text("td").toBe("row");
    expect(await tab.locator("p, u, template").count()).toBe(0);
    expect(await tab.locator('input[name="note"]').inputValue()).toBe("mine");
    await open("/plain/2");
    await text("p").toBe("loads");
    await finish("plain2");
    await text("em").toBe("plain 2");
    await click("provider", "3");
    expect(await tab.locator("em").innerText()).toBe("plain 2");

    // This one shows when it is whole.
    await open("/parts");
    await expect
      .poll(async () => {
        for (const name of ["menu", "part"]) await fetch(`${origin}/api/finish?name=${name}`);
        return tab.locator("em").innerText();
      }, until)
      .toBe("part");
    await click("parts", "1");
    expect(await tab.locator("p").count()).toBe(0);
    expect(await tab.locator("h1").innerText()).toBe("parts");

    // A page that turns out to be missing, or to have moved. The response says so at its end.
    await open("/missing");
    await click("missing", "1");
    await finish("menu");
    await finish("missing");
    await text("h1").toBe("not found");
    await click("provider", "4");
    expect(documents).toEqual([]);
    await open("/moves");
    await click("moves", "1");
    await finish("menu");
    await finish("moves");
    await expect
      .poll(() => documents.map((url) => new URL(url).pathname), until)
      .toEqual(["/other"]);
    await text("h1").toBe("other");
    expect(errors).toEqual([]);
  },
  120_000,
);
