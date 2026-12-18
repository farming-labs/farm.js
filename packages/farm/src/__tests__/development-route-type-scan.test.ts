// @vitest-environment node

import { readFileSync } from "fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createServer } from "../server/create-server";
import { generateFarmTypeArtifacts } from "../type-artifacts";
import { discoverProgrammaticRoutePaths, type ProgrammaticRouteCache } from "../routes.server";
import { scanRoutePatterns } from "../routing/generate-route-types";
import {
  FarmSourceSnapshotStore,
  readFarmSnapshotSource,
  withFarmSourceSnapshot,
} from "../utils/source-snapshot";

// The package and route scans use the default and named fs exports respectively.
vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  const readFileSync = vi.fn(actual.readFileSync);
  return { ...actual, readFileSync, default: { ...actual.default, readFileSync } };
});

const roots: string[] = [];
async function project() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-route-scan-")));
  roots.push(root);
  return root;
}
afterEach(async () => {
  vi.mocked(readFileSync).mockClear();
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

it("reuses unchanged helpers on page edits and drops the last route removed from a helper", async () => {
  const root = await project();
  const src = path.join(root, "src");
  const page = path.join(src, "app", "added", "page.tsx");
  const helper = path.join(src, "feature.ts");
  const other = path.join(src, "other.ts");
  const types = () => fs.readFile(path.join(src, "farm.d.ts"), "utf8");
  const writeHelper = (route: string) =>
    fs.writeFile(helper, route ? `export const item = page("${route}", {});` : "export {};");
  await fs.mkdir(path.dirname(page), { recursive: true });
  await fs.writeFile(
    path.join(src, "app", "layout.tsx"),
    "export default function Layout() { return null; }",
  );
  await writeHelper("/first");
  await fs.writeFile(other, "export const other = 1;");
  const read = vi.mocked(readFileSync);
  const reads = (file: string) =>
    read.mock.calls.filter(([name]) => typeof name === "string" && path.resolve(name) === file)
      .length;
  const server = await createServer({
    root,
    images: { provider: "none" },
    telemetry: false,
    vite: { server: { middlewareMode: true, watch: null } },
  });
  try {
    const original = await types();
    expect(original).toContain('"/first"');
    expect(reads(helper)).toBe(1);
    expect(reads(other)).toBe(1);
    read.mockClear();
    await fs.writeFile(page, "export default function Added() { return null; }");
    server.watcher.emit("add", page);
    await expect.poll(types).toContain('"/added"');
    await fs.unlink(page);
    server.watcher.emit("unlink", page);
    await expect.poll(types).toBe(original);
    expect(reads(helper)).toBe(0);
    expect(reads(other)).toBe(0);

    const { atime, mtime } = await fs.stat(helper);
    await writeHelper("/other");
    await fs.utimes(helper, atime, mtime);
    server.watcher.emit("change", helper);
    await expect.poll(types).toContain('"/other"');
    expect(await types()).not.toContain('"/first"');
    await writeHelper("");
    server.watcher.emit("change", helper);
    await expect.poll(types).not.toContain('"/other"');
    expect(reads(other)).toBe(0);
    const incremental = await types();
    await generateFarmTypeArtifacts({ root });
    expect(await types()).toBe(incremental);
    expect(reads(other)).toBe(1);
  } finally {
    await server.close();
  }
});

it("reads only sources missing from the build snapshot when scanning programmatic routes", async () => {
  const root = await project();
  const layer = await project();
  const sourceRoots = [
    { name: "base", root: layer, srcDir: "web", layer: true },
    { name: "project", root, srcDir: "web", layer: false },
  ];
  for (const dir of [layer, root]) await fs.mkdir(path.join(dir, "web"));
  const planned = path.join(layer, "web", "feature.ts");
  const empty = path.join(root, "web", "empty.ts");
  const other = path.join(root, "web", "feature.ts");
  await fs.writeFile(planned, 'page("layer/", {});');
  await fs.writeFile(empty, "");
  const sourceSnapshot = new FarmSourceSnapshotStore(false);
  withFarmSourceSnapshot(() => {
    readFarmSnapshotSource(planned);
    readFarmSnapshotSource(empty);
    expect(readFarmSnapshotSource(other)).toBeNull();
  }, sourceSnapshot);
  await fs.writeFile(other, 'createRoute("/project", {});');

  const read = vi.mocked(readFileSync);
  read.mockClear();
  const routes = await scanRoutePatterns({ root, sourceRoots, sourceSnapshot });
  expect([...routes.pages].sort()).toEqual(["/layer", "/project"]);
  const reads = read.mock.calls.flatMap(([file]) =>
    typeof file === "string" ? [path.resolve(file)] : [],
  );
  expect(reads.filter((file) => [planned, empty, other].includes(file))).toEqual([other]);
  expect(sourceSnapshot.peekSource(other)).toBeUndefined();
  expect(await scanRoutePatterns({ root, sourceRoots })).toEqual(routes);
});

it("validates cached route literals and reads edits outside an immutable build", async () => {
  const root = await project();
  const file = path.join(root, "src", "feature.ts");
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, 'page("/bad?query", {});');
  const build = new FarmSourceSnapshotStore(false);
  const dev = new FarmSourceSnapshotStore();
  for (const store of [build, dev])
    withFarmSourceSnapshot(() => readFarmSnapshotSource(file), store);
  await expect(scanRoutePatterns({ root, sourceSnapshot: build })).rejects.toThrow(
    "without a query string or hash",
  );
  await fs.writeFile(file, 'page("/fixed", {});');
  build.clear();
  for (const sourceSnapshot of [build, dev, undefined]) {
    const routes = await scanRoutePatterns({ root, sourceSnapshot });
    expect([...routes.pages]).toEqual(["/fixed"]);
  }
});

it("keeps discovery current across layers, missed edits, renames, duplicates and failed scans", async () => {
  const root = await project();
  const layer = await project();
  const cache: ProgrammaticRouteCache = new Map();
  const scan = (dir: string) => discoverProgrammaticRoutePaths(dir, "web", cache);
  const helper = path.join(root, "web", "feature.ts");
  const second = path.join(root, "web", "another.ts");
  for (const dir of [root, layer]) await fs.mkdir(path.join(dir, "web"));
  await fs.writeFile(helper, "export {};");
  await fs.writeFile(path.join(layer, "web", "feature.ts"), 'page("/layer", {});');
  expect(await scan(root)).toEqual([]);
  expect(await scan(layer)).toEqual(["/layer"]);
  await fs.writeFile(helper, 'page("added/", {});');
  await fs.writeFile(second, 'createRoute("/added", {});');
  expect(await scan(root)).toEqual(["/added"]);
  await fs.rename(helper, path.join(root, "web", "ignored.test.ts"));
  expect(await scan(root)).toEqual(["/added"]);
  await fs.writeFile(second, 'page("/invalid?query", {});');
  await expect(scan(root)).rejects.toThrow("without a query string or hash");
  await expect(scan(root)).rejects.toThrow("without a query string or hash");
  await fs.writeFile(second, 'page("/fixed", {});');
  expect(await scan(root)).toEqual(["/fixed"]);
  await fs.unlink(second);
  expect(await scan(root)).toEqual([]);
  expect(await scan(layer)).toEqual(["/layer"]);
});
