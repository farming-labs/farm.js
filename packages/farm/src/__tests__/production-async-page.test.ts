import fs from "fs";
import path from "path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isReactRenderer, REACT_RENDERER } from "../renderer";

// The production renderer is emitted as a template literal, so extract the
// generated renderPageElement block and execute it against stub components to
// verify how the shipped handler treats sync vs async pages.

const universalBuildPath = path.join(process.cwd(), "src", "nitro", "universal-build.ts");
const nitroIndexPath = path.join(process.cwd(), "src", "nitro", "index.ts");

function extractRenderPageElement(source: string): string {
  const start = source.indexOf("const renderPageElement = async () => {");
  const endMarker =
    "return renderFarmElement(ReactDOMServer, wrappedElement, route.pattern, farmFlushToken);";
  const endIndex = source.indexOf(endMarker, start);
  expect(start).toBeGreaterThan(-1);
  expect(endIndex).toBeGreaterThan(-1);
  const template = source.slice(start, source.indexOf("};", endIndex) + 2);
  // Expand the renderer branches just as the production entry generator does, for a build
  // of the default engine without experimental.staticPages or loading files.
  return new Function(
    "isReactRenderer",
    "config",
    "farmStaticPagesBuild",
    "pageRoutes",
    "farmIslandsMode",
    `return \`${template}\`;`,
  )(isReactRenderer, { renderer: REACT_RENDERER }, false, [], false);
}

async function runRenderPageElement(
  PageComponent: unknown,
  options: { isRedirect?: (error: unknown) => boolean } = {},
): Promise<{ pageTree: any }> {
  const source = fs.readFileSync(universalBuildPath, "utf-8");
  let pageTree: any;
  const run = new Function(
    "PageComponent",
    "pageProps",
    "React",
    "isFarmRedirectError",
    "isFarmNotFoundError",
    "route",
    "shouldHydrateLayout",
    "hydrationIslandStrategy",
    "applicableLayouts",
    "renderedRouteSlots",
    "params",
    "renderFarmElement",
    "ReactDOMServer",
    "wrapWithFarmIntegrationProviders",
    "farmKeptLayouts",
    "farmLayoutKeyOf",
    "farmFlushToken",
    `${extractRenderPageElement(source)}\nreturn renderPageElement();`,
  );
  await run(
    PageComponent,
    { params: {} },
    React,
    options.isRedirect ?? (() => false),
    () => false,
    { shouldHydrate: false },
    false,
    "load",
    [],
    [],
    {},
    (_renderer: unknown, element: unknown) => {
      pageTree = element;
      return { html: "" };
    },
    {},
    (element: unknown) => element,
    0,
    null,
    "",
  );
  return { pageTree };
}

describe("production async page detection", () => {
  it('renders sync components through React even when their source contains "async"', async () => {
    let directCalls = 0;
    function Page() {
      directCalls += 1;
      const submit = async () => {}; // "async" substring in the source
      return React.createElement("main", { onClick: submit }, "sync page");
    }

    const { pageTree } = await runRenderPageElement(Page);

    // The component must not be invoked outside React (hooks would throw and
    // top-level side effects would run twice); it becomes an element type.
    expect(directCalls).toBe(0);
    expect(pageTree.props.children.type).toBe(Page);
  });

  it("still executes genuine async server components to get their element", async () => {
    let calls = 0;
    async function Page() {
      calls += 1;
      return React.createElement("main", null, "async page");
    }

    const { pageTree } = await runRenderPageElement(Page);

    expect(calls).toBe(1);
    expect(pageTree.props.children.type).toBe("main");
  });

  // Development hands the renderer what an async page returned. Production wrapped anything
  // that was not an element in a <div> as a string, so a page that returned null rendered
  // "null" and a page that returned text gained a wrapper only in production.
  it("renders what an async page returned, as development does", async () => {
    for (const [result, html] of [
      [null, ""],
      [undefined, ""],
      ["plain text", "plain text"],
      [42, "42"],
    ] as const) {
      const { pageTree } = await runRenderPageElement(async () => result);
      expect(renderToStaticMarkup(pageTree.props.children), String(result)).toBe(html);
    }
  });

  it("propagates errors thrown by async components instead of silently re-rendering", async () => {
    async function Page() {
      throw new Error("boom");
    }

    await expect(runRenderPageElement(Page)).rejects.toThrow("boom");
  });

  it("rethrows redirect control-flow errors from async components", async () => {
    const redirectError = new Error("FARM_REDIRECT");
    async function Page() {
      throw redirectError;
    }

    await expect(
      runRenderPageElement(Page, { isRedirect: (error) => error === redirectError }),
    ).rejects.toBe(redirectError);
  });

  it("never source-sniffs components for the async keyword", () => {
    const universalBuildSource = fs.readFileSync(universalBuildPath, "utf-8");
    const nitroIndexSource = fs.readFileSync(nitroIndexPath, "utf-8");

    expect(universalBuildSource).not.toContain('toString().includes("async")');
    expect(nitroIndexSource).not.toContain('toString().includes("async")');
    expect(nitroIndexSource).toContain(
      'typeof PageComponent === "function" && PageComponent.constructor.name === "AsyncFunction"',
    );
  });
});
