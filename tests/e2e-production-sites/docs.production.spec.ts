import { access, readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

test.beforeAll(async () => {
  await Promise.all([
    access("docs/.farm/.output/server/index.mjs"),
    access("docs/.farm/.output/public/farm-client.js"),
  ]);
});

// /agents and the blog have authored Markdown sources; /telemetry is an HTML
// mirror, whose unauthenticated sign-in form exercises real form extraction.
for (const pathname of ["/agents.md", "/blog/0.1.0.md", "/telemetry.md"]) {
  test(`evaluates Markdown preconditions in the emitted server at ${pathname}`, async ({
    request,
  }) => {
    for (const query of ["", "?outline", "?actions", "?max_tokens=100"]) {
      const url = `${pathname}${query}`;
      const first = await request.get(url);
      expect(first.status()).toBe(200);
      const etag = first.headers().etag;
      expect(etag).toMatch(/^W\/"/);
      const body = await first.text();
      if (query === "?actions") {
        expect(first.headers()["content-type"]).toBe("application/json; charset=utf-8");
        const actions = JSON.parse(body).actions;
        if (pathname === "/telemetry.md")
          expect(actions).toContainEqual(
            expect.objectContaining({
              method: "POST",
              action: "/api/telemetry/dashboard/session",
              fields: expect.arrayContaining([
                expect.objectContaining({ name: "token", type: "password", required: true }),
              ]),
            }),
          );
        else expect(actions).toEqual([]);
      }
      for (const method of ["GET", "HEAD"]) {
        for (const match of [etag, etag.slice(2), '"unrelated"']) {
          const failed = await request.fetch(url, {
            method,
            headers: { "if-match": match, "if-none-match": "*" },
          });
          expect(failed.status()).toBe(412);
          expect(failed.headers()["cache-control"]).toBe("no-store");
          expect(await failed.text()).toBe("");
        }
        const existing = await request.fetch(url, {
          method,
          headers: { "if-match": "*", "if-unmodified-since": "Wed, 21 Oct 2015 07:28:00 GMT" },
        });
        expect(existing.status()).toBe(200);
        expect(await existing.text()).toBe(method === "HEAD" ? "" : body);
        const cached = await request.fetch(url, {
          method,
          headers: { "if-match": "*", "if-none-match": etag },
        });
        expect(cached.status()).toBe(304);
        expect(await cached.text()).toBe("");
      }
    }
  });
}

test("boots the emitted docs site and navigates into the guide", async ({ page }) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => browserErrors.push(`page: ${error.message}`));

  const response = await page.goto("/");

  expect(response?.ok()).toBe(true);
  expect(response?.headers()["x-frame-options"]).toBe("DENY");
  await expect(page).toHaveTitle(/Farm\.js/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/a framework for/i);
  await expect(page.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();

  const getStarted = page.getByRole("link", { name: "Get Started", exact: true }).first();
  await expect(getStarted).toBeVisible();
  const heroAgents = page.locator('a.farm-action-link[href="/agents"]');
  await expect(heroAgents).toHaveCount(1);
  await expect(heroAgents).toBeVisible();
  await expect(heroAgents).toHaveText(/Agents/);
  await getStarted.click();

  await expect(page).toHaveURL(/\/docs\/getting-started$/);
  await expect(page.getByRole("heading", { name: "Getting Started", level: 1 })).toBeVisible();
  // The docs page imports its config module before it hydrates, so an error thrown there stops
  // hydration. Wait for one or the other rather than checking errors before that module runs.
  await expect
    .poll(
      async () =>
        browserErrors.length > 0 ||
        (await page.evaluate(() => {
          const root = document.getElementById("farm-docs-root");
          return (
            root !== null && Object.keys(root).some((key) => key.startsWith("__reactContainer$"))
          );
        })),
    )
    .toBe(true);
  expect(browserErrors).toEqual([]);
});

test("docs version picker keeps the page across release lines", async ({ page }) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => browserErrors.push(`page: ${error.message}`));

  await page.goto("/docs/routing");
  const picker = page.locator("#nd-sidebar .farm-docs-version");
  await expect(picker.locator("summary")).toHaveAttribute("aria-label", /^Docs version: v0\.\d/);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.getElementById("farm-docs-root");
        return (
          root !== null && Object.keys(root).some((key) => key.startsWith("__reactContainer$"))
        );
      }),
    )
    .toBe(true);

  await picker.locator("summary").click();
  const v01 = picker.getByRole("link", { name: /^v0\.1/ });
  await expect(v01).toHaveAttribute("href", "/docs/0.1/routing");
  await v01.click();

  await expect(page).toHaveURL(/\/docs\/0\.1\/routing$/);
  await expect(page).toHaveTitle(/Farm\.js 0\.1 Docs/);
  await expect(page.locator("#file-routes")).toBeVisible();
  await expect(page.getByText("Page module missing")).toHaveCount(0);
  await expect(picker.locator("summary")).toHaveAttribute("aria-label", /^Docs version: v0\.1/);
  await expect(page.locator('#nd-sidebar a[data-active="true"]')).toHaveAttribute(
    "href",
    "/docs/0.1/routing",
  );
  await expect(
    page.locator(".fd-docs-content a", { hasText: "Renderers" }).first(),
  ).toHaveAttribute("href", "/docs/0.1/renderers");

  await picker.locator("summary").click();
  await expect(picker).toHaveAttribute("open", "");
  await page.keyboard.press("Escape");
  await expect(picker).not.toHaveAttribute("open", "");
  await expect(picker.locator("summary")).toBeFocused();

  await picker.locator("summary").click();
  const current = picker.locator("a").first();
  await expect(current).toHaveAttribute("href", "/docs/routing");
  await current.click();
  await expect(page).toHaveURL(/\/docs\/routing$/);
  await expect(page.locator("#file-routes")).toBeVisible();

  // A second trip into 0.1 must render the page too, not only the sidebar.
  await picker.locator("summary").click();
  await picker.getByRole("link", { name: /^v0\.1/ }).click();
  await expect(page).toHaveURL(/\/docs\/0\.1\/routing$/);
  await expect(page.locator("#file-routes")).toBeVisible();
  await expect(page.getByText("Page module missing")).toHaveCount(0);
  expect(browserErrors).toEqual([]);
});

test("docs version picker opens and links each line without JavaScript", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  const page = await context.newPage();
  try {
    await page.goto("/docs/routing");
    const picker = page.locator("#nd-sidebar .farm-docs-version");
    await picker.locator("summary").click();
    const v01 = picker.getByRole("link", { name: /^v0\.1/ });
    await expect(v01).toBeVisible();
    await expect(v01).toHaveAttribute("href", "/docs/0.1");
    await v01.click();
    await expect(page).toHaveURL(/\/docs\/0\.1$/);
    await expect(picker.locator("summary")).toHaveAttribute("aria-label", /^Docs version: v0\.1/);
    await expect(page.getByText("Page module missing")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

async function waitForDocsHydration(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.getElementById("farm-docs-root");
        return (
          root !== null && Object.keys(root).some((key) => key.startsWith("__reactContainer$"))
        );
      }),
    )
    .toBe(true);
}

