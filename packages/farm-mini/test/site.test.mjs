import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { createApp, createHandler, renderFiles } from "@farm.js/mini/node";
import { listen, serve, siteUrl } from "./serve.mjs";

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

test("a Farm.js root layout's metadataBase works in place of the site's url", async () => {
  const write = (address) =>
    renderFiles({ metadata: { ...site, ...address }, pages: { "/docs": { ...page, markdown } } });
  const files = await write({ url: siteUrl });
  assert.ok(files.get("sitemap.xml").includes(`<loc>${siteUrl}/docs</loc>`));
  assert.deepEqual(await write({ metadataBase: new URL(siteUrl) }), files);
});

test("an indexed page gets Open Graph tags, except the ones its shell already has", async (t) => {
  const url = siteUrl + "/docs";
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
  // This shell has no place of its own for the description.
  assert.equal(html.match(/<meta name="description" content="First steps\.">/g).length, 1);

  const image = { url: "/og.png", width: 1200 };
  const branded = await serve(
    t,
    { "/docs": page },
    {
      metadata: { openGraph: { images: image }, twitter: { card: "summary", images: image } },
      shell:
        "<meta content='/brand.png' property='og:image'><meta name=twitter:card content=player>" +
        '<meta name="description" content="Ours">{{farm:headHtml}}{{farm:bodyHtml}}',
    },
  );
  const head = await (await branded("/docs")).text();
  assert.deepEqual(head.match(/og:image[:\w]*|twitter:\w+|name="description"/g), [
    "og:image",
    "twitter:card",
    'name="description"',
    "twitter:image",
  ]);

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
    url: siteUrl + "/",
  });
  const index = await (await get("/llms.txt")).text();
  assert.ok(index.startsWith("# Example docs\n\n> Guides for Example.\n\n## Pages\n\n- [Start"));
});

