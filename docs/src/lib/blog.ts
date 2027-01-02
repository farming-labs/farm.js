import { ANNOUNCED_POST_HREF } from "./announcement";

/** A post listed on /blog. Its body lives in `src/app/blog/<slug>/page.md`. */
export interface BlogPost {
  href: string;
  title: string;
  /** Shown on the index card and in the post header, and used for Open Graph. */
  description: string;
  author: string;
  authorAvatar: string;
  authorUrl: string;
  organization: string;
  organizationUrl: string;
  date: string;
  dateTime: string;
  category: string;
}

/**
 * A post's `## headings`, as the contents list shows them: the anchor id, a short label for the
 * list, and the full heading when it differs from the label's slug (a heading can be renamed
 * without breaking links already shared against its original id).
 */
export type BlogSections = readonly (
  | readonly [string, string]
  | readonly [string, string, string]
)[];

const AUTHOR = {
  author: "KinfeMichael Tariku",
  authorAvatar: "https://avatars.githubusercontent.com/u/65047246?v=4&size=96",
  authorUrl: "https://x.com/KinfishT",
  organization: "Farming Labs",
  organizationUrl: "https://github.com/farming-labs",
} as const;

export const launchPost: BlogPost = {
  href: "/blog/0.1.0",
  title: "Farm.js v0.1.0: Stable, Integrated, and Agent-Native",
  description: "Our first stable release. Built for apps and agents.",
  ...AUTHOR,
  date: "Oct 2026",
  dateTime: "2026-10-01",
  category: "Release",
};

