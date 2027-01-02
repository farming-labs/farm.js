import assert from "node:assert/strict";
import { test } from "node:test";
import { createHandler, renderFiles } from "@farm.js/mini/node";
import { listen, siteUrl } from "./serve.mjs";

const metadata = { url: siteUrl };
const guide = { metadata: { title: "Guide" }, default: () => "Fixed" };
const user = {
  generateMetadata: async ({ params }) => ({ title: "User " + params.id }),
  default: ({ params }) => "Profile " + params.id,
};

test("params reach metadata and the renderer for every GET and HEAD, never the shared snapshot", async (t) => {
  let renders = 0;
  const seen = new WeakSet();
  const profile = {
    generateMetadata(props) {
      seen.add(props);
      return user.generateMetadata(props);
    },
    async default(props) {
      assert.ok(seen.has(props));
      await Promise.resolve();
      return user.default(props) + " #" + ++renders;
    },
  };
  const docs = await createHandler({
    metadata,
    pages: {
      "/people/[id]": profile,
      "/people/new": guide,
      "/live": { ...guide, dynamic: "force-dynamic", default: () => String(++renders) },
    },
  });
  const node = await listen(t, docs);
  const web = (path, headers, method) =>
    docs.fetch(new Request(siteUrl + path, { headers, method }));
  for (const get of [node, web]) {
    const before = renders;
    assert.match(await (await get("/people/new")).text(), /<body>Fixed</);
    assert.equal((await get("/people")).status, 404);
    assert.equal((await get("/people/ada/extra")).status, 404);
    assert.equal((await get("/people/ada", {}, "POST")).status, 405);
    const redirect = await get("/people/ada/?source=docs");
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get("location"), "/people/ada?source=docs");
    assert.equal(renders, before);
    const users = ["ada", "grace", "%E9%9B%AA", "A%20%26%20B", "a%252Fb"];
    await Promise.all(
      users.map(async (id) => {
        const response = await get("/people/" + id + "?x=1");
        const body = await response.text();
        const name = decodeURIComponent(id).replace("&", "&amp;");
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "private, no-store");
        assert.ok(body.includes("<title>User " + name + "</title>"));
        assert.ok(body.includes("Profile " + name + " #"));
        assert.ok(body.includes('rel="canonical" href="' + siteUrl + "/people/" + id + '"'));
      }),
    );
    const head = await get("/people/ada", {}, "HEAD");
    assert.equal(head.status, 200);
    assert.ok(Number(head.headers.get("content-length")) > 0);
    assert.equal(await head.text(), "");
    assert.notEqual(await (await get("/live")).text(), await (await get("/live")).text());
    assert.equal(renders, before + users.length + 3);
    for (const path of ["/sitemap.xml", "/llms.txt"]) {
      const body = await (await get(path)).text();
      assert.ok(body.includes("/people/new"));
      assert.doesNotMatch(body, /ada|grace|\[id\]|\/live/);
    }
  }
  await assert.rejects(docs.revalidatePath("/people/ada"), { code: "INVALID_INPUT" });
});

test("specific paths win over catch-alls and reserved URLs stay reserved", async (t) => {
  const params = { metadata: { title: "Post" }, default: ({ params }) => JSON.stringify(params) };
  const docs = await createHandler({
    metadata,
    pages: {
      "/[[...all]]": params,
      "/posts/[[...slug]]": params,
      "/posts/[...tail]": params,
      "/posts/[id]": user,
      "/posts/new": guide,
      "/org/[user]/[...files]": params,
    },
    redirects: { "/old": "/posts/new" },
  });
  const get = await listen(t, docs);
  for (const [path, body] of [
    ["/", '{"all":""}'],
    ["/posts", '{"slug":""}'],
    ["/posts/new", "Fixed"],
    ["/posts/ada", "Profile ada"],
    ["/posts/a/b", '{"tail":"a/b"}'],
    ["/org/one/a/b", '{"user":"one","files":"a/b"}'],
  ]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.ok((await response.text()).includes(body.replaceAll('"', "&quot;")), path);
  }
  assert.equal((await get("/old")).status, 301);
  for (const path of [
    "/mcp",
    "/%6Dcp",
    "/mcp/server-card",
    "/llms-full.txt",
    "/.well-known/ard.json",
    "/posts/ada.md",
    "/a%2fb",
    "/a%5Cb",
    "/a%00b",
    "/a%0ab",
    "/a%ZZ",
    "//bad",
    "//bad/",
    "/posts//bad",
  ]) {
    assert.equal((await get(path)).status, 404, path);
  }
});

test("redirects accept encoded parameters and preserve only the incoming query", async (t) => {
  const site = { metadata, pages: { "/people/[id]": user } };
  const to = "/people/%E9%9B%AA";
  const docs = await createHandler({ ...site, redirects: { "/old": to } });
  const node = await listen(t, docs);
  for (const get of [node, (path) => docs.fetch(new Request(siteUrl + path))]) {
    const redirect = await get("/old?ref=docs");
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get("location"), to + "?ref=docs");
    assert.match(await (await get(to)).text(), /Profile 雪/);
  }
  for (const path of [
    "//other",
    "/people/a?b",
    "/people/a#b",
    "/people/雪",
    "/people/a b",
    "/people/%2F",
    "/people/%zz",
    "/people/%0D%0A",
    "/people/a\n",
  ]) {
    await assert.rejects(createHandler({ ...site, redirects: { "/old": path } }), {
      code: "INVALID_OPTIONS",
    });
  }
});

