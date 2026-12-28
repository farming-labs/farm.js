import { expect, test } from "@playwright/test";

test.describe("Pages behind a rewrite", () => {
  test("a page runs in the browser at the URL that was asked for", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/store-rewrite");
    await expect(page.getByTestId("hydrated")).toHaveText("yes");
    // The server rendered the page's own URL. React would report HTML that does not match.
    await expect(page.getByTestId("pathname")).toHaveText("/store-rewrite");
    await expect(page.getByTestId("via")).toHaveText("direct");
    expect(errors).toEqual([]);
    await page.getByTestId("toggle-sidebar").click();
    await expect(page.getByTestId("sidebar-value")).toHaveText("true");
    expect(new URL(page.url()).pathname).toBe("/store-rewrite");
  });

  test("so does one a link opens, and the pages after it", async ({ page }) => {
    await page.goto("/store-e2e");
    await expect(page.getByTestId("hydrated")).toHaveText("yes");
    const follow = async (href: string) => {
      await page.evaluate((target) => {
        const link = document.createElement("a");
        link.href = target;
        link.textContent = `open ${target}`;
        document.body.append(link);
      }, href);
      await page.getByRole("link", { name: `open ${href}` }).click();
      await expect(page).toHaveURL(href);
      await expect(page.getByTestId("hydrated")).toHaveText("yes");
      const sidebar = await page.getByTestId("sidebar-value").innerText();
      await page.getByTestId("toggle-sidebar").click();
      await expect(page.getByTestId("sidebar-value")).toHaveText(
        sidebar === "true" ? "false" : "true",
      );
    };
    await follow("/store-rewrite");
    await follow("/store-e2e");
    await page.goBack();
    await expect(page).toHaveURL("/store-rewrite");
    await expect(page.getByTestId("hydrated")).toHaveText("yes");
  });
});
