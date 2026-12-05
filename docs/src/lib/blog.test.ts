// @vitest-environment node
import { readFileSync } from "node:fs";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { POST_ART } from "../components/blog/post-art";
import BlogPage from "../app/blog/page";
import {
  ALL_CATEGORIES,
  blogCategories,
  filterBlogPosts,
  getSectionId,
  launchSections,
  posts,
} from "./blog";

const post = readFileSync(new URL("../app/blog/0.1.0/page.md", import.meta.url), "utf8");

describe("launch post content", () => {
  it("closes with a migration guide and distinguishes automated and manual paths", () => {
    const closing = post.slice(post.indexOf("## Try it"));
    expect(closing).toContain("[Migrate to Farm.js](https://farmjs.dev/docs/migrations)");
    expect(closing).toContain("farm migrate inspect");
    expect(closing).toContain("Next.js and TanStack Start have dry-run-first CLI migrators");
    expect(closing).toContain("Nuxt and SvelteKit have step-by-step manual guides");
  });

  it("links to agent infrastructure without embedding the signup form", () => {
    expect(post).toContain("[Explore agent infrastructure](/agents)");
    expect(post).not.toContain("<AgentWaitlist");
    expect(post).not.toMatch(/<form\b|type=["']email["']/);
  });

  it("omits the removed limits section from the article and contents", () => {
    expect(post).not.toContain("## What still has limits");
    expect(launchSections.map(([id]) => id)).not.toContain("what-is-not-there-yet");
  });

  it("keeps every contents link anchored in the article", () => {
    for (const [id] of launchSections) expect(post).toContain(`id="${id}"`);
  });

  it("links every section heading to the anchor placed before it", () => {
    const headings = [
      ...post.matchAll(/<span id="([^"]+)" className="blog-heading-anchor" \/>\s*\n\s*## (.+)/g),
    ];
    expect(headings).toHaveLength(launchSections.length);
    for (const [, id, heading] of headings) expect(getSectionId(heading)).toBe(id);
  });

  it("points every documentation link at an existing guide", () => {
    const paths = new Set(
      [...post.matchAll(/https:\/\/farmjs\.dev(\/docs\/[^)#\s]+)/g)].map((match) => match[1]),
    );
    for (const path of paths) {
      expect(readFileSync(new URL(`../app${path}/page.md`, import.meta.url), "utf8")).toMatch(
        /^# /m,
      );
    }
  });

  it("keeps only the SDK, Markdown request, and quick-start code samples", () => {
    const fences = [...post.matchAll(/^```\w+\n([\s\S]*?)^```/gm)].map((match) => match[1]);
    expect(fences).toHaveLength(3);
    expect(fences[0]).toContain("instance: stripeClient");
    expect(fences[1]).toContain("Accept: text/markdown");
    expect(fences[2]).toContain("npm run dev");
  });

  it("links detailed setup and MCP policies to maintained documentation", () => {
    for (const path of [
      "/docs/plugins/content",
      "/docs/docs-engine",
      "/docs/openapi",
      "/docs/plugins/mcp#declare-tools-in-config",
      "/docs/plugins/mcp#validate-tool-results",
      "/docs/plugins/mcp#authorize-individual-tools",
      "/docs/plugins/webmcp",
    ]) {
      expect(post).toContain(`https://farmjs.dev${path}`);
      const [route, anchor] = path.split("#");
      const guide = readFileSync(new URL(`../app${route}/page.md`, import.meta.url), "utf8");
      if (anchor) {
        const headings = [...guide.matchAll(/^#+ (.+)$/gm)].map((match) =>
          match[1].toLowerCase().replaceAll(" ", "-"),
        );
        expect(headings).toContain(anchor);
      }
    }
    expect(post).toContain("same allowlist controls discovery and execution");
    expect(post).not.toContain("authorize: async ({ request, tools })");
  });
});

describe("every post", () => {
  it("anchors each listed section, in order, to the heading that follows it", () => {
    for (const { post: entry, sections } of posts) {
      const source = readFileSync(new URL(`../app${entry.href}/page.md`, import.meta.url), "utf8");
      const headings = [
        ...source.matchAll(
          /<span id="([^"]+)" className="blog-heading-anchor" \/>\s*\n\s*## (.+)/g,
        ),
      ];
      expect(headings.map(([, id]) => id)).toEqual(sections.map(([id]) => id));
      for (const [, id, heading] of headings) expect(getSectionId(heading)).toBe(id);
    }
  });

  it("lists every post in the index's Markdown mirror", () => {
    const index = readFileSync(new URL("../app/blog/page.md", import.meta.url), "utf8");
    for (const { post: entry } of posts) expect(index).toContain(`](${entry.href})`);
  });

  it.each(posts.map(({ post: entry }) => entry.href))(
    "shows %s's heading and header artwork on the post itself",
    async (href) => {
      const { default: Layout } = await import(
        `../app/blog/${href.slice("/blog/".length)}/layout.tsx`
      );
      const html = renderToStaticMarkup(createElement(Layout, null, "Body"));
      const header = html.slice(html.indexOf('<header class="blog-post-header">'));
      const art = POST_ART[href];
      expect(header).toContain(renderToStaticMarkup(createElement("h1", null, art.heading)));
      expect(header).toContain(renderToStaticMarkup(createElement(Fragment, null, art.header)));
    },
  );

  it("gives every post its heading and both pieces of artwork", () => {
    for (const { post: entry } of posts) {
      const art = POST_ART[entry.href];
      expect(art, `${entry.href} has no POST_ART entry`).toBeDefined();
      for (const slot of ["heading", "header", "card"] as const) {
        expect(art[slot], `${entry.href} is missing its ${slot}`).toBeTruthy();
      }
    }
  });
});

describe("blog index filter", () => {
  const list = posts.map(({ post: entry }) => entry);

  it("counts each category once, most posts first, and covers every post", () => {
    const categories = blogCategories(list);
    expect(new Set(categories.map(({ id }) => id)).size).toBe(categories.length);
    expect(categories.reduce((sum, { count }) => sum + count, 0)).toBe(list.length);
    for (let i = 1; i < categories.length; i++) {
      expect(categories[i - 1].count).toBeGreaterThanOrEqual(categories[i].count);
    }
  });

  it("keeps every post, in order, with no category and no query", () => {
    expect(filterBlogPosts(list, { category: ALL_CATEGORIES, query: "" })).toEqual(list);
    expect(filterBlogPosts(list, { category: ALL_CATEGORIES, query: "   " })).toEqual(list);
  });

  it("narrows to one category, ignoring case", () => {
    const releases = filterBlogPosts(list, { category: "release", query: "" });
    expect(releases.length).toBeGreaterThan(0);
    expect(releases.every((entry) => entry.category === "Release")).toBe(true);
  });

  it("matches every query word against the title, description, or category", () => {
    expect(filterBlogPosts(list, { category: ALL_CATEGORIES, query: "RUST go" })).toContainEqual(
      expect.objectContaining({ href: "/blog/rust-and-go-routes" }),
    );
    const research = filterBlogPosts(list, { category: ALL_CATEGORIES, query: "research" });
    expect(research.map(({ href }) => href)).toContain("/blog/agent-markdown-scan");
    expect(filterBlogPosts(list, { category: ALL_CATEGORIES, query: "rust zzzz" })).toEqual([]);
  });

  it("combines the category and the query", () => {
    const matches = filterBlogPosts(list, { category: "engineering", query: "native" });
    expect(matches.length).toBeGreaterThan(0);
    for (const entry of matches) {
      expect(entry.category).toBe("Engineering");
      expect(`${entry.title} ${entry.description}`.toLowerCase()).toContain("native");
    }
  });

  it("renders every post and the unpressed filters in the static page", () => {
    const html = renderToStaticMarkup(createElement(BlogPage));
    for (const entry of list) expect(html).toContain(`href="${entry.href}"`);
    expect(html).toContain('role="search"');
    expect(html).toContain('placeholder="Search posts"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    for (const { label } of blogCategories(list)) expect(html).toContain(`>${label}<`);
  });
});
