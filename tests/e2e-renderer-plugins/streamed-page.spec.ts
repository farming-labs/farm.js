import { expect, test } from "@playwright/test";

// Server pages whose <Suspense> content arrives after the rest of the page. serve.mjs adds them.

test("each page a link opens shows its streamed content", async ({ page }) => {
  const [renderer] = test.info().project.name.split("-");
  test.skip(renderer !== "preact", "The pages are Preact's");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
  });

  await page.goto("/streamed-page/one");
  for (const name of ["one", "two", "one"]) {
    await expect(page.locator("#streamed-data")).toHaveText(`${name} data`);
    await page.locator("#streamed-next").click();
  }
  await expect(page.locator("#streamed-data")).toHaveText("two data");
  expect(documents).toEqual(["/streamed-page/one"]);
  expect(errors).toEqual([]);
});
