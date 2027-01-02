import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeFarmActionCallers } from "@farm.js/core/internal/production-node-env";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { farmRscMobileClientManifestPath } from "./mobile-client";
import { buildRscNitro } from "./nitro-build";

// Vercel served a prerendered page's file for every request at its URL: one that asked for its
// Markdown got HTML, `/about/` answered with a second copy of `/about`, and Vercel refused the POST
// of a server action (405).

// Lists the static pages to the prerender pass, with the Markdown URLs of all but one.
const RENDERER = `
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/__farm/rsc-prerender-routes") {
      return new Response("page", { headers: { "content-type": "text/html" } });
    }
    const headers = [{ key: "X-Frame-Options", value: "DENY" }];
    const listed = {
      "/": { markdown: "/index.md", headers: [] },
      "/about": { markdown: "/about.md", headers },
      "/private": { markdown: null, headers },
    };
    return new Response("<!doctype html><!--" + JSON.stringify(listed) + "-->", {
      headers: { "content-type": "text/html", "x-nitro-prerender": "%2F,%2Fabout,%2Fprivate" },
    });
  },
};`;

interface VercelRoute {
  src?: string;
  dest?: string;
  handle?: string;
  continue?: boolean;
  headers?: Record<string, string>;
  methods?: string[];
  has?: { key: string; value: string }[];
}

describe("prerendered pages of an RSC build on Vercel", () => {
  let root = "";
  let routes: VercelRoute[] = [];

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), "farm-rsc-vercel-routes-"));
    const vite = path.join(root, ".nitro", "vite", "dist");
    for (const [file, source] of [
      ["rsc/index.js", RENDERER],
      ["ssr/index.js", "export function renderHTML() {}"],
      ["client/assets/app.js", "console.log('client')"],
    ]) {
      mkdirSync(path.dirname(path.join(vite, file)), { recursive: true });
      writeFileSync(path.join(vite, file), source);
    }
    writeFileSync(path.join(root, "package.json"), '{"type":"module","private":true}');
    routes = await buildRoutes();
  }, 60_000);

  async function buildRoutes(): Promise<VercelRoute[]> {
    const vite = path.join(root, ".nitro", "vite", "dist");
    const outputDir = path.join(root, ".vercel", "output");
    await buildRscNitro({
      root,
      rendererPath: path.join(vite, "rsc/index.js"),
      ssrPath: path.join(vite, "ssr/index.js"),
      publicDir: path.join(vite, "client"),
      assetsDir: "assets",
      preset: "vercel",
      outputDir,
    });
    return JSON.parse(readFileSync(path.join(outputDir, "config.json"), "utf-8")).routes;
  }

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  /** Where Vercel takes the request: the function a route names, or the static files. */
  function destination(
    pathname: string,
    accept = "text/html",
    from = routes,
    method = "GET",
  ): string | undefined {
    for (const route of from) {
      if (route.handle === "filesystem") return "files";
      if (!new RegExp(`^(?:${route.src})$`).test(pathname)) continue;
      if (route.methods && !route.methods.includes(method)) continue;
      if (route.has?.some(({ value }) => !new RegExp(`^(?:${value})$`).test(accept))) continue;
      // A page's header route adds its headers and leaves the destination to the routes after it.
      if (route.continue) continue;
      return route.dest ?? "files";
    }
  }

  it("serves a page's file", () => {
    for (const page of ["/", "/about", "/private"]) expect(destination(page)).toBe("files");
  });

  it("sends a request for a page's Markdown to the server", () => {
    const server = routes.at(-1)?.dest;
    expect(server).toMatch(/^\/__/);
    expect(destination("/", "text/markdown")).toBe(server);
    expect(destination("/about", "text/markdown, text/html;q=0.5")).toBe(server);
    // A page without Markdown.
    expect(destination("/private", "text/markdown")).toBe("files");
  });

  it("sends a page's other slash spelling to the server, which redirects it", () => {
    const server = routes.at(-1)?.dest;
    expect(destination("/about/")).toBe(server);
    expect(destination("/private/")).toBe(server);
  });

  it("sends a page's file with its headers and the link to its Markdown", () => {
    // A page's headers come from the one header route that matches its URL.
    const headers = (page: string) => {
      const route = routes.find(
        ({ src, has }) => src && !has && new RegExp(`^(?:${src})$`).test(page),
      )!;
      const [, matched] = new RegExp(`^(?:${route.src})$`).exec(page)!;
      return Object.entries(route.headers ?? {}).map(
        ([key, value]) => `${key}: ${value.replace("$1", matched ?? "")}`,
      );
    };
    const link = (markdown: string) => `link: <${markdown}>; rel="alternate"; type="text/markdown"`;
    expect(headers("/")).toEqual([link("/index.md")]);
    expect(headers("/about")).toEqual([link("/about.md"), "x-frame-options: DENY"]);
    expect(headers("/private")).toEqual(["x-frame-options: DENY"]);
    // As from the server, a client navigation gets the page's headers.
    expect(headers("/about.rsc")).toEqual(["x-frame-options: DENY"]);
  });

  it("sends a server action to the server in an app that has one", async () => {
    // What the client build leaves, without and with a client component that calls an action.
    await writeFarmActionCallers(path.join(root, ".farm"), { everyPage: false, markers: [] });
    const without = await buildRoutes();
    await writeFarmActionCallers(path.join(root, ".farm"), { everyPage: false, markers: ["key"] });
    const withActions = await buildRoutes();
    for (const page of ["/", "/about", "/private"]) {
      expect(destination(page, "*/*", without, "POST"), page).toBe("files");
      expect(destination(page, "*/*", withActions, "POST"), page).toBe(withActions.at(-1)?.dest);
      expect(destination(page, "*/*", withActions), page).toBe("files");
    }
  }, 60_000);

  it("sends a request for a page's native views to the server in an app with a mobile block", async () => {
    const native = "application/vnd.farm.native+json";
    expect(destination("/about", native)).toBe("files");

    // What the client build of an app with a `mobile` block leaves.
    const mobileClient = farmRscMobileClientManifestPath(root);
    mkdirSync(path.dirname(mobileClient), { recursive: true });
    writeFileSync(mobileClient, "null");
    const mobile = await buildRoutes();
    for (const page of ["/", "/about", "/private"]) {
      expect(destination(page, native, mobile), page).toBe(mobile.at(-1)?.dest);
      expect(destination(page, "text/html,*/*;q=0.8", mobile), page).toBe("files");
    }
  }, 60_000);
});
