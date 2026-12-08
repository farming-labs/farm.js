import { afterEach, describe, expect, it } from "vitest";
import {
  collectFarmDefaultMCPPages,
  createFarmDefaultMCPServer,
  farmConfigMountsMCP,
  FARM_DEFAULT_MCP_TOOLS,
  resolveFarmDefaultMCPServer,
} from "../agent-mcp";
import { handleFarmDefaultMCPRequest, type FarmDefaultMCPContext } from "../agent-mcp-handler";
import { resolveFarmAgentConfig } from "../agent-config";
import { computeFarmSha256Digest, type FarmStaticSkill } from "../agent-skills";
import { createFarmAiCatalogResponse, listFarmMCPLlmsTxtLinks } from "../ai-catalog";
import { createFarmAppManifest } from "../app-manifest";
import { resolveMarkdownConfig } from "../markdown";
import { _publishFarmMCPCatalog, registerFarmMCPServer } from "../mcp-catalog";

const ORIGIN = "https://acme.test";
const server = createFarmDefaultMCPServer({ name: "acme", version: "2.0.0" }, "0.1.0");

const pages = collectFarmDefaultMCPPages(
  [
    { pattern: "/", module: { metadata: { title: "Home", description: "Acme builds tools." } } },
    { pattern: "/about", module: { metadata: { title: "About us" } } },
    { pattern: "/pricing", module: { metadata: { title: "Pricing", description: "Plans" } } },
    { pattern: "/blog/[slug]", module: {} },
    { pattern: "/drafts", module: { metadata: { robots: { index: false } } } },
    { pattern: "/account", module: { __farmRouteGuard: () => undefined } },
  ],
  { origin: ORIGIN, markdown: resolveMarkdownConfig(undefined) },
);

