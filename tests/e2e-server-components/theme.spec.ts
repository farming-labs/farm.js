import { expect, test, type Page } from "./fixtures";

// The `theme` config on both server components engines: the server renders the visitor's saved
// preference, and the browser applies it before the page paints.

const savedTheme = { name: "farm-theme", value: "dark" };

/** The theme of the document when its <body> starts, before any of the page can paint. */
async function recordFirstTheme(page: Page) {
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      Object.assign(window, { firstTheme: document.documentElement.dataset.theme });
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
}

function readFirstTheme(page: Page) {
  return page.evaluate(() => (window as Window & { firstTheme?: string }).firstTheme);
}

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

test("a page renders the theme the visitor saved", async ({ page, context, request, baseURL }) => {
  const response = await request.get("/color-mode", { headers: { accept: "text/html" } });
  const html = await response.text();
  expect(html).toMatch(/<html[^>]* data-theme="light"[^>]*>/);
  expect(html.match(/id="farm-theme-script"/g)).toHaveLength(1);

  const errors = collectErrors(page);
  await recordFirstTheme(page);
  await context.addCookies([{ ...savedTheme, url: baseURL! }]);
  const document = await page.goto("/color-mode");
  expect(await document!.text()).toMatch(/<html[^>]* data-theme="dark"[^>]*>/);
  expect(await readFirstTheme(page)).toBe("dark");
  await expect(page.getByTestId("server-theme")).toHaveText("dark");
  await expect(page.getByRole("button")).toHaveText("Browser: dark");
  expect(errors).toEqual([]);
});

test("a changed theme stays across navigations and on prerendered pages", async ({ page }) => {
  const errors = collectErrors(page);
  await recordFirstTheme(page);
  await page.goto("/color-mode");
  const button = page.getByRole("button");
  await expect(async () => {
    if ((await button.innerText()) === "Browser: light") await button.click();
    await expect(button).toHaveText("Browser: dark", { timeout: 250 });
  }).toPass();
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme", "dark");

  await page.getByRole("link", { name: "Static" }).click();
  await expect(page).toHaveURL(/\/static\/a$/);
  await expect(root).toHaveAttribute("data-theme", "dark");
  await page.goBack();
  await expect(page.getByTestId("server-theme")).toHaveText("dark");
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(button).toHaveText("Browser: dark");

  // The same HTML goes to every visitor, so the script applies this one's theme.
  await page.goto("/static/a");
  expect(await readFirstTheme(page)).toBe("dark");
  // An island that hydrates after a navigation starts from the theme of the first document.
  if (process.env.FARM_SERVER_COMPONENTS_MODE !== "islands") expect(errors).toEqual([]);
});

test("a missing page has the theme too", async ({ request }) => {
  const response = await request.get("/no-such-page", {
    headers: { accept: "text/html", cookie: `${savedTheme.name}=${savedTheme.value}` },
  });
  expect(response.status()).toBe(404);
  expect(await response.text()).toMatch(/<html[^>]* data-theme="dark"[^>]*>/);
});
