import React, { act, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFarmErrorPageWrapper } from "../client/error-page-boundary";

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
  const wrapWithErrorPages = createFarmErrorPageWrapper(React, {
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
    const wrapWithErrorPages = createFarmErrorPageWrapper(React, {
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

  it("adds nothing without an error page", () => {
    const element = <Page />;
    const wrapWithErrorPages = createFarmErrorPageWrapper(React, {
      errorPages: [],
      path: "/",
      params: {},
      wrap: (errorPage) => errorPage,
    });
    expect(wrapWithErrorPages(wrapWithErrorPages(element, "/"))).toBe(element);
  });
});
