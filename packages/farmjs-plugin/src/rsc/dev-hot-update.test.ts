import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Plugin } from "vite";
import { expect, it, vi } from "vitest";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

async function withDevPlugins(check: (plugin: (name: string) => Plugin) => void) {
  const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-hot-update-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    linkRscFixtureDependencies(root);
    const plugins = farmRsc();
    const plugin = (name: string) => plugins.find((candidate) => candidate.name === name)!;
    const configure = plugin("@farm.js/plugin/rsc:config").config as (
      config: object,
      env: object,
    ) => Promise<unknown>;
    await configure(
      { root, experimental: { serverComponents: true } },
      { command: "serve", mode: "development" },
    );
    check(plugin);
  } finally {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
}

it("leaves an edited page or component to the RSC plugin and Fast Refresh", async () => {
  await withDevPlugins((plugin) => {
    const update = plugin("@farm.js/plugin/rsc:hmr").handleHotUpdate as unknown as (
      context: object,
    ) => unknown;
    const send = vi.fn();
    const edit = (file: string) => {
      const modules = [{ file }];
      const updated = update({
        file: `/app/src/${file}`,
        modules,
        server: { ws: { send }, moduleGraph: { invalidateModule: vi.fn() } },
      });
      return updated === modules;
    };

    // A message of its own would render the page a second time, or reload it. For a client
    // component it would also mount the component again, without its state.
    expect(edit("app/page.tsx")).toBe(true);
    expect(edit("app/docs/layout.tsx")).toBe(true);
    expect(edit("components/counter.tsx")).toBe(true);
    expect(send).not.toHaveBeenCalled();

    expect(edit("app/middleware.ts")).toBe(false);
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: "full-reload", path: "*" });
  });
});

it("tells the browser once about an edit to a module either server environment runs", async () => {
  await withDevPlugins((plugin) => {
    const { order, handler } = plugin("@farm.js/plugin/rsc:hmr-edits").hotUpdate as unknown as {
      order: string;
      handler: (this: object, context: object) => unknown;
    };
    // After the RSC plugin, which stops the update when the edited module does not compile.
    expect(order).toBe("post");
    const messages = (file: string) => {
      const send = vi.fn();
      const server = {
        environments: {
          client: { hot: { send } },
          ssr: {
            moduleGraph: {
              getModulesByFile: (id: string) => (id === "client.tsx" ? new Set([id]) : undefined),
            },
          },
        },
      };
      for (const name of ["client", "ssr", "rsc"]) {
        const modules = name === "rsc" && file === "page.tsx" ? [{ file }] : [];
        expect(handler.call({ environment: { name } }, { file, modules, server })).toBeUndefined();
      }
      return send.mock.calls;
    };
    expect(messages("page.tsx")).toEqual([["farm:rsc-edit"]]);
    expect(messages("client.tsx")).toEqual([["farm:rsc-edit"]]);
    // A file no module comes from, such as a log or a database a page writes to.
    expect(messages("data.db")).toEqual([]);
  });
});
