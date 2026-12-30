// @vitest-environment node

import React from "react";
import { createIsland } from "@farm.js/islx/react";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { imageSize } from "image-size";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ServerRenderer } from "../server/renderer";
import type { FarmConfig, FarmRequest, FarmResponse, LoadingProps, ErrorProps } from "../types";
import { logger } from "../utils";
import { defer } from "../deferred";
import { defineIntegration } from "../integrations";
import { REACT_RENDERER } from "../renderer";
import { Link } from "../client/link";
import { setFarmBasePath } from "../base-path";
import { createFarmIsolatedClientBoundary } from "../client/isolated-boundary";
import { getCspNonce, headers } from "../headers";

type MockResponse = FarmResponse & {
  body: string;
  headers: Map<string, string | number | readonly string[]>;
};

const routeModulePath = "/test/src/app/dashboard/page.tsx";
const layoutModulePath = "/test/src/app/layout.tsx";
const dashboardLayoutModulePath = "/test/src/app/dashboard/layout.tsx";
const loadingModulePath = "/test/src/app/dashboard/loading.tsx";
const errorModulePath = "/test/src/app/dashboard/error.tsx";
const ogImageModulePath = "/test/src/app/dashboard/opengraph-image.tsx";
const sitemapModulePath = "/test/src/app/dashboard/sitemap.ts";
const manifestModulePath = "/test/src/app/dashboard/manifest.ts";
const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("file route loading.tsx and error.tsx", () => {
  it.each(["streamed", "buffered"])(
    "gives the response nonce to framework scripts and opted-in app scripts only (%s)",
    async (mode) => {
      const response = createMockResponse();
      const renderer = createRenderer(
        {
          [routeModulePath]: {
            default: function DashboardPage() {
              return React.createElement(
                "main",
                null,
                "Nonce protected",
                React.createElement("script", {
                  "data-app": "stale",
                  nonce: "stale-app-nonce",
                  dangerouslySetInnerHTML: { __html: "window.stale=true" },
                }),
                React.createElement("div", {
                  dangerouslySetInnerHTML: {
                    __html:
                      '<script data-app="injected">window.injected=true</script>' +
                      '<script data-app="guessed" nonce="guessed">window.guessed=true</script>',
                  },
                }),
                React.createElement("script", {
                  "data-app": "opted-in",
                  nonce: getCspNonce(),
                  dangerouslySetInnerHTML: { __html: "window.appReady=true" },
                }),
              );
            },
          },
        },
        {
          clientMetadata: { isClientComponent: true, shouldHydrate: true },
          security: {
            csp: { nonce: true, policy: "default-src 'self'; script-src 'self'" },
          },
        },
      );

      if (mode === "buffered") {
        vi.spyOn(renderer as any, "rootLayoutRendersDocument").mockResolvedValue(true);
      }
      await renderer.renderPage(createMockRequest("/dashboard"), response);

      const policy = String(response.headers.get("content-security-policy"));
      const nonce = policy.match(/'nonce-([^']+)'/)?.[1];
      const document = new JSDOM(response.body).window.document;
      const scripts = Array.from(document.querySelectorAll("script"));
      const nonceOf = (selector: string) => document.querySelector(selector)?.getAttribute("nonce");
      expect(nonce).toBeTruthy();
      expect(policy).not.toContain("unsafe-inline");
      // Farm's own document scripts: bootstrap data, Vite and Farm client entries.
      const frameworkScripts = scripts.filter((script) => !script.hasAttribute("data-app"));
      expect(frameworkScripts.length).toBeGreaterThan(2);
      expect(frameworkScripts.every((script) => script.getAttribute("nonce") === nonce)).toBe(true);
      expect(nonceOf('script[src="/@farm/client.js"]')).toBe(nonce);
      expect(nonceOf('script[data-app="opted-in"]')).toBe(nonce);
      expect(nonceOf('script[data-app="stale"]')).toBeNull();
      expect(nonceOf('script[data-app="injected"]')).toBeNull();
      expect(nonceOf('script[data-app="guessed"]')).toBeNull();
    },
  );

  it("bypasses reusable PPR shells when CSP nonces are enabled", async () => {
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          ppr: true,
          default: function DashboardPage() {
            return React.createElement("main", null, "Nonce protected PPR route");
          },
        },
      },
      {
        security: {
          csp: { nonce: true, policy: "default-src 'self'; script-src 'self'" },
        },
      },
    );
    (renderer as any).config.experimental.ppr = true;

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    expect(response.headers.get("x-farm-ppr")).toBe("bypass");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("never caches a PPR shell whose layout read the request", async () => {
    const visit = async (renderer: any, user: string, url: string) => {
      const response = createMockResponse();
      const request = createMockRequest(url);
      request.headers["x-user"] = user;
      await renderer.renderPage(request, response);
      return response;
    };
    const createPPRRenderer = (readsRequest: boolean) => {
      const renderer = createRenderer(
        {
          [routeModulePath]: {
            ppr: true,
            default: function DashboardPage() {
              return React.createElement("main", null, "PPR page");
            },
          },
          [dashboardLayoutModulePath]: {
            default: function DashboardLayout({ children }: { children: React.ReactNode }) {
              const visitor = readsRequest ? (headers().get("x-user") ?? "anon") : "shared";
              return React.createElement("article", null, `visitor=${visitor}`, children);
            },
          },
        },
        { dashboardLayoutMetadata: { shouldHydrate: false } },
      ) as any;
      renderer.config.experimental.ppr = true;
      return renderer;
    };

    // The shell cache is process-wide, so each case uses its own search key.
    const reading = createPPRRenderer(true);
    const readingWrites = vi.spyOn(reading, "cachePPRShell");
    expect((await visit(reading, "alice", "/dashboard?ppr=reads")).body).toContain("visitor=alice");
    await Promise.all(readingWrites.mock.results.map((result) => result.value));
    const bob = await visit(reading, "bob", "/dashboard?ppr=reads");
    expect(bob.body).not.toContain("alice");
    expect(bob.body).toContain("visitor=bob");
    expect(bob.headers.get("x-farm-ppr")).not.toBe("hit");
    expect(readingWrites).not.toHaveBeenCalled();

    // A layout that does not read the request still produces a reusable shell.
    const shared = createPPRRenderer(false);
    const sharedWrites = vi.spyOn(shared, "cachePPRShell");
    await visit(shared, "alice", "/dashboard?ppr=shared");
    expect(sharedWrites).toHaveBeenCalledTimes(1);
    await Promise.all(sharedWrites.mock.results.map((result) => result.value));
    expect((await visit(shared, "bob", "/dashboard?ppr=shared")).headers.get("x-farm-ppr")).toBe(
      "hit",
    );
  });

  it("serves a PPR shell to visitors with cookies only when its render read none", async () => {
    const visit = async (renderer: any, url: string, cookie?: string) => {
      const response = createMockResponse();
      const request = createMockRequest(url);
      if (cookie) request.headers.cookie = cookie;
      await renderer.renderPage(request, response);
      await Promise.all(renderer.cachePPRShell.mock.results.map((result: any) => result.value));
      return response;
    };
    // Reads the visitor's session the way @farm.js/auth does: through the current-request resolver.
    const session = () => {
      const resolve = (globalThis as any)[Symbol.for("farm.currentRequestResolver")];
      return (
        resolve?.()
          ?.headers.get("cookie")
          ?.match(/session=(\w+)/)?.[1] ?? "anon"
      );
    };
    const createPPRRenderer = (readsSession: boolean) => {
      const renderer = createRenderer({
        [routeModulePath]: {
          ppr: true,
          default: function DashboardPage() {
            return React.createElement(
              "main",
              null,
              `session=${readsSession ? session() : "shared"}`,
            );
          },
        },
      }) as any;
      renderer.config.experimental.ppr = true;
      vi.spyOn(renderer, "cachePPRShell");
      return renderer;
    };

    // The shell cache is process-wide, so each case uses its own search key.
    const shared = createPPRRenderer(false);
    const first = await visit(shared, "/dashboard?ppr=cookie-first", "consent=granted");
    expect(first.headers.get("x-farm-ppr")).toBe("miss");
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    const hit = await visit(shared, "/dashboard?ppr=cookie-first", "consent=denied");
    expect(hit.body).toContain("session=shared");
    expect(hit.headers.get("x-farm-ppr")).toBe("hit");
    expect(hit.headers.get("cache-control")).toBe("private, no-store");

    const reading = createPPRRenderer(true);
    const alice = await visit(reading, "/dashboard?ppr=session", "session=alice");
    expect(alice.body).toContain("session=alice");
    expect(alice.headers.get("cache-control")).toBe("private, no-store");
    expect(reading.cachePPRShell).not.toHaveBeenCalled();
    expect((await visit(reading, "/dashboard?ppr=session")).body).toContain("session=anon");
    expect((await visit(reading, "/dashboard?ppr=session")).headers.get("x-farm-ppr")).toBe("hit");
    const bob = await visit(reading, "/dashboard?ppr=session", "session=bob");
    expect(bob.body).toContain("session=bob");
    expect(bob.headers.get("x-farm-ppr")).toBe("bypass");
  });

  it("renders the nearest loading.tsx while a file route suspends", async () => {
    const release = createDeferred<void>();
    const response = createMockResponse();
    const renderer = createRenderer({
      [routeModulePath]: {
        default: async function DashboardPage() {
          await release.promise;
          return React.createElement("main", null, "Dashboard ready");
        },
      },
      [loadingModulePath]: {
        default: function DashboardLoading(props: LoadingProps) {
          return React.createElement(
            "p",
            null,
            `Loading dashboard ${props.path} ${props.search?.tab}`,
          );
        },
      },
    });

    const renderPromise = renderer.renderPage(createMockRequest("/dashboard?tab=stats"), response);
    await waitFor(() => response.body.includes("Loading dashboard /dashboard stats"));

    release.resolve();
    await renderPromise;

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Loading dashboard /dashboard stats");
    expect(response.body).toContain("Dashboard ready");
    expect(response.body).toContain("__FARM_LOADING_MODULE__");
    expect(response.body).toContain("/src/app/dashboard/loading.tsx");
  });

  it("answers an islands navigation without its loading.tsx fallback, as production does", async () => {
    const renderer = createRenderer({
      [routeModulePath]: {
        default: async function DashboardPage() {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return React.createElement("main", null, "Dashboard ready");
        },
      },
      [loadingModulePath]: {
        default: function DashboardLoading() {
          return React.createElement("p", null, "Loading dashboard");
        },
      },
    });
    (renderer as any).config.experimental.serverComponents = { mode: "islands" };
    const render = async (headers: Record<string, string>) => {
      const response = createMockResponse();
      const request = createMockRequest("/dashboard");
      Object.assign(request.headers, headers);
      await renderer.renderPage(request, response);
      return response.body;
    };

    // The browser swaps a navigation into a page on screen, so a fallback in it would paint.
    const navigation = await render({ "f-stream": "flush" });
    expect(navigation).toContain("Dashboard ready");
    expect(navigation).not.toContain("Loading dashboard");
    // A document load still streams loading.tsx while the page suspends.
    expect(await render({})).toContain("Loading dashboard");
  });

  it("renders the nearest error.tsx for file route render failures", async () => {
    vi.spyOn(logger, "error").mockImplementation(() => {});
    const response = createMockResponse();
    const acme = defineIntegration({
      category: "custom",
      type: "acme",
      instance: {},
      providers: [
        {
          name: "acme",
          type: "client",
          component: function AcmeProvider({ children }) {
            return React.createElement("div", { "data-acme-provider": "" }, children);
          },
        },
      ],
    });
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: function DashboardPage() {
            throw new Error("dashboard exploded");
          },
        },
        [errorModulePath]: {
          default: function DashboardError(props: ErrorProps) {
            const message =
              props.error instanceof Error ? props.error.message : String(props.error);
            return React.createElement(
              "section",
              null,
              `Dashboard error ${message} ${props.path} ${props.search?.tab}`,
            );
          },
        },
      },
      { integrations: { acme } },
    );

    await renderer.renderPage(createMockRequest("/dashboard?tab=stats"), response);

    expect(response.statusCode).toBe(500);
    expect(response.body).toContain("data-acme-provider");
    expect(response.body).toContain("Dashboard error dashboard exploded /dashboard stats");
    expect(response.body).not.toContain("Internal Server Error");
  });

  it("preserves a Response thrown during server rendering", async () => {
    const response = createMockResponse();
    const renderer = createRenderer({
      [routeModulePath]: {
        default: function DashboardPage() {
          throw Response.json(
            { error: "Authentication required", code: "FARM_AUTH_REQUIRED" },
            { status: 401, headers: { "x-auth-required": "true" } },
          );
        },
      },
    });

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    expect(response.statusCode).toBe(401);
    expect(response.headers.get("x-auth-required")).toBe("true");
    expect(JSON.parse(response.body)).toEqual({
      error: "Authentication required",
      code: "FARM_AUTH_REQUIRED",
    });
  });

  it("renders generated metadata and route image file tags", async () => {
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          metadata: {
            description: "Dashboard overview",
            openGraph: {
              siteName: "Farm",
            },
          },
          async generateMetadata(props: any) {
            const search = await props.searchParams;
            return {
              title: `Dashboard ${search.tab}`,
              openGraph: {
                title: "Dashboard stats",
              },
            };
          },
          default: function DashboardPage() {
            return React.createElement("main", null, "Dashboard ready");
          },
        },
        [ogImageModulePath]: {
          size: { width: 1200, height: 630 },
          alt: "Dashboard preview",
          default: function DashboardImage() {
            return React.createElement(
              "svg",
              { xmlns: "http://www.w3.org/2000/svg", viewBox: "0 0 1200 630" },
              React.createElement("text", null, "Dashboard OG"),
            );
          },
        },
      },
      { opengraphImage: true },
    );

    await renderer.renderPage(createMockRequest("/dashboard?tab=stats"), response);

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("<title>Dashboard stats</title>");
    expect(response.body).toContain('<meta name="description" content="Dashboard overview">');
    expect(response.body).toContain('<meta property="og:title" content="Dashboard stats">');
    expect(response.body).toContain('<meta property="og:site_name" content="Farm">');
    expect(response.body).toContain(
      '<meta property="og:image" content="/dashboard/opengraph-image">',
    );
    expect(response.body).toContain('<meta property="og:image:width" content="1200">');
    expect(response.body).toContain('<meta property="og:image:alt" content="Dashboard preview">');
  });

  it("serves opengraph-image.tsx as a metadata image endpoint", async () => {
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: function DashboardPage() {
            return React.createElement("main", null, "Dashboard ready");
          },
        },
        [ogImageModulePath]: {
          contentType: "image/svg+xml",
          default: function DashboardImage(props: any) {
            return React.createElement(
              "svg",
              { xmlns: "http://www.w3.org/2000/svg", viewBox: "0 0 1200 630" },
              React.createElement("text", null, `OG ${props.path}`),
            );
          },
        },
      },
      { opengraphImage: true },
    );

    await renderer.renderPage(createMockRequest("/dashboard/opengraph-image"), response);

    expect(response.statusCode).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.body).toContain("<svg");
    expect(response.body).toContain("OG /dashboard");
  });

  it("serves a React.lazy opengraph-image.tsx as a PNG on the dev ServerRenderer cold start", async () => {
    const LazyDiv = React.lazy(async () => ({
      default: function LazyInner() {
        return React.createElement(
          "div",
          { className: "flex h-full w-full bg-black text-white" },
          "Lazy",
        );
      },
    }));
    const renderer = createRenderer(
      {
        [ogImageModulePath]: {
          size: { width: 120, height: 63 },
          default: () => React.createElement(LazyDiv),
        },
      },
      { opengraphImage: true },
    );

    const response = createBinaryResponse();
    await renderer.renderPage(createMockRequest("/dashboard/opengraph-image"), response);

    expect(response.statusCode).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");

    const body = Buffer.concat(response.chunks);
    expect(body.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(imageSize(body)).toMatchObject({ width: 120, height: 63, type: "png" });
  });

  it("serves sitemap.ts with params, search params, and cache headers", async () => {
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [sitemapModulePath]: {
          revalidate: 120,
          default({ path: routePath, searchParams }: any) {
            return [
              {
                url: `https://farm.test${routePath}?locale=${searchParams.get("locale")}`,
                changeFrequency: "daily",
              },
            ];
          },
        },
      },
      {
        applicationMetadata: {
          kind: "sitemap",
          modulePath: sitemapModulePath,
          outputName: "sitemap.xml",
        },
      },
    );

    await renderer.renderPage(createMockRequest("/dashboard/sitemap.xml?locale=am"), response);

    expect(response.statusCode).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe(
      "public, s-maxage=120, stale-while-revalidate=300",
    );
    expect(response.body).toContain("<loc>https://farm.test/dashboard?locale=am</loc>");
  });

  describe("generated robots.txt", () => {
    const rootSitemapModulePath = "/test/src/app/sitemap.ts";
    const rootRobotsModulePath = "/test/src/app/robots.ts";
    const pages = {
      [layoutModulePath]: {
        default: ({ children }: any) => children,
        metadata: { title: "Acme", metadataBase: new URL("https://acme.test") },
      },
      [routeModulePath]: { default: () => null, metadata: { title: "Dashboard" } },
      [rootSitemapModulePath]: { default: () => [{ url: "https://acme.test/dashboard" }] },
      [rootRobotsModulePath]: {
        default: () => ({ rules: { userAgent: "*", disallow: "/private/" } }),
      },
    };
    const sitemapRoute = {
      kind: "sitemap" as const,
      pattern: "/",
      modulePath: rootSitemapModulePath,
      outputName: "sitemap.xml" as const,
    };

    async function requestRobots(options: Parameters<typeof createRenderer>[1]) {
      const response = createMockResponse();
      await createRenderer(pages, { layouts: { "/": layoutModulePath }, ...options }).renderPage(
        createMockRequest("/robots.txt"),
        response,
      );
      return response;
    }

    it("serves agent.crawlers with the app's sitemap", async () => {
      const response = await requestRobots({
        applicationMetadata: sitemapRoute,
        agent: { crawlers: { training: "block" } },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(response.body).toBe(
        [
          "User-agent: GPTBot",
          "User-agent: ClaudeBot",
          "User-agent: Google-Extended",
          "User-agent: CCBot",
          "User-agent: Applebot-Extended",
          "User-agent: Meta-ExternalAgent",
          "User-agent: Bytespider",
          "Disallow: /",
          "",
          "User-agent: *",
          "Allow: /",
          "",
          "Sitemap: https://acme.test/sitemap.xml",
          "",
        ].join("\n"),
      );
    });

    it("lets a root robots.ts win over agent.crawlers", async () => {
      const response = await requestRobots({
        applicationMetadata: {
          kind: "robots",
          pattern: "/",
          modulePath: rootRobotsModulePath,
          outputName: "robots.txt",
        },
        agent: { crawlers: { training: "block" } },
      });

      expect(response.statusCode).toBe(200);
      expect(response.body).toBe("User-agent: *\nDisallow: /private/\n");
    });

    it("leaves /robots.txt alone without agent.crawlers", async () => {
      for (const agent of [
        undefined,
        { crawlers: { enabled: false, training: "block" as const } },
      ]) {
        const response = await requestRobots({ agent });
        // This mock matches every path to the dashboard page, so "off" means the
        // request fell through to page rendering instead of a robots.txt response.
        expect(response.headers.get("content-type")).not.toBe("text/plain; charset=utf-8");
        expect(response.body).not.toContain("User-agent");
      }
    });
  });

  describe("llms.txt", () => {
    const pricingModulePath = "/test/src/app/pricing/page.tsx";
    const postModulePath = "/test/src/app/blog/[slug]/page.tsx";
    const llmsModulePath = "/test/src/app/dashboard/llms.ts";
    const pages = {
      [layoutModulePath]: {
        default: ({ children }: any) => children,
        metadata: { title: { default: "Acme", template: "%s | Acme" }, description: "Billing." },
      },
      [routeModulePath]: { default: () => null, metadata: { title: "Dashboard" } },
      [pricingModulePath]: {
        default: () => null,
        metadata: { title: "Pricing", description: "Plans and limits" },
      },
      [postModulePath]: { default: () => null, metadata: { title: "Post" } },
    };
    const routes = {
      "/dashboard": routeModulePath,
      "/pricing": pricingModulePath,
      "/blog/[slug]": postModulePath,
    };

    it("serves the generated index when agent.llmsTxt is on", async () => {
      const response = createMockResponse();
      const renderer = createRenderer(pages, {
        routes,
        layouts: { "/": layoutModulePath },
        agent: { llmsTxt: true },
      });

      await renderer.renderPage(createMockRequest("/llms.txt"), response);

      expect(response.statusCode).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(response.body).toBe(
        [
          "# Acme",
          "",
          "> Billing.",
          "",
          "## Pages",
          "",
          "- [Dashboard](http://farm.test/dashboard.md)",
          "- [Pricing](http://farm.test/pricing.md): Plans and limits",
          "",
        ].join("\n"),
      );
    });

    it("leaves /llms.txt alone when agent.llmsTxt is off", async () => {
      const response = createMockResponse();
      const renderer = createRenderer(pages, { routes, layouts: { "/": layoutModulePath } });

      await renderer.renderPage(createMockRequest("/llms.txt"), response);

      // This mock matches every path to the dashboard page, so "off" means the
      // request fell through to page rendering instead of an llms.txt response.
      expect(response.headers.get("content-type")).not.toBe("text/plain; charset=utf-8");
      expect(response.body).not.toContain("## Pages");
    });

    // Development reads each page's Markdown back through the dev server, like its
    // .md handler does, at the server's own socket address; stand in for it, with
    // /pricing behind auth.
    function stubMarkdownFetch() {
      return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any) => {
        const request = input instanceof Request ? input : new Request(input);
        expect(request.headers.get("cookie")).toBeNull();
        expect(new URL(request.url).origin).toBe("http://127.0.0.1:4317");
        if (new URL(request.url).pathname === "/dashboard.md") {
          return new Response("# Dashboard\n\ndashboard-markdown-body\n", {
            headers: { "content-type": "text/markdown; charset=utf-8" },
          });
        }
        return new Response("Unauthorized", { status: 401 });
      });
    }

    function createDevRequest(url: string, extra: Partial<FarmRequest> = {}): FarmRequest {
      return {
        ...createMockRequest(url),
        socket: { localAddress: "127.0.0.1", localPort: 4317 },
        ...extra,
      } as FarmRequest;
    }

    it("serves a generated llms-full.txt with each page's Markdown", async () => {
      const fetchSpy = stubMarkdownFetch();
      const response = createMockResponse();
      const renderer = createRenderer(pages, {
        routes,
        layouts: { "/": layoutModulePath },
        agent: { llmsTxt: { revalidate: 300 } },
      });

      await renderer.renderPage(createDevRequest("/llms-full.txt"), response);

      expect(response.statusCode).toBe(200);
      expect(response.headers.get("cache-control")).toBe(
        "public, s-maxage=300, stale-while-revalidate=300",
      );
      expect(response.body).toBe(
        [
          "# Acme",
          "",
          "> Billing.",
          "",
          "## Dashboard",
          "",
          "URL: http://farm.test/dashboard.md",
          "",
          "# Dashboard",
          "",
          "dashboard-markdown-body",
          "",
          "---",
          "",
          "## Pricing",
          "",
          "URL: http://farm.test/pricing.md",
          "",
          "Plans and limits",
          "",
        ].join("\n"),
      );
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("never fetches from the host a client names in the Host header", async () => {
      const fetchSpy = stubMarkdownFetch();
      const response = createMockResponse();
      const renderer = createRenderer(pages, {
        routes,
        layouts: { "/": layoutModulePath },
        agent: { llmsTxt: true },
      });
      const request = createDevRequest("/llms-full.txt");
      request.headers = { host: "metadata.internal:8080" };

      await renderer.renderPage(request, response);

      // Links still name the requested host; reads go to the dev server itself.
      expect(response.body).toContain("URL: http://metadata.internal:8080/dashboard.md");
      expect(response.body).toContain("dashboard-markdown-body");
      for (const [input] of fetchSpy.mock.calls) {
        expect(new URL(String(input instanceof Request ? input.url : input)).host).toBe(
          "127.0.0.1:4317",
        );
      }
    });

    it("links to the root layout's metadataBase and still reads pages from this server", async () => {
      const fetchSpy = stubMarkdownFetch();
      const response = createMockResponse();
      const renderer = createRenderer(
        {
          ...pages,
          [layoutModulePath]: {
            ...pages[layoutModulePath],
            metadata: {
              ...pages[layoutModulePath].metadata,
              metadataBase: "https://acme.test/app",
            },
          },
        },
        { routes, layouts: { "/": layoutModulePath }, agent: { llmsTxt: true } },
      );
      const request = createDevRequest("/llms-full.txt");
      request.headers = { host: "evil.test" };

      await renderer.renderPage(request, response);

      expect(response.body).toContain("URL: https://acme.test/dashboard.md");
      expect(response.body).toContain("dashboard-markdown-body");
      expect(response.body).not.toContain("evil.test");
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      const index = createMockResponse();
      await renderer.renderPage(createDevRequest("/llms.txt"), index);
      expect(index.body).toContain("- [Dashboard](https://acme.test/dashboard.md)");
    });

    it("reads pages from an HTTPS dev server, verifying the requested hostname", async () => {
      // The certificate names farm.test and no IP address.
      const { cert, key } = createSelfSignedCertificate("farm.test");
      const hosts: Array<string | undefined> = [];
      const server = https.createServer({ cert, key }, (request, response) => {
        hosts.push(request.headers.host);
        if (request.url === "/dashboard.md") {
          response.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
          response.end("# Dashboard\n\ndashboard-markdown-body\n");
          return;
        }
        response.writeHead(401).end("Unauthorized");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      const previousCa = https.globalAgent.options.ca;
      https.globalAgent.options.ca = cert;
      const renderFull = async (host: string) => {
        const response = createMockResponse();
        const renderer = createRenderer(pages, {
          routes,
          layouts: { "/": layoutModulePath },
          agent: { llmsTxt: true },
        });
        const request = createDevRequest("/llms-full.txt", {
          socket: { localAddress: "127.0.0.1", localPort: port, encrypted: true },
        } as Partial<FarmRequest>);
        request.headers = { host };
        await renderer.renderPage(request, response);
        return response.body;
      };

      try {
        // Connects to 127.0.0.1, which the certificate does not name, and still
        // verifies it, against farm.test.
        expect(await renderFull(`farm.test:${port}`)).toContain("dashboard-markdown-body");
        expect(hosts).toContain(`farm.test:${port}`);
        // A hostname the certificate does not cover still fails verification.
        hosts.length = 0;
        expect(await renderFull(`other.test:${port}`)).not.toContain("dashboard-markdown-body");
        expect(hosts).toEqual([]);
      } finally {
        https.globalAgent.options.ca = previousCa;
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("answers HEAD /llms-full.txt without reading any page", async () => {
      const fetchSpy = stubMarkdownFetch();
      const response = createMockResponse();
      const renderer = createRenderer(pages, {
        routes,
        layouts: { "/": layoutModulePath },
        agent: { llmsTxt: true },
      });

      await renderer.renderPage(createDevRequest("/llms-full.txt", { method: "HEAD" }), response);

      expect(response.statusCode).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(response.body).toBe("");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("leaves /llms-full.txt alone when agent.llmsTxt.full is false", async () => {
      const fetchSpy = stubMarkdownFetch();
      const response = createMockResponse();
      const renderer = createRenderer(pages, {
        routes,
        layouts: { "/": layoutModulePath },
        agent: { llmsTxt: { full: false } },
      });

      await renderer.renderPage(createDevRequest("/llms-full.txt"), response);

      expect(response.body).not.toContain("URL: http://farm.test/dashboard.md");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("inlines pages for an llms-full.ts that returns the llms structure", async () => {
      stubMarkdownFetch();
      const fullModulePath = "/test/src/app/dashboard/llms-full.ts";
      const response = createMockResponse();
      const renderer = createRenderer(
        {
          ...pages,
          [fullModulePath]: {
            default: ({ defaults }: any) => ({
              title: "Acme handbook",
              sections: [{ title: "Pages", links: defaults.sections[0].links.slice(0, 1) }],
            }),
          },
        },
        {
          routes,
          layouts: { "/": layoutModulePath },
          applicationMetadata: {
            kind: "llms-full",
            modulePath: fullModulePath,
            outputName: "llms-full.txt",
          },
        },
      );

      await renderer.renderPage(createDevRequest("/dashboard/llms-full.txt"), response);

      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(
        [
          "# Acme handbook",
          "",
          "## Dashboard",
          "",
          "URL: http://farm.test/dashboard.md",
          "",
          "# Dashboard",
          "",
          "dashboard-markdown-body",
          "",
        ].join("\n"),
      );
    });

    it("lets llms.ts extend the generated pages and defaults", async () => {
      const response = createMockResponse();
      const renderer = createRenderer(
        {
          ...pages,
          [llmsModulePath]: {
            default: ({ defaults, pages: staticPages }: any) => ({
              ...defaults,
              title: "Acme docs",
              sections: [
                {
                  title: "Product",
                  links: staticPages.filter((page: any) => page.path !== "/dashboard"),
                },
                {
                  title: "Optional",
                  links: [{ title: "Status", url: "https://status.acme.test" }],
                },
              ],
            }),
          },
        },
        {
          routes,
          layouts: { "/": layoutModulePath },
          applicationMetadata: { kind: "llms", modulePath: llmsModulePath, outputName: "llms.txt" },
        },
      );

      await renderer.renderPage(createMockRequest("/dashboard/llms.txt"), response);

      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(
        [
          "# Acme docs",
          "",
          "> Billing.",
          "",
          "## Product",
          "",
          "- [Pricing](http://farm.test/pricing.md): Plans and limits",
          "",
          "## Optional",
          "",
          "- [Status](https://status.acme.test)",
          "",
        ].join("\n"),
      );
    });
  });

  it("automatically links the nearest manifest.ts from rendered pages", async () => {
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: () => React.createElement("main", null, "Dashboard ready"),
        },
        [manifestModulePath]: {
          default: { name: "Farm dashboard", start_url: "/dashboard" },
        },
      },
      {
        applicationMetadata: {
          kind: "manifest",
          modulePath: manifestModulePath,
          outputName: "manifest.webmanifest",
        },
        basePath: "/console",
      },
    );

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    expect(response.body).toContain(
      '<link rel="manifest" href="/console/dashboard/manifest.webmanifest">',
    );
  });

  it("renders and serves a fingerprinted static metadata image", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "farm-render-static-image-"));
    temporaryDirectories.push(directory);
    const imagePath = path.join(directory, "opengraph-image.png");
    const imageBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADUlEQVR42mNk+M/wHwAF/gL+X5WvWQAAAABJRU5ErkJggg==",
      "base64",
    );
    await writeFile(imagePath, imageBytes);

    const staticInfo = {
      extension: "png" as const,
      contentType: "image/png",
      width: 2,
      height: 1,
      alt: "Static dashboard preview",
      hash: "0123456789abcdef",
      byteLength: imageBytes.byteLength,
    };
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: function DashboardPage() {
            return React.createElement("main", null, "Dashboard ready");
          },
        },
      },
      {
        opengraphImage: true,
        staticImage: { modulePath: imagePath, staticInfo },
        basePath: "/console",
      },
    );

    const pageResponse = createMockResponse();
    await renderer.renderPage(createMockRequest("/dashboard"), pageResponse);
    expect(pageResponse.body).toContain(
      '<meta property="og:image" content="/console/dashboard/opengraph-image?v=0123456789abcdef">',
    );
    expect(pageResponse.body).toContain('<meta property="og:image:width" content="2">');
    expect(pageResponse.body).toContain(
      '<meta property="og:image:alt" content="Static dashboard preview">',
    );

    const imageResponse = createMockResponse();
    await renderer.renderPage(
      createMockRequest("/dashboard/opengraph-image?v=0123456789abcdef"),
      imageResponse,
    );
    expect(imageResponse.statusCode).toBe(200);
    expect(imageResponse.headers.get("content-type")).toBe("image/png");
    expect(imageResponse.headers.get("content-length")).toBe(imageBytes.byteLength);
    expect(imageResponse.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(imageResponse.headers.get("etag")).toBe('"0123456789abcdef"');
    expect(imageResponse.body.length).toBeGreaterThan(0);

    const conditionalRequest = createMockRequest("/dashboard/opengraph-image");
    conditionalRequest.headers["if-none-match"] = '"other", W/"0123456789abcdef"';
    const notModifiedResponse = createMockResponse();
    await renderer.renderPage(conditionalRequest, notModifiedResponse);
    expect(notModifiedResponse.statusCode).toBe(304);
    expect(notModifiedResponse.body).toBe("");
  });

  it("streams deferred route data and serializes it for hydration", async () => {
    const reviews = createDeferred<string[]>();
    const response = createMockResponse();
    const renderer = createRenderer({
      [routeModulePath]: {
        async __farmResolveRouteProps(props: any) {
          return {
            ...props,
            data: {
              product: { id: "p1" },
              reviews: defer(reviews.promise),
            },
            __farmRoutePropsResolved: true,
          };
        },
        default: function DashboardPage({ data }: any) {
          return React.createElement(
            React.Suspense,
            { fallback: React.createElement("p", null, "Loading reviews") },
            React.createElement(DeferredReviews, { reviews: data.reviews }),
          );
        },
      },
    });

    const renderPromise = renderer.renderPage(createMockRequest("/dashboard"), response);
    await waitFor(() => response.body.includes("Loading reviews"));
    expect(response.body).toContain('"$farmDeferred":"d0"');

    reviews.resolve(["Excellent"]);
    await renderPromise;

    expect(response.body).toContain("Excellent");
    expect(response.body).toContain('window.__FARM_DEFERRED_DATA__={"d0"');
    expect(response.body.match(/data-farm-refresh-state/g)).toHaveLength(2);
    expect(response.body).toContain('"status":"fulfilled"');
    expect(response.headers.get("x-farm-deployment-id")).toBe("release-2");
    expect(response.body).toContain('window.__FARM_DEPLOYMENT_ID__ = "release-2"');
  });

  it("embeds the deployment identity in document responses", async () => {
    const response = createMockResponse();
    const renderer = createRenderer({
      [routeModulePath]: {
        default: function DashboardPage() {
          return React.createElement("main", null, "Dashboard ready");
        },
      },
    });

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    expect(response.headers.get("x-farm-deployment-id")).toBe("release-2");
    expect(response.headers.get("set-cookie")).toContain("__farm_deployment=release-2");
    expect(response.body).toContain('window.__FARM_DEPLOYMENT_ID__ = "release-2"');
    expect(response.body).toContain("window.__FARM_DEFERRED_DATA__={};");
    expect(response.body).toContain("window.__FARM_HAS_ISOLATED_CLIENT_BOUNDARIES__ = false;");
    expect(response.body).toContain("window.__FARM_I18N__ = null;");
    expect(response.body).toContain('<meta name="farm-deployment-id" content="release-2">');
  });

  it("reuses one fresh client manifest for route hydration metadata", async () => {
    const onGenerateClientManifest = vi.fn();
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: function DashboardPage() {
            return React.createElement("main", null, "Hydrated dashboard");
          },
        },
      },
      {
        clientMetadata: { isClientComponent: true, shouldHydrate: true },
        onGenerateClientManifest,
      },
    );

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    expect(onGenerateClientManifest).toHaveBeenCalledTimes(1);
    expect(response.body).toContain('data-farm-client="true"');
    expect(response.body).toContain("window.__FARM_IS_CLIENT__ = true");
    expect(response.body).toContain('"isClientComponent":true');
    expect(response.body).toContain('"shouldHydrate":true');
  });

  it("hydrates a client-aware layout without turning its server page into client code", async () => {
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: function DashboardPage() {
            return React.createElement("main", null, "Server dashboard");
          },
        },
        [layoutModulePath]: {
          default: function RootLayout({ children }: { children: React.ReactNode }) {
            return React.createElement("section", { "data-layout": "root" }, children);
          },
        },
      },
      {
        layoutMetadata: { shouldHydrate: true, islandStrategy: "load" },
      },
    );

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    expect(response.body).toContain('data-layout="root"');
    expect(response.body).toContain('data-farm-client="false"');
    expect(response.body).toContain('data-farm-layout-client="true"');
    expect(response.body).toContain("window.__FARM_PAGE_SHOULD_HYDRATE__ = false");
    expect(response.body).toContain("window.__FARM_LAYOUT_SHOULD_HYDRATE__ = true");
    expect(response.body).toContain('"shouldHydrate":true');
  });

  it("renders a server-only page's islands under a hydrating layout", async () => {
    function Counter({ label }: { label: string }) {
      return React.createElement("button", null, label);
    }
    const CounterIsland = createFarmIsolatedClientBoundary(
      React,
      Counter,
      "/src/counter.tsx",
      "default",
      "load",
    );
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: function DashboardPage() {
            return React.createElement(
              "main",
              null,
              React.createElement(CounterIsland, { label: "stars" }),
            );
          },
        },
        [layoutModulePath]: {
          default: function RootLayout({ children }: { children: React.ReactNode }) {
            return React.createElement("section", { "data-layout": "root" }, children);
          },
        },
      },
      {
        clientMetadata: { isClientComponent: false, shouldHydrate: false },
        layoutMetadata: { shouldHydrate: true, islandStrategy: "load" },
        isolatedClientBoundaryModules: ["/test/src/counter.tsx"],
      },
    );

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    // The layout keeps this page as server HTML, so the client component must arrive as an island
    // the client can start, not as plain markup inside the layout's React tree.
    expect(response.body).toContain('data-farm-client="false"');
    expect(response.body).toMatch(/<f-island src="\/src\/counter\.tsx"/);
  });

  it("renders a hydrating layout tree directly in #root, matching the client tree", async () => {
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: function DashboardPage() {
            return React.createElement("main", null, "Server dashboard");
          },
        },
        [layoutModulePath]: {
          default: function RootLayout({ children }: { children: React.ReactNode }) {
            return React.createElement("section", { "data-layout": "root" }, children);
          },
        },
      },
      {
        layoutMetadata: { shouldHydrate: true, islandStrategy: "load" },
      },
    );

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    // The client hydrates #root with layout boundary > layout > page. Any extra element
    // around the boundary makes React discard the server markup and render again.
    const root = new JSDOM(response.body).window.document.getElementById("root")!;
    const rendered = Array.from(root.children).filter((child) => child.tagName !== "LINK");
    expect(rendered).toHaveLength(1);
    expect(rendered[0].getAttribute("data-farm-layout-boundary")).toBe("true");
    expect(rendered[0].firstElementChild?.getAttribute("data-layout")).toBe("root");
  });

  it("keeps an async server page server-rendered and warns when hydration was suppressed", async () => {
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: async function DashboardPage() {
            return React.createElement("main", null, "Async server dashboard");
          },
        },
      },
      {
        clientMetadata: {
          isClientComponent: false,
          shouldHydrate: false,
          suppressedAsyncHydration: true,
        },
      },
    );

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Async server dashboard");
    expect(response.body).toContain("window.__FARM_PAGE_SHOULD_HYDRATE__ = false");
    expect(response.body).toContain("window.__FARM_SHOULD_HYDRATE__ = false");
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("async server component"));
  });

  it("bootstraps every matched layout when only a nested layout hydrates", async () => {
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: function DashboardPage() {
            return React.createElement("main", null, "Nested server dashboard");
          },
        },
        [layoutModulePath]: {
          default: function RootLayout({ children }: { children: React.ReactNode }) {
            return React.createElement("section", { "data-layout": "root" }, children);
          },
        },
        [dashboardLayoutModulePath]: {
          default: function DashboardLayout({ children }: { children: React.ReactNode }) {
            return React.createElement("article", { "data-layout": "dashboard" }, children);
          },
        },
      },
      {
        layoutMetadata: { shouldHydrate: false },
        dashboardLayoutMetadata: {
          shouldHydrate: true,
          islandStrategy: "visible",
        },
      },
    );

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    expect(response.body).toContain('data-layout="root"');
    expect(response.body).toContain('data-layout="dashboard"');
    expect(response.body).toContain("window.__FARM_LAYOUT_SHOULD_HYDRATE__ = true");
    expect(response.body).toContain(
      'window.__FARM_LAYOUTS__ = [{"pattern":"/","modulePath":"/src/app/layout.tsx","shouldHydrate":false,"islandStrategy":null},{"pattern":"/dashboard","modulePath":"/src/app/dashboard/layout.tsx","shouldHydrate":true,"islandStrategy":"visible"}]',
    );
  });

  it("uses Vite filesystem module IDs for routes supplied by an external layer", async () => {
    const response = createMockResponse();
    const renderer = createRenderer(
      {
        [routeModulePath]: {
          default: function DashboardPage() {
            return React.createElement("main", null, "Layer dashboard");
          },
        },
        [layoutModulePath]: {
          default: function RootLayout({ children }: { children: React.ReactNode }) {
            return React.createElement("section", null, children);
          },
        },
        [loadingModulePath]: {
          default: function DashboardLoading() {
            return React.createElement("p", null, "Loading layer dashboard");
          },
        },
      },
      {
        root: "/workspace/app",
        clientMetadata: { isClientComponent: true, shouldHydrate: true },
        layoutMetadata: { shouldHydrate: true },
      },
    );

    await renderer.renderPage(createMockRequest("/dashboard"), response);

    expect(response.body).toContain(
      'window.__FARM_PAGE_MODULE__ = "/@fs/test/src/app/dashboard/page.tsx"',
    );
    expect(response.body).toContain('"modulePath":"/@fs/test/src/app/layout.tsx"');
    expect(response.body).toContain(
      'window.__FARM_LOADING_MODULE__ = "/@fs/test/src/app/dashboard/loading.tsx"',
    );
  });

  it("renders navigation fragments with stable page and nested layout boundaries", async () => {
    const renderer = createRenderer({});
    const html = await renderer.renderNavigationFragment({
      PageComponent: function SettingsPage() {
        return React.createElement("main", null, "Settings fragment");
      },
      pageProps: {},
      params: {},
      layouts: [
        {
          pattern: "/",
          module: {
            default: function RootLayout({ children }: { children: React.ReactNode }) {
              return React.createElement("section", { "data-shell": "root" }, children);
            },
          },
        },
        {
          pattern: "/dashboard",
          module: {
            default: function DashboardLayout({ children }: { children: React.ReactNode }) {
              return React.createElement("article", { "data-shell": "dashboard" }, children);
            },
          },
        },
      ],
      pageShouldHydrate: false,
      layoutShouldHydrate: false,
      islandStrategy: null,
    });

    expect(html).toContain('data-farm-layout-pattern="/"');
    expect(html).toContain('data-farm-layout-pattern="/dashboard"');
    expect(html).toContain('id="__farm_page__"');
    expect(html).toContain('data-farm-client="false"');
    expect(html).toContain("Settings fragment");
  });

  it("returns the head tags that the page and its layouts render on navigation", async () => {
    const Page = () => (
      <main>
        <title>Settings</title>
        <meta name="description" content="settings" />
      </main>
    );
    const render = async (RootLayout: React.ComponentType<{ children: React.ReactNode }>) => {
      const { html, head } = await createRenderer({}).renderNavigationFragmentWithHead({
        PageComponent: Page,
        pageProps: {},
        params: {},
        layouts: [{ pattern: "/", module: { default: RootLayout } }],
        // The browser keeps the root layout.
        layoutStartIndex: 1,
        pageShouldHydrate: false,
        layoutShouldHydrate: false,
      });
      expect(JSDOM.fragment(html).querySelector("#__farm_page__ main")).toBeTruthy();
      expect(html).not.toContain("Menu");
      return Array.from(
        new JSDOM(head).window.document.head.children,
        (tag) => tag.getAttribute("content") ?? tag.textContent,
      );
    };

    expect(
      await render(({ children }) => (
        <div>
          <meta name="author" content="Site" />
          <nav>Menu</nav>
          {children}
        </div>
      )),
    ).toEqual(["Site", "Settings", "settings"]);
    expect(
      await render(({ children }) => (
        <html>
          <head>
            <title>Site</title>
          </head>
          <body>
            <nav>Menu</nav>
            {children}
          </body>
        </html>
      )),
    ).toEqual(["Site", "Settings", "settings"]);
  });

  it("renders a changed layout inside the shared layout's provider on navigation", async () => {
    const Panel = React.createContext<string | null>(null);
    function Header() {
      const label = React.useContext(Panel);
      if (label === null) throw new Error("Missing panel provider");
      return <header>{label}</header>;
    }

    const HeaderIsland = createIsland(Header, "/header.tsx", "Header");
    const renderer = createRenderer(
      {},
      {
        serverComponents: { mode: "islands" },
        isolatedClientBoundaryModules: ["/header.tsx"],
      },
    );
    const html = await renderer.renderNavigationFragment({
      PageComponent: () => <main>Pricing</main>,
      pageProps: {},
      params: {},
      layouts: [
        {
          pattern: "/",
          module: {
            default: ({ children }: { children: React.ReactNode }) => (
              <Panel.Provider value="Open assistant">
                <aside>Shared controls</aside>
                {children}
              </Panel.Provider>
            ),
          },
        },
        {
          pattern: "/(home)",
          serverTree: true,
          module: {
            default: ({ children }: { children: React.ReactNode }) => (
              <section>
                <HeaderIsland />
                {children}
              </section>
            ),
          },
        },
      ],
      layoutStartIndex: 1,
      pageShouldHydrate: false,
      layoutShouldHydrate: true,
    });

    const fragment = JSDOM.fragment(html);
    expect(fragment.querySelector("header")?.textContent).toBe("Open assistant");
    expect(fragment.querySelector("#__farm_page__ main")?.textContent).toBe("Pricing");
    expect(fragment.querySelector('[data-farm-layout-pattern="/(home)"]')).toBeTruthy();
    expect(fragment.querySelector("aside")).toBeNull();
    const tree = fragment.querySelector('script[type="f/tree"][name="/(home)"]');
    expect(tree?.textContent).toContain("/header.tsx");
  });

  it("sends a shared dynamic layout's tree for the destination params", async () => {
    const renderer = createRenderer({}, { serverComponents: { mode: "islands" } });
    const html = await renderer.renderNavigationFragment({
      PageComponent: () => <main>Details</main>,
      pageProps: {},
      params: { id: "second" },
      layouts: [
        {
          pattern: "/[id]",
          serverTree: true,
          module: {
            default: ({
              params,
              children,
            }: {
              params: { id: string };
              children: React.ReactNode;
            }) => <section data-id={params.id}>{children}</section>,
          },
        },
      ],
      layoutStartIndex: 1,
      pageShouldHydrate: false,
      layoutShouldHydrate: true,
    });

    const fragment = JSDOM.fragment(html);
    expect(fragment.querySelector("section")?.dataset.id).toBe("second");
    expect(fragment.querySelector('script[type="f/tree"]')?.getAttribute("name")).toBe("/[id]");
  });

  it("keeps a large route inline instead of behind its loading.tsx fallback", async () => {
    // React outlines a completed boundary bigger than its 12.8 KB progressive chunk
    // size: the fallback, then the content in a hidden segment revealed by $RC.
    const rows = Array.from({ length: 400 }, (_, index) => index);
    const renderer = createRenderer({});
    const html = await renderer.renderNavigationFragment({
      PageComponent: function LargePage() {
        return React.createElement(
          "ul",
          null,
          rows.map((row) =>
            React.createElement("li", { key: row }, `Large navigation row ${row} with padding`),
          ),
        );
      },
      LoadingComponent: function RouteLoading() {
        return React.createElement("p", null, "Route loading fallback");
      },
      pageProps: {},
      params: {},
      layouts: [],
      pageShouldHydrate: true,
      layoutShouldHydrate: false,
      islandStrategy: null,
    });

    expect(html.length).toBeGreaterThan(12_800);
    expectInlineNavigationFragment(html, "Large navigation row 399 with padding");
  });

  it("waits for a route that suspends briefly instead of serializing its fallback", async () => {
    const renderer = createRenderer({});
    const html = await renderer.renderNavigationFragment({
      PageComponent: async function BrieflyAsyncPage() {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return React.createElement("main", null, "Briefly async page ready");
      },
      LoadingComponent: function RouteLoading() {
        return React.createElement("p", null, "Route loading fallback");
      },
      pageProps: {},
      params: {},
      layouts: [],
      pageShouldHydrate: false,
      layoutShouldHydrate: false,
      islandStrategy: null,
    });

    expectInlineNavigationFragment(html, "Briefly async page ready");
  });

  it("still returns a fragment when content under loading.tsx fails after the shell", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const renderer = createRenderer({});
    const html = await renderer.renderNavigationFragment({
      PageComponent: async function FailingPage() {
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new Error("late route failure");
      },
      LoadingComponent: function RouteLoading() {
        return React.createElement("p", null, "Route loading fallback");
      },
      pageProps: {},
      params: {},
      layouts: [],
      pageShouldHydrate: true,
      layoutShouldHydrate: false,
      islandStrategy: null,
    });

    // A late failure does not reject the fragment: React marks the boundary for
    // client rendering inline rather than through a deferred $RX script.
    expect(html).toContain("<!--$!-->");
    expect(html).not.toContain("$RX(");
    expect(html).toContain("Route loading fallback");
  });

  it("applies the app base path while rendering navigation fragments", async () => {
    const renderer = createRenderer({}, { basePath: "/console" });
    const html = await renderer.renderNavigationFragment({
      PageComponent: function SettingsPage() {
        return React.createElement(Link, { href: "/settings" }, "Settings");
      },
      pageProps: {},
      params: {},
      layouts: [],
      pageShouldHydrate: false,
      layoutShouldHydrate: false,
      islandStrategy: null,
    });

    expect(html).toContain('href="/console/settings"');
  });
});

