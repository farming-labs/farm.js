import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getFarmServerTreeLayoutPatterns } from "../routing/layout-selector";
import { findFarmAsyncChildren } from "../utils/async-children";
import {
  enforceFarmIsolatedHydrationRouteBudget,
  getClientModuleHydrationPlan,
  isFarmServerModulePlanUnchanged,
} from "../utils/client-component";

/** Resolves `./name` among `files`; a file that starts with `"use client"` runs in the browser. */
function find(files: Record<string, string>) {
  return findFarmAsyncChildren("page", {
    readServerModule: (file) => {
      const code = files[file];
      return code === undefined || code.startsWith('"use client"') ? null : code;
    },
    resolve: (_, specifier) => (specifier.startsWith("./") ? specifier.slice(2) : null),
  });
}

const List = `async function List() { return <ul />; }`;
const page = (jsx: string, before = "") =>
  `import { Suspense } from "react"; import { Button } from "./button"; ${before}
  export default function Page({ params }) { return <main>${jsx}</main>; }`;
const button = `"use client"; export function Button() { return <button />; }
export function Providers({ children }) { return children; }`;

describe("the async components a page renders", () => {
  it("are found in the page's module and in the ones it imports", () => {
    const certain = { certain: true, plain: false, tree: false };
    expect(find({ page: page("<List />", List) })).toEqual(certain);
    expect(find({ page: page("<List />", `const List = async () => <ul />;`) })).toEqual(certain);
    expect(
      find({
        page: page("<Row />", `import { Row } from "./row";`),
        row: `export ${List} export function Row() { return <List />; }`,
      }),
    ).toEqual(certain);
    // By name, by default, renamed, through other modules, and as a namespace's member.
    const list = `export ${List} export default List;`;
    for (const [statement, tag] of [
      ['import { List } from "./list";', "List"],
      ['import Items from "./list";', "Items"],
      ['import { List as Items } from "./list";', "Items"],
      ['import { Items } from "./index";', "Items"],
      ['import { List } from "./all";', "List"],
      ['import * as Parts from "./list";', "Parts.List"],
    ]) {
      expect(
        find({
          page: page(`<${tag} />`, statement),
          list,
          index: `export { List as Items } from "./list";`,
          all: `export * from "./button"; export * from "./list";`,
          button,
        }),
        statement,
      ).toEqual(certain);
    }
    expect(
      find({
        page: page("<List />", `import { cache } from "react"; const List = cache(${List});`),
      }),
    ).toEqual(certain);
  });

  it("are not the async functions a page only calls, imports or exports", () => {
    expect(
      find({ page: page("<Button />", `async function load() {} export ${List}`) }),
    ).toBeNull();
    expect(
      find({ page: page("<Button />", `import { List } from "./list";`), list: `export ${List}` }),
    ).toBeNull();
    // A client component's own async functions run in the browser.
    expect(
      find({ page: page("<Button />"), button: `${button} async function save() {}` }),
    ).toBeNull();
    // Modules that export each other's names.
    expect(
      find({
        page: page("<Loop />", `import { Loop } from "./a";`),
        a: `export { Loop } from "./b";`,
        b: `export { Loop } from "./a";`,
      }),
    ).toBeNull();
  });

  it("may not be there, or are inside another component", () => {
    for (const jsx of [
      "<Suspense fallback={<i />}><List /></Suspense>",
      "{params.id ? <List /> : null}",
      "{params.id && <List />}",
      "{[1].map((id) => <List key={id} />)}",
      "<Button icon={<List />} />",
      "<Part />",
      "<Early />",
    ]) {
      const before = `${List} function Part({ on }) { if (!on) return null; return <List />; }
        function Early() { const list = <List />; return Math.random() > 1 ? list : null; }`;
      expect(find({ page: page(jsx, before), button }), jsx).toMatchObject({ certain: false });
    }
  });

  it("tell whether the rest of the page works from data alone", () => {
    const suspended = "<Suspense><List /></Suspense>";
    const plain = (jsx: string, before = "", files: Record<string, string> = {}) =>
      find({ page: page(jsx + suspended, List + before), button, ...files })?.plain;

    for (const jsx of [
      "<Button />",
      '<Button id={params.id} label="Buy" options={{ size: 1 }}>Buy</Button>',
      "<Button at={format(params.at)} />",
      "{params.items.map((item) => <Button key={item.id} id={item.id} />)}",
      '<form action="/search"><input name="q" /></form>',
    ]) {
      expect(plain(jsx), jsx).toBe(true);
    }
    for (const jsx of [
      "<Button onPick={() => 1} />",
      "<Button onPick={pick} />",
      "<Button onPick={pick.bind(null, 1)} />",
      "<Button icon={<i />} />",
      "<Button><i /></Button>",
      "<Button {...params} />",
      "<Button items={items} />",
      "<button onClick={pick}>Pick</button>",
      "<form action={save} />",
      "<Counter />",
      "{renderButton()}",
    ]) {
      const before = `import { items } from "./items"; import { useState } from "react";
        function pick() {} function save() {}
        function Counter() { const [count] = useState(0); return <b>{count}</b>; }
        function renderButton() { return <Button onPick={pick} />; }`;
      expect(plain(jsx, before), jsx).toBe(false);
    }
  });

  it("tell it of props that go through a server component", () => {
    const card = `import { Button } from "./button";
      export function Card({ product, children }) { return <p><Button id={product.id} />{children}</p>; }`;
    const plain = (jsx: string) =>
      find({
        page: page(`${jsx}<Suspense><List /></Suspense>`, `import { Card } from "./card"; ${List}`),
        card,
        button,
      })?.plain;
    expect(plain("<Card product={{ id: 1 }} />")).toBe(true);
    expect(plain("<Card product={{ id: () => 1 }} />")).toBe(false);
    // A layout wraps content that is not data.
    expect(
      find({
        page: `import { Button } from "./button"; import { Suspense } from "react"; ${List}
          export default function Layout({ children }) {
            return <><Suspense><List /></Suspense><Button>{children}</Button></>;
          }`,
        button,
      }),
    ).toEqual({ certain: false, plain: false, tree: true });
  });

  it("tell whether a server tree can hold the rest of a layout", () => {
    const tree = (jsx: string, before = "") =>
      find({
        page: `import { createContext, createElement, Suspense, useState } from "react";
          import { Link } from "@farm.js/core/client"; import { Toaster } from "toaster";
          import { Button, Providers } from "./button"; import { items } from "./items"; ${before}
          ${List}
          const links = [{ id: 1, label: "One" }, { id: 2, label: "Two" }];
          const client = new Client();
          const Theme = createContext("light");
          function Counter() { const [count] = useState(0); return <b>{count}</b>; }
          function Shell({ title, children }) {
            return <Providers title={title}><h1>{title}</h1>{children}</Providers>;
          }
          export default function Layout({ children, ...rest }) {
            return <html><body>${jsx}<Suspense><List /></Suspense></body></html>;
          }`,
        button,
      })?.tree;

    for (const jsx of [
      "{children}",
      "<Providers>{children}</Providers>",
      '<Providers theme="dark" size={-1} on options={{ tags: ["a"], id: process.env.ID }} />',
      "<Providers icon={<i />} label={`Hi ${items}`}><header /><Suspense><List /></Suspense>{children}</Providers>",
      "<nav>{links.map((link) => <Button key={link.id} id={link.id}>{link.label}</Button>)}</nav>",
      "<nav>{links.map(({ id, label }) => <Button key={id}>{label}</Button>)}</nav>",
      "{items.map((item) => <Link key={item.href} href={item.href}>{item.label}</Link>)}",
      '<Shell title="Shop">{children}</Shell>',
      "<Providers>{items.open && <i />}</Providers>",
      "<footer>© {new Date().getFullYear()}</footer>",
    ]) {
      expect(tree(jsx), jsx).toBe(true);
    }
    for (const jsx of [
      // Its own code in the browser.
      "<button onClick={() => 1} />",
      "<Counter />",
      '{typeof window === "undefined" ? null : <i />}',
      // Props that are not data, or may not be.
      "<Button onPick={() => 1} />",
      "<Providers client={client}>{children}</Providers>",
      "<Providers client={new Client()}>{children}</Providers>",
      "<Providers session={getSession()}>{children}</Providers>",
      "<Providers items={items}>{children}</Providers>",
      "<Providers items={items || []}>{children}</Providers>",
      "<Providers {...rest}>{children}</Providers>",
      "<Shell title={getTitle()}>{children}</Shell>",
      "<Link href={items[0].href} onClick={() => 1}>One</Link>",
      // Components that a tree does not hold.
      "<Toaster />",
      '<Theme value="dark">{children}</Theme>',
      "{createElement(Button, { client })}",
    ]) {
      expect(tree(jsx), jsx).toBe(false);
    }
  });
});

