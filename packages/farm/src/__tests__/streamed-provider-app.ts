import type { Page } from "@playwright/test";
import { expect } from "vitest";

/**
 * An app with a client provider in its root layout, and pages with slow content: what waits for
 * `slow(name)` goes on with a request for `/api/finish?name=...`.
 */
export const providerApp = {
  "src/components/client.tsx": `"use client";
import { createContext, useContext, useState } from "react";
const Context = createContext("none");
export function Providers({ children }) {
  const [count, setCount] = useState(0);
  const [shown, setShown] = useState(true);
  return (
    <Context.Provider value={"context " + count}>
      <button name="provider" onClick={() => setCount(count + 1)}>{count}</button>
      <button name="shown" onClick={() => setShown(!shown)}>{String(shown)}</button>
      {shown ? children : null}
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
  // Its late content brings a client module that the page does not have before.
  "src/components/held.tsx": `"use client";
import { useState } from "react";
export function Held() {
  const [count, setCount] = useState(0);
  return <button name="held" onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  "src/app/held/page.tsx": `import { Suspense } from "react";
import { Counter } from "../../components/client";
import { Held } from "../../components/held";
import { slow } from "../../lib/slow";
export const dynamic = "force-dynamic";
async function Late() {
  await slow("held");
  return <Held />;
}
export default async function Page() {
  return <main><h1>held</h1><Counter name="beside" /><Suspense fallback={<p>loads</p>}><Late /></Suspense></main>;
}`,
  // Here the page itself needs that module.
  "src/app/first/page.tsx": `import { Suspense } from "react";
import { Counter } from "../../components/client";
import { Held } from "../../components/held";
import { slow } from "../../lib/slow";
export const dynamic = "force-dynamic";
async function Late() {
  await slow("first");
  return <Counter name="second" />;
}
export default async function Page() {
  return <main><h1>first</h1><Held /><Suspense fallback={<p>loads</p>}><Late /></Suspense></main>;
}`,
  // A client component that shows its slow content once it is open.
  "src/components/dialog.tsx": `"use client";
import { useState } from "react";
export function Dialog({ children }) {
  const [open, setOpen] = useState(false);
  return <><button name="dialog" onClick={() => setOpen(!open)}>{String(open)}</button>{open ? children : null}</>;
}`,
  "src/app/hidden/page.tsx": `import { Suspense } from "react";
import { Counter } from "../../components/client";
import { Dialog } from "../../components/dialog";
import { slow } from "../../lib/slow";
export const dynamic = "force-dynamic";
async function Late() {
  await slow("hidden");
  return <Counter name="inside" />;
}
export default async function Page() {
  return <main><h1>hidden</h1><Dialog><Suspense fallback={<p>loads</p>}><Late /></Suspense></Dialog></main>;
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

export const until = { timeout: 10_000 };

export function usePage({ tab, origin }: { tab: Page; origin: string }) {
  const errors: string[] = [];
  tab.on("pageerror", (error) => errors.push(error.message));
  const text = async (selector: string, expected: string): Promise<void> => {
    await expect.poll(() => tab.locator(selector).innerText(), until).toBe(expected);
  };
  return {
    errors,
    text,
    async click(name: string, count: string) {
      await tab.locator(`button[name="${name}"]`).click(until);
      await text(`button[name="${name}"]`, count);
    },
    // A request can reach the server after this asks: it goes on once something waited.
    async finish(name: string) {
      await expect
        .poll(async () => (await fetch(`${origin}/api/finish?name=${name}`)).json(), until)
        .toBeGreaterThan(0);
    },
    open: (href: string) => tab.locator(`a[href="${href}"]`).click(),
    context: (name: string) => tab.locator(`button[name="${name}"]`).getAttribute("title"),
  };
}
