// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/**
 * A client component in a position that cannot hold `<f-island>`, on an async page of the default
 * engine: the element around it is the island (`islands-containers.ts`).
 */
const page = (imports: string, body: string, declaration = "async function") =>
  `${imports}
export const dynamic = "force-dynamic";
export default ${declaration} Page() { return <main>${body}</main>; }`;
const CLIENT = `import { Dot, Item, Option, Row } from "../../components/client";`;

const FILES: Record<string, string> = {
  "src/app/layout.tsx": `import { Link } from "@farm.js/core/client";
export default function RootLayout({ children }) {
  return <html lang="en"><body><Link href="/rows">rows</Link>{children}</body></html>;
}`,
  "src/components/client.tsx": `"use client";
import { useState } from "react";
const useCount = () => {
  const [count, setCount] = useState(0);
  return { "data-count": count, onClick: () => setCount(count + 1) };
};
export const Row = ({ name, children }) => <tr {...useCount()}><td>{name}</td>{children}</tr>;
export const Item = ({ name }) => <li {...useCount()}>{name}</li>;
export const Option = ({ name }) => {
  const [value] = useState(name);
  return <option value={value} data-ready={typeof window === "object" ? "" : undefined} suppressHydrationWarning>{value}</option>;
};
export const Like = ({ name }) => <button {...useCount()}>{name}</button>;
export const Dot = () => <circle r="4" cx="5" cy="5" {...useCount()} />;`,
  "src/components/server.tsx": `import { cloneElement } from "react";
import { Like, Row } from "./client";
export function OrderRow({ name }) {
  return <tr><td>{name}</td><td><Like name={name} /></td></tr>;
}
export function Rows({ names }) {
  return names.map((name) => <Row key={name} name={name}><td>server {name}</td></Row>);
}
export async function LateRow() {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return <Row name="late" />;
}
export function Slot({ children, ...props }) {
  return cloneElement(children, { ...props, ...children.props });
}`,
  // shadcn/ui's table without `"use client"`, as its releases for Tailwind v3 have it.
  "src/components/table.tsx": `import { forwardRef } from "react";
export const Table = forwardRef(({ className, ...props }, ref) => (
  <div className="scroll"><table ref={ref} className={className} {...props} /></div>
));
export const TableBody = forwardRef(({ className, ...props }, ref) => (
  <tbody ref={ref} className={className} {...props} />
));
export const TableRow = (props) => <tr {...props} />;
export const TableCell = ({ children, ...props }) => <td {...props}>{children}</td>;`,
  "src/app/page.tsx": page("", "<h1>start</h1>"),
  "src/app/rows/page.tsx": page(
    `import { Rows } from "../../components/server";`,
    `<table><thead><tr><th>name</th></tr></thead><tbody><Rows names={["a", "b"]} /></tbody></table>`,
  ),
  "src/app/late/page.tsx": page(
    `import { Suspense } from "react";
import { LateRow } from "../../components/server";
${CLIENT}`,
    `<table><tbody><Row name="first" /><Suspense fallback={<tr><td>wait</td></tr>}><LateRow /></Suspense></tbody></table>`,
  ),
  "src/app/lists/page.tsx": page(
    CLIENT,
    `{["x", "y"].map((list) => <ul key={list} id={list}><li>server</li><Item name={list} /></ul>)}`,
  ),
  // The page's own component and variable hold the client components.
  "src/app/own/page.tsx": page(
    `${CLIENT}
const Line = ({ name }) => <Row name={name} />;`,
    `<table><tbody>{rows}<Line name="c" /></tbody></table>`,
  ).replace(
    "return",
    `const rows = ["a", "b"].map((name) => <Row key={name} name={name} />); return`,
  ),
  "src/app/cells/page.tsx": page(
    `import { OrderRow } from "../../components/server";`,
    `<table><tbody>{["a", "b"].map((name) => <OrderRow key={name} name={name} />)}</tbody></table>`,
  ),
  ...Object.fromEntries(
    [
      ["parts", `<Row key={name} name={name} />`],
      ["part-cells", "<TableRow key={name}><TableCell><Like name={name} /></TableCell></TableRow>"],
    ].map(([path, row]) => [
      `src/app/${path}/page.tsx`,
      page(
        `import { Table, TableBody, TableCell, TableRow } from "../../components/table";
import { Like, Row } from "../../components/client";`,
        `<Table><TableBody>{["a", "b"].map((name) => ${row})}</TableBody></Table>`,
      ),
    ]),
  ),
  "src/app/shapes/page.tsx": page(
    CLIENT,
    `<svg width="10" height="10"><rect width="1" height="1" /><g><Dot /></g></svg>`,
  ),
  "src/app/options/page.tsx": page(
    CLIENT,
    `<select defaultValue="two"><option>one</option><Option name="two" /></select>`,
  ),
  // The parent gives its props to its child: they belong to the list, on both kinds of page.
  ...Object.fromEntries(
    (["async function", "function"] as const).map((declaration) => [
      `src/app/${declaration === "function" ? "sync-slot" : "slot"}/page.tsx`,
      page(
        `import { Slot } from "../../components/server";
${CLIENT}`,
        `<Slot id="slot"><ul className="own"><Item name="x" /></ul></Slot>`,
        declaration,
      ),
    ]),
  ),
};

