import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { farmRscMobileClientManifestPath } from "./mobile-client";
import { buildRscNitro } from "./nitro-build";

// A self-hosted RSC app served its static files with Nitro's own handler: a video could not be
// sought (Safari plays none without byte ranges), a prerendered page answered at two URLs, and a
// request for its Markdown got the HTML file. It also had no `Cache-Control`, so a browser could keep
// it over a deployment.

// Lists three static pages and a payload to the prerender pass, with the Markdown URLs of the pages,
// answers a Markdown URL with the page it reads for it, and otherwise says what the server was asked.
const RENDERER = `
export default {
  async fetch(request, context) {
    const url = new URL(request.url);
    if (process.env.FARM_RSC_PRERENDER === "1") {
      if (url.pathname === "/__farm/rsc-prerender-routes") {
        const headers = [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Cache-Control", value: "public, max-age=60" },
        ];
        const listed = {
          "/about": { markdown: "/about.md", headers: [] },
          "/caf%C3%A9": { markdown: "/caf%C3%A9.md", headers },
        };
        return new Response("<!doctype html><!--" + JSON.stringify(listed) + "-->", {
          headers: {
            "content-type": "text/html",
            "x-nitro-prerender": "%2F,%2Fabout,%2Fabout.rsc,%2Fcaf%C3%A9",
          },
        });
      }
      const type = url.pathname.endsWith(".rsc") ? "text/x-component" : "text/html";
      return new Response("static " + url.pathname, { headers: { "content-type": type } });
    }
    if (url.pathname.endsWith(".md")) {
      return new Response("read " + (await context.readPrerenderedPage(url.pathname.slice(0, -3))));
    }
    return new Response("server " + url.pathname + " for " + request.headers.get("accept"));
  },
};`;

describe("static files of a self-hosted RSC build", () => {
  let root = "";
  let origin = "";
  let server: ChildProcess | undefined;

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), "farm-rsc-static-"));
    const vite = path.join(root, ".nitro", "vite", "dist");
    for (const [file, source] of [
      ["rsc/index.js", RENDERER],
      ["ssr/index.js", "export function renderHTML() {}"],
      ["client/assets/app.js", "console.log('client')"],
      ["client/clip.mp4", "0123456789"],
    ]) {
      mkdirSync(path.dirname(path.join(vite, file)), { recursive: true });
      writeFileSync(path.join(vite, file), source);
    }
    writeFileSync(path.join(root, "package.json"), '{"type":"module","private":true}');
    // What the client build of an app with a `mobile` block leaves.
    const mobileClient = farmRscMobileClientManifestPath(root);
    mkdirSync(path.dirname(mobileClient), { recursive: true });
    writeFileSync(mobileClient, "null");
    const outputDir = path.join(root, ".farm", ".output");
    await buildRscNitro({
      root,
      rendererPath: path.join(vite, "rsc/index.js"),
      ssrPath: path.join(vite, "ssr/index.js"),
      publicDir: path.join(vite, "client"),
      assetsDir: "assets",
      preset: "node-server",
      outputDir,
    });
    const port = await getFreePort();
    origin = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, [path.join(outputDir, "server", "index.mjs")], {
      env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" },
      stdio: "ignore",
    });
    await waitForServer(origin, server);
  }, 60_000);

  afterAll(async () => {
    if (server && server.exitCode === null) {
      const exited = new Promise((resolve) => server!.once("exit", resolve));
      server.kill();
      await exited;
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const get = (pathname: string, headers?: Record<string, string>) =>
    fetch(origin + pathname, { headers, redirect: "manual" });

  it("answers a byte range with that part of the file", async () => {
    const whole = await get("/clip.mp4");
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(await whole.text()).toBe("0123456789");

    const part = await get("/clip.mp4", { range: "bytes=2-5" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await part.text()).toBe("2345");
  });

  it("serves a prerendered page at one URL", async () => {
    const page = await get("/about");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("static /about");

    const other = await get("/about/?a=1");
    expect(other.status).toBe(308);
    expect(other.headers.get("location")).toBe("/about?a=1");
  });

  it("has browsers revalidate a prerendered page and its payload", async () => {
    for (const pathname of ["/", "/about", "/about.rsc"]) {
      const response = await get(pathname);
      expect(await response.text()).toBe(`static ${pathname}`);
      expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    }
    // Hashed files keep their year, and other public files Nitro's default.
    const script = await get("/assets/app.js");
    expect(script.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect((await get("/clip.mp4")).headers.has("cache-control")).toBe(false);
  });

  it("sends a prerendered page with the headers() that apply to it", async () => {
    const page = await get("/caf%C3%A9");
    expect(await page.text()).toBe("static /caf%C3%A9");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("cache-control")).toBe("public, max-age=60");
    expect((await get("/about")).headers.has("x-frame-options")).toBe(false);
  });

  it("links a prerendered page to its Markdown", async () => {
    const link = async (pathname: string) => (await get(pathname)).headers.get("link");
    expect(await link("/about")).toBe('</about.md>; rel="alternate"; type="text/markdown"');
    expect(await link("/caf%C3%A9")).toBe('</caf%C3%A9.md>; rel="alternate"; type="text/markdown"');
    // A page without a Markdown URL, and a payload.
    expect(await link("/")).toBeNull();
    expect(await link("/about.rsc")).toBeNull();
  });

  it("lets the server read a prerendered page for its Markdown", async () => {
    const read = async (pathname: string) => (await get(pathname)).text();
    expect(await read("/about.md")).toBe("read static /about");
    expect(await read("/caf%C3%A9.md")).toBe("read static /caf%C3%A9");
    expect(await read("/other.md")).toBe("read null");
  });

  it("leaves a request for a prerendered page's Markdown to the server", async () => {
    for (const pathname of ["/", "/about", "/caf%C3%A9"]) {
      const html = await get(pathname, { accept: "text/html" });
      expect(html.headers.get("vary")).toMatch(/\baccept\b(?!-)/i);
      expect(await html.text()).toContain(`static ${pathname}`);

      const markdown = await get(pathname, { accept: "text/markdown" });
      expect(await markdown.text()).toBe(`server ${pathname} for text/markdown`);
    }
  });

  it("leaves a mobile app's request for a prerendered page's native views to the server", async () => {
    const accept = "application/vnd.farm.native+json";
    for (const pathname of ["/", "/about", "/caf%C3%A9"]) {
      const screen = await get(pathname, { accept });
      expect(await screen.text()).toBe(`server ${pathname} for ${accept}`);
    }

    const payload = await get("/about.rsc", { accept });
    expect(await payload.text()).toBe("static /about.rsc");
  });
});

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function waitForServer(origin: string, server: ChildProcess): Promise<void> {
  for (;;) {
    if (server.exitCode !== null) throw new Error(`The server exited with ${server.exitCode}`);
    try {
      await fetch(origin);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}
