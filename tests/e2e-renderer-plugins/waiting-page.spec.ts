import { expect, test } from "@playwright/test";

// A page that waits for its data while it renders. serve.mjs adds the page.

test("a page that waits for its data hydrates", async ({ page, request }) => {
  const [renderer] = test.info().project.name.split("-");
  test.skip(renderer !== "vue", "Only Vue pages await in their setup");
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (/\[Vue warn\]|mismatch/i.test(message.text())) problems.push(message.text());
  });

  expect(await (await request.get("/waiting-page")).text()).toContain("Data 0</button>");

  await page.goto("/waiting-page");
  const button = page.locator("#waiting-count");
  await expect(button).toHaveAttribute("data-mounted", "true");
  await button.click();
  await expect(button).toHaveText("Data 1");
  expect(problems).toEqual([]);
});