describe("the hydration plan of a page that renders an async component", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });
  function plan(source: string, options = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-async-children-"));
    roots.push(root);
    const file = path.join(root, "src/app/page.tsx");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(path.join(root, "src/app/button.tsx"), button);
    fs.writeFileSync(file, source);
    return getClientModuleHydrationPlan(file, root, "off", { asyncOwnerIslands: true, ...options });
  }

  it("hydrates its client components on their own", () => {
    const islands = plan(page("<Button onPick={() => 1} /><List />", List));
    expect(islands).toMatchObject({
      shouldHydrate: false,
      hasIsolatedClientBoundaries: true,
      asyncOwnerIslands: true,
      legacyShouldHydrate: false,
    });
    expect(
      islands.isolatedBoundaries.map((boundary) => path.basename(boundary.modulePath)),
    ).toEqual(["button.tsx"]);
  });

  it("makes the element around a component that cannot be an island the island", () => {
    const islands = plan(page("<select><Button /></select><List />", List));
    expect(islands).toMatchObject({ shouldHydrate: false, hasIsolatedClientBoundaries: true });
    expect(
      islands.isolatedBoundaries.map((boundary) => path.basename(boundary.modulePath)).sort(),
    ).toEqual(["__island-container.tsx", "button.tsx"]);
  });

  it("stays as it is where that would take something away", () => {
    const suspended = "<Suspense><List /></Suspense>";
    expect(plan(page(`<Button onPick={() => 1} />${suspended}`, List))).toMatchObject({
      shouldHydrate: true,
      hasIsolatedClientBoundaries: false,
    });
    expect(plan(page("<Button />"))).toMatchObject({ shouldHydrate: true });
    expect(plan(page("<List />", `${List} export const hydrate = true;`))).toMatchObject({
      shouldHydrate: true,
    });
  });

  it("leaves a layout to its server tree in islands mode", () => {
    const layout = plan(page("<Button /><List />", List), { serverTreeLayouts: true });
    expect(layout).toMatchObject({ serverTreeLayout: true, shouldHydrate: true });
    expect(layout.asyncOwnerIslands).toBeUndefined();
  });

  it("goes back to one root below a layout that hydrates whole, unless that never works", () => {
    const below = (source: string) => {
      const metadata = plan(source);
      const owner = { ...metadata, shouldHydrate: true, hasIsolatedClientBoundaries: false };
      const layouts = [
        { pattern: "/", depth: 0, metadata: owner },
        { pattern: "/shop", depth: 1, metadata },
      ];
      enforceFarmIsolatedHydrationRouteBudget(layouts, [], () => true);
      return metadata;
    };
    expect(below(page("<Button /><Suspense><List /></Suspense>", List))).toMatchObject({
      shouldHydrate: true,
      hasIsolatedClientBoundaries: false,
    });
    const never = below(page("<Button /><List />", List));
    expect(never).toMatchObject({ shouldHydrate: false, suppressedAsyncHydration: true });
  });

  describe("of a layout that React cannot run in the browser", () => {
    const layout = (jsx: string, before = "", how = "async ") => `
${before}
import { Button, Providers } from "./button";
export default ${how}function Layout({ children }) { return <main>${jsx}</main>; }`;
    const planLayout = (source: string) => plan(source, { layout: true });
    const suspended = `import { Suspense } from "react"; ${List}`;

    it("rebuilds it from a server tree around the pages that it gives a provider", () => {
      for (const source of [
        layout("<Providers>{children}</Providers>"),
        layout("<List /><Providers>{children}</Providers>", List, ""),
        // React shows the fallback for good when it renders the layout for the next page.
        layout("<Suspense><List /></Suspense><Providers>{children}</Providers>", suspended, ""),
        layout("<Providers><Suspense><List /></Suspense>{children}</Providers>", suspended, ""),
        layout("<Button><b /></Button><Suspense><List /></Suspense>{children}", suspended, ""),
        layout("<Providers id={useId()}>{children}</Providers>", 'import { useId } from "react";'),
      ]) {
        const metadata = planLayout(source);
        expect(metadata, source).toMatchObject({
          runsOnServer: true,
          serverTreeLayout: true,
          shouldHydrate: true,
          islandStrategy: "load",
          hasIsolatedClientBoundaries: false,
        });
        expect(metadata.isolatedBoundaries).toHaveLength(1);
        expect(metadata.asyncOwnerIslands).toBeUndefined();
      }
    });

    it("keeps its client components as islands beside the pages, or in a component with a hook", () => {
      const useLocale =
        'import { use, useContext } from "react"; import { Locale } from "./locale";';
      for (const source of [
        layout("<Button />{children}"),
        layout("<Button /><Suspense><List /></Suspense>{children}", suspended, ""),
        layout("<Providers lang={useContext(Locale)}>{children}</Providers>", useLocale),
        layout("<Providers lang={use(Locale)}>{children}</Providers>", useLocale),
      ]) {
        expect(planLayout(source), source).toMatchObject({
          runsOnServer: true,
          shouldHydrate: false,
          hasIsolatedClientBoundaries: true,
        });
      }
    });

    it("leaves it whole when it is synchronous and a tree may lose a part of it", () => {
      for (const jsx of [
        "<Providers pick={() => 1}><Suspense><List /></Suspense>{children}</Providers>",
        "<div onClick={() => 1}><Suspense><List /></Suspense></div><Providers>{children}</Providers>",
      ]) {
        const metadata = planLayout(layout(jsx, suspended, ""));
        expect(metadata, jsx).toMatchObject({ shouldHydrate: true, isolatedBoundaries: [] });
        expect(metadata.serverTreeLayout, jsx).toBeUndefined();
        expect(metadata.runsOnServer, jsx).toBeUndefined();
      }
    });

    it("rebuilds it from a server tree where another layout hydrates its pages", () => {
      const islands = planLayout(layout("<Button />{children}"));
      const provider = planLayout(layout("<Providers>{children}</Providers>", "", ""));
      expect(provider).toMatchObject({ shouldHydrate: true });
      expect(provider.runsOnServer).toBeUndefined();
      const plain = planLayout(layout("{children}"));
      expect(plain).toMatchObject({ runsOnServer: true, shouldHydrate: false });

      const entries = [
        { pattern: "/", depth: 0, metadata: provider },
        { pattern: "/shop", depth: 1, metadata: islands },
      ];
      enforceFarmIsolatedHydrationRouteBudget(entries, [], () => true);
      expect(islands).toMatchObject({ shouldHydrate: true, serverTreeLayout: true });
      const patterns = (...layouts: Array<[string, ReturnType<typeof plan>]>) => [
        ...getFarmServerTreeLayoutPatterns(
          layouts.map(([pattern, metadata]) => ({ pattern, ...metadata })),
          false,
        ),
      ];
      expect(patterns(["/", provider], ["/shop", islands])).toEqual(["/shop"]);
      // Above the one that hydrates too, but not where none does.
      expect(patterns(["/", plain], ["/shop", provider])).toEqual(["/"]);
      expect(patterns(["/", plain], ["/shop", plain])).toEqual([]);
      // React cannot run its async component there, for the next page.
      const waits = planLayout(layout("<Suspense><List /></Suspense>{children}", suspended, ""));
      expect(patterns(["/", waits], ["/shop", provider])).toEqual(["/"]);
      // A layout that can run in the browser keeps its module.
      const sync = planLayout(layout("{children}", "", ""));
      expect(patterns(["/", sync], ["/shop", provider])).toEqual([]);
    });
  });

  it("is made again when an edit adds or moves an async component", () => {
    const file = path.join(os.tmpdir(), "page.tsx");
    const changes = (before: string, after: string) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-async-children-"));
      roots.push(root);
      const edited = path.join(root, path.basename(file));
      fs.writeFileSync(edited, after);
      return !isFarmServerModulePlanUnchanged(edited, before);
    };
    const sync = `function List() { return <ul />; }`;
    expect(changes(page("<List />", sync), page("<List />", List))).toBe(true);
    expect(changes(page("<List />", List), page("<Suspense><List /></Suspense>", List))).toBe(true);
    expect(changes(page("<List />Old", List), page("<List />New", List))).toBe(false);
  });
});
