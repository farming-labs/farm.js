// @vitest-environment node
import { FARM_VERSION } from "@farm.js/core/version";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import farmConfig from "../../farm.config";
import { DocsVersionSelect } from "../components/docs-version-select";
import { docsVersionBadge, docsVersionHref, docsVersions } from "./docs-versions";

const currentDocsDir = fileURLToPath(new URL("../app/docs", import.meta.url));
const v01Dir = fileURLToPath(new URL("../../versions/0.1", import.meta.url));
const [current, v01] = docsVersions as [(typeof docsVersions)[0], (typeof docsVersions)[0]];

function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).map((file) =>
    file.split(path.sep).join("/"),
  );
}

function pageSlugs(dir: string): string[] {
  return files(dir)
    .filter((file) => /(^|\/)page\.mdx?$/.test(file))
    .map((file) => (path.posix.dirname(file) === "." ? "" : path.posix.dirname(file)))
    .sort();
}

describe("docs versions", () => {
  it("serves the current docs at /docs as the workspace's core release line", () => {
    expect(current).toMatchObject({ path: "/docs", release: FARM_VERSION });
    expect(FARM_VERSION.startsWith(`${current.line}.`)).toBe(true);
    expect(v01).toMatchObject({ line: "0.1", path: "/docs/0.1" });
  });

  it("marks the newest stable line Latest and a newer prerelease line Beta", () => {
    if (FARM_VERSION.includes("-")) {
      expect(docsVersionBadge(current)).toBe("Beta");
      expect(docsVersionBadge(v01)).toBe("Latest");
    } else {
      expect(docsVersionBadge(current)).toBe("Latest");
      expect(docsVersionBadge(v01)).toBeUndefined();
    }
  });

  it("switches to the same page in the other line, or that line's first page", () => {
    expect(docsVersionHref("/docs/routing", v01)).toBe("/docs/0.1/routing");
    expect(docsVersionHref("/docs/renderers/react", v01)).toBe("/docs/0.1/renderers/react");
    expect(docsVersionHref("/docs/0.1/routing", current)).toBe("/docs/routing");
    expect(docsVersionHref("/docs/0.1/routing", v01)).toBe("/docs/0.1/routing");
    expect(docsVersionHref("/docs", v01)).toBe("/docs/0.1");
    expect(docsVersionHref("/docs/0.1/", current)).toBe("/docs");
    expect(docsVersionHref("/docs/a-page-0.1-never-had", v01)).toBe("/docs/0.1");
    expect(docsVersionHref("/blog", v01)).toBe("/docs/0.1");
  });

  it("lists every page of the 0.1 snapshot", () => {
    expect([...v01.pages!]).toEqual(pageSlugs(v01Dir));
    expect(v01.pages).toContain("routing");
  });

  it("keeps every 0.1 page in the current docs or redirects it", async () => {
    const redirects = await farmConfig.redirects!();
    const redirected = new Set(redirects.map((redirect) => redirect.source));
    const missing = v01.pages!.filter((slug) => {
      const route = slug ? `/docs/${slug}` : "/docs";
      const dir = path.join(currentDocsDir, slug);
      return (
        !existsSync(path.join(dir, "page.md")) &&
        !existsSync(path.join(dir, "page.mdx")) &&
        !redirected.has(route)
      );
    });
    expect(missing, "add a redirect in farm.config.ts for each moved page").toEqual([]);
  });

  it("links 0.1 pages to 0.1 pages", () => {
    const leaks = files(v01Dir)
      .filter((file) => /\.mdx?$/.test(file))
      .flatMap((file) =>
        [
          ...readFileSync(path.join(v01Dir, file), "utf8").matchAll(/\]\(\/docs(?!\/0\.1[/#).])/g),
        ].map(() => file),
      );
    expect(leaks).toEqual([]);
  });

  it("server-renders a working picker before hydration", () => {
    const html = renderToStaticMarkup(createElement(DocsVersionSelect, { line: "0.1" }));
    expect(html).toContain("<details");
    expect(html).toContain('aria-label="Docs version: v0.1');
    expect(html).toContain('href="/docs"');
    expect(html).toContain('href="/docs/0.1"');
    expect(html.match(/aria-current="true"/g)).toHaveLength(1);
    expect(html).toContain(current.release);
    expect(html).toContain(v01.release);
  });
});
