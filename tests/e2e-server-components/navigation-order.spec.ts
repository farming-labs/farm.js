import { expect, test, type Page, type Request } from "./fixtures";

// Whatever answers late, the page on screen is the one the address names.

/** Holds the requests `match` picks until `release`, which resolves once the page had time to use them. */
async function hold(page: Page, match: (request: Request) => boolean) {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const answered: Promise<void>[] = [];
  await page.route("**/*", async (route) => {
    if (!match(route.request())) return route.fallback();
    const answer = (async () => {
      const response = await route.fetch();
      await released;
      // A newer navigation may have canceled it.
      await route.fulfill({ response }).catch(() => {});
    })();
    answered.push(answer);
    await answer;
  });
  return {
    held: (options?: { timeout: number }) =>
      expect.poll(() => answered.length, options).toBeGreaterThan(0),
    async release() {
      release();
      await Promise.all(answered);
      await page.evaluate(async () => {
        for (let frame = 0; frame < 20; frame += 1) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      });
    },
  };
}

/** Presses `button` until it answers, which it does once the page has hydrated. */
async function hydrated(page: Page, name: RegExp) {
  const button = page.getByRole("button", { name });
  const before = await button.textContent();
  await expect(async () => {
    await button.click();
    await expect(button).not.toHaveText(before!, { timeout: 250 });
  }).toPass();
}

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

test("a page that answers late doesn't replace the page opened after it", async ({ page }) => {
  const errors = collectErrors(page);
  const slow = await hold(
    page,
    (request) =>
      request.resourceType() === "fetch" &&
      /^\/async(\.rsc)?$/.test(new URL(request.url()).pathname),
  );
  await page.goto("/");
  await hydrated(page, /count/i);

  await page.getByRole("link", { name: "Async", exact: true }).click();
  await slow.held();
  await page.getByRole("link", { name: "Static", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Static a");
  await slow.release();
  await expect(page).toHaveURL(/\/static\/a$/);
  await expect(page.locator("h1")).toHaveText("Static a");
  expect(errors).toEqual([]);
});

test("a server action that ends after its page was left keeps the page on screen", async ({
  page,
}) => {
  const errors = collectErrors(page);
  const action = await hold(page, (request) => request.method() === "POST");
  await page.goto("/action-element");
  // Until the page has hydrated, the button does nothing.
  await expect(async () => {
    await page.getByRole("button", { name: "Summarize" }).click();
    await action.held({ timeout: 250 });
  }).toPass();

  await page.getByRole("link", { name: "Static", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Static a");
  await action.release();
  await expect(page).toHaveURL(/\/static\/a$/);
  await expect(page.locator("h1")).toHaveText("Static a");
  expect(errors).toEqual([]);
});
