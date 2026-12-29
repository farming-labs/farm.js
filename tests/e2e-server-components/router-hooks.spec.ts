import { expect, test, type Page } from "./fixtures";
import { hold, hydrated } from "./navigation-helpers";

// useNavigation, useScrollRestoration, useBlocker and router.refresh(), the same on both engines.
// The layout of /address uses the first two, so it keeps them across these navigations.

/** Opens the first page, and returns the errors it and the pages after it report. */
async function open(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/address/one");
  await hydrated(page, /^Kept/);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  return errors;
}

const sameDocument = (page: Page) => page.evaluate(() => "sameDocument" in window);
const back = (page: Page) => page.evaluate(() => history.back());

test("useNavigation follows a link and Back, which stay in the document", async ({ page }) => {
  const pages = await hold(
    page,
    (request) =>
      request.resourceType() === "fetch" &&
      /^\/address\/two(\.rsc)?$/.test(new URL(request.url()).pathname),
  );
  const errors = await open(page);
  const navigation = page.getByTestId("navigation");
  await expect(navigation).toHaveText("idle");
  await page.getByRole("link", { name: "Two", exact: true }).click();
  await expect(navigation).toHaveText("push /address/two");
  await pages.release();
  await expect(page.locator("h1")).toHaveText("Address two");
  await expect(navigation).toHaveText("idle");

  await back(page);
  await expect(page.locator("h1")).toHaveText("Address one");
  await expect(navigation).toHaveText("idle");
  expect(await sameDocument(page)).toBe(true);
  expect(errors).toEqual([]);
});

test("useScrollRestoration returns an element to where each visit left it", async ({ page }) => {
  const errors = await open(page);
  const panel = page.getByTestId("panel");
  const scroll = (top: number) => panel.evaluate((element, top) => (element.scrollTop = top), top);
  const expectScroll = (top: number) =>
    expect.poll(() => panel.evaluate((element) => Math.round(element.scrollTop))).toBe(top);

  await scroll(700);
  await page.getByRole("link", { name: "Two", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Address two");
  await scroll(100);
  await back(page);
  await expect(page.locator("h1")).toHaveText("Address one");
  await expectScroll(700);
  await page.evaluate(() => history.forward());
  await expect(page.locator("h1")).toHaveText("Address two");
  await expectScroll(100);
  await page.reload();
  await expectScroll(100);
  expect(errors).toEqual([]);
});

test("useBlocker keeps the page on a link, router.push() and Back", async ({ page }) => {
  const errors = await open(page);
  let leave = false;
  let asked = 0;
  page.on("dialog", async (dialog) => {
    asked += 1;
    await (leave ? dialog.accept() : dialog.dismiss());
  });
  await page.getByRole("link", { name: "Two", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Address two");
  const draft = page.getByLabel("Draft");
  // The input keeps text typed before its component started, which then knows nothing of it.
  await expect(async () => {
    await draft.fill("");
    await draft.fill("unsaved");
    await expect(page.getByTestId("draft")).toHaveText("unsaved", { timeout: 250 });
  }).toPass();

  for (const [index, move] of [
    () => page.getByRole("link", { name: "One", exact: true }).click(),
    () => back(page),
    () => back(page),
  ].entries()) {
    await move();
    await expect.poll(() => asked).toBe(index + 1);
    await expect(page).toHaveURL(/\/address\/two\?tab=2$/);
    await expect(page.locator("h1")).toHaveText("Address two");
    await expect(draft).toHaveValue("unsaved");
  }
  await page.getByRole("button", { name: "Push" }).click();
  await expect.poll(() => asked).toBe(4);
  await expect(page).toHaveURL(/\/address\/two\?tab=2$/);

  leave = true;
  await back(page);
  await expect(page.locator("h1")).toHaveText("Address one");
  await expect(page).toHaveURL(/\/address\/one$/);
  expect(asked).toBe(5);
  expect(await sameDocument(page)).toBe(true);
  expect(errors).toEqual([]);
});

test("router.refresh() renders the page again and keeps what the browser holds", async ({
  page,
}) => {
  const errors = await open(page);
  const kept = await page.getByRole("button", { name: /^Kept/ }).textContent();
  const renders = page.getByTestId("renders");
  const before = await renders.textContent();
  await expect(async () => {
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(renders).not.toHaveText(before!, { timeout: 500 });
  }).toPass();
  await expect(page.getByTestId("navigation")).toHaveText("idle");
  await expect(page.getByRole("button", { name: /^Kept/ })).toHaveText(kept!);
  expect(await sameDocument(page)).toBe(true);
  expect(errors).toEqual([]);
});

for (const [layouts, path] of [
  ["its layouts stay the same", "/client-refresh"],
  ["its layout changes", "/client-refresh/counted"],
]) {
  test(`router.refresh() keeps the state of a client page when ${layouts}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(path!);
    await hydrated(page, /^Page clicks/);
    const clicks = await page.getByRole("button", { name: /^Page clicks/ }).textContent();
    await page.getByLabel("Note").fill("typed");
    await page.evaluate(() => Object.assign(window, { sameDocument: true }));
    const renders = page.getByTestId("layout-renders");
    const counted = path!.endsWith("counted");
    const before = counted ? await renders.textContent() : null;

    await page.getByRole("button", { name: "Refreshed: 0" }).click();
    // The page that asked for the refresh is still there to see it end.
    await expect(page.getByRole("button", { name: "Refreshed: 1" })).toBeVisible();
    await page.getByRole("button", { name: "Refreshed: 1" }).click();
    await expect(page.getByRole("button", { name: "Refreshed: 2" })).toBeVisible();

    if (counted) await expect(renders).not.toHaveText(before!);
    await expect(page.getByRole("button", { name: /^Page clicks/ })).toHaveText(clicks!);
    await expect(page.getByLabel("Note")).toHaveValue("typed");
    await page.getByRole("button", { name: /^Page clicks/ }).click();
    await expect(page.getByRole("button", { name: /^Page clicks/ })).not.toHaveText(clicks!);
    expect(await sameDocument(page)).toBe(true);
    expect(errors).toEqual([]);
  });
}
