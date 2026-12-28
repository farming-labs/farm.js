// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { definePlugin } from "../plugin";
import {
  createProductionFixture,
  readAllClientJavaScript,
  runProductionRequest,
} from "./production-prebuilt-ssr-fixture";

describe("production prebuilt SSR output", () => {
  it("serves OpenAPI routes and Markdown alternates beneath the configured basePath", async () => {
    const root = await createProductionFixture();

    try {
      await fs.mkdir(path.join(root, "src", "app", "api", "health"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "api", "health", "route.ts"),
        `export function GET() { return Response.json({ ok: true }); }`,
      );
      await fs.mkdir(path.join(root, "src", "app", "admin"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "admin", "page.tsx"),
        `export default function Admin() { return <main>admin page</main>; }`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          basePath: "/workspace",
          images: { provider: "none" },
          telemetry: false,
          openapi: { enabled: true, title: "Base Path API" },
          agent: { apiCatalog: true },
          generateBuildId: () => "production-base-path-openapi-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          expect(await response.text()).toContain("<title>Base Path API</title>");

          const spec = await fetch(new URL("/workspace/openapi.json", response.url));
          expect(spec.status).toBe(200);
          expect((await spec.json()).paths["/health"].get.operationId).toBe("get_health");

          const catalog = await fetch(new URL("/workspace/.well-known/api-catalog", response.url));
          expect(catalog.status).toBe(200);
          expect(catalog.headers.get("content-type")).toContain("application/linkset+json");
          expect(catalog.headers.get("link")).toBe(
            '</workspace/.well-known/api-catalog>; rel="api-catalog"',
          );
          const [, catalogApi] = (await catalog.json()).linkset;
          // The links resolve on the production server, as in development.
          expect((await fetch(new URL(`${catalogApi.anchor}/health`, response.url))).status).toBe(
            200,
          );
          expect(
            (await fetch(new URL(catalogApi["service-desc"][0].href, response.url))).status,
          ).toBe(200);

          const page = await fetch(new URL("/workspace/admin", response.url), {
            headers: { accept: "text/html" },
          });
          expect(page.status).toBe(200);
          expect(page.headers.get("link")).toContain("</workspace/admin.md>");
          expect(await page.text()).toContain('href="/workspace/admin.md"');

          const markdown = await fetch(new URL("/workspace/admin.md", response.url));
          expect(markdown.status).toBe(200);
          expect(await markdown.text()).toContain("admin page");
        },
        "/workspace/docs/reference",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("lists the MCP server in /.well-known/ai-catalog.json, its card, and llms.txt", async () => {
    const root = await createProductionFixture();
    // What @farm.js/mcp does when it mounts its endpoint.
    const plugin = `{
    name: "farm:api-mcp",
    routes: ({ route }) => {
      _publishFarmMCPCatalog(
        { name: "fixture", version: "2.0.0", path: "/api/mcp", title: "Fixture" },
        [],
        { protocolVersions: ["2025-11-25"] },
      );
      return [route.post("/api/mcp", { handler: () => Response.json({ ok: true }) })];
    },
  }`;

    try {
      await fs.writeFile(
        path.join(root, "farm.config.ts"),
        `import { _publishFarmMCPCatalog } from "@farm.js/core/api/runtime";
export default { basePath: "/workspace", plugins: [${plugin}] };`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          basePath: "/workspace",
          images: { provider: "none" },
          telemetry: false,
          plugins: [
            definePlugin({
              name: "farm:api-mcp",
              routes: ({ route }) => [
                route.post("/api/mcp", { handler: () => Response.json({ ok: true }) }),
              ],
            }),
          ],
          generateBuildId: () => "production-ai-catalog-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe(
            "application/ai-catalog+json; charset=utf-8",
          );
          const origin = new URL(response.url).origin;
          const { entries } = await response.json();
          expect(entries).toEqual([
            expect.objectContaining({
              identifier: "urn:air:127.0.0.1:mcp:fixture",
              type: "application/mcp-server-card+json",
              url: `${origin}/api/mcp/server-card`,
              displayName: "Fixture",
            }),
          ]);

          const ard = await fetch(`${origin}/workspace/.well-known/ard.json`);
          expect((await ard.json()).entries).toEqual(entries);

          // The card is served below the endpoint, before the API routes answer.
          const card = await fetch(entries[0].url);
          expect(card.status).toBe(200);
          expect(card.headers.get("access-control-allow-origin")).toBe("*");
          expect(await card.json()).toMatchObject({
            version: "2.0.0",
            title: "Fixture",
            remotes: [
              {
                type: "streamable-http",
                url: `${origin}/api/mcp`,
                supportedProtocolVersions: ["2025-11-25"],
              },
            ],
          });
          const etag = card.headers.get("etag")!;
          expect((await fetch(entries[0].url, { headers: { "if-none-match": etag } })).status).toBe(
            304,
          );
          expect((await fetch(`${origin}/api/mcp`, { method: "POST" })).status).toBe(200);

          const llms = await (await fetch(`${origin}/workspace/llms.txt`)).text();
          expect(llms).toContain("## MCP");
          expect(llms).toContain(`- [Fixture](${origin}/api/mcp)`);
          expect(llms).toContain(`(${origin}/workspace/.well-known/ai-catalog.json)`);
        },
        "/workspace/.well-known/ai-catalog.json",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("lists the MCP endpoint a docs runtime registers, without @farm.js/mcp", async () => {
    const root = await createProductionFixture();
    // A docs runtime like @farming-labs/farmjs: it knows its MCP route, name, and version.
    await fs.mkdir(path.join(root, "node_modules", "fake-docs-adapter"), { recursive: true });
    await fs.writeFile(
      path.join(root, "node_modules", "fake-docs-adapter", "package.json"),
      JSON.stringify({
        name: "fake-docs-adapter",
        type: "module",
        exports: { "./server": "./server.js", "./react": "./react.js" },
      }),
    );
    await fs.writeFile(
      path.join(root, "node_modules", "fake-docs-adapter", "server.js"),
      `export function createFarmDocsRuntimeHandler(_config, options) {
  options.registerMCPServer?.({
    name: "dev.farmjs/docs",
    version: "0.2.121",
    title: "Fixture Docs",
    path: "/api/docs/mcp",
  });
  return async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/docs/mcp/server-card") return new Response("adapter card");
    return pathname === "/api/docs/mcp" ? Response.json({ mcp: true }) : null;
  };
}`,
    );
    await fs.writeFile(
      path.join(root, "node_modules", "fake-docs-adapter", "react.js"),
      "export function hydrateFarmDocs() {}",
    );
    await fs.mkdir(path.join(root, "docs"), { recursive: true });
    await fs.writeFile(path.join(root, "docs", "guide.md"), "# Guide\n");

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          // The docs MCP is not an API route, so the API's public path never moves it.
          api: { basePath: "/v1" },
          agent: { llmsTxt: { full: false } },
          docs: {
            enabled: true,
            entry: "/docs",
            contentDir: "docs",
            adapter: {
              id: "fake",
              protocol: 1,
              server: "fake-docs-adapter/server",
              react: "fake-docs-adapter/react",
            },
          },
          generateBuildId: () => "production-docs-mcp-catalog-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const origin = new URL(response.url).origin;
          const { entries } = await response.json();
          expect(entries).toEqual([
            expect.objectContaining({
              identifier: "urn:air:127.0.0.1:mcp:docs",
              url: `${origin}/api/docs/mcp/server-card`,
              displayName: "Fixture Docs",
              version: "0.2.121",
            }),
          ]);

          // Core answers the card before the docs runtime, as in dev.
          const card = await fetch(entries[0].url);
          expect(card.headers.get("content-type")).toBe(
            "application/mcp-server-card+json; charset=utf-8",
          );
          expect(await card.json()).toMatchObject({
            name: "dev.farmjs/docs",
            remotes: [{ type: "streamable-http", url: `${origin}/api/docs/mcp` }],
          });
          expect(await (await fetch(`${origin}/api/docs/mcp`)).json()).toEqual({ mcp: true });

          const llms = await (await fetch(`${origin}/llms.txt`)).text();
          expect(llms).toContain("## MCP");
          expect(llms).toContain(`- [Fixture Docs](${origin}/api/docs/mcp)`);
        },
        "/.well-known/ai-catalog.json",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("loads the docs adapter UI on the first docs page, not when the server starts", async () => {
    const root = await createProductionFixture();
    const adapterDir = path.join(root, "node_modules", "fake-docs-adapter");
    await fs.mkdir(adapterDir, { recursive: true });
    await fs.writeFile(
      path.join(adapterDir, "package.json"),
      JSON.stringify({
        name: "fake-docs-adapter",
        type: "module",
        exports: { "./server": "./server.js", "./react": "./react.js" },
      }),
    );
    // The UI module counts its evaluations, so the server can say whether boot loaded it.
    await fs.writeFile(
      path.join(adapterDir, "react.js"),
      `globalThis.__fakeDocsUIEvaluations = (globalThis.__fakeDocsUIEvaluations ?? 0) + 1;
export const uiMarker = "fake-docs-ui";
export function hydrateFarmDocs() {}`,
    );
    await fs.writeFile(
      path.join(adapterDir, "server.js"),
      `export function createFarmDocsRuntimeHandler(_config, options) {
  options.registerMCPServer?.({
    name: "dev.farmjs/docs",
    version: "0.2.121",
    title: "Fixture Docs",
    path: "/api/docs/mcp",
  });
  return async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/docs/ui-evaluations") {
      return Response.json({ evaluations: globalThis.__fakeDocsUIEvaluations ?? 0 });
    }
    if (pathname !== "/docs") return null;
    const ui = await options.loadUIModule();
    const react = await options.loadReactModule();
    return new Response(
      "<!doctype html><html><body><main>" + ui.uiMarker + " " + (ui === react) + "</main></body></html>",
      { headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  };
}`,
    );
    await fs.mkdir(path.join(root, "docs"), { recursive: true });
    await fs.writeFile(path.join(root, "docs", "index.md"), "# Docs\n");

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          agent: { llmsTxt: { full: false } },
          docs: {
            enabled: true,
            entry: "/docs",
            contentDir: "docs",
            adapter: {
              id: "fake",
              protocol: 1,
              server: "fake-docs-adapter/server",
              react: "fake-docs-adapter/react",
            },
          },
          generateBuildId: () => "production-docs-lazy-ui-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          // The docs MCP server is listed before any docs page loads the UI.
          expect(response.status).toBe(200);
          const { entries } = await response.json();
          expect(entries).toEqual([
            expect.objectContaining({ identifier: "urn:air:127.0.0.1:mcp:docs" }),
          ]);
          const origin = new URL(response.url).origin;
          const evaluations = async () =>
            (await (await fetch(`${origin}/api/docs/ui-evaluations`)).json()).evaluations;

          expect((await fetch(`${origin}/`)).status).toBe(200);
          expect(await evaluations()).toBe(0);

          for (let request = 0; request < 2; request++) {
            const page = await fetch(`${origin}/docs`);
            expect(page.status).toBe(200);
            expect(await page.text()).toContain("fake-docs-ui true");
            expect(await evaluations()).toBe(1);
          }
        },
        "/.well-known/ai-catalog.json",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("prerenders the pages a docs adapter lists and leaves its other surfaces dynamic", async () => {
    const root = await createProductionFixture();
    const adapterDir = path.join(root, "node_modules", "fake-docs-adapter");
    await fs.mkdir(adapterDir, { recursive: true });
    await fs.writeFile(
      path.join(adapterDir, "package.json"),
      JSON.stringify({
        name: "fake-docs-adapter",
        type: "module",
        exports: { "./server": "./server.js", "./react": "./react.js" },
      }),
    );
    // Each response says whether it was rendered for the build or for a visitor.
    await fs.writeFile(
      path.join(adapterDir, "server.js"),
      `export function listFarmDocsPages(config) {
  return [config.docsPath, config.docsPath + "/guide", config.docsPath + "/changelog"];
}
export function createFarmDocsRuntimeHandler() {
  return async (request) => {
    const { pathname } = new URL(request.url);
    const renderedFor = request.headers.has("x-nitro-prerender") ? "build" : "visitor";
    if (pathname.startsWith("/api/docs")) return Response.json({ pathname, renderedFor });
    if (pathname.endsWith(".md")) {
      return new Response("# " + pathname + " for " + renderedFor, {
        headers: { "Content-Type": "text/markdown; charset=utf-8" },
      });
    }
    if (!["/docs", "/docs/guide", "/docs/changelog"].includes(pathname)) return null;
    return new Response(
      "<!doctype html><html><head></head><body><main>" + pathname + " for " + renderedFor + "</main></body></html>",
      { headers: { "Content-Type": "text/html; charset=utf-8", "X-Farm-Docs-Adapter": "fake" } },
    );
  };
}`,
    );
    await fs.writeFile(path.join(adapterDir, "react.js"), "export function hydrateFarmDocs() {}");
    // Docs content inside the app directory is also a set of dynamic page routes.
    const docsDir = path.join(root, "src", "app", "docs");
    await fs.mkdir(path.join(docsDir, "guide"), { recursive: true });
    await fs.mkdir(path.join(docsDir, "changelog"), { recursive: true });
    await fs.writeFile(path.join(docsDir, "page.md"), "# Docs\n");
    await fs.writeFile(path.join(docsDir, "guide", "page.md"), "# Guide\n");
    await fs.writeFile(path.join(docsDir, "changelog", "page.md"), "# Changelog\n");

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          agent: { llmsTxt: { full: false } },
          routeRules: { "/docs/changelog": { prerender: false } },
          docs: {
            enabled: true,
            entry: "/docs",
            contentDir: "src/app/docs",
            prerender: true,
            adapter: {
              id: "fake",
              protocol: 1,
              server: "fake-docs-adapter/server",
              react: "fake-docs-adapter/react",
            },
          },
          generateBuildId: () => "production-docs-prerender-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      const publicDir = path.join(root, ".farm", ".output", "public");
      expect(await fs.readFile(path.join(publicDir, "docs", "index.html"), "utf8")).toContain(
        "/docs for build",
      );
      expect(
        await fs.readFile(path.join(publicDir, "docs", "guide", "index.html"), "utf8"),
      ).toContain("/docs/guide for build");
      const exists = (file: string) =>
        fs.stat(path.join(publicDir, file)).then(
          () => true,
          () => false,
        );
      expect(await exists("docs/changelog")).toBe(false);
      expect(await exists("docs/guide.md")).toBe(false);
      expect(await exists("api")).toBe(false);

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(await response.text()).toContain("/docs/guide for build");
          const origin = new URL(response.url).origin;
          const text = async (pathname: string, init?: RequestInit) =>
            (await fetch(`${origin}${pathname}`, init)).text();

          expect(await text("/docs")).toContain("/docs for build");
          expect(await text("/docs/changelog")).toContain("/docs/changelog for visitor");
          expect(await text("/docs/guide.md")).toBe("# /docs/guide.md for visitor");
          expect(JSON.parse(await text("/api/docs/mcp"))).toEqual({
            pathname: "/api/docs/mcp",
            renderedFor: "visitor",
          });
          expect(JSON.parse(await text("/api/docs?query=guide"))).toMatchObject({
            renderedFor: "visitor",
          });
        },
        "/docs/guide",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("answers the Markdown mirror of a sign-in-protected page with its redirect", async () => {
    const root = await createProductionFixture();

    try {
      await fs.mkdir(path.join(root, "src", "app", "account"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "account", "page.tsx"),
        `
import { redirect } from "@farm.js/core/navigation";

export default function Account() {
  redirect("/login?next=%2Faccount");
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-markdown-redirect-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          // Before, the mirror gave up on the bodiless redirect and the request fell
          // through to a 404 saying the page had not been published.
          expect(response.status).toBe(307);
          expect(response.headers.get("location")).toBe("/login?next=%2Faccount");
          expect(await response.text()).toContain("redirects to");
        },
        "/account.md",
        { redirect: "manual" },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("describes a page's forms at its Markdown mirror's ?actions view", async () => {
    const root = await createProductionFixture();

    try {
      await fs.mkdir(path.join(root, "src", "app", "contact"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "contact", "page.tsx"),
        `export default function Contact() {
  return (
    <main>
      <h1>Contact</h1>
      <form method="post" action="/api/contact">
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" required />
        <button>Send</button>
      </form>
    </main>
  );
}`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-markdown-actions-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });
      const serverDir = path.join(root, ".farm", ".output", "server");
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(200);
          expect(await response.text()).toContain("Actions: /contact.md?actions");

          const actions = await fetch(new URL("/contact.md?actions", response.url));
          expect(actions.status).toBe(200);
          expect(actions.headers.get("content-type")).toBe("application/json; charset=utf-8");
          expect((await actions.json()).actions).toEqual([
            {
              type: "form",
              method: "POST",
              action: "/api/contact",
              enctype: "application/x-www-form-urlencoded",
              fields: [{ name: "email", type: "email", label: "Email", required: true }],
              submit: [{ label: "Send" }],
            },
          ]);

          // The other views reach the production mirror too: a page that fits a
          // budget comes back whole, and a bad cursor is reported, not ignored.
          const outline = await fetch(new URL("/contact.md?outline", response.url));
          expect(await outline.text()).toContain("- [Contact](/contact.md?section=contact)");
          const budgeted = await fetch(new URL("/contact.md?max_tokens=100", response.url));
          expect(budgeted.status).toBe(200);
          expect(budgeted.headers.get("link") ?? "").not.toContain('rel="next"');
          expect(await budgeted.text()).toContain("# Contact");
          const stale = await fetch(
            new URL("/contact.md?max_tokens=100&cursor=1.stale", response.url),
          );
          expect(stale.status).toBe(409);
        },
        "/contact.md",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("advertises the Markdown mirror of a prerendered page", async () => {
    const root = await createProductionFixture();

    try {
      await fs.mkdir(path.join(root, "src", "app", "pricing"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "pricing", "page.tsx"),
        `export const dynamic = "force-static";\nexport default function Pricing() { return <main><h1>Pricing</h1><p>Plans.</p></main>; }`,
      );
      await fs.mkdir(path.join(root, "src", "app", "about"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "about", "page.tsx"),
        `export const dynamic = "force-static";\nexport default function About() { return <main><h1>About</h1></main>; }`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          // A lowercase Link of the app's own sits next to the mirror's Link.
          routeRules: {
            "/about": { headers: { link: '</about.css>; rel="preload"; as="style"' } },
          },
          generateBuildId: () => "production-prerender-markdown-link-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });
      // The page is served as a static file, so it cannot negotiate Accept; the
      // Link header is how agents find its mirror.
      expect(
        await fs
          .stat(path.join(root, ".farm", ".output", "public", "pricing", "index.html"))
          .then(() => true),
      ).toBe(true);

      const serverDir = path.join(root, ".farm", ".output", "server");
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.headers.get("content-type")).toContain("text/html");
          expect(response.headers.get("link")).toBe(
            '</pricing.md>; rel="alternate"; type="text/markdown"',
          );
        },
        "/pricing",
      );
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.headers.get("content-type")).toContain("text/html");
          expect(response.headers.get("link")).toBe(
            '</about.css>; rel="preload"; as="style", </about.md>; rel="alternate"; type="text/markdown"',
          );
        },
        "/about",
      );
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
          expect(await response.text()).toContain("# Pricing");
        },
        "/pricing.md",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("negotiates Markdown using the post-middleware pathname", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "middleware.ts"),
        `export default function middleware(ctx) {
  if (ctx.pathname === "/to-markdown") {
    ctx.rewrite("/index.md");
    ctx.headers.set("x-mirror-rewrite", "markdown");
  } else if (ctx.pathname === "/from-markdown.md") {
    ctx.rewrite("/");
    ctx.headers.set("x-mirror-rewrite", "html");
  }
}`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-markdown-rewrite-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toContain("text/markdown");
          expect(response.headers.get("content-location")).toBe("/index.md");
          expect(response.headers.get("x-mirror-rewrite")).toBe("markdown");
          expect(await response.text()).toContain("prebuilt SSR output: src alias resolved");

          const html = await fetch(new URL("/from-markdown.md", response.url), {
            headers: { accept: "text/html" },
          });
          expect(html.status).toBe(200);
          expect(html.headers.get("content-type")).toContain("text/html");
          expect(html.headers.get("x-mirror-rewrite")).toBe("html");
          expect(await html.text()).toContain('data-prebuilt-ssr="ready"');

          const head = await fetch(response.url, {
            method: "HEAD",
            headers: { accept: "text/html" },
          });
          expect(head.status).toBe(200);
          expect(head.headers.get("content-type")).toContain("text/markdown");
          expect(head.headers.get("x-mirror-rewrite")).toBe("markdown");
          expect(await head.text()).toBe("");
        },
        "/to-markdown",
        { headers: { accept: "text/html" } },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("hydrates client components inside a Markdown page under a hydrating layout", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "layout-mark.tsx"),
        `"use client";\nexport function LayoutMark() { return <span data-layout-mark>layout</span>; }`,
      );
      await fs.writeFile(
        path.join(root, "src", "app", "layout.tsx"),
        `import { LayoutMark } from "./layout-mark";
export default function RootLayout({ children }) {
  return <html><body><LayoutMark />{children}</body></html>;
}`,
      );
      await fs.mkdir(path.join(root, "src", "components"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "components", "copy-button.tsx"),
        `"use client";
import { useState } from "react";
export function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  return <button data-copy-island onClick={() => setCopied(true)}>{copied ? "copied" : text}</button>;
}`,
      );
      await fs.writeFile(
        path.join(root, "src", "markdown-components.tsx"),
        `import { CopyButton } from "./components/copy-button";\nexport const components = { CopyButton };`,
      );
      await fs.mkdir(path.join(root, "src", "app", "notes"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "notes", "page.md"),
        `# Notes\n\nSome server-rendered text.\n\n<CopyButton text="copy me" />\n`,
      );
      await fs.mkdir(path.join(root, "src", "app", "notes-mdx"), { recursive: true });
      await fs.copyFile(
        path.join(root, "src", "app", "notes", "page.md"),
        path.join(root, "src", "app", "notes-mdx", "page.mdx"),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          mdx: { components: "./src/markdown-components.tsx" },
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "markdown-islands-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      const clientJavaScript = await readAllClientJavaScript(root);
      expect(clientJavaScript).toContain("data-copy-island");
      // The island loader is keyed by the module the server marker names.
      expect(clientJavaScript).toContain('"/src/components/copy-button.tsx"');
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toContain("Some server-rendered text.");
          expect(html).toContain('data-farm-layout-client="true"');
          expect(html).toMatch(/<f-island[^>]*copy-button/);
          expect(html).toContain("<title>Notes</title>");

          const mdx = await fetch(new URL("/notes-mdx", response.url));
          expect(mdx.status).toBe(200);
          const mdxHtml = await mdx.text();
          expect(mdxHtml).toContain("Some server-rendered text.");
          expect(mdxHtml).toMatch(/<f-island[^>]*copy-button/);
          expect(mdxHtml).toContain("<title>Notes</title>");

          for (const pathname of ["/notes.md", "/notes-mdx.md"]) {
            const raw = await fetch(new URL(pathname, response.url));
            expect(raw.status).toBe(200);
            expect(raw.headers.get("content-type")).toContain("text/markdown");
            expect(await raw.text()).toBe(
              `# Notes\n\nSome server-rendered text.\n\n<CopyButton text="copy me" />\n`,
            );
          }
        },
        "/notes",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("serves the configured OpenAPI reference in production", async () => {
    const root = await createProductionFixture();
    const apiDir = path.join(root, "src", "app", "api", "health");

    try {
      await fs.mkdir(apiDir, { recursive: true });
      await fs.writeFile(
        path.join(apiDir, "route.ts"),
        `export function GET() { return Response.json({ ok: true }); }`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          openapi: {
            enabled: true,
            route: "/docs/reference",
            title: "Production API",
          },
          generateBuildId: () => "production-openapi-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
          expect(response.headers.get("x-content-type-options")).toBe("nosniff");
          const html = await response.text();
          expect(html).toContain("<title>Production API</title>");
          expect(html).toContain('id="api-reference"');
          const encodedSpec = html.match(/data-url="data:application\/json;base64,([^"]+)"/)?.[1];
          expect(encodedSpec).toBeTruthy();
          const spec = JSON.parse(Buffer.from(encodedSpec!, "base64").toString("utf8"));
          expect(spec.paths["/health"].get.operationId).toBe("get_health");
        },
        "/docs/reference?source=production-test",
      );
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          await expect(response.text()).resolves.toBe("");
        },
        "/docs/reference",
        { method: "HEAD" },
      );
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(405);
          expect(response.headers.get("allow")).toBe("GET, HEAD");
        },
        "/docs/reference",
        { method: "POST" },
      );
      // The raw spec is fetchable as JSON at the well-known /openapi.json path.
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
          expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
          const spec = await response.json();
          expect(spec.openapi ?? spec.swagger).toBeTruthy();
          expect(spec.paths["/health"].get.operationId).toBe("get_health");
        },
        "/openapi.json",
      );
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(405);
          expect(response.headers.get("allow")).toBe("GET, HEAD");
        },
        "/openapi.json",
        { method: "POST" },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  const openAPIDescription = "openapi-payload-marker · café 東京 🌱";

  function embeddedSpec(html: string) {
    const encoded = html.match(/data-url="data:application\/json;base64,([^"]+)"/)?.[1];
    expect(encoded).toBeTruthy();
    return encoded!;
  }

  async function buildOpenAPI(root: string, specRoute: string | false) {
    const apiDir = path.join(root, "src", "app", "api", "health");
    await fs.mkdir(apiDir, { recursive: true });
    await fs.writeFile(
      path.join(apiDir, "route.ts"),
      'export function GET() { return new Response("healthy"); }',
    );
    const config = await resolveConfig(
      {
        root,
        basePath: "/workspace",
        deploy: { target: "vercel" },
        images: { provider: "none" },
        telemetry: false,
        security: { csp: { nonce: true, policy: "script-src 'self'" } },
        openapi: { enabled: true, title: "Docs <&>", description: openAPIDescription, specRoute },
      },
      "production",
    );
    await build(config, { root, preset: "vercel" });
    const dir = path.resolve(root, config.deploy.outputDir, "functions", "__nitro.func");
    const server = (await import(pathToFileURL(path.join(dir, "index.mjs")).href)).default;
    const request = async (route: string, id?: string, method = "GET") => {
      const response: Response = await server.fetch(
        new Request("https://farm.test" + route, {
          method,
          headers: id ? { "x-allowed": id } : {},
        }),
      );
      const bytes = Buffer.from(await response.arrayBuffer());
      return { status: response.status, headers: response.headers, bytes };
    };
    return { dir, request };
  }

  it("bundles one OpenAPI document and decodes it once across guarded requests", async () => {
    const root = await createProductionFixture();
    const decode = vi.spyOn(globalThis, "atob");
    try {
      const apiDir = path.join(root, "src", "app", "api", "internal");
      await fs.mkdir(apiDir, { recursive: true });
      await fs.writeFile(
        path.join(apiDir, "route.ts"),
        `export const openapi = { hidden: true };
export function GET() { return new Response("internal"); }`,
      );
      await fs.writeFile(
        path.join(root, "src", "app", "middleware.ts"),
        `export default function middleware(ctx) {
  const id = ctx.request.headers.get("x-allowed");
  if (!id) return new Response("denied", { status: 403 });
  ctx.headers.set("x-guard", id);
}`,
      );
      const { dir, request } = await buildOpenAPI(root, "/spec.json");
      const manifest = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8"));
      const entry = await fs.readFile(path.join(dir, manifest.imports["#farm-ssr-entry"]), "utf8");
      const specPath = "/workspace/spec.json";
      const reference = async () => {
        const response = await request("/workspace/docs/reference", "docs");
        expect(response.status).toBe(200);
        const nonce = response.headers
          .get("content-security-policy")
          ?.match(/'nonce-([^']+)'/)?.[1];
        expect(nonce).toBeTruthy();
        const html = response.bytes.toString("utf8");
        expect(html).toContain("<title>Docs &lt;&amp;&gt;</title>");
        const scripts = html.match(/<script\b[^>]*>/g) ?? [];
        expect(scripts).toHaveLength(2);
        for (const tag of scripts) expect(tag).toContain(`nonce="${nonce}"`);
        return { html, nonce };
      };
      const first = await reference();
      const encoded = embeddedSpec(first.html);
      const bytes = Buffer.from(encoded, "base64");
      const spec = JSON.parse(bytes.toString("utf8"));
      expect(spec.info.description).toBe(openAPIDescription);
      expect(spec.paths["/health"].get.operationId).toBe("get_health");
      expect(spec.paths).not.toHaveProperty("/internal");
      expect(entry.split(encoded)).toHaveLength(2);
      expect(entry.includes("openapi-payload-marker")).toBe(false);

      const head = await request(specPath, "head", "HEAD");
      expect(head.status).toBe(200);
      expect(head.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(head.bytes).toHaveLength(0);
      const post = await request(specPath, "post", "POST");
      expect(post.status).toBe(405);
      expect(post.headers.get("allow")).toBe("GET, HEAD");
      expect(post.bytes.toString()).toBe("Method Not Allowed");
      expect((await request(specPath)).status).toBe(403);
      expect(decode).not.toHaveBeenCalledWith(encoded);

      for (const id of ["first", "second"]) {
        const response = await request(specPath, id);
        expect(response.status).toBe(200);
        expect(response.headers.get("x-guard")).toBe(id);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.bytes).toEqual(bytes);
        response.bytes.fill(0);
        expect(decode.mock.calls.filter(([input]) => input === encoded)).toHaveLength(1);
      }
      expect((await request(specPath)).status).toBe(403);
      expect((await request("/workspace/docs/reference")).status).toBe(403);
      const second = await reference();
      expect(second.nonce).not.toBe(first.nonce);
      expect(second.html).not.toContain(first.nonce!);
      expect(second.html).toContain(encoded);
    } finally {
      decode.mockRestore();
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it.each([false, "/api/health"] as const)(
    "keeps the OpenAPI page when specRoute is %s",
    async (specRoute) => {
      const root = await createProductionFixture();
      try {
        const { request } = await buildOpenAPI(root, specRoute);
        expect((await request("/workspace/openapi.json")).status).toBe(404);
        expect((await request("/api/health")).bytes.toString()).toBe("healthy");
        const html = (await request("/workspace/docs/reference")).bytes.toString();
        const spec = JSON.parse(Buffer.from(embeddedSpec(html), "base64").toString("utf8"));
        expect(spec.paths["/health"].get.operationId).toBe("get_health");
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
