import { expect, test } from "./fixtures";
import { press } from "./navigation-helpers";

test("the hooks that read the address follow a link in a layout both pages share", async ({
  page,
}) => {
  await page.goto("/address/one");
  const address = page.getByTestId("address");
  await expect(address).toHaveText("/address/one /address/one");
  const kept = page.getByRole("button", { name: /^Kept/ });
  await expect(async () => {
    await press(kept);
    await expect(kept).not.toHaveText("Kept: 0", { timeout: 250 });
  }).toPass();
  const clicks = await kept.textContent();

  await page.getByRole("link", { name: "Two", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Address two");
  await expect(address).toHaveText("/address/two /address/two tab=2");
  await page.goBack();
  await expect(page.locator("h1")).toHaveText("Address one");
  await expect(address).toHaveText("/address/one /address/one");
  await page.goForward();
  await expect(address).toHaveText("/address/two /address/two tab=2");
  // The layout is still the first one.
  await expect(kept).toHaveText(clicks!);
});
