// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import type { ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import { startProductionServer, type ProductionServer } from "./production-server";

// The same requests against a dev server and a node-server production build of one app: public
// HTML and directory indexes, `//`-prefixed and empty-segment paths, malformed percent-encoding,
// file paths with a trailing slash or a non-GET method, dotted paths with no route, static pages
// in folders whose names a URL escapes, and middleware that sets a header value HTTP cannot carry.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const publicScript = "window.widgetLoaded = true;";

async function writeModule(root: string, relativePath: string, source: string): Promise<void> {
  const filePath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, source);
}

async function createFixture(): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-dev-production-path-parity-"));
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const pkg of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", pkg)),
      path.join(root, "node_modules", pkg),
      "junction",
    );
  }
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  await writeModule(
    root,
    "src/app/layout.tsx",
    `export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
  );
  for (const [route, marker] of [
    ["", "home-page"],
    ["about/", "about-page"],
    ["admin/", "admin-page"],
    ["console/about/", "console-about-page"],
    ["blog/[slug]/", "blog-page"],
    ["café/", "cafe-page"],
    ["café/menü/", "cafe-menu-page"],
    ["日本/", "nihon-page"],
    ["a b/", "space-page"],
  ]) {
    await writeModule(
      root,
      `src/app/${route}page.tsx`,
      `export default function Page() { return <main>${marker}</main>; }`,
    );
  }
  await writeModule(
    root,
    "src/app/café/layout.tsx",
    `export default function CafeLayout({ children }) { return <section>cafe-layout{children}</section>; }`,
  );
  await writeModule(
    root,
    "src/app/not-found.tsx",
    `export default function NotFound() { return <main>custom-not-found</main>; }`,
  );
  await writeModule(
    root,
    "src/app/api/items/[id]/route.ts",
    `export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return Response.json({ id: (await context.params).id });
}`,
  );
  await writeModule(
    root,
    "src/app/middleware.ts",
    `export function middleware(request: Request, context: { headers: Headers }) {
  const url = new URL(request.url);
  context.headers.set("x-mw-path", url.pathname);
  const label = url.searchParams.get("label");
  if (label) context.headers.set("x-mw-label", label);
}`,
  );
  await writeModule(root, "public/hello.txt", "hello-from-public");
  await writeModule(root, "public/widget.js", publicScript);
  await fs.writeFile(path.join(root, "public/widget.js.gz"), gzipSync(publicScript));
  await writeModule(root, "public/landing.html", "<!doctype html><p>public-landing</p>");
  await writeModule(root, "public/sub/index.html", "<!doctype html><p>public-sub-index</p>");
  await writeModule(root, "public/@author/index.html", "<p>public-author-index</p>");
  return root;
}

async function request(origin: string, pathname: string, init: RequestInit = {}) {
  const response = await fetch(`${origin}${pathname}`, { redirect: "manual", ...init });
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    middlewarePath: response.headers.get("x-mw-path"),
    body: await response.text(),
  };
}

async function expectPublicFile(origin: string, pathname: string, content: string, method = "GET") {
  const response = await request(origin, pathname, { method });
  expect(response.status, `${method} ${pathname}`).toBe(200);
  // Served before middleware, as Nitro's static handler does.
  expect(response.middlewarePath, `${method} ${pathname}`).toBeNull();
  expect(response.body, `${method} ${pathname}`).toBe(method === "HEAD" ? "" : content);
}

async function expectNotFoundPage(origin: string, pathname: string, method = "GET") {
  const response = await request(origin, pathname, { method });
  expect(response.status, `${method} ${pathname}`).toBe(404);
  expect(response.contentType, `${method} ${pathname}`).toMatch(/^text\/html/);
  expect(response.middlewarePath, `${method} ${pathname}`).toBe(pathname);
  expect(response.body, `${method} ${pathname}`).toContain("custom-not-found");
}

const MALFORMED_REQUEST_BODY = { error: true, status: 400, message: "Bad Request" };

/** Each case runs unchanged against the dev server and the production server. */
const cases: Record<string, (origin: string) => Promise<void>> = {
  "serves public HTML files and public directory indexes": async (origin) => {
    await expectPublicFile(origin, "/landing.html", "<!doctype html><p>public-landing</p>");
    for (const pathname of ["/sub/", "/sub", "/sub/index.html"]) {
      await expectPublicFile(origin, pathname, "<!doctype html><p>public-sub-index</p>");
    }
    await expectPublicFile(origin, "/sub", "", "HEAD");
    for (const pathname of ["/@author", "/@author/", "/@author?ref=home"]) {
      await expectPublicFile(origin, pathname, "<p>public-author-index</p>");
      await expectPublicFile(origin, pathname, "", "HEAD");
    }
    const page = await request(origin, "/about");
    expect(page.status).toBe(200);
    expect(page.middlewarePath).toBe("/about");
    expect(page.body).toContain("about-page");
  },

  "routes a leading double slash as a path, never as a host": async (origin) => {
    for (const pathname of ["//about/", "//admin/", "//about", "/console//about", "//"]) {
      await expectNotFoundPage(origin, pathname);
    }
    // Dynamic routes match segment by segment in both, skipping the empty segment.
    const dynamic = await request(origin, "//blog/first");
    expect(dynamic.status).toBe(200);
    expect(dynamic.middlewarePath).toBe("//blog/first");
    expect(dynamic.body).toContain("blog-page");
  },

  "rejects malformed percent-encoding with a 400 before middleware": async (origin) => {
    for (const pathname of ["/api/items/%ZZ", "/api/items/%E0%A4", "/blog/%ZZ/", "/blog/%ZZ"]) {
      const response = await request(origin, pathname);
      expect(response.status, pathname).toBe(400);
      expect(response.contentType, pathname).toMatch(/^application\/json/);
      expect(response.middlewarePath, pathname).toBeNull();
      expect(JSON.parse(response.body), pathname).toEqual(MALFORMED_REQUEST_BODY);
    }
    // Well-formed escapes still reach the route, decoded.
    const encoded = await request(origin, "/api/items/caf%C3%A9");
    expect(encoded.status).toBe(200);
    expect(JSON.parse(encoded.body)).toEqual({ id: "café" });
  },

  "renders static pages in folders whose names a URL escapes": async (origin) => {
    for (const [pathname, marker] of [
      ["/caf%C3%A9", "cafe-page"],
      ["/caf%c3%a9", "cafe-page"],
      ["/caf%C3%A9/men%C3%BC", "cafe-menu-page"],
      ["/%E6%97%A5%E6%9C%AC", "nihon-page"],
      ["/a%20b", "space-page"],
      ["/%61bout", "about-page"],
    ]) {
      const response = await request(origin, pathname);
      expect(response.status, pathname).toBe(200);
      expect(response.middlewarePath, pathname).toBe(pathname);
      expect(response.body, pathname).toContain(marker);
      expect(response.body.includes("cafe-layout"), pathname).toBe(pathname.startsWith("/caf"));
    }
    // An escaped slash stays inside its segment, so it names no static page.
    await expectNotFoundPage(origin, "/caf%C3%A9%2Fmen%C3%BC");
  },
  "fails a page whose middleware sets a header value HTTP cannot carry": async (origin) => {
    // A header value holds bytes: a character above U+00FF has no byte to send.
    const invalid = await request(origin, "/about?label=%E6%97%A5%E6%9C%AC");
    expect(invalid.status).toBe(500);
    expect(invalid.body).not.toContain("about-page");
    // Latin-1 characters are bytes, so the page renders with the header.
    const latin1 = await fetch(`${origin}/about?label=caf%C3%A9`);
    expect(latin1.status).toBe(200);
    expect(await latin1.text()).toContain("about-page");
    expect(latin1.headers.has("x-mw-label")).toBe(true);
  },

  "serves a public file with a trailing slash, and only to GET and HEAD": async (origin) => {
    await expectPublicFile(origin, "/hello.txt", "hello-from-public");
    await expectPublicFile(origin, "/hello.txt/", "hello-from-public");
    await expectNotFoundPage(origin, "/hello.txt", "POST");
  },

  "negotiates precompressed public scripts for browser script requests": async (origin) => {
    for (const [pathname, accept, encoding] of [
      ["/widget.js", "gzip;q=1, br;q=0.2", "gzip"],
      ["/%77idget.js", "gzip", "gzip"],
      ["/widget.js", "identity", null],
      ["/widget.js", "identity;q=1, gzip;q=0.2", null],
    ] as const) {
      const response = await fetch(`${origin}${pathname}`, {
        headers: { "sec-fetch-dest": "script", "accept-encoding": accept },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("javascript");
      expect(response.headers.get("content-encoding"), accept).toBe(encoding);
      expect(response.headers.get("vary"), accept).toContain("Accept-Encoding");
      expect(await response.text()).toBe(publicScript);
    }
  },

  "serves byte ranges from the original public script": async (origin) => {
    const response = await fetch(`${origin}/widget.js`, {
      headers: { "sec-fetch-dest": "script", "accept-encoding": "gzip", range: "bytes=0-5" },
    });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("vary")).toContain("Accept-Encoding");
    expect(await response.text()).toBe(publicScript.slice(0, 6));
  },

  "runs middleware and renders the not-found page for dotted paths with no route": async (
    origin,
  ) => {
    await expectNotFoundPage(origin, "/nope.txt");
    await expectNotFoundPage(origin, "/files/report.pdf");
    await expectNotFoundPage(origin, "/missing");
  },
};

describe("development", () => {
  let root: string;
  let server: ViteDevServer | undefined;
  let origin = "";

  beforeAll(async () => {
    root = await createFixture();
    server = await createServer({ root, images: { provider: "none" } });
    await server.listen(await getAvailablePort());
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    origin = `http://localhost:${address.port}`;
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  for (const [name, check] of Object.entries(cases)) {
    it(name, () => check(origin), 30_000);
  }

  it("leaves a public script's ?raw request to Vite", async () => {
    const response = await fetch(`${origin}/widget.js?raw`, {
      headers: { "sec-fetch-dest": "script", "accept-encoding": "gzip" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.text()).toBe(publicScript);
  });
});

// After the dev suite: the build sets NODE_ENV=production for this process.
describe("production (node-server)", () => {
  let root: string;
  let origin = "";
  let server: ProductionServer | undefined;

  beforeAll(async () => {
    root = await createFixture();
    const config = await resolveConfig({ root, images: { provider: "none" } }, "production");
    await build(config, { root, preset: "node-server" });

    server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    origin = server.origin;
  }, 240_000);

  afterAll(async () => {
    await server?.stop();
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  for (const [name, check] of Object.entries(cases)) {
    it(name, () => check(origin), 30_000);
  }
});