const reads: string[] = [];
const context: FarmDefaultMCPContext = {
  server,
  listPages: () => pages,
  readMarkdown: async (url) => {
    reads.push(url);
    return url.endsWith("/about.md") ? "# About us\n\nWe ship.\n" : null;
  },
};

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function rpc(method: string, params?: unknown, id: number | string = 1) {
  const response = await handleFarmDefaultMCPRequest(
    post({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }),
    context,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  return (await response.json()) as { id: unknown; result?: any; error?: any };
}

const unregister: Array<() => void> = [];
afterEach(() => {
  for (const dispose of unregister.splice(0)) dispose();
  reads.length = 0;
});

describe("default MCP pages", () => {
  it("lists static pages, without dynamic, noindex, or guarded pages", () => {
    expect(pages).toEqual([
      {
        path: "/",
        title: "Home",
        url: "https://acme.test/",
        description: "Acme builds tools.",
        markdownUrl: "https://acme.test/index.md",
      },
      {
        path: "/about",
        title: "About us",
        url: "https://acme.test/about",
        markdownUrl: "https://acme.test/about.md",
      },
      {
        path: "/pricing",
        title: "Pricing",
        url: "https://acme.test/pricing",
        description: "Plans",
        markdownUrl: "https://acme.test/pricing.md",
      },
    ]);
  });

  it("lists only pages with a Markdown mirror, below the base path", () => {
    expect(
      collectFarmDefaultMCPPages([{ pattern: "/" }, { pattern: "/docs" }, { pattern: "/app" }], {
        origin: ORIGIN,
        basePath: "/base",
        markdown: resolveMarkdownConfig({ expose: ["/docs"] }),
      }),
    ).toEqual([
      {
        path: "/docs",
        title: "Docs",
        url: "https://acme.test/base/docs",
        markdownUrl: "https://acme.test/base/docs.md",
      },
    ]);
    expect(
      collectFarmDefaultMCPPages([{ pattern: "/" }], {
        origin: ORIGIN,
        markdown: resolveMarkdownConfig(false),
      }),
    ).toEqual([]);
  });

  describe("at the URL each page answers at", () => {
    const sources = [{ pattern: "/" }, { pattern: "/about" }, { pattern: "/blog/[slug]" }];
    const urls = (options: Omit<Parameters<typeof collectFarmDefaultMCPPages>[1], "origin">) =>
      collectFarmDefaultMCPPages(sources, {
        origin: ORIGIN,
        markdown: resolveMarkdownConfig(undefined),
        ...options,
      }).map(({ url, markdownUrl }) => [url, markdownUrl]);
    const i18n = (routing: "prefix-always" | "prefix-except-default" | "none", enabled = true) => ({
      enabled,
      basePath: "/",
      locales: ["en", "fr"],
      defaultLocale: "en",
      routing,
    });

    it("lists the basePath home without the trailing slash it redirects from", () => {
      // '/base/' answers with a 308 to '/base', so '/base' is the URL to list, as the sitemap does.
      expect(urls({ basePath: "/base" })).toEqual([
        ["https://acme.test/base", "https://acme.test/base/index.md"],
        ["https://acme.test/base/about", "https://acme.test/base/about.md"],
      ]);
      // A basePath spelled with a trailing slash names the same mount.
      expect(urls({ basePath: "/base/" })).toEqual(urls({ basePath: "/base" }));
      expect(urls({})).toEqual([
        ["https://acme.test/", "https://acme.test/index.md"],
        ["https://acme.test/about", "https://acme.test/about.md"],
      ]);
    });

    it("spells page URLs as trailingSlash says and keeps each mirror's .md URL", () => {
      expect(urls({ basePath: "/base", trailingSlash: true })).toEqual([
        ["https://acme.test/base/", "https://acme.test/base/index.md"],
        ["https://acme.test/base/about/", "https://acme.test/base/about.md"],
      ]);
      expect(urls({ trailingSlash: true })).toEqual([
        ["https://acme.test/", "https://acme.test/index.md"],
        ["https://acme.test/about/", "https://acme.test/about.md"],
      ]);
    });

    it("lists pages in the default locale's URL", () => {
      // Every locale is prefixed: '/about' redirects to '/en/about'.
      expect(urls({ basePath: "/base", i18n: i18n("prefix-always") })).toEqual([
        ["https://acme.test/base/en", "https://acme.test/base/en/index.md"],
        ["https://acme.test/base/en/about", "https://acme.test/base/en/about.md"],
      ]);
      expect(urls({ i18n: i18n("prefix-always"), trailingSlash: true })).toEqual([
        ["https://acme.test/en/", "https://acme.test/en/index.md"],
        ["https://acme.test/en/about/", "https://acme.test/en/about.md"],
      ]);
      // The default locale is unprefixed ('/en/about' redirects to '/about'), and without
      // locale routing or with i18n off the URLs are the plain ones.
      for (const config of [
        i18n("prefix-except-default"),
        i18n("none"),
        i18n("prefix-always", false),
      ]) {
        expect(urls({ basePath: "/base", i18n: config })).toEqual(urls({ basePath: "/base" }));
      }
    });

    it("links pages on metadataBase, as the sitemap does, and keeps reads on this server", () => {
      for (const metadataBase of [
        "https://www.acme.example/blog",
        new URL("https://www.acme.example"),
      ]) {
        expect(urls({ basePath: "/base", metadataBase })).toEqual([
          ["https://www.acme.example/base", "https://acme.test/base/index.md"],
          ["https://www.acme.example/base/about", "https://acme.test/base/about.md"],
        ]);
      }
      // Unset, or not an absolute http(s) URL: the request's origin.
      for (const metadataBase of [undefined, "/relative", "ftp://acme.example", "not a url", 42]) {
        expect(urls({ basePath: "/base", metadataBase })).toEqual(urls({ basePath: "/base" }));
      }
      expect(urls({ basePath: "/base" })[1]).toEqual([
        "https://acme.test/base/about",
        "https://acme.test/base/about.md",
      ]);
    });
  });
});

describe("default MCP protocol", () => {
  it("initializes with the app's identity and a negotiated protocol version", async () => {
    const reply = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(reply.result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "acme", version: "2.0.0" },
    });
    expect(reply.result.instructions).toContain("read_page");

    const future = await rpc("initialize", { protocolVersion: "2099-01-01", capabilities: {} });
    expect(future.result.protocolVersion).toBe("2025-11-25");
    expect((await rpc("ping")).result).toEqual({});
  });

  it("lists read-only tools with schemas and descriptions agents can use", async () => {
    const { result } = await rpc("tools/list");
    expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "list_pages",
      "search_pages",
      "read_page",
    ]);
    for (const tool of result.tools) {
      expect(tool.description.length).toBeGreaterThanOrEqual(30);
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
  });

  it("lists, searches, and reads public pages", async () => {
    const listed = await rpc("tools/call", { name: "list_pages", arguments: {} });
    expect(listed.result.structuredContent.pages.map((page: any) => page.path)).toEqual([
      "/",
      "/about",
      "/pricing",
    ]);
    expect(JSON.parse(listed.result.content[0].text)).toEqual(listed.result.structuredContent);

    const found = await rpc("tools/call", { name: "search_pages", arguments: { query: "PLANS" } });
    expect(found.result.structuredContent.pages).toEqual([
      {
        path: "/pricing",
        title: "Pricing",
        url: "https://acme.test/pricing",
        description: "Plans",
      },
    ]);
    const none = await rpc("tools/call", {
      name: "search_pages",
      arguments: { query: "about nothing" },
    });
    expect(none.result.structuredContent.pages).toEqual([]);

    for (const path of ["/about", "/about/", "/about.md", "https://acme.test/about"]) {
      const read = await rpc("tools/call", { name: "read_page", arguments: { path } });
      expect(read.result).toEqual({
        content: [{ type: "text", text: "# About us\n\nWe ship.\n" }],
      });
    }
    expect(reads.every((url) => url === "https://acme.test/about.md")).toBe(true);
  });

  it("reads only listed pages: guarded, noindex, and other hosts are not found", async () => {
    for (const path of ["/account", "/drafts", "/blog/hello", "https://evil.test/about", "//x"]) {
      const read = await rpc("tools/call", { name: "read_page", arguments: { path } });
      expect(read.result.isError).toBe(true);
      expect(read.result.content[0].text).toContain("No public page");
    }
    expect(reads).toEqual([]);

    const unreadable = await rpc("tools/call", { name: "read_page", arguments: { path: "/" } });
    expect(unreadable.result).toMatchObject({ isError: true });
    expect(unreadable.result.content[0].text).toContain("did not answer with Markdown");
  });

  it("reads a page by the URL list_pages gave, below the base path and in the default locale", async () => {
    const i18n = {
      basePath: "/",
      locales: ["en", "fr"],
      defaultLocale: "en",
      routing: "prefix-always" as const,
    };
    const options = { basePath: "/base", trailingSlash: true, i18n };
    const localized = collectFarmDefaultMCPPages(
      [{ pattern: "/" }, { pattern: "/about", module: { metadata: { title: "About us" } } }],
      { origin: ORIGIN, markdown: resolveMarkdownConfig(undefined), ...options },
    );
    const read = async (path: string) => {
      const response = await handleFarmDefaultMCPRequest(
        new Request(`${ORIGIN}/base/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "read_page", arguments: { path } },
          }),
        }),
        { ...context, ...options, listPages: () => localized },
      );
      return ((await response.json()) as { result: any }).result;
    };

    const about = localized.find((page) => page.path === "/about")!;
    expect(about.url).toBe("https://acme.test/base/en/about/");
    for (const path of ["/about", about.url, "/base/en/about.md", "/base/en/about"]) {
      expect((await read(path)).content[0].text, path).toBe("# About us\n\nWe ship.\n");
    }
    expect(reads.every((url) => url === "https://acme.test/base/en/about.md")).toBe(true);
    // The home page is listed at '/base/en/', and its mirror is '/base/en/index.md'.
    reads.length = 0;
    for (const path of ["https://acme.test/base/en/", "/base/en/index.md"]) {
      expect((await read(path)).content[0].text, path).toContain("did not answer with Markdown");
    }
    expect(reads).toEqual([
      "https://acme.test/base/en/index.md",
      "https://acme.test/base/en/index.md",
    ]);
    // Pages are listed in the default locale, so another locale's URL names no listed page.
    expect((await read("/base/fr/about")).content[0].text).toContain("No public page");
  });

  it("reads a page by its metadataBase URL from this server, and no other origin", async () => {
    const metadataBase = "https://www.acme.example";
    const linked = collectFarmDefaultMCPPages(
      [{ pattern: "/about", module: { metadata: { title: "About us" } } }],
      { origin: ORIGIN, metadataBase, markdown: resolveMarkdownConfig(undefined) },
    );
    const call = async (name: string, args: Record<string, unknown>, options = {}) => {
      const response = await handleFarmDefaultMCPRequest(
        post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        { ...context, listPages: () => linked, ...options },
      );
      return ((await response.json()) as { result: any }).result;
    };

    const listed = (await call("list_pages", {}, { metadataBase })).structuredContent.pages;
    expect(listed).toEqual([
      { path: "/about", title: "About us", url: "https://www.acme.example/about" },
    ]);
    for (const path of [listed[0].url, "https://www.acme.example/about.md", `${ORIGIN}/about`]) {
      const read = await call("read_page", { path }, { metadataBase });
      expect(read.content[0].text, path).toBe("# About us\n\nWe ship.\n");
    }
    // Every read goes to this server, never to the metadataBase host.
    expect(reads.length).toBe(3);
    expect(reads.every((url) => url === "https://acme.test/about.md")).toBe(true);

    reads.length = 0;
    for (const [path, options] of [
      ["https://evil.test/about", { metadataBase }],
      ["http://www.acme.example/about", { metadataBase }],
      ["https://www.acme.example.evil.test/about", { metadataBase }],
      // Without metadataBase its URLs name no page here.
      ["https://www.acme.example/about", {}],
      ["https://www.acme.example/about", { metadataBase: "/relative" }],
    ] as const) {
      const read = await call("read_page", { path }, options);
      expect({ path, isError: read.isError }).toEqual({ path, isError: true });
      expect(read.content[0].text).toContain("No public page");
    }
    expect(reads).toEqual([]);
  });

  it("reports bad arguments as tool errors and unknown tools as JSON-RPC errors", async () => {
    const missing = await rpc("tools/call", { name: "read_page", arguments: {} });
    expect(missing.result.isError).toBe(true);
    const extra = await rpc("tools/call", { name: "list_pages", arguments: { x: 1 } });
    expect(extra.result.isError).toBe(true);
    const limit = await rpc("tools/call", {
      name: "search_pages",
      arguments: { query: "a", limit: 0 },
    });
    expect(limit.result.isError).toBe(true);

    expect((await rpc("tools/call", { name: "write_page", arguments: {} })).error).toMatchObject({
      code: -32602,
    });
    expect((await rpc("prompts/list")).error).toMatchObject({ code: -32601 });
  });

  it("exposes public pages and skills as MCP resources with SHA-256 digests and catalog headers", async () => {
    const skillBody =
      "---\nname: deploy\ndescription: Deploy guide\n---\n# Deploy\nRun farm build.";
    const { computeFarmSha256Digest } = await import("../agent-skills");
    const skillDigest = await computeFarmSha256Digest(skillBody);
    const helperBody = "export const ok = true;\n";
    const helperDigest = await computeFarmSha256Digest(helperBody);

    const skillContext: FarmDefaultMCPContext = {
      ...context,
      cacheTtlMs: 45_000,
      listSkills: () => [
        {
          name: "deploy",
          title: "Deploy Skill",
          description: "Deploy guide",
          content: skillBody,
          digest: skillDigest,
          files: [
            {
              path: "scripts/check.ts",
              content: helperBody,
              mimeType: "text/typescript",
              digest: helperDigest,
            },
          ],
        },
      ],
    };

    const rpcWith = async (method: string, params?: unknown) => {
      const response = await handleFarmDefaultMCPRequest(
        post({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }),
        skillContext,
      );
      expect(response.status).toBe(200);
      return (await response.json()) as { id: unknown; result?: any; error?: any };
    };

    const initReply = await rpcWith("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
    });
    expect(initReply.result.capabilities).toMatchObject({
      tools: { listChanged: false },
      resources: { listChanged: false },
    });

    const listResponse = await handleFarmDefaultMCPRequest(
      post({ jsonrpc: "2.0", id: 10, method: "resources/list" }),
      skillContext,
    );
    expect(listResponse.status).toBe(200);
    expect(listResponse.headers.get("x-farm-mcp-cache-ttl-ms")).toBe("45000");
    expect(listResponse.headers.get("x-farm-mcp-catalog-etag")).toMatch(/^W\/"[0-9a-f]+"$/);

    const listBody = await listResponse.json();
    expect(listBody.result.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uri: "page:///",
          mimeType: "text/markdown",
          title: "Home",
        }),
        expect.objectContaining({
          uri: "page:///about",
          mimeType: "text/markdown",
          title: "About us",
        }),
        expect.objectContaining({
          uri: "skill://deploy/SKILL.md",
          mimeType: "text/markdown",
          _meta: expect.objectContaining({ digest: skillDigest }),
        }),
        expect.objectContaining({
          uri: "skill://deploy/scripts/check.ts",
          mimeType: "text/typescript",
          _meta: expect.objectContaining({ digest: helperDigest }),
        }),
      ]),
    );

    const templates = await rpcWith("resources/templates/list");
    expect(templates.result.resourceTemplates).toEqual([
      expect.objectContaining({ uriTemplate: "page://{+path}", mimeType: "text/markdown" }),
    ]);

    const pageRead = await rpcWith("resources/read", { uri: "page:///about" });
    expect(pageRead.result.contents).toEqual([
      { uri: "page:///about", mimeType: "text/markdown", text: "# About us\n\nWe ship.\n" },
    ]);

    const skillRead = await rpcWith("resources/read", { uri: "skill://deploy/SKILL.md" });
    expect(skillRead.result.contents).toEqual([
      expect.objectContaining({
        uri: "skill://deploy/SKILL.md",
        mimeType: "text/markdown",
        text: skillBody,
        _meta: expect.objectContaining({ digest: skillDigest }),
      }),
    ]);

    const fileRead = await rpcWith("resources/read", { uri: "skill://deploy/scripts/check.ts" });
    expect(fileRead.result.contents[0]).toMatchObject({
      uri: "skill://deploy/scripts/check.ts",
      mimeType: "text/typescript",
      text: helperBody,
      _meta: { digest: helperDigest },
    });

    const missing = await rpcWith("resources/read", { uri: "page:///secret" });
    expect(missing.error).toMatchObject({ code: -32002 });

    const missingSkill = await rpcWith("resources/read", { uri: "skill://nope/SKILL.md" });
    expect(missingSkill.error).toMatchObject({ code: -32002 });
  });

  it("answers JSON-RPC and transport errors the way Streamable HTTP clients expect", async () => {
    const parse = await handleFarmDefaultMCPRequest(post("{"), context);
    expect(parse.status).toBe(400);
    expect(await parse.json()).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error." },
    });

    const invalid = await handleFarmDefaultMCPRequest(post({ id: 3, method: "ping" }), context);
    expect((await invalid.json()).error.code).toBe(-32600);

    const notification = await handleFarmDefaultMCPRequest(
      post({ jsonrpc: "2.0", method: "notifications/initialized" }),
      context,
    );
    expect(notification.status).toBe(202);
    expect(await notification.text()).toBe("");

    const batch = await handleFarmDefaultMCPRequest(
      post([
        { jsonrpc: "2.0", id: "a", method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
      ]),
      context,
    );
    expect(await batch.json()).toEqual([{ jsonrpc: "2.0", id: "a", result: {} }]);

    const get = await handleFarmDefaultMCPRequest(new Request(`${ORIGIN}/mcp`), context);
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");

    const text = await handleFarmDefaultMCPRequest(
      new Request(`${ORIGIN}/mcp`, { method: "POST", body: "{}" }),
      context,
    );
    expect(text.status).toBe(415);

    const large = await handleFarmDefaultMCPRequest(post(" ".repeat(70 * 1024)), context);
    expect(large.status).toBe(413);

    const crossOrigin = await handleFarmDefaultMCPRequest(
      post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.test" }),
      context,
    );
    expect(crossOrigin.status).toBe(403);

    const version = await handleFarmDefaultMCPRequest(
      post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "1999-01-01" }),
      context,
    );
    expect(version.status).toBe(400);
  });
});

describe("default MCP registration", () => {
  it("is on by default, off with docs, and off with agent.mcp: false", () => {
    expect(resolveFarmAgentConfig(undefined).mcp).toBe(true);
    expect(resolveFarmAgentConfig(undefined, { docs: true }).mcp).toBe(false);
    expect(resolveFarmAgentConfig({ mcp: false }).mcp).toBe(false);
    expect(resolveFarmAgentConfig({ mcp: true }, { docs: true }).mcp).toBe(true);
    expect(() => resolveFarmAgentConfig({ mcp: "yes" as never })).toThrow(
      "agent.mcp must be a boolean.",
    );
  });

  it("names the server after the app, or after Farm without a package", () => {
    expect(server).toMatchObject({ name: "acme", version: "2.0.0", path: "/mcp" });
    expect(createFarmDefaultMCPServer(undefined, "0.1.0")).toMatchObject({
      name: "farm-app",
      version: "0.1.0",
    });
  });

  it("steps aside for @farm.js/mcp in config and for any published or registered server", () => {
    expect(farmConfigMountsMCP({ mcp: { enabled: true } })).toBe(true);
    expect(farmConfigMountsMCP({ mcp: { enabled: false } })).toBe(false);
    expect(farmConfigMountsMCP({ plugins: [{ name: "farm:api-mcp" }] })).toBe(true);
    expect(farmConfigMountsMCP({ plugins: [{ name: "farm:devtools" }] })).toBe(false);

    expect(resolveFarmDefaultMCPServer(server)).toBe(server);
    unregister.push(registerFarmMCPServer({ name: "dev.farmjs/docs", version: "1", path: "/mcp" }));
    expect(resolveFarmDefaultMCPServer(server)).toBeUndefined();
    unregister.splice(0).forEach((dispose) => dispose());

    unregister.push(
      _publishFarmMCPCatalog({ name: "farm-api", version: "1.0.0", path: "/api/mcp" }, []),
    );
    expect(resolveFarmDefaultMCPServer(server)).toBeUndefined();
  });

  it("is listed in the AI catalog, its server card, and llms.txt only while it serves", async () => {
    const input = { defaultMCP: () => resolveFarmDefaultMCPServer(server) };
    const catalog = createFarmAiCatalogResponse(
      new Request(`${ORIGIN}/.well-known/ai-catalog.json`),
      input,
    );
    expect(await catalog!.json()).toMatchObject({
      entries: [
        { url: "https://acme.test/mcp/server-card", displayName: "acme", version: "2.0.0" },
      ],
    });
    const card = createFarmAiCatalogResponse(new Request(`${ORIGIN}/mcp/server-card`), input);
    expect(await card!.json()).toMatchObject({
      name: "test.acme/acme",
      remotes: [{ type: "streamable-http", url: "https://acme.test/mcp" }],
    });
    expect(listFarmMCPLlmsTxtLinks(ORIGIN, { ...input, basePath: "/base" })[0]).toMatchObject({
      url: "https://acme.test/base/mcp",
    });

    unregister.push(registerFarmMCPServer({ name: "dev.farmjs/docs", version: "1", path: "/mcp" }));
    const docs = createFarmAiCatalogResponse(
      new Request(`${ORIGIN}/.well-known/ai-catalog.json`),
      input,
    );
    expect((await docs!.json()).entries).toEqual([
      expect.objectContaining({ displayName: "dev.farmjs/docs" }),
    ]);
  });

  it("lists its tools in the public app manifest", () => {
    const manifest = createFarmAppManifest({
      renderer: "react",
      basePath: "/",
      build: "test",
      packages: {},
      webmcp: { enabled: false, tools: [] },
      integrations: [],
      agent: { apiCatalog: null, llmsTxt: true, openapi: null },
      plugins: [],
      defaultMCP: () => resolveFarmDefaultMCPServer(server),
    });
    expect(manifest.mcp.servers).toEqual([
      expect.objectContaining({
        name: "acme",
        path: "/mcp",
        authorization: "none",
        tools: FARM_DEFAULT_MCP_TOOLS.map((tool) =>
          expect.objectContaining({ name: tool.name, readOnlyHint: true }),
        ),
      }),
    ]);
  });
});

describe("default MCP Skills extension", () => {
  const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";

  function skillsContext(skills: FarmStaticSkill[] | undefined): FarmDefaultMCPContext {
    return { ...context, cacheTtlMs: 45_000, ...(skills ? { listSkills: () => skills } : {}) };
  }

  async function call(ctx: FarmDefaultMCPContext, method: string, params?: unknown) {
    const response = await handleFarmDefaultMCPRequest(
      post({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }),
      ctx,
    );
    expect(response.status).toBe(200);
    return (await response.json()) as { result?: any; error?: any };
  }

  it("advertises the extension and lists every skill file with its SHA-256 digest and byte size", async () => {
    const skillBody =
      "---\nname: deploy\ndescription: Deploy guide\n---\n# Deploy\nRun farm build — then ship.\n";
    const helperBody = 'export const ok = "✓";\n';
    const logo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    const ctx = skillsContext([
      {
        name: "deploy",
        title: "Deploy Skill",
        description: "Deploy guide",
        content: skillBody,
        digest: await computeFarmSha256Digest(skillBody),
        files: [
          {
            path: "scripts/check.ts",
            content: helperBody,
            mimeType: "text/typescript",
            digest: await computeFarmSha256Digest(helperBody),
          },
          {
            path: "assets/logo.png",
            content: logo,
            mimeType: "image/png",
            digest: await computeFarmSha256Digest(logo),
          },
        ],
      },
    ]);

    const initialized = await call(ctx, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
    });
    expect(initialized.result.capabilities).toEqual({
      tools: { listChanged: false },
      resources: { listChanged: false },
      extensions: { [SKILLS_EXTENSION]: {} },
    });

    const deploy = {
      uri: "skill://deploy/SKILL.md",
      frontmatter: { name: "deploy", description: "Deploy guide" },
      resources: [
        {
          uri: "skill://deploy/SKILL.md",
          digest: await computeFarmSha256Digest(skillBody),
          size: new TextEncoder().encode(skillBody).byteLength,
        },
        {
          uri: "skill://deploy/scripts/check.ts",
          digest: await computeFarmSha256Digest(helperBody),
          size: new TextEncoder().encode(helperBody).byteLength,
        },
        {
          uri: "skill://deploy/assets/logo.png",
          digest: await computeFarmSha256Digest(logo),
          size: logo.byteLength,
        },
      ],
    };
    const listed = await call(ctx, "skills/list");
    expect(listed.result).toEqual({
      resultType: "complete",
      skills: [deploy],
      ttlMs: 45_000,
      cacheScope: "public",
    });

    // Each listed file reads back at its listed size and digest, as mcpfs checks on open.
    for (const file of deploy.resources) {
      const [content] = (await call(ctx, "resources/read", { uri: file.uri })).result.contents;
      const bytes =
        typeof content.text === "string"
          ? new TextEncoder().encode(content.text)
          : Uint8Array.from(atob(content.blob), (char) => char.charCodeAt(0));
      expect(bytes.byteLength, file.uri).toBe(file.size);
      expect(await computeFarmSha256Digest(bytes), file.uri).toBe(file.digest);
    }

    expect((await call(ctx, "skills/get", { uri: "skill://deploy/SKILL.md" })).result).toEqual({
      resultType: "complete",
      skill: deploy,
      ttlMs: 45_000,
      cacheScope: "public",
    });
    for (const uri of ["skill://nope/SKILL.md", "skill://deploy/scripts/check.ts"]) {
      expect((await call(ctx, "skills/get", { uri })).error).toMatchObject({
        code: -32602,
        message: expect.stringContaining(uri),
      });
    }
    expect((await call(ctx, "skills/get", {})).error).toMatchObject({ code: -32602 });
  });

  it("does not advertise the extension when the app serves no skills", async () => {
    for (const ctx of [skillsContext(undefined), skillsContext([])]) {
      const initialized = await call(ctx, "initialize", { protocolVersion: "2025-11-25" });
      expect(initialized.result.capabilities.extensions).toBeUndefined();
    }
  });

  it("pages skills/list without splitting a skill and rejects a cursor it did not issue", async () => {
    const names = Array.from(
      { length: 120 },
      (_, index) => `skill-${String(index).padStart(3, "0")}`,
    );
    const ctx = skillsContext(
      await Promise.all(
        names.map(async (name) => ({
          name,
          description: `Skill ${name}`,
          content: `# ${name}\n`,
          digest: await computeFarmSha256Digest(`# ${name}\n`),
          files: [
            {
              path: "notes.md",
              content: `${name} notes\n`,
              digest: await computeFarmSha256Digest(`${name} notes\n`),
            },
          ],
        })),
      ),
    );

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const { result } = await call(ctx, "skills/list", cursor === undefined ? {} : { cursor });
      pages += 1;
      for (const skill of result.skills) {
        expect(skill.resources.map((file: { uri: string }) => file.uri)).toEqual([
          skill.uri,
          skill.uri.replace("SKILL.md", "notes.md"),
        ]);
        seen.push(skill.frontmatter.name);
      }
      cursor = result.nextCursor;
    } while (cursor !== undefined && pages < 10);
    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(names);

    for (const invalid of ["not-a-cursor", "-1", 7]) {
      expect((await call(ctx, "skills/list", { cursor: invalid })).error).toMatchObject({
        code: -32602,
      });
    }
  });
});
