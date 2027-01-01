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
export default ${asyncLayout ? "async " : ""}function RootLayout({ children, panel }) {
  const user = ${asyncLayout ? "await getUser()" : '{ name: "Ada" }'};
  return <html lang="en"><body>
    <nav>{["server", "waits", "client", "shop/nested"].map((to) => <a key={to} href={"/" + to}>{to}</a>)}</nav>
    <Session user={user}>{children}<aside>{panel}</aside></Session>
  </body></html>;
}`,
  "src/app/not-found.tsx": "export default function NotFound() { return <h1>not found</h1>; }",
  "src/app/@panel/default.tsx": "export default function Default() { return null; }",
  "src/app/@panel/server/page.tsx": "export default function Panel() { return <p>panel</p>; }",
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

const engines = [
  ["the default engine", undefined],
  ["islands mode", true],
] as const;
const modes = [
  ["farm dev", "development"],
  ["a production build", "production"],
] as const;
const layouts = [
  ["an async layout", true],
  ["a synchronous layout", false],
] as const;

describe.each(
  engines.flatMap(([engine, serverComponents]) =>
    modes.flatMap(([server, mode]) =>
      layouts.map(
        ([layout, asyncLayout]) =>
          [`${layout} (${engine}, ${server})`, mode, asyncLayout, serverComponents] as const,
      ),
    ),
  ),
)("the provider in %s", (_, mode, asyncLayout, serverComponents) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  beforeAll(async () => {
    app = await startBrowserApp(files(asyncLayout), mode, serverComponents);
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

  it("has the layout's slots after a not-found page, which has none", async () => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/missing`, { waitUntil: "networkidle" });
    expect(await tab.locator("h1").textContent()).toBe("not found");
    await tab.locator('a[href="/server"]').click();
    await expect.poll(() => tab.locator("h1").textContent(), { timeout: 10_000 }).toBe("server");
    await expect.poll(() => tab.locator("aside").textContent(), { timeout: 10_000 }).toBe("panel");
  });
});