// From 1024 to 1279px the runtime renders its phone-size On this page popover, which once took a
// grid column of its own at the window's right edge (1273px is the window it was reported at).
// Below 1024px the header lost its brand and kept the llms.txt cell's space empty beside search.
for (const width of [320, 390, 820, 1000, 1024, 1180, 1273, 1440]) {
  test(`docs header, page, and On this page fill the window at ${width}px`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({ baseURL, viewport: { width, height: 900 } });
    const page = await context.newPage();
    try {
      await page.goto("/docs/getting-started");
      await waitForDocsHydration(page);
      // The theme builds the TOC from page headings after React registers the root.
      if (width >= 1024) await expect(page.locator("#nd-toc")).toBeVisible();
      const layout = await page.evaluate(() => {
        const box = (selector: string) => {
          const element = document.querySelector(selector);
          if (!element?.getClientRects().length) return null;
          const { left, right } = element.getBoundingClientRect();
          return { left: Math.round(left), right: Math.round(right) };
        };
        return {
          viewport: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
          header: box("#nd-subnav"),
          brand: box("#nd-subnav > a"),
          search: box("#nd-subnav button[data-search]"),
          sidebar: box("#nd-sidebar"),
          main: box("#nd-docs-layout > main"),
          toc: box("#nd-toc"),
        };
      });
      expect(layout.scrollWidth).toBe(layout.viewport);
      expect(layout.header?.right).toBe(layout.viewport);
      if (width >= 1024) {
        // The sidebar, page, and On this page columns meet edge to edge across the window.
        expect(layout.main?.left).toBe(layout.sidebar?.right);
        expect(layout.toc?.left).toBe(layout.main?.right);
        expect(layout.toc?.right).toBe(layout.viewport);
        expect(layout.brand).toBeNull();
        // The On this page column stands in for the popover's button, which once sat alone below
        // the page at the bottom right.
        await expect(page.locator("#nd-docs-layout [data-toc-popover]")).toBeHidden();
      } else {
        // The brand follows the menu button, and search ends the header.
        expect(layout.brand).not.toBeNull();
        expect(layout.viewport - layout.search!.right).toBeLessThanOrEqual(12);
      }
    } finally {
      await context.close();
    }
  });
}

test("docs menu drawers show the brand, a close cross, and version rows on the rails", async ({
  browser,
  baseURL,
}) => {
  // Below 768px the menu opens the runtime's phone drawer; up to 1023px it opens the sidebar.
  for (const width of [390, 820]) {
    const context = await browser.newContext({ baseURL, viewport: { width, height: 900 } });
    const page = await context.newPage();
    try {
      await page.goto("/docs/getting-started");
      await waitForDocsHydration(page);
      await page.locator('#nd-subnav button[aria-label="Open Sidebar"]').click();
      const drawer = page.locator(width < 768 ? "#nd-sidebar-mobile" : "#nd-sidebar");
      await expect(drawer).toBeVisible();
      const rails = await drawer.evaluate((aside) => {
        const drawerBox = aside.getBoundingClientRect();
        const versionBox = aside.querySelector(".farm-docs-version")!.getBoundingClientRect();
        return {
          start: Math.round(versionBox.left - drawerBox.left),
          end: Math.round(drawerBox.right - versionBox.right),
        };
      });
      if (width < 768) {
        const row = drawer.locator(":scope > div:first-child > div");
        expect(
          await row.evaluate((element) => getComputedStyle(element, "::before").content),
        ).toMatch(/^"FARM"/);
        const close = drawer.locator('button[aria-controls="nd-sidebar-mobile"]');
        await expect(close.locator("svg")).toBeHidden();
        // The runtime's empty footer stays hidden instead of drawing a border across the drawer.
        await expect(drawer.locator(":scope > div:empty")).toBeHidden();
        // The phone drawer has no start border, so its version row starts on the rail itself.
        expect(rails).toEqual({ start: 13, end: 14 });
        await close.click();
      } else {
        expect(rails).toEqual({ start: 14, end: 14 });
        await page.locator(".fd-tablet-sidebar-close").click();
      }
      await expect(drawer).toBeHidden();
    } finally {
      await context.close();
    }
  }
});

