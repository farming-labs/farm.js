import { expect, test, type Page } from "./fixtures";

/**
 * Clicks a counter once: clicking until the count changes can count two. Islands mode holds a click
 * made before the counter hydrates. RSC mode drops it, so it waits until React has the button.
 */
async function expectLive(page: Page, label: string) {
  const counter = page.getByRole("button", { name: `${label} clicks` });
  await expect(counter).toHaveText(`${label} clicks: 0`);
  if (process.env.FARM_SERVER_COMPONENTS_MODE !== "islands") {
    await expect
      .poll(() =>
        counter.evaluate((button) =>
          Object.keys(button).some((key) => key.startsWith("__reactProps$")),
        ),
      )
      .toBe(true);
  }
  await counter.click();
  await expect(counter).toHaveText(`${label} clicks: 1`);
}

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    // The browser reports the 404 or 500 itself.
    if (message.type() === "error" && !message.text().includes("Failed to load resource")) {
      errors.push(message.text());
    }
  });
  return errors;
}

test("an error page runs in the browser, with its layouts, and tries again", async ({ page }) => {
  const errors = collectErrors(page);
  const response = await page.goto("/next/recovers");
  expect(response?.status()).toBe(500);
  await expect(page.getByTestId("error-kind")).toHaveText("an error");
  await expectLive(page, "Error");
  await expectLive(page, "Layout");
  if (process.env.FARM_SERVER_COMPONENTS_SERVER !== "dev") {
    expect(await response!.text()).not.toContain("secret detail");
  }
  expect(errors).toEqual([]);

  await page.context().addCookies([{ name: "contract-recovered", value: "1", url: page.url() }]);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Recovered" })).toBeVisible();
  await expectLive(page, "Layout");
});

test("an error page a link opens runs in the browser", async ({ page }) => {
  await page.goto("/next");
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: "To an error that recovers" }).click();
  await expectLive(page, "Error");
  await expectLive(page, "Layout");
  await page.goBack();
  await expect(page.getByRole("link", { name: "To an error that recovers" })).toBeVisible();
});

for (const [name, path] of [
  ["a URL that matches no route", "/no/such/page"],
  ["notFound() in a page", "/next/not-found-page"],
]) {
  test(`the not-found page of ${name} runs in the browser`, async ({ page }) => {
    const errors = collectErrors(page);
    expect((await page.goto(path))?.status()).toBe(404);
    await expectLive(page, "Not-found");
    expect(errors).toEqual([]);
    await page.getByRole("link", { name: "Home" }).click();
    // The next page starts with its own state.
    await expect(page.getByRole("button", { name: "Count: 5" })).toBeVisible();
  });
}
