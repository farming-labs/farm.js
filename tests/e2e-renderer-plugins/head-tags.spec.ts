import { expect, test } from "@playwright/test";

// Server pages with a <svelte:head>, below a layout with one. serve.mjs adds them.

test("a page opened with a link has the head tags its components write", async ({ page }) => {
  test.skip(!test.info().project.name.startsWith("svelte-"), "<svelte:head>");
  const tag = (name: string) => page.locator(`meta[name="${name}"]`);
  await page.goto("/head-page/one");
  await page.waitForLoadState("networkidle");
  await expect(tag("keywords")).toHaveAttribute("content", "one");

  await page.locator("#head-two").click();
  await expect(page.locator("#head-title")).toHaveText("Two");
  await expect(tag("keywords")).toHaveAttribute("content", "two");
  // The layout stays on screen, and so do its tags.
  await expect(tag("author")).toHaveAttribute("content", "layout");

  await page.goBack();
  await expect(page.locator("#head-title")).toHaveText("One");
  await expect(tag("keywords")).toHaveAttribute("content", "one");
  await expect(tag("author")).toHaveAttribute("content", "layout");
});

test("a stylesheet that a page writes wins over the app's", async ({ page }) => {
  test.skip(!test.info().project.name.startsWith("svelte-"), "<svelte:head>");
  await page.goto("/head-page/styled");
  await expect(page.locator("body")).toHaveCSS("min-width", "12px");
});
