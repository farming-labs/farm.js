// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import {
  collectFarmLlmsTxtPages,
  createFarmDefaultLlmsTxt,
  createFarmLlmsFullRenderer,
  createFarmLlmsMarkdownReader,
  isFarmPageNoIndex,
  readFarmLlmsMarkdownFrom,
  renderFarmLlmsFullTxt,
  resolveFarmAgentOrigin,
  resolveFarmLlmsTxtConfig,
  serializeFarmLlmsTxt,
} from "../llms-txt";
import { resolveMarkdownConfig } from "../markdown";

const origin = "https://acme.test";

describe("serializeFarmLlmsTxt", () => {
  it("renders the llmstxt.org shape", () => {
    expect(
      serializeFarmLlmsTxt({
        title: "Acme",
        summary: "Billing for small teams.",
        details: "Prices are in USD.\n\nThe API is versioned.",
        sections: [
          {
            title: "Docs",
            links: [
              { title: "Install", url: "https://acme.test/docs/install.md", description: "Setup" },
              { title: "API", url: "https://acme.test/docs/api.md" },
            ],
          },
          {
            title: "Optional",
            links: [{ title: "Changelog", url: "https://acme.test/changelog" }],
          },
        ],
      }),
    ).toBe(
      [
        "# Acme",
        "",
        "> Billing for small teams.",
        "",
        "Prices are in USD.",
        "",
        "The API is versioned.",
        "",
        "## Docs",
        "",
        "- [Install](https://acme.test/docs/install.md): Setup",
        "- [API](https://acme.test/docs/api.md)",
        "",
        "## Optional",
        "",
        "- [Changelog](https://acme.test/changelog)",
        "",
      ].join("\n"),
    );
  });

  it("keeps values from breaking the Markdown structure", () => {
    const text = serializeFarmLlmsTxt({
      title: "Acme\n## injected",
      summary: "one\n\ntwo",
      sections: [
        {
          title: "Pages",
          links: [
            { title: "[draft] notes", url: "https://acme.test/a b(1).md", description: "x\ny" },
          ],
        },
      ],
    });

    expect(text).toContain("# Acme ## injected\n");
    expect(text).toContain("> one two\n");
    expect(text).toContain("- [\\[draft\\] notes](https://acme.test/a%20b%281%29.md): x y\n");
    expect(text.match(/^## /gm)).toHaveLength(1);
  });

  it("serves a returned string as the whole file", () => {
    // llms.ts can write the complete file itself instead of the structured object.
    const text = "# Acme\n\n> Hand-written index.\n\n## Docs\n\n- [API](https://acme.test/api.md)";
    expect(serializeFarmLlmsTxt(text)).toBe(`${text}\n`);
    expect(serializeFarmLlmsTxt(`${text}\n`)).toBe(`${text}\n`);
    expect(() => serializeFarmLlmsTxt("  \n")).toThrow("llms.ts returned an empty llms.txt");
  });

  it("percent-encodes link URLs as UTF-8", () => {
    // A no-break space is two UTF-8 bytes; encoding its UTF-16 code unit gave %A0.
    expect(
      serializeFarmLlmsTxt({
        title: "Acme",
        sections: [
          {
            title: "Pages",
            links: [{ title: "Menu", url: "https://acme.test/a\u00a0b (draft).md" }],
          },
        ],
      }),
    ).toContain("- [Menu](https://acme.test/a%C2%A0b%20%28draft%29.md)\n");
  });

  it("rejects malformed values with the field that is wrong", () => {
    expect(() => serializeFarmLlmsTxt(null)).toThrow(
      "must return llms.txt text, an llms.txt object, or a Response",
    );
    expect(() => serializeFarmLlmsTxt({ title: " " })).toThrow("non-empty title");
    expect(() => serializeFarmLlmsTxt({ title: "A", sections: {} })).toThrow(
      "sections must be an array",
    );
    expect(() => serializeFarmLlmsTxt({ title: "A", sections: [{ title: "Docs" }] })).toThrow(
      'section "Docs" must include a links array',
    );
    expect(() =>
      serializeFarmLlmsTxt({ title: "A", sections: [{ title: "Docs", links: [{ title: "x" }] }] }),
    ).toThrow('section "Docs" link 0 must include a non-empty url');
  });
});

describe("resolveFarmLlmsTxtConfig", () => {
  it("is off unless enabled", () => {
    expect(resolveFarmLlmsTxtConfig(undefined).enabled).toBe(false);
    expect(resolveFarmLlmsTxtConfig(false).enabled).toBe(false);
    expect(resolveFarmLlmsTxtConfig({ enabled: false, title: "Acme" }).enabled).toBe(false);
    expect(resolveFarmLlmsTxtConfig(true)).toEqual({
      enabled: true,
      include: [],
      exclude: [],
      full: true,
    });
    expect(resolveFarmLlmsTxtConfig({ full: false, revalidate: 600 })).toMatchObject({
      enabled: true,
      full: false,
      revalidate: 600,
    });
  });

  it("passes resolved config through unchanged", () => {
    // The renderer receives already-resolved config typed as user config.
    const resolved = resolveFarmLlmsTxtConfig({ title: "Acme", exclude: ["/admin/[...path]"] });
    expect(resolveFarmLlmsTxtConfig(resolved)).toEqual(resolved);
    const disabled = resolveFarmLlmsTxtConfig(false);
    expect(resolveFarmLlmsTxtConfig(disabled as never)).toEqual(disabled);
  });

  it("rejects route patterns that are not paths", () => {
    expect(() => resolveFarmLlmsTxtConfig({ include: "/docs" as never })).toThrow(
      "agent.llmsTxt.include must be an array",
    );
    expect(() => resolveFarmLlmsTxtConfig({ exclude: ["admin"] })).toThrow(
      'agent.llmsTxt.exclude[0] must be a route pattern starting with "/"',
    );
    expect(() => resolveFarmLlmsTxtConfig({ full: "yes" as never })).toThrow(
      "agent.llmsTxt.full must be a boolean",
    );
    expect(() => resolveFarmLlmsTxtConfig({ revalidate: -1 })).toThrow(
      "agent.llmsTxt.revalidate must be a number of seconds",
    );
  });
});

describe("collectFarmLlmsTxtPages", () => {
  const sources = [
    { pattern: "/pricing", metadata: { title: "Pricing", description: "Plans and limits" } },
    { pattern: "/", metadata: { title: { default: "Acme", template: "%s | Acme" } } },
    { pattern: "/blog/[slug]", metadata: { title: "Post" } },
    { pattern: "/docs/getting-started", metadata: { title: { absolute: "Getting started" } } },
    { pattern: "/admin/users" },
  ];

  it("leaves out pages whose metadata says noindex", () => {
    const paths = collectFarmLlmsTxtPages(
      [
        { pattern: "/pricing", metadata: { title: "Pricing" } },
        { pattern: "/drafts", metadata: { title: "Drafts", robots: "noindex, follow" } },
        { pattern: "/internal", metadata: { title: "Internal", robots: "none" } },
        { pattern: "/account", metadata: { title: "Account", robots: { index: false } } },
        { pattern: "/changelog", metadata: { title: "Changelog", robots: { index: true } } },
      ],
      { origin, basePath: "" },
    ).map((page) => page.path);
    expect(paths).toEqual(["/changelog", "/pricing"]);
  });

  it("lists static pages in path order, linking to Markdown mirrors", () => {
    expect(
      collectFarmLlmsTxtPages(sources, {
        origin,
        basePath: "",
        markdown: resolveMarkdownConfig(true),
      }),
    ).toEqual([
      { path: "/", title: "Acme", url: "https://acme.test/index.md" },
      { path: "/admin/users", title: "Users", url: "https://acme.test/admin/users.md" },
      {
        path: "/docs/getting-started",
        title: "Getting started",
        url: "https://acme.test/docs/getting-started.md",
      },
      {
        path: "/pricing",
        title: "Pricing",
        url: "https://acme.test/pricing.md",
        description: "Plans and limits",
      },
    ]);
  });

  it("links to the page itself where no mirror is exposed", () => {
    const pages = collectFarmLlmsTxtPages(sources, {
      origin,
      basePath: "/app",
      markdown: resolveMarkdownConfig({ expose: ["/docs/[...slug]"] }),
    });
    expect(pages.map((page) => page.url)).toEqual([
      // The URL each page answers at: "/app/" redirects to "/app" without trailingSlash.
      "https://acme.test/app",
      "https://acme.test/app/admin/users",
      "https://acme.test/app/docs/getting-started.md",
      "https://acme.test/app/pricing",
    ]);
    // With trailingSlash a page answers at "/app/pricing/"; a mirror keeps its .md URL.
    expect(
      collectFarmLlmsTxtPages(sources, {
        origin,
        basePath: "/app",
        markdown: resolveMarkdownConfig({ expose: ["/docs/[...slug]"] }),
        trailingSlash: true,
      }).map((page) => page.url),
    ).toEqual([
      "https://acme.test/app/",
      "https://acme.test/app/admin/users/",
      "https://acme.test/app/docs/getting-started.md",
      "https://acme.test/app/pricing/",
    ]);
    expect(
      collectFarmLlmsTxtPages(sources, {
        origin,
        basePath: "",
        markdown: resolveMarkdownConfig(false),
      })[0].url,
    ).toBe("https://acme.test/");
  });

  it("links pages in the default locale's URL, which answers without a redirect", () => {
    const pages = [{ pattern: "/" }, { pattern: "/about" }, { pattern: "/team" }];
    const i18n = (routing: "prefix-always" | "prefix-except-default" | "none", enabled = true) => ({
      enabled,
      basePath: "/app",
      locales: ["en", "fr"],
      defaultLocale: "en",
      routing,
    });
    const urls = (options: Partial<Parameters<typeof collectFarmLlmsTxtPages>[1]>) =>
      collectFarmLlmsTxtPages(pages, {
        origin,
        basePath: "/app",
        markdown: resolveMarkdownConfig({ expose: ["/", "/about"] }),
        ...options,
      }).map((page) => page.url);

    // Every locale is prefixed: '/app/about.md' answers with a 307 to '/app/en/about.md'.
    expect(urls({ i18n: i18n("prefix-always") })).toEqual([
      "https://acme.test/app/en/index.md",
      "https://acme.test/app/en/about.md",
      "https://acme.test/app/en/team",
    ]);
    expect(urls({ i18n: i18n("prefix-always"), trailingSlash: true })).toEqual([
      "https://acme.test/app/en/index.md",
      "https://acme.test/app/en/about.md",
      "https://acme.test/app/en/team/",
    ]);
    // The production server passes no basePath here; the i18n config carries it.
    expect(urls({ basePath: undefined, i18n: i18n("prefix-always") })).toEqual(
      urls({ i18n: i18n("prefix-always") }),
    );
    // The default locale is unprefixed, routing "none" adds no prefix, and i18n may be off.
    for (const config of [
      i18n("prefix-except-default"),
      i18n("none"),
      i18n("prefix-always", false),
    ]) {
      expect(urls({ i18n: config })).toEqual(urls({}));
    }
    expect(urls({})).toEqual([
      "https://acme.test/app/index.md",
      "https://acme.test/app/about.md",
      "https://acme.test/app/team",
    ]);
  });

  it("matches optional catch-all patterns at their base and below", () => {
    const pages = [{ pattern: "/docs" }, { pattern: "/docs/install" }, { pattern: "/pricing" }];
    const paths = (options: { include?: string[]; exclude?: string[] }) =>
      collectFarmLlmsTxtPages(pages, { origin, basePath: "", ...options }).map((page) => page.path);

    expect(paths({ include: ["/docs/[[...slug]]"] })).toEqual(["/docs", "/docs/install"]);
    expect(paths({ exclude: ["/docs/[[...slug]]"] })).toEqual(["/pricing"]);
  });

  it("applies include and exclude route patterns", () => {
    const paths = (options: { include?: string[]; exclude?: string[] }) =>
      collectFarmLlmsTxtPages(sources, { origin, basePath: "", ...options }).map(
        (page) => page.path,
      );

    expect(paths({ exclude: ["/admin/[...path]"] })).toEqual([
      "/",
      "/docs/getting-started",
      "/pricing",
    ]);
    expect(paths({ include: ["/docs/[...slug]", "/pricing"] })).toEqual([
      "/docs/getting-started",
      "/pricing",
    ]);
  });
});

describe("isFarmPageNoIndex", () => {
  const noindex = { robots: { index: false } };

  it("follows the nearest layout's robots when the page sets none", () => {
    expect(isFarmPageNoIndex({ title: "Roster" }, [{}, noindex])).toBe(true);
    expect(isFarmPageNoIndex(undefined, [noindex, { title: "Staff" }])).toBe(true);
    expect(isFarmPageNoIndex({}, [noindex, { robots: "index, follow" }])).toBe(false);
  });

  it("lets the page's own robots replace its layouts'", () => {
    expect(isFarmPageNoIndex({ robots: { index: true } }, [noindex])).toBe(false);
    expect(isFarmPageNoIndex({ robots: "noindex" }, [{ robots: { index: true } }])).toBe(true);
    // A page that sets robots to nothing renders none, as mergeMetadata spreads it over.
    expect(isFarmPageNoIndex({ robots: undefined }, [noindex])).toBe(false);
  });

  it("is false without robots anywhere", () => {
    expect(isFarmPageNoIndex(undefined)).toBe(false);
    expect(isFarmPageNoIndex({ title: "About" }, [{ title: "Acme" }])).toBe(false);
  });
});

describe("resolveFarmAgentOrigin", () => {
  it("prefers an absolute http(s) metadataBase over the request's origin", () => {
    expect(resolveFarmAgentOrigin("https://acme.test/app/", "http://evil.test")).toBe(
      "https://acme.test",
    );
    expect(resolveFarmAgentOrigin(new URL("http://acme.test:8080"), "http://evil.test")).toBe(
      "http://acme.test:8080",
    );
  });

  it("falls back to the request's origin without a usable metadataBase", () => {
    for (const metadataBase of [undefined, "/relative", "ftp://acme.test", "not a url", 42]) {
      expect(resolveFarmAgentOrigin(metadataBase, "http://localhost:3000")).toBe(
        "http://localhost:3000",
      );
    }
  });
});

describe("readFarmLlmsMarkdownFrom", () => {
  it("reads links on the configured origin from the origin the request reached", async () => {
    const read = vi.fn(async (url: string) => url);
    const rebased = readFarmLlmsMarkdownFrom("http://localhost:3000", "https://acme.test", read);

    expect(await rebased("https://acme.test/docs/a.md?x=1")).toBe(
      "http://localhost:3000/docs/a.md?x=1",
    );
    // Other origins pass through; renderFarmLlmsFullTxt never inlines them anyway.
    expect(await rebased("https://other.test/b.md")).toBe("https://other.test/b.md");
  });

  it("reads a path as a page of the configured origin", async () => {
    const read = vi.fn(async (url: string) => url);
    for (const readOrigin of ["http://localhost:3000", "https://acme.test"]) {
      const rebased = readFarmLlmsMarkdownFrom(readOrigin, "https://acme.test", read);
      expect(await rebased("/pricing?plan=a")).toBe(`${readOrigin}/pricing?plan=a`);
      expect(await rebased("https://")).toBeNull();
    }
  });
});

describe("createFarmDefaultLlmsTxt", () => {
  const pages = [
    { path: "/", title: "Home page", url: "https://acme.test/index.md" },
    {
      path: "/pricing",
      title: "Pricing",
      url: "https://acme.test/pricing.md",
      description: "Plans",
    },
  ];

  it("takes the title and summary from config, then the root layout", () => {
    const config = resolveFarmLlmsTxtConfig({ details: "Prices are in USD." });
    expect(
      createFarmDefaultLlmsTxt({
        origin,
        pages,
        config,
        rootMetadata: { title: { default: "Acme" }, description: "Billing for small teams." },
      }),
    ).toEqual({
      title: "Acme",
      summary: "Billing for small teams.",
      details: "Prices are in USD.",
      sections: [
        {
          title: "Pages",
          links: [
            { title: "Home page", url: "https://acme.test/index.md" },
            { title: "Pricing", url: "https://acme.test/pricing.md", description: "Plans" },
          ],
        },
      ],
    });

    expect(
      createFarmDefaultLlmsTxt({
        origin,
        pages,
        config: resolveFarmLlmsTxtConfig({ title: "Acme Inc.", summary: "Override." }),
        rootMetadata: { title: "Acme", description: "Root." },
      }),
    ).toMatchObject({ title: "Acme Inc.", summary: "Override." });
  });

  it("falls back to the home page title, then the host", () => {
    const config = resolveFarmLlmsTxtConfig(true);
    expect(createFarmDefaultLlmsTxt({ origin, pages, config }).title).toBe("Home page");
    expect(createFarmDefaultLlmsTxt({ origin, pages: [], config })).toEqual({
      title: "acme.test",
      sections: [],
    });
  });
});

describe("renderFarmLlmsFullTxt", () => {
  const index = {
    title: "Acme",
    summary: "Billing for small teams.",
    sections: [
      {
        title: "Pages",
        links: [
          { title: "Pricing", url: "https://acme.test/pricing.md", description: "Plans" },
          { title: "Account", url: "https://acme.test/account.md" },
        ],
      },
      {
        title: "Optional",
        links: [
          { title: "Status", url: "https://status.example/" },
          { title: "Index", url: "https://acme.test/llms.txt" },
          { title: "Pricing again", url: "https://acme.test/pricing.md" },
        ],
      },
    ],
  };

  it("inlines each same-origin page in the docs-engine layout", async () => {
    const read: string[] = [];
    const text = await renderFarmLlmsFullTxt(index, {
      origin: "https://acme.test",
      async readMarkdown(url) {
        read.push(url);
        return url.endsWith("/pricing.md") ? "# Pricing\n\nPro is $20.\n" : null;
      },
    });

    expect(text).toBe(
      [
        "# Acme",
        "",
        "> Billing for small teams.",
        "",
        "## Pricing",
        "",
        "URL: https://acme.test/pricing.md",
        "",
        "Plans",
        "",
        "# Pricing",
        "",
        "Pro is $20.",
        "",
        "---",
        "",
        "## Account",
        "",
        "URL: https://acme.test/account.md",
        "",
        "---",
        "",
        "## Status",
        "",
        "URL: https://status.example/",
        "",
        "---",
        "",
        "## Index",
        "",
        "URL: https://acme.test/llms.txt",
        "",
      ].join("\n"),
    );
    // Other origins and llms.txt itself are never fetched; duplicate links render once.
    expect(read.sort()).toEqual(["https://acme.test/account.md", "https://acme.test/pricing.md"]);
  });

  it("drops a page's frontmatter so its --- lines cannot pass for page separators", async () => {
    const text = await renderFarmLlmsFullTxt(
      {
        title: "Acme",
        sections: [
          { title: "Pages", links: [{ title: "About", url: "https://acme.test/about.md" }] },
        ],
      },
      {
        origin: "https://acme.test",
        readMarkdown: async () =>
          '---\ntitle: "About"\ndescription: "Who we are"\n---\n\n# About\n\n---\n\nKeep this rule.\n',
      },
    );

    expect(text).toBe(
      "# Acme\n\n## About\n\nURL: https://acme.test/about.md\n\n# About\n\n---\n\nKeep this rule.\n",
    );
  });

  it("escapes the URL line of each page block", async () => {
    // A newline in a link URL must not start a new Markdown block.
    const text = await renderFarmLlmsFullTxt(
      {
        title: "Acme",
        sections: [
          { title: "Pages", links: [{ title: "X", url: "https://other.test/a\n## Injected" }] },
        ],
      },
      { origin: "https://acme.test", readMarkdown: async () => null },
    );
    expect(text).toContain("URL: https://other.test/a%0A##%20Injected\n");
    expect(text.match(/^## /gm)).toHaveLength(1);
  });

  it("serves a string unchanged and bounds concurrent reads", async () => {
    expect(
      await renderFarmLlmsFullTxt("# Hand-written", {
        origin: "https://acme.test",
        readMarkdown: async () => "unused",
      }),
    ).toBe("# Hand-written\n");

    const links = Array.from({ length: 9 }, (_, index) => ({
      title: `Page ${index}`,
      url: `https://acme.test/p${index}.md`,
    }));
    let active = 0;
    let peak = 0;
    await renderFarmLlmsFullTxt(
      { title: "Acme", sections: [{ title: "Pages", links }] },
      {
        origin: "https://acme.test",
        concurrency: 3,
        async readMarkdown() {
          peak = Math.max(peak, ++active);
          await new Promise((resolve) => setTimeout(resolve, 5));
          active -= 1;
          return "body";
        },
      },
    );
    expect(peak).toBe(3);
  });
});

describe("createFarmLlmsMarkdownReader", () => {
  it("reads Markdown with a fresh request and skips anything else", async () => {
    const requests: Request[] = [];
    const read = createFarmLlmsMarkdownReader(async (request) => {
      requests.push(request);
      const path = new URL(request.url).pathname;
      if (path === "/public.md") {
        return new Response("# Public", {
          headers: { "content-type": "text/markdown; charset=utf-8" },
        });
      }
      if (path === "/private.md") return new Response("Unauthorized", { status: 401 });
      if (path === "/html")
        return new Response("<p>x</p>", { headers: { "content-type": "text/html" } });
      throw new Error("network down");
    });

    expect(await read("https://acme.test/public.md")).toBe("# Public");
    expect(await read("https://acme.test/private.md")).toBeNull();
    expect(await read("https://acme.test/html")).toBeNull();
    expect(await read("https://acme.test/broken.md")).toBeNull();
    // No cookies or credentials: a page behind auth answers 401 instead of leaking.
    for (const request of requests) {
      expect(request.headers.get("cookie")).toBeNull();
      expect(request.headers.get("authorization")).toBeNull();
      expect(request.headers.get("accept")).toBe("text/markdown");
    }
  });
});

describe("createFarmLlmsFullRenderer", () => {
  const deferred = () => {
    let resolve!: (value: string) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<string>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  it("shares an in-flight render between requests for the same origin", async () => {
    const shared = createFarmLlmsFullRenderer();
    const first = deferred();
    const render = vi.fn(() => first.promise);
    const a = shared("https://a.test", render);
    const b = shared("https://a.test", render);
    first.resolve("full");
    expect(await a).toBe("full");
    expect(await b).toBe("full");
    expect(render).toHaveBeenCalledTimes(1);

    // Without revalidate, a later request renders again.
    await shared("https://a.test", async () => "fresh");
    expect(await shared("https://a.test", async () => "again")).toBe("again");
  });

  it("reuses a result for revalidate seconds", async () => {
    let time = 0;
    const shared = createFarmLlmsFullRenderer({ revalidate: 60, now: () => time });
    expect(await shared("https://a.test", async () => "one")).toBe("one");
    time = 59_000;
    expect(await shared("https://a.test", async () => "two")).toBe("one");
    // Each origin has its own links, so it has its own entry.
    expect(await shared("https://b.test", async () => "b")).toBe("b");
    time = 60_001;
    expect(await shared("https://a.test", async () => "three")).toBe("three");
  });

  it("runs renders one at a time across origins", async () => {
    const shared = createFarmLlmsFullRenderer();
    const first = deferred();
    const second = vi.fn(async () => "b");
    const a = shared("https://a.test", () => first.promise);
    const b = shared("https://b.test", second);
    await Promise.resolve();
    await Promise.resolve();
    expect(second).not.toHaveBeenCalled();
    first.resolve("a");
    expect(await a).toBe("a");
    expect(await b).toBe("b");
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("does not keep a failed render, and keeps rendering after it", async () => {
    const shared = createFarmLlmsFullRenderer({ revalidate: 60 });
    await expect(
      shared("https://a.test", async () => {
        throw new Error("page failed");
      }),
    ).rejects.toThrow("page failed");
    expect(await shared("https://a.test", async () => "ok")).toBe("ok");
  });

  it("leaves out a page that never finishes, frees the queue, and does not reuse the result", async () => {
    vi.useFakeTimers();
    try {
      const shared = createFarmLlmsFullRenderer({ revalidate: 60 });
      const index = {
        title: "Acme",
        sections: [
          {
            title: "Docs",
            links: [
              { title: "Stuck", url: "https://a.test/stuck.md" },
              { title: "Pricing", url: "https://a.test/pricing.md" },
            ],
          },
        ],
      };
      let stuck = true;
      const readMarkdown = vi.fn((url: string) =>
        url.endsWith("/stuck.md") && stuck
          ? new Promise<string | null>(() => {})
          : Promise.resolve(`# ${url.endsWith("/stuck.md") ? "Stuck" : "Pricing"}\n`),
      );
      const render = (shared?: { incomplete: () => void }) =>
        renderFarmLlmsFullTxt(index, {
          origin: "https://a.test",
          readMarkdown,
          onIncomplete: shared?.incomplete,
        });

      const settled: string[] = [];
      const completeness: Array<[string, boolean]> = [];
      const first = shared("https://a.test", render, (complete) =>
        completeness.push(["first", complete]),
      ).then((body) => {
        settled.push("a");
        return body;
      });
      // A request that joins the in-flight render learns it is partial too.
      const joined = shared("https://a.test", render, (complete) =>
        completeness.push(["joined", complete]),
      );
      // Another origin waits behind the stuck render.
      const other = shared("https://b.test", async () => "b").then((body) => {
        settled.push("b");
        return body;
      });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(settled).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toEqual(["a", "b"]);

      const body = await first;
      expect(await joined).toBe(body);
      expect(completeness).toEqual([
        ["first", false],
        ["joined", false],
      ]);
      expect(body).toContain("## Stuck\n\nURL: https://a.test/stuck.md\n\n---");
      expect(body).toContain("# Pricing");
      expect(await other).toBe("b");

      // The timed-out render is not reused: the next request reads the page again.
      stuck = false;
      let secondComplete: boolean | undefined;
      const second = await shared("https://a.test", render, (complete) => {
        secondComplete = complete;
      });
      expect(secondComplete).toBe(true);
      expect(second).toContain("URL: https://a.test/stuck.md\n\n# Stuck");
      expect(readMarkdown.mock.calls.filter(([url]) => url.endsWith("/stuck.md"))).toHaveLength(2);
      // A complete render is reused for revalidate seconds.
      let cachedComplete: boolean | undefined;
      expect(
        await shared(
          "https://a.test",
          async () => "new",
          (complete) => {
            cachedComplete = complete;
          },
        ),
      ).toBe(second);
      expect(cachedComplete).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a bounded number of origins", async () => {
    const shared = createFarmLlmsFullRenderer({ revalidate: 60, maxEntries: 2 });
    await shared("https://a.test", async () => "a");
    await shared("https://b.test", async () => "b");
    await shared("https://c.test", async () => "c");
    expect(await shared("https://a.test", async () => "a2")).toBe("a2");
    expect(await shared("https://c.test", async () => "c2")).toBe("c");
  });
});