describe("custom not-found rendering", () => {
  it("applies the app base path to the default home recovery action", async () => {
    const response = createMockResponse();
    const renderer = new ServerRenderer(
      { ...createConfig(), basePath: "/console" } as Required<FarmConfig>,
      {
        toRoutePathname: (pathname: string) => pathname,
        matchMetadataRoute: () => null,
        matchMetadataImage: () => null,
        matchRoute: () => ({ route: null, params: {}, layouts: [], slots: [] }),
        generateClientManifest: () => ({ routes: [], layouts: [] }),
        getStatusPagePlan: () => undefined,
      } as any,
    );

    try {
      await renderer.renderPage(createMockRequest("/console/missing"), response);

      expect(response.statusCode).toBe(404);
      expect(response.body).toContain('href="/console"');
    } finally {
      setFarmBasePath("/");
    }
  });

  it("renders a custom not-found page inside integration providers", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "farm-not-found-provider-"));
    temporaryDirectories.push(directory);
    const appDirectory = path.join(directory, "src", "app");
    const notFoundPath = path.join(appDirectory, "not-found.tsx");
    const rootLayoutPath = path.join(appDirectory, "layout.tsx");
    await mkdir(appDirectory, { recursive: true });
    await Promise.all([writeFile(notFoundPath, ""), writeFile(rootLayoutPath, "")]);

    const acme = defineIntegration({
      category: "custom",
      type: "acme",
      instance: {},
      providers: [
        {
          name: "acme",
          type: "client",
          component: function AcmeProvider({ children }) {
            return React.createElement("div", { "data-acme-provider": "" }, children);
          },
        },
      ],
    });
    const response = createMockResponse();
    const routeManager = {
      toRoutePathname: (pathname: string) => pathname,
      matchMetadataRoute: () => null,
      matchMetadataImage: () => null,
      matchRoute: () => ({ route: null, params: {}, layouts: [], slots: [] }),
      generateClientManifest: () => ({ routes: [], layouts: [], slots: [] }),
      getStatusPagePlan: () => undefined,
      async loadRouteModule(modulePath: string) {
        expect(modulePath).toBe(notFoundPath);
        return {
          default: function CustomNotFound() {
            return React.createElement("main", null, "Custom not found");
          },
        };
      },
      async loadLayoutModule(modulePath: string) {
        expect(modulePath).toBe(rootLayoutPath);
        return {
          default: function RootLayout({ children }: { children: React.ReactNode }) {
            return React.createElement("html", null, React.createElement("body", null, children));
          },
        };
      },
    };
    const renderer = new ServerRenderer(
      {
        ...createConfig(),
        root: directory,
        integrations: { acme },
      } as Required<FarmConfig>,
      routeManager as any,
    );

    await renderer.renderPage(createMockRequest("/missing"), response);

    expect(response.statusCode).toBe(404);
    expect(response.body).toContain("data-acme-provider");
    expect(response.body).toContain("Custom not found");
  });

  it("surfaces a root layout import failure through the error response", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "farm-not-found-layout-"));
    temporaryDirectories.push(directory);
    const appDirectory = path.join(directory, "src", "app");
    const notFoundPath = path.join(appDirectory, "not-found.tsx");
    const rootLayoutPath = path.join(appDirectory, "layout.tsx");
    await mkdir(appDirectory, { recursive: true });
    await Promise.all([writeFile(notFoundPath, ""), writeFile(rootLayoutPath, "")]);

    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    const response = createMockResponse();
    const routeManager = {
      toRoutePathname: (pathname: string) => pathname,
      matchMetadataRoute: () => null,
      matchMetadataImage: () => null,
      matchRoute: () => ({ route: null, params: {}, layouts: [], slots: [] }),
      generateClientManifest: () => ({ routes: [], layouts: [], slots: [] }),
      getStatusPagePlan: () => undefined,
      async loadRouteModule(modulePath: string) {
        expect(modulePath).toBe(notFoundPath);
        return {
          default: function CustomNotFound() {
            return React.createElement("main", null, "Custom not found");
          },
        };
      },
      async loadLayoutModule(modulePath: string) {
        expect(modulePath).toBe(rootLayoutPath);
        throw new Error("root layout import failed");
      },
    };
    const renderer = new ServerRenderer(
      { ...createConfig(), root: directory } as Required<FarmConfig>,
      routeManager as any,
    );

    await renderer.renderPage(createMockRequest("/missing"), response);

    expect(response.statusCode).toBe(500);
    expect(response.body).toContain("Internal Server Error");
    expect(response.body).not.toContain("Custom not found");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("root layout import failed"));

    const document = new JSDOM(response.body).window.document;
    expect(document.title).toBe("500 - Internal Server Error");
    expect(document.body.firstElementChild?.id).toBe("root");
    expect(document.body.textContent?.trimStart()).not.toMatch(/^500 - Internal Server Error/);
  });
});

