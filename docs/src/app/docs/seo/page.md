---
title: "SEO and AI visibility"
description: "Prepare a Farm.js site for search engines and AI agents, then use external keyword research, Search Console, and AI-visibility measurement tools."
section: "Content"
---

# SEO and AI visibility

Farm.js handles the on-site publishing surface: page metadata, canonical URLs, sitemaps, robots rules, Markdown mirrors, `llms.txt`, JSON-LD, and read-only agent access. Keyword databases, rank tracking, backlink history, and answer-citation monitoring belong in external tools rather than in your application.

This guide connects those two halves. It is a workflow, not a guarantee of rankings or AI citations.

## 1. Make the public site easy to crawl

Set the canonical site origin in the root layout so generated sitemaps, `llms.txt`, and alternate links use absolute URLs:

```tsx title="src/app/layout.tsx"
import type { Metadata } from "@farm.js/core";

export const metadata: Metadata = {
  metadataBase: new URL("https://acme.test"),
  title: {
    default: "Acme",
    template: "%s · Acme",
  },
  description: "Billing operations for small teams.",
};
```

Give each public page a specific title and description. Use `generateMetadata()` for dynamic routes and add structured data that agrees with the visible page. The [metadata and JSON-LD guide](/docs/configuration#agent-readiness) shows the available fields and typed schema.org builders.

For a public static site, the default agent readiness features provide:

| Surface | URL | Purpose |
| --- | --- | --- |
| Sitemap | `/sitemap.xml` | Lists indexable static pages and their last-modified times. |
| Robots rules | `/robots.txt` | Controls crawler groups and can advertise the sitemap. |
| LLM index | `/llms.txt` | Gives agents a Markdown index of public pages. |
| Full LLM context | `/llms-full.txt` | Includes exposed page bodies when enabled. |
| Markdown mirror | `.md` URL or `Accept: text/markdown` | Lets agents read the same content without parsing page chrome. |
| Read-only MCP | `/mcp` | Exposes public-page search and reading when the default server is enabled. |

The exact output depends on your configuration. For example, the docs engine owns these routes on documentation sites, and `llmsTxt`, `sitemap`, `mcp`, or `crawlers` can be disabled:

```ts title="farm.config.ts"
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  agent: {
    llmsTxt: true,
    sitemap: { exclude: ["/admin/[...path]", "/settings"] },
    jsonLd: true,
  },
});
```

Pages behind guards and pages marked `robots: { index: false }` are left out of the generated sitemap. Check the [sitemap rules](/docs/configuration#sitemap) before relying on a route that renders different content to signed-in users. Use `noindexPreviews: true` for preview deployments and keep private API or customer data out of public Markdown and structured data.

If you want to distinguish AI search crawlers from model-training crawlers, configure [`agent.crawlers`](/docs/configuration#ai-crawlers). Leaving a category unset does not create a rule for it, and blocking training is separate from allowing search and ordinary indexing.

## 2. Check the deployed site

Run the built-in readiness probe against a running development server or production URL:

```bash
farm agent check https://acme.test
```

The report covers metadata, readable HTML, heading structure, Markdown negotiation, `llms.txt`, crawler rules, and MCP discovery. Use `--json` in CI when you want to fail a deployment on a broken advertised surface. See the [CLI checks](/docs/cli#check-agent-readiness) for the complete pass/fail behavior.

Then check the URLs themselves in a browser or HTTP client:

1. Open `/sitemap.xml` and confirm that it contains the canonical public host and only intended pages.
2. Open `/robots.txt` and verify that no accidental rule blocks search or AI discovery.
3. Request `/llms.txt` and, when enabled, `/llms-full.txt`; confirm that private content is absent.
4. Open a representative page's Markdown mirror and structured data.
5. Test dynamic detail pages, canonical URLs, and localized URLs separately; generated static-page indexes do not enumerate every dynamic route.

For dynamic routes that are not in the generated sitemap, add a root `sitemap.ts` where supported. The [metadata route documentation](/docs/routing#application-metadata-routes) covers the override and its runtime constraints.

## 3. Measure search performance in Google Search Console

[Google Search Console](https://search.google.com/search-console) supplies verified-property data that Farm.js cannot collect itself: indexing status, canonical selection, search queries, impressions, clicks, and crawling errors.

A practical setup is:

1. Verify the production property and select the correct canonical host and protocol.
2. Submit `https://acme.test/sitemap.xml`.
3. Inspect important pages with the URL Inspection tool and request indexing after a major content release when appropriate.
4. Review pages that Google reports as crawled but not indexed, duplicate canonical variants, and mobile or structured-data errors.
5. Compare query and landing-page trends after releases. Search Console data is delayed and aggregated, so avoid attributing every short-term change to one deploy.

Submitting a sitemap does not guarantee indexing, and an indexing issue is not the same as an AI-citation issue.

## 4. Use OpenSEO for keyword and backlink research

[OpenSEO](https://github.com/every-app/open-seo) is an optional external source for keyword, backlink, and competitor research. Its MCP server and agent skills can also make that data available to a coding or content agent; follow the current project README for setup and credentials.

A lightweight workflow is:

1. Export or query a small set of topics where your product already has relevant evidence.
2. Group keywords by intent and map each group to one canonical page.
3. Use backlink and competitor gaps to prioritize content or outreach, not to generate doorway pages.
4. Turn the research into a content brief: search intent, questions to answer, original examples, internal links, and the page's existing metadata.
5. Implement the page in Farm.js and validate its metadata, internal links, and Markdown output before publishing.

Keep research-service credentials in the external tool or your local agent configuration, not in `farm.config.ts`, client components, or a public repository. Farm.js does not need an OpenSEO integration to serve the resulting pages.

## 5. Track AI answers separately

AI-answer visibility tools sample prompts and record whether a product or domain is mentioned or cited. They are useful for spotting changes, but results vary by model, date, account, location, and personalization.

Keep the measurement comparable:

- Maintain a fixed prompt set covering product category, problem, comparison, and support questions.
- Record the model or product, date, locale, and whether the run used web search.
- Save cited URLs and the answer's framing, not only a mention yes/no.
- Repeat the same samples over time and distinguish a new crawl from a model or ranking change.
- Cross-check citations against server logs, Search Console, and the actual content that agents can read.

A site can be crawlable and still receive no citations. Conversely, a cited page may receive no referral click. Use the data to improve clarity, evidence, internal links, and original material rather than to mass-produce pages for every prompt.

## Launch checklist

- [ ] `metadataBase` is set, and important pages have unique titles and descriptions.
- [ ] Canonical, Open Graph, alternate-language, and JSON-LD output matches the page.
- [ ] `/sitemap.xml`, `/robots.txt`, `/llms.txt`, and enabled Markdown/MCP surfaces return the intended public content.
- [ ] Preview deployments and private routes are excluded from indexing and agent-readable output.
- [ ] `farm agent check` passes for the production URL, or every reported gap is understood.
- [ ] Google Search Console is verified and the production sitemap is submitted.
- [ ] Keyword and backlink research has a named target page and search intent.
- [ ] A fixed prompt set and measurement date are recorded before an AI-visibility campaign.
