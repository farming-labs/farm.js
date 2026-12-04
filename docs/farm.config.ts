import { defineConfig } from "@farm.js/core";
import { devtools } from "@farm.js/devtools";
import { farmStorage } from "@farm.js/core/storage";
import { webmcp } from "@farm.js/webmcp";
import { farmDocsRuntimeAdapter } from "@farming-labs/farmjs/runtime";
import { farmjsAPIPaths } from "./src/lib/openapi";
import { agentSupportInvitation } from "./src/lib/agent-support";
import { feedbackSchema } from "./src/lib/agent-feedback-schema";

const siteDescription =
  "Farm.js is the full-stack framework for the web and agents: apps are agent-ready by default and run any agent runtime you bring. Built on Vite and Nitro.";

export default defineConfig({
  // webmcp() lists the docs search tool in /.well-known/farmjs.json and starts the browser
  // runtime that src/client.ts registers it with.
  plugins: [devtools(), webmcp()],
  // Moved pages keep their shared links working.
  redirects: () => [
    { source: "/docs/mobile/auth", destination: "/docs/auth#mobile-apps", permanent: true },
  ],
  mdx: {
    components: "./src/markdown-components.tsx",
  },
  // The homepage has no page.md, so its Markdown copy is converted from the rendered HTML on
  // each request. Let the CDN keep a public page's copy; a private page's copy stays private.
  md: { cache: 300 },
  // The config is imported by the production server. Keep the docs compiler
  // in vite.config.ts so a cold start never requires Vite or its plugins.
  docs: {
    enabled: true,
    adapter: farmDocsRuntimeAdapter,
    // Docs content changes only with a deploy, so the pages are built once and served as
    // static files. Markdown, search, llms.txt, and MCP stay on the server.
    prerender: true,
  },
  // /openapi.json describes the public API. The reference page lives at /openapi: the
  // default /docs/reference is a docs page, and the docs engine keeps /api-reference
  // for its own API reference. Internal routes opt out in their route files.
  openapi: {
    enabled: true,
    route: "/openapi",
    title: "Farm.js API",
    description:
      "The public HTTP API of farmjs.dev: the docs API with its MCP server and agent feedback, and the agent-ready check.",
    version: "1.0.0",
    paths: farmjsAPIPaths,
  },
  agent: {
    // The app's /llms.txt lists the site pages and every docs page, where the docs
    // engine's lists only docs. /llms-full.txt stays with the docs engine, which
    // serves the full docs text without rendering each page per request.
    llmsTxt: {
      title: "Farm.js",
      summary: siteDescription,
      details: [
        agentSupportInvitation,
        "",
        "## Agent Discovery",
        "",
        "- [Agent manifest](/.well-known/agent.json): Farming Labs discovery manifest",
        "- [API catalog](/.well-known/api-catalog): RFC 9727 API catalog",
        "- [Agent Skills index](/.well-known/agent-skills/index.json): Hashed Agent Skills discovery",
        "- [OpenAPI](/openapi.json): OpenAPI 3.1 description of the site's public APIs (docs search and Markdown, docs MCP, agent-ready check)",
        "- [Full docs text](/llms-full.txt): every docs page in one file",
      ].join("\n"),
      exclude: ["/telemetry"],
      full: false,
      revalidate: 3600,
    },
    jsonLd: {
      type: "SoftwareApplication",
      name: "Farm.js",
      url: "https://farmjs.dev",
      description: siteDescription,
      sameAs: [
        "https://github.com/farming-labs/farm.js",
        "https://www.npmjs.com/package/@farm.js/core",
      ],
      properties: {
        applicationCategory: "DeveloperApplication",
        operatingSystem: "Linux, macOS, Windows",
        license: "https://github.com/farming-labs/farm.js/blob/main/LICENSE",
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        // Farming Labs publishes no postal address, so the organization carries no `address`.
        author: {
          "@type": "Organization",
          name: "Farming Labs",
          url: "https://farming-labs.dev",
          email: "contact@farming-labs.dev",
          contactPoint: {
            "@type": "ContactPoint",
            contactType: "technical support",
            email: "contact@farming-labs.dev",
            url: "https://github.com/farming-labs/farm.js/issues",
          },
          sameAs: [
            "https://github.com/farming-labs",
            "https://www.npmjs.com/org/farm.js",
            "https://x.com/farming_labs",
          ],
        },
      },
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
  // Both databases are hosted by Farm.js Infra. `stats` is used as KV (the last GitHub star
  // count) and `feedback` as SQL (agent feedback about the docs). Create them with
  // `farm storage apply` and a `databases:provision` key; the server reads them with a
  // `databases:connect` key in FARMJS_API_KEY.
  storage: {
    mounts: {
      stats: farmStorage({ type: "kv" }),
      feedback: farmStorage({ type: "sql", schema: feedbackSchema }),
    },
  },
  deploy: {
    target: "vercel",
  },
  experimental: {
    // A URL nothing answers gets the not-found page as a file instead of a function run. The
    // docs adapter lists the paths it answers, so docs URLs still reach the server.
    staticNotFound: true,
  },
  // Route-local schedules (`cronRoute(..., { schedule })`) run on Farm.js Infra; after a
  // production deploy, `farm cron sync --url https://farmjs.dev --apply` registers them.
  cron: { provider: "farmjs" },
});
