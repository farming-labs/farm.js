import { describe, expect, it, vi } from "vitest";
import { localizeFarmHref, resolveFarmLocalePath } from "@farm.js/core/i18n";
import { resolveFarmI18nConfig } from "@farm.js/core/internal/production-runtime";
import { generateClientEntry } from "./client.js";
import type { EntryContext } from "../types.js";

const context: EntryContext = {
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  routesDir: "app",
  globalCssPath: undefined,
  actionsEnabled: true,
  serverActions: { allowedOrigins: [], bodySizeLimit: 500_000 },
  deploymentId: "navigation-error-test",
  debug: false,
};

// Rebuild the generated boundary with its free variables supplied as params.
function buildBoundary(
  deps: { farmNavigateRef: unknown; location: unknown; reportError: unknown },
  development: boolean,
) {
  const entry = generateClientEntry({ ...context, development });
  const start = entry.indexOf("class FarmNavigationErrorBoundary extends React.Component {");
  const end = entry.indexOf("async function main() {", start);
  const React = {
    Component: class {
      props: unknown;
      state: object = {};
      constructor(props: unknown) {
        this.props = props;
      }
      setState(state: object) {
        this.state = { ...this.state, ...state };
      }
    },
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({
      type,
      props,
      children,
    }),
  };
  return new Function(
    "React",
    "farmNavigateRef",
    "location",
    "globalThis",
    `${entry.slice(start, end)}\nreturn [
  FarmNavigationErrorBoundary,
  farmShowStandInRef,
  farmStandIns,
  FarmPageError,
  typeof farmEditedRef === "undefined" ? undefined : farmEditedRef,
];`,
  )(React, deps.farmNavigateRef, deps.location, { reportError: deps.reportError });
}

function setup({ development = false } = {}) {
  const navigate = vi.fn();
  const location = { reload: vi.fn(), hash: "" };
  const reportError = vi.fn();
  const [Boundary, showStandInRef, standIns, PageError, editedRef] = buildBoundary(
    { farmNavigateRef: { current: navigate }, location, reportError },
    development,
  );
  const showStandIn = vi.fn(async () => {});
  showStandInRef.current = showStandIn;
  return {
    Boundary,
    navigate,
    location,
    reportError,
    showStandIn,
    standIns,
    PageError,
    editedRef,
  };
}

// As React does: the state first, then what is rendered in the page's place, then componentDidCatch.
function fail(Boundary: any, boundary: any, error: Error) {
  boundary.state = { ...boundary.state, ...Boundary.getDerivedStateFromError(error) };
  const shown = boundary.render();
  boundary.componentDidCatch(error);
  return shown;
}

