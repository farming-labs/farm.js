import { expect, test, type Page } from "@playwright/test";

// Runs against `farm dev` (the SPA router) and the production build (the generated HTML router).
// The fixture app registers webVitals({ endpoint: "/api/vitals" }); the route
// stores every report it receives so this spec can read them back.

async function getReports(page: Page) {
  return page.evaluate(async () => {
    const res = await fetch("/api/vitals");
    return (await res.json()) as Array<Record<string, unknown>>;
  });
}

/**
 * Click a nav link, waiting for it to be back in the DOM first.
 *
 * `router.refresh()` (and any client navigation) tears the page down and
 * rebuilds it: the router unmounts the React roots and replaces `#root`'s
 * children, and on a render error it falls back to a full document load.
 * A one-shot `document.querySelector(...).click()` inside `page.evaluate`
 * therefore races the rebuild — it threw `Cannot read properties of null`
 * when the nav had not re-attached yet. A locator click auto-waits for the
 * link to be attached and visible, so the click lands after the rebuild.
 * Scrolling into view is a non-issue here: this spec asserts no scroll
 * position, and the nav sits at the top of the page.
 */
async function clickNav(page: Page, href: string, title: string) {
  await page.locator(`nav a[href="${href}"]`).click();
  await expect(page).toHaveTitle(title);
}

test("reports web vitals per route to /api/vitals", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => !!(window as any).__FARM_SPA_ROUTER__)).toBe(true);
  // Wait for the first paint: the home heading is the largest content on
  // the page, so once it is visible the first contentful paint has
  // happened and the plugin's LCP observer has the entry.
  await expect(page.getByRole("heading", { level: 1, name: /Welcome to Farm\.js/ })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        performance
          .getEntriesByType("paint")
          .some((entry) => entry.name === "first-contentful-paint"),
      ),
    )
    .toBe(true);
  // Reports from earlier specs share the dev server's in-memory store.
  const baseline = (await getReports(page)).length;
  const mine = async () => (await getReports(page)).slice(baseline);

  // Hiding the page flushes the initial batch without any navigation.
  // The batch is the assertion point for LCP: LCP entries are
  // observer-only (a PerformanceObserver receives them, but
  // performance.getEntriesByType("largest-contentful-paint") stays empty),
  // so the flushed report — not the timeline — proves the plugin saw it.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect
    .poll(async () => (await mine()).filter((report) => report.route === "/"))
    .toHaveLength(1);
  const homeReport = (await mine()).find((report) => report.route === "/")!;
  expect(homeReport.ttfb).toBeGreaterThan(0);
  expect(homeReport.lcp).toBeGreaterThan(0);

  await clickNav(page, "/about", "About | Farm.js");
  // Wait for the /about page to render, then let the click fall out of the
  // 500 ms recent-input window — shifts inside it don't count toward CLS, so
  // the gap is a time rule, not a readiness wait — before shifting the
  // layout so /about has a CLS entry to report.
  await expect(page.getByRole("heading", { level: 1, name: /About/ })).toBeVisible();
  await page.waitForTimeout(600);
  // The probe lives inside the page content, not on document.body outside
  // the app root: it shifts the page's own layout, and the refresh below
  // re-renders the page from the server.
  //
  // Install an in-page observer before shifting the layout: like LCP,
  // layout-shift entries are observer-only in Chrome — they never appear
  // in performance.getEntriesByType("layout-shift") — so the readiness
  // check must observe them, not poll the timeline.
  await page.evaluate(() => {
    (window as any).__webVitalsShiftSeen = false;
    new PerformanceObserver((list) => {
      if (list.getEntries().length > 0) (window as any).__webVitalsShiftSeen = true;
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.height = "600px";
    probe.textContent = "web-vitals shift probe";
    document.querySelector("#__farm_page__")?.prepend(probe);
  });
  // Wait until the shift has actually been observed: the entry is the
  // precondition for /about to report a CLS value.
  await expect.poll(() => page.evaluate(() => (window as any).__webVitalsShiftSeen)).toBe(true);

  // router.refresh() re-renders the same URL: it must not split the /about
  // page view into two reports. The click below waits for the nav link to be
  // back in the DOM, which is the readiness check for the rebuild.
  await page.evaluate(() => (window as any).__FARM_SPA_ROUTER__.refresh());

  await clickNav(page, "/", "Home | Farm.js");
  await expect
    .poll(async () => (await mine()).filter((report) => report.route === "/about"))
    .toHaveLength(1);
  const aboutReport = (await mine()).find((report) => report.route === "/about")!;
  expect(aboutReport.cls).toBeGreaterThan(0);
  // LCP and TTFB belong to the first-loaded page only.
  expect(aboutReport.lcp).toBeUndefined();
  expect(aboutReport.ttfb).toBeUndefined();

  // The home page view keeps one id across its reports: the hidden flush
  // above and the flush on the navigation to /about are the same view, so a
  // later report for it replaces the earlier one. Whether the click that
  // started the navigation produced an observed event entry (and so a
  // second home report) depends on its duration clearing the 40 ms
  // threshold, so only the shared id is asserted, not the count.
  const homeReports = (await mine()).filter((report) => report.route === "/");
  expect(homeReports.length).toBeGreaterThanOrEqual(1);
  expect(new Set(homeReports.map((report) => report.pageViewId)).size).toBe(1);
  expect(aboutReport.pageViewId).not.toBe(homeReports[0].pageViewId);
});