function DeferredReviews({ reviews }: { reviews: Promise<string[]> }) {
  const resolvedReviews = (React as any).use(reviews) as string[];
  return React.createElement(
    "ul",
    null,
    resolvedReviews.map((review) => React.createElement("li", { key: review }, review)),
  );
}

function createRenderer(
  modules: Record<string, any>,
  options: {
    opengraphImage?: boolean;
    staticImage?: { modulePath: string; staticInfo: any };
    applicationMetadata?: {
      kind: "sitemap" | "robots" | "manifest" | "llms" | "llms-full";
      /** Route segment that owns the file; `/dashboard` unless set. */
      pattern?: string;
      modulePath: string;
      outputName:
        | "sitemap.xml"
        | "robots.txt"
        | "manifest.webmanifest"
        | "llms.txt"
        | "llms-full.txt";
    };
    /** Page and layout route patterns mapped to module paths, for llms.txt. */
    routes?: Record<string, string>;
    layouts?: Record<string, string>;
    agent?: FarmConfig["agent"];
    clientMetadata?: {
      isClientComponent: boolean;
      shouldHydrate: boolean;
      suppressedAsyncHydration?: true;
    };
    layoutMetadata?: { shouldHydrate: boolean; islandStrategy?: string };
    dashboardLayoutMetadata?: {
      shouldHydrate: boolean;
      islandStrategy?: string;
    };
    onGenerateClientManifest?: () => void;
    /** Client modules the route plan compiled into islands. */
    isolatedClientBoundaryModules?: string[];
    integrations?: FarmConfig["integrations"];
    basePath?: string;
    root?: string;
    security?: FarmConfig["security"];
    serverComponents?: NonNullable<FarmConfig["experimental"]>["serverComponents"];
  } = {},
) {
  const metadataImageEntry = {
    pattern: "/dashboard",
    modulePath: options.staticImage?.modulePath || ogImageModulePath,
    kind: "opengraph",
    fileName: "opengraph-image",
    sourceType: options.staticImage ? "static" : "module",
    staticInfo: options.staticImage?.staticInfo,
    route: {
      segments: [
        {
          segment: "dashboard",
          isDynamic: false,
          isCatchAll: false,
          isOptional: false,
        },
      ],
    },
  };
  const applicationMetadataPattern = options.applicationMetadata?.pattern ?? "/dashboard";
  const applicationMetadataEntry = options.applicationMetadata
    ? {
        pattern: applicationMetadataPattern,
        modulePath: options.applicationMetadata.modulePath,
        kind: options.applicationMetadata.kind,
        fileName: options.applicationMetadata.kind,
        outputName: options.applicationMetadata.outputName,
        route: {
          segments: [
            {
              segment: "dashboard",
              isDynamic: false,
              isCatchAll: false,
              isOptional: false,
            },
          ],
        },
      }
    : null;
  const toRouteEntries = (entries: Record<string, string> = {}) =>
    new Map(
      Object.entries(entries).map(([pattern, modulePath]) => [pattern, { pattern, modulePath }]),
    );
  const routeManager = {
    getRoutes: () => toRouteEntries(options.routes),
    getLayouts: () => toRouteEntries(options.layouts),
    getRouteLayouts: (pattern: string) =>
      [...toRouteEntries(options.layouts).values()].filter(
        (layout) =>
          layout.pattern === "/" ||
          pattern === layout.pattern ||
          pattern.startsWith(`${layout.pattern}/`),
      ),
    getIsolatedClientBoundaryModules: () => new Set(options.isolatedClientBoundaryModules ?? []),
    toRoutePathname: (pathname: string) => pathname,
    matchMetadataRoute(pathname: string) {
      const segmentPath = applicationMetadataPattern === "/" ? "" : applicationMetadataPattern;
      if (
        !applicationMetadataEntry ||
        pathname !== `${segmentPath}/${applicationMetadataEntry.outputName}`
      ) {
        return null;
      }
      return {
        metadata: applicationMetadataEntry,
        params: {},
        routePath: applicationMetadataPattern,
      };
    },
    matchMetadataImage(pathname: string) {
      if (!options.opengraphImage || pathname !== "/dashboard/opengraph-image") {
        return null;
      }

      return {
        image: metadataImageEntry,
        params: {},
        pagePath: "/dashboard",
      };
    },
    matchRoute() {
      const layouts = [
        ...(options.layoutMetadata ? [{ pattern: "/", modulePath: layoutModulePath }] : []),
        ...(options.dashboardLayoutMetadata
          ? [{ pattern: "/dashboard", modulePath: dashboardLayoutModulePath }]
          : []),
      ];
      return {
        route: {
          pattern: "/dashboard",
          modulePath: routeModulePath,
        },
        params: {},
        layouts,
      };
    },
    getMatchingLoading() {
      return modules[loadingModulePath]
        ? {
            pattern: "/dashboard",
            modulePath: loadingModulePath,
          }
        : null;
    },
    getMatchingErrors() {
      return modules[errorModulePath]
        ? [{ pattern: "/dashboard", modulePath: errorModulePath }]
        : [];
    },
    getClientErrorPages: () => [],
    getMatchingMetadataImage(_pathname: string, kind: string) {
      if (!options.opengraphImage || kind !== "opengraph") {
        return null;
      }

      return {
        image: metadataImageEntry,
        params: {},
      };
    },
    getMatchingMetadataRoute(_pathname: string, kind: string) {
      if (!applicationMetadataEntry || applicationMetadataEntry.kind !== kind) return null;
      return {
        metadata: applicationMetadataEntry,
        params: {},
        routePath: "/dashboard",
      };
    },
    resolveMetadataRoutePath() {
      return applicationMetadataEntry ? `/dashboard/${applicationMetadataEntry.outputName}` : "";
    },
    resolveMetadataImagePath() {
      return options.staticImage
        ? `/dashboard/opengraph-image?v=${options.staticImage.staticInfo.hash}`
        : "/dashboard/opengraph-image";
    },
    async loadRouteModule(modulePath: string) {
      const mod = modules[modulePath];
      if (!mod) throw new Error(`Unknown module ${modulePath}`);
      return mod;
    },
    async loadLayoutModule(modulePath: string) {
      const mod = modules[modulePath];
      if (!mod) throw new Error(`Unknown layout ${modulePath}`);
      return mod;
    },
    getStatusPagePlan: () => undefined,
    generateClientManifest() {
      options.onGenerateClientManifest?.();
      const layouts = [
        ...(options.layoutMetadata
          ? [
              {
                pattern: "/",
                modulePath: layoutModulePath,
                isClientComponent: false,
                ...options.layoutMetadata,
              },
            ]
          : []),
        ...(options.dashboardLayoutMetadata
          ? [
              {
                pattern: "/dashboard",
                modulePath: dashboardLayoutModulePath,
                isClientComponent: false,
                ...options.dashboardLayoutMetadata,
              },
            ]
          : []),
      ];
      return {
        routes: [
          {
            pattern: "/dashboard",
            modulePath: "/src/app/dashboard/page.tsx",
            shouldHydrate: options.clientMetadata?.shouldHydrate ?? false,
            isClientComponent: options.clientMetadata?.isClientComponent ?? false,
            suppressedAsyncHydration: options.clientMetadata?.suppressedAsyncHydration,
            segments: [{ segment: "dashboard", isDynamic: false }],
          },
        ],
        layouts,
      };
    },
  };

  return new ServerRenderer(
    {
      ...createConfig(options.root),
      ...(options.serverComponents && {
        experimental: { serverComponents: options.serverComponents },
      }),
      integrations: options.integrations ?? {},
      basePath: options.basePath ?? "/",
      security: options.security,
      ...(options.agent ? { agent: options.agent } : {}),
    },
    routeManager as any,
  );
}

