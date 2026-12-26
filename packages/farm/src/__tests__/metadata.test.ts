import { describe, expect, it } from "vitest";
import { mergeMetadata, renderMetadataHead } from "../metadata";

const tagLines = (tags: string) => tags.trim().split(/\n\s*/);

describe("metadata head rendering", () => {
  it("reports when favicon metadata emits a browser icon", () => {
    const rendered = renderMetadataHead({
      icons: {
        icon: [{ url: "/favicon.svg", type: "image/svg+xml", sizes: "any" }],
      },
    });

    expect(rendered.hasFavicon).toBe(true);
    expect(rendered.tags).toContain(
      '<link rel="icon" href="/favicon.svg" sizes="any" type="image/svg+xml">',
    );
  });

  it("distinguishes configured titles from the framework fallback", () => {
    // The document assembly suppresses its fallback <title> when a renderer
    // (e.g. <svelte:head>) emits one; that decision keys off this flag.
    expect(renderMetadataHead({ title: "Dashboard" })).toMatchObject({
      title: "Dashboard",
      hasExplicitTitle: true,
    });
    expect(renderMetadataHead({})).toMatchObject({
      title: "Farm.js App",
      hasExplicitTitle: false,
    });
    expect(renderMetadataHead(undefined)).toMatchObject({
      hasExplicitTitle: false,
    });
  });

  it("applies parent title templates to child metadata", () => {
    const root = mergeMetadata(undefined, {
      title: { default: "Acme", template: "%s | Acme" },
    });
    const section = mergeMetadata(root, {
      title: { default: "Docs", template: "%s — Docs" },
    });
    const page = mergeMetadata(section, { title: "Getting started" });

    expect(renderMetadataHead(root).title).toBe("Acme");
    expect(renderMetadataHead(section).title).toBe("Docs | Acme");
    expect(renderMetadataHead(page).title).toBe("Getting started — Docs");
  });

  it("uses an absolute title as written, past the parent template", () => {
    const root = mergeMetadata(undefined, {
      title: { default: "Acme", template: "%s | Acme" },
    });
    const home = mergeMetadata(root, { title: { absolute: "Acme — build things" } });

    expect(renderMetadataHead(home).title).toBe("Acme — build things");
    expect(renderMetadataHead({ title: { absolute: "Alone" } }).title).toBe("Alone");
  });

  it("keeps the fallback available when only an Apple touch icon is configured", () => {
    const rendered = renderMetadataHead({
      icons: {
        apple: "/apple-touch-icon.png",
      },
    });

    expect(rendered.hasFavicon).toBe(false);
    expect(rendered.tags).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');
  });

  it("renders an icon per color scheme and icons with their own rel", () => {
    const rendered = renderMetadataHead({
      icons: {
        icon: [
          { url: "/light.svg", media: "(prefers-color-scheme: light)" },
          { url: "/dark.svg", media: "(prefers-color-scheme: dark)" },
        ],
        other: { rel: "mask-icon", url: "/mask.svg", color: "#f00" },
      },
    });

    expect(rendered.hasFavicon).toBe(true);
    expect(tagLines(rendered.tags)).toEqual([
      '<link rel="icon" href="/light.svg" media="(prefers-color-scheme: light)">',
      '<link rel="icon" href="/dark.svg" media="(prefers-color-scheme: dark)">',
      '<link rel="mask-icon" href="/mask.svg" color="#f00">',
    ]);
    expect(
      renderMetadataHead({ icons: { other: { rel: "mask-icon", url: "/m.svg" } } }).hasFavicon,
    ).toBe(false);
  });

  it("renders a list of icons, each with its own rel", () => {
    const icons = [
      "/icon.png",
      new URL("https://cdn.example/icon.svg"),
      { rel: "apple-touch-icon", url: "/apple.png", sizes: "180x180" },
    ];
    const rendered = renderMetadataHead({ icons });

    expect(rendered.hasFavicon).toBe(true);
    expect(tagLines(rendered.tags)).toEqual([
      '<link rel="icon" href="/icon.png">',
      '<link rel="icon" href="https://cdn.example/icon.svg">',
      '<link rel="apple-touch-icon" href="/apple.png" sizes="180x180">',
    ]);
    expect(renderMetadataHead({ icons: icons.slice(2) }).hasFavicon).toBe(false);
  });

  it("renders URL objects wherever a metadata URL goes", () => {
    const url = (pathname: string) => new URL(pathname, "https://app.example");
    const page = mergeMetadata({ icons: url("/old.svg") }, { icons: url("/icon.svg") });
    const rendered = renderMetadataHead({
      ...page,
      openGraph: { type: "website", images: url("/og.png"), videos: [url("/clip.webm")] },
      twitter: { card: "summary", images: [url("/x.png")] },
      alternates: { types: { "application/rss+xml": url("/feed.xml") } },
    });

    expect(tagLines(rendered.tags)).toEqual([
      '<link rel="alternate" href="https://app.example/feed.xml" type="application/rss+xml">',
      '<link rel="icon" href="https://app.example/icon.svg">',
      '<meta property="og:type" content="website">',
      '<meta property="og:image" content="https://app.example/og.png">',
      '<meta property="og:video" content="https://app.example/clip.webm">',
      '<meta name="twitter:card" content="summary">',
      '<meta name="twitter:image" content="https://app.example/x.png">',
    ]);
  });

  it("renders one author and titled language alternates", () => {
    const rendered = renderMetadataHead({
      metadataBase: "https://app.example",
      authors: { name: "Ada", url: "/team/ada" },
      alternates: {
        canonical: "/",
        languages: { fr: [{ url: "/fr", title: "Accueil" }], de: "/de" },
      },
    });

    expect(tagLines(rendered.tags)).toEqual([
      '<meta name="author" content="Ada">',
      '<link rel="author" href="https://app.example/team/ada">',
      '<link rel="canonical" href="https://app.example/">',
      '<link rel="alternate" href="https://app.example/fr" hreflang="fr" title="Accueil">',
      '<link rel="alternate" href="https://app.example/de" hreflang="de">',
    ]);
  });

  it("defaults a canonical link to the request path when the route sets none", () => {
    expect(renderMetadataHead({}, { pathname: "/about" }).tags).toContain(
      '<link rel="canonical" href="/about">',
    );
    // With a metadataBase configured the canonical is absolute.
    expect(
      renderMetadataHead({ metadataBase: "https://farm.test" }, { pathname: "/about" }).tags,
    ).toContain('<link rel="canonical" href="https://farm.test/about">');
    // No pathname and no explicit canonical means no canonical link.
    expect(renderMetadataHead({}).tags).not.toContain('rel="canonical"');
  });

  it("resolves a ./ canonical against the page, as Next.js does", () => {
    // A root layout's canonical: "./" names each page below it, not the site root.
    const layout = { metadataBase: "https://farm.test", alternates: { canonical: "./" } };
    expect(renderMetadataHead(layout, { pathname: "/docs/architecture" }).tags).toContain(
      '<link rel="canonical" href="https://farm.test/docs/architecture">',
    );
    expect(renderMetadataHead(layout, { pathname: "/" }).tags).toContain(
      '<link rel="canonical" href="https://farm.test/">',
    );
    expect(
      renderMetadataHead(
        { alternates: { canonical: "./print", languages: { de: "./de" } } },
        { pathname: "/docs/" },
      ).tags,
    ).toContain('<link rel="canonical" href="/docs/print">');
    // The request path is sanitized as for the default canonical.
    expect(renderMetadataHead(layout, { pathname: "//evil.com/x" }).tags).toContain(
      '<link rel="canonical" href="https://farm.test/evil.com/x">',
    );
    // Rooted and absolute canonicals are unchanged.
    expect(
      renderMetadataHead(
        { metadataBase: "https://farm.test", alternates: { canonical: "/post" } },
        { pathname: "/docs/architecture" },
      ).tags,
    ).toContain('<link rel="canonical" href="https://farm.test/post">');
  });

  it("keeps the defaulted canonical same-origin for authority-introducing paths", () => {
    // A request path like `//evil.com` or `/\evil.com` must not become a
    // cross-origin canonical (SEO canonical poisoning). It is collapsed to a
    // same-origin path.
    const base = { metadataBase: "https://farm.test" };
    expect(renderMetadataHead(base, { pathname: "//evil.com/phish" }).tags).toContain(
      '<link rel="canonical" href="https://farm.test/evil.com/phish">',
    );
    expect(renderMetadataHead(base, { pathname: "/\\evil.com" }).tags).toContain(
      '<link rel="canonical" href="https://farm.test/evil.com">',
    );
    // Never an off-origin authority.
    expect(renderMetadataHead(base, { pathname: "//evil.com/phish" }).tags).not.toContain(
      "https://evil.com",
    );
    // Without a base the default stays a rooted path, never protocol-relative.
    expect(renderMetadataHead({}, { pathname: "//evil.com/phish" }).tags).toContain(
      '<link rel="canonical" href="/evil.com/phish">',
    );
  });

  it("keeps an explicit canonical over the request-path default", () => {
    const tags = renderMetadataHead(
      { alternates: { canonical: "https://farm.test/canonical" } },
      { pathname: "/about" },
    ).tags;
    expect(tags).toContain('<link rel="canonical" href="https://farm.test/canonical">');
    expect(tags).not.toContain('href="/about"');
  });

  it("defaults og:type to website when Open Graph data omits it", () => {
    expect(renderMetadataHead({ openGraph: { title: "Farm" } }).tags).toContain(
      '<meta property="og:type" content="website">',
    );
    // An explicit type is preserved.
    expect(renderMetadataHead({ openGraph: { title: "Farm", type: "article" } }).tags).toContain(
      '<meta property="og:type" content="article">',
    );
    // No Open Graph block means no og:type is invented.
    expect(renderMetadataHead({}).tags).not.toContain("og:type");
  });

  it("emits JSON-LD when agent jsonLd is enabled", () => {
    const tags = renderMetadataHead(
      {
        metadataBase: "https://farm.test",
        description: "A full-stack framework",
        openGraph: { siteName: "Farm.js" },
      },
      { jsonLd: true },
    ).tags;

    expect(tags).toContain('<script type="application/ld+json">');
    const json = tags.match(/application\/ld\+json">(.*?)<\/script>/s)?.[1] ?? "";
    const data = JSON.parse(json);
    expect(data).toMatchObject({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Farm.js",
      url: "https://farm.test",
      description: "A full-stack framework",
    });
  });

  it("customizes JSON-LD type and fields, escaping the closing tag", () => {
    const tags = renderMetadataHead(
      { metadataBase: "https://farm.test" },
      {
        jsonLd: {
          type: "SoftwareApplication",
          name: "Farm</script><script>alert(1)",
          sameAs: ["https://github.com/farming-labs/farm.js"],
        },
      },
    ).tags;

    const json = tags.match(/application\/ld\+json">(.*?)<\/script>/s)?.[1] ?? "";
    // The literal closing tag must be escaped so it cannot break out.
    expect(json).not.toContain("</script>");
    expect(json).toContain("\\u003c/script>");
    const data = JSON.parse(json);
    expect(data["@type"]).toBe("SoftwareApplication");
    expect(data.sameAs).toEqual(["https://github.com/farming-labs/farm.js"]);
  });

  it("emits no JSON-LD when disabled", () => {
    expect(renderMetadataHead({ metadataBase: "https://farm.test" }).tags).not.toContain("ld+json");
    expect(
      renderMetadataHead({ metadataBase: "https://farm.test" }, { jsonLd: false }).tags,
    ).not.toContain("ld+json");
  });
});

describe("Open Graph defaults", () => {
  it("falls back to the page's title and description when it sets no Open Graph data", () => {
    const head = renderMetadataHead({ title: "Acme", description: "Tools for teams." }).tags;
    expect(head).toContain('<meta property="og:title" content="Acme">');
    expect(head).toContain('<meta property="og:description" content="Tools for teams.">');
    expect(head).toContain('<meta property="og:type" content="website">');
  });

  it("keeps Open Graph values the page sets, and emits nothing for a page with neither", () => {
    const head = renderMetadataHead({
      title: "Acme",
      description: "Tools for teams.",
      openGraph: { title: "Acme for teams", description: "Shared tools." },
    }).tags;
    expect(head).toContain('<meta property="og:title" content="Acme for teams">');
    expect(head).toContain('<meta property="og:description" content="Shared tools.">');
    expect(head).not.toContain('<meta property="og:description" content="Tools for teams.">');
    expect(renderMetadataHead({}).tags).not.toContain("og:");
  });
});
