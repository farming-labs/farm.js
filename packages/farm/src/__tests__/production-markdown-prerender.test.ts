// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("production Markdown pages", () => {
  it("prerenders a page.mdx or a page.tsx beside a page.md that exports force-static, and keeps the others per request", async () => {
    const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-production-markdown-prerender-"));
    let production: Awaited<ReturnType<typeof startProductionServer>> | undefined;
    const write = async (relativePath: string, source: string) => {
      await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
      await fs.writeFile(path.join(root, relativePath), source);
    };

    try {
      await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
      await fs.symlink(
        packageRoot,
        path.join(root, "node_modules", "@farm.js", "core"),
        "junction",
      );
      await write("package.json", '{"type":"module","private":true}');
      await write(
        "src/app/layout.tsx",
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
      );
      await write(
        "src/app/docs/installation/page.mdx",
        [
          "---",
          "title: Installation",
          "---",
          'export const dynamic = "force-static";',
          "",
          "# Install the docs",
          "",
          "```ts",
          'export const dynamic = "force-dynamic";',
          "```",
        ].join("\n"),
      );
      await write("src/app/docs/live/page.mdx", "# Rendered per request\n");
      const guide = `\n# Guide\n\nInstall with __pnpm__.\n\n${"More details.\n\n".repeat(32)}`;
      await write("src/app/guide/page.md", 'export const dynamic = "force-static";\n' + guide);
      // A page.md beside a page.tsx: the route config still comes from page.tsx.
      await write(
        "src/app/about/page.tsx",
        'export const dynamic = "force-static";\nexport default function About() { return <main>About page</main>; }\n',
      );
      await write("src/app/about/page.md", "# About\n\nPlain Markdown.\n");
      await write(
        "src/app/contact/page.tsx",
        `export const dynamic = "force-static";
export default function Contact() {
  return <main><h1>Contact</h1><form method="post" action="/send"><button>Send</button></form></main>;
}`,
      );

      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          telemetry: false,
          images: { provider: "none" },
          md: { cache: 120 },
          deploy: { target: "node-server" },
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const publicDir = path.join(root, ".farm", ".output", "public");
      const artifact = await fs.readFile(
        path.join(publicDir, "docs", "installation", "index.html"),
        "utf8",
      );
      expect(artifact).toContain("Install the docs");
      await expect(fs.access(path.join(publicDir, "docs", "live", "index.html"))).rejects.toThrow();
      await expect(fs.access(path.join(publicDir, "about", "index.html"))).resolves.toBeUndefined();
      expect(await fs.readFile(path.join(publicDir, "guide", "index.html"), "utf8")).toContain(
        "<strong>pnpm</strong>",
      );
      await expect(
        fs.access(path.join(publicDir, "contact", "index.html")),
      ).resolves.toBeUndefined();

      production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      const prerendered = await fetch(`${production.origin}/docs/installation`);
      expect(prerendered.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
      expect(
        prerendered.headers
          .get("vary")
          ?.split(",")
          .map((name) => name.trim()),
      ).toContain("Accept");
      expect(await prerendered.text()).toBe(artifact);

      // The file is the page's HTML. A request for Markdown at the page's URL gets the Markdown,
      // as it does from a page that renders on request; a browser's Accept gets the file.
      const negotiated = await fetch(`${production.origin}/docs/installation`, {
        headers: { accept: "text/markdown" },
      });
      expect(negotiated.status).toBe(200);
      expect(negotiated.headers.get("content-type")).toContain("text/markdown");
      expect(await negotiated.text()).toContain("# Install the docs");
      const browser = await fetch(`${production.origin}/docs/installation`, {
        headers: { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
      });
      expect(await browser.text()).toBe(artifact);

      // The export tells Farm to prerender the page. The Markdown copy is the page's content,
      // and the example in its code block stays.
      const markdown = await fetch(`${production.origin}/docs/installation.md`);
      expect(markdown.status).toBe(200);
      expect(await markdown.text()).toBe(
        [
          "---",
          "title: Installation",
          "---",
          "",
          "# Install the docs",
          "",
          "```ts",
          'export const dynamic = "force-dynamic";',
          "```",
        ].join("\n"),
      );

      const guideUrl = `${production.origin}/guide.md`;
      const source = await fetch(guideUrl);
      expect(source.status).toBe(200);
      expect(source.headers.get("content-type")).toContain("text/markdown");
      expect(await source.text()).toBe(guide);
      const sidecar = await fetch(`${production.origin}/about`, {
        headers: { accept: "text/markdown" },
      });
      expect(await sidecar.text()).toBe("# About\n\nPlain Markdown.\n");

      const etag = source.headers.get("etag");
      expect(etag).toMatch(/^W\/"/);
      const cached = await fetch(guideUrl, { headers: { "if-none-match": etag! } });
      expect(cached.status).toBe(304);
      const failed = await fetch(guideUrl, { headers: { "if-match": '"unrelated"' } });
      expect(failed.status).toBe(412);
      expect(failed.headers.get("cache-control")).toBe("no-store");
      expect(await failed.text()).toBe("");

      const actions = await fetch(`${guideUrl}?actions`);
      expect(actions.status).toBe(200);
      expect(actions.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(await actions.json()).toEqual({ page: "/guide", markdown: "/guide.md", actions: [] });
      const outline = await fetch(`${guideUrl}?outline`);
      expect(await outline.text()).toContain("[Guide](/guide.md?section=guide)");
      const part = await fetch(`${guideUrl}?max_tokens=100`);
      expect(part.headers.get("link")).toContain('rel="next"');
      expect(await part.text()).toContain("Continue: /guide.md?max_tokens=100&cursor=");

      const contact = await fetch(`${production.origin}/contact.md?actions`);
      expect(contact.status).toBe(200);
      expect(contact.headers.get("cache-control")).toBe("public, max-age=120, s-maxage=120");
      expect(await contact.json()).toMatchObject({
        actions: [{ method: "POST", action: "/send" }],
      });

      const live = await fetch(`${production.origin}/docs/live`);
      expect(live.headers.get("cache-control")).toBe("private, no-store");
      expect(await live.text()).toContain("Rendered per request");
    } finally {
      await production?.stop();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 180_000);
});
