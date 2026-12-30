import { describe, expect, it, vi } from "vitest";
import { resolveFarmLocalePath } from "@farm.js/core/i18n";
import {
  isFarmBlockedNavigationURL,
  rememberFarmLinkLocale,
} from "@farm.js/core/internal/client-runtime";
import { resolveFarmI18nConfig } from "@farm.js/core/internal/production-runtime";
import { generateClientEntry } from "./client.js";
import { generateMobileShellNavigation } from "../mobile-client.js";
import type { EntryContext } from "../types.js";

const context: EntryContext = {
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  routesDir: "app",
  globalCssPath: undefined,
  actionsEnabled: true,
  serverActions: { allowedOrigins: [], bodySizeLimit: 500_000 },
  deploymentId: "delegate-test",
  debug: false,
};

/** A slice of the generated entry, from `start` up to `end`, as a function of its free names. */
function extract(entry: string, start: string, end: string, deps: Record<string, unknown>) {
  const from = entry.indexOf(start);
  const to = entry.indexOf(end, from);
  expect(from, start).toBeGreaterThan(-1);
  expect(to, end).toBeGreaterThan(from);
  const names = Object.keys(deps);
  return (source: string) =>
    new Function(...names, `${entry.slice(from, to)}\n${source}`)(...names.map((n) => deps[n]));
}

function browser(href = "https://app.test/notes?tab=1") {
  const url = new URL(href);
  const location = {
    get href() {
      return url.href;
    },
    get origin() {
      return url.origin;
    },
    get pathname() {
      return url.pathname;
    },
    get search() {
      return url.search;
    },
    get hash() {
      return url.hash;
    },
    assign: vi.fn(),
    replace: vi.fn(),
  };
  const write = (_state: unknown, _title: string, next: string) => {
    const target = new URL(next, url.href);
    url.href = target.href;
  };
  const history = { pushState: vi.fn(write), replaceState: vi.fn(write) };
  return { location, history };
}

function scrollToFarmPageStart() {}

function createNavigate(options: { delegate: (context: any) => boolean | Promise<boolean> }) {
  const { location, history } = browser();
  const refetch = vi.fn(async () => {});
  const scrollMemory = { move: vi.fn() };
  const scrollToFarmHash = vi.fn();
  const notifyRouterHistoryChange = vi.fn();
  const farmRouter = {
    blocks: vi.fn((_context: object): false | Promise<boolean> => false),
    begin: vi.fn(),
  };
  const runFarmNavigationDelegates = vi.fn(async (ctx: unknown) => options.delegate(ctx));
  const [navigate, routerNavigate] = extract(
    generateClientEntry(context),
    "async function navigate(href, action, options) {",
    "farmNavigateRef.current = navigate;",
    {
      lastHistoryHref: location.href,
      location,
      history,
      refetch,
      runFarmNavigationDelegates,
      isFarmBlockedNavigationURL,
      URL,
      scrollMemory,
      scrollToFarmHash,
      scrollToFarmPageStart,
      notifyRouterHistoryChange,
      hasFarmNavigationDelegates: () => true,
      farmRouter,
    },
  )("return [navigate, routerNavigate];") as Array<
    (href: string, action: "push" | "replace", options?: { scroll?: boolean }) => Promise<void>
  >;
  return {
    navigate: navigate!,
    routerNavigate: routerNavigate!,
    location,
    history,
    refetch,
    runFarmNavigationDelegates,
    scrollMemory,
    scrollToFarmHash,
    notifyRouterHistoryChange,
    farmRouter,
  };
}

