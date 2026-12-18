// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { join } from "path";
import { expect, it, vi } from "vitest";
import { MiddlewareManager } from "../middleware/manager";

vi.mock("path", async (importOriginal) => {
  const actual = await importOriginal<typeof import("path")>();
  return { ...actual, join: vi.fn(actual.join) };
});

it("reuses joined child paths and keeps middleware extension priority across scans", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-middleware-discovery-"));
  try {
    const route = path.join(root, "article");
    await fs.mkdir(route);
    const jsx = path.join(route, "middleware.jsx");
    const ts = path.join(route, "middleware.ts");
    const app = root + path.sep + "." + path.sep;
    const manager = new MiddlewareManager(app, {
      environments: { ssr: { runner: { import: async () => ({ default() {} }) } } },
    } as never);
    const discover = async () => {
      vi.mocked(join).mockClear();
      await manager.discover();
      const joins = vi
        .mocked(join)
        .mock.calls.filter(
          ([dir, name]) => (dir === app || dir === route) && name?.startsWith("middleware"),
        );
      expect(new Set(joins.map(([dir]) => dir))).toEqual(new Set([app]));
      return manager.getMiddlewares().map((entry) => entry.filePath);
    };
    expect(await discover()).toEqual([]);

    await fs.writeFile(jsx, "");
    expect(await discover()).toEqual([jsx]);
    await fs.writeFile(ts, "");
    expect(await discover()).toEqual([ts]);
    await fs.unlink(ts);
    expect(await discover()).toEqual([jsx]);
    const top = path.join(root, "middleware.js");
    await fs.writeFile(top, "");
    expect(await discover()).toEqual([top, jsx]);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
