// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/**
 * A synchronous page with a client component hydrated as one root, so its own code ran in the
 * browser, which has no request: the page did not hydrate, or showed `undefined` in place of what
 * the server read. Such a page stays on the server, and its client components hydrate as islands.
 */
const page = (read: string, value: string, jsx = `<Counter name="own" />`) => `${read}
import { Counter, Owner } from "../../components/client";
export const dynamic = "force-dynamic";
export default function Page() { return <main><p id="read">{String(${value})}</p>${jsx}</main>; }`;

const FILES: Record<string, string> = {
  "src/components/client.tsx": `"use client";
import { createContext, useContext, useState } from "react";
const OwnerContext = createContext("nobody");
export function OwnerProvider({ initial, children }) {
  const [owner, setOwner] = useState(initial);
  return (
    <OwnerContext.Provider value={owner}>
      <button id="rename" onClick={() => setOwner("grace")}>rename</button>{children}
    </OwnerContext.Provider>
  );
}
export function Owner() { return <b id="owner">{useContext(OwnerContext)}</b>; }
export function Counter({ name }) {
  const [count, setCount] = useState(0);
  return <button id={name} onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  "src/components/user.tsx": `import { getMiddlewareContext } from "@farm.js/core/middleware";
export function User() { return <i id="user">{getMiddlewareContext().get("user")}</i>; }`,
  "src/app/middleware.ts": `export function middleware(request, context) {
  context.set("user", "ada");
  context.data.set("visits", 7);
}`,
  "src/app/layout.tsx": `import { Link } from "@farm.js/core";
export default function RootLayout({ children }) {
  return <html lang="en"><body><Link href="/team/two">two</Link>{children}</body></html>;
}`,
  "src/app/page.tsx": `export default function Page() { return <main>home</main>; }`,
  "src/app/cookie/page.tsx": page(
    `import { cookies } from "@farm.js/core";`,
    `cookies().get("seen")?.value`,
  ),
  "src/app/theme/page.tsx": page(
    `import { getTheme } from "@farm.js/core/theme/server";`,
    `getTheme()`,
  ),
  "src/app/data/page.tsx": page(
    `import { getMiddlewareData } from "@farm.js/core/middleware";`,
    `getMiddlewareData().get("visits")`,
  ),
  "src/app/user/page.tsx": page(
    `import { User } from "../../components/user";`,
    `"menu"`,
    `<User /><Counter name="own" />`,
  ),
  "src/app/team/layout.tsx": `import { getMiddlewareContext } from "@farm.js/core/middleware";
import { OwnerProvider } from "../../components/client";
export default function TeamLayout({ children }) {
  return <section><OwnerProvider initial={getMiddlewareContext().get("user")}>{children}</OwnerProvider></section>;
}`,
  ...Object.fromEntries(
    ["one", "two"].map((name) => [
      `src/app/team/${name}/page.tsx`,
      page(``, `"${name}"`, `<Owner /><Counter name="own" />`).replaceAll("../../", "../../../"),
    ]),
  ),
};

describe.each([
  ["farm dev", "development"],
  ["a production build", "production"],
] as const)("a synchronous page or layout that reads the request (%s)", (_, mode) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  const errors: string[] = [];
  beforeAll(async () => {
    app = await startBrowserApp(FILES, mode, undefined, { theme: { default: "system" } });
    if (!app) return;
    app.tab.on("pageerror", (error) => errors.push(String(error)));
    await app.tab.context().addCookies([
      { name: "seen", value: "yes", url: app.origin },
      { name: "farm-theme", value: "dark", url: app.origin },
    ]);
  }, 120_000);

  const open = async (path: string) => {
    await app!.tab.goto(`${app!.origin}${path}`, { waitUntil: "networkidle" });
  };
  const text = (id: string) => app!.tab.locator(`#${id}`).textContent();
  /** Clicks until the button counts: its handler comes with hydration. */
  const expectCounter = () =>
    expect
      .poll(
        async () => {
          await app!.tab.locator("#own").click({ timeout: 1_000 });
          return Number(await text("own"));
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);

  it.each([
    ["a cookie", "/cookie", "yes"],
    ["the theme", "/theme", "dark"],
    ["middleware data", "/data", "7"],
  ])("hydrates and keeps %s on screen", async (_, path, value) => {
    if (!app) return;
    await open(path);
    await expectCounter();
    expect(await text("read")).toBe(value);
    expect(errors).toEqual([]);
  });

  it("hydrates and keeps what a server component in it read", async () => {
    if (!app) return;
    await open("/user");
    await expectCounter();
    expect(await text("user")).toBe("ada");
    expect(errors).toEqual([]);
  });

  it("keeps a layout's provider around its pages", async () => {
    if (!app) return;
    await open("/team/one");
    await expectCounter();
    expect(await text("owner")).toBe("ada");
    await app.tab.locator("#rename").click();
    await expect.poll(() => text("owner"), { timeout: 10_000 }).toBe("grace");
    await app.tab.locator('a[href="/team/two"]').click();
    await expect.poll(() => text("read"), { timeout: 10_000 }).toBe("two");
    expect(await text("owner")).toBe("grace");
    await expectCounter();
    expect(errors).toEqual([]);
  });
});
