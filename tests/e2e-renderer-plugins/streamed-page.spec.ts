import { expect, test } from "@playwright/test";

// Pages whose <Suspense> content arrives after the rest of the page. serve.mjs adds them.

for (const [route, layout] of [
  ["streamed-page", "the app's layout"],
  ["streamed-live", "a layout that hydrates"],
] as const) {
  test(`each page a link opens below ${layout} shows its streamed content`, async ({ page }) => {
    const [renderer] = test.info().project.name.split("-");
    test.skip(renderer !== "preact" && renderer !== "solid", "The pages are Preact's and Solid's");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
    });

    await page.goto(`/${route}/one`);
    const count = page.locator("#streamed-count");
    if (route === "streamed-live") {
      await expect(async () => {
        await count.click();
        await expect(count).not.toHaveText("0", { timeout: 500 });
      }).toPass();
    }
    const state = await count.allTextContents();

    for (const name of ["one", "two", "one"]) {
      await expect(page.locator("#streamed-data")).toHaveText(`${name} data`);
      await page.locator("#streamed-next").click();
    }
    await expect(page.locator("#streamed-data")).toHaveText("two data");
    // The layout stays, with its state.
    expect(await count.allTextContents()).toEqual(state);
    expect(documents).toEqual([`/${route}/one`]);
    expect(errors).toEqual([]);
  });
}

test("an interactive page shows its streamed content once", async ({ page }) => {
  test.skip(!test.info().project.name.startsWith("preact-"), "The pages are Preact's");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/streamed-client/one");
  // From the second visit on, a page's code is there before its HTML.
  for (const name of ["one", "two", "one", "two"]) {
    await expect(page.locator("#streamed-data")).toHaveText(`${name} data`);
    const count = page.locator("#streamed-count");
    await expect(async () => {
      await count.click({ timeout: 500 });
      await expect(count).not.toHaveText("0", { timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await expect(page.locator("#streamed-data")).toHaveCount(1);
    await page.locator("#streamed-next").click();
  }
  expect(errors).toEqual([]);
});
