import { expect, test, type Page } from "./fixtures";

// Where the window scrolls on a client navigation, the same on both engines.

/**
 * Follows a link as a click on one in the page does, without scrolling to it first. The link stays:
 * islands mode clicks it again once its router has loaded.
 */
async function follow(page: Page, href: string, heading: string, attributes: string[] = []) {
  await page.evaluate(
    ([href, attributes]) => {
      const anchor = document.createElement("a");
      anchor.href = href;
      for (const name of attributes) anchor.setAttribute(name, "");
      document.body.append(anchor);
      anchor.click();
    },
    [href, attributes] as const,
  );
  await expect(page.locator("h1")).toHaveText(heading);
}

async function open(page: Page, url: string) {
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  // Every page is tall enough to scroll; the body stays across client navigations.
  await page.evaluate(() => {
    document.body.style.minHeight = "4000px";
    Object.assign(window, { sameDocument: true });
  });
}

const scrollTo = (page: Page, y: number) => page.evaluate((y) => window.scrollTo(0, y), y);
const expectScroll = (page: Page, y: number) =>
  expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(y);

test("a link opens the next page at its top, and Back returns to where the last one was", async ({
  page,
}) => {
  await open(page, "/");
  await scrollTo(page, 900);
  await follow(page, "/async", "Async");
  await expectScroll(page, 0);

  await scrollTo(page, 1500);
  await page.goBack();
  await expect(page.locator("h1")).toHaveText("Home");
  await expectScroll(page, 900);
  await page.goForward();
  await expect(page.locator("h1")).toHaveText("Async");
  await expectScroll(page, 1500);
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
});

test("the page on screen stays where it is while Back loads the last one", async ({ page }) => {
  // No link prefetches the first page, so Back has to load it.
  await open(page, "/next/hash");
  await scrollTo(page, 900);
  await follow(page, "/async", "Async");
  await scrollTo(page, 1500);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() === "fetch") await held;
    await route.continue();
  });
  await page.evaluate(() => history.back());
  await page.waitForURL((url) => url.pathname === "/next/hash");
  // The browser scrolls for the entry before the next frame.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await expect(page.locator("h1")).toHaveText("Async");
  expect(await page.evaluate(() => window.scrollY)).toBe(1500);

  // Nor does a second Back save this place for the entry in between.
  await page.evaluate(() => history.forward());
  await page.waitForURL("**/async");
  release();
  await expect(page.locator("h1")).toHaveText("Async");
  await expectScroll(page, 1500);
  await page.goBack();
  await expect(page.locator("h1")).toHaveText("Hash");
  await expectScroll(page, 900);
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
});

test("a link can name an element on the next page, or keep the scroll position", async ({
  page,
}) => {
  await open(page, "/");
  await follow(page, "/next/hash#bottom", "Hash");
  await expect(page.getByTestId("bottom")).toBeInViewport();

  await scrollTo(page, 600);
  await follow(page, "/async", "Async", ["data-farm-link", "data-no-scroll"]);
  // A scroll would come with the page or just after it.
  await page.waitForTimeout(200);
  await expectScroll(page, 600);
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
});

test("a link scrolls to its fragment each time it is clicked", async ({ page }) => {
  await open(page, "/next/hash");
  const bottom = page.getByTestId("bottom");
  const entries = await page.evaluate(() => history.length);
  for (const href of ["#bottom", "#bottom", "/next/hash#bottom", "/next/hash#bottom"]) {
    await scrollTo(page, 0);
    await expect(bottom).not.toBeInViewport();
    await follow(page, href, "Hash");
    await expect(bottom).toBeInViewport();
    // Neither the page nor the router moves it back.
    await page.waitForTimeout(200);
    await expect(bottom).toBeInViewport();
  }
  expect(await page.evaluate(() => history.length)).toBe(entries + 1);

  await follow(page, "/next/hash#top", "Hash");
  await expectScroll(page, 0);
  // Nothing has this name: the next page starts at its top.
  await scrollTo(page, 900);
  await follow(page, "/async#missing", "Async");
  await expectScroll(page, 0);
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
});

test("the router moves to a place on the page without a request", async ({ page }) => {
  await open(page, "/next/hash");
  // Islands mode loads its router for a link the visitor may follow.
  await page.getByRole("link", { name: "To the bottom" }).hover();
  await page.waitForFunction(
    () => "__FARM_RSC_ROUTER__" in window || "__FARM_SPA_ROUTER__" in window,
  );
  await page.waitForLoadState("networkidle");
  // What useRouter()'s push() and replace() call.
  const navigate = (href: string, replace = false) =>
    page.evaluate(
      ([href, replace]) => {
        const { __FARM_RSC_ROUTER__: rsc, __FARM_SPA_ROUTER__: spa } = window as any;
        return (rsc ?? spa).navigate(href, { replace });
      },
      [href, replace] as const,
    );
  const requests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/next/hash")) requests.push(pathname);
  });
  const entries = await page.evaluate(() => history.length);
  const bottom = page.getByTestId("bottom");

  await navigate("#bottom");
  await expect(bottom).toBeInViewport();
  await scrollTo(page, 700);
  await navigate("/next/hash#bottom");
  await expect(bottom).toBeInViewport();
  expect(await page.evaluate(() => history.length)).toBe(entries + 1);

  await navigate("#top", true);
  await expectScroll(page, 0);
  await scrollTo(page, 700);
  await navigate("#missing");
  await expect(page).toHaveURL(/#missing$/);
  await expectScroll(page, 700);
  expect(await page.evaluate(() => history.length)).toBe(entries + 2);

  await page.goBack();
  await expect(page).toHaveURL(/#top$/);
  await expect(page.locator("h1")).toHaveText("Hash");
  expect(requests).toEqual([]);
});

for (const [change, button, url] of [
  ["a query write", "Write query: none", "/late-address?token=wheat"],
  ["pushState()", "Push state: closed", "/late-address?tab=2"],
] as const) {
  test(`Back returns to where the page was before ${change}, and Forward to after it`, async ({
    page,
  }) => {
    await open(page, "/late-address");
    await scrollTo(page, 1500);
    await expect(async () => {
      if (!page.url().endsWith(url)) {
        // Without scrolling to the button first, as a shortcut key would press it.
        await page.getByRole("button", { name: button }).evaluate((element) => {
          (element as HTMLElement).click();
        });
      }
      await expect(page).toHaveURL(url, { timeout: 250 });
    }).toPass();
    await expectScroll(page, 1500);
    await scrollTo(page, 300);

    await page.goBack();
    await expect(page).toHaveURL("/late-address");
    await expectScroll(page, 1500);
    await page.goForward();
    await expect(page).toHaveURL(url);
    await expectScroll(page, 300);
  });
}
