import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import viteRsc from "@vitejs/plugin-rsc";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import farmRsc from "./index.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * The development half of the contracts core-external-config.test.ts checks in a production build: a
 * Vite dev server running the RSC entry under basePath "/console" with trailingSlash.
 */
describe("RSC development server: trailingSlash and agent files", () => {
  let fixtureRoot: string;
  let server: ViteDevServer;
  let origin: string;
  const writeRoute = (file: string, source: string) => {
    const target = path.join(fixtureRoot, "src", file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, source);
  };

  beforeAll(async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), "farm-rsc-dev-agent-files-"));
    writeFileSync(
      path.join(fixtureRoot, "package.json"),
      JSON.stringify({ name: "rsc-dev-agent-files", private: true, type: "module" }),
    );
    writeRoute(
      "layout.tsx",
      `export const metadata = { title: "Dev Shop" };
export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
    );
    writeRoute("page.tsx", `export default function Page() { return <main>Dev home</main>; }`);
    writeRoute(
      "about/page.tsx",
      `export const metadata = { title: "About" };
export default function Page() { return <main>Dev about</main>; }`,
    );
    // Nested under app/<basePath>/, as RSC apps had to write pages before.
    writeRoute(
      "console/legacy/page.tsx",
      `export default function Page() { return <main>Dev legacy</main>; }`,
    );
    writeRoute(
      "links/page.tsx",
      `import { Link } from "@farm.js/core/client";
export default function Page() { return <Link href="/about">About link</Link>; }`,
    );
    for (const packageName of [
      "@farm.js/core",
      "@vitejs/plugin-rsc",
      "better-call",
      "react",
      "react-dom",
      "react-server-dom-webpack",
      "rsc-html-stream",
      "vite",
    ]) {
      const source = [
        path.join(packageRoot, "node_modules", packageName),
        path.resolve(packageRoot, "../../examples/rsc-demo/node_modules", packageName),
      ].find((candidate) => existsSync(candidate));
      if (!source) throw new Error(`Missing fixture dependency: ${packageName}`);
      const target = path.join(fixtureRoot, "node_modules", packageName);
      mkdirSync(path.dirname(target), { recursive: true });
      symlinkSync(realpathSync(source), target, process.platform === "win32" ? "junction" : "dir");
    }

    server = await createServer({
      root: fixtureRoot,
      configFile: false,
      logLevel: "silent",
      srcDir: "src",
      basePath: "/console",
      trailingSlash: true,
      agent: { crawlers: { training: "block" } },
      experimental: { serverComponents: true },
      server: { host: "127.0.0.1", port: 0, strictPort: false },
      plugins: [
        ...farmRsc({ routesDir: "" }).filter(
          (plugin) => plugin.name !== "@farm.js/plugin/rsc:nitro-build",
        ),
        ...viteRsc({
          serverHandler: false,
          entries: {
            rsc: "./.farm/rsc-entries/entry.rsc.tsx",
            ssr: "./.farm/rsc-entries/entry.ssr.tsx",
            client: "./.farm/rsc-entries/entry.browser.tsx",
          },
        }),
      ],
    } as never);
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address !== "object") throw new Error("Dev server did not listen");
    origin = `http://127.0.0.1:${address.port}`;
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
  });

  it("redirects to the trailing-slash URL and renders links with it", async () => {
    for (const [pathname, location] of [
      ["/console/about?tab=1", "/console/about/?tab=1"],
      ["/console", "/console/"],
      ["/console/about.rsc", "/console/about/index.rsc"],
    ]) {
      const response = await fetch(origin + pathname, { redirect: "manual" });
      expect(response.status, pathname).toBe(308);
      expect(response.headers.get("location"), pathname).toBe(location);
    }
    const about = await fetch(origin + "/console/about/");
    expect(about.status).toBe(200);
    const html = await about.text();
    expect(html).toContain("Dev about");
    // The head advertises the page's Markdown mirror, as the Link header does.
    expect(html).toContain('<link rel="alternate" href="/console/about.md" type="text/markdown">');
    const payload = await fetch(origin + "/console/about/index.rsc");
    expect(payload.headers.get("content-type")).toContain("text/x-component");
    expect(await (await fetch(origin + "/console/links/")).text()).toContain(
      'href="/console/about/"',
    );
    // A Markdown mirror reads its page at the canonical URL.
    const markdown = await fetch(origin + "/console/about.md");
    expect(markdown.status).toBe(200);
    expect(await markdown.text()).toContain("Dev about");
  }, 60_000);

  it("describes the site in each page's head, as other Farm.js apps do", async () => {
    const siteScripts = async (pathname: string) =>
      [
        ...(await (await fetch(origin + pathname)).text()).matchAll(
          /<script type="application\/ld\+json">([^<]+)<\/script>/g,
        ),
      ].map((match) => JSON.parse(match[1]));
    expect(await siteScripts("/console/")).toEqual([
      { "@context": "https://schema.org", "@type": "WebSite", name: "Dev Shop" },
    ]);
    expect(await siteScripts("/console/about/")).toHaveLength(1);
  }, 60_000);

  it("serves llms.txt and sitemap.xml below the basePath with public URLs", async () => {
    const llms = await fetch(origin + "/console/llms.txt");
    expect(llms.status).toBe(200);
    const list = await llms.text();
    for (const url of ["/console/index.md", "/console/about.md", "/console/legacy.md"]) {
      expect(list, url).toContain(`(${origin}${url})`);
    }
    const sitemap = await fetch(origin + "/console/sitemap.xml");
    expect(sitemap.status).toBe(200);
    const xml = await sitemap.text();
    // Each page at the URL it answers at, so none of them meets the trailing-slash 308.
    for (const url of ["/console/", "/console/about/", "/console/legacy/"]) {
      expect(xml, url).toContain(`<loc>${origin}${url}</loc>`);
      expect((await fetch(origin + url, { redirect: "manual" })).status, url).toBe(200);
    }
    expect(xml).toContain("<lastmod>");
  }, 60_000);

  it("serves the robots.txt agent.crawlers generates below the basePath, as core does", async () => {
    for (const pathname of ["/console/robots.txt", "/robots.txt"]) {
      const robots = await fetch(origin + pathname);
      expect(robots.status, pathname).toBe(200);
      expect(robots.headers.get("content-type"), pathname).toBe("text/plain; charset=utf-8");
      const body = await robots.text();
      expect(body, pathname).toMatch(/User-agent: GPTBot\n[\s\S]*Disallow: \//);
      expect(body, pathname).toContain("User-agent: *\nAllow: /");
    }
  }, 60_000);

  // Runs last: the route files it adds replace the generated files the tests above read.
  it("serves sitemap.ts, robots.ts and llms.ts route files added while it runs", async () => {
    writeRoute(
      "sitemap.ts",
      `export default function sitemap({ path }) { return [{ url: "https://shop.example/custom" + path }]; }`,
    );
    writeRoute(
      "docs/[section]/sitemap.ts",
      `export default ({ params, path }) => [{ url: "https://shop.example" + path + "#" + params.section }];`,
    );
    writeRoute(
      "robots.ts",
      `export default () => ({ rules: { userAgent: "*", disallow: "/private" } });`,
    );
    writeRoute(
      "llms.ts",
      `export default ({ pages, defaults }) => ({ ...defaults, title: "Dev index", details: pages.map((page) => page.url).join(" ") });`,
    );
    // The dev server watches the route files, as core's does; a new one replaces the generated file.
    await vi.waitFor(
      async () => {
        const sitemap = await fetch(origin + "/console/sitemap.xml");
        expect(await sitemap.text()).toContain("<loc>https://shop.example/custom/</loc>");
      },
      { timeout: 20_000, interval: 250 },
    );
    expect(await (await fetch(origin + "/console/docs/guides/sitemap.xml")).text()).toContain(
      "<loc>https://shop.example/docs/guides#guides</loc>",
    );
    expect((await fetch(origin + "/console/sitemap.xml", { method: "POST" })).status).toBe(405);
    await vi.waitFor(
      async () => {
        expect(await (await fetch(origin + "/console/robots.txt")).text()).toBe(
          "User-agent: *\nDisallow: /private\n",
        );
        const llms = await (await fetch(origin + "/console/llms.txt")).text();
        expect(llms).toMatch(/^# Dev index\n/);
        // The pages the generated llms.txt lists, each at its public URL.
        expect(llms).toContain(`${origin}/console/about.md`);
      },
      { timeout: 20_000, interval: 250 },
    );
  }, 60_000);
});
