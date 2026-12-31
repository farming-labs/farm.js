import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { describe, test } from "node:test";
import { createApp as createNodeApp, createHandler } from "@farm.js/mini/node";
import { createApp } from "@farm.js/mini/js";
import { checkPages } from "./contract.mjs";

const metadataBase = "https://public.example";
const metadata = { title: "Start & learn", description: "First steps." };
const page = { metadata, default: () => "<b>hello</b>" };
const markdown = "# Start & learn\n\n雪\n";

describe("Node UTF-8 documents", () => checkPages(createNodeApp));

test("a live shell writes the article into the document allocation", async (t) => {
  const shell =
    "<title>{{farm:title}}</title>{{farm:bodyHtml}}<footer>{{farm:description}}</footer>";
  const app = createNodeApp({ shell, renderer: { renderToString: String } });
  const article = "<p>" + "guide ".repeat(1500) + "🌱</p>";
  const expected = Buffer.from(
    "<title>Start &#38; learn</title>" + article + "<footer>First steps.</footer>",
  );
  const alloc = t.mock.method(Buffer, "alloc");
  const from = t.mock.method(Buffer, "from");
  const actual = await app.renderDocument({ metadata, default: () => article });
  const large = alloc.mock.calls.filter(({ arguments: [size] }) => size >= article.length);
  const conversions = from.mock.calls.filter(({ arguments: [value] }) => typeof value === "string");
  alloc.mock.restore();
  from.mock.restore();
  assert.ok(actual.equals(expected));
  assert.equal(large.length, 1);
  assert.equal(actual.buffer, large[0].result.buffer);
  assert.equal(conversions.length, 0);
});

test("encoded renderer output rejects invalid Unicode while keeping literal replacement characters", async () => {
  const shell = "雪{{farm:title}}{{farm:bodyHtml}}🌱{{farm:title}}{{farm:description}}";
  const app = createNodeApp({ shell, renderer: { renderToString: (html) => html } });
  const render = (html) => app.renderDocument({ metadata, default: () => html });
  for (const prefix of ["", "a".repeat(9000), "雪".repeat(4000), "🌱".repeat(40000)]) {
    for (const invalid of ["\0", "\ud800", "\udfff", "\ufffd\ud800x"]) {
      await assert.rejects(render(prefix + invalid), {
        code: "INVALID_OUTPUT",
        message: /renderer\.html/,
      });
    }
    const html = prefix + "\ufffd🌱<b>雪</b>";
    const bytes = await render(html);
    assert.ok(
      bytes.equals(Buffer.from("雪Start &#38; learn" + html + "🌱Start &#38; learnFirst steps.")),
    );
  }
  for (const value of [null, Object("html"), 123, { toString: () => "html" }]) {
    await assert.rejects(render(value), { code: "INVALID_OUTPUT" });
  }
});

test("a rejected renderer result never replaces a published page", async (t) => {
  const docs = await createHandler({
    metadataBase,
    pages: { "/": { ...page, markdown } },
    shell: "{{farm:headHtml}}<main>{{farm:bodyHtml}}</main>",
    renderer: {
      renderToString: String,
      renderToStringWithHead: (html) => ({ head: "", html }),
    },
  });
  const get = await listen(t, docs);
  const before = await get("/");
  const tag = before.headers.get("etag");
  const expected = await before.text();
  for (const html of ["a\0b", "雪".repeat(4000) + "\udfff"]) {
    await assert.rejects(
      docs.revalidatePath("/", { metadata, default: () => html, markdown: "# Changed" }),
      { code: "INVALID_OUTPUT" },
    );
    assert.equal((await get("/", { "if-none-match": tag })).status, 304);
    assert.equal(await (await get("/")).text(), expected);
    assert.equal(await (await get("/index.md")).text(), markdown);
  }
  await docs.revalidatePath("/", { metadata, default: () => "<b>Updated</b>" });
  assert.match(await (await get("/")).text(), /<b>Updated<\/b>/);
});

test("overflow at an emoji keeps the encoded prefix instead of converting the entire body twice", async (t) => {
  const app = createNodeApp({ shell: "{{farm:bodyHtml}}" });
  const content = "a".repeat(8192) + "雪".repeat(128) + "🌱";
  const expected = Buffer.from(content);
  const from = t.mock.method(Buffer, "from");
  const actual = await app.renderDocument({ metadata, default: () => content });
  const restarted = from.mock.calls.some((call) => call.arguments[0] === content);
  from.mock.restore();
  assert.ok(actual.equals(expected));
  assert.equal(restarted, false);
});