test("blog connects the index, article, contents, and Markdown mirror", async ({ page }) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/blog");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("The Farm.js blog.");
  await expect(page.getByRole("heading", { level: 2, name: /Latest posts/ })).toBeVisible();
  await expect(page.locator(".blog-featured h3 br")).toHaveCount(0);
  await expect(page.locator(".blog-featured h3 a > span")).toHaveCSS("display", "inline");
  await expect(page.locator(".blog-featured h3")).toHaveCSS("text-wrap", "balance");
  await expect(page.getByRole("link", { name: /Follow the releases/i })).toHaveCount(0);
  // The index features the first post in the collection and lists the rest.
  await expect(page.locator(".blog-featured h3 a")).toHaveAttribute("href", "/blog/0.2");
  await expect(page.locator(".blog-featured .blog-post-meta time")).toHaveText("Dec 2026");
  await expect(page.locator(".blog-featured .blog-post-meta time")).toHaveAttribute(
    "datetime",
    "2026-12-01",
  );
  await expect(page.locator(".blog-featured .blog-post-meta time")).toHaveCSS(
    "font-family",
    /Graft/,
  );
  const listed = page.locator('.blog-post-list a[href="/blog/0.1.0"]');
  await expect(listed).toHaveCount(1);
  await expect(listed.locator("time")).toHaveText("Oct 2026");
  await expect(page.locator(".blog-author-profile")).toHaveAttribute(
    "href",
    "https://x.com/KinfishT",
  );
  await expect(page.getByRole("link", { name: "Farming Labs", exact: true })).toHaveAttribute(
    "href",
    "https://github.com/farming-labs",
  );
  await expect(page.getByText("RELEASE NOTES / 001", { exact: true })).toHaveCount(0);
  for (const selector of [".blog-section-rule", ".blog-explore"]) {
    await expect(page.locator(selector)).toHaveCSS("border-bottom-width", "0px");
    expect(
      await page.locator(selector).evaluate((el) => getComputedStyle(el, "::after").height),
    ).toBe("1px");
  }
  await expect(page.locator(".blog-featured a a")).toHaveCount(0);
  await expect(page.locator(".blog-featured-bottom .blog-author-name")).toHaveText(
    "KinfeMichael Tariku",
  );
  await expect(page.locator(".blog-featured-bottom img")).toHaveAttribute("width", "36");
  await expect(page.locator(".blog-author small")).toHaveCSS("margin-top", "0px");
  await expect(page.locator(".blog-read-link")).toHaveText("Read article");
  await expect(page.locator(".blog-read-link")).toHaveAttribute("href", "/blog/0.2");
  await expect(page.locator(".blog-explore a")).toHaveCount(2);
  await expect(page.locator(".blog-explore a").first()).toHaveAttribute(
    "href",
    "/docs/getting-started",
  );
  await expect(page.locator(".blog-explore a").last()).toHaveAttribute(
    "href",
    "https://github.com/farming-labs/farm.js",
  );
  await expect(
    page
      .getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: /Blog/ }),
  ).toHaveAttribute("aria-current", "page");

  await listed.click();
  await expect(page).toHaveURL(/\/blog\/0\.1\.0$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Farm.js v0.1.0");
  const titleSize = Math.min(36, Math.max(28, page.viewportSize()!.width * 0.028));
  await expect(page.getByRole("heading", { level: 1 })).toHaveCSS("font-size", `${titleSize}px`);
  await expect(page.locator(".blog-post-heading h1 br")).toHaveCount(0);
  await expect(page.locator(".blog-post-heading h1")).toHaveCSS("text-wrap", "balance");
  const back = page.getByRole("link", { name: "All posts", exact: true });
  await expect(back).toHaveText("");
  await expect(back).toHaveAttribute("href", "/blog");
  await expect(back).toHaveCSS("width", "44px");
  await expect(back).toHaveCSS("height", "44px");
  await expect(page.locator(".blog-breadcrumb")).toHaveCSS("height", "52px");
  await expect(page.locator(".blog-art-version")).toHaveAttribute("data-version", "v 0.1.0");
  await expect(page.getByText("RELEASE NOTES / 001", { exact: true })).toHaveCount(0);
  await expect(page.locator(".blog-explore")).toHaveCSS("border-bottom-width", "0px");
  await expect(page.locator(".blog-post-heading > p")).toHaveText(
    "Our first stable release. Built for apps and agents.",
  );
  await expect(page.getByRole("heading", { name: /Keep exploring/ })).toHaveCount(1);
  await expect(page.locator(".blog-explore")).toHaveCSS("border-top-width", "1px");
  const hero = await page.locator(".blog-post-header").boundingBox();
  const art = await page.locator(".blog-release-art").boundingBox();
  expect(art!.x).toBeCloseTo(hero!.x + hero!.width / 2, 0);
  expect(art!.width).toBeCloseTo(hero!.width / 2, 0);
  expect(art!.y).toBe(hero!.y);
  expect(art!.height).toBeCloseTo(hero!.height - 1, 0);
  await expect(page.locator(".blog-art-corner")).toHaveCount(0);
  await expect(page.locator(".blog-ascii-field")).toHaveCSS(
    "mask-composite",
    /^intersect(?:, intersect)?$/,
  );
  const contents = page.locator(".blog-contents");
  await expect(contents).toHaveCSS("width", "280px");
  await expect(contents.getByRole("navigation").getByRole("link")).toHaveCount(17);
  await expect(contents.getByRole("link", { name: "Current limits", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "What still has limits" })).toHaveCount(0);
  await expect(page.locator('input[type="email"], [data-agent-waitlist-root]')).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Explore agent infrastructure", exact: true }),
  ).toHaveAttribute("href", "/agents");
  for (const href of await contents
    .getByRole("navigation")
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")!))) {
    await expect(page.locator(href)).toHaveCount(1);
  }
  await contents.getByRole("link", { name: "Content", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Typed content collections", exact: true }),
  ).toBeInViewport();
  await expect(page).toHaveURL(/#typed-content-collections$/);
  await contents.getByRole("link", { name: "Built with Farm.js: Viby" }).click();
  await expect(page.getByRole("heading", { name: "Built with Farm.js: Viby" })).toBeInViewport();
  await expect(page.getByRole("link", { name: "Explore the SDK", exact: true })).toHaveAttribute(
    "href",
    "https://viby.farming-labs.dev",
  );
  await expect(page.getByRole("link", { name: "Try the Viby demo", exact: true })).toHaveAttribute(
    "href",
    "https://viby-app.farming-labs.dev",
  );
  await contents.getByRole("link", { name: "Try it", exact: true }).click();
  await expect(page).toHaveURL(/#try-it$/);
  await expect(
    page.getByRole("heading", { level: 2, name: "Try it", exact: true }),
  ).toBeInViewport();
  await expect(page.getByRole("group", { name: "Article resources" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Read Markdown/i })).toHaveCount(0);
  await expect(contents.getByRole("link", { name: /View source/i })).toHaveCount(0);
  await expect(page.getByText("This post is a", { exact: false })).toHaveCount(0);
  const markdown = await page.request.get("/blog/0.1.0.md");
  expect(markdown.ok()).toBe(true);
  expect(await markdown.text()).toContain("# Farm.js v0.1.0: Stable, Integrated, and Agent-Native");
  expect(await markdown.text()).toContain("## Built with Farm.js: Viby");
  await page.goto("/blog/0.1.0.md");
  await expect(page).toHaveURL(/\/blog\/0\.1\.0\.md$/);
  await expect(page.locator("body")).toContainText("# Farm.js v0.1.0");
  await page.goBack();
  await page.getByRole("link", { name: "All posts" }).click();
  await expect(page).toHaveURL(/\/blog$/);
  expect(browserErrors).toEqual([]);
});

test("blog uses Farm.js branding, lighter reading weights, and complete launch guidance", async ({
  page,
}) => {
  await page.goto("/blog");
  await expect(page.locator('.blog-post-list a[href="/blog/0.1.0"]')).toContainText(
    "Farm.js v0.1.0",
  );
  await expect(page.locator("body")).not.toContainText("FarmJS");
  await page.locator('.blog-post-list a[href="/blog/0.1.0"]').click();
  await expect(page).toHaveTitle("Farm.js v0.1.0: Stable, Integrated, and Agent-Native");
  await expect(page.locator("body")).not.toContainText("FarmJS");
  const prose = page.locator(".blog-prose");
  await expect(prose).toContainText("Node.js 22.13 or newer");
  await expect(prose).toContainText(
    "Browser references require the experimental server-function transform",
  );
  await expect(prose).toContainText("It does not have to live under Farming Labs.");
  await expect(prose).toContainText("farm upgrade --latest --dry-run");
  await expect(prose).toContainText(
    "removes its UI, launcher, and inspection endpoints from production output",
  );
  for (const detail of [
    "agent: eve()",
    "useEveAgent()",
    "Eve requires Node.js 24 or newer",
    "agent: cfAgent()",
    "useAgent()",
    "The first-class Cloudflare Pages target is stable",
    "EVE_BASE_URL / CF_AGENT_ORIGIN",
    "Other agent frameworks fit through ordinary APIs",
    "Same-origin routing is not authentication",
    "18 provider integration options, 15 official plugins, composable MCP tools, and five renderers",
    "18 provider options across 17 dedicated packages",
    "15 provider scaffolds",
    "const stripeClient = new Stripe(secretKey,",
    "instance: stripeClient",
    "maxNetworkRetries: 2",
    "getCollection()",
    "Production remains a build-time snapshot",
    "Top-level mcp config",
    "It requires the optional @farm.js/mcp runtime",
    "registerWebMCPTool(listProjects)",
    "validate: input",
    "agent discovery spec",
    "generated agent/skill instructions",
  ]) {
    await expect(prose).toContainText(detail);
  }
  await expect(prose).not.toContainText("whose npm package is not published yet");
  for (const [label, path] of [
    ["Eve guide", "/docs/integrations/eve"],
    ["Cloudflare Agents guide", "/docs/integrations/cf-agent"],
    ["API route", "/docs/api-routes"],
  ]) {
    await expect(prose.getByRole("link", { name: label, exact: true })).toHaveAttribute(
      "href",
      `https://farmjs.dev${path}`,
    );
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.locator(".blog-author small")).toHaveCSS("margin-top", "0px");
    await expect(prose.locator("p").filter({ hasText: /^Farm\.js 0\.1 is out/ })).toHaveCSS(
      "font-weight",
      "300",
    );
    await expect(prose.locator("p").filter({ hasText: /^Patch releases/ })).toHaveCSS(
      "font-weight",
      "300",
    );
    await expect(prose.locator("li").first()).toHaveCSS("font-weight", "300");
    await expect(prose.locator("h2").first()).toHaveCSS("font-weight", "400");
    await expect(prose.locator("strong").first()).toHaveCSS("font-weight", "450");
    await expect(prose.locator("pre").first()).toHaveCSS("font-weight", "400");
    await expect(prose).toHaveCSS("font-size", width === 1440 ? "16px" : "15px");
  }
  for (const path of ["/blog.md", "/blog/0.1.0.md"]) {
    const response = await page.request.get(path);
    expect(response.ok()).toBe(true);
    const markdown = await response.text();
    expect(markdown).toContain("Farm.js v0.1.0");
    expect(markdown).not.toContain("FarmJS");
    if (path === "/blog.md") {
      expect(markdown).toContain("](/blog/0.1.0)");
    }
    if (path === "/blog/0.1.0.md") {
      expect(markdown).toContain("agent: eve()");
      expect(markdown).toContain("agent: cfAgent()");
      expect(markdown).toContain("Other agent frameworks fit through ordinary APIs");
      expect(markdown).toContain("## API routes and standalone MCP tools");
      expect(markdown).toContain("## Browser tools with WebMCP");
      expect(markdown).toContain("18 provider integration options");
    }
  }
  const source = await readFile("docs/src/app/blog/0.1.0/page.md", "utf8");
  const guides = new Set(
    [...source.matchAll(/https:\/\/farmjs\.dev(\/docs\/[^)#\s]+)/g)].map((match) => match[1]),
  );
  for (const path of guides) await access(`docs/src/app${path}/page.md`);
});

test("blog summarizes MCP composition and links setup and policy details to the docs", async ({
  page,
}) => {
  await page.goto("/blog/0.1.0");
  const prose = page.locator(".blog-prose");
  await expect(prose).not.toContainText("apiMcp(");
  await expect(prose).not.toContainText('"GET /api/projects"');
  // The route file is shown inside the MCP figure, whose full source is kept for Copy and screen readers.
  const route = prose.locator('.blog-figure[data-figure="mcp-code"] [data-figure-source]');
  await expect(route).toHaveCount(1);
  await expect(route).toContainText("// src/app/api/projects/route.ts");
  await expect(route).toContainText('"/api/projects"');
  await expect(route).toContainText('method: "GET"');
  await expect(route).toContainText("middleware: [requireProjectAccess]");
  await expect(
    prose.locator('.blog-figure[data-figure="mcp-code"]').getByRole("button", {
      name: "Copy the full file",
    }),
  ).toBeVisible();
  const config = prose.locator(".blog-code-block").filter({
    hasText: "authorize: async ({ request, tools })",
  });
  await expect(config).toHaveCount(0);
  for (const [name, anchor] of [
    ["composition guide", "declare-tools-in-config"],
    ["result validation guide", "validate-tool-results"],
    ["authorization guide", "authorize-individual-tools"],
  ]) {
    await expect(prose.getByRole("link", { name, exact: true })).toHaveAttribute(
      "href",
      `https://farmjs.dev/docs/plugins/mcp#${anchor}`,
    );
  }
  await expect(prose).toContainText("same allowlist controls discovery and execution");
  await expect(prose).toContainText("Enabling MCP never exposes every route automatically");
  await expect(prose).toContainText("it replaces automatic discovery rather than adding to it");
  const response = await page.request.get("/blog/0.1.0.md");
  expect(response.ok()).toBe(true);
  const markdown = await response.text();
  expect(markdown).toContain("https://farmjs.dev/docs/plugins/mcp#declare-tools-in-config");
  expect(markdown).toContain("https://farmjs.dev/docs/plugins/mcp#validate-tool-results");
  expect(markdown).toContain("https://farmjs.dev/docs/plugins/mcp#authorize-individual-tools");
  expect(markdown).not.toContain("authorize: async ({ request, tools })");
  expect(markdown).not.toContain("apiMcp(");
  expect(markdown).not.toContain('"GET /api/projects"');
});

test("blog enhancements survive client navigation, re-entry, and back/forward without reloads @clipboard", async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await page.evaluate(() => {
    Reflect.set(window, "blogNavigationDocument", true);
    Reflect.set(window, "blogCopyCalls", 0);
    const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (text) => {
      Reflect.set(window, "blogCopyCalls", Reflect.get(window, "blogCopyCalls") + 1);
      return writeText(text);
    };
  });

  // Each page has its own release reel: the index features the 0.2 preview's, and the launch post
  // keeps its own.
  async function checkArtwork(where: "index" | "article") {
    expect(await page.evaluate(() => Reflect.get(window, "blogNavigationDocument"))).toBe(true);
    if (where === "index") {
      await expect(page.locator(".blog-featured > .blog-release-art")).toHaveAttribute(
        "data-motion",
        "running",
      );
    } else {
      // The reel pauses when it scrolls out of view, and the post list sits below the fold, so
      // bring it on screen before asking whether it is running.
      await page.locator(".blog-release-art").scrollIntoViewIfNeeded();
      await expect(page.locator(".blog-release-art")).toHaveAttribute("data-motion", "running");
      await expect(page.locator(".blog-art-reel").first()).toHaveCSS(
        "animation-name",
        "blog-digit-roll",
      );
    }
    expect(
      await page.evaluate(() => {
        const oldArticle = Reflect.get(window, "previousBlogArticle") as HTMLElement | undefined;
        return (
          !oldArticle ||
          (!oldArticle.isConnected &&
            [...oldArticle.querySelectorAll<HTMLButtonElement>(".blog-code-copy")].every(
              (button) => button.hidden && !button.disabled,
            ) &&
            [...oldArticle.querySelectorAll("[data-copy-status]")].every(
              (status) => !status.textContent,
            ))
        );
      }),
    ).toBe(true);
  }

  async function checkArticle() {
    await expect(page).toHaveURL(/\/blog\/0\.1\.0$/);
    await checkArtwork("article");
    await expect(page.locator(".blog-code-copy:visible")).toHaveCount(3);
    const nav = page.locator(".blog-contents-links").first();
    const link = nav.getByRole("link", { name: "Built with Farm.js: Viby" });
    await link.click();
    await expect(link).toHaveAttribute("aria-current", "location");
    await expect(nav).toHaveAttribute("data-highlight-ready", "true");
    const block = page.locator(".blog-code-block").first();
    const calls = await page.evaluate(() => Reflect.get(window, "blogCopyCalls"));
    await block.getByRole("button").click();
    await expect(block.getByRole("status")).toHaveText("Code copied to clipboard.");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      await block.locator("pre > code").textContent(),
    );
    expect(await page.evaluate(() => Reflect.get(window, "blogCopyCalls"))).toBe(calls + 1);
    await page.evaluate(() =>
      Reflect.set(window, "previousBlogArticle", document.querySelector(".blog-reading-grid")),
    );
  }

  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: /Blog/ })
    .click();
  await checkArtwork("index");
  await page.locator('.blog-post-list a[href="/blog/0.1.0"]').click();
  await checkArticle();
  await page.getByRole("link", { name: "All posts", exact: true }).click();
  await checkArtwork("index");
  await page.locator('.blog-post-list a[href="/blog/0.1.0"]').click();
  await checkArticle();
  await page.getByRole("link", { name: "All posts", exact: true }).click();
  await page.goBack();
  await expect(page.locator(".blog-code-copy:visible")).toHaveCount(3);
  await expect(page.locator(".blog-contents-links").first()).toHaveAttribute(
    "data-highlight-ready",
    "true",
  );
  await page.goForward();
  await checkArtwork("index");
  expect(errors).toEqual([]);
});

