import { expect, test, type Page } from "@playwright/test";

// /prefetch-e2e/static has no client component, so its Links never hydrate. The router prefetches
// them from the mode each Link writes into its HTML.

/** Paths the router prefetched: dev page data (`/__farm/page-data?path=`), or production HTML. */
function trackPrefetches(page: Page): string[] {
  const prefetched: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") return;
    const url = new URL(request.url());
    if (url.pathname === "/__farm/page-data") {
      prefetched.push(url.searchParams.get("path") ?? "");
    } else if (request.resourceType() === "fetch") {
      prefetched.push(url.pathname + url.search);
    }
  });
  return prefetched;
}

async function openStaticPage(page: Page) {
  await page.goto("/prefetch-e2e/static");
  await expect.poll(() => page.evaluate(() => !!(window as any).__FARM_SPA_ROUTER__)).toBe(true);
  // The page is server HTML only: nothing on it hydrates.
  expect(await page.evaluate(() => (window as any).__FARM_HYDRATED__ === true)).toBe(false);
}

test.describe("Link prefetch on a page that does not hydrate", () => {
  test("skips the current page in the viewport but honors a new query and explicit prefetch", async ({
    page,
  }) => {
    const prefetched = trackPrefetches(page);
    await openStaticPage(page);
    const current = new URL(page.url()).pathname;
    await page.getByTestId("static-viewport").evaluate((template) => {
      const nav = document.createElement("nav");
      for (const suffix of ["", "#title", "?tab=other"]) {
        const link = template.cloneNode(true) as HTMLAnchorElement;
        link.removeAttribute("data-testid");
        link.href = location.pathname + suffix;
        nav.append(link);
      }
      document.body.prepend(nav);
    });

    // The changed query enters the viewport last, after both links to the current page.
    await expect.poll(() => prefetched.includes(current + "?tab=other")).toBe(true);
    expect(prefetched).not.toContain(current);
    await page.evaluate(() => (window as any).__FARM_SPA_ROUTER__.prefetch(location.pathname));
    await expect.poll(() => prefetched.filter((path) => path === current)).toHaveLength(1);
  });

  test("prefetches only the same-tab link and leaves downloads and new tabs to the browser", async ({
    page,
  }) => {
    const prefetched = trackPrefetches(page);
    await openStaticPage(page);
    await page.getByTestId("static-viewport").evaluate((template) => {
      const nav = document.createElement("nav");
      for (const kind of ["download", "tab", "self"]) {
        const link = template.cloneNode(true) as HTMLAnchorElement;
        link.href = "/about?static=" + kind;
        link.dataset.testid = kind;
        if (kind === "download") link.download = "about.html";
        else link.target = kind === "tab" ? "_blank" : "_self";
        nav.append(link);
      }
      document.body.prepend(nav);
    });

    // All three enter the viewport together. The last link confirms the observer ran.
    await expect.poll(() => prefetched.includes("/about?static=self")).toBe(true);
    expect(prefetched).not.toContain("/about?static=download");
    expect(prefetched).not.toContain("/about?static=tab");

    const download = page.waitForEvent("download");
    await page.getByTestId("download").click();
    expect((await download).suggestedFilename()).toBe("about.html");
    const popup = page.waitForEvent("popup");
    await page.getByTestId("tab").click();
    const report = await popup;
    await expect(report).toHaveURL(/\/about\?static=tab$/);
    await report.close();
    await expect(page).toHaveURL(/\/prefetch-e2e\/static$/);
  });

  test("drops a stale viewport request and uses the new href on the next entry", async ({
    page,
  }) => {
    const prefetched = trackPrefetches(page);
    await openStaticPage(page);
    await expect.poll(() => prefetched.includes("/about?static=render")).toBe(true);
    const link = page.getByTestId("static-viewport");
    await link.evaluate((anchor) => {
      const control = anchor.cloneNode(true) as HTMLAnchorElement;
      control.removeAttribute("data-testid");
      control.href = "/about?static=control";
      anchor.after(control);
      anchor.setAttribute("href", "/about?static=replacement");
    });
    await link.scrollIntoViewIfNeeded();
    await expect.poll(() => prefetched.includes("/about?static=control")).toBe(true);
    expect(prefetched).not.toContain("/about?static=viewport");
    expect(prefetched).not.toContain("/about?static=replacement");
    await page.getByTestId("static-home").scrollIntoViewIfNeeded();
    await expect(link).not.toBeInViewport();
    await link.scrollIntoViewIfNeeded();
    await expect.poll(() => prefetched.includes("/about?static=replacement")).toBe(true);
    expect(prefetched).not.toContain("/about?static=viewport");
  });

  test("waits for fresh intent when a hover handler changes the destination", async ({ page }) => {
    const prefetched = trackPrefetches(page);
    await openStaticPage(page);
    await expect.poll(() => prefetched.includes("/about?static=render")).toBe(true);
    const link = page.getByTestId("static-intent");
    await link.evaluate((anchor) => {
      anchor.setAttribute("data-farm-prefetch-delay", "0");
      const control = anchor.cloneNode(true) as HTMLAnchorElement;
      control.dataset.testid = "control";
      control.href = "/about?static=control";
      anchor.after(control);
      anchor.addEventListener(
        "mouseover",
        () => {
          anchor.setAttribute("href", "/about?static=replacement");
          // This focus schedules a second timer after the original hover.
          control.focus();
        },
        { once: true },
      );
    });

    await link.hover();
    await expect.poll(() => prefetched.includes("/about?static=control")).toBe(true);
    expect(prefetched).not.toContain("/about?static=intent");
    expect(prefetched).not.toContain("/about?static=replacement");

    await page.getByTestId("control").hover();
    await link.hover();
    await expect.poll(() => prefetched.includes("/about?static=replacement")).toBe(true);
  });

  test("follows each Link's mode", async ({ page }) => {
    const prefetched = trackPrefetches(page);
    await openStaticPage(page);

    await expect.poll(() => prefetched.includes("/about?static=render")).toBe(true);
    expect(prefetched).not.toContain("/about?static=intent");
    expect(prefetched).not.toContain("/about?static=viewport");

    // The none link is hovered first and has the same delay, so it would be in by now.
    await page.getByTestId("static-none").hover();
    await page.getByTestId("static-intent").hover();
    await expect.poll(() => prefetched.includes("/about?static=intent")).toBe(true);
    expect(prefetched).not.toContain("/about?static=none");

    await page.getByTestId("static-viewport").scrollIntoViewIfNeeded();
    await expect.poll(() => prefetched.includes("/about?static=viewport")).toBe(true);
  });

  test("prefetches the Links of a page a client navigation brings in", async ({ page }) => {
    const prefetched = trackPrefetches(page);
    await openStaticPage(page);
    await page.evaluate(() => ((window as any).__farmSameDocument = true));

    await page.getByTestId("static-home").click();
    await expect(page).toHaveURL(/\/$/);
    expect(await page.evaluate(() => (window as any).__farmSameDocument)).toBe(true);
    // The home page's Links use the default mode, intent and viewport, and are in view.
    await expect.poll(() => prefetched.includes("/contact")).toBe(true);
  });

  test("a hydrated Link still makes one request per prefetch", async ({ page }) => {
    const prefetched = trackPrefetches(page);
    await page.goto("/prefetch-e2e");
    await expect(page.getByTestId("hydrated")).toHaveText("yes");
    const count = (path: string) => prefetched.filter((entry) => entry === path).length;

    // Both the Link and the document handler see this hover.
    await page.getByTestId("link-intent").hover();
    await expect.poll(() => count("/about?mode=intent")).toBe(1);
    // A later link with the same delay: once it is in, a duplicate of the first would be too.
    await page.getByTestId("link-hover-legacy").hover();
    await expect.poll(() => count("/about?mode=hover-legacy")).toBe(1);
    expect(count("/about?mode=intent")).toBe(1);
  });
});