function createConfig(root = "/test"): Required<FarmConfig> {
  return {
    root,
    srcDir: "src",
    outDir: "dist",
    basePath: "/",
    preset: "node-server",
    deploy: {},
    storage: {},
    integrations: {},
    renderer: REACT_RENDERER,
    migrations: { commands: [] },
    workflows: {
      enabled: false,
      workflows: [],
      tasks: {},
      scheduledTasks: {},
      route: "/api/workflows",
    } as any,
    env: { server: {}, public: {} },
    middleware: {},
    routeRules: {},
    docs: { enabled: false } as any,
    md: {} as any,
    mdx: { markdownRoutes: true, className: "farm-markdown" } as any,
    observability: false,
    suppressLintOnLink: false,
    deploymentId: "release-2",
    generateBuildId: () => "release-2",
    experimental: {
      serverComponents: false,
      serverActions: false,
    },
    vite: {},
  } as Required<FarmConfig>;
}

/**
 * A throwaway self-signed certificate for `hostname`, built at test time so no
 * key material lives in the repository: a minimal X.509 v3 certificate in DER,
 * with a subjectAltName, signed by a fresh P-256 key.
 */
function createSelfSignedCertificate(hostname: string): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const der = (tag: number, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    const length =
      body.length < 0x80
        ? [body.length]
        : body.length < 0x100
          ? [0x81, body.length]
          : [0x82, body.length >> 8, body.length & 0xff];
    return Buffer.concat([Buffer.from([tag, ...length]), body]);
  };
  const oid = (hex: string) => der(0x06, Buffer.from(hex, "hex"));
  const utcTime = (date: Date) =>
    der(0x17, Buffer.from(`${date.toISOString().replace(/\D/g, "").slice(2, 14)}Z`));
  const name = der(0x30, der(0x31, der(0x30, oid("550403"), der(0x0c, Buffer.from(hostname)))));
  const ecdsaWithSha256 = der(0x30, oid("2a8648ce3d040302"));
  const now = Date.now();
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1])),
    ecdsaWithSha256,
    name,
    der(0x30, utcTime(new Date(now - 86_400_000)), utcTime(new Date(now + 86_400_000))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(
      0xa3,
      der(0x30, der(0x30, oid("551d11"), der(0x04, der(0x30, der(0x82, Buffer.from(hostname)))))),
    ),
  );
  const certificate = der(
    0x30,
    tbs,
    ecdsaWithSha256,
    der(0x03, Buffer.from([0]), sign("sha256", tbs, privateKey)),
  );
  const lines = certificate.toString("base64").match(/.{1,64}/g) ?? [];
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
  };
}