describe("RSC client navigation to a server component that fails", () => {
  it("follows a redirect() as a client navigation to its target", () => {
    const { Boundary, navigate, location } = setup();
    const boundary = new Boundary({ payload: {}, navigated: true });
    boundary.componentDidCatch(
      Object.assign(new Error("redirect"), { digest: "FARM_REDIRECT;307;/next/target?a=1;b" }),
    );
    expect(navigate).toHaveBeenCalledWith("/next/target?a=1;b", "replace");
    expect(location.reload).not.toHaveBeenCalled();
  });

  it("keeps the requested hash on the target of a redirect(), unless the target names one", () => {
    const { Boundary, navigate, location } = setup();
    location.hash = "#details";
    const boundary = new Boundary({ payload: {}, navigated: true });
    for (const target of ["/next/target?a=1", "/next/target#top"]) {
      boundary.componentDidCatch(
        Object.assign(new Error("redirect"), { digest: `FARM_REDIRECT;307;${target}` }),
      );
    }
    expect(navigate.mock.calls).toEqual([
      ["/next/target?a=1#details", "replace"],
      ["/next/target#top", "replace"],
    ]);
  });

  it("follows a redirect() to its target in the page's locale with i18n", () => {
    const i18n = resolveFarmI18nConfig(
      { locales: ["en", "fr"], defaultLocale: "en" },
      { basePath: "/console" },
    );
    const entry = generateClientEntry({ ...context, basePath: "/console", i18n });
    const helper = entry.slice(
      entry.indexOf("function farmLocalizeRedirect(url) {"),
      entry.indexOf("\n}\n", entry.indexOf("function farmLocalizeRedirect(url) {")) + 3,
    );
    const start = entry.indexOf("class FarmNavigationErrorBoundary extends React.Component {");
    const navigate = vi.fn();
    const Boundary = new Function(
      "React",
      "farmNavigateRef",
      "location",
      "window",
      "localizeFarmHref",
      "resolveFarmLocalePath",
      `${helper}${entry.slice(start, entry.indexOf("async function main() {", start))}
return FarmNavigationErrorBoundary;`,
    )(
      {
        Component: class {
          props: unknown;
          constructor(props: unknown) {
            this.props = props;
          }
        },
      },
      { current: navigate },
      { reload: vi.fn(), hash: "" },
      // The snapshot a French page under basePath "/console" hydrated with.
      {
        __FARM_I18N__: {
          locale: "fr",
          locales: ["en", "fr"],
          defaultLocale: "en",
          routing: i18n.routing,
          basePath: "/console",
        },
      },
      localizeFarmHref,
      resolveFarmLocalePath,
    );
    const boundary = new Boundary({ payload: {}, navigated: true });
    boundary.componentDidCatch(
      Object.assign(new Error("redirect"), { digest: "FARM_REDIRECT;307;/about?a=1" }),
    );
    boundary.componentDidCatch(
      Object.assign(new Error("redirect"), { digest: "FARM_REDIRECT;307;https://other.test/" }),
    );
    boundary.componentDidCatch(
      Object.assign(new Error("redirect"), { digest: "FARM_REDIRECT;307;/en/about" }),
    );
    expect(navigate.mock.calls).toEqual([
      ["/console/fr/about?a=1", "replace"],
      ["https://other.test/", "replace"],
      ["/console/about", "replace"],
    ]);
  });

  it("shows the not-found page in place for a notFound(), without loading a document", () => {
    const { Boundary, navigate, location, showStandIn } = setup();
    const payload = {};
    const boundary = new Boundary({ payload, navigated: true });
    boundary.componentDidCatch(Object.assign(new Error("not found"), { digest: "FARM_NOT_FOUND" }));
    expect(showStandIn).toHaveBeenCalledWith(payload, true);
    expect(location.reload).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("loads any other failure as a document, so the server answers with its status", () => {
    const { Boundary, navigate, location, showStandIn } = setup();
    const boundary = new Boundary({ payload: {}, navigated: true });
    boundary.componentDidCatch(new Error("broken page failed"));
    expect(location.reload).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    expect(showStandIn).not.toHaveBeenCalled();
  });

  it("shows error.tsx in place of a page that fails after its document loaded", () => {
    const { Boundary, navigate, location, reportError, showStandIn } = setup();
    const error = new Error("client component failed");
    const payload = {};
    const page = new Boundary({ payload, navigated: false, children: "page" });
    expect(page.render()).toBe("page");
    expect(fail(Boundary, page, error)).toBeNull();
    expect(showStandIn.mock.calls).toEqual([[payload, false]]);
    expect(reportError).toHaveBeenCalledWith(error);
    expect(navigate).not.toHaveBeenCalled();
    // The document would only fail again.
    expect(location.reload).not.toHaveBeenCalled();
  });

  it("shows error.tsx in place of a page a navigation opened, once it is on screen", () => {
    const { Boundary, location, showStandIn } = setup();
    const page = new Boundary({ payload: {}, navigated: false, children: "page" });
    page.componentDidMount();
    const next = {};
    page.props = { payload: next, navigated: true, children: "next page" };
    page.state = { ...page.state, ...Boundary.getDerivedStateFromProps(page.props, page.state) };
    page.componentDidUpdate();
    fail(Boundary, page, new Error("client component failed"));
    expect(showStandIn.mock.calls).toEqual([[next, false]]);
    expect(location.reload).not.toHaveBeenCalled();
  });

  it("loads a page as a document when it fails while a navigation opens it", () => {
    const { Boundary, location, showStandIn } = setup();
    const page = new Boundary({ payload: {}, navigated: false, children: "page" });
    page.componentDidMount();
    page.props = { payload: {}, navigated: true, children: "next page" };
    page.state = { ...page.state, ...Boundary.getDerivedStateFromProps(page.props, page.state) };
    page.state = { ...page.state, ...Boundary.getDerivedStateFromError(new Error("failed")) };
    // React commits the fallback before it reports the error.
    page.componentDidUpdate();
    page.componentDidCatch(new Error("failed"));
    expect(location.reload).toHaveBeenCalledTimes(1);
    expect(showStandIn).not.toHaveBeenCalled();
  });

  it("shows a message when error.tsx can't be loaded, or fails too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { Boundary, location, showStandIn, standIns, PageError } = setup();
    const page = new Boundary({ payload: {}, navigated: false, children: "page" });
    showStandIn.mockRejectedValueOnce(new Error("the server answered 200"));
    expect(fail(Boundary, page, new Error("failed"))).toBeNull();
    await vi.waitFor(() => expect(page.render()).toMatchObject({ type: PageError }));

    const errorPage = {};
    standIns.add(errorPage);
    const shown = new Boundary({ payload: errorPage, navigated: true, children: "error page" });
    fail(Boundary, shown, new Error("error.tsx failed"));
    expect(shown.render()).toMatchObject({ type: PageError });
    expect(showStandIn).toHaveBeenCalledTimes(1);
    expect(location.reload).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("keeps the next page when an error page arrives too late", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { Boundary, showStandIn } = setup();
    const page = new Boundary({ payload: {}, navigated: false, children: "page" });
    let reject: (error: Error) => void = () => {};
    showStandIn.mockReturnValueOnce(new Promise((_, no) => (reject = no)));
    fail(Boundary, page, new Error("failed"));
    page.props = { payload: {}, navigated: true, children: "next page" };
    page.state = { ...page.state, ...Boundary.getDerivedStateFromProps(page.props, page.state) };
    reject(new Error("offline"));
    await vi.waitFor(() => expect(console.error).toHaveBeenCalled());
    expect(page.state.failed).toBe(false);
    expect(page.render()).toBe("next page");
    vi.restoreAllMocks();
  });

  it("loads a page again when an edit in development makes it fail", () => {
    const { Boundary, location, showStandIn, editedRef } = setup({ development: true });
    editedRef.current = true;
    const page = new Boundary({ payload: {}, navigated: false, children: "page" });
    expect(fail(Boundary, page, new Error("edited component failed"))).toBeNull();
    expect(location.reload).toHaveBeenCalledTimes(1);
    expect(showStandIn).not.toHaveBeenCalled();

    expect(setup().editedRef).toBeUndefined();
  });

  it("shows the not-found page for a notFound() that streamed after the first render's shell", () => {
    const { Boundary, navigate, location, showStandIn } = setup();
    const error = Object.assign(new Error("not found"), { digest: "FARM_NOT_FOUND" });
    const first = new Boundary({ payload: {}, navigated: false, children: "page" });
    first.state = { ...first.state, ...Boundary.getDerivedStateFromError(error) };
    expect(first.render()).toBeNull();
    first.componentDidCatch(error);
    expect(showStandIn).toHaveBeenCalledTimes(1);
    expect(showStandIn).toHaveBeenCalledWith(first.props.payload, true);
    expect(navigate).not.toHaveBeenCalled();
    expect(location.reload).not.toHaveBeenCalled();
  });

  it("follows a redirect() that streamed after the first render's shell, replacing the page", () => {
    const { Boundary, navigate, location, showStandIn } = setup();
    const error = Object.assign(new Error("redirect"), {
      digest: "FARM_REDIRECT;307;/next/target",
    });
    const first = new Boundary({ payload: {}, navigated: false, children: "page" });
    first.state = { ...first.state, ...Boundary.getDerivedStateFromError(error) };
    expect(first.render()).toBeNull();
    first.componentDidCatch(error);
    expect(navigate).toHaveBeenCalledWith("/next/target", "replace");
    expect(showStandIn).not.toHaveBeenCalled();
    expect(location.reload).not.toHaveBeenCalled();
  });

  it("renders the next payload after a failed one", () => {
    const { Boundary } = setup();
    const failed = {};
    const next = {};
    const state = { error: new Error("failed"), failed: true, payload: failed };
    expect(Boundary.getDerivedStateFromProps({ payload: failed }, state)).toBeNull();
    expect(Boundary.getDerivedStateFromProps({ payload: next }, state)).toEqual({
      error: null,
      failed: false,
      payload: next,
    });
  });

  it("wraps the page in the boundary, marking payloads that came from a navigation", () => {
    const entry = generateClientEntry(context);
    expect(entry).toContain("{ payload, navigated: payload !== initial },");
    expect(generateClientEntry({ ...context, actionsEnabled: false })).toContain(
      "class FarmNavigationErrorBoundary extends React.Component {",
    );
  });
});