export const launchSections = [
  ["what-stable-means", "What stable means"],
  ["the-app-foundation", "The app foundation"],
  ["five-renderers-one-framework", "Five renderers"],
  ["an-integrations-ecosystem", "Integrations"],
  ["a-plugin-ecosystem-starting-with-devtools", "Plugins & DevTools"],
  ["typed-content-collections", "Content"],
  ["local-first-data-with-sync", "Sync"],
  ["a-cli-that-explains-your-app", "The CLI"],
  ["built-for-agents-too", "Built for agents"],
  // Renamed heading; the anchor keeps its original id so shared links still work.
  ["api-routes-as-mcp-tools", "MCP composition", "API routes and standalone MCP tools"],
  ["browser-tools-with-webmcp", "Browser WebMCP"],
  ["bring-your-agent-framework", "Agent frameworks"],
  ["agent-infrastructure", "Agent infrastructure"],
  ["built-with-farm-viby", "Built with Farm.js: Viby", "Built with Farm.js: Viby"],
  ["deploy-where-you-already-are", "Deployment"],
  ["how-we-earned-stable", "Earning stable"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const agentNativePost: BlogPost = {
  href: "/blog/agent-native",
  title: "Making your site agent-native",
  description: "Four layers an agent meets at your origin, and the two most sites never reach.",
  ...AUTHOR,
  date: "Nov 2026",
  dateTime: "2026-11-01",
  category: "Engineering",
};

export const agentNativeSections = [
  ["the-four-layers", "The four layers"],
  ["layer-1-readable", "1 · Readable"],
  ["layer-2-discoverable", "2 · Discoverable"],
  ["layer-3-governed", "3 · Governed"],
  ["layer-4-actionable", "4 · Actionable"],
  ["when-an-action-outlives-its-request", "Durable actions"],
  ["your-forms-are-already-actions", "Forms as actions"],
  ["where-frameworks-stop", "Where frameworks stop"],
  ["what-it-costs", "What it costs"],
  ["do-this-in-your-own-app", "Do it yourself"],
  ["try-it-on-farm-js", "Try it"],
] as const satisfies BlogSections;

export const nativePost: BlogPost = {
  href: "/blog/web-to-native",
  title: "Your web app, native",
  description:
    "Farm.js's analyzer reads each page and picks a tier: a native screen with no JavaScript, a React Native screen, or a web screen.",
  ...AUTHOR,
  date: "Nov 2026",
  dateTime: "2026-11-04",
  category: "Engineering",
};

export const nativeSections = [
  ["the-three-tiers", "The three tiers"],
  ["how-the-analyzer-decides", "How the analyzer decides"],
  ["on-the-device", "On the device"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const nativeInternalsPost: BlogPost = {
  href: "/blog/native-internals",
  title: "How Farm.js draws a page natively, and when it bails out",
  description:
    "The server reads page.tsx into a tree of native views, three layers of bailout fall back to the web page, and why it is not React Native's old bridge.",
  ...AUTHOR,
  date: "Nov 2026",
  dateTime: "2026-11-08",
  category: "Engineering",
};

export const nativeInternalsSections = [
  ["one-page-three-screens", "Three kinds of screen", "One page, three kinds of screen"],
  ["drawing-a-page-without-javascript", "Drawing without JavaScript"],
  [
    "interactivity-without-javascript",
    "Forms and server actions",
    "Interactivity without JavaScript",
  ],
  ["three-layers-of-bailout", "Three layers of bailout"],
  ["isnt-this-the-bridge", "The bridge question", "Isn't this the bridge React Native removed?"],
  ["why-this-shape", "Why this shape"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const agentScanPost: BlogPost = {
  href: "/blog/agent-markdown-scan",
  title: "I asked 105 developer sites for Markdown. A third answered with HTML.",
  description:
    "What 105 developer-tool sites send an AI agent that asks for Markdown, and why the frameworks they are built on are furthest behind.",
  ...AUTHOR,
  date: "Nov 2026",
  dateTime: "2026-11-16",
  category: "Research",
};

export const agentScanSections = [
  ["the-short-version", "The short version"],
  ["html-is-35-times-bigger", "HTML is 35 times bigger"],
  ["the-tools-we-build-with-are-furthest-behind", "Frameworks are behind"],
  ["what-a-framework-can-do-by-default", "Framework defaults"],
  ["check-your-own-site", "Check your own site"],
  ["how-i-measured", "How I measured"],
] as const satisfies BlogSections;

export const rendererPost: BlogPost = {
  href: "/blog/bring-your-own-renderer",
  title: "Build your own renderer, build your own full-stack framework",
  description:
    "How to plug any UI library into Farm.js, one piece at a time: a descriptor, three small modules, a few hooks, islands, and two ways to use a component library. The working example is farming-labs/leaf.",
  ...AUTHOR,
  date: "Nov 2026",
  dateTime: "2026-11-21",
  category: "Engineering",
};

export const rendererSections = [
  ["what-farm-does-and-what-you-do", "What Farm.js does", "What Farm.js does, and what you do"],
  ["step-1-the-descriptor", "The descriptor"],
  ["step-2-the-server-module", "The server module"],
  ["step-3-the-client-module", "The client module"],
  ["step-4-the-vite-module", "The Vite module"],
  ["step-5-hooks-over-farms-stores", "Hooks", "Step 5: hooks over Farm.js's stores"],
  ["step-6-server-functions", "Server functions"],
  ["step-7-optional-your-own-file-format", "Your own file format"],
  ["step-8-optional-streaming", "Streaming"],
  ["step-9-optional-islands", "Islands"],
  ["step-10-test-it", "Test it"],
  ["components-the-ui-sdk-way", "Components with ui-sdk"],
  ["what-a-custom-renderer-doesnt-get", "Limits", "What a custom renderer doesn't get"],
  ["what-building-leaf-fixed-in-farm", "What leaf fixed", "What building leaf fixed in Farm.js"],
] as const satisfies BlogSections;

export const releasePreviewPost: BlogPost = {
  href: ANNOUNCED_POST_HREF,
  title: "Farm.js 0.2. From an API route to a native screen.",
  description:
    "What changed since Farm.js 0.1, from backend-only apps and Rust endpoints to React rendering, native screens, and Farm.js Infra.",
  ...AUTHOR,
  date: "Dec 2026",
  dateTime: "2026-12-01",
  category: "Release",
};

export const releasePreviewSections = [
  [
    "try-the-checkout-example",
    "Follow one order through the code",
    "Follow one order through the code",
  ],
  ["start-with-just-an-api", "Backend-only apps", "Start with just an API"],
  [
    "put-one-compute-heavy-endpoint-in-rust",
    "Rust routes with Polyroute",
    "Put one compute-heavy endpoint in Rust",
  ],
  ["give-one-route-a-native-screen", "Mobile and desktop", "Give one route a native screen"],
  [
    "send-the-page-as-html-hydrate-the-controls-that-need-it",
    "Islands and React Flight",
    "Send the page as HTML. Hydrate the controls that need it.",
  ],
  [
    "what-the-farm-react-compiler-does-on-a-click",
    "React compiler",
    "What the Farm.js React compiler does on a click",
  ],
  ["bring-your-own-renderer", "Custom renderers", "Bring your own renderer"],
  [
    "an-agent-can-read-part-of-a-page-or-wait-an-hour-for-an-event",
    "Durable agents",
    "An agent can read part of a page or wait an hour for an event",
  ],
  [
    "farm-infra",
    "Farm.js Infra",
    "Farm.js Infra, from a checkout preview to a production incident",
  ],
  [
    "the-rest-of-the-release-matters-when-you-operate-the-app",
    "Other improvements",
    "Other improvements",
  ],
] as const satisfies BlogSections;

export const durableAgentsPost: BlogPost = {
  href: "/blog/durable-agents",
  title: "Build durable agents with Farm.js. Wait for a person, resume after a deploy.",
  description:
    "Keep your agent framework and your web app. agent-unit saves each finished step, and Farm.js Infra can store the run, wake it on time, and collect the approval.",
  ...AUTHOR,
  date: "Nov 2026",
  dateTime: "2026-11-27",
  category: "Tutorial",
};

// Headings renamed in the rewrite keep their original ids so links shared against them still work.
export const durableAgentsSections = [
  ["why-an-ordinary-agent-loop-loses-the-refund", "The problem"],
  ["start-with-a-refund-that-waits", "Steps and pauses", "Save each step, pause for the person"],
  ["make-the-real-side-effect-safe-to-repeat", "Safe to repeat", "Make the refund safe to repeat"],
  ["use-your-agent-framework", "Your framework", "Keep the agent framework you use"],
  ["keep-your-existing-web-app", "Your web app", "Mount it in the app you already have"],
  ["how-farm-discovers-your-agents", "Agents on Farm.js", "On Farm.js, a file is an agent"],
  ["agent-options", "Options", "The options the refund needs"],
  [
    "choose-what-farm-infra-handles",
    "Farm.js Infra",
    "Let Farm.js Infra hold the run, the clock, and the decision",
  ],
  [
    "check-the-pause-before-adding-a-real-payment-provider",
    "Test a restart",
    "Test the restart before you ship",
  ],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const polyrouteBetaPost: BlogPost = {
  href: "/blog/rust-and-go-routes",
  title: "Rust and Go API routes are in public beta",
  description:
    "Farm.js now serves route.rs and route.go next to route.ts through the experimental Polyroute plugin. How to try it, how it works, what the numbers say, and what the beta does not do yet.",
  ...AUTHOR,
  date: "Nov 2026",
  dateTime: "2026-11-28",
  category: "Release",
};

export const polyrouteBetaSections = [
  ["try-it", "Try it"],
  ["how-it-works", "How it works"],
  ["measured-not-claimed", "Measured, not claimed"],
  ["limits-of-the-beta", "Limits of the beta"],
] as const satisfies BlogSections;

export const serverFnToolsPost: BlogPost = {
  href: "/blog/server-functions-as-mcp-tools",
  title: "Your server functions are already MCP tools.",
  description:
    "Give a server function a tool name and list it once. An agent then calls the same schema, middleware, and handler as your form, and Farm.js keeps the defaults safe.",
  ...AUTHOR,
  date: "Nov 2026",
  dateTime: "2026-11-29",
  category: "Engineering",
};

export const serverFnToolsSections = [
  ["why-a-second-server-drifts", "The problem", "Why a second server drifts"],
  ["give-the-function-a-tool-name", "Tool name", "Give the function a tool name"],
  ["what-the-agent-sees-when-a-call-fails", "Failures", "What the agent sees when a call fails"],
  ["what-an-agent-cannot-do", "Defaults", "What an agent can't do"],
  ["see-what-agents-did", "Observe", "See what agents did"],
  ["limits", "Limits"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const agentWebsitePost: BlogPost = {
  href: "/blog/ship-your-agent-with-your-website",
  title: "Ship your agent with your website. Same functions. Same auth. One deploy.",
  description:
    "Put the agent in the app it works for. It calls the server functions your pages call, passes the same auth check, and ships in the same build.",
  ...AUTHOR,
  date: "Nov 2026",
  dateTime: "2026-11-30",
  category: "Engineering",
};

export const agentWebsiteSections = [
  ["two-apps-drift", "The problem", "Two apps drift"],
  ["same-functions", "Functions", "Same functions"],
  ["same-auth", "Auth", "Same auth"],
  ["one-deploy", "Deploy", "One deploy"],
  ["approve-from-the-order-page", "Approvals", "Approve from the order page"],
  ["give-the-approval-a-deadline", "Deadline", "Give the approval a deadline"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const compilersPost: BlogPost = {
  href: "/blog/react-compilers-compared",
  title: "Three ways to compile React. One table to compare them.",
  description:
    "React Compiler, Million.js, and Farm.js's compiler on one keyed table, with the same React, the same browser, and a correctness check before any timing.",
  ...AUTHOR,
  date: "Dec 2026",
  dateTime: "2026-12-01",
  category: "Engineering",
};

export const compilersSections = [
  ["one-table-four-builds", "The table", "One table, four builds"],
  ["how-i-timed-it", "Timing", "How I timed it"],
  ["the-numbers", "Numbers", "The numbers"],
  ["what-each-compiler-skips", "What each skips", "What each compiler skips"],
  ["an-independent-check", "Independent check", "An independent check"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const whyFarmPost: BlogPost = {
  href: "/blog/why-farmjs",
  title: "Why build on Farm.js. One app for people and their agents.",
  description:
    "Your app has a new kind of user. Farm.js gives people, agents, and native screens the same routes, server functions, auth, and deploy, and it stays fast where you wait.",
  ...AUTHOR,
  date: "Dec 2026",
  dateTime: "2026-12-03",
  category: "Essay",
};

export const whyFarmSections = [
  ["the-short-version", "The short version"],
  ["your-agent-ships-with-your-app", "Your agent ships with your app"],
  ["every-page-answers-agents", "Every page answers agents"],
  ["fast-where-you-wait", "Fast where you wait"],
  ["less-javascript-in-the-browser", "Less JavaScript"],
  ["your-renderer-your-language", "Renderer and language"],
  ["web-desktop-and-mobile", "Web, desktop, and mobile"],
  ["deploy-where-you-already-are", "Deployment"],
  ["built-carefully-shipped-fast", "Built carefully"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const openshipPost: BlogPost = {
  href: "/blog/openship",
  title: "Farm.js on OpenShip. Your app, your servers.",
  description:
    "Farm.js is now an official OpenShip integration. OpenShip recognizes a Farm.js app from its config, builds it, and runs it on OpenShip Cloud or a Linux server you own.",
  ...AUTHOR,
  date: "Dec 2026",
  dateTime: "2026-12-04",
  category: "Integration",
};

export const openshipSections = [
  ["the-short-version", "The short version"],
  ["how-openship-finds-a-farm-js-app", "Detection", "How OpenShip finds a Farm.js app"],
  ["what-it-runs", "What it runs"],
  ["deploy-it", "Deploy it"],
  ["when-you-need-openship-json", "openship.json", "When you need openship.json"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const mcpfsPost: BlogPost = {
  href: "/blog/mcpfs-and-farm-mcp",
  title: "Mount any Farm.js app as a filesystem.",
  description:
    "Every Farm.js site and @farm.js/mcp app now supports mcpfs-style progressive discovery: 0-RTT search and --help, SHA-256 verified skill:// resources, TTL caching, and cross-platform mounts from the Farm.js CLI.",
  ...AUTHOR,
  date: "Dec 2026",
  dateTime: "2026-12-07",
  category: "Engineering",
};

export const mcpfsSections = [
  ["why-a-filesystem-beats-a-wall-of-schemas", "Why a filesystem"],
  [
    "progressive-discovery-with-farm-mcp",
    "Farm.js CLI",
    "Progressive discovery with the Farm.js CLI",
  ],
  ["every-capability-source-in-one-tree", "All tool sources"],
  ["how-it-works-under-the-hood", "Internals"],
  ["customizing-skills-caching-and-access", "Customization"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const infraMcpPost: BlogPost = {
  href: "/blog/infra-from-your-agent",
  title: "Infra, from your agent. Deploy, debug, and preview from any MCP client.",
  description:
    "Farm.js Infra has an MCP server. Connect Claude Code, Cursor, or any MCP client, approve once, and your agent can deploy, roll back, read logs, change settings, and manage previews.",
  ...AUTHOR,
  date: "Dec 2026",
  dateTime: "2026-12-20",
  category: "Release",
};

export const infraMcpSections = [
  ["the-short-version", "The short version"],
  ["connect", "Connect"],
  ["what-it-can-read", "What it can read", "What your agent can read"],
  ["what-it-can-do", "What it can do", "What your agent can do"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const byocPost: BlogPost = {
  href: "/blog/bring-your-own-cloud",
  title: "Bring your own cloud. Push to deploy to your own server.",
  description:
    "Farm.js Infra now deploys to servers you own. Run one command on the server, and every push builds there and goes live over HTTPS, with a preview for each branch and your own domain.",
  ...AUTHOR,
  date: "Dec 2026",
  dateTime: "2026-12-15",
  category: "Release",
};

export const byocSections = [
  ["the-short-version", "The short version"],
  ["deploy-it", "Deploy it"],
  ["farm-js-apps", "Farm.js apps"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

export const miniPost: BlogPost = {
  href: "/blog/farmjs-mini",
  title: "Farm.js Mini. Lightweight SSR, the fastest.",
  description:
    "A 48 KB server renderer for docs, blogs, and live pages. One file per page gives you the HTML, Markdown, sitemap, llms.txt, and MCP server, with no app build.",
  ...AUTHOR,
  date: "Jan 2027",
  dateTime: "2027-01-01",
  category: "Engineering",
};

export const miniSections = [
  ["the-short-version", "The short version"],
  ["measured-not-claimed", "Measured, not claimed"],
  ["one-file-is-the-page", "One file", "One file is the page"],
  ["what-each-reader-gets", "Every reader", "What each reader gets"],
  ["bring-your-own-html", "Your HTML", "Bring your own HTML"],
  [
    "run-it-on-cloudflare-deno-or-bun",
    "Cloudflare, Deno, Bun",
    "Run it on Cloudflare, Deno, or Bun",
  ],
  ["refresh-a-page-or-export-the-site", "Refresh or export", "Refresh a page, or export the site"],
  ["a-mistake-names-its-page", "Errors", "A mistake names its page"],
  ["when-you-need-the-full-framework", "Mini or the framework", "When you need the full framework"],
  ["try-it", "Try it"],
] as const satisfies BlogSections;

/** Every post. The index features the first and lists the rest. */
// The index features the first entry, so the 0.2 release stays pinned above newer posts.
export const posts: readonly { post: BlogPost; sections: BlogSections }[] = [
  { post: releasePreviewPost, sections: releasePreviewSections },
  { post: miniPost, sections: miniSections },
  { post: infraMcpPost, sections: infraMcpSections },
  { post: byocPost, sections: byocSections },
  { post: mcpfsPost, sections: mcpfsSections },
  { post: openshipPost, sections: openshipSections },
  { post: whyFarmPost, sections: whyFarmSections },
  { post: compilersPost, sections: compilersSections },
  { post: agentWebsitePost, sections: agentWebsiteSections },
  { post: serverFnToolsPost, sections: serverFnToolsSections },
  { post: polyrouteBetaPost, sections: polyrouteBetaSections },
  { post: durableAgentsPost, sections: durableAgentsSections },
  { post: rendererPost, sections: rendererSections },
  { post: agentScanPost, sections: agentScanSections },
  { post: nativeInternalsPost, sections: nativeInternalsSections },
  { post: agentNativePost, sections: agentNativeSections },
  { post: nativePost, sections: nativeSections },
  { post: launchPost, sections: launchSections },
];

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/**
 * The section anchor a heading links to, or undefined for a heading no post lists. Markdown
 * rendering is shared by every page, so this looks across posts; a heading whose slug is already
 * its id resolves to the same anchor either way.
 */
export function getSectionId(heading: string): string | undefined {
  for (const { sections } of posts) {
    const section = sections.find((entry) =>
      entry.length > 2 ? entry[2] === heading : entry[0] === slug(heading),
    );
    if (section) return section[0];
  }
  return undefined;
}

export interface BlogFilter {
  /** A category as `blogCategories` lists it (lowercase), or "all". */
  category: string;
  query: string;
}

export const ALL_CATEGORIES = "all";

/** Categories in use, most posts first, with how many posts each has. */
export function blogCategories(
  list: readonly BlogPost[],
): { id: string; label: string; count: number }[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const post of list) {
    const id = post.category.toLowerCase();
    const entry = counts.get(id);
    if (entry) entry.count += 1;
    else counts.set(id, { label: post.category, count: 1 });
  }
  return [...counts]
    .map(([id, { label, count }]) => ({ id, label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/**
 * Posts in the category whose title, description, or category contains every word of the query,
 * ignoring case. Order is kept, so the newest match stays first.
 */
export function filterBlogPosts(
  list: readonly BlogPost[],
  { category, query }: BlogFilter,
): BlogPost[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((post) => {
    if (category !== ALL_CATEGORIES && post.category.toLowerCase() !== category) return false;
    const text = `${post.title} ${post.description} ${post.category}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