test("shared artwork rolls down, waves, pauses offscreen, and respects reduced motion", async ({
  page,
}) => {
  for (const [path, digits] of [
    ["/blog/0.1.0", ["0", "1", "0"]],
    ["/blog/0.2", ["0", "2", "0"]],
  ] as const) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    const art = page.locator(".blog-release-art");
    const version = art.locator(".blog-art-version");
    await expect(art).toHaveAttribute("data-motion", "running");
    await expect(version.locator(".blog-art-value")).toHaveText([...digits]);
    await expect(version.locator(".blog-art-dot")).toHaveCount(2);
    const reels = art.locator(".blog-art-reel");
    await expect(reels).toHaveCount(3);
    await expect(reels.first()).toHaveCSS("animation-iteration-count", "1");
    await expect
      .poll(() => reels.last().evaluate((el) => el.getAnimations()[0].playState))
      .toBe("finished");
    const bounds = await version.boundingBox();
    for (const time of [0, 450, 1800]) {
      const offsets = await reels.evaluateAll(
        (elements, elapsed) =>
          elements.map((el) => {
            const animation = el.getAnimations()[0];
            animation.pause();
            animation.currentTime = elapsed;
            return new DOMMatrix(getComputedStyle(el).transform).m42;
          }),
        time,
      );
      if (time < 1800) expect(offsets.every((offset) => offset < 0)).toBe(true);
      else expect(offsets.every((offset) => offset === 0)).toBe(true);
      expect(await version.boundingBox()).toEqual(bounds);
    }
    const row = art.locator(".blog-ascii-row").first();
    await expect(row).toHaveCSS("animation-iteration-count", "infinite");
    const wave = [];
    for (const time of [0, 3000]) {
      wave.push(
        await row.evaluate((el, elapsed) => {
          const animation = el.getAnimations()[0];
          animation.pause();
          animation.currentTime = elapsed;
          return new DOMMatrix(getComputedStyle(el).transform).m41;
        }, time),
      );
    }
    expect(wave[0]).toBeLessThan(0);
    expect(wave[1]).toBeGreaterThan(0);
    const cursor = version.locator(".blog-art-cursor");
    for (const [time, opacity] of [
      [100, "1"],
      [700, "0"],
      [1300, "1"],
    ] as const) {
      await cursor.evaluate((el, elapsed) => {
        const animation = el.getAnimations()[0];
        animation.pause();
        animation.currentTime = elapsed;
      }, time);
      await expect(cursor).toHaveCSS("opacity", opacity);
    }
    // Start with untouched CSS animations for the lifecycle checks. Pausing and
    // seeking above gives WAAPI ownership to those animation objects; Chromium
    // retains them even after the reduced-motion media query removes their CSS.
    await page.goto(path);
    await expect(art).toHaveAttribute("data-motion", "running");
    await expect(row).toHaveCSS("animation-play-state", "running");
    await page.setViewportSize({ width: 1440, height: 400 });
    await page.locator("footer").scrollIntoViewIfNeeded();
    await expect(art).not.toBeInViewport();
    await expect(art).toHaveAttribute("data-motion", "paused");
    await expect(row).toHaveCSS("animation-play-state", "paused");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await art.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    await expect(reels.first()).toHaveCSS("display", "none");
    await expect(version.locator(".blog-art-value").first()).toHaveCSS("visibility", "visible");
  }
});

