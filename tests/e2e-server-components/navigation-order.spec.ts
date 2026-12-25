import { expect, test, type Page } from "./fixtures";
import { hold, hydrated } from "./navigation-helpers";

// Whatever answers late, the page on screen is the one the address names.

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

test("a page that answers late doesn't replace the page opened after it", async ({ page }) => {
  const errors = collectErrors(page);
  const slow = await hold(
    page,
    (request) =>
      request.resourceType() === "fetch" &&
      /^\/async(\.rsc)?$/.test(new URL(request.url()).pathname),
  );
  await page.goto("/");
  await hydrated(page, /count/i);

  await page.getByRole("link", { name: "Async", exact: true }).click();
  await slow.held();
  await page.getByRole("link", { name: "Static", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Static a");
  await slow.release();
  await expect(page).toHaveURL(/\/static\/a$/);
  await expect(page.locator("h1")).toHaveText("Static a");
  expect(errors).toEqual([]);
});

test("a server action that ends after its page was left keeps the page on screen", async ({
  page,
}) => {
  const errors = collectErrors(page);
  const action = await hold(page, (request) => request.method() === "POST");
  await page.goto("/action-element");
  // Until the page has hydrated, the button does nothing.
  await expect(async () => {
    await page.getByRole("button", { name: "Summarize" }).click();
    await action.held({ timeout: 250 });
  }).toPass();

  await page.getByRole("link", { name: "Static", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Static a");
  await action.release();
  await expect(page).toHaveURL(/\/static\/a$/);
  await expect(page.locator("h1")).toHaveText("Static a");
  expect(errors).toEqual([]);
});
