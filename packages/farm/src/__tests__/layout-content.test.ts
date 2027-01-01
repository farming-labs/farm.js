// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import { followFarmLayoutContent, type FarmLayoutContentResolver } from "../utils/layout-content";

const modules: Record<string, string> = {
  "providers.tsx": `"use client"; export function Providers({ children }) { return children; }`,
  "nav.tsx": `"use client"; export default function Nav() { return <nav />; }`,
  "frame.tsx": `import React, { useId } from "react";
import { Providers } from "./providers";
export function Frame({ children, aside }) { return <Providers>{aside}<main>{children}</main></Providers>; }
export const Panel = ({ title, body }) => <section><Providers>{title}</Providers>{body}</section>;
export function Shell(props) { return <Frame {...props} />; }
export function Plain({ children }) { return <main>{children}</main>; }
export function Titled({ children }) { const id = useId(); return <main id={id}>{children}</main>; }
export function Title({ children }) { return <h1 id={React.useId()}>x</h1>; }
export function Loop({ children, depth }) { return depth ? <Loop>{children}</Loop> : children; }`,
  "hooks.ts": `import { useId } from "react";
export const useTitle = () => "title" + useId();
export function useLocale() { return locale.getStore(); }`,
  "index.ts": `export * from "./nav";\nexport { Frame as Outer } from "./frame";\nexport * from "./providers";`,
};

function follow(
  body: string,
  imports = "",
  props = "{ children, modal, params }",
  before = "",
  resolver: Partial<FarmLayoutContentResolver> = {},
) {
  const files: Record<string, string> = {
    ...modules,
    "layout.tsx": `import { Providers } from "./providers";
import Nav from "./nav";
import { Frame, Loop, Panel, Plain, Shell, Title, Titled } from "./frame";
${imports}
export default async function Layout(${props}) { ${before} return ${body}; }`,
  };
  return followFarmLayoutContent("layout.tsx", {
    readModule: (file) => files[file] ?? null,
    isClientModule: (file) => files[file]?.startsWith('"use client"') === true,
    resolve: (_importer, specifier) =>
      specifier.startsWith(".")
        ? (["", ".tsx", ".ts", "/index.ts"]
            .map((end) => path.posix.join(specifier) + end)
            .find((file) => files[file]) ?? "index.ts")
        : null,
    isClientPackage: (_importer, specifier, name) => specifier === "theme" && name !== "version",
    ...resolver,
  });
}

const gives = (...source: Parameters<typeof follow>) => follow(...source).toClient;