test("Node owns each document and preserves every byte across UTF-8 boundaries", async () => {
  const renderer = {
    renderToString: String,
    renderToStringWithHead: (html) => ({ head: "<!--" + html + "-->", html }),
  };
  const shell =
    "雪{{farm:title}}{{farm:headHtml}}🌱{{farm:bodyHtml}}{{farm:description}}{{farm:title}}";
  for (const config of [{}, { shell }, { renderer }, { shell, renderer }]) {
    const app = createNodeApp(config);
    const strings = createApp(config);
    const render = async (value) => {
      const input = { metadata: { title: value, description: "☀" }, default: () => value };
      const actual = await app.renderDocument(input);
      const expected = Buffer.from(await strings.renderDocument(input));
      assert.ok(Buffer.isBuffer(actual));
      assert.ok(actual.equals(expected));
      return { actual, expected };
    };
    const first = await render("first");
    first.actual.fill(0);
    const results = await Promise.all(
      [
        "",
        "a",
        "a".repeat(8191) + "🌱",
        "a".repeat(128) + "雪".repeat(127) + "🌱",
        "a".repeat(128) + "雪".repeat(128) + "🌱",
        "🌱雪&".repeat(64000),
      ].map(render),
    );
    const last = await render("first");
    assert.ok(last.actual.equals(first.expected));
    for (const { actual, expected } of results) assert.ok(actual.equals(expected));
  }
});

async function serve(t, pages, options = {}) {
  return listen(t, await createHandler({ metadataBase, pages, ...options }));
}

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  return (path, headers, method = "GET") => fetch(origin + path, { headers, method });
}

test("one public page supplies HTML, structured data, sitemap and Markdown", async (t) => {
  let renders = 0;
  let reads = 0;
  const get = await serve(t, {
    "/docs": {
      generateMetadata: async () => {
        reads++;
        return metadata;
      },
      default: () => {
        renders++;
        return page.default();
      },
      markdown,
    },
    "/": page,
  });
  const res = await get("/docs?query=ignored", { "x-forwarded-host": "wrong.example" });
  const html = await res.text();
  const url = metadataBase + "/docs";
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("vary"), "Accept");
  assert.equal(res.headers.get("link"), "<" + url + '.md>; rel="alternate"; type="text/markdown"');
  assert.ok(html.includes('<link rel="canonical" href="' + url + '">'));
  assert.ok(html.includes('<link rel="alternate" type="text/markdown" href="' + url + '.md">'));
  assert.deepEqual(
    JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/s)[1]),
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      url,
      name: metadata.title,
      description: metadata.description,
      inLanguage: "en",
    },
  );
  assert.equal(
    html.replace(/<link rel="canonical".*?<\/script>/s, ""),
    await createApp().renderDocument(page),
  );
  const sitemap = await get("/sitemap.xml");
  assert.match(sitemap.headers.get("content-type"), /^application\/xml/);
  const xml = await sitemap.text();
  assert.ok(xml.includes("<loc>" + url + "</loc>"));
  assert.ok(xml.includes("<loc>" + metadataBase + "/</loc>"));
  assert.doesNotMatch(xml, /\.md/);
  const index = await (await get("/llms.txt")).text();
  assert.match(index, /^# public\.example/);
  assert.ok(index.includes("[Start & learn](" + url + ".md)"));
  assert.equal(await (await get("/docs.md")).text(), markdown);
  assert.equal((await get("/index.md")).status, 404);
  assert.match(
    (await get("/", { accept: "text/markdown" })).headers.get("content-type"),
    /^text\/html/,
  );
  assert.equal(reads, 1);
  assert.equal(renders, 1);
});