function createMockRequest(url: string): FarmRequest {
  return {
    url,
    method: "GET",
    headers: {
      host: "farm.test",
    },
  } as FarmRequest;
}

function createMockResponse(): MockResponse {
  const response = {
    statusCode: 200,
    body: "",
    headers: new Map<string, string | number | readonly string[]>(),
    headersSent: false,
    writableEnded: false,
    setHeader(key: string, value: string | number | readonly string[]) {
      this.headers.set(key.toLowerCase(), value);
      return this;
    },
    getHeader(key: string) {
      return this.headers.get(key.toLowerCase());
    },
    write(
      chunk: unknown,
      _encoding?: BufferEncoding | ((error?: Error | null) => void),
      cb?: (error?: Error | null) => void,
    ) {
      this.headersSent = true;
      this.body += ArrayBuffer.isView(chunk)
        ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("utf8")
        : String(chunk ?? "");
      const callback = typeof _encoding === "function" ? _encoding : cb;
      callback?.();
      return true;
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) {
        this.write(chunk);
      }
      this.writableEnded = true;
      return this;
    },
    flush() {},
    json(data: any) {
      this.setHeader("Content-Type", "application/json");
      this.end(JSON.stringify(data));
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    redirect(url: string, status = 302) {
      this.statusCode = status;
      this.setHeader("Location", url);
      this.end();
    },
  };

  return response as unknown as MockResponse;
}

