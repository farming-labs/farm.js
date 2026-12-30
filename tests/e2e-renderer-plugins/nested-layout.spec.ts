import { expect, test } from "@playwright/test";

// Pages that do not hydrate, below a nested layout of the example's root layout. In the Solid
// example that one hydrates, and the browser renders both layouts. serve.mjs adds the pages.

test("a nested layout keeps the element of a page that does not hydrate", async ({ page }) => {
  const [renderer] = test.info().project.name.split("-");
  test.skip(renderer !== "preact" && renderer !== "solid", "Layouts written in JSX");
  await page.goto("/nested-page/one");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("#nested-title")).toHaveText("One");
  // The page's element has no box of its own. Its content does.
  await expect(page.locator("#nested-title")).toHaveCSS("display", "block");

  await page.locator("#nested-two").click();
  await expect(page.locator("#nested-title")).toHaveText("Two");
  await expect(page.locator("#nested-title")).toHaveCSS("display", "block");
  await expect(page.locator("#__farm_page__")).toHaveCount(1);
});
