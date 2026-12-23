// @vitest-environment node
import { existsSync } from "fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { join } from "path";
import { expect, it, vi } from "vitest";
import { MiddlewareManager } from "../middleware/manager";

vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return { ...actual, existsSync: vi.fn(actual.existsSync) };
});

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
      // Only the app root joins a candidate's path; a child folder reuses its joined path.
      expect(joins.filter(([dir]) => dir !== app)).toEqual([]);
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

it("finds each folder's middleware from its listing, linked files included", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-middleware-listing-"));
  try {
    const pages = path.join(root, "app", "docs", "guides");
    await fs.mkdir(pages, { recursive: true });
    const shared = path.join(root, "shared.ts");
    await fs.writeFile(shared, "");
    const linked = path.join(root, "app", "docs", "middleware.ts");
    await fs.symlink(shared, linked);
    // A dangling link names no middleware, as before.
    await fs.symlink(path.join(root, "missing.ts"), path.join(pages, "middleware.ts"));
    const manager = new MiddlewareManager(path.join(root, "app"), {
      environments: { ssr: { runner: { import: async () => ({ default() {} }) } } },
    } as never);
    vi.mocked(existsSync).mockClear();
    await manager.discover();
    expect(manager.getMiddlewares().map((entry) => entry.filePath)).toEqual([linked]);
    // Folders are listed once each; only the two links are checked by path.
    const probes = vi
      .mocked(existsSync)
      .mock.calls.filter(([file]) => /middleware\.[jt]sx?$/.test(String(file)));
    expect(probes.map(([file]) => String(file)).sort()).toEqual(
      [linked, path.join(pages, "middleware.ts")].sort(),
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
