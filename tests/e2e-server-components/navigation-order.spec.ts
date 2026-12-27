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
  const posts: string[] = [];
  const action = await hold(page, (request) => {
    if (request.method() !== "POST") return false;
    posts.push(new URL(request.url()).pathname);
    return true;
  });
  await page.goto("/action-element");
  const summarize = page.getByRole("button", { name: "Summarize" });
  // RSC can start hydrating the root before this button's code arrives. Islands replay
  // early clicks, so retrying the click would queue a second action.
  if (process.env.FARM_SERVER_COMPONENTS_MODE !== "islands") {
    await expect(summarize).toHaveAttribute("data-hydrated", "true");
  }
  await summarize.click();
  await action.held();

  await page.getByRole("link", { name: "Static", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Static a");
  await action.release();
  await expect(page).toHaveURL(/\/static\/a$/);
  await expect(page.locator("h1")).toHaveText("Static a");
  expect(posts).toEqual(["/action-element"]);
  expect(errors).toEqual([]);
});
