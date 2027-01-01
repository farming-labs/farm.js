import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { createHandler, renderFiles } from "@farm.js/mini/node";
import { listen, metadataBase, serve } from "./serve.mjs";

const metadata = { title: "Start & learn", description: "First steps." };
const page = { metadata, default: () => "<b>hello</b>" };
const markdown = "# Start & learn\n\n雪\n";
const site = { title: "Example docs", description: "Guides for Example." };

const openGraph = (html) =>
  Object.fromEntries(
    [...html.matchAll(/<meta property="og:(\w+)" content="([^"]*)">/g)].map(([, k, v]) => [k, v]),
  );
const schema = (html) =>
  JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/s)[1]);

test("an indexed page gets Open Graph tags, except the ones its shell already has", async (t) => {
  const url = metadataBase + "/docs";
  const get = await serve(t, { "/docs": page }, { metadata: site });
  assert.deepEqual(openGraph(await (await get("/docs")).text()), {
    type: "website",
    site_name: "Example docs",
    title: "Start &amp; learn",
    description: "First steps.",
    url,
  });

  const shell =
    '<head><meta property="og:title" content="{{farm:title}} | Docs">{{farm:headHtml}}</head>{{farm:bodyHtml}}';
  const own = await serve(t, { "/docs": page }, { shell });
  const html = await (await own("/docs")).text();
  assert.equal(html.match(/og:title/g).length, 1);
  assert.equal(openGraph(html).title, "Start &#38; learn | Docs");
  assert.equal(openGraph(html).url, url);
  assert.doesNotMatch(html, /og:site_name/);

  const bare = await serve(t, { "/docs": { metadata: { title: "Guide" }, default: () => "" } });
  assert.deepEqual(openGraph(await (await bare("/docs")).text()), {
    type: "website",
    title: "Guide",
    url,
  });
});

test("site metadata names the site in structured data and the generated index", async (t) => {
  const get = await serve(t, { "/docs": { ...page, markdown } }, { metadata: site });
  assert.deepEqual(schema(await (await get("/docs")).text()).isPartOf, {
    "@type": "WebSite",
    name: site.title,
    description: site.description,
    url: metadataBase + "/",
  });
  const index = await (await get("/llms.txt")).text();
  assert.ok(index.startsWith("# Example docs\n\n> Guides for Example.\n\n## Pages\n\n- [Start"));
  for (const metadata of [null, {}, { title: 4 }, { title: "a", description: "\0" }]) {
    await assert.rejects(createHandler({ metadataBase, pages: { "/": page }, metadata }), {
      code: "INVALID_OPTIONS",
    });
  }
});

test("lastModified dates the sitemap and structured data, and is never guessed", async (t) => {
  const dated = (lastModified) => ({ ...page, metadata: { ...metadata, lastModified } });
  const get = await serve(t, {
    "/day": dated("2026-12-31"),
    "/time": dated(new Date("2026-12-30T10:20:30Z")),
    "/zone": dated("2026-12-29T10:20:30+03:00"),
    "/unknown": page,
  });
  const sitemap = await (await get("/sitemap.xml")).text();
  for (const [path, date] of [
    ["/day", "2026-12-31"],
    ["/time", "2026-12-30T10:20:30.000Z"],
    ["/zone", "2026-12-29T10:20:30+03:00"],
  ]) {
    assert.ok(
      sitemap.includes(`<loc>${metadataBase}${path}</loc><lastmod>${date}</lastmod></url>`),
    );
    assert.equal(schema(await (await get(path)).text()).dateModified, date);
  }
  assert.ok(sitemap.includes(`<loc>${metadataBase}/unknown</loc></url>`));
  assert.equal("dateModified" in schema(await (await get("/unknown")).text()), false);
  for (const value of [
    null,
    1798761600000,
    "yesterday",
    "12/31/2026",
    "2026-13-01",
    "2026-02-31",
    "2025-02-29T10:00:00Z",
    new Date(NaN),
  ])
    for (const robots of [{ index: true }, { index: false }]) {
      const draft = { ...page, metadata: { ...metadata, lastModified: value, robots } };
      await assert.rejects(createHandler({ metadataBase, pages: { "/a": draft } }), {
        code: "INVALID_INPUT",
        message: /lastModified/,
      });
    }
});

test("robots.txt allows every crawler and links the sitemap unless the site has its own", async (t) => {
  const get = await serve(t, { "/": page });
  const res = await get("/robots.txt");
  assert.match(res.headers.get("content-type"), /^text\/plain/);
  assert.equal(
    await res.text(),
    "User-agent: *\nAllow: /\n\nSitemap: https://public.example/sitemap.xml\n",
  );
  const robotsTxt = "User-agent: GPTBot\nDisallow: /\n";
  const own = await serve(t, { "/": page }, { robotsTxt });
  assert.equal(await (await own("/robots.txt")).text(), robotsTxt);
  await assert.rejects(createHandler({ metadataBase, pages: { "/": page }, robotsTxt: "\0" }), {
    code: "INVALID_OPTIONS",
  });
});

