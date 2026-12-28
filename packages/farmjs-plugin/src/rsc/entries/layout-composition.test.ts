import React from "react";
import { expect, it } from "vitest";
import type { EntryContext } from "../types.js";
import { generateRscEntry } from "./rsc.js";

const context: EntryContext = {
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  actionsEnabled: false,
  serverActions: { allowedOrigins: [], bodySizeLimit: 1000 },
  deploymentId: "layouts",
  debug: false,
};
const entry = generateRscEntry(context);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

it("retains a layout module reused at more than one ancestor", () => {
  const start = entry.indexOf("function getRouteModules(");
  const end = entry.indexOf("\n}\n\n/**\n * Main request handler", start) + 2;
  const shared = { default: () => null };
  const getLayouts = new Function(
    "layouts",
    `${entry.slice(start, end)}; return getLayoutModules;`,
  )({ "/layout.tsx": shared, "/team/layout.tsx": shared });
  expect(getLayouts("/team/page.tsx")).toEqual([shared, shared]);
});

const keysStart = entry.indexOf("function keyFarmSegment(");
const keysEnd = entry.indexOf("\n}\n", entry.indexOf("function keyFarmLayout(", keysStart)) + 3;

/** The keyed content of a segment, as the entry wraps a page or a layout. */
function unwrap(element: React.ReactElement<any>, key: string) {
  expect([element.type, element.key]).toEqual([React.Fragment, key]);
  return element.props.children;
}

function compose(
  modules: unknown[],
  page: unknown,
  props = {
    params: { id: "1" },
    searchParams: { tag: ["a", "b"] },
    middlewareData: { role: "reader" },
  },
  documentLayouts: unknown[] = [],
) {
  const start = entry.indexOf("const LayoutModules = getLayoutModules(pattern);");
  const end = entry.indexOf("const configuredRoutesDir =", start);
  const renderStart = entry.indexOf("// Render layout");
  const renderEnd = entry.indexOf("// A root layout that renders <html>", renderStart);
  const files = ["/layout.tsx", "/team/layout.tsx"];
  return new AsyncFunction(
    "React",
    "farmLayoutFiles",
    "farmDocumentLayoutModules",
    "pattern",
    "getLayoutModules",
    "h",
    "pageContent",
    "pageProps",
    `${entry.slice(keysStart, keysEnd)}\n${entry.slice(start, end)}\n${entry.slice(renderStart, renderEnd)}; return layoutContent;`,
  )(
    React,
    new Map(modules.map((module, index) => [module, files[index]])),
    new Set(documentLayouts),
    "/team/page.tsx",
    () => modules,
    React.createElement,
    page,
    props,
  );
}

it("wraps the page with every root-to-leaf layout and passes only the layout props contract", async () => {
  const Root = () => null;
  const Nested = () => null;
  const page = React.createElement("main", null, "page");
  const root = unwrap(await compose([{ default: Root }, { default: Nested }], page), "/layout.tsx");
  const nested = unwrap(root.props.children, "/team/layout.tsx");
  expect(root.type).toBe(Root);
  expect(nested.type).toBe(Nested);
  expect(unwrap(nested.props.children, "/team/page.tsx")).toBe(page);
  expect(root.props.params).toEqual({ id: "1" });
  expect(nested.props.params).toEqual({ id: "1" });
  expect(root.props).not.toHaveProperty("searchParams");
  expect(root.props).not.toHaveProperty("middlewareData");
});

it("preserves the page without introducing a layout when no layout exists", async () => {
  const page = React.createElement("main");
  expect(unwrap(await compose([], page), "/team/page.tsx")).toBe(page);
});

it("composes native async parent layouts around synchronous children", async () => {
  const Nested = () => null;
  async function Root({ children, params }: any) {
    return React.createElement("section", { "data-id": params.id }, children);
  }
  const root = unwrap(
    await compose([{ default: Root }, { default: Nested }], "page"),
    "/layout.tsx",
  );
  expect(root.type).toBe("section");
  expect(root.props["data-id"]).toBe("1");
  expect(unwrap(root.props.children, "/team/layout.tsx").type).toBe(Nested);
});

it("leaves a root layout that renders the document without a key", async () => {
  const layout = { default: () => null };
  const root = await compose([layout], "page", undefined, [layout]);
  expect(root.type).toBe(layout.default);
  expect(unwrap(root.props.children, "/team/page.tsx")).toBe("page");
});

it("links the app's public favicon in the document it adds around a page", () => {
  const icon = (source: string) =>
    /renderedHead\.hasFavicon \? null : (h\(.*\)),/.exec(source)?.[1];
  expect(icon(entry)).toBe(`h('link', { rel: 'icon', href: "data:," })`);
  expect(icon(generateRscEntry({ ...context, publicFavicon: "/favicon.ico" }))).toBe(
    `h('link', { rel: 'icon', href: "/favicon.ico" })`,
  );
});