test("explicitly prefer Markdown, never infer it from a wildcard or q=0", async (t) => {
  const get = await serve(t, { "/": { ...page, markdown } });
  for (const accept of [
    "*/*",
    "text/*",
    "text/markdown;q=0",
    "text/markdown;q=wat",
    "text/markdown;q=0.1, text/html",
    "text/markdown;q=0.1, */*;q=0.9",
    "text/markdown;q=2",
  ]) {
    assert.match((await get("/", { accept })).headers.get("content-type"), /^text\/html/, accept);
  }
  for (const accept of [
    "Text/Markdown",
    "text/html, text/markdown",
    "text/markdown; q=0.8,text/html;q=0.5",
    "text/markdown;q=0.8,text/html;q=0,*/*",
  ]) {
    const res = await get("/", { accept });
    assert.equal(res.headers.get("vary"), "Accept");
    assert.match(res.headers.get("content-type"), /^text\/markdown/, accept);
    assert.equal(res.headers.get("link"), '<https://public.example/>; rel="canonical"');
    assert.equal(await res.text(), markdown, accept);
  }
  assert.equal(await (await get("/index.md")).text(), markdown);
});

test("HEAD, validators and rebuilds keep the selected body separate", async (t) => {
  const pages = { "/a": { ...page, markdown } };
  const get = await serve(t, pages);
  const accept = "text/markdown";
  const head = await get("/a", { accept }, "HEAD");
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("content-length"), String(Buffer.byteLength(markdown)));
  const tag = head.headers.get("etag");
  assert.ok(tag);
  const headers = { "if-none-match": '"old", W/' + tag };
  const cached = await get("/a", { ...headers, accept });
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get("vary"), "Accept");
  assert.equal(cached.headers.get("etag"), tag);
  assert.equal(await cached.text(), "");
  assert.equal((await get("/a", headers)).status, 200);
  assert.equal((await get("/a.md", { "if-none-match": "*" })).status, 304);
  pages["/a"].markdown = "changed";
  assert.equal(await (await get("/a.md")).text(), markdown);
  const fresh = await serve(t, pages);
  assert.equal(await (await fresh("/a.md", headers)).text(), "changed");
  const post = await get("/a", {}, "POST");
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
  for (const path of ["/missing", "/a/", "/a%2Emd", "/robots.txt"])
    assert.equal((await get(path)).status, 404);
});

