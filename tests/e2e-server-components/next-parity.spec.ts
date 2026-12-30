import { expect, test, type Page } from "./fixtures";

// Behaviors Next.js's App Router tests check (vercel/next.js, test/e2e/app-dir), ported to Farm's
// API. Like the contract, they run against { mode: "rsc" } and { mode: "islands" }, in `farm dev`
// and in production builds (playwright.server-components.config.ts). The pages are under /next.
/** Uncaught exceptions and console errors while the page runs. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function hydrated(page: Page) {
  await page.waitForLoadState("networkidle");
}

const mode = process.env.FARM_SERVER_COMPONENTS_MODE === "islands" ? "islands" : "rsc";

const ESCAPE_TEXT =
  '</script><script>window.__farmEscaped = 1</script><!--    "quote" & <b>bold</b> -->';

// rsc-basic: "should correctly render page/component returning null/undefined".
test("components that render null or undefined, and a page that renders nothing", async ({
  page,
  request,
}) => {
  const errors = collectErrors(page);
  await page.goto("/next/nothing");
  await hydrated(page);
  await expect(page.getByTestId("after-nothing")).toHaveText("Still renders");
  expect((await request.get("/next/empty")).status()).toBe(200);
  expect(errors).toEqual([]);
});

// rsc-basic: "should handle client components imported as namespace".
test("a client component used through a namespace import hydrates", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/next/namespace");
  await hydrated(page);
  const badge = page.getByTestId("namespace-badge");
  await expect(badge).toHaveText("namespaced 0");
  await badge.click();
  await expect(badge).toHaveText("namespaced 1");
  expect(errors).toEqual([]);
});

// rsc-basic: "should escape streaming data correctly".
test("text that looks like markup stays text in HTML, props and streamed content", async ({
  page,
  request,
}) => {
  const errors = collectErrors(page);
  // The text may appear inside a script once escaped (RSC writes `</\script>`), never as markup.
  expect(await (await request.get("/next/escape")).text()).not.toContain(
    "</script><script>window.__farmEscaped",
  );
  await page.goto("/next/escape");
  await expect(page.getByTestId("streamed-text")).toBeVisible();
  await hydrated(page);
  expect(await page.evaluate(() => "__farmEscaped" in window)).toBe(false);
  expect(await page.getByTestId("server-text").textContent()).toBe(ESCAPE_TEXT);
  expect(await page.getByTestId("streamed-text").textContent()).toBe(ESCAPE_TEXT);
  await page.getByTestId("echo-show").click();
  await expect(page.getByTestId("echo-text")).toBeVisible();
  expect(await page.getByTestId("echo-text").textContent()).toBe(ESCAPE_TEXT);
  expect(errors).toEqual([]);
});

// rsc-basic: "should handle dynamic routes when URL segment matches the folder bracket syntax".
test("a URL segment spelled like the folder's brackets is that param's value", async ({
  request,
}) => {
  const response = await request.get("/next/segment/%5Bid%5D");
  expect(response.status()).toBe(200);
  expect(await response.text()).toContain("Segment [id]");
});

// css: "should support global css inside server components" and "should support css modules
// inside server components".
test("stylesheets a server page and its server components import style the page", async ({
  page,
}) => {
  await page.goto("/next/styled");
  await expect(page.getByTestId("styled-text")).toHaveCSS("color", "rgb(10, 20, 30)");
  await expect(page.getByTestId("styled-badge")).toHaveCSS("color", "rgb(40, 50, 60)");
});

// globals.css comes before a page's own CSS, as in Next.js apps whose root layout imports it.
test("a page's stylesheet overrides globals.css, which the page loads once", async ({ page }) => {
  await page.goto("/next/styled");
  const text = page.getByTestId("styled-over-global");
  await expect(text).toHaveCSS("color", "rgb(100, 110, 120)");
  await expect(text).toHaveCSS("letter-spacing", "1px");
  const copies = await page.evaluate(
    () =>
      [...document.styleSheets].filter((sheet) =>
        [...sheet.cssRules].some((rule) => rule.cssText.includes("letter-spacing: 1px")),
      ).length,
  );
  expect(copies).toBe(1);
});

test("a page's stylesheet overrides its layout's", async ({ page }) => {
  await page.goto("/next/styled");
  const text = page.getByTestId("styled-over-layout");
  await expect(text).toHaveCSS("color", "rgb(160, 170, 180)");
  await expect(text).toHaveCSS("letter-spacing", "2px");
});

// navigation: "should trigger not-found in a server component"; not-found/basic.
test("notFound() in a page answers 404 with the app's not-found page", async ({ page }) => {
  const response = await page.goto("/next/not-found-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId("not-found")).toHaveText("This page does not exist.");
});

// not-found/basic: a URL no route matches.
test("a URL that matches no route answers 404 with the app's not-found page", async ({ page }) => {
  const response = await page.goto("/next/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId("not-found")).toHaveText("This page does not exist.");
});

// navigation: "should trigger not-found client-side"; error-boundary-navigation: "should allow
// navigating back from notFound".
test("a client navigation to a page that calls notFound() shows the not-found page", async ({
  page,
}) => {
  await page.goto("/next");
  await hydrated(page);
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents.push(request.url());
  });
  await page.getByRole("link", { name: "To not found" }).click();
  await expect(page.getByTestId("not-found")).toHaveText("This page does not exist.");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Next behaviors" })).toBeVisible();
  // { mode: "rsc" } renders the not-found page in place, so Back works before any document
  // hydrates; { mode: "islands" } loads it as a document.
  if (mode === "rsc") expect(documents).toEqual([]);
});

// navigation: "should trigger not-found while streaming"; SEO: "should emit noindex meta tag for
// not found page when streaming".
test("notFound() after the shell has streamed shows the not-found page, marked noindex", async ({
  page,
}) => {
  await page.goto("/next/not-found-stream");
  await expect(page.getByTestId("not-found")).toHaveText("This page does not exist.");
  await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(1);
});

// errors: a page that fails in the browser with no error.tsx shows the built-in one.
test("a page that fails on screen without an error.tsx shows a short message", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/next/crash-click");
  await hydrated(page);
  await page.getByRole("button", { name: "Crash" }).click();
  const message = page.getByRole("alert").filter({ hasText: "Something went wrong" });
  await expect(message).toBeVisible();
  // Error monitoring sees it, as an error nothing caught.
  expect(errors).toEqual(["crashed in the browser"]);
  // farm dev's error overlay covers the page, so the button takes no pointer.
  await message.getByRole("button", { name: "Try again" }).dispatchEvent("click");
  await expect(page.getByRole("heading", { name: "Works until the click" })).toBeVisible();
});

// errors: the page's own URL answers with its file, whatever the browser asks it for.
test("a prerendered page that fails on screen shows its error.tsx", async ({ page }) => {
  test.skip(mode === "islands", "islands mode keeps the page around what failed");
  await page.goto("/next/prerendered");
  await hydrated(page);
  await page.getByRole("button", { name: "Crash" }).click();
  await expect(page.getByTestId("prerendered-error")).toBeVisible();
  await expect(page).toHaveURL(/\/next\/prerendered$/);
});

// not-found: a client component that calls notFound() after the page has loaded.
for (const [where, path] of [
  ["a client page", "/next/not-found-click"],
  ["a client component of a server page", "/next/not-found-island"],
  ["a client component of a prerendered page", "/next/prerendered"],
]) {
  test(`notFound() in ${where} on screen shows the not-found page`, async ({ page }) => {
    await page.goto("/next");
    await page.goto(path);
    await hydrated(page);
    await page.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByTestId("not-found")).toHaveText("This page does not exist.");
    await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe(path);
    // It took the page's history entry.
    await page.goBack();
    await expect(page).toHaveURL(/\/next$/);
  });
}

// navigation: "should redirect in a server component".
test("redirect() in a page answers 307 with its location", async ({ request }) => {
  const response = await request.get("/next/redirect", { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toMatch(/\/next\/target$/);
});

// navigation: "should redirect in a server component" after the shell streamed.
test("redirect() after the shell has streamed lands on its target", async ({ page }) => {
  await page.goto("/next/redirect-stream");
  await expect(page).toHaveURL(/\/next\/target$/);
  await expect(page.getByRole("heading", { name: "Redirect target" })).toBeVisible();
});

// redirect: "In Client Components, it can be called during the rendering process".
for (const [where, path] of [
  ["a client page", "/next/redirect-click"],
  ["a client component of a server page", "/next/redirect-island"],
]) {
  test(`redirect() in ${where} on screen opens its target`, async ({ page }) => {
    await page.goto("/next");
    await page.goto(path);
    await hydrated(page);
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(request.url());
    });
    await page.getByRole("button", { name: "Leave" }).click();
    await expect(page.getByRole("heading", { name: "Redirect target" })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/next/target");
    expect(documents).toEqual([]);
    // The target took the page's history entry.
    await page.goBack();
    await expect(page).toHaveURL(/\/next$/);
  });
}

// navigation: "should redirect client-side".
test("a client navigation to a page that redirects lands on its target", async ({ page }) => {
  await page.goto("/next");
  await hydrated(page);
  await page.getByRole("link", { name: "To redirect" }).click();
  await expect(page).toHaveURL(/\/next\/target$/);
  await expect(page.getByRole("heading", { name: "Redirect target" })).toBeVisible();
});

// As a document load does: the redirect's target keeps the fragment of the URL that was opened.
test("a client navigation that redirects keeps its hash", async ({ page }) => {
  await page.goto("/next");
  await hydrated(page);
  await page.getByRole("link", { name: "To hash through redirect" }).click();
  await expect(page).toHaveURL(/\/next\/target#details$/);
  await expect(page.getByRole("heading", { name: "Redirect target" })).toBeVisible();
});

// error-boundary-navigation: the error boundary renders, and "should allow navigation to other
// routes after error".
test("an error in a server component renders the nearest error.tsx, and a link leaves it", async ({
  page,
}) => {
  const response = await page.goto("/next/broken");
  expect(response?.status()).toBe(500);
  await expect(page.getByTestId("error-boundary")).toBeVisible();
  // Inside the layouts of its folder and above.
  await expect(page.getByRole("navigation", { name: "Contract pages" })).toBeVisible();
  await hydrated(page);
  await page.getByRole("link", { name: "Leave the broken page" }).click();
  await expect(page.getByRole("heading", { name: "Redirect target" })).toBeVisible();
});

// error.js: "To handle errors within a specific layout, place an error.js file in the parent segment".
test("an error in a layout renders the error.tsx above it", async ({ page }) => {
  const response = await page.goto("/next/broken-layout/inner");
  expect(response?.status()).toBe(500);
  await expect(page.getByTestId("outer-layout").getByTestId("outer-error")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Contract pages" })).toBeVisible();
  await expect(page.getByTestId("inner-error")).toHaveCount(0);
});

// error-handling: "Uncaught Exceptions" in a part that streamed after the shell, or in the browser.
for (const [name, path] of [
  ["a server component that throws after the shell has streamed", "/next/broken/late"],
  ["a client component that throws", "/next/broken/click"],
  ["a client page that throws", "/next/broken/client-page"],
]) {
  test(`${name} shows error.tsx in place of the page`, async ({ page }) => {
    test.skip(
      mode === "islands" && !path.endsWith("/client-page"),
      "islands mode keeps the page around what failed",
    );
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(request.url());
    });
    const errors = collectErrors(page);
    expect((await page.goto(path))?.status()).toBe(200);
    if (!path.endsWith("/late")) {
      await hydrated(page);
      await page.getByRole("button", { name: "Fail" }).click();
    }
    await expect(page.getByTestId("error-boundary")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Contract pages" })).toBeVisible();
    // Monitoring still sees the error, as one nothing caught.
    expect(errors.length).toBeGreaterThan(0);
    if (process.env.FARM_SERVER_COMPONENTS_SERVER === "dev") {
      await page.getByRole("alertdialog").getByRole("button", { name: "Dismiss" }).click();
    }
    await page.getByRole("link", { name: "Leave the broken page" }).click();
    await expect(page.getByRole("heading", { name: "Redirect target" })).toBeVisible();
    expect(documents).toHaveLength(1);
  });
}

// error-boundary-navigation: an error reached by a client navigation.
test("a client navigation to a page that throws shows its error.tsx", async ({ page }) => {
  await page.goto("/next");
  await hydrated(page);
  await page.getByRole("link", { name: "To broken" }).click();
  await expect(page.getByTestId("error-boundary")).toBeVisible();
});

test("a page opened by a link that fails later shows its error.tsx in place", async ({ page }) => {
  test.skip(mode === "islands", "islands mode keeps the page around what failed");
  await page.goto("/next");
  await hydrated(page);
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) documents.push(request.url());
  });
  await page.getByRole("link", { name: "To failing button" }).click();
  await page.getByRole("button", { name: "Fail" }).click();
  await expect(page.getByTestId("error-boundary")).toBeVisible();
  // A document would start the page over, as if the click had done nothing.
  expect(documents).toEqual([]);
});

// navigation: "should handle unicode search params".
test("unicode search params reach the page, on a load and on a client navigation", async ({
  page,
}) => {
  await page.goto("/next/query?name=%E4%BD%A0%E5%A5%BD");
  await expect(page.getByTestId("query-name")).toHaveText("你好");
  await page.goto("/next");
  await hydrated(page);
  await page.getByRole("link", { name: "To unicode query" }).click();
  await expect(page.getByTestId("query-name")).toHaveText("你好");
});

// navigation: "should scroll to the specified hash".
test("a link to a hash on the page scrolls to its element", async ({ page }) => {
  await page.goto("/next/hash");
  await hydrated(page);
  const routeRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/next/hash" || pathname === "/next/hash.rsc") routeRequests.push(pathname);
  });
  await page.getByRole("link", { name: "To the bottom" }).click();
  await expect(page).toHaveURL(/#bottom$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);

  await page.getByRole("link", { name: "Back to top" }).click();
  await expect(page).toHaveURL(/#$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.goBack();
  await expect(page).toHaveURL(/#bottom$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
  await page.goForward();
  await expect(page).toHaveURL(/#$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  expect(routeRequests).toEqual([]);

  await page.getByRole("link", { name: "Children", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Children" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/next\/hash#$/);
  await expect(page.getByRole("heading", { name: "Hash", exact: true })).toBeVisible();
});

// actions: a server action that calls redirect(), and useFormStatus while it runs.
test("a server action redirects, and the form shows it is pending meanwhile", async ({ page }) => {
  // The pending state lasts as long as the action, so the page records it rather than the test
  // polling for it.
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { __pendingSeen: seen });
    new MutationObserver((records) => {
      for (const record of records) {
        seen.push((record.target as Element).getAttribute("data-pending") ?? "");
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-pending"] });
  });
  await page.goto("/next/action-redirect");
  await hydrated(page);
  await page.getByTestId("pending").click();
  await expect(page).toHaveURL(/\/next\/target$/);
  await expect(page.getByRole("heading", { name: "Redirect target" })).toBeVisible();
  expect(
    await page.evaluate(() => (window as { __pendingSeen?: string[] }).__pendingSeen),
  ).toContain("true");
});

// app-action-progressive-enhancement: "should support formData and redirect without JS".
test("a server action redirects before JavaScript loads", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/next/action-redirect");
  await page.getByTestId("pending").click();
  await expect(page).toHaveURL(/\/next\/target$/);
  await expect(page.getByRole("heading", { name: "Redirect target" })).toBeVisible();
  await context.close();
});