describe("useRouter() moves within the page", () => {
  it("without a request, and scrolls to the fragment", async () => {
    const run = createNavigate({ delegate: () => false });
    await run.routerNavigate("#team", "push");
    expect(run.history.pushState).toHaveBeenCalledExactlyOnceWith(
      null,
      "",
      "https://app.test/notes?tab=1#team",
    );
    expect(run.notifyRouterHistoryChange).toHaveBeenCalledOnce();
    expect(run.scrollMemory.move).toHaveBeenCalledOnce();
    expect(run.scrollToFarmHash).toHaveBeenLastCalledWith("#team");

    // The fragment the URL already has: another scroll, but no other entry.
    await run.routerNavigate("/notes?tab=1#team", "push");
    expect(run.scrollToFarmHash).toHaveBeenCalledTimes(2);
    expect(run.history.pushState).toHaveBeenCalledOnce();

    await run.routerNavigate("#", "replace", { scroll: false });
    expect(run.history.replaceState).toHaveBeenCalledExactlyOnceWith(
      null,
      "",
      "https://app.test/notes?tab=1#",
    );
    expect(run.scrollToFarmHash).toHaveBeenCalledTimes(2);
    expect(run.refetch).not.toHaveBeenCalled();
    expect(run.farmRouter.begin).not.toHaveBeenCalled();
  });

  it("but renders another query, its own URL, and the target of a redirect", async () => {
    const run = createNavigate({ delegate: () => false });
    await run.routerNavigate("?tab=2#team", "push");
    expect(run.refetch).toHaveBeenLastCalledWith(
      "https://app.test/notes?tab=2#team",
      scrollToFarmPageStart,
    );
    await run.routerNavigate("/notes?tab=2", "push");
    expect(run.refetch).toHaveBeenCalledTimes(2);
    await run.navigate("/notes?tab=2#new", "push");
    expect(run.refetch).toHaveBeenCalledTimes(3);
    expect(run.scrollToFarmHash).not.toHaveBeenCalled();
  });
});

