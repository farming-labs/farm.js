import { expect, test } from "@playwright/test";

// The `<style>` blocks of Vue and Svelte components on a page that does not hydrate, whose modules
// the browser never loads. serve.mjs adds the page.

test("a page that does not hydrate keeps the styles of its components", async ({ page }) => {
  const [renderer, server] = test.info().project.name.split("-");
  test.skip(renderer !== "vue" && renderer !== "svelte", "Components with style blocks");
  test.skip(server === "dev", "farm dev links only the stylesheets such a page imports");

  await page.goto("/styled-page");
  await expect(page.locator("#styled-page")).toHaveCSS("padding-top", "7px");
  await expect(page.locator("#styled-card")).toHaveCSS("padding-top", "7px");
});
