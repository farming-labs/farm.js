import { expect, test, type Page } from "./fixtures";

// Back and Forward on a page that was loaded again (a reload, a tab the browser restored). The
// entries before it are the router's, so the browser only changes the address.

async function open(page: Page, link: string, heading: string) {
  // Not a pointer: resting over a link loads the router, which a phone never does.
  await page.getByRole("link", { name: link, exact: true }).press("Enter");
  await expect(page.locator("h1")).toHaveText(heading);
}

async function goBack(page: Page) {
  await page.evaluate(() => history.back());
}

for (const [page_, link, heading] of [
  ["without islands", "Static", "Static a"],
  ["with an island that hydrates at load", "Window", "Window"],
] as const) {
  test(`Back shows the previous page after a reload of a page ${page_}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/");
    await open(page, "Async", "Async");
    await open(page, link, heading);

    await page.reload();
    await page.waitForLoadState("networkidle");
    await goBack(page);
    await expect(page).toHaveURL(/\/async$/);
    await expect(page.locator("h1")).toHaveText("Async");

    await page.evaluate(() => history.forward());
    await expect(page.locator("h1")).toHaveText(heading);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => history.go(-2));
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator("h1")).toHaveText("Home");
    expect(errors).toEqual([]);
  });
}

test("Back after a reload returns to where the previous page was scrolled", async ({ page }) => {
  test.skip(process.env.FARM_SERVER_COMPONENTS_MODE !== "islands", "rsc mode restores no scroll");
  await page.goto("/timing");
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => {
    document.body.style.minHeight = "3000px";
    window.scrollTo(0, 500);
  });
  await page.evaluate(() => document.querySelector<HTMLElement>('a[href="/static/a"]')!.click());
  await expect(page.locator("h1")).toHaveText("Static a");

  await page.reload();
  await page.waitForLoadState("networkidle");
  await goBack(page);
  await expect(page.locator("h1")).toHaveText("Timing");
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(500);
});

test("Back to another fragment of the same page keeps the document", async ({ page }) => {
  await page.goto("/static/a");
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => {
    Object.assign(window, { sameDocument: true });
    location.hash = "part";
  });
  await goBack(page);
  await expect(page).toHaveURL(/\/static\/a$/);
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
});

test("Back before the client has loaded shows the previous page", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await open(page, "Async", "Async");
  await open(page, "Static", "Static a");

  // A slow connection: the page is there before its scripts are.
  let release = () => {};
  const scripts = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() === "script") await scripts;
    await route.continue();
  });
  await page.reload({ waitUntil: "commit" });
  await expect(page.locator("h1")).toHaveText("Static a");
  await goBack(page);
  await expect(page).toHaveURL(/\/async$/);
  release();
  await expect(page.locator("h1")).toHaveText("Async");
  await page.waitForLoadState("networkidle");

  // From there, history goes on as usual.
  await page.evaluate(() => history.forward());
  await expect(page.locator("h1")).toHaveText("Static a");
  expect(errors).toEqual([]);
});