test("every code block copies exact source and exposes recoverable clipboard failure @clipboard", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/blog/0.1.0");
  const blocks = page.locator(".blog-code-block");
  await expect(blocks).toHaveCount(3);
  for (const block of await blocks.all()) {
    const text = await block.locator("pre > code").textContent();
    const button = block.getByRole("button");
    await expect(button).toBeVisible();
    const bounds = await button.boundingBox();
    await button.click();
    await expect(button).toHaveText("COPIED");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    expect((await button.boundingBox())!.width).toBe(bounds!.width);
    await expect(block.getByRole("status")).toHaveText("Code copied to clipboard.");
  }
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: () => Promise.reject(new Error("denied")),
    });
  });
  const first = blocks.first();
  await first.getByRole("button").click();
  await expect(first.getByRole("button")).toHaveText("RETRY");
  await expect(first.getByRole("status")).toContainText("Could not copy");
  await expect(first.getByRole("button")).toHaveText("COPY");
  await page.evaluate(() => {
    delete (navigator.clipboard as unknown as { writeText?: unknown }).writeText;
  });
  await first.getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(first.getByRole("button")).toHaveText("COPIED");
});

test("blog syntax highlighting is server-rendered and preserves every fenced code sample", async ({
  browser,
  baseURL,
}) => {
  const source = await readFile("docs/src/app/blog/0.1.0/page.md", "utf8");
  const fences = Array.from(source.matchAll(/^```(\w+)\n([\s\S]*?)^```/gm));
  expect(fences).toHaveLength(3);
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto("/blog/0.1.0");
    const blocks = page.locator(".blog-prose pre > code");
    await expect(blocks).toHaveCount(fences.length);
    for (const [index, [, language, code]] of fences.entries()) {
      const block = blocks.nth(index);
      await expect(block).toHaveAttribute("class", `language-${language}`);
      await expect(block).toHaveAttribute("data-highlighted", "true");
      expect(await block.textContent()).toBe(code);
      const colors = await block
        .locator("span")
        .evaluateAll((tokens) => [
          ...new Set(tokens.map((token) => getComputedStyle(token).color)),
        ]);
      expect(colors.length).toBeGreaterThan(1);
    }
    await expect(page.getByRole("link", { name: /Read Markdown/i })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("article sidebar tracks native navigation, reading position, pointer, and keyboard focus", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/blog/0.1.0");
  await expect(page.locator("html")).toHaveCSS("scroll-behavior", "auto");
  const nav = page.locator(".blog-contents-links").first();
  const first = nav.getByRole("link", { name: "What stable means", exact: true });
  const integrations = nav.getByRole("link", { name: "Integrations", exact: true });
  const highlight = nav.locator(".blog-contents-highlight");
  const indicator = nav.locator(".blog-contents-indicator");
  await expect(first).toHaveAttribute("aria-current", "location");
  await expect(nav).toHaveAttribute("data-highlight-ready", "true");
  await integrations.click();
  await expect(integrations).toHaveAttribute("aria-current", "location");
  await expect(page).toHaveURL(/#an-integrations-ecosystem$/);
  await page.locator("#built-with-farm-viby").evaluate((section) => section.scrollIntoView());
  await expect(nav.getByRole("link", { name: "Built with Farm.js: Viby" })).toHaveAttribute(
    "aria-current",
    "location",
  );
  const activeBounds = (await nav
    .getByRole("link", { name: "Built with Farm.js: Viby" })
    .boundingBox())!;
  await expect
    .poll(async () => (await indicator.boundingBox())!.y)
    .toBeCloseTo(activeBounds.y + (activeBounds.height - 18) / 2, 1);
  const markerPosition = await indicator.boundingBox();
  await first.hover();
  await expect
    .poll(async () => (await highlight.boundingBox())!.y)
    .toBe((await first.boundingBox())!.y);
  expect(await indicator.boundingBox()).toEqual(markerPosition);
  await expect(nav.getByRole("link", { name: "Built with Farm.js: Viby" })).toHaveAttribute(
    "aria-current",
    "location",
  );
  // Revisit the named anchor before testing history, so browser-specific
  // manual-scroll restoration policy cannot change the expected destination.
  await integrations.click();
  await expect(integrations).toHaveAttribute("aria-current", "location");
  await first.focus();
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("link", { name: "The app foundation" })).toBeFocused();
  await expect(nav).toHaveAttribute("data-input", "keyboard");
  await expect(highlight).toHaveCSS("transition-duration", "0s");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#the-app-foundation$/);
  await expect(nav.getByRole("link", { name: "The app foundation" })).toHaveAttribute(
    "aria-current",
    "location",
  );
  await page.goBack();
  await expect(page).toHaveURL(/#an-integrations-ecosystem$/);
  await expect(integrations).toHaveAttribute("aria-current", "location");
  await page.goto("/blog/0.1.0#built-with-farm-viby");
  await page.evaluate(() => document.fonts.ready);
  await expect(nav.getByRole("link", { name: "Built with Farm.js: Viby" })).toHaveAttribute(
    "aria-current",
    "location",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.mouse.move(1000, 300);
  await page.mouse.wheel(0, 120);
  await expect(nav).toHaveAttribute("data-input", "scroll");
  await expect(indicator).toHaveCSS("transition-duration", "0.22s");
});

test("article sidebar moves straight to a clicked section while the page scrolls smoothly", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/blog/0.1.0");
  await expect(page.locator("html")).toHaveCSS("scroll-behavior", "smooth");
  const nav = page.locator(".blog-contents-links").first();
  const viby = nav.getByRole("link", { name: "Built with Farm.js: Viby" });
  await expect(nav).toHaveAttribute("data-highlight-ready", "true");
  // Record each section the sidebar marks current, frame by frame, from before the click until the
  // smooth scroll has been still for longer than the sidebar waits before measuring again.
  const marked = page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const links = document.querySelector(".blog-contents-links")!;
        const seen: string[] = [];
        let lastY = scrollY;
        let moved = false;
        let stillFrames = 0;
        function frame() {
          const current = links.querySelector('[aria-current="location"]')?.getAttribute("href");
          if (current && seen.at(-1) !== current) seen.push(current);
          if (scrollY !== lastY) moved = true;
          stillFrames = scrollY === lastY ? stillFrames + 1 : 0;
          lastY = scrollY;
          if (moved && stillFrames >= 45) resolve(seen);
          else requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      }),
  );
  await viby.click();
  expect(await marked).toEqual(["#what-stable-means", "#built-with-farm-viby"]);
  await expect(page).toHaveURL(/#built-with-farm-viby$/);
  await expect(viby).toHaveAttribute("aria-current", "location");
});

test("article figures keep their height when they hydrate", async ({ page }) => {
  // Growing then would move every section below, away from where a followed link is scrolling to.
  const figures = page.locator(".blog-figure");
  const heights = () =>
    figures.evaluateAll((all) => all.map((figure) => figure.getBoundingClientRect().height));
  await page.route("**/*.js", (route) => route.abort());
  await page.goto("/blog/0.1.0");
  await page.evaluate(() => document.fonts.ready);
  const served = await heights();
  expect(served.length).toBeGreaterThan(0);
  await expect(figures.first()).not.toHaveAttribute("data-ready", "");
  await expect(figures.first().locator(".bf-controls")).toBeHidden();

  await page.unroute("**/*.js");
  await page.reload();
  await page.evaluate(() => document.fonts.ready);
  for (const figure of await figures.all()) await expect(figure).toHaveAttribute("data-ready", "");
  await expect(figures.first().locator(".bf-controls")).toBeVisible();
  expect(await heights()).toEqual(served);
});

test("agents page connects the blog, planned capabilities, and Markdown", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Exercise navigation away from the article while its isolated roots are still hydrating.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.goto("/blog/0.1.0");
  await page.evaluate(() => {
    (window as Window & { __agentsNavigation?: boolean }).__agentsNavigation = true;
  });
  await page.getByRole("link", { name: "Explore agent infrastructure", exact: true }).click();
  await expect(page).toHaveURL(/\/agents$/);
  expect(
    await page.evaluate(
      () => (window as Window & { __agentsNavigation?: boolean }).__agentsNavigation,
    ),
  ).toBe(true);
  await expect(page).toHaveTitle("Agent infrastructure — Farm.js");
  await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName(
    "Deploy agents Connect your tools.",
  );
  await expect(page.getByText("Coming soon", { exact: true })).toHaveCount(0);
  await expect(page.locator(".agents-capabilities article")).toHaveCount(4);
  await expect(page.locator(".agents-capabilities")).toContainText("Deploy MCP servers");
  await expect(page.locator(".agents-capabilities")).toContainText(
    "compatible agents talk to your app",
  );
  await expect(page.locator("#agents-now-title")).toHaveAccessibleName(
    "Agent-ready. One config block.",
  );
  const shipped = page.locator(".agents-now article");
  await expect(shipped).toHaveCount(4);
  await expect(shipped.getByText("[ Experimental ]")).toHaveCount(2);
  await expect(shipped.getByRole("link", { name: /Markdown mirrors/ })).toHaveAttribute(
    "href",
    "/docs/markdown",
  );
  await expect(shipped.getByRole("link", { name: /WebMCP plugin/ })).toHaveAttribute(
    "href",
    "/docs/plugins/webmcp",
  );
  await expect(page.locator(".agents-availability")).toContainText("not part of Farm.js v0.1.0");
  await expect(
    page
      .getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: /Agents/ }),
  ).toHaveAttribute("aria-current", "page");
  expect(
    await page
      .getByRole("navigation", { name: "Primary navigation" })
      .locator(".truncate")
      .evaluateAll((labels) => labels.every((label) => label.scrollWidth <= label.clientWidth)),
  ).toBe(true);
  // Pick the agents page's section link by its anchor, not by its text alone.
  await page
    .getByRole("link", { name: "Read the announcement", exact: true })
    .and(page.locator('[href$="#agent-infrastructure"]'))
    .click();
  await expect(page).toHaveURL(/\/blog\/0\.1\.0#agent-infrastructure$/);
  await expect(
    page.getByRole("link", { name: "Explore agent infrastructure", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/agents$/);
  const mirror = await page.request.get("/agents.md");
  expect(mirror.ok()).toBe(true);
  expect(await mirror.text()).toContain("# Agent infrastructure");
  expect(await mirror.text()).toContain("planned capabilities");
  expect(await mirror.text()).toContain("## Agent-ready with one config block");
  expect(errors).toEqual([]);
});

test("agents ASCII motion starts in view after navigation, pauses offscreen, and respects reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/blog");
  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: /Agents/ })
    .click();
  const art = page.locator(".agent-artwork");
  await expect(art).toHaveAttribute("aria-hidden", "true");
  // The concept artwork now sits below the available-today cards, not in the
  // hero. It should stay paused until it is scrolled into the viewport.
  await expect(art).not.toBeInViewport();
  await expect(art).toHaveAttribute("data-motion", "paused");
  await art.scrollIntoViewIfNeeded();
  await expect(art).toBeInViewport();
  await expect(art).toHaveAttribute("data-motion", "running");
  await expect(art.locator(".agent-ascii-row")).toHaveCount(54);
  const row = art.locator(".agent-ascii-row").first();
  await expect(row).toHaveCSS("animation-play-state", "running");
  await expect(row).toHaveCSS("animation-name", "agent-mesh-breathe");
  await expect(row).toHaveCSS("transform", "none");
  // Establish actual non-intersection before testing the pause state, even
  // when the viewport would otherwise retain part of the artwork at the bottom.
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.locator("footer").scrollIntoViewIfNeeded();
  await expect(art).not.toBeInViewport();
  await expect(art).toHaveAttribute("data-motion", "paused");
  await expect(row).toHaveCSS("animation-play-state", "paused");
  await art.scrollIntoViewIfNeeded();
  await expect(art).toHaveAttribute("data-motion", "running");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(row).toHaveCSS("animation-name", "none");
});