test("llms-full.txt joins the authored Markdown of indexed pages", async (t) => {
  const docs = await createHandler({
    metadataBase,
    metadata: site,
    llmsTxt: "# Curated",
    pages: {
      "/a": { ...page, markdown: "---\ntitle: Start\n---\n\n# Start\n\nRun it.\n" },
      "/b": { ...page, markdown: { path: "/files/b.md", content: "# Second" } },
      "/html": page,
      "/draft": { ...page, markdown, metadata: { title: "Draft", robots: { index: false } } },
    },
  });
  const get = await listen(t, docs);
  assert.equal(
    await (await get("/llms-full.txt")).text(),
    [
      "# Example docs",
      "> Guides for Example.",
      "## Start & learn",
      "URL: https://public.example/a.md",
      "First steps.",
      "# Start\n\nRun it.",
      "---",
      "## Start & learn",
      "URL: https://public.example/files/b.md",
      "First steps.",
      "# Second",
    ].join("\n\n") + "\n",
  );
  await docs.revalidatePath("/a", page);
  await docs.revalidatePath("/b", page);
  assert.equal((await get("/llms-full.txt")).status, 404);
});

test("an agent can read a page's outline or one of its sections", async (t) => {
  const guide = [
    "---\ntitle: Guide\n---",
    "# Use `farm`",
    "Start here.",
    "## Install",
    "```sh\n# Not a heading\n~~~\npnpm add\n```",
    "### On Windows ###",
    "Use PowerShell.",
    "## Install",
    "Again.",
    "## [Más](/more) & done",
    "End.",
  ].join("\n\n");
  const get = await serve(t, {
    "/guide": { ...page, markdown: { path: "/files/guide.md", content: guide } },
    "/plain": { ...page, markdown: "No headings." },
  });
  const outline = await get("/files/guide.md?outline");
  assert.equal(outline.status, 200);
  assert.match(outline.headers.get("content-type"), /^text\/markdown/);
  const text = await outline.text();
  assert.equal(
    text,
    `# Outline of /files/guide.md

About 47 tokens in total. Request one section with \`?section=<id>\`.

- [Use farm](/files/guide.md?section=use-farm) ~41 tokens
  - [Install](/files/guide.md?section=install) ~22 tokens
    - [On Windows](/files/guide.md?section=on-windows) ~9 tokens
  - [Install](/files/guide.md?section=install-1) ~5 tokens
  - [Más & done](/files/guide.md?section=m%C3%A1s--done) ~7 tokens
`,
  );
  const page2 = await get("/guide?outline", { accept: "text/markdown" });
  assert.match(page2.headers.get("vary"), /\bAccept\b/);
  assert.equal(await page2.text(), text);

  for (const [id, section] of [
    ["install", guide.slice(guide.indexOf("## Install"), guide.indexOf("\n\n## Install\n\nAgain"))],
    ["install-1", "## Install\n\nAgain."],
    ["m%C3%A1s--done", "## [Más](/more) & done\n\nEnd."],
  ]) {
    const res = await get("/files/guide.md?utm_source=x&section=" + id);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), section + "\n");
    const headers = { "if-none-match": res.headers.get("etag") };
    assert.equal((await get("/files/guide.md?section=" + id, headers)).status, 304);
  }
  for (const id of ["", "not-a-heading", "<b>"]) {
    const res = await get("/files/guide.md?section=" + id, { "if-none-match": "*" });
    assert.equal(res.status, 404);
    const body = await res.text();
    assert.match(body, /^# Section not found\n/);
    assert.ok(body.includes("\n- `install-1`\n") && !body.includes("<b>"));
  }
  assert.match(await (await get("/plain.md?outline")).text(), /\nThis page has no headings\.\n$/);
  assert.equal(await (await get("/files/guide.md?utm_source=x")).text(), guide);
  assert.match(await (await get("/guide?outline")).text(), /^<!doctype html>/);
});

