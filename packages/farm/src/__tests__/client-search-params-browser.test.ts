// @vitest-environment node

import { expect, it } from "vitest";
import { startBrowserApp } from "./browser-app";

/**
 * Reads `searchParams` both ways: as a promise, with `use()`, and by its keys. React has a note of
 * its own in the `status` of a promise.
 */
const clientPage = (name: string) => `"use client";
import { use, useState } from "react";
export default function Page({ params, searchParams }) {
  const { q } = use(searchParams);
  const [count, setCount] = useState(0);
  return <button name="${name}" onClick={() => setCount(count + 1)}>{[params.id, q, searchParams.q, searchParams.status, count].join(" ")}</button>;
}`;

const FILES = {
  "src/app/layout.tsx": `import { Link } from "@farm.js/core/client";
export default function RootLayout({ children }) {
  return <html lang="en"><body><Link href="/items/2?q=two&status=open">items</Link>{children}</body></html>;
}`,
  "src/app/page.tsx": `export default function Page() { return <h1>home</h1>; }`,
  "src/app/items/layout.tsx": `export default function Layout({ children, side }) {
  return <main>{children}{side}</main>;
}`,
  "src/app/items/[id]/page.tsx": clientPage("page"),
  "src/app/items/@side/[id]/page.tsx": clientPage("slot"),
};

it.each(["development", "production"] as const)(
  "gives client pages and route slots searchParams that use() can read (%s)",
  async (mode) => {
    const app = await startBrowserApp(FILES, mode);
    if (!app) return;
    const { tab, origin, documents } = app;
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const text = (name: string) => tab.locator(`button[name="${name}"]`).innerText();
    const check = async (shown: string) => {
      for (const name of ["page", "slot"]) {
        await expect.poll(() => text(name), { timeout: 10_000 }).toBe(`${shown} 0`);
        await tab.locator(`button[name="${name}"]`).click();
        await expect.poll(() => text(name), { timeout: 10_000 }).toBe(`${shown} 1`);
      }
    };

    await tab.goto(`${origin}/items/1?q=one&status=open`, { waitUntil: "load" });
    await check("1 one one open");
    await tab.goto(`${origin}/`, { waitUntil: "load" });
    documents.length = 0;
    await tab.getByRole("link", { name: "items" }).click();
    await check("2 two two open");
    expect(documents).toEqual([]);
    expect(errors).toEqual([]);
  },
  120_000,
);