test("blog and agents omit removed illustrations after navigation", async ({ page }) => {
  await page.goto("/blog/0.1.0");
  await expect(page.locator("[data-story], .farm-story, .agents-illustration")).toHaveCount(0);
  await expect(page.locator(".blog-code-copy:visible")).toHaveCount(3);
  await expect(
    page.getByRole("heading", { name: "Typed content collections", exact: true }),
  ).toHaveCount(1);
  await expect(page.locator(".blog-prose")).toContainText("instance: stripeClient");
  await page.getByRole("link", { name: "Explore agent infrastructure", exact: true }).click();
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.locator("[data-story], .farm-story, .agents-illustration")).toHaveCount(0);
  await expect(page.locator(".agents-cta-start")).toHaveAttribute("href", "https://app.farmjs.dev");
  await expect(page.locator(".agents-cta-prompt")).toHaveCount(1);
  await expect(page.locator(".agents-capabilities article")).toHaveCount(4);
  expect(
    await page
      .locator(".agents-capabilities")
      .evaluate((element) =>
        element.parentElement?.nextElementSibling?.classList.contains("agents-open-web"),
      ),
  ).toBe(true);
  await page.goBack();
  await expect(page).toHaveURL(/\/blog\/0\.1\.0(?:#.*)?$/);
  await expect(page.locator("[data-story], .farm-story")).toHaveCount(0);
  await expect(page.locator(".blog-code-copy:visible")).toHaveCount(3);
});

test("agent hero stays typographic", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/agents");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("Deploy agentsConnect your tools.");
  await expect(
    page.locator("[data-letter-title], [data-letter-reel], [data-title-replay]"),
  ).toHaveCount(0);
  expect(await title.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(
    0,
  );
  expect(await title.evaluate((element) => getComputedStyle(element).fontFamily)).not.toMatch(
    /mono/i,
  );
});

test("blog without illustrations remains readable on mobile and without JavaScript", async ({
  browser,
  baseURL,
}) => {
  for (const javaScriptEnabled of [true, false]) {
    const context = await browser.newContext({
      baseURL,
      javaScriptEnabled,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    try {
      await page.goto("/blog/0.1.0");
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(page.locator("[data-story], .farm-story")).toHaveCount(0);
        await expect(
          page.getByRole("heading", { name: "Bring your SDK, keep typed callers", exact: true }),
        ).toHaveCount(1);
        await expect(page.locator(".blog-code-block")).toHaveCount(3);
        await expect(page.locator(".blog-code-copy:visible")).toHaveCount(
          javaScriptEnabled ? 3 : 0,
        );
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      }
    } finally {
      await context.close();
    }
  }
});

test("agents page stays readable on mobile and without JavaScript @clipboard", async ({
  browser,
  baseURL,
}) => {
  for (const javaScriptEnabled of [true, false]) {
    const context = await browser.newContext({
      baseURL,
      javaScriptEnabled,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    try {
      await page.goto("/agents");
      const start = page.locator(".agents-cta-start");
      const prompt = page.locator(".agents-cta-prompt");
      await expect(page.locator('input[type="email"], [data-agent-waitlist-root]')).toHaveCount(0);
      await expect(start).toHaveAttribute("href", "https://app.farmjs.dev");
      await expect(prompt).toBeVisible();
      if (javaScriptEnabled) {
        await expect(prompt).toHaveAttribute("data-sw-state", "on");
        await prompt.evaluate((button) => {
          button.dataset.swState = "press";
        });
        await prompt.hover();
        await expect(prompt).toHaveCSS("background-color", "rgb(31, 31, 31)");
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        const idleWidth = (await prompt.boundingBox())!.width;
        await prompt.click();
        await expect(prompt).toHaveAttribute("data-state", "copied");
        await expect(prompt).toHaveAccessibleName("Prompt copied");
        expect((await prompt.boundingBox())!.width).toBe(idleWidth);
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        expect(copied).toContain("https://farmjs.dev/skill.md");
        expect(copied).toContain("npx farm login");
        expect(copied).toContain("https://farmjs.dev/docs/preview.md");
      }
      for (const width of [320, 390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.locator(".agent-ascii-row").first()).toHaveCSS("animation-name", "none");
        // Keep the landing-page composition: a full-width hero above the ASCII
        // artwork, and two roomy feature columns (one on small screens).
        const hero = await page.locator(".agents-hero-copy").boundingBox();
        const art = await page.locator(".agent-artwork").boundingBox();
        expect(art!.y).toBeGreaterThanOrEqual(hero!.y + hero!.height);
        await expect(page.locator(".agent-artwork")).toHaveCSS("border-top-width", "1px");
        await expect(page.locator(".agent-artwork")).toHaveCSS("border-top-style", "solid");
        const mesh = await page.locator(".agent-ascii-row").first().boundingBox();
        expect(mesh!.x).toBeLessThanOrEqual(art!.x);
        expect(mesh!.x + mesh!.width).toBeGreaterThanOrEqual(art!.x + art!.width);
        const features = await page.locator(".agents-capabilities article").evaluateAll((items) =>
          items.map((item) => {
            const { x, y, width } = item.getBoundingClientRect();
            return { x, y, width };
          }),
        );
        if (width > 600) {
          expect(features[1].y).toBe(features[0].y);
          expect(features[2].x).toBe(features[0].x);
          expect(features[2].y).toBeGreaterThan(features[0].y);
        } else {
          expect(features[1].x).toBe(features[0].x);
          expect(features[1].y).toBeGreaterThan(features[0].y);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        for (const control of [start, prompt]) {
          const box = await control.boundingBox();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        }
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await page.locator("summary").filter({ hasText: "Open navigation" }).click();
      await expect(
        page
          .getByRole("navigation", { name: "Mobile navigation" })
          .getByRole("link", { name: /Agents/ }),
      ).toHaveAttribute("aria-current", "page");
    } finally {
      await context.close();
    }
  }
});

test("home keeps its agents link usable without JavaScript", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  const page = await context.newPage();
  try {
    await page.goto("/");
    const agents = page.locator(".farm-hero-tag");
    await expect(agents).toHaveAccessibleName("Agent infrastructure");
    await expect(agents).toHaveAttribute("href", "/agents");
    await expect(agents).toHaveCSS("border-top-style", "solid");
    await expect(page.locator(".farm-hero-swap")).not.toHaveAttribute("tabindex");
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(agents).toBeVisible();
      const box = await agents.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      const titleLine = page.locator(".farm-hero-swap").locator("..");
      expect(await titleLine.evaluate((line) => line.scrollWidth <= line.clientWidth + 1)).toBe(
        true,
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  } finally {
    await context.close();
  }

  const animatedContext = await browser.newContext({
    baseURL,
    reducedMotion: "no-preference",
  });
  const animatedPage = await animatedContext.newPage();
  try {
    await animatedPage.goto("/");
    const animatedAgents = animatedPage.locator(".farm-hero-tag");
    await expect(animatedAgents).toHaveAttribute("data-sw-state", "target", { timeout: 10_000 });
    await expect(animatedAgents).toHaveCSS("border-top-style", "dashed");
  } finally {
    await animatedContext.close();
  }
});

// Figure panels are fixed boxes and their type has a legibility floor, so a layout without room
// for its text spills out of its boxes. Without JavaScript each figure shows its final frame.
for (const width of [280, 320, 345, 360, 1440]) {
  test(`blog and home page figures keep their text inside their boxes at ${width}px`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width, height: 900 },
      javaScriptEnabled: false,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    try {
      for (const pathname of [
        "/blog/0.1.0",
        "/blog/0.2",
        "/blog/agent-native",
        "/blog/web-to-native",
        "/blog/native-internals",
        "/blog/agent-markdown-scan",
        "/blog/bring-your-own-renderer",
        // The index is left out: its pinned 0.2 card shows the release art, which has no panels.
        "/blog/rust-and-go-routes",
        "/",
      ]) {
        await page.goto(pathname);
        await page.evaluate(() => document.fonts.ready);
        const panels = page.locator(".blog-figure[data-figure] .bf-stage .bf-panel");
        expect(await panels.count()).toBeGreaterThan(0);
        const spills = await panels.evaluateAll((elements) =>
          elements.flatMap((panel) => {
            if (!panel.getClientRects().length) return [];
            const box = panel.getBoundingClientRect();
            const range = document.createRange();
            const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
            let right = 0;
            let bottom = 0;
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              if (!node.textContent?.trim()) continue;
              range.selectNodeContents(node);
              for (const rect of range.getClientRects()) {
                right = Math.max(right, rect.right - box.right);
                bottom = Math.max(bottom, rect.bottom - box.bottom);
              }
            }
            const body = panel.querySelector(".bf-body");
            const clipped = body ? body.scrollWidth - body.clientWidth : 0;
            if (right <= 0.5 && bottom <= 0.5 && clipped <= 0.5) return [];
            const figure = panel.closest<HTMLElement>("[data-figure]")!.dataset.figure;
            return [`${figure} ${(panel as HTMLElement).dataset.panel}`];
          }),
        );
        expect(spills, pathname).toEqual([]);
      }
    } finally {
      await context.close();
    }
  });
}

// A post figure wider than a phone scrolls sideways inside itself; its caption must stay in view.
test("blog figure captions stay in view while their figures scroll sideways", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 900 },
    javaScriptEnabled: false,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  try {
    let scrolled = 0;
    for (const pathname of [
      "/blog/0.1.0",
      "/blog/agent-native",
      "/blog/web-to-native",
      "/blog/native-internals",
      "/blog/agent-markdown-scan",
      "/blog/bring-your-own-renderer",
    ]) {
      await page.goto(pathname);
      const result = await page
        .locator(".blog-figure:not(.blog-figure--fit)")
        .evaluateAll((figures) => {
          const hidden: string[] = [];
          let count = 0;
          for (const figure of figures as HTMLElement[]) {
            const caption = figure.querySelector("figcaption");
            if (!caption || figure.scrollWidth <= figure.clientWidth) continue;
            count += 1;
            figure.scrollLeft = figure.scrollWidth;
            const box = figure.getBoundingClientRect();
            const rect = caption.getBoundingClientRect();
            if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5) {
              hidden.push(figure.dataset.figure ?? "");
            }
          }
          return { count, hidden };
        });
      scrolled += result.count;
      expect(result.hidden, pathname).toEqual([]);
    }
    expect(scrolled).toBeGreaterThan(0);
  } finally {
    await context.close();
  }
});

