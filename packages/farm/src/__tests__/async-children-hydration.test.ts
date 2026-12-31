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

const FILES = {
  "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body><a href="/outside">outside</a>{children}</body></html>;
}`,
  "src/components/client.tsx": `"use client";
import { useState } from "react";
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

  it("hydrates when a link opens it", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/start`, { waitUntil: "networkidle" });
    await tab.locator('a[href="/outside"]').click();
    await expectCounters("own", "late");
  });
});
