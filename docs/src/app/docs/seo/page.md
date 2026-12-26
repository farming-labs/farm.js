---
title: "SEO and AI Visibility"
description: "Make a Farm.js site readable to search engines and AI agents, then measure it with Google Search Console, OpenSEO, and an AI-answer tracker."
section: "Content"
---

# SEO and AI Visibility

Farm.js serves what crawlers and agents read: metadata, the sitemap, robots rules, Markdown
mirrors, `llms.txt`, JSON-LD, and a read-only MCP server. Keyword research, rankings, backlinks,
and AI-answer citations need outside data, so they come from external tools. This page covers
both, and ends with a launch checklist.

## Set the site metadata

Set `metadataBase` in the root layout. The sitemap, `llms.txt`, the MCP server, and the
`robots.txt` `Sitemap:` line build their absolute URLs from it. Without it they use the request's
origin, which on a preview URL or behind a proxy is not your canonical host, and `robots.txt` has
no `Sitemap:` line.

```tsx title="src/app/layout.tsx"
import type { Metadata } from "@farm.js/core";

export const metadata: Metadata = {
  metadataBase: new URL("https://acme.test"),
  title: { default: "Acme", template: "%s · Acme" },
  description: "Billing for small teams.",
};
```

Give each public page its own title and description, with `generateMetadata()` for dynamic
routes. [Metadata and OG images](/docs/routing#metadata-and-og-images) lists the fields, and
[Agent readiness](/docs/configuration#agent-readiness) covers JSON-LD and its typed builders.

## What Farm.js serves

| Surface       | URL                                    | Default                                      |
| ------------- | -------------------------------------- | -------------------------------------------- |
| Sitemap       | `/sitemap.xml`                         | On: static pages, with `<lastmod>`           |
| LLM index     | `/llms.txt`                            | On                                           |
| Full LLM text | `/llms-full.txt`                       | Off; `agent.llmsTxt: true` turns it on       |
| Markdown      | `<page>.md` or `Accept: text/markdown` | On for every page                            |
| JSON-LD       | `<script type="application/ld+json">`  | On: a `WebSite` built from the metadata      |
| MCP server    | `/mcp`                                 | On: read-only search and reading of pages    |
| Robots rules  | `/robots.txt`                          | Off; set `agent.crawlers` or add `robots.ts` |

With the [docs engine](/docs/docs-engine) enabled, it serves the sitemap, `llms.txt`, and `/mcp`
itself, and they list only the docs. Set `agent.sitemap: true`, as the starters do, for a
`/sitemap.xml` with the app's pages and the docs pages under `src/app`; `agent.llmsTxt: true` does
the same for `llms.txt`. A typical public site sets:

```ts title="farm.config.ts"
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  agent: {
    sitemap: { exclude: ["/admin/[...path]", "/settings"] },
    crawlers: { search: "allow", training: "block" },
    noindexPreviews: true,
  },
});
```

- The sitemap leaves out dynamic routes, pages with `robots: { index: false }`, and pages behind a
  guard. List dynamic pages with a root
  [`sitemap.ts`](/docs/routing#application-metadata-routes).
- `crawlers` sets AI search and training crawlers separately. Blocking `training` does not affect
  Googlebot. See [AI crawlers](/docs/configuration#ai-crawlers).
- `noindexPreviews` sends `X-Robots-Tag: noindex, nofollow` from preview deployments.

## Check the deployed site

```bash
farm agent check https://acme.test
```

It checks metadata, server-rendered text, headings, the Markdown mirror, `llms.txt`, `robots.txt`
and the sitemap, and MCP discovery. A surface that is advertised but broken fails with exit code 1;
add `--json` in CI. [Check agent readiness](/docs/cli#check-agent-readiness) lists every check.

Then open the files themselves on the production host:

- `/sitemap.xml` uses the canonical host and lists only pages meant to be indexed.
- `/robots.txt` does not block search engines or AI search crawlers by accident.
- `/llms.txt` and `/llms-full.txt` contain no private content.
- A dynamic page, such as a post or product, has the right canonical URL and JSON-LD.

## Google Search Console

[Search Console](https://search.google.com/search-console) reports what Google indexed, the
canonical it chose, and the queries, impressions, and clicks for each page.

1. Verify the production domain.
2. Submit `https://acme.test/sitemap.xml`.
3. Inspect key pages with URL Inspection, and request indexing after a large release.
4. Review pages reported as crawled but not indexed, duplicate canonicals, and structured-data
   errors.

Its data is delayed by a few days, so compare weeks rather than single deploys.

## Keyword and backlink research with OpenSEO

[OpenSEO](https://github.com/every-app/open-seo) is an open-source alternative to Semrush and
Ahrefs, backed by a [DataForSEO](https://dataforseo.com) API key. Its
[MCP server](https://openseo.so/docs/mcp) and [agent skills](https://openseo.so/docs/skills/setup)
let a coding agent query keywords, backlinks, and competitors while it writes a page.

- Group keywords by intent, and give each group one page.
- Write a brief from the gaps: the question the page answers, its examples, and its internal
  links. Avoid near-duplicate pages per keyword.
- Run `farm agent check` on the new page before publishing.

Keep the DataForSEO and OpenSEO keys in the agent's configuration. The app does not need them.

## Track AI answers

AI visibility trackers send a fixed set of prompts to assistants and record whether they mention or
cite your site. Answers vary by model, date, location, and account, so keep runs comparable:

- Use the same prompts each run: category, problem, comparison, and support questions.
- Record the model, date, locale, and whether web search was on.
- Save the cited URLs, not only whether the product was mentioned.
- Compare citations with Search Console and with the `Claude-User`, `ChatGPT-User`, and
  `Perplexity-User` requests in your server logs.

A crawlable page can still go uncited, and a cited page may send no clicks.

## Launch checklist

- [ ] `metadataBase` is set, and each public page has its own title and description.
- [ ] Canonical, Open Graph, and JSON-LD match the visible page.
- [ ] `/sitemap.xml`, `/robots.txt`, and `/llms.txt` list only public pages.
- [ ] Preview deployments send `noindex`, and private routes are excluded.
- [ ] `farm agent check` passes on the production URL, or each warning is understood.
- [ ] Search Console is verified and the sitemap submitted.
- [ ] Each target keyword group has one page.
- [ ] The AI-answer prompt set and its first run date are recorded.
