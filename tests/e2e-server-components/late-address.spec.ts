import { expect, test } from "./fixtures";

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
    await expect(async () => {
      await page.getByRole("button", { name: button }).click({ timeout: 250 });
      await expect(page.getByRole("button", { name: done })).toBeVisible({ timeout: 250 });
    }).toPass();

    const address = page.getByTestId("late");
    await address.scrollIntoViewIfNeeded();
    await expect(address).toHaveText(`${late} 0`);
    await address.click();
    await expect(address).toHaveText(`${late} 1`);
    expect(errors).toEqual([]);
  });
}
