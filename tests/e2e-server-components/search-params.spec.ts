import { expect, test } from "@playwright/test";
import { press } from "./navigation-helpers";

test("a page reads searchParams with and without await, on either engine", async ({ page }) => {
  await page.goto("/search?token=abc&then=x");
  await expect(page.getByTestId("search-direct")).toHaveText("abc");
  await expect(page.getByTestId("search-awaited")).toHaveText("abc");
  await page.goto("/search");
  await expect(page.getByTestId("search-direct")).toHaveText("none");
});

// Farm.js loads its router late: a hover over a link does it. The filter works before and after.
for (const routerLoaded of [false, true]) {
  test(`a query write reaches the page's other components ${routerLoaded ? "after" : "before"} a link is hovered`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/search");
    const filter = page.getByRole("button", { name: /^Filter:/ });
    const address = page.locator("section").getByTestId("address");
    const clear = page.getByRole("link", { name: "Clear filter" });
    if (routerLoaded) {
      await clear.hover();
      await page.waitForLoadState("networkidle");
    }
    await expect(async () => {
      await press(filter);
      await expect(filter).toHaveText("Filter: wheat", { timeout: 250 });
    }).toPass();
    await expect(page).toHaveURL("/search?token=wheat");
    await expect(address).toHaveText("/search /search token=wheat");

    await clear.click();
    await expect(page).toHaveURL("/search");
    await expect(filter).toHaveText("Filter: none");
    await expect(address).toHaveText("/search /search");
    expect(errors).toEqual([]);
  });
}

test("a query write that is not shallow renders the page on the server", async ({ page }) => {
  await page.goto("/search");
  const filter = page.getByRole("button", { name: /^Server filter/ });
  await expect(async () => {
    await press(filter);
    await expect(filter).toHaveText("Server filter: rye", { timeout: 250 });
  }).toPass();
  await expect(page).toHaveURL("/search?token=rye");
  await expect(page.getByTestId("search-direct")).toHaveText("rye");
  await expect(page.locator("section").getByTestId("address")).toHaveText(
    "/search /search token=rye",
  );

  await page.goBack();
  await expect(page).toHaveURL("/search");
  await expect(page.getByTestId("search-direct")).toHaveText("none");
  await expect(filter).toHaveText("Server filter: none");
});