describe("a layout that gives its pages to a client component", () => {
  it.each([
    ["children", `<Providers>{children}</Providers>`],
    ["children in other markup", `<Providers><main><Nav />{children}</main></Providers>`],
    ["children in the document", `<html><body><Providers>{children}</Providers></body></html>`],
    ["children as a prop", `<Providers content={children} />`],
    ["a route slot", `<><Providers>{modal}</Providers>{children}</>`],
    ["children, in some renders", `params ? <Providers>{children}</Providers> : children`],
    ["children, through a server component", `<Frame>{children}</Frame>`],
    ["children, through a server component that spreads", `<Shell>{children}</Shell>`],
  ])("finds %s", (_, body) => {
    expect(gives(body)).toBe(true);
  });

  it("follows the names that hold them", () => {
    const wrapped = "<Providers>{content}</Providers>";
    expect(gives(wrapped, "", "props", "const content = <main>{props.children}</main>;")).toBe(
      true,
    );
    expect(gives(wrapped, "", "props", "const { children: content } = props;")).toBe(true);
    expect(gives(wrapped, "", "{ params, ...content }")).toBe(true);
    expect(gives("<Providers {...props} />", "", "props")).toBe(true);
    // Only data of the layout's own.
    expect(gives(wrapped, "", "props", "const { content } = await props.params;")).toBe(false);
  });

  it("follows imports to a client component", () => {
    const barrel = (name: string) => `import { ${name} } from "./barrel";`;
    expect(gives("<Outer>{children}</Outer>", barrel("Outer"))).toBe(true);
    const namespace = `import * as Ui from "./barrel";`;
    expect(gives("<Ui.Providers>{children}</Ui.Providers>", namespace)).toBe(true);
    const theme = `import { ThemeProvider, version } from "theme";`;
    expect(gives("<ThemeProvider>{children}</ThemeProvider>", theme)).toBe(true);
    expect(gives("<version>{children}</version>", theme)).toBe(false);
  });

  it.each([
    ["renders client components beside them", `<main><Nav />{children}</main>`],
    [
      "gives a client component its params",
      `<main><Providers lang={params.lang} />{children}</main>`,
    ],
    ["gives a server component its pages", `<Plain>{children}</Plain>`],
    ["gives them to the server part of a component", `<Panel title="x" body={children} />`],
    ["renders a component that renders itself", `<Loop depth={1}>{children}</Loop>`],
    ["gives them to a component it cannot follow", `<Missing.Part>{children}</Missing.Part>`],
  ])("ignores a layout that %s", (_, body) => {
    expect(gives(body)).toBe(false);
  });

  it("finds a hook around them", () => {
    const inHooks = (...source: Parameters<typeof follow>) => follow(...source).inHooks;
    expect(inHooks("<Providers><Titled>{children}</Titled></Providers>")).toBe(true);
    expect(inHooks("<Titled><Providers>{children}</Providers></Titled>")).toBe(true);
    const id = "const id = React.useId();";
    const react = 'import * as React from "react";';
    expect(inHooks("<Providers id={id}>{children}</Providers>", react, "props", id)).toBe(true);
    // Through a hook of the app.
    const own = "const id = useTitle();";
    const hooks = 'import { useLocale, useTitle } from "./hooks";';
    expect(inHooks("<Providers id={id}>{children}</Providers>", hooks, "props", own)).toBe(true);
    // Beside them, or in a function of the app that only has a hook's name.
    expect(inHooks("<Providers><Title />{children}</Providers>")).toBe(false);
    const locale = "const lang = useLocale();";
    const localized = "<Providers lang={lang}>{children}</Providers>";
    expect(inHooks(localized, hooks, "props", locale)).toBe(false);
    // A package's server build may have another one.
    const intl = 'import { useLocale } from "intl";';
    expect(inHooks(localized, intl, "props", locale)).toBe("maybe");
  });

  it("leaves out the hooks that a tree describes", () => {
    const inHooks = (body: string, imports: string, id: string) =>
      follow(body, imports, "props", id, { describesHook: (name) => name === "useId" }).inHooks;
    const body = "<Providers id={id}>{children}</Providers>";
    const named = 'import { useId, useId as useKey, useState } from "react";';
    expect(inHooks(body, named, "const id = useId();")).toBe(false);
    expect(inHooks(body, named, "const id = useKey();")).toBe(false);
    expect(inHooks(body, named, "const [id] = useState(useId());")).toBe(true);
    const react = 'import * as React from "react";';
    expect(inHooks(body, react, "const id = React.useId();")).toBe(false);
    expect(inHooks(body, react, "const [id] = React.useState(React.useId());")).toBe(true);
    const own = 'import { useTitle } from "./hooks";';
    expect(inHooks(body, own, "const id = useTitle();")).toBe(false);
  });

  it.each([
    ["a promise of its props", "use(props.title)", false],
    ["a prop's own promise", "use(props.query.title)", false],
    ["a promise that it makes", "use(loadTitle())", false],
    ["a promise that it holds", "use(title)", false],
    ["React.use(), with a promise", "React.use(loadTitle())", false],
    ["an imported context", "use(Heading)", true],
    ["a context of its module", "use(Locale)", true],
    ["a context of a namespace", "use(contexts.Heading)", true],
    ["one of two values", "use(props.title ?? Heading)", true],
    ["React.use(), with a context", "React.use(Heading)", true],
    ["use() under another name", "useValue(Heading)", true],
    ["a promise, then a context", "use(title) + use(Heading)", true],
    [
      "a context, beside a local of that name",
      "use(Heading) + own(() => { const Heading = load(); })",
      true,
    ],
  ])("tells a promise from a context: %s", (_, read, expected) => {
    const imports = `import * as React from "react";
import { createContext, use, use as useValue } from "react";
import * as contexts from "./contexts";
import { Heading } from "./contexts";
import { loadTitle } from "./data";
const Locale = createContext("en");`;
    const content = follow(
      "<Providers id={id}>{children}</Providers>",
      imports,
      "props",
      `const title = loadTitle(); const id = ${read};`,
      { describesHook: (name) => name === "use" },
    );
    expect(content.inHooks).toBe(expected);
  });
});
