// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/**
 * A layout gives its pages a client provider: `<Session>{children}</Session>`. Pages read its
 * context only below it in its React root, so the layout and its pages hydrate as one.
 */
const page = (name: string, before = "", how = "") => `${before}
import { Visits } from "${name === "nested" ? "../../../" : "../../"}components/session";
export default ${how}function Page() { return <main><h1>${name}</h1><Visits /></main>; }`;

const files = (asyncLayout: boolean) => ({
  "src/app/layout.tsx": `import { Session } from "../components/session";
async function getUser() { return { name: "Ada" }; }
export default ${asyncLayout ? "async " : ""}function RootLayout({ children }) {
  const user = ${asyncLayout ? "await getUser()" : '{ name: "Ada" }'};
  return <html lang="en"><body>
    <nav>{["server", "waits", "client", "shop/nested"].map((to) => <a key={to} href={"/" + to}>{to}</a>)}</nav>
    <Session user={user}>{children}</Session>
  </body></html>;
}`,
  "src/components/session.tsx": `"use client";
import { createContext, useContext, useState } from "react";
const Context = createContext(null);
export function Session({ user, children }) {
  const [visits, setVisits] = useState(0);
  return <Context value={{ user, visits, setVisits }}>{children}<output>{visits}</output></Context>;
}
export function Visits() {
  const session = useContext(Context);
  if (!session) throw new Error("Visits needs a Session");
  return <button onClick={() => session.setVisits(session.visits + 1)}>{session.user.name}</button>;
}`,
  "src/app/server/page.tsx": page("server", `export const dynamic = "force-dynamic";`),
  "src/app/waits/page.tsx": page("waits", `export const dynamic = "force-dynamic";`, "async "),
  "src/app/client/page.tsx": page("client", `"use client";`),
  "src/app/shop/layout.tsx": `import { Visits } from "../../components/session";
export default async function ShopLayout({ children }) { return <section>shop {children}</section>; }`,
  "src/app/shop/nested/page.tsx": page("nested", `export const dynamic = "force-dynamic";`),
});

describe.each([
  ["an async layout in farm dev", "development", true],
  ["an async layout in a production build", "production", true],
  ["a synchronous layout in farm dev", "development", false],
  ["a synchronous layout in a production build", "production", false],
] as const)("islands mode: the provider in %s", (_, mode, asyncLayout) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  beforeAll(async () => {
    app = await startBrowserApp(files(asyncLayout), mode, true);
  }, 120_000);

  const paths = ["server", "waits", "client", "shop/nested"];

  it.each(paths)("reaches the page at /%s", async (path) => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/${path}`, { waitUntil: "networkidle" });
    await tab.locator("main button").click();
    await expect.poll(() => tab.locator("output").textContent(), { timeout: 10_000 }).toBe("1");
    expect(await tab.locator("main button").textContent()).toBe("Ada");
  });

  it("keeps its state on the way to the other pages", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/server`, { waitUntil: "networkidle" });
    let visits = 0;
    for (const path of [...paths.slice(1), "server"]) {
      await tab.locator("main button").click();
      await expect
        .poll(() => tab.locator("output").textContent(), { message: path, timeout: 10_000 })
        .toBe(String(++visits));
      await tab.locator(`a[href="/${path}"]`).click();
      await expect
        .poll(() => tab.locator("h1").textContent(), { timeout: 10_000 })
        .toBe(path.split("/").at(-1));
    }
  });
});

// A server tree cannot describe a server component that calls a hook, nor the pages inside it.
describe.each(["development", "production"] as const)("islands mode: a hook (%s)", (mode) => {
  keepBrowserApps();

  it("around the pages in a provider leaves them on the page", async () => {
    const app = await startBrowserApp(
      {
        "src/app/layout.tsx": `import { Theme } from "../components/client";
import { Section } from "../components/section";
export default function RootLayout({ children }) {
  return <html lang="en"><body>
    <a href="/second">second</a>
    <Theme><p>theme</p><Section>{children}</Section></Theme>
  </body></html>;
}`,
        "src/components/section.tsx": `import { useId } from "react";
export function Section({ children }) {
  const id = useId();
  return <section aria-labelledby={id}><h2 id={id}>section</h2>{children}</section>;
}`,
        "src/components/client.tsx": `"use client";
import { useState } from "react";
export function Theme({ children }) { return <div>{children}</div>; }
export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}`,
        ...Object.fromEntries(
          ["first", "second"].map((name) => [
            `src/app/${name}/page.tsx`,
            `import { Counter } from "../../components/client";
export const dynamic = "force-dynamic";
export default function Page() { return <main><h1>${name}</h1><Counter /></main>; }`,
          ]),
        ),
      },
      mode,
      true,
    );
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/first`, { waitUntil: "networkidle" });
    for (const name of ["first", "second"]) {
      await expect.poll(() => tab.locator("h1").textContent(), { timeout: 10_000 }).toBe(name);
      await tab.locator("main button").click();
      await expect
        .poll(() => tab.locator("main button").textContent(), { timeout: 10_000 })
        .toBe("1");
      await tab.locator('a[href="/second"]').click();
    }
  }, 120_000);
});