for (const width of [320, 390, 768]) {
  test(`blog navigation and reading stay usable at ${width}px without JavaScript`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width, height: 844 },
      javaScriptEnabled: false,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    try {
      await page.goto("/blog");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      // The featured card's artwork renders without script and stays inside the card.
      expect(
        await page
          .locator(".blog-featured > .blog-release-art")
          .first()
          .evaluate((stage) => {
            const art = stage.getBoundingClientRect();
            const card = stage.closest(".blog-featured")!.getBoundingClientRect();
            return art.left >= card.left - 1 && art.right <= card.right + 1;
          }),
      ).toBe(true);
      const byline = await page.locator(".blog-featured-bottom .blog-author").boundingBox();
      const action = await page.locator(".blog-read-link").boundingBox();
      expect(byline).not.toBeNull();
      expect(action).not.toBeNull();
      expect(
        action!.x >= byline!.x + byline!.width || action!.y >= byline!.y + byline!.height,
      ).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.locator('.blog-post-list a[href="/blog/0.1.0"]').click();
      await expect(page).toHaveURL(/\/blog\/0\.1\.0$/);
      await expect(page.locator(".blog-breadcrumb")).toHaveCSS("height", "52px");
      await expect(page.getByRole("link", { name: "All posts", exact: true })).toHaveCSS(
        "height",
        "44px",
      );
      await expect(page.locator(".blog-code-copy:visible")).toHaveCount(0);
      await expect(page.locator("[data-agent-waitlist-root]")).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "Explore agent infrastructure", exact: true }),
      ).toHaveAttribute("href", "/agents");
      await page.locator(".blog-mobile-contents summary").click();
      await page
        .locator(".blog-mobile-contents")
        .getByRole("link", { name: "Try it", exact: true })
        .click();
      await expect(page).toHaveURL(/#try-it$/);
      await expect(
        page.getByRole("heading", { level: 2, name: "Try it", exact: true }),
      ).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(
        await page
          .locator(".blog-prose pre:not([data-figure-source])")
          .evaluateAll((blocks) =>
            blocks.every((block) => getComputedStyle(block).overflowX === "auto"),
          ),
      ).toBe(true);
      await page.locator("summary").filter({ hasText: "Open navigation" }).click();
      await page
        .getByRole("navigation", { name: "Mobile navigation" })
        .getByRole("link", { name: /Blog/ })
        .click();
      await expect(page).toHaveURL(/\/blog$/);
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator("#blog-content")).toBeFocused();
    } finally {
      await context.close();
    }
  });
}
