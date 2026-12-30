import { expect, test } from "@playwright/test";

// Pages below a loading file. serve.mjs adds them.

const RENDERERS = ["preact", "solid", "vue", "svelte"];

test("a page that waits for its data shows its loading file first", async ({ page, request }) => {
  const [renderer] = test.info().project.name.split("-");
  test.skip(renderer !== "preact" && renderer !== "solid", "Only these stream a loading file");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const response = await request.get("/loading-page");
  expect(response.status()).toBe(200);
  const html = await response.text();
  const loading = html.indexOf("Loading the page");
  expect(loading).toBeGreaterThan(-1);
  expect(html.indexOf("loaded", loading)).toBeGreaterThan(loading);

  await page.goto("/loading-page");
  await expect(page.locator("#loading-title")).toHaveText("Slow page loaded");
  await expect(page.locator("#loading-state")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("pages below a loading file open and hydrate", async ({ page }) => {
  const [renderer] = test.info().project.name.split("-");
  test.skip(!RENDERERS.includes(renderer!), "No fixture for this renderer");
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (/\[Vue warn\]|hydrat/i.test(message.text())) problems.push(message.text());
  });
  const clickCounter = async () => {
    const count = page.locator("#loading-count");
    await expect(async () => {
      await count.click({ timeout: 500 });
      await expect(count).not.toHaveText("live 0", { timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await expect(page.locator("#loading-state")).toHaveCount(0);
  };

  await page.goto("/loading-page/live");
  await clickCounter();

  await page.goto("/loading-page");
  for (let visit = 0; visit < 2; visit += 1) {
    await expect(page.locator("#loading-title")).toHaveText("Slow page loaded");
    await page.locator("#to-live").click();
    await clickCounter();
    await page.goBack();
  }
  await expect(page.locator("#loading-title")).toHaveText("Slow page loaded");
  await expect(page.locator("#loading-state")).toHaveCount(0);
  expect(problems).toEqual([]);
});
