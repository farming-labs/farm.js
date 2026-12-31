// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/**
 * React cannot run an async component in the browser. A synchronous page that rendered one next to
 * a client component hydrated as one root all the same: the page went blank, or its buttons did
 * nothing. Its client components hydrate as islands instead, as those of an async page do.
 */
const imports = `import { Suspense } from "react";
import { Counter, Shout } from "../../components/client";
export const dynamic = "force-dynamic";
async function Late({ children }) {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return <section>late {children}</section>;
}
`;
const page = (jsx: string) => `${imports}
export default function Page() { return <main>${jsx}</main>; }`;

const FILES: Record<string, string> = {
  "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body><a href="/outside">outside</a>{children}</body></html>;
}`,
  "src/components/client.tsx": `"use client";
import { createContext, useContext, useState } from "react";
const ThemeContext = createContext(null);
export function Theme({ name, children }) {
  return <ThemeContext.Provider value={name}>{children}</ThemeContext.Provider>;
}
export function ThemeName() { return <u>{useContext(ThemeContext)}</u>; }
export function Counter({ name }) {
  const [count, setCount] = useState(0);
  return <button id={name} onClick={() => setCount(count + 1)}>{count}</button>;
}
export function Shout({ say }) {
  const [count, setCount] = useState(0);
  return <button id="shout" onClick={() => setCount(count + 1)}>{say(count)}</button>;
}`,
  "src/components/header.tsx": `import { Counter } from "./client";
export async function Header() {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return <header>header <Counter name="header" /></header>;
}`,
  "src/app/start/page.tsx": `export default function Page() { return <main>start</main>; }`,
  "src/app/outside/page.tsx": page(`<Counter name="own" /><Late><Counter name="late" /></Late>`),
  "src/app/inside/page.tsx": page(
    `<Counter name="own" /><Suspense fallback={<i>waits</i>}><Late><Counter name="late" /></Late></Suspense>`,
  ),
  // The page passes a function, so it needs its own code in the browser.
  "src/app/function/page.tsx": page(
    `<Shout say={(count) => count} /><Suspense fallback={<i>waits</i>}><Late /></Suspense>`,
  ),
  "src/app/header/layout.tsx": `import { Counter } from "../../components/client";
import { Header } from "../../components/header";
export default function Layout({ children }) {
  return <><Header /><Counter name="layout" />{children}</>;
}`,
  "src/app/header/page.tsx": page(`<Counter name="own" />`),
  // React moves late content into the page up to 300 ms after it arrives, often after hydration.
  "src/app/under/layout.tsx": `"use client";
import { Counter } from "../../components/client";
export default function Layout({ children }) { return <><Counter name="layout" />{children}</>; }`,
  "src/app/under/page.tsx": page(
    `<Counter name="own" /><Suspense fallback={<i>waits</i>}><Late><Counter name="late" /></Late></Suspense>`,
  ),
};

/** A layout around several pages, with the usual parts of one and its header behind `<Suspense>`. */
Object.assign(FILES, {
  "src/app/menu/layout.tsx": `import { Suspense } from "react";
import { Link } from "@farm.js/core/client";
import { Counter, Theme } from "../../components/client";
import { Header } from "../../components/header";
import "./menu.css";
const links = [{ to: "one" }, { to: "two" }];
export default function Layout({ children }) {
  return (
    <Theme name="dark">
      <nav>{links.map((link) => <Link key={link.to} href={"/menu/" + link.to}>{link.to}</Link>)}</nav>
      <Suspense fallback={<i>waits</i>}><Header /></Suspense>
      {children}
      <Counter name="layout" />
    </Theme>
  );
}`,
  "src/app/menu/menu.css": "header { color: rgb(1, 2, 3); }",
  ...Object.fromEntries(
    ["one", "two"].map((name) => [
      `src/app/menu/${name}/page.tsx`,
      `import { Counter, ThemeName } from "../../../components/client";
export const dynamic = "force-dynamic";
export default function Page() { return <main><h1>${name}</h1><ThemeName /><Counter name="own" /></main>; }`,
    ]),
  ),
});

/** An `async` page that passes values JSON cannot hold, alone and below a layout that hydrates. */
Object.assign(FILES, {
  "src/components/values.tsx": `"use client";
