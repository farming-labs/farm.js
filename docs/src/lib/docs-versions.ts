import { FARM_VERSION } from "@farm.js/core/version";
import v01 from "../../versions/0.1/pages.json";

export interface DocsVersion {
  /** Release line, e.g. "0.2". */
  line: string;
  /** Route of this line's docs root. */
  path: string;
  /** Newest release the line's docs describe. */
  release: string;
  /** Page slugs of a frozen line, from its snapshot. The current line lists none. */
  pages?: readonly string[];
}

/**
 * The docs lines farmjs.dev serves, newest first. The first is the current docs at /docs and
 * follows the workspace's @farm.js/core version. Each older line is a docs root frozen by
 * scripts/snapshot-docs-version.mjs and declared in docs.config.ts.
 */
export const docsVersions: readonly DocsVersion[] = [
  { line: FARM_VERSION.split(".").slice(0, 2).join("."), path: "/docs", release: FARM_VERSION },
  { line: "0.1", path: "/docs/0.1", release: v01.release, pages: v01.pages },
];

/** "Latest" for the newest stable line, "Beta" for a newer prerelease line. */
export function docsVersionBadge(version: DocsVersion): "Latest" | "Beta" | undefined {
  if (version.release.includes("-")) return "Beta";
  const latest = docsVersions.find((candidate) => !candidate.release.includes("-"));
  return latest === version ? "Latest" : undefined;
}

/** The line whose docs root serves `pathname`, preferring the longest route. */
export function docsVersionOf(pathname: string): DocsVersion | undefined {
  return [...docsVersions]
    .sort((a, b) => b.path.length - a.path.length)
    .find(({ path }) => pathname === path || pathname.startsWith(`${path}/`));
}

/**
 * Where `target` shows the page at `pathname`: the same page when that line has it, otherwise
 * the line's first page. The current line keeps every page an older line had or redirects it,
 * so links into it keep the page.
 */
export function docsVersionHref(pathname: string, target: DocsVersion): string {
  const from = docsVersionOf(pathname);
  if (!from) return target.path;
  const slug = pathname.slice(from.path.length).replace(/^\/+|\/+$/g, "");
  if (!slug) return target.path;
  if (target.pages && !target.pages.includes(slug)) return target.path;
  return `${target.path}/${slug}`;
}