test("site metadata reaches every page, and a page's own fields go over it", async (t) => {
  const shared = {
    title: { default: "Example docs", template: "%s | Example docs" },
    description: "Guides for Example.",
    openGraph: { siteName: "Example", images: { url: "/og.png", width: 1200, height: 630 } },
    twitter: { card: "summary_large_image", site: "@example" },
    icons: { icon: "/icon.svg", apple: "/apple.png" },
    verification: { google: "token" },
    jsonLd: { "@type": "Organization", name: "Example" },
  };
  const get = await serve(
    t,
    {
      "/": { metadata: {}, default: () => "Home" },
      "/guide": { ...page, markdown },
      "/news": {
        metadata: {
          title: { absolute: "News" },
          openGraph: { type: "article", publishedTime: "2026-12-31", tags: ["a", "b"] },
          jsonLd: { "@type": "Article" },
        },
        default: () => "",
      },
    },
    { metadata: shared, notFound: { metadata: { title: "Lost" }, default: () => "" } },
  );
  const [home, guide, news, lost] = await Promise.all(
    ["/", "/guide", "/news", "/missing"].map(async (path) => (await get(path)).text()),
  );
  for (const html of [home, guide, news, lost]) {
    for (const tag of [
      '<meta property="og:site_name" content="Example">',
      '<meta property="og:image" content="https://public.example/og.png">',
      '<meta property="og:image:width" content="1200">',
      '<meta name="twitter:card" content="summary_large_image">',
      '<link rel="icon" href="https://public.example/icon.svg">',
      '<link rel="apple-touch-icon" href="https://public.example/apple.png">',
      '<meta name="google-site-verification" content="token">',
      '{"@type":"Organization","name":"Example"}',
    ])
      assert.equal(html.split(tag).length, 2, tag);
  }
  assert.match(home, /<title>Example docs<\/title><meta name="description" content="Guides for/);
  assert.match(guide, /<title>Start &amp; learn \| Example docs<\/title>/);
  assert.equal(openGraph(guide).title, "Start &amp; learn | Example docs");
  assert.equal(openGraph(guide).description, "First steps.");
  assert.match(news, /<title>News<\/title>/);
  assert.equal(openGraph(news).type, "article");
  assert.match(news, /"article:published_time" content="2026-12-31"/);
  assert.equal(news.match(/"article:tag"/g).length, 2);
  assert.match(news, /\{"@type":"Organization".+\{"@type":"Article"\}/s);
  assert.match(lost, /<title>Lost \| Example docs<\/title>/);
  assert.match(lost, /<meta name="robots" content="noindex">/);

  const index = await (await get("/llms.txt")).text();
  assert.ok(index.startsWith("# Example\n\n> Guides for Example.\n"));
  assert.match(index, /\[Example docs\]\(https:\/\/public\.example\/\)\n- \[Start & learn\]/);
  assert.equal(schema(guide).name, "Start & learn");
  assert.equal(schema(guide).isPartOf.name, "Example");
});

test("a page can name another address, and its Markdown agrees", async (t) => {
  const at = (alternates) => ({ ...page, markdown, metadata: { ...metadata, alternates } });
  const own = "https://public.example";
  const get = await serve(t, {
    "/copy": at({ canonical: "https://blog.example/post" }),
    "/guide": at({
      canonical: "./",
      languages: { de: "./de", fr: [{ url: "/fr/guide", title: "Français" }] },
      types: { "application/rss+xml": "/feed.xml" },
    }),
    "/raw": at({ types: { "text/markdown": "https://cdn.example/raw.md" } }),
  });
  const links = (html) =>
    [...html.matchAll(/<link rel="(?:canonical|alternate)" ([^>]*)>/g)].map(([, link]) => link);
  const copy = await (await get("/copy")).text();
  assert.equal(links(copy)[0], 'href="https://blog.example/post"');
  assert.equal(openGraph(copy).url, "https://blog.example/post");
  assert.equal(schema(copy).url, "https://blog.example/post");
  const source = await get("/copy.md");
  assert.equal(source.headers.get("link"), '<https://blog.example/post>; rel="canonical"');
  assert.deepEqual(links(await (await get("/guide")).text()), [
    `href="${own}/guide"`,
    `href="${own}/guide/de" hreflang="de"`,
    `href="${own}/fr/guide" hreflang="fr" title="Français"`,
    `href="${own}/guide.md" type="text/markdown"`,
    `href="${own}/feed.xml" type="application/rss+xml"`,
  ]);
  assert.deepEqual(links(await (await get("/raw")).text()), [
    `href="${own}/raw"`,
    'href="https://cdn.example/raw.md" type="text/markdown"',
  ]);
});

test("a noindex rule in any form keeps a page out of every list", async (t) => {
  const at = (robots) => ({ ...page, markdown, metadata: { ...metadata, robots } });
  const pages = {
    "/a": at("NoIndex, follow"),
    "/b": at("none"),
    "/c": at({ index: false, follow: false }),
    "/shown": at({ index: true, "max-snippet": -1, "max-image-preview": "none" }),
    "/bot": at({ googleBot: { index: false } }),
  };
  const listed = async (get) => {
    const sitemap = await (await get("/sitemap.xml")).text();
    return Array.from(
      sitemap.matchAll(/<loc>https:\/\/public\.example(.+?)<\/loc>/g),
      ([, p]) => p,
    );
  };
  const get = await serve(t, pages);
  assert.deepEqual(await listed(get), ["/shown", "/bot"]);
  assert.match(await (await get("/c")).text(), /name="robots" content="noindex, nofollow"/);
  assert.match(
    await (await get("/shown")).text(),
    /name="robots" content="index, max-snippet:-1, max-image-preview:none"/,
  );
  assert.match(await (await get("/bot")).text(), /name="googlebot" content="noindex"/);
  for (const path of ["/a.md", "/b.md", "/c.md"]) assert.equal((await get(path)).status, 404);

  const staging = await serve(t, { ...pages, "/plain": page }, { metadata: { robots: "noindex" } });
  assert.deepEqual(await listed(staging), ["/shown", "/bot"]);
  assert.match(await (await staging("/plain")).text(), /name="robots" content="noindex"/);
});

test("a wrong metadata field is refused by its full name", async () => {
  const wrong = [
    ["`metadata.opengraph`, `metadata.og`", { opengraph: {}, og: {} }],
    ["`metadata.openGraph.sitename`", { openGraph: { sitename: "x" } }],
    ["Pass an object for `metadata.twitter`", { twitter: null }],
    ["Pass a string for `metadata.description`", { description: 4 }],
    ["Pass a string for `metadata.keywords`", { keywords: ["a", 4] }],
    ["Pass a string for `metadata.title.default`", { title: { default: 4 } }],
    ["Set `metadata.openGraph.images` to a URL", { openGraph: { images: "http://" } }],
    ["Add `url` to `metadata.openGraph.images`", { openGraph: { images: [{ alt: "x" }] } }],
    [
      "Set `metadata.openGraph.images.width` to a number",
      { openGraph: { images: { url: "/a.png", width: "wide" } } },
    ],
    ["Add `playerUrl` to `metadata.twitter.players`", { twitter: { players: { width: 1 } } }],
    ["Set `metadata.robots.index` to true or false", { robots: { index: "no" } }],
    ["`metadata.robots.googleBot.noIndex`", { robots: { googleBot: { noIndex: true } } }],
    [
      "Set `metadata.openGraph.publishedTime` to a Date",
      { openGraph: { type: "article", publishedTime: "soon" } },
    ],
    ["Remove NUL and unpaired surrogates from `metadata.other`", { other: { "a\0": "b" } }],
    ["Pass an object for `metadata.jsonLd`", { jsonLd: "{}" }],
  ];
  const create = (site, own) =>
    createHandler({
      metadata: { url: siteUrl, ...site },
      pages: { "/a": { ...page, metadata: { ...metadata, ...own } } },
    });
  for (const [message, bad] of wrong) {
    const refused = (code) => (error) => {
      assert.equal(error.code, code);
      assert.ok(error.message.includes(message), error.message);
      assert.equal(error.message.endsWith('Check "/a".'), code === "INVALID_INPUT");
      return true;
    };
    await assert.rejects(create({}, bad), refused("INVALID_INPUT"));
    await assert.rejects(create(bad), refused("INVALID_OPTIONS"));
  }
  for (const [message, metadata] of [
    ["Set `metadata.url` to an HTTP(S) origin without a path", undefined],
    ["Set `metadata.url` to an HTTP(S) origin without a path", null],
    ["Set `metadata.url` to an HTTP(S) origin without a path", { title: "Docs" }],
    ["Set `metadata.url` to an HTTP(S) origin without a path", { url: siteUrl + "/docs" }],
    ["Set `metadata.metadataBase` to an HTTP(S) origin", { metadataBase: siteUrl + "/docs" }],
    [
      "`metadata.url` or `metadata.metadataBase`, not both",
      { url: siteUrl, metadataBase: siteUrl },
    ],
    ["Mark the page's title with %s", { url: siteUrl, title: { template: "Docs" } }],
    ["`metadata.lastModified`", { url: siteUrl, lastModified: "2026-12-31" }],
  ]) {
    await assert.rejects(createHandler({ metadata, pages: { "/": page } }), (error) => {
      assert.equal(error.code, "INVALID_OPTIONS");
      assert.ok(error.message.includes(message), error.message);
      return true;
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
    assert.ok(sitemap.includes(`<loc>${siteUrl}${path}</loc><lastmod>${date}</lastmod></url>`));
    assert.equal(schema(await (await get(path)).text()).dateModified, date);
  }
  assert.ok(sitemap.includes(`<loc>${siteUrl}/unknown</loc></url>`));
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
      await assert.rejects(createHandler({ metadata: { url: siteUrl }, pages: { "/a": draft } }), {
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
  await assert.rejects(
    createHandler({ metadata: { url: siteUrl }, pages: { "/": page }, robotsTxt: "\0" }),
    {
      code: "INVALID_OPTIONS",
    },
  );
});

test("llms-full.txt joins the authored Markdown of indexed pages", async (t) => {
  const docs = await createHandler({
    metadata: { url: siteUrl, ...site },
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

test("a site's own heading ids find the same sections", async (t) => {
  const guide = "# Guide\n\n## What’s new?\n\nIt.\n\n## v1.1\n\nOld.\n\n## V 11\n\nNew.";
  const get = await serve(t, { "/guide": { ...page, markdown: guide } });
  const read = async (id) => {
    const res = await get("/guide.md?section=" + encodeURIComponent(id));
    return [res.status, (await res.text()).split("\n")[0]];
  };
  for (const id of ["whats-new", "what-s-new", "What’s new?", "whats_new"])
    assert.deepEqual(await read(id), [200, "## What’s new?"], id);
  assert.deepEqual(await read("v11"), [200, "## v1.1"]);
  assert.deepEqual(await read("v-11"), [200, "## V 11"]);
  // This fits both headings, and the wrong one would look right.
  assert.deepEqual(await read("v1-1"), [404, "# Section not found"]);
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
  assert.doesNotMatch(html, /canonical|ld\+json/);
  const head = await own("/missing", {}, "HEAD");
  assert.equal(head.status, 404);
  assert.equal(head.headers.get("content-length"), String(Buffer.byteLength(html)));
  assert.doesNotMatch(await (await own("/sitemap.xml")).text(), /Lost/);
  await assert.rejects(
    createHandler({ metadata: { url: siteUrl }, pages: { "/": page }, notFound: null }),
    {
      code: "INVALID_INPUT",
    },
  );
});

test("a not-found page refuses the fields a 404 never uses", async () => {
  const lost = { metadata: { title: "Lost" }, default: () => "Not here." };
  const create = (notFound) =>
    createHandler({
      metadata: { url: siteUrl },
      pages: { "/": page },
      notFound: { ...lost, ...notFound },
    });
  await create({});
  for (const [field, notFound] of [
    ["markdown", { markdown: "# Lost" }],
    ["metadata.robots", { metadata: { title: "Lost", robots: { index: true } } }],
    ["metadata.lastModified", { metadata: { title: "Lost", lastModified: "2026-12-31" } }],
    [
      "metadata.robots",
      {
        metadata: undefined,
        generateMetadata: () => ({ title: "Lost", robots: { index: false } }),
      },
    ],
  ]) {
    await assert.rejects(create(notFound), {
      code: "INVALID_INPUT",
      message:
        `Remove \`${field}\`. A 404 is never indexed, dated or served as Markdown. ` +
        "Check `notFound`.",
    });
  }
});

test("an error names the page or option to fix", async () => {
  const create = (options) =>
    createHandler({ metadata: { url: siteUrl }, pages: { "/a": page }, ...options });
  const broken = [
    ["metadata.title", { ...page, metadata: {} }],
    ["fields: `metadata.url`", { ...page, metadata: { ...metadata, url: siteUrl } }],
    ["fields: `metadata.metadataBase`", { ...page, metadata: { metadataBase: siteUrl } }],
    ["metadata.lastModified", { ...page, metadata: { ...metadata, lastModified: "soon" } }],
    ["metadata.robots.index", { ...page, metadata: { ...metadata, robots: { index: "no" } } }],
    ["markdown.path", { ...page, markdown: 42 }],
    ["a default function", { metadata }],
  ];
  const docs = await create({ pages: { "/a": page, "/docs/b": page } });
  for (const [field, bad] of broken) {
    const named = (name) => (error) => {
      assert.equal(error.name, "MiniError");
      assert.equal(error.code, "INVALID_INPUT");
      assert.ok(error.message.includes(field), error.message);
      assert.ok(error.message.endsWith(` Check ${name}.`), error.message);
      assert.ok(!error.cause.message.includes("Check"));
      return true;
    };
    await assert.rejects(create({ pages: { "/a": page, "/docs/b": bad } }), named('"/docs/b"'));
    await assert.rejects(docs.revalidatePath("/docs/b", bad), named('"/docs/b"'));
  }
  await assert.rejects(create({ notFound: { default: () => "" } }), {
    message: "Pass a string for `metadata.title`. Check `notFound`.",
  });
  await assert.rejects(create({ pages: { "/a": { ...page, metadata: { title: "a\0" } } } }), {
    message: 'Remove NUL and unpaired surrogates from `metadata.title`. Check "/a".',
  });
  await assert.rejects(create({ pages: { "/a": page, "/blog/[slug]": page } }), {
    code: "INVALID_INPUT",
    message: /such as \/docs\/guide .+ Check "\/blog\/\[slug\]"\.$/,
  });

  const unknown = (names) => ({
    code: "INVALID_OPTIONS",
    message: `Correct or remove unknown options: ${names}.`,
  });
  await assert.rejects(create({ redirect: {} }), unknown("`redirect`"));
  await assert.rejects(create({ sitemap: false, agent: {} }), unknown("`sitemap`, `agent`"));
  await assert.rejects(
    renderFiles({ metadata: { url: siteUrl }, pages: { "/a": page }, redirects: {} }),
    unknown("`redirects`"),
  );
  assert.throws(() => createApp({ url: siteUrl }), unknown("`url`"));
  for (const config of [null, "rust", []]) {
    assert.throws(() => createApp(config), { code: "INVALID_OPTIONS", message: /as an object/ });
  }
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
    assert.rejects(createHandler({ metadata: { url: siteUrl }, pages, redirects }), {
      name: "MiniError",
    });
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
    metadata: { url: siteUrl },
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
    metadata: { url: siteUrl, ...site },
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

  const plain = await renderFiles({ metadata: { url: siteUrl }, pages: { "/a": page } });
  assert.deepEqual([...plain.keys()].sort(), ["a.html", "llms.txt", "robots.txt", "sitemap.xml"]);
  await assert.rejects(
    renderFiles({ metadata: { url: siteUrl }, pages: { "/": page, "/index": page } }),
    {
      code: "INVALID_INPUT",
      message: /index\.html/,
    },
  );
  await assert.rejects(
    renderFiles({ metadata: { url: siteUrl }, pages: { "/a": page }, redirects: {} }),
    {
      code: "INVALID_OPTIONS",
    },
  );
});