test("every heading outside a code block can be read by its own id", async (t) => {
  const guide = [
    "```md\n```js\n# Inside\n```",
    "```npx``` starts it.",
    "# !!!",
    "## Section",
    "## Setup",
    "## Setup",
    "## Setup 1",
  ].join("\n\n");
  const huge = "# A\n".repeat(150_000);
  const get = await serve(t, {
    "/guide": { ...page, markdown: guide },
    "/huge": { ...page, markdown: huge },
  });
  const outline = await (await get("/guide.md?outline")).text();
  const ids = [...outline.matchAll(/\?section=([\w-]+)\)/g)].map(([, id]) => id);
  assert.deepEqual(ids, ["section", "section-1", "setup", "setup-1", "setup-1-1"]);
  assert.equal(await (await get("/guide.md?section=section-1")).text(), "## Section\n");
  assert.equal(await (await get("/guide.md?section=setup-1-1")).text(), "## Setup 1\n");

  // One oversized page must not take the server down.
  const list = await (await get("/huge.md?outline")).text();
  assert.ok(list.endsWith("](/huge.md?section=a-149999) ~1 tokens\n"));
  assert.equal(await (await get("/huge.md?section=a-149999")).text(), "# A\n");
  assert.equal((await get("/huge.md?section=b")).status, 404);
});

test("a missing page answers in the format the reader asked for", async (t) => {
  const get = await serve(t, { "/a": { ...page, markdown } });
  const plain = await get("/missing");
  assert.equal(plain.status, 404);
  assert.match(plain.headers.get("content-type"), /^text\/plain/);
  assert.equal(await plain.text(), "Page not found.\n");
  for (const [path, headers] of [
    ["/missing", { accept: "text/markdown" }],
    ["/docs/missing.md", {}],
  ]) {
    const res = await get(path, headers);
    assert.equal(res.status, 404);
    assert.match(res.headers.get("content-type"), /^text\/markdown/);
    assert.match(res.headers.get("vary"), /\bAccept\b/);
    assert.match(await res.text(), /^# Page not found\n.+https:\/\/public\.example\/llms\.txt/s);
  }

  const own = await serve(
    t,
    { "/a": page },
    { notFound: { metadata: { title: "Lost" }, default: () => "Try the <search>." } },
  );
  const res = await own("/missing", { "if-none-match": "*" });
  const html = await res.text();
  assert.equal(res.status, 404);
  assert.match(html, /<title>Lost<\/title>/);
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /Try the &lt;search&gt;\./);
  assert.doesNotMatch(html, /canonical|og:|ld\+json/);
  const head = await own("/missing", {}, "HEAD");
  assert.equal(head.status, 404);
  assert.equal(head.headers.get("content-length"), String(Buffer.byteLength(html)));
  assert.doesNotMatch(await (await own("/sitemap.xml")).text(), /Lost/);
  await assert.rejects(createHandler({ metadataBase, pages: { "/": page }, notFound: null }), {
    code: "INVALID_INPUT",
  });
});

