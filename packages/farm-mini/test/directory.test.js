import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createHandler, renderFiles } from "@farm.js/mini/node";

const metadata = { url: "https://example.org" };
const page = 'export const metadata = { title: "Guide" }; export default () => "Guide";';
const poison = 'throw new Error("This module must never load.");';

async function fixture(t, files) {
  const root = await mkdtemp(join(tmpdir(), "mini #"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  for (const [file, source] of Object.entries(files)) {
    const path = join(root, "app", file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, source);
  }
  return { metadata, root, pages: "app" };
}

test("a directory produces the same snapshot and export as an explicit map", async (t) => {
  const options = await fixture(t, {
    "page.js": page,
    "(public)/docs/start/page.mjs": page + 'export const markdown = "# Guide";',
    "not-found.js": page.replaceAll("Guide", "Missing"),
    "_draft/page.js": poison,
    ".hidden/page.js": poison,
    "node_modules/other/page.js": poison,
    "api/route.js": poison,
    "docs/helper.js": poison,
  });
  const { root } = options;
  await symlink(join(root, "app/_draft"), join(root, "app/link"), "junction");
  const docs = await createHandler(options);
  const get = (path) => docs.fetch(new Request(metadata.url + path));
  const guide = { metadata: { title: "Guide" }, default: () => "Guide" };
  const expected = await renderFiles({
    metadata,
    pages: { "/": guide, "/docs/start": { ...guide, markdown: "# Guide" } },
    notFound: { metadata: { title: "Missing" }, default: () => "Missing" },
  });
  assert.deepEqual(
    await renderFiles({ metadata, pages: pathToFileURL(join(root, "app")) }),
    expected,
  );
  for (const [path, file] of [
    ["/", "index.html"],
    ["/docs/start", "docs/start.html"],
    ["/other", "404.html"],
  ]) {
    const result = await get(path);
    assert.equal(result.status, file === "404.html" ? 404 : 200);
    assert.equal(await result.text(), expected.get(file).toString());
  }
  await rm(join(root, "app"), { recursive: true });
  assert.equal(await (await get("/docs/start.md")).text(), "# Guide");
  await docs.revalidatePath("/docs/start", { ...guide, default: () => "Updated" });
  assert.match(await (await get("/docs/start")).text(), /<body>Updated</);
});

test("grouped dynamic directories match new params after the files are gone", async (t) => {
  const options = await fixture(t, {
    "(public)/posts/[id]/page.js":
      'export const metadata = { title: "Post" }; export default ({params}) => params.id; export function generateStaticParams() { return [{id:"first"}]; }',
    "posts/new/page.js": page,
  });
  const docs = await createHandler(options);
  const files = await renderFiles(options);
  assert.ok(files.get("posts/first.html").includes("<body>first<"));
  await rm(join(options.root, "app"), { recursive: true });
  const get = async (path) => (await docs.fetch(new Request(metadata.url + path))).text();
  assert.match(await get("/posts/new"), /<body>Guide</);
  assert.match(await get("/posts/second"), /<body>second</);
});

test("ambiguous and unsupported routes fail before any page runs", async (t) => {
  for (const [files, message] of [
    [{ "page.tsx": poison, "page.jsx": poison }, /page\.jsx.*page\.tsx/],
    [{ "(group)/page.js": poison, "page.js": poison }, /\(group\).*page\.js.*page\.js/],
    [{ "not-found.tsx": poison, "not-found.jsx": poison }, /not-found\.jsx.*not-found\.tsx/],
    [{ "posts/[id/page.js": poison }, /\/posts\/\[id/],
    [{ "posts/[id]/page.js": poison, "posts/[slug]/page.js": poison }, /Ambiguous.*posts/],
    [{ "sitemap.xml/page.js": poison }, /sitemap\.xml/],
  ]) {
    const options = await fixture(t, { "a/page.js": poison, ...files });
    await assert.rejects(createHandler(options), { code: "INVALID_INPUT", message });
  }
  const options = await fixture(t, { "page.js": poison, "not-found.js": poison });
  await assert.rejects(renderFiles({ ...options, notFound: {} }), {
    code: "INVALID_OPTIONS",
    message: /notFound.*not-found/,
  });
});

test("directory errors explain what to fix and preserve import failures", async (t) => {
  const options = await fixture(t, { "guide.js": poison });
  for (const pages of ["", new URL("https://example.org/app"), "missing", "app"]) {
    await assert.rejects(createHandler({ ...options, pages }), {
      code: "INVALID_OPTIONS",
      message: /pages/,
    });
  }
  await writeFile(join(options.root, "app/page.jsx"), "export default () => <p>Hello</p>;");
  await assert.rejects(createHandler(options), (error) => {
    assert.equal(error.code, "INVALID_INPUT");
    assert.match(error.message, /page\.jsx.*tsx/);
    assert.equal(error.cause.code, "ERR_UNKNOWN_FILE_EXTENSION");
    return true;
  });
});