describe("the RSC router offers in-app navigations to navigation delegates", () => {
  it("leaves the page and URL alone when a delegate takes the navigation", async () => {
    const run = createNavigate({ delegate: () => true });
    await run.navigate("/notes/2", "push");
    expect(run.runFarmNavigationDelegates).toHaveBeenCalledWith({
      url: "https://app.test/notes/2",
      from: "/notes?tab=1",
      to: "/notes/2",
      action: "push",
    });
    expect(run.history.pushState).not.toHaveBeenCalled();
    expect(run.history.replaceState).not.toHaveBeenCalled();
    expect(run.refetch).not.toHaveBeenCalled();
    expect(run.notifyRouterHistoryChange).not.toHaveBeenCalled();
    expect(run.location.href).toBe("https://app.test/notes?tab=1");
  });

  it("pushes or replaces history and renders when every delegate declines", async () => {
    const push = createNavigate({ delegate: () => false });
    await push.navigate("/about#team", "push");
    expect(push.history.pushState).toHaveBeenCalledWith(null, "", "https://app.test/about#team");
    // usePathname() and the other hooks in a layout both pages share read the new address.
    expect(push.notifyRouterHistoryChange).toHaveBeenCalledOnce();
    // The page on screen keeps its position for Back, and the next one starts at its hash or top.
    expect(push.scrollMemory.move).toHaveBeenCalledExactlyOnceWith();
    expect(push.refetch).toHaveBeenCalledWith("https://app.test/about#team", scrollToFarmPageStart);
    await push.navigate("/about?tab=2", "push", { scroll: false });
    expect(push.refetch).toHaveBeenLastCalledWith("https://app.test/about?tab=2", undefined);

    const replace = createNavigate({ delegate: () => false });
    await replace.navigate("/about", "replace");
    expect(replace.runFarmNavigationDelegates.mock.calls[0]?.[0]).toMatchObject({
      action: "replace",
    });
    expect(replace.history.replaceState).toHaveBeenCalledWith(null, "", "https://app.test/about");
    expect(replace.history.pushState).not.toHaveBeenCalled();
  });

  it("asks blockers first, and offers delegates nothing they keep", async () => {
    const run = createNavigate({ delegate: () => true });
    run.farmRouter.blocks.mockReturnValueOnce(Promise.resolve(true));
    await run.navigate("/notes/2", "push");
    expect(run.farmRouter.blocks).toHaveBeenCalledWith({
      from: "/notes?tab=1",
      to: "/notes/2",
      action: "push",
    });
    expect(run.runFarmNavigationDelegates).not.toHaveBeenCalled();
    expect(run.location.href).toBe("https://app.test/notes?tab=1");
    expect(run.farmRouter.begin).not.toHaveBeenCalled();
  });

  it("does not offer same-page moves, and loads other origins as documents", async () => {
    const samePage = createNavigate({ delegate: () => true });
    await samePage.navigate("/notes?tab=1#top", "push");
    expect(samePage.runFarmNavigationDelegates).not.toHaveBeenCalled();
    expect(samePage.refetch).toHaveBeenCalled();

    const external = createNavigate({ delegate: () => true });
    await external.navigate("https://elsewhere.example/x", "push");
    expect(external.runFarmNavigationDelegates).not.toHaveBeenCalled();
    expect(external.location.assign).toHaveBeenCalledWith("https://elsewhere.example/x");
    expect(external.history.pushState).not.toHaveBeenCalled();
  });

  it("navigates a link click through the delegates, as push or as Link replace", () => {
    const navigate = vi.fn();
    const { location } = browser();
    const handleClick = extract(
      generateClientEntry(context),
      "const handleClick = (e) => {",
      "document.addEventListener('click', handleClick);",
      { navigate, location, nav: vi.fn() },
    )("return handleClick;") as (event: unknown) => void;
    const click = (attributes: string[], target = "", baseTarget?: string, href = "/notes/3") => {
      const url = new URL(href, location.href);
      const anchor = {
        href: url.href,
        origin: url.origin,
        protocol: url.protocol,
        pathname: url.pathname,
        search: url.search,
        hash: url.hash,
        download: false,
        target,
        ownerDocument: { querySelector: () => (baseTarget ? { target: baseTarget } : null) },
        getAttribute: (name: string) => (name === "href" ? href : null),
        hasAttribute: (name: string) => attributes.includes(name),
      };
      const event = {
        target: { closest: () => anchor },
        button: 0,
        preventDefault: vi.fn(),
      };
      handleClick(event);
      return event;
    };
    expect(click([]).preventDefault).toHaveBeenCalled();
    expect(navigate).toHaveBeenLastCalledWith("https://app.test/notes/3", "push", { scroll: true });
    click(["data-farm-link", "data-replace"]);
    expect(navigate).toHaveBeenLastCalledWith("https://app.test/notes/3", "replace", {
      scroll: true,
    });
    click(["data-farm-link", "data-no-scroll"]);
    expect(navigate).toHaveBeenLastCalledWith("https://app.test/notes/3", "push", {
      scroll: false,
    });
    for (const [target, baseTarget] of [["_self"], ["_SELF"], ["_self", "_blank"], ["", "_SELF"]]) {
      navigate.mockClear();
      expect(click([], target, baseTarget).preventDefault).toHaveBeenCalled();
      expect(navigate).toHaveBeenCalledWith("https://app.test/notes/3", "push", { scroll: true });
    }
    click(["data-farm-link", "data-replace"], "_self");
    expect(navigate).toHaveBeenLastCalledWith("https://app.test/notes/3", "replace", {
      scroll: true,
    });
    navigate.mockClear();
    expect(click([], "_blank", "_self").preventDefault).not.toHaveBeenCalled();
    expect(click([], "", "_blank").preventDefault).not.toHaveBeenCalled();
    for (const href of [
      "",
      "blob:https://app.test/id",
      "https://app.test/file",
      "//app.test/file",
    ]) {
      expect(click([], "_self", undefined, href).preventDefault).not.toHaveBeenCalled();
    }
    // A same-origin blob: URL loads as a document with or without a target; navigate() would
    // refuse it and leave the click doing nothing.
    expect(
      click([], "", undefined, "blob:https://app.test/id").preventDefault,
    ).not.toHaveBeenCalled();
    // data-native and data-reload links stay document navigations.
    expect(click(["data-reload"]).preventDefault).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it.for(["_self", ""])(
    "remembers the requested locale before a Link loads its new document (target %j)",
    (target, { onTestFinished }) => {
      const { location } = browser("https://app.test/fr/notes");
      const i18n = resolveFarmI18nConfig({ locales: ["en", "fr"], defaultLocale: "en" });
      const entry = generateClientEntry({ ...context, i18n });
      const document = { cookie: "farm_locale=fr" };
      vi.stubGlobal("window", { __FARM_I18N__: { ...i18n, locale: "fr" } });
      vi.stubGlobal("document", document);
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const farmIsLocaleChange = extract(
        entry,
        "function farmIsLocaleChange(url) {",
        "function farmLocalizeRedirect(url) {",
        {
          resolveFarmLocalePath,
        },
      )("return farmIsLocaleChange;");
      const navigate = vi.fn();
      const handleClick = extract(
        entry,
        "const handleClick = (e) => {",
        "document.addEventListener('click', handleClick);",
        { location, navigate, rememberFarmLinkLocale, farmIsLocaleChange },
      )("return handleClick;");
      const attributes = new Map([
        ["href", "/notes"],
        ["data-farm-locale", "en"],
        ["data-farm-link", ""],
        ["data-replace", ""],
      ]);
      const anchor = {
        href: "https://app.test/notes",
        origin: location.origin,
        protocol: "https:",
        pathname: "/notes",
        target,
        ownerDocument: { querySelector: () => null },
        getAttribute: (name: string) => attributes.get(name) ?? null,
        hasAttribute: (name: string) => attributes.has(name),
      };
      const event = { target: { closest: () => anchor }, button: 0, preventDefault: vi.fn() };
      handleClick(event);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(document.cookie).toContain("farm_locale=en");
      expect(location.assign).toHaveBeenCalledWith(anchor.href);
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it("hands a redirect from a server action to the same navigation", async () => {
    const entry = generateClientEntry(context);
    let callback: ((id: string, args: unknown[]) => Promise<unknown>) | undefined;
    const farmNavigateRef = { current: vi.fn(async () => {}) };
    const { history } = browser();
    extract(entry, "setServerCallback(async (id, args) => {", "\n});\n", {
      setServerCallback: (fn: typeof callback) => (callback = fn),
      debug: () => {},
      beginFarmServerQueryAction: () => ({}),
      completeFarmServerQueryAction: () => undefined,
      shouldApplyFarmServerQueryActionResult: () => false,
      createTemporaryReferenceSet: () => ({}),
      encodeReply: async () => "[]",
      createFarmDeploymentRequestHeaders: () => new Headers(),
      farmDeploymentId: "delegate-test",
      isFarmDeploymentMismatchResponse: () => false,
      reportDeploymentMismatch: () => {},
      fetch: async () => ({ ok: true, body: {} }),
      createFromReadableStream: async () => ({
        root: null,
        returnValue: { ok: false, redirect: { url: "/notes/9" } },
      }),
      setPayloadRef: { current: null },
      applyFarmCacheInvalidations: () => {},
      farmNavigateRef,
      history,
      location: { href: "https://app.test/notes/new" },
      createFarmServerFnTransportError: () => new Error("failed"),
    })("});");
    await callback!("action-id", []);
    expect(farmNavigateRef.current).toHaveBeenCalledWith("/notes/9", "push");
    expect(history.pushState).not.toHaveBeenCalled();
  });
});

describe("the RSC router and URLs the browser would run as script", () => {
  // A redirect() streamed into a client navigation, a server action's redirect and router.push()
  // all navigate here, so redirect(searchParams.get("next")) must not run a javascript: URL.
  it("navigates to none, as Farm.js's other routers refuse them", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = createNavigate({ delegate: () => false });
    await run.navigate("javascript:alert(document.domain)", "replace");
    await run.navigate(" JavaScript:alert(1)", "push");
    await run.navigate("data:text/html,<script>alert(1)</script>", "push");
    expect(run.location.assign).not.toHaveBeenCalled();
    expect(run.history.pushState).not.toHaveBeenCalled();
    expect(run.history.replaceState).not.toHaveBeenCalled();
    expect(run.runFarmNavigationDelegates).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      "[Farm.js] Blocked navigation to a javascript: URL as a security precaution.",
    );
    error.mockRestore();

    // Another origin still loads as a document.
    await run.navigate("https://other.test/next", "push");
    expect(run.location.assign).toHaveBeenCalledWith("https://other.test/next");
  });
});

describe("the RSC router and other origins", () => {
  it("replaces the page for a redirect, so Back skips the page that redirected", async () => {
    const run = createNavigate({ delegate: () => false });
    await run.navigate("https://other.test/login", "replace");
    expect(run.location.replace).toHaveBeenCalledWith("https://other.test/login");
    expect(run.location.assign).not.toHaveBeenCalled();
    await run.navigate("https://other.test/docs", "push");
    expect(run.location.assign).toHaveBeenCalledWith("https://other.test/docs");
  });
});

describe("the RSC browser entry and the mobile shell", () => {
  it("hands navigations to the shell from the browser entry only under farm dev --mobile", () => {
    expect(generateClientEntry(context)).not.toContain("offerNavigation");
    expect(generateClientEntry({ ...context, mobileClient: "entry" })).not.toContain(
      "offerNavigation",
    );
    const inline = generateClientEntry({ ...context, mobileClient: "inline" });
    expect(inline).toContain(generateMobileShellNavigation());
  });
});
