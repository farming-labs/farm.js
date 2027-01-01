import { expect, test } from "./fixtures";
import { press } from "./navigation-helpers";

// The server rendered a component at the page's first URL. It hydrates once it is on screen, when
// another component can have changed the URL. React would report HTML that does not match.
for (const [change, button, done, late] of [
  ["a query write", "Write query: none", "Write query: wheat", "wheat token=wheat"],
  ["pushState() with a URL", "Push state: closed", "Push state: open", "none tab=2"],
] as const) {
  test(`a component hydrates after ${change} changed the URL`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/late-address");
    const changed = page.getByRole("button", { name: done });
    await expect(async () => {
      // A click made before the button hydrates is replayed, which can take longer than this try.
      if (await changed.isVisible()) return;
      await page.getByRole("button", { name: button }).click({ timeout: 250 });
      await expect(changed).toBeVisible({ timeout: 250 });
    }).toPass();

    const address = page.getByTestId("late");
    await address.scrollIntoViewIfNeeded();
    await expect(address).toHaveText(`${late} 0`);
    await address.click();
    await expect(address).toHaveText(`${late} 1`);
    expect(errors).toEqual([]);
  });
}

test("a late island hydrates with the new page's URL when the layout updates in place", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/context/a?token=wheat");
  const theme = page.getByTestId("theme-label");
  await expect(async () => {
    await press(page.getByRole("button", { name: "Toggle theme" }));
    await expect(theme).toHaveText("Theme: dark", { timeout: 250 });
  }).toPass();

  await page.getByRole("link", { name: "Next item" }).click();
  await expect(page.locator("h1")).toHaveText("Item b");
  await expect(theme).toHaveText("Theme: dark");

  const address = page.getByTestId("late");
  const serverButton = await address.evaluateHandle((button) => button);
  const island = page.locator("f-island").filter({ has: address });
  const islands = process.env.FARM_SERVER_COMPONENTS_MODE === "islands";
  if (islands) {
    await expect(island).toHaveAttribute("strategy", "visible");
    await expect(island).not.toHaveAttribute("data-farm-hydrated", "true");
  }
  await address.scrollIntoViewIfNeeded();
  if (islands) await expect(island).toHaveAttribute("data-farm-hydrated", "true");
  expect(await serverButton.evaluate((button) => button.isConnected)).toBe(true);
  await address.click();
  await expect(address).toHaveText("none empty 1");
  expect(errors).toEqual([]);
});

test("a late island of a kept layout hydrates after the page changed", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/late-layout?token=wheat");
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  const address = page.getByTestId("late");
  const layoutButton = await address.evaluateHandle((button) => button);

  await page.getByRole("link", { name: "Next page" }).click();
  await expect(page.locator("h1")).toHaveText("Late layout, next page");
  await expect(page).toHaveURL("/late-layout/next?token=rye");
  if (process.env.FARM_SERVER_COMPONENTS_MODE === "islands") {
    // The layout stayed, with what the server rendered for the first page.
    await expect(address).toHaveText("wheat token=wheat 0");
  }

  await address.scrollIntoViewIfNeeded();
  await expect(address).toHaveText("rye token=rye 0");
  await address.click();
  await expect(address).toHaveText("rye token=rye 1");
  expect(await layoutButton.evaluate((button) => button.isConnected)).toBe(true);
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  expect(errors).toEqual([]);
});