// React cannot run these layouts in the browser, and another layout on their pages hydrates.
describe.each(modes)("an async layout beside one that hydrates (%s)", (_, mode) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  beforeAll(async () => {
    const counters = 'import { Counter } from "#/components/counter";';
    const nested = (name: string, body: string) => ({
      [`src/app/${name}/layout.tsx`]: `${counters}
import { Header } from "#/components/header";
export default ${body}`,
      [`src/app/${name}/[item]/page.tsx`]: `${counters}
export const dynamic = "force-dynamic";
export default async function Page({ params }) {
  return <main><h1>{(await params).item}</h1><Counter id="page" /></main>;
}`,
    });
    app = await startBrowserApp(
      {
        "package.json": '{ "type": "module", "imports": { "#/*": "./src/*" } }',
        "tsconfig.json": '{ "compilerOptions": { "paths": { "#/*": ["./src/*"] } } }',
        "src/app/layout.tsx": `export default async function RootLayout({ children }) {
  const name = await Promise.resolve("root");
  return <html lang="en"><body>
    <nav>{["plain/one", "plain/two", "waits/one", "waits/two"].map((to) => <a key={to} href={"/" + to}>{to}</a>)}</nav>
    <b>{name}</b>{children}
  </body></html>;
}`,
        "src/components/counter.tsx": `"use client";
import { useState } from "react";
export function Counter({ id }) {
  const [count, setCount] = useState(0);
  return <button id={id} onClick={() => setCount(count + 1)}>{count}</button>;
}`,
        "src/components/header.tsx": `export async function Header() {
  return <header>{await Promise.resolve("header")}</header>;
}`,
        ...nested(
          "plain",
          `function Plain({ children }) { return <section><Counter id="layout" />{children}</section>; }`,
        ),
        ...nested(
          "waits",
          `function Waits({ children }) { return <section><Header /><Counter id="layout" />{children}</section>; }`,
        ),
      },
      mode,
    );
  }, 120_000);

  /** Clicks a counter that hydration may not have reached, and returns what it counts then. */
  async function count(id: string) {
    const button = app!.tab.locator(`#${id}`);
    const before = Number(await button.textContent());
    await expect
      .poll(
        async () => {
          await button.click({ timeout: 1_000 });
          return Number(await button.textContent());
        },
        { message: id, timeout: 10_000 },
      )
      .toBeGreaterThan(before);
    return before;
  }

  it.each(["plain", "waits"])("keeps /%s interactive", async (area) => {
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/${area}/one`, { waitUntil: "networkidle" });
    await count("layout");
    await count("page");
    await tab.locator(`a[href="/${area}/two"]`).click();
    await expect.poll(() => tab.locator("h1").textContent(), { timeout: 10_000 }).toBe("two");
    // The layout keeps its state.
    expect(await count("layout")).toBeGreaterThan(0);
    await count("page");
    expect(await tab.locator("b").textContent()).toBe("root");
  });
});

// A tree cannot describe a client component that gets a function, nor the pages inside it.
describe.each(modes)("a layout that the browser cannot rebuild (%s)", (_, mode) => {
  keepBrowserApps();

  it("still shows each page", async () => {
    const page = (name: string) =>
      `export default function Page() { return <main><h1>${name}</h1></main>; }`;
    const app = await startBrowserApp(
      {
        "src/app/layout.tsx": `import { Theme } from "../components/theme";
export default async function RootLayout({ children }) {
  return <html lang="en"><body>
    <a href="/second">second</a><Theme format={() => "x"}>{children}</Theme>
  </body></html>;
}`,
        "src/components/theme.tsx": `"use client";
export function Theme({ children }) { return <div>{children}</div>; }`,
        "src/app/first/page.tsx": page("first"),
        "src/app/second/page.tsx": page("second"),
      },
      mode,
    );
    if (!app) return;
    const { tab, origin } = app;
    await tab.goto(`${origin}/first`, { waitUntil: "networkidle" });
    expect(await tab.locator("h1").textContent()).toBe("first");
    await tab.locator("a").click();
    await expect.poll(() => tab.locator("h1").textContent(), { timeout: 10_000 }).toBe("second");
    expect(await tab.locator("main").count()).toBe(1);
  }, 120_000);

  it("keeps the client components of its pages interactive", async () => {
    const page = (content: string) => `import { Suspense } from "react";
import { Counter } from "../../components/client";
export const dynamic = "force-dynamic";
async function Late() {
  await new Promise((resolve) => setTimeout(resolve, 120));
  return <Counter name="late" />;
}
export default async function Page() { return <main>${content}</main>; }`;
    const app = await startBrowserApp(
      {
        "src/app/layout.tsx": `import { Theme } from "../components/client";
import { Frame } from "../components/frame";
export default async function RootLayout({ children }) {
  return <html lang="en"><body><Theme format={() => "x"}><Frame>{children}</Frame></Theme></body></html>;
}`,
        "src/components/frame.tsx": `export function Frame({ children }) { return <div>{children}</div>; }`,
        "src/components/client.tsx": `"use client";
import { useState } from "react";
export function Theme({ children }) { return <div>{children}</div>; }
export function Counter({ name }) {
  const [count, setCount] = useState(0);
  return <button name={name} onClick={() => setCount(count + 1)}>{count}</button>;
}`,
        "src/app/ready/page.tsx": page(`<Counter name="ready" />`),
        "src/app/slow/page.tsx": page(
          `<Counter name="ready" /><Suspense fallback="loads"><Late /></Suspense>`,
        ),
      },
      mode,
    );
    if (!app) return;
    const { tab, origin } = app;
    for (const [path, names] of Object.entries({ ready: ["ready"], slow: ["ready", "late"] })) {
      await tab.goto(`${origin}/${path}`, { waitUntil: "networkidle" });
      for (const name of names) {
        const button = tab.locator(`button[name="${name}"]`);
        await button.click();
        await expect.poll(() => button.textContent(), { timeout: 10_000 }).toBe("1");
      }
    }
  }, 120_000);
});

describe.each(
  engines.flatMap(([engine, serverComponents]) =>
    modes.map(([server, mode]) => [`${engine}, ${server}`, mode, serverComponents] as const),
  ),
)("server components that call hooks (%s)", (_, mode, serverComponents) => {
  keepBrowserApps();

  it("keep a layout and its pages in one tree", async () => {
    const app = await startBrowserApp(
      {
        "src/app/layout.tsx": `import { Theme } from "../components/client";
import { Section } from "../components/section";
export default async function RootLayout({ children }) {
  return <html lang="en"><body>
    <a href="/second?q=two">second</a>
    <Theme><Section title="layout">{children}</Section></Theme>
  </body></html>;
}`,
        "src/components/section.tsx": `import { use, useCallback, useId, useMemo } from "react";
const load = async (name) => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  return "about " + name;
};
export function Section({ title, children }) {
  const id = useId();
  const about = use(load(title));
  const upper = useCallback((text) => text.toUpperCase(), []);
  const text = useMemo(() => upper(about), [about, upper]);
  return <section aria-labelledby={id}><h2 id={id}>{text}</h2>{children}</section>;
}`,
        "src/components/client.tsx": `"use client";
import { createContext, useContext, useState } from "react";
const Context = createContext(null);
export function Theme({ children }) {
  const [theme, setTheme] = useState("light");
  return <Context value={{ theme, toggle: () => setTheme("dark") }}>{children}</Context>;
}
export function Toggle() {
  const context = useContext(Context);
  return <button onClick={context?.toggle}>{context?.theme ?? "no theme"}</button>;
}`,
        ...Object.fromEntries(
          ["first", "second"].map((name) => [
            `src/app/${name}/page.tsx`,
            `import { use } from "react";
import { Toggle } from "../../components/client";
import { Section } from "../../components/section";
export const dynamic = "force-dynamic";
function Query({ searchParams }) { return <output>{use(searchParams).q}</output>; }
export default async function Page({ searchParams }) {
  return <Section title="${name}"><Query searchParams={searchParams} /><Toggle /></Section>;
}`,
          ]),
        ),
      },
      mode,
      serverComponents,
    );
    if (!app) return;
    const { tab, origin } = app;
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    tab.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const check = async (name: string, query: string, theme: string) => {
      const regions = [name, "layout"].map((title) =>
        tab.getByRole("region", { name: `ABOUT ${title.toUpperCase()}`, exact: true }),
      );
      for (const region of regions) await region.waitFor({ timeout: 10_000 });
      expect(await tab.locator("output").innerText()).toBe(query);
      expect(await tab.locator("button").innerText()).toBe(theme);
      // Every one has an id of its own.
      const ids = await tab.locator("h2").evaluateAll((all) => all.map(({ id }) => id));
      expect(new Set(ids).size).toBe(2);
    };
    await tab.goto(`${origin}/first?q=one`, { waitUntil: "networkidle" });
    await check("first", "one", "light");
    await tab.locator("button").click();
    await expect.poll(() => tab.locator("button").innerText(), { timeout: 10_000 }).toBe("dark");
    await tab.getByRole("link").click();
    await check("second", "two", "dark");
    expect(errors).toEqual([]);
  }, 120_000);
});

// A tree cannot describe a server component that calls another hook, nor the pages inside it.
describe.each(["development", "production"] as const)("islands mode: a context (%s)", (mode) => {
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
        "src/components/section.tsx": `import { createContext, useContext } from "react";
const Title = createContext("section");
export function Section({ children }) {
  return <section><h2>{useContext(Title)}</h2>{children}</section>;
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
