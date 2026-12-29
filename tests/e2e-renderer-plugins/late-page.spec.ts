import { expect, test } from "@playwright/test";

// Pages that call notFound() or redirect() once the response has started. serve.mjs adds them.

const skipWithoutFixture = () =>
  test.skip(
    !/^(?:preact|solid|vue)-/.test(test.info().project.name),
    "No fixture for the renderer",
  );

test("a late notFound() shows the not-found page", async ({ page }) => {
  skipWithoutFixture();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const response = await page.goto("/late-page/missing");
  expect(response!.status()).toBe(200);
  await expect(page.locator('meta[name="robots"][content="noindex"]')).toHaveCount(1);
  await expect(page.locator("#late-page")).toHaveCount(0);
  await expect(page.locator("#__farm_page__")).toContainText(/not found/i);
  expect(errors).toEqual([]);
});

test("a late redirect() opens its target", async ({ page }) => {
  skipWithoutFixture();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/late-page/moved", { waitUntil: "commit" });
  await expect(page).toHaveURL(/\/shared-page\?from=late$/);
  expect(errors).toEqual([]);
});
