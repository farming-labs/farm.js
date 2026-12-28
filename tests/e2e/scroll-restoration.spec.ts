import { expect, test, type Page } from "@playwright/test";

// Runs against `farm dev` (the SPA router) and the production build (the generated HTML router).

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Click a nav link without Playwright scrolling it into view first. */
async function clickNav(page: Page, href: string, title: string) {
  await page.evaluate((target) => {
    document.querySelector<HTMLAnchorElement>(`nav a[href="${target}"]`)!.click();
  }, href);
  await expect(page).toHaveTitle(title);
}

test("back and forward restore each page's own scroll position", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => !!(window as any).__FARM_SPA_ROUTER__)).toBe(true);
  // The root element survives client navigations, so every page stays tall enough to scroll.
  await page.evaluate(() => {
    document.documentElement.style.minHeight = "6000px";
  });

  await page.evaluate(() => window.scrollTo(0, 1200));
  await clickNav(page, "/about", "About | Farm.js");
  await expect.poll(() => scrollY(page)).toBe(0);

  await page.evaluate(() => window.scrollTo(0, 300));
  await page.goBack();
  await expect(page).toHaveTitle("Home | Farm.js");
  await expect.poll(() => scrollY(page)).toBe(1200);

  await page.goForward();
  await expect(page).toHaveTitle("About | Farm.js");
  await expect.poll(() => scrollY(page)).toBe(300);
});

test("back and forward restore each visit when the same URL is in history twice", async ({
  page,
}) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => !!(window as any).__FARM_SPA_ROUTER__)).toBe(true);
  await page.evaluate(() => {
    document.documentElement.style.minHeight = "6000px";
  });

  await page.evaluate(() => window.scrollTo(0, 1500));
  await clickNav(page, "/about", "About | Farm.js");
  await expect.poll(() => scrollY(page)).toBe(0);
  await clickNav(page, "/", "Home | Farm.js");
  await expect.poll(() => scrollY(page)).toBe(0);
  await page.evaluate(() => window.scrollTo(0, 300));

  // Two quick steps each way: the second starts before the first has settled.
  await page.goBack();
  await expect(page).toHaveTitle("About | Farm.js");
  await page.goBack();
  await expect(page).toHaveTitle("Home | Farm.js");
  await expect.poll(() => scrollY(page)).toBe(1500);

  await page.goForward();
  await expect(page).toHaveTitle("About | Farm.js");
  await page.goForward();
  await expect(page).toHaveTitle("Home | Farm.js");
  await expect.poll(() => scrollY(page)).toBe(300);
});

test("back before the client has loaded shows the previous page, where it was", async ({
  page,
}) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => !!(window as any).__FARM_SPA_ROUTER__)).toBe(true);
  await page.evaluate(() => {
    document.documentElement.style.minHeight = "6000px";
    window.scrollTo(0, 200);
  });
  await clickNav(page, "/about", "About | Farm.js");
  await expect.poll(() => scrollY(page)).toBe(0);

  // Load the page again on a slow connection: it is there before its scripts are.
  let release = () => {};
  const scripts = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() === "script") await scripts;
    await route.continue();
  });
  await page.reload({ waitUntil: "commit" });
  await expect(page).toHaveTitle("About | Farm.js");
  await page.evaluate(() => history.back());
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  release();
  await expect(page).toHaveTitle("Home | Farm.js");
  await expect.poll(() => scrollY(page)).toBe(200);
});

test("a link scrolls to its fragment each time it is clicked", async ({ page }) => {
  await page.goto("/about");
  await expect.poll(() => page.evaluate(() => !!(window as any).__FARM_SPA_ROUTER__)).toBe(true);
  await page.evaluate(() => {
    document.documentElement.style.minHeight = "6000px";
    const target = document.createElement("h2");
    target.id = "far";
    target.style.cssText = "position: absolute; top: 3000px";
    document.body.append(target);
  });
  const follow = (href: string) =>
    page.evaluate((href) => {
      const anchor = document.createElement("a");
      anchor.href = href;
      document.body.append(anchor);
      anchor.click();
    }, href);
  const entries = await page.evaluate(() => history.length);

  for (let click = 0; click < 2; click += 1) {
    await page.evaluate(() => window.scrollTo(0, 500));
    await follow("/about#far");
    await expect.poll(() => scrollY(page)).toBe(3000);
  }
  expect(await page.evaluate(() => history.length)).toBe(entries + 1);

  // `Link` hands these to the router, where a plain anchor leaves them to the browser.
  const navigate = (href: string) =>
    page.evaluate((href) => (window as any).__FARM_SPA_ROUTER__.navigate(href), href);
  await navigate("#top");
  await expect.poll(() => scrollY(page)).toBe(0);
  await navigate("/about");
  await page.evaluate(() => window.scrollTo(0, 500));
  await navigate("#");
  await expect.poll(() => scrollY(page)).toBe(0);

  // Nothing has this name: the next page starts at its top.
  await page.evaluate(() => window.scrollTo(0, 500));
  await follow("/#missing");
  await expect(page).toHaveTitle("Home | Farm.js");
  await expect.poll(() => scrollY(page)).toBe(0);
});
