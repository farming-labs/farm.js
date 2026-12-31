// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/**
 * A `lazy()` component is server HTML until its code has loaded, below a root that hydrated before
 * it. A click on one of its buttons in that time was lost, and its form posted without the client.
 */
const FILES = {
  "src/app/layout.tsx": `export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}`,
  "src/components/ready.tsx": `import { useState } from "react";
export function Ready() {
  const [count, setCount] = useState(0);
  return <button id="ready" onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  "src/components/box.tsx": `"use client";
import { lazy, Suspense } from "react";
import { Ready } from "./ready";
export const island = "load";
const Part = lazy(() => import("./part"));
export function Box() {
  return (
    <section>
      <Ready />
      <Suspense fallback={<p>loading</p>}><Part /></Suspense>
    </section>
  );
}`,
  "src/components/part.tsx": `import { useState } from "react";
export default function Part() {
  const [count, setCount] = useState(0);
  const [sent, setSent] = useState(0);
  const send = (event) => { event.preventDefault(); setSent(sent + 1); };
  return (
    <div data-code="slow-module">
      <button id="count" onClick={() => setCount((value) => value + 1)}>{count}</button>
      <form onSubmit={send}><input id="name" name="name" /><output>{sent}</output></form>
    </div>
  );
}`,
  "src/app/islands/page.tsx": `import { Box } from "../../components/box";
export const dynamic = "force-dynamic";
export default function Page() { return <main><Box /></main>; }`,
  "src/app/client/page.tsx": `"use client";
import { Box } from "../../components/box";
export default function Page() { return <main><Box /></main>; }`,
  // A server page with a boundary of its own, below a layout that hydrates.
  "src/app/desk/layout.tsx": `"use client";
import { Ready } from "../../components/ready";
export default function DeskLayout({ children }) { return <section><Ready />{children}</section>; }`,
  "src/app/desk/page.tsx": `import { Suspense } from "react";
export const dynamic = "force-dynamic";
async function Search() {
  await new Promise((resolve) => setTimeout(resolve, 20));
  return <form action="/islands"><button id="search">Search</button></form>;
}
export default function Page() { return <main><Suspense fallback={<p>loading</p>}><Search /></Suspense></main>; }`,
};

describe.each([
  ["farm dev", "development", undefined],
  ["farm dev, islands mode", "development", true],
  ["a production build", "production", undefined],
  ["a production build, islands mode", "production", true],
] as const)("a part of a page whose code loads late (%s)", (_, mode, serverComponents) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  beforeAll(async () => {
    app = await startBrowserApp(FILES, mode, serverComponents);
  }, 120_000);

  async function open(pathname: string) {
    const { tab, origin, documents } = app!;
    await tab.unrouteAll({ behavior: "ignoreErrors" });
    tab.setDefaultTimeout(5_000);
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await tab.route("**/*", async (route) => {
      if (route.request().resourceType() !== "script") return route.fallback();
      const response = await route.fetch().catch(() => null);
      if (response && (await response.text()).includes("slow-module")) await released;
      await route.fallback();
    });
    await tab.goto(origin + pathname, { waitUntil: "commit" });
    // The root around the part works before the part does.
    await expect
      .poll(
        async () => {
          await tab.locator("#ready").click({ timeout: 1_000 });
          return Number(await tab.locator("#ready").innerText());
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
    documents.length = 0;
    return { tab, documents, release };
  }

  it.each(["/islands", "/client"])(
    "gets the clicks and the form sent meanwhile: %s",
    async (path) => {
      if (!app) return;
      const { tab, documents, release } = await open(path);
      await tab.locator("#count").click();
      await tab.locator("#count").click();
      await tab.locator("#name").press("Enter");
      await tab.locator("#name").press("Enter");
      release();
      await expect.poll(() => tab.locator("#count").innerText(), { timeout: 10_000 }).toBe("2");
      await expect.poll(() => tab.locator("output").innerText()).toBe("1");
      await tab.locator("#count").click();
      await expect.poll(() => tab.locator("#count").innerText()).toBe("3");
      expect(documents).toEqual([]);
    },
  );

  it("leaves the server's own form alone", async () => {
    if (!app) return;
    const { tab, release } = await open("/desk");
    release();
    await tab.locator("#search").click();
    await tab.waitForURL((url) => url.pathname === "/islands", { timeout: 5_000 });
  });
});
