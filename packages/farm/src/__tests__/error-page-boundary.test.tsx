import React, { act, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFarmRedirectLocalizer } from "../client/navigation-control";
import { createFarmPageBoundaryWrapper, hasFarmPageFailed } from "../client/error-page-boundary";
import { notFound, redirect } from "../navigation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type ErrorPage = ComponentType<any>;

const reported: unknown[] = [];
let container: HTMLElement;
let root: Root;

beforeEach(() => {
  reported.length = 0;
  vi.stubGlobal("reportError", (error: unknown) => reported.push(error));
  vi.spyOn(console, "error").mockImplementation(() => {});
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const Layout = ({ name, children }: { name: string; children?: ReactNode }) => (
  <div>
    {name}({children})
  </div>
);

/** The page inside its layouts and error pages, as the client entry builds it. */
function render(
  page: ReactNode,
  options: {
    layouts?: string[];
    errorPages: Record<string, ErrorPage | (() => Promise<unknown>)>;
    path?: string;
    lazy?: string[];
  },
) {
  const wrapWithErrorPages = createFarmPageBoundaryWrapper(React, {
    errorPages: Object.entries(options.errorPages).map(([pattern, value]) => ({
      pattern,
      load: options.lazy?.includes(pattern)
        ? (value as () => Promise<unknown>)
        : async () => value as ErrorPage,
    })),
    path: options.path ?? "/shop/cart",
    params: { id: "1" },
    wrap: (errorPage) => <main>{errorPage}</main>,
  });
  let element = page;
  for (const pattern of [...(options.layouts ?? [])].reverse()) {
    element = wrapWithErrorPages(element, pattern);
    element = <Layout name={pattern}>{element}</Layout>;
  }
  return act(async () => root.render(wrapWithErrorPages(element)));
}

const click = (name: string) =>
  act(async () => {
    container.querySelector<HTMLButtonElement>(`[data-button="${name}"]`)!.click();
  });

function Page({ error = new Error("page failed") }: { error?: unknown }) {
  const [failed, setFailed] = useState(false);
  if (failed) throw error;
  return (
    <button data-button="fail" onClick={() => setFailed(true)}>
      page
    </button>
  );
}

const namedErrorPage = (name: string): ErrorPage =>
  function ErrorPage({ error, reset }) {
    return (
      <button data-button="reset" onClick={reset}>
        {name}: {error instanceof Error ? error.message : String(error)}
      </button>
    );
  };

describe("the error pages around a page in the browser", () => {
  it("shows the nearest inside its folder's layouts, and the page again after reset()", async () => {
    await render(<Page />, {
      layouts: ["/", "/shop", "/shop/cart"],
      errorPages: { "/": namedErrorPage("root"), "/shop": namedErrorPage("shop") },
    });
    expect(container.textContent).toBe("/(/shop(/shop/cart(page)))");

    await click("fail");
    // The layout below the error page went with the page.
    expect(container.innerHTML).toBe(
      '<div>/(<div>/shop(<main><button data-button="reset">shop: page failed</button></main>)</div>)</div>',
    );
    // For error monitoring, as an error nothing caught.
    expect(reported).toEqual([new Error("page failed")]);

    await click("reset");
    expect(container.textContent).toBe("/(/shop(/shop/cart(page)))");
    await click("fail");
    expect(container.textContent).toBe("/(/shop(shop: page failed))");
    expect(reported).toHaveLength(2);
  });

  it("tells a refresh that the page failed, until it shows again or goes", async () => {
    const options = { errorPages: { "/shop": namedErrorPage("shop") } };
    await render(<Page />, options);
    expect(hasFarmPageFailed()).toBe(false);
    await click("fail");
    expect(hasFarmPageFailed()).toBe(true);
    await click("reset");
    expect(hasFarmPageFailed()).toBe(false);
    await click("fail");
    expect(hasFarmPageFailed()).toBe(true);
    await act(async () => root.render(null));
    expect(hasFarmPageFailed()).toBe(false);
  });

  it("covers a page that fails while it first renders, without layouts of its own", async () => {
    const Broken = () => {
      throw "out of stock";
    };
    await render(<Broken />, { errorPages: { "/shop": namedErrorPage("shop") } });
    expect(container.innerHTML).toBe(
      '<main><button data-button="reset">shop: out of stock</button></main>',
    );
  });

  it("replaces a layout that fails, below the error page's folder only", async () => {
    const BrokenLayout = () => {
      throw new Error("layout failed");
    };
    const wrapWithErrorPages = createFarmPageBoundaryWrapper(React, {
      errorPages: [
        { pattern: "/shop", load: async () => namedErrorPage("shop") },
        { pattern: "/", load: async () => namedErrorPage("root") },
      ],
      path: "/shop",
      params: {},
      wrap: (errorPage) => errorPage,
    });
    // The error page of a layout's own folder renders inside that layout, so it cannot replace it.
    let element = wrapWithErrorPages(<Page />, "/shop");
    element = wrapWithErrorPages(<BrokenLayout>{element}</BrokenLayout>, "/");
    await act(async () => root.render(<Layout name="/">{element}</Layout>));
    expect(container.textContent).toBe("/(root: layout failed)");
  });

  it("gives the error page the props it renders with on the server", async () => {
    window.history.replaceState(null, "", "/shop/cart?tag=a&tag=b");
    let props: Record<string, any> = {};
    await render(<Page />, {
      errorPages: {
        "/": (received: Record<string, unknown>) => {
          props = received;
          return null;
        },
      },
    });
    await click("fail");
    expect(props).toMatchObject({
      error: new Error("page failed"),
      reset: expect.any(Function),
      params: { id: "1" },
      search: { tag: ["a", "b"] },
      path: "/shop/cart",
    });
    expect((await props.searchParams).tag).toEqual(["a", "b"]);
  });

  it("leaves the error to the next one above when an error page fails itself", async () => {
    const failsToRender: ErrorPage = () => {
      throw new Error("error page failed");
    };
    // Rendered again, this one would fail without end.
    const failsInEffect: ErrorPage = () => {
      useEffect(() => {
        throw new Error("error page effect failed");
      }, []);
      return null;
    };
    for (const [ErrorPage, message] of [
      [failsToRender, "error page failed"],
      [failsInEffect, "error page effect failed"],
    ] as const) {
      await render(<Page key={message} />, {
        layouts: ["/", "/shop"],
        errorPages: { "/": namedErrorPage("root"), "/shop": ErrorPage },
        path: `/shop/${message.length}`,
      });
      await click("fail");
      expect(container.textContent).toBe(`/(root: ${message})`);
    }
  });

  it("leaves the error to the next one above when an error page does not load", async () => {
    await render(<Page />, {
      layouts: ["/", "/shop"],
      errorPages: {
        "/": namedErrorPage("root"),
        "/shop": async () => {
          throw new TypeError("Failed to fetch dynamically imported module");
        },
      },
      lazy: ["/shop"],
    });
    await click("fail");
    expect(container.textContent).toBe("/(root: page failed)");
  });

  it("goes when another page opens, and stays when only the search changes", async () => {
    const options = { layouts: ["/"], errorPages: { "/": namedErrorPage("root") } };
    await render(<Page key="a" />, { ...options, path: "/shop/a" });
    await click("fail");
    await render(<Page key="a" />, { ...options, path: "/shop/a" });
    expect(container.textContent).toBe("/(root: page failed)");
    await render(<Page key="b" />, { ...options, path: "/shop/b" });
    expect(container.textContent).toBe("/(page)");
  });

  it("follows a redirect() of the page or a layout, past the error pages", async () => {
    const navigate = vi.fn(async (url: string, _options: unknown) => {
      window.history.replaceState(null, "", url);
    });
    vi.stubGlobal("__FARM_SPA_ROUTER__", { navigate });
    window.history.replaceState(null, "", "/shop/cart#total");
    const Redirects = ({ to, children }: { to: string; children?: ReactNode }) => {
      const [leaves, setLeaves] = useState(false);
      if (leaves && window.location.pathname === "/shop/cart") redirect(to);
      return (
        <button data-button="leave" onClick={() => setLeaves(true)}>
          {children}
        </button>
      );
    };
    const options = {
      layouts: ["/", "/shop"],
      errorPages: { "/": namedErrorPage("root"), "/shop": namedErrorPage("shop") },
    };
    let opened!: () => void;
    navigate.mockImplementationOnce(() => new Promise<void>((resolve) => (opened = resolve)));
    await render(<Redirects to="/sign-in">page</Redirects>, options);
    await click("leave");
    // The layouts stay while the target opens, and no error page shows.
    expect(container.innerHTML).toBe("<div>/(<div>/shop(<main></main>)</div>)</div>");
    // As in a document load, the target keeps the requested fragment.
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/sign-in#total", { replace: true });
    expect(reported).toEqual([]);
    await act(async () => opened());
    await render(<p>sign in</p>, { ...options, path: "/sign-in" });
    expect(container.textContent).toBe("/(/shop(sign in))");

    // A layout that leaves goes too, inside the ones above it. The last wrap is for the root layout.
    const wrapWithBoundaries = createFarmPageBoundaryWrapper(React, {
      path: "/shop/cart",
      params: {},
      wrap: () => <main />,
    });
    window.history.replaceState(null, "", "/shop/cart");
    const page = wrapWithBoundaries(<p>cart</p>, "/shop");
    const layout = wrapWithBoundaries(<Redirects to="/sign-in">{page}</Redirects>, "/");
    await act(async () => root.render(wrapWithBoundaries(<Layout name="/">{layout}</Layout>)));
    expect(container.textContent).toBe("/(cart)");
    navigate.mockImplementationOnce(async () => {});
    setFarmRedirectLocalizer((url) => `/fr${url}`);
    await click("leave");
    setFarmRedirectLocalizer((url) => url);
    expect(container.innerHTML).toBe("<div>/(<main></main>)</div>");
    expect(navigate).toHaveBeenLastCalledWith("/fr/sign-in", { replace: true });
  });

  it("loads the 404 page for a notFound(), past the error pages", async () => {
    const replace = vi.fn();
    const location = { href: "/shop/cart", pathname: "/shop/cart", search: "", hash: "", replace };
    vi.stubGlobal("location", location);
    const Gone = () => {
      const [gone, setGone] = useState(false);
      if (gone) notFound();
      return <button data-button="remove" onClick={() => setGone(true)} />;
    };
    const options = { layouts: ["/", "/shop"], errorPages: { "/shop": namedErrorPage("shop") } };
    await render(<Gone />, options);
    await click("remove");
    expect(container.innerHTML).toBe("<div>/(<div>/shop(<main></main>)</div>)</div>");
    expect(replace.mock.calls).toEqual([["/shop/cart/__farm_not_found"]]);
    expect(reported).toEqual([]);
  });

  it("shows the page again after a redirect() to another URL of it", async () => {
    vi.stubGlobal("__FARM_SPA_ROUTER__", {
      navigate: async (url: string) => window.history.replaceState(null, "", url),
    });
    window.history.replaceState(null, "", "/shop/cart");
    const Tabs = () => {
      if (!window.location.search) redirect("/shop/cart?tab=1#items");
      return <p>tab {window.location.search}</p>;
    };
    await render(<Tabs />, { errorPages: {} });
    expect(container.textContent).toBe("tab ?tab=1");
    expect(window.location.hash).toBe("#items");
  });

  it("shows a short message inside the layouts above when no error page is there", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { pathname: "/shop/cart", href: "/shop/cart", reload });
    const options = { layouts: ["/", "/shop"], errorPages: {} };
    await render(<Page />, options);
    await click("fail");
    const message = '<h1>Something went wrong</h1><button type="button">Try again</button>';
    expect(container.querySelector('[role="alert"]')!.innerHTML).toBe(message);
    expect(container.textContent).toBe("/(/shop(Something went wrongTry again))");
    expect(reported).toEqual([expect.objectContaining({ message: "page failed" })]);
    await act(async () => container.querySelector("button")!.click());
    expect(reload).toHaveBeenCalledTimes(1);
    await render(<p>orders</p>, { ...options, path: "/shop/orders" });
    expect(container.textContent).toBe("/(/shop(orders))");
  });

  it("shows it for an error page that fails with none above it, and for a failed root layout", async () => {
    const failsToRender = () => {
      throw new Error("error page failed");
    };
    await render(<Page />, { layouts: ["/", "/shop"], errorPages: { "/shop": failsToRender } });
    await click("fail");
    expect(container.textContent).toBe("/(/shop(Something went wrongTry again))");

    await render(<Page error={new Error("root layout failed")} key="root" />, {
      errorPages: {},
      path: "/other",
    });
    await click("fail");
    expect(container.textContent).toBe("Something went wrongTry again");
  });
});