test("an existing shell, renderer head, curated index and alternate path survive", async (t) => {
  const shell =
    "<head><title>{{farm:title}}</title>{{farm:headHtml}}</head><body>{{farm:bodyHtml}}</body>";
  const renderer = {
    renderToString() {
      throw new Error("Use the head-aware renderer.");
    },
    renderToStringWithHead: async ({ text }) => ({
      head: "<style>main{color:red}</style>",
      html: "<main>" + text + "</main>",
    }),
  };
  const get = await serve(
    t,
    {
      "/guide": {
        metadata,
        default: () => ({ text: "ok" }),
        markdown: { path: "/files/start.md", content: markdown },
      },
    },
    { shell, renderer, llmsTxt: "# My docs\n" },
  );
  const html = await (await get("/guide")).text();
  assert.match(html, /<title>Start &#38; learn<\/title>/);
  assert.match(html, /<style>main\{color:red\}<\/style>/);
  assert.match(html, /<body><main>ok<\/main><\/body>/);
  assert.match(html, /href="https:\/\/public\.example\/files\/start\.md"/);
  assert.equal(await (await get("/files/start.md")).text(), markdown);
  assert.equal((await get("/guide.md")).status, 404);
  assert.equal(await (await get("/llms.txt")).text(), "# My docs\n");
});

test("untrusted titles stay inert in HTML, JSON-LD and the generated link list", async (t) => {
  const title = "</script><script>1</script>](https://evil.example)\n## Inject";
  const get = await serve(t, { "/guide": { ...page, metadata: { title, description: title } } });
  const html = await (await get("/guide")).text();
  assert.equal(html.match(/<\/script>/g).length, 1);
  assert.equal(JSON.parse(html.match(/<script [^>]*>(.+?)<\/script>/s)[1]).name, title);
  assert.doesNotMatch(
    await (await get("/llms.txt")).text(),
    /<script>|\]\(https:\/\/evil|\n## Inject/,
  );
});

test("noindex HTML stays available but gets no generated discovery or alternate", async (t) => {
  const get = await serve(t, {
    "/draft": { ...page, markdown, metadata: { title: "Draft", robots: { index: false } } },
  });
  const res = await get("/draft", { accept: "text/markdown" });
  const html = await res.text();
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.doesNotMatch(html, /canonical|ld\+json|alternate/);
  assert.equal(res.headers.get("link"), null);
  assert.equal((await get("/draft.md")).status, 404);
  for (const path of ["/llms.txt", "/sitemap.xml"])
    assert.doesNotMatch(await (await get(path)).text(), /draft/i);
});

test("reject invalid or ambiguous public inputs before listening", async () => {
  const pages = { "/a": page };
  const bad = async (config) =>
    assert.rejects(createHandler({ metadataBase, pages, ...config }), { name: "MiniError" });
  for (const metadataBase of [
    "javascript:1",
    "://",
    "https://user@host",
    "https://a/x",
    "https://a?x",
    "https://a#foo",
    "https://a\n.evil",
    "https://host/../",
    "https://host\0",
    "https://host;,",
    undefined,
  ])
    await bad({ metadataBase });
  for (const path of [
    "//other",
    "/../a",
    "/a/./b",
    "/a/..",
    "/.",
    "/a/",
    "/%2e",
    "/a?b",
    "/a#c",
    "/a\\x",
    "/a\n",
    "/llms.txt",
    "/sitemap.xml",
    "/robots.txt",
    "/blog.md",
  ])
    await bad({ pages: { [path]: page } });
  for (const markdown of [
    null,
    4,
    "\0",
    "\ud800",
    { path: "//host/a.md", content: "a" },
    { path: "/a", content: "a" },
  ])
    await bad({ pages: { "/a": { ...page, markdown } } });
  await bad({ pages: { "/": { ...page, markdown }, "/index": { ...page, markdown } } });
  await bad({ pages: { "/a": { ...page, metadata: { title: "a", robots: { index: "false" } } } } });
  for (const pages of [null, [], {}, { "/a": null }]) await bad({ pages });
  await bad({ shell: "{{farm:bodyHtml}}" });
  await bad({ llmsTxt: "\0" });
  await bad({ unknown: true });
  const cause = new Error("render failed");
  await assert.rejects(
    createHandler({
      metadataBase,
      pages: {
        "/a": {
          ...page,
          default() {
            throw cause;
          },
        },
      },
    }),
    (error) => error === cause,
  );
});

test("revalidatePath regenerates only one page, replacing its two representations and metadata", async (t) => {
  let renders = 0;
  let version = 1;
  const docs = await createHandler({
    metadataBase,
    pages: {
      "/other": { metadata, default: () => String(++renders) },
      "/guide": {
        generateMetadata: () => ({ title: "Guide " + version }),
        default: () => "Version " + version,
        get markdown() {
          return "# Version " + version;
        },
      },
    },
  });
  const get = await listen(t, docs);
  const before = await get("/guide");
  const md = await get("/guide.md");
  const index = await get("/llms.txt");
  const sitemap = await get("/sitemap.xml");
  const stale = (res) => ({ "if-none-match": res.headers.get("etag") });
  version++;
  assert.equal((await get("/guide", stale(before))).status, 304);
  await docs.revalidatePath("/guide");
  const after = await get("/guide", stale(before));
  assert.equal(after.status, 200);
  const html = await after.text();
  assert.match(html, /<title>Guide 2<\/title>/);
  assert.match(html, /"name":"Guide 2"/);
  assert.match(html, /<body>Version 2<\/body>/);
  const headers = { ...stale(md), accept: "text/markdown" };
  assert.equal(await (await get("/guide", headers)).text(), "# Version 2");
  assert.equal(await (await get("/guide.md", headers)).text(), "# Version 2");
  assert.equal((await get("/guide.md", headers, "HEAD")).status, 200);
  const links = await (await get("/llms.txt", stale(index))).text();
  assert.match(links, /Guide 2/);
  assert.doesNotMatch(links, /Guide 1/);
  assert.equal((await get("/sitemap.xml", stale(sitemap))).status, 304);
  assert.equal(renders, 1);
});

test("replacements move and remove Markdown, respect noindex, and become the new source", async (t) => {
  const docs = await createHandler({ metadataBase, pages: { "/": { ...page, markdown } } });
  const get = await listen(t, docs);
  const moved = { ...page, markdown: { path: "/manual.md", content: "# My guide" } };
  await docs.revalidatePath("/", moved);
  assert.equal((await get("/index.md")).status, 404);
  assert.equal(await (await get("/manual.md")).text(), "# My guide");
  assert.match((await get("/")).headers.get("link"), /manual\.md/);
  assert.match(await (await get("/llms.txt")).text(), /manual\.md/);
  await docs.revalidatePath("/", { ...moved, metadata: { ...metadata, robots: { index: false } } });
  await docs.revalidatePath("/");
  assert.equal((await get("/manual.md")).status, 404);
  const noindex = await get("/", { accept: "text/markdown" });
  assert.equal(noindex.headers.get("link"), null);
  assert.match(await noindex.text(), /noindex/);
  assert.doesNotMatch(await (await get("/sitemap.xml")).text(), /<loc>/);
  assert.doesNotMatch(await (await get("/llms.txt")).text(), /My guide|manual\.md|Start/);
  await docs.revalidatePath("/", page);
  assert.match(await (await get("/sitemap.xml")).text(), /<loc>https:\/\/public\.example\/<\/loc>/);
  assert.match(await (await get("/llms.txt")).text(), /Start & learn/);
  assert.equal((await get("/")).headers.get("vary"), null);
});

test("an in-flight or failed update cannot expose partial output or replace the last good source", async (t) => {
  const docs = await createHandler({ metadataBase, pages: { "/guide": { ...page, markdown } } });
  const get = await listen(t, docs);
  const previous = new Map();
  for (const path of ["/guide", "/guide.md", "/llms.txt", "/sitemap.xml"])
    previous.set(path, await (await get(path)).text());
  async function unchanged() {
    for (const [path, body] of previous) assert.equal(await (await get(path)).text(), body);
    assert.equal((await get("/new.md")).status, 404);
  }
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const error = new Error("renderer failed");
  const update = docs.revalidatePath("/guide", {
    metadata: { title: "New" },
    markdown: { path: "/new.md", content: "replacement" },
    default() {
      entered.resolve();
      return gate.promise;
    },
  });
  await entered.promise;
  await unchanged();
  gate.reject(error);
  await assert.rejects(update, (e) => e === error);
  await assert.rejects(docs.revalidatePath("/guide", { ...page, markdown: "\ud800" }), {
    code: "INVALID_INPUT",
  });
  await assert.rejects(docs.revalidatePath("/guide", null), { code: "INVALID_INPUT" });
  await docs.revalidatePath("/guide");
  await unchanged();
});

test("overlapping edits are ordered per route and Markdown ownership is checked at publication", async (t) => {
  const docs = await createHandler({ metadataBase, pages: { "/a": page, "/b": page } });
  const get = await listen(t, docs);
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const shared = { path: "/shared.md", content: "A" };
  const first = docs.revalidatePath("/a", {
    metadata,
    markdown: shared,
    default() {
      entered.resolve();
      return gate.promise;
    },
  });
  await entered.promise;
  const second = docs.revalidatePath("/a", { ...page, default: () => "last", markdown });
  await docs.revalidatePath("/b", { ...page, markdown: { ...shared, content: "B" } });
  assert.equal(await (await get("/shared.md")).text(), "B");
  assert.equal((await get("/a.md")).status, 404);
  gate.resolve("first");
  await assert.rejects(first, { code: "INVALID_INPUT" });
  await second;
  assert.match(await (await get("/a")).text(), /<body>last<\/body>/);
  assert.equal(await (await get("/a.md")).text(), markdown);
  assert.equal(await (await get("/shared.md")).text(), "B");
  await assert.rejects(
    docs.revalidatePath("/b", { ...page, markdown: { path: "/a.md", content: "taken" } }),
    { code: "INVALID_INPUT" },
  );
  assert.equal(await (await get("/shared.md")).text(), "B");
});

test("only trusted host calls can refresh known HTML routes, preserving a curated index", async (t) => {
  const docs = await createHandler({
    metadataBase,
    pages: { "/guide": { ...page, markdown } },
    llmsTxt: "# Curated",
  });
  const get = await listen(t, docs);
  for (const path of [
    "/new",
    "/guide.md",
    "/guide?x",
    "/sitemap.xml",
    "/llms.txt",
    "/guide/..",
    null,
  ]) {
    await assert.rejects(docs.revalidatePath(path, page), { code: "INVALID_INPUT" });
  }
  assert.equal((await get("/guide", {}, "POST")).status, 405);
  await docs.revalidatePath("/guide", { metadata: { title: "New" }, default: () => "<new>" });
  assert.match(await (await get("/guide")).text(), /&lt;new&gt;/);
  assert.equal(await (await get("/llms.txt")).text(), "# Curated");
  assert.equal((await get("/guide.md")).status, 404);
});
