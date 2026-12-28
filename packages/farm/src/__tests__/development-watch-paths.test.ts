// @vitest-environment node
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ViteDevServer } from "vite";
import { watchPathsOutsideRoot } from "../server/watch-paths";

const root = path.resolve("/workspace/apps/docs");
const layer = path.resolve("/workspace/layers/base");

function watched(paths: string[], config: Record<string, unknown> = {}): string[] {
  const add = vi.fn();
  const server = { config: { root, server: {}, ...config }, watcher: { add } };
  watchPathsOutsideRoot(server as unknown as ViteDevServer, root, paths);
  expect(add.mock.calls.length).toBeLessThanOrEqual(1);
  return add.mock.calls[0]?.[0] ?? [];
}

describe("watching source outside the app root", () => {
  it("leaves the app root's own directories to Vite's watch", () => {
    // Adding one while Vite still walks the root walks every directory below it again.
    expect(watched([path.join(root, "src"), path.join(root, "layers", "base"), root])).toEqual([]);
  });

  it("watches a layer outside the root once, from its root", () => {
    expect(watched([path.join(layer, "src"), path.join(root, "src"), layer, layer])).toEqual([
      layer,
    ]);
  });

  it("tells a sibling or a dotted name from the directories below the root", () => {
    const sibling = `${root}-shared`;
    expect(watched([sibling, path.join(root, "..shared"), path.dirname(root)])).toEqual([
      path.dirname(root),
    ]);
    expect(watched([sibling])).toEqual([sibling]);
  });

  it("watches the source itself when Vite does not walk the root to it", () => {
    const src = path.join(root, "src");
    expect(watched([src], { experimental: { bundledDev: true } })).toEqual([src]);
    // `depth` counts from each added path.
    expect(
      watched([src, layer, path.join(layer, "src")], { server: { watch: { depth: 1 } } }),
    ).toEqual([src, layer, path.join(layer, "src")]);
  });
});