test("a public Markdown alternate stays private to each response and out of MCP", async (t) => {
  const markdown = "# Guide\n\n## One\n\nRead this.\n";
  const docs = await createHandler({
    metadata,
    pages: {
      "/docs/[id]": { ...user, markdown },
      "/hidden/[id]": { ...guide, markdown, metadata: { title: "Hidden", robots: "noindex" } },
    },
    redirects: { "/guide": "/docs/one" },
  });
  const get = await listen(t, docs);
  assert.equal((await get("/guide")).headers.get("location"), "/docs/one");
  const alternate = await get("/docs/%E9%9B%AA.md");
  assert.equal(await alternate.text(), markdown);
  assert.equal(alternate.headers.get("cache-control"), "private, no-store");
  assert.equal(alternate.headers.get("link"), "<" + siteUrl + '/docs/%E9%9B%AA>; rel="canonical"');
  const negotiated = await get("/docs/one", { accept: "text/markdown" });
  assert.equal(await negotiated.text(), markdown);
  const cached = await get("/docs/one.md", { "if-none-match": negotiated.headers.get("etag") });
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get("cache-control"), "private, no-store");
  assert.equal(await (await get("/docs/one.md?section=one")).text(), "## One\n\nRead this.\n");
  for (const path of ["/hidden/one.md", "/llms-full.txt", "/mcp"])
    assert.equal((await get(path)).status, 404);
});

test("a render failure returns a private 500 and the next request can recover", async (t) => {
  const failure = new Error("private detail");
  const log = t.mock.method(console, "error", () => {});
  let fail = true;
  const docs = await createHandler({
    metadata,
    pages: {
      "/people/[id]": {
        ...user,
        generateStaticParams: () => assert.fail("must only run during export"),
        async default(props) {
          if (fail) throw failure;
          return user.default(props);
        },
      },
    },
  });
  const node = await listen(t, docs);
  for (const get of [node, (path) => docs.fetch(new Request(siteUrl + path))]) {
    fail = true;
    const error = await get("/people/ada");
    assert.equal(error.status, 500);
    assert.equal(error.headers.get("cache-control"), "private, no-store");
    assert.doesNotMatch(await error.text(), /private detail/);
    fail = false;
    assert.match(await (await get("/people/ada")).text(), /Profile ada/);
  }
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments[0]),
    [failure, failure],
  );
});

test("renderFiles enumerates explicit params, checks each URL and never invokes request-only pages", async () => {
  const options = {
    metadata,
    pages: {
      "/live": {
        ...guide,
        dynamic: "force-dynamic",
        default: () => assert.fail("private page ran"),
      },
      "/people/[id]": {
        ...user,
        generateStaticParams: async () => [{ id: "ada" }, { id: "grace" }],
      },
      "/posts/[[...slug]]": {
        ...guide,
        default: ({ params }) => "Post " + params.slug,
        generateStaticParams: () => [{}, { slug: ["one", "two"] }],
      },
    },
  };
  const files = await renderFiles(options);
  assert.match(files.get("people/ada.html").toString(), /<title>User ada<\/title>/);
  assert.ok(files.get("people/grace.html").includes("Profile grace"));
  assert.ok(files.get("posts.html").includes("<body>Post </body>"));
  assert.ok(files.get("posts/one/two.html").includes("Post one/two"));
  assert.ok(files.get("sitemap.xml").includes("/people/ada"));
  assert.ok(!files.has("live.html"));
  const docs = await createHandler(options);
  assert.match(
    await (await docs.fetch(new Request(siteUrl + "/people/sam"))).text(),
    /Profile sam/,
  );
  await assert.rejects(
    renderFiles({ metadata, pages: { "/people/[id]": user } }),
    /generateStaticParams/,
  );
  for (const values of [
    null,
    [null],
    [{}],
    [{ id: 1 }],
    [{ id: ["a"] }],
    [{ id: "../a" }],
    [{ id: ".." }],
    [{ id: "a/b" }],
    [{ id: "a", bad: 1 }],
    [{ id: "new" }],
    [{ id: "a" }, { id: "a" }],
  ]) {
    await assert.rejects(
      renderFiles({
        metadata,
        pages: {
          "/people/new": guide,
          "/people/[id]": { ...user, generateStaticParams: () => values },
        },
      }),
      { code: "INVALID_INPUT" },
    );
  }
});

test("reject incomplete dynamic modules and incompatible options before serving", async () => {
  for (const [path, page] of [
    ["/test", { ...guide, dynamic: true }],
    ["/test", { ...guide, generateStaticParams: () => [] }],
    ["/[id]", { ...guide, generateStaticParams: [] }],
    ["/[id]", { metadata: { title: "Broken" } }],
    ["/[id]", { ...user, metadata: { title: "Broken" } }],
    ["/[id]", { ...user, markdown: { path: "/fixed.md", content: "Fixed" } }],
  ]) {
    await assert.rejects(createHandler({ metadata, pages: { [path]: page } }), {
      code: "INVALID_INPUT",
    });
  }
  const docs = await createHandler({ metadata, pages: { "/": guide } });
  await assert.rejects(docs.revalidatePath("/", { ...guide, dynamic: "force-dynamic" }), {
    code: "INVALID_INPUT",
  });
});

test("reject invalid patterns at startup, including duplicate parameter names and URL shapes", async () => {
  for (const paths of [
    ["/[id]/[id]"],
    ["/[__proto__]"],
    ["/[constructor]"],
    ["/[prototype]"],
    ["/[...]"],
    ["/[...a]/b"],
    ["/[]"],
    ["/a/[id]", "/a/[slug]"],
    ["/[id].json"],
    ["/a//[id]"],
  ]) {
    await assert.rejects(
      createHandler({ metadata, pages: Object.fromEntries(paths.map((path) => [path, user])) }),
      { code: "INVALID_INPUT" },
      paths.join(", "),
    );
  }
});