import { Counter } from "./client";
export function Values({ at, missing, tags }) {
  return <p>{[at.toISOString(), String(missing), ...tags].join(" ")}<Counter name="values" /></p>;
}`,
  ...Object.fromEntries(
    ["values", "menu/values"].map((path) => [
      `src/app/${path}/page.tsx`,
      `import { Values } from "${path === "values" ? "../.." : "../../.."}/components/values";
export const dynamic = "force-dynamic";
export default async function Page() {
  return <main><Values at={new Date(0)} missing={undefined} tags={new Set(["a", "b"])} /></main>;
}`,
    ]),
  ),
});

/** Below that layout, a client component that shows its Suspense content only once it is open. */
Object.assign(FILES, {
  "src/components/dialog.tsx": `"use client";
import { useState } from "react";
export function Dialog({ children }) {
  const [open, setOpen] = useState(false);
  return <><button id="dialog" onClick={() => setOpen(true)}>open</button>{open ? <section>{children}</section> : null}</>;
}`,
  "src/app/menu/closed/page.tsx": `import { Suspense } from "react";
import { Counter } from "../../../components/client";
import { Dialog } from "../../../components/dialog";
export const dynamic = "force-dynamic";
async function List() {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return <p>items <Counter name="item" /></p>;
}
export default async function Page() {
  return <main><Counter name="own" /><Dialog><Suspense fallback="loading"><List /></Suspense></Dialog></main>;
}`,
});

describe.each([
  ["farm dev", "development"],
  ["a production build", "production"],
] as const)("a synchronous page with an async component (%s)", (_, mode) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  beforeAll(async () => {
    app = await startBrowserApp(FILES, mode);
  }, 120_000);

  /** Clicks each button until it counts: its handler comes with hydration. */
  async function expectCounters(...names: string[]) {
    for (const name of names) {
      const button = app!.tab.locator(`#${name}`);
      await expect
        .poll(
          async () => {
            await button.click({ timeout: 1_000 });
            return Number(await button.textContent());
          },
          { message: name, timeout: 10_000 },
        )
        .toBeGreaterThan(0);
    }
  }

  it.each([
    ["outside <Suspense>", "outside", ["own", "late"]],
    ["inside <Suspense>", "inside", ["own", "late"]],
    ["in its layout", "header", ["header", "layout", "own"]],
    ["beside a component that gets a function", "function", ["shout"]],
    ["inside <Suspense> under a layout that hydrates", "under", ["layout", "own", "late"]],
  ])("hydrates with one %s", async (_, path, names) => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/${path}`, { waitUntil: "networkidle" });
    await expectCounters(...names);
  });

  it("keeps one that a layout renders inside <Suspense> for the next pages", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/menu/one`, { waitUntil: "networkidle" });
    await expectCounters("header", "layout", "own");
    for (const name of ["two", "one"]) {
      const count = Number(await tab.locator("#header").textContent());
      await tab.locator(`nav a[href="/menu/${name}"]`).click();
      await expect.poll(() => tab.locator("h1").textContent(), { timeout: 10_000 }).toBe(name);
      expect(await tab.locator("header").evaluate((e) => getComputedStyle(e).color)).toBe(
        "rgb(1, 2, 3)",
      );
      expect(await tab.locator("header, i").count()).toBe(1);
      // The layout keeps its state, and the page reads its context.
      expect(Number(await tab.locator("#header").textContent())).toBe(count);
      expect(await tab.locator("u").textContent()).toBe("dark");
      await expectCounters("header", "layout", "own");
    }
  });

  it.each(["values", "menu/values"])("passes a date, undefined and a set (/%s)", async (path) => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/${path}`, { waitUntil: "networkidle" });
    await expectCounters("values");
    expect(await tab.locator("p").textContent()).toMatch(
      /^1970-01-01T00:00:00\.000Z undefined a b\d+$/,
    );
  });

  it("hydrates with Suspense content that a client component shows later", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/menu/closed`, { waitUntil: "networkidle" });
    await expectCounters("layout", "own");
    expect(await tab.locator("section").count()).toBe(0);
    await tab.locator("#dialog").click();
    expect(await tab.locator("section p").textContent()).toBe("items 0");
    await expectCounters("item");
  });

  it("hydrates when a link opens it", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    await tab.locator('a[href="/outside"]').click();
    await expectCounters("own", "late");
  });
});