describe.each([
  ["farm dev", "development"],
  ["a production build", "production"],
] as const)("client components inside tables, lists, selects and SVG (%s)", (_, mode) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  const problems: string[] = [];
  beforeAll(async () => {
    app = await startBrowserApp(FILES, mode);
    app?.tab.on("pageerror", (error) => problems.push(error.message));
    app?.tab.on("console", (message) => {
      if (message.type() === "error") problems.push(message.text());
    });
  }, 120_000);

  /** Clicks each element until it counts, then expects no other element of its kind. */
  async function expectInteractive(selector: string, count: number) {
    const elements = app!.tab.locator(selector);
    await expect.poll(() => elements.count(), { timeout: 10_000 }).toBe(count);
    for (let index = 0; index < count; index++) {
      const element = elements.nth(index);
      await expect
        .poll(
          async () => {
            await element.click();
            return Number(await element.getAttribute("data-count"));
          },
          { timeout: 10_000 },
        )
        .toBeGreaterThan(0);
    }
    expect(await elements.count()).toBe(count);
  }

  it.each([
    ["rows", "table > tbody > tr", 2],
    ["late", "table > tbody > tr", 2],
    ["lists", "ul > li:nth-child(2)", 2],
    ["own", "table > tbody > tr", 3],
    // A cell takes any content: each button is an island of its own, and the table is not.
    ["cells", "table > tbody > tr > td > f-island > button", 2],
    // Server components render the table and its parts.
    ["parts", "table > tbody > tr", 2],
    ["part-cells", "table > tbody > tr > td > f-island > button", 2],
    ["shapes", "svg > g > circle", 1],
    ["slot", "#slot.own > li", 1],
    ["sync-slot", "#slot.own > li", 1],
  ])("hydrates them where they are (/%s)", async (path, selector, count) => {
    if (!app) return;
    problems.length = 0;
    await app.tab.goto(`${app.origin}/${path}`, { waitUntil: "networkidle" });
    await expectInteractive(selector, count);
    expect(problems).toEqual([]);
  });

  it("keeps the options of a select", async () => {
    if (!app) return;
    await app.tab.goto(`${app.origin}/options`, { waitUntil: "networkidle" });
    expect(await app.tab.locator("select > option").allTextContents()).toEqual(["one", "two"]);
    expect(await app.tab.inputValue("select")).toBe("two");
    await expect
      .poll(() => app!.tab.locator("f-island[hydrated], f-island[data-farm-hydrated]").count(), {
        timeout: 10_000,
      })
      .toBe(1);
  });

  it("hydrates them on a page that a link opens", async () => {
    if (!app) return;
    await app.tab.goto(app.origin, { waitUntil: "networkidle" });
    await app.tab.click('a[href="/rows"]');
    await expectInteractive("table > tbody > tr", 2);
  });
});
