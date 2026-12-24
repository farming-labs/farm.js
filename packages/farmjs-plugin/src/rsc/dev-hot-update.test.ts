import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

it("leaves an edited page or component to the RSC plugin and Fast Refresh", async () => {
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
  } finally {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});
