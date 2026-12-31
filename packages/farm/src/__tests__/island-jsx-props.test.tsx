/** @jsxRuntime classic */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React19 from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFarmIsolatedClientBoundary,
  createFarmIsolatedHydrationRuntime,
} from "../client/isolated-boundary";
import { createFarmServerTreeIsland } from "../client/server-tree";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const requireReact18 = createRequire(
  path.join(packageRoot, "../../examples/simple-demo/package.json"),
);

/**
 * JSX that a server component passes to an island crosses as a server tree: `<Tabs>`, `<Dialog>` and
 * the like were dead on an async page, unless a layout around it hydrates.
 */
describe.each([18, 19])("an island that gets JSX, with React %s", (version) => {
  const React = version === 18 ? (requireReact18("react") as typeof React19) : React19;
  const render: typeof renderToReadableStream =
    version === 18
      ? requireReact18("react-dom/server.browser").renderToReadableStream
      : renderToReadableStream;
  const reference = "/src/components/tabs.tsx";

  const TabsContext = React.createContext("none");
  function Tabs({ icon, children }: { icon?: React.ReactNode; children?: React.ReactNode }) {
    const [open, setOpen] = React.useState(false);
    return (
      <TabsContext.Provider value="tabs">
        <button id="tabs" onClick={() => setOpen(!open)}>
          {open ? "open" : "closed"}
        </button>
        {icon}
        {open ? <div id="panel">{children}</div> : null}
      </TabsContext.Provider>
    );
  }
  function Count() {
    const [count, setCount] = React.useState(0);
    return (
      <button id="count" onClick={() => setCount(count + 1)}>
        {React.useContext(TabsContext)} {count}
      </button>
    );
  }
  let originals: Record<string, unknown>;
  const boundary = (Component: React19.ComponentType<any>, name: string) =>
    createFarmIsolatedClientBoundary(React, Component, reference, name, "load");
  const TabsIsland = boundary(Tabs, "Tabs");
  const CountIsland = boundary(Count, "Count");

  async function Late({ children }: { children: React19.ReactNode }) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return <em>{children}</em>;
  }
  // Only React can run it, so it crosses as HTML.
  function WithHook({ children }: { children: React19.ReactNode }) {
    return <b>{React.useMemo(() => children, [children])}</b>;
  }

  async function renderPage(page: React19.ReactElement) {
    const stream = await render(<main>{page}</main>);
    await stream.allReady;
    const element = document.createElement("div");
    element.innerHTML = await new Response(stream).text();
    return element.firstElementChild!;
  }

  let runtime: ReturnType<typeof createFarmIsolatedHydrationRuntime>;
  const createRuntime = () =>
    (runtime = createFarmIsolatedHydrationRuntime({
      ReactRuntime: React,
      hydrateRoot:
        version === 18 ? requireReact18("react-dom/client").hydrateRoot : (hydrateRoot as never),
      load: async () => ({ __farm_client_boundary_originals__: originals }),
      schedule: async ({ hydrate }) => hydrate(),
      loadTree: async () => createFarmServerTreeIsland,
    }));

  const click = (id: string) =>
    React.act(async () => document.querySelector<HTMLElement>(`#${id}`)!.click());
  const text = (selector: string) => {
    const element = document.querySelector(selector)?.cloneNode(true) as Element | undefined;
    element?.querySelectorAll("script").forEach((script) => script.remove());
    return element?.textContent;
  };

  const logged: string[] = [];
  beforeEach(() => {
    originals = { Tabs, Count };
    logged.length = 0;
    const log = (message: unknown) => {
      // The server and the browser share this process, and with it the context. And both versions of
      // React need the classic transform here.
      if (/Detected multiple renderers|outdated JSX transform/.test(String(message))) return;
      logged.push(String(message));
    };
    vi.spyOn(console, "error").mockImplementation(log);
    vi.spyOn(console, "warn").mockImplementation(log);
  });
  afterEach(async () => {
    await React.act(async () => runtime.dispose(document));
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    expect(logged).toEqual([]);
  });

  it("hydrates, and its server content and client components join it", async () => {
    const page = await renderPage(
      <TabsIsland icon={<i>icon</i>}>
        <p>
          Server <Late>text</Late>
        </p>
        <CountIsland />
      </TabsIsland>,
    );
    expect(page.querySelectorAll("f-island")).toHaveLength(1);
    expect(page.querySelector("i")!.textContent).toBe("icon");
    document.body.append(page);
    createRuntime();
    const html = document.querySelector("f-island")!.innerHTML;
    await React.act(async () => runtime.hydrate(document));
    expect(document.querySelector("f-island")!.innerHTML).toBe(html);

    // The server did not render what the closed panel holds.
    await click("tabs");
    expect(text("#panel p")).toBe("Server text");
    await click("count");
    expect(text("#count")).toBe("tabs 1");
  });

  it("keeps its state and shows the new content when the page refreshes", async () => {
    const content = (name: string) => (
      <TabsIsland icon={<i>{name}</i>}>
        <WithHook>
          Hook {name} <CountIsland />
        </WithHook>
      </TabsIsland>
    );
    const page = await renderPage(content("one"));
    document.body.append(page);
    createRuntime();
    await React.act(async () => runtime.hydrate(document));
    await click("tabs");
    expect(text("b")).toBe("Hook one none 0");
    // A component inside that HTML is an island of its own.
    await click("count");
    expect(text("#count")).toBe("none 1");

    const next = await renderPage(content("two"));
    await React.act(async () => {
      expect(runtime.carryOver(page, next)).toBe(1);
      runtime.dispose(page);
      page.replaceWith(next);
      await runtime.hydrate(next);
    });
    expect(text("#tabs")).toBe("open");
    expect(text("i")).toBe("two");
    expect(text("b")).toBe("Hook two none 0");
  });

  it("follows an edit to a component in it", async () => {
    document.body.append(
      await renderPage(
        <TabsIsland>
          <CountIsland />
        </TabsIsland>,
      ),
    );
    createRuntime();
    await React.act(async () => runtime.hydrate(document));
    await click("tabs");
    originals = { Tabs, Count: () => <u>edited</u> };
    await React.act(async () => {
      runtime.updateModule(reference, { __farm_client_boundary_originals__: originals });
    });
    expect(text("#panel")).toBe("edited");
    expect(text("#tabs")).toBe("open");
  });

  it("passes a promise, which the component reads", async () => {
    function User({ user }: { user: Promise<{ name: string }> }) {
      const [name, setName] = React.useState("");
      React.useEffect(() => void user.then((value) => setName(value.name)), [user]);
      return <p id="user">{name}</p>;
    }
    originals = { User };
    const UserIsland = boundary(User, "User");
    document.body.append(await renderPage(<UserIsland user={Promise.resolve({ name: "Ada" })} />));
    await React.act(async () => createRuntime().hydrate(document));
    expect(text("#user")).toBe("Ada");
  });
});
