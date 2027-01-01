import { expect, test, type Page } from "./fixtures";
import { press } from "./navigation-helpers";

/** Clicks the counter once its page is live: a click before that can be lost. */
async function expectLive(page: Page) {
  const counter = page.getByRole("button", { name: "Rewritten" });
  await expect(async () => {
    if ((await counter.innerText()) === "Rewritten: 0") await press(counter);
    await expect(counter).toHaveText("Rewritten: 1", { timeout: 250 });
  }).toPass();
}

test("a page a rewrite shows runs in the browser at the URL that was asked for", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/action-rewrite/alias");
  await expectLive(page);
  expect(new URL(page.url()).pathname).toBe("/action-rewrite/alias");
  // The server rendered the page's own path. React would report HTML that does not match.
  const address = page.locator("section").getByTestId("address");
  await expect(address).toHaveText(/^\/action-rewrite\/alias \/action-rewrite\/alias/);
  expect(errors).toEqual([]);
});

test("so does one a link opens, and the page after it", async ({ page }) => {
  await page.goto("/action-rewrite");
  await expectLive(page);
  for (const href of ["/action-rewrite/alias", "/action-rewrite"]) {
    await page.evaluate((target) => {
      const link = document.createElement("a");
      link.href = target;
      link.textContent = `open ${target}`;
      document.querySelector("section")!.append(link);
    }, href);
    await page.getByRole("link", { name: `open ${href}`, exact: true }).click();
    await expect(page).toHaveURL(href);
    await expect(page.getByRole("button", { name: "Rewritten" })).toBeVisible();
    await expectLive(page);
  }
});