type BinaryMockResponse = MockResponse & {
  chunks: Buffer[];
};

function createBinaryResponse(): BinaryMockResponse {
  const response = {
    statusCode: 200,
    chunks: [] as Buffer[],
    headers: new Map<string, string | number | readonly string[]>(),
    headersSent: false,
    writableEnded: false,
    setHeader(key: string, value: string | number | readonly string[]) {
      this.headers.set(key.toLowerCase(), value);
      return this;
    },
    getHeader(key: string) {
      return this.headers.get(key.toLowerCase());
    },
    write(chunk: unknown) {
      this.headersSent = true;
      this.chunks.push(Buffer.from(chunk as Uint8Array));
      return true;
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) {
        this.write(chunk);
      }
      this.writableEnded = true;
      return this;
    },
    flush() {},
  };

  return response as unknown as BinaryMockResponse;
}

function expectInlineNavigationFragment(html: string, content: string) {
  // A fragment is inserted into a page already on screen, so React's streamed
  // fallback and its deferred reveal script would both reach the screen.
  expect(html).not.toContain("<!--$?-->");
  expect(html).not.toContain("$RC(");
  expect(html).not.toContain("Route loading fallback");
  const page = new JSDOM(`<div id="root">${html}</div>`).window.document.getElementById(
    "__farm_page__",
  );
  expect(page?.textContent).toContain(content);
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function waitFor(assertion: () => boolean, timeoutMs = 1000) {
  const start = Date.now();
  while (!assertion()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for assertion");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
