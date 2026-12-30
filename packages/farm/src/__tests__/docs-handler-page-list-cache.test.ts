// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const markdownReads = vi.hoisted(() => ({ count: 0 }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const readFileSync = ((file: Parameters<typeof actual.readFileSync>[0], ...rest: unknown[]) => {
    if (typeof file === "string" && /\.mdx?$/.test(file)) markdownReads.count += 1;
    return (actual.readFileSync as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof actual.readFileSync;
  return { ...actual, default: { ...actual, readFileSync }, readFileSync };
});

const { resolveDocsConfig } = await import("../config");
const { createFarmDocsHandler } = await import("../docs");

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function createFixture(pageCount: number) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-docs-page-list-"));
  roots.push(root);
  const docsDir = path.join(root, "src", "app", "docs");
  await fs.mkdir(docsDir, { recursive: true });
  await fs.writeFile(path.join(docsDir, "page.md"), "# Home\n\nWelcome.");
  for (let index = 1; index < pageCount; index += 1) {
    const dir = path.join(docsDir, `p${index}`);
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, "page.md"), `# Page ${index}\n\nBody ${index}.`);
  }
  const docs = await resolveDocsConfig({ entry: "/docs" }, { root, srcDir: "src" });
  return { root, docs, docsDir };
}

function requestHtml(pathname: string) {
  return new Request(`http://farm.test${pathname}`, { headers: { accept: "text/html" } });
}

describe("createFarmDocsHandler page list", () => {
  it("lists the docs pages once when cachePageList is set", async () => {
    const { root, docs } = await createFixture(5);
    const handler = createFarmDocsHandler(docs, { root, srcDir: "src", cachePageList: true });

    expect((await handler(requestHtml("/docs/p2")))?.status).toBe(200);
    markdownReads.count = 0;
    const response = await handler(requestHtml("/docs/p3"));

    expect(response?.status).toBe(200);
    // The requested page only; the sidebar reuses the first request's list.
    expect(markdownReads.count).toBe(1);
  });

  it("renders the same HTML with and without the cached page list", async () => {
    const { root, docs } = await createFixture(5);
    const cached = createFarmDocsHandler(docs, { root, srcDir: "src", cachePageList: true });
    const uncached = createFarmDocsHandler(docs, { root, srcDir: "src" });

    for (const pathname of ["/docs", "/docs/p1", "/docs/p2", "/docs/p4"]) {
      await cached(requestHtml(pathname));
      const cachedHtml = await (await cached(requestHtml(pathname)))!.text();
      const uncachedHtml = await (await uncached(requestHtml(pathname)))!.text();
      expect(cachedHtml).toBe(uncachedHtml);
      expect(cachedHtml).toContain('href="/docs/p3"');
    }
  });

  it("lists the pages on every request without cachePageList, so dev shows new pages", async () => {
    const { root, docs, docsDir } = await createFixture(3);
    const handler = createFarmDocsHandler(docs, { root, srcDir: "src" });

    expect(await (await handler(requestHtml("/docs/p1")))!.text()).not.toContain("/docs/added");
    await fs.mkdir(path.join(docsDir, "added"));
    await fs.writeFile(path.join(docsDir, "added", "page.md"), "# Added\n\nNew page.");

    expect(await (await handler(requestHtml("/docs/p1")))!.text()).toContain('href="/docs/added"');
  });
});
