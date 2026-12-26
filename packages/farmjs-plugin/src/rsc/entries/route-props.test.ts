import React from "react";
import { expect, it } from "vitest";
import { generateRscEntry } from "./rsc.js";

const entry = generateRscEntry({
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  actionsEnabled: false,
  serverActions: { allowedOrigins: [], bodySizeLimit: 1000 },
  deploymentId: "route-props",
  debug: false,
});
const RouteErrorBoundary = () => null;
const ErrorComponent = () => null;

/** Runs the entry's code from the page's props to its loading and error boundaries. */
function renderBoundaries(data: Map<string, unknown>, LoadingComponent: unknown) {
  const slice = (from: string, to: string) => {
    const start = entry.indexOf(from);
    const end = entry.indexOf(to, start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    return entry.slice(start, end);
  };
  const props = slice("const routeMiddleware =", "const metadata =");
  const boundaries = slice("// Route-level loading boundary", "// A native-tier screen");
  return new Function(
    "React",
    "RouteErrorBoundary",
    "getMatchingBoundary",
    "middlewareResult",
    `const h = React.createElement;
    const params = { id: "1" };
    const searchParams = { q: "one" };
    const url = new URL("https://farm.test/docs/1/?q=one");
    const middlewareData = Object.fromEntries(middlewareResult.data);
    const pattern = "/docs/[id]/page.tsx", loadings = {}, errors = {};
    ${props}
    let pageContent = "page";
    ${boundaries}
    return { pageProps, error: pageContent, loading: pageContent.props.children.props.fallback };`,
  )(
    React,
    RouteErrorBoundary,
    (_pattern: string, _modules: unknown, kind: string) =>
      kind === "loading" ? LoadingComponent : ErrorComponent,
    { data },
  );
}

const route = {
  params: { id: "1" },
  search: { q: "one" },
  searchParams: { q: "one" },
  path: "/docs/1/",
};

it("passes a page the props core's servers pass it", () => {
  const data = new Map([["user", { name: "Ada" }]]);
  const { pageProps } = renderBoundaries(data, () => null);
  expect(pageProps).toEqual({
    ...route,
    middleware: { data },
    middlewareData: { user: { name: "Ada" } },
  });
  expect(renderBoundaries(new Map(), () => null).pageProps.middleware).toBeUndefined();
});

it("passes loading and error components the route's props", () => {
  // The browser can't receive a class instance, so a client component would fail with this data.
  const data = new Map([["db", new (class Database {})()]]);
  const server = renderBoundaries(data, () => null);
  expect(server.loading.props).toEqual({ ...route, middleware: { data } });
  expect(server.error.type).toBe(RouteErrorBoundary);
  expect(server.error.props.fallbackProps).toEqual(route);

  const client = Object.assign(() => null, { $$typeof: Symbol.for("react.client.reference") });
  expect(renderBoundaries(data, client).loading.props).toEqual(route);
});
