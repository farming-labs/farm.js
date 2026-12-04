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

/** Click a nav link without Playwright scrolling it into view first. */
async function clickNav(page: Page, href: string, title: string) {
  await page.evaluate((target) => {
    document.querySelector<HTMLAnchorElement>(`nav a[href="${target}"]`)!.click();
  }, href);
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
  // Let the click fall out of the 500 ms recent-input window, then shift the
  // layout so /about has a CLS entry to report.
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.height = "600px";
    probe.textContent = "web-vitals shift probe";
    document.body.prepend(probe);
  });
  await page.waitForTimeout(500);

  // router.refresh() re-renders the same URL: it must not split the /about
  // page view into two reports.
  await page.evaluate(() => (window as any).__FARM_SPA_ROUTER__.refresh());
  await page.waitForTimeout(500);

  await clickNav(page, "/", "Home | Farm.js");
  await expect
    .poll(async () => (await mine()).filter((report) => report.route === "/about"))
    .toHaveLength(1);
  const aboutReport = (await mine()).find((report) => report.route === "/about")!;
  expect(aboutReport.cls).toBeGreaterThan(0);
  // LCP and TTFB belong to the first-loaded page only.
  expect(aboutReport.lcp).toBeUndefined();
  expect(aboutReport.ttfb).toBeUndefined();
});
