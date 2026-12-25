import { expect, type Page, type Request } from "./fixtures";

/** Holds the requests `match` picks until `release`, which resolves once the page had time to use them. */
export async function hold(page: Page, match: (request: Request) => boolean) {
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
export async function hydrated(page: Page, name: RegExp) {
  const button = page.getByRole("button", { name });
  const before = await button.textContent();
  await expect(async () => {
    await button.click();
    await expect(button).not.toHaveText(before!, { timeout: 250 });
  }).toPass();
}
