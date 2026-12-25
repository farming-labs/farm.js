import { expect, test } from "@playwright/test";

test("an island on the next page hydrates with a theme the visitor just changed", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const island = page.locator('f-island[data-farm-hydrated="true"]', {
    has: page.getByTestId("theme"),
  });

  await page.goto("/theme/one");
  await expect(island).toHaveText("theme: light");
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));

  // Each page is rendered with the theme of the click before it, not the first document's.
  for (const [theme, next] of [
    ["dark", "two"],
    ["light", "one"],
    ["dark", "two"],
  ]) {
    await page.getByTestId("theme").click();
    await expect(island).toHaveText(`theme: ${theme}`);
    await page.getByRole("link", { name: next }).click();
    await expect(page.getByTestId("theme-title")).toHaveText(`Theme ${next}`);
    await expect(island).toHaveText(`theme: ${theme}`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme!);
  }
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  expect(errors).toEqual([]);
});
