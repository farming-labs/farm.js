import { expect, test } from "@playwright/test";

// Pages with a <svelte:head>, below a layout with one. serve.mjs adds them.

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

for (const [directory, layout] of [
  ["head-page", "a server layout"],
  ["head-layout", "a layout that hydrates"],
]) {
  test(`the head tags of a page leave with it, below ${layout}`, async ({ page }) => {
    test.skip(!test.info().project.name.startsWith("svelte-"), "<svelte:head>");
    const body = page.locator("body");
    const keywords = page.locator('meta[name="keywords"]');
    const open = async (name: string, title: string) => {
      await page.locator(`#head-${name}`).click();
      await expect(page.locator("#head-title")).toHaveText(title);
    };
    const isLive = async () => {
      await expect(body).toHaveCSS("min-width", "34px");
      await expect(keywords).toHaveAttribute("content", "live 0");
      await page.locator("#head-count").click();
      await expect(keywords).toHaveAttribute("content", "live 1");
    };
    await page.goto(`/${directory}/live`);
    await page.waitForLoadState("networkidle");
    await isLive();

    // The app's own stylesheet stays, and the page's does not.
    await open("two", "Two");
    await expect(keywords).toHaveAttribute("content", "two");
    await expect(body).toHaveCSS("min-width", "320px");

    // A server page's stylesheet and script come with it.
    await open("styled", "Styled");
    await expect(body).toHaveCSS("min-width", "12px");
    await expect(keywords).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as never as { headScripts: number }).headScripts),
    ).toBe(1);

    await open("live", "Live");
    await isLive();
    await open("one", "One");
    await expect(keywords).toHaveAttribute("content", "one");
    await expect(body).toHaveCSS("min-width", "320px");
    await expect(page.locator('meta[name="author"]')).toHaveCount(1);
  });
}