test("moved paths and trailing slashes redirect to the page that is served", async (t) => {
  const pages = { "/": page, "/docs/start": { ...page, markdown } };
  const get = await serve(t, pages, {
    redirects: { "/docs/begin": "/docs/start", "/docs/begin.md": "/docs/start.md", "/home": "/" },
  });
  for (const [from, to] of [
    ["/docs/begin?ref=mail", "/docs/start?ref=mail"],
    ["/docs/begin.md", "/docs/start.md"],
    ["/home", "/"],
    ["/docs/start/", "/docs/start"],
    ["/docs/start/?a=//evil.example", "/docs/start?a=//evil.example"],
    ["/sitemap.xml/", "/sitemap.xml"],
  ]) {
    const res = await get(from);
    assert.equal(res.status, 301, from);
    assert.equal(res.headers.get("location"), to);
    assert.equal(res.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  }
  for (const path of ["//evil.example/", "//evil.example", "/docs/", "/docs/start//"])
    assert.equal((await get(path)).status, 404, path);

  const bad = (redirects) =>
    assert.rejects(createHandler({ metadataBase, pages, redirects }), { name: "MiniError" });
  for (const redirects of [
    null,
    [],
    { "/old": "/missing" },
    { "/old": "https://evil.example" },
    { "/old": "/docs/start?x" },
    { "/old": 4 },
    { "/docs/start": "/" },
    { "/docs/start.md": "/" },
    { "/old/": "/" },
    { "//old": "/" },
    { "/robots.txt": "/" },
    { "/a": "/b", "/b": "/a" },
  ])
    await bad(redirects);
});

// fetch decodes bodies, so read the bytes on the wire.
function raw(get, path, headers) {
  return get(path, {}, "HEAD").then(
    ({ url }) =>
      new Promise((resolve, reject) => {
        request(url, { headers }, async (res) => {
          const body = Buffer.concat(await res.toArray());
          resolve({ status: res.statusCode, headers: res.headers, body });
        })
          .on("error", reject)
          .end();
      }),
  );
}

test("a finished body is compressed once per encoding, with its own validator", async (t) => {
  const text = "Run the server. ".repeat(400);
  const docs = await createHandler({
    metadataBase,
    pages: { "/a": { ...page, default: () => text, markdown: text }, "/small": page },
  });
  const get = await listen(t, docs);
  const identity = await raw(get, "/a");
  const tags = new Set([identity.headers.etag]);
  assert.equal(identity.headers["content-encoding"], undefined);
  assert.match(identity.headers.vary, /Accept-Encoding/);
  for (const [accept, encoding, decode] of [
    ["gzip, deflate, br, zstd", "br", brotliDecompressSync],
    ["gzip, deflate", "gzip", gunzipSync],
    ["br;q=0, GZIP;q=0.5", "gzip", gunzipSync],
    ["br;q=0.1, gzip;q=1", "gzip", gunzipSync],
    ["gzip;q=0.5, br;q=0.5", "br", brotliDecompressSync],
  ]) {
    const headers = { "accept-encoding": accept };
    const res = await raw(get, "/a", headers);
    assert.equal(res.headers["content-encoding"], encoding, accept);
    assert.ok(res.body.length < identity.body.length / 4);
    assert.equal(res.headers["content-length"], String(res.body.length));
    assert.ok(decode(res.body).equals(identity.body));
    const again = await raw(get, "/a", { ...headers, "if-none-match": res.headers.etag });
    assert.equal(again.status, 304);
    assert.equal(
      (await raw(get, "/a", { ...headers, "if-none-match": identity.headers.etag })).status,
      200,
    );
    tags.add(res.headers.etag);
    const md = await raw(get, "/a", { ...headers, accept: "text/markdown" });
    assert.equal(decode(md.body).toString(), text);
  }
  assert.equal(tags.size, 3);
  for (const accept of [
    "identity",
    "br;q=0",
    "brotli",
    "gzip;q=0.000, br; q=0",
    "br;q=0.5, identity",
    "br;q=2",
    "*",
  ])
    assert.equal(
      (await raw(get, "/a", { "accept-encoding": accept })).headers["content-encoding"],
      undefined,
      accept,
    );
  assert.equal(
    (await raw(get, "/small", { "accept-encoding": "br" })).headers["content-encoding"],
    undefined,
  );
  await docs.revalidatePath("/a", { ...page, default: () => "Stop the server. ".repeat(400) });
  const fresh = await raw(get, "/a", { "accept-encoding": "br" });
  assert.match(brotliDecompressSync(fresh.body).toString(), /Stop the server/);
});

test("renderFiles returns every public file for a static host", async () => {
  const options = {
    metadataBase,
    metadata: site,
    pages: {
      "/": { ...page, markdown },
      "/docs/start": { ...page, markdown: { path: "/files/start.md", content: markdown } },
      "/docs/v1.2": page,
      "/about.html": page,
    },
    notFound: page,
  };
  const files = await renderFiles(options);
  assert.deepEqual([...files.keys()].sort(), [
    "404.html",
    "about.html",
    "docs/start.html",
    "docs/v1.2.html",
    "files/start.md",
    "index.html",
    "index.md",
    "llms-full.txt",
    "llms.txt",
    "robots.txt",
    "sitemap.xml",
  ]);
  const handler = await createHandler({ ...options, mcp: false });
  const served = async (path) => {
    const chunks = [];
    const res = { writeHead: () => res, end: (body) => chunks.push(body) };
    handler({ url: path, method: "GET", headers: {} }, res);
    return Buffer.concat(chunks);
  };
  for (const [path, file] of [
    ["/", "index.html"],
    ["/docs/start", "docs/start.html"],
    ["/files/start.md", "files/start.md"],
    ["/missing", "404.html"],
    ["/llms.txt", "llms.txt"],
    ["/llms-full.txt", "llms-full.txt"],
    ["/robots.txt", "robots.txt"],
    ["/sitemap.xml", "sitemap.xml"],
  ])
    assert.ok((await served(path)).equals(files.get(file)), path);
  // Nothing answers MCP on a static host.
  assert.doesNotMatch(files.get("llms.txt").toString(), /mcp/i);

  const plain = await renderFiles({ metadataBase, pages: { "/a": page } });
  assert.deepEqual([...plain.keys()].sort(), ["a.html", "llms.txt", "robots.txt", "sitemap.xml"]);
  await assert.rejects(renderFiles({ metadataBase, pages: { "/": page, "/index": page } }), {
    code: "INVALID_INPUT",
    message: /index\.html/,
  });
  await assert.rejects(renderFiles({ metadataBase, pages: { "/a": page }, redirects: {} }), {
    code: "INVALID_OPTIONS",
  });
});
