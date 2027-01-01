import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mergeMetadata, renderMetadataHead } from "@farm.js/core/internal/production-runtime";
import { createApp, renderFiles } from "@farm.js/mini/node";

const site = {
  metadataBase: new URL("https://example.org"),
  title: { default: "Example", template: "%s | Example" },
  description: "Guides & notes.",
  keywords: ["docs", "", "guides"],
  author: "Example team",
  authors: [{ name: "Ada", url: "/ada" }, { name: "Bo" }],
  creator: "Example",
  publisher: "Example",
  robots: { index: true, follow: true, "max-snippet": -1, "max-image-preview": "large" },
  openGraph: {
    siteName: "Example",
    locale: "en_US",
    url: "https://example.org/start",
    images: [{ url: "/og.png", width: 1200, height: "630", alt: 'A "card"', type: "image/png" }],
  },
  twitter: { card: "summary_large_image", site: "@example", images: "/og.png" },
  icons: {
    icon: [{ url: "/icon.svg", type: "image/svg+xml", media: "(prefers-color-scheme: dark)" }],
    shortcut: "/favicon.ico",
    apple: new URL("https://cdn.example.org/apple.png"),
    other: { rel: "mask-icon", url: "/mask.svg", color: "#000" },
  },
  manifest: "/manifest.webmanifest",
  verification: { google: "g", bing: ["b1", "b2"], yandex: "y", other: { "fb:app_id": "1" } },
  other: { "theme-color": "#000", rating: 5, tags: ["a", "b"] },
  jsonLd: { "@context": "https://schema.org", "@type": "Organization", name: "</script>" },
};

const pages = {
  "a title in the site's template": { title: "Guide" },
  "no title": {},
  "its own default title": { title: { default: "Guide" }, description: "Read <this>." },
  "an exact title": { title: { absolute: "Guide" }, keywords: "one, two" },
  "an article": {
    title: "Post",
    authors: { name: "Cy", url: new URL("https://cy.example") },
    openGraph: {
      title: "A post",
      description: "Shared.",
      url: "/post",
      type: "article",
      images: ["/a.png", new URL("https://cdn.example.org/b.png")],
      videos: [
        "/clip.mp4",
        { url: "/b.mp4", secureUrl: "/c.mp4", type: "video/mp4", width: 640, height: 360 },
      ],
      publishedTime: "2026-12-31",
      modifiedTime: new Date("2027-01-01T00:00:00Z"),
      authors: ["Ada", "Bo"],
      section: "News",
      tags: "one",
    },
    jsonLd: [{ "@type": "Article" }, { "@type": "BreadcrumbList" }],
  },
  "a player": {
    title: "Clip",
    twitter: {
      card: undefined,
      creator: "@ada",
      title: "Watch",
      description: "A clip.",
      images: [{ url: "/poster.png", alt: "Poster", width: 1200 }],
      players: { playerUrl: "/player", streamUrl: "/clip.mp4", width: 1200, height: 630 },
    },
  },
  "other addresses": {
    title: "Moved",
    alternates: {
      canonical: "https://elsewhere.example/post?a=1&b=2",
      languages: { de: "/de", "x-default": [{ url: "/", title: "English" }] },
      types: { "application/rss+xml": [{ url: "/feed.xml", title: "Posts" }, "/all.xml"] },
    },
  },
  "addresses relative to the page": {
    title: "Nested",
    alternates: { canonical: "./", languages: { fr: "./fr/", en: "./?lang=en#top" } },
  },
  "a hidden page": { title: "Draft", robots: "noindex, nofollow" },
  "rules for one crawler": {
    title: "Partly hidden",
    robots: {
      index: false,
      follow: false,
      noarchive: true,
      nosnippet: false,
      noimageindex: true,
      "max-video-preview": 0,
      unavailable_after: "2027-01-01",
      googleBot: { index: true, "max-snippet": 20 },
    },
  },
  "a string for one crawler": { title: "Bot", robots: { googleBot: "noindex" } },
  "a list of icons": {
    title: "Icons",
    icons: ["/a.ico", { rel: "icon", url: "/b.svg", sizes: "any" }],
  },
  "one icon": { title: "Icon", icons: new URL("https://cdn.example.org/a.ico") },
  "fields it clears": {
    title: "Bare",
    description: undefined,
    keywords: undefined,
    robots: undefined,
  },
};

const decode = (value) =>
  value.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => {
    return { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" }[entity];
  });

const summary = ({ tag, name, property }) =>
  tag === "title" || name === "description" || /^og:(?:title|description)$/.test(property);

/**
 * The head as data, so spacing, escaping and core's marker for client navigation don't matter.
 * Mini writes the tags about the title and description first. The rest keep their order.
 */
function read(html) {
  const found = html.matchAll(
    /<(meta|link|title)\b([^>]*)>(?:([^<]*)<\/title>)?|<script[^>]*>(.*?)<\/script>/g,
  );
  const tags = Array.from(found, ([, tag, attributes, title, json]) => {
    if (json) return JSON.parse(json);
    if (tag === "title") return { tag, text: decode(title) };
    const pairs = attributes.matchAll(/([\w-]+)="([^"]*)"/g);
    const entries = Array.from(pairs, ([, name, value]) => [name, decode(value)]);
    return { tag, ...Object.fromEntries(entries) };
  }).filter(({ charset, name }) => !charset && name !== "viewport");
  return [...tags.filter(summary), ...tags.filter((tag) => !summary(tag))];
}

function fromCore(page, options) {
  const { title, tags } = renderMetadataHead(mergeMetadata(site, page), options);
  return read(`<title>${title}</title>${tags}`);
}

for (const [name, metadata] of Object.entries(pages)) {
  test(`${name} gets the same tags as in @farm.js/core`, async () => {
    const page = { metadata, default: () => "" };
    const live = await createApp({ metadata: site }).renderDocument(page);
    assert.deepEqual(read(live.toString()), fromCore(metadata));

    const files = await renderFiles({ metadata: site, pages: { "/docs/guide": page } });
    const fixed = read(files.get("docs/guide.html").toString());
    const expected = fromCore(metadata, { pathname: "/docs/guide" });
    const schema = fixed.findIndex((tag) => tag["@type"] === "WebPage");
    // An indexed page also describes itself. A hidden one has no address to announce.
    if (schema !== -1) fixed.splice(schema, 1);
    else
      expected.splice(
        expected.findIndex(({ rel }) => rel === "canonical"),
        1,
      );
    assert.deepEqual(fixed, expected);
  });
}

test("a Metadata object from either package fits the other", () => {
  const tsc = fileURLToPath(import.meta.resolve("typescript/bin/tsc"));
  const options = ["--noEmit", "--strict", "--skipLibCheck", "--module", "NodeNext"];
  const file = fileURLToPath(new URL("core.mts", import.meta.url));
  execFileSync(process.execPath, [tsc, ...options, "--target", "ES2024", file], {
    stdio: "inherit",
  });
});
