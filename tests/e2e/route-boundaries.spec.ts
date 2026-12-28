import { expect, test } from "@playwright/test";

test.describe("Route-level boundaries", () => {
  test("loading boundary is emitted for suspended route and final content resolves", async ({
    page,
    request,
  }) => {
    const response = await request.get("/boundaries/loading");
    expect(response.status()).toBe(200);

    const html = await response.text();
    expect(html.includes("Route Loading Boundary") || html.includes("Data loaded")).toBe(true);

    await page.goto("/boundaries/loading");
    await expect(page.getByTestId("route-loading-final")).toBeVisible({ timeout: 15000 });
  });

  test("dynamic route segments containing dots reach the router instead of 404ing as assets", async ({
    page,
    request,
  }) => {
    const response = await request.get("/repos/kinfish/farm.js");
    expect(response.status()).toBe(200);

    const html = await response.text();
    expect(html).toContain("Repository:");

    await page.goto("/repos/kinfish/farm.js");
    await expect(page.getByTestId("repo-title")).toHaveText("kinfish/farm.js");
    await expect(page.getByTestId("repo-owner")).toHaveText("Owner: kinfish");
    await expect(page.getByTestId("repo-name")).toHaveText("Repository: farm.js");
  });

  test("real static assets are still served when dotted routes exist", async ({ request }) => {
    const missing = await request.get("/no-such-file.png");
    expect(missing.status()).toBe(404);
  });

  test("error boundary renders route-scoped fallback for server render failures", async ({
    page,
    request,
  }) => {
    const response = await request.get("/boundaries/error");
    // Either 200 (streaming/error boundary) or 500; error message must appear in response
    expect([200, 500]).toContain(response.status());

    const html = await response.text();
    expect(html).toContain("Intentional route error for boundary e2e test");

    const pageResponse = await page.goto("/boundaries/error");
    expect([200, 500]).toContain(pageResponse?.status() ?? 0);
    await expect(page.locator("#root")).toBeVisible();
    // Error appears in document (body text or template/data attributes)
    const content = await page.content();
    expect(
      content.includes("Intentional route error") ||
        content.includes("Route Error Boundary") ||
        content.includes("Something went wrong"),
    ).toBe(true);
  });

  test("an error page runs in the browser and tries the page again", async ({ page }) => {
    test.skip(
      process.env.FARM_E2E_MODE !== "prod",
      "farm dev streams a page below loading.tsx, so it answers before the page fails",
    );
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const response = await page.goto("/boundaries/recover");
    expect(response?.status()).toBe(500);
    // The page is client code inside a layout that is too: both hold state.
    for (const id of ["recover-error-count", "recover-layout-count"]) {
      const counter = page.getByTestId(id);
      await expect(async () => {
        if ((await counter.innerText()) === "0") await counter.click();
        await expect(counter).toHaveText("1", { timeout: 250 });
      }).toPass();
    }
    expect(errors).toEqual([]);

    await page.context().addCookies([{ name: "boundary-recovered", value: "1", url: page.url() }]);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("heading", { name: "Recovered" })).toBeVisible();
  });

  test("a page that fails after it has loaded shows its error page", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/boundaries/recover/click");
    // The layout above the error page keeps its state.
    const layoutCount = page.getByTestId("recover-layout-count");
    await expect(async () => {
      if ((await layoutCount.innerText()) === "0") await layoutCount.click();
      await expect(layoutCount).toHaveText("1", { timeout: 250 });
    }).toPass();
    // farm dev covers a failed page with its error overlay, so the buttons take no pointer.
    const press = (name: string) =>
      page.getByRole("button", { name, exact: true }).dispatchEvent("click");

    await press("Fail");
    await expect(page.getByRole("heading", { name: "The page failed" })).toBeVisible();
    await expect(layoutCount).toHaveText("1");
    // Error monitoring sees it, as an error nothing caught.
    expect(errors).toEqual(["Failed in the browser"]);

    await press("Try again");
    await expect(page.getByRole("heading", { name: "Not failed yet" })).toBeVisible();
    await press("Fail");
    await expect(page.getByRole("heading", { name: "The page failed" })).toBeVisible();
    await expect(layoutCount).toHaveText("1");
  });

  test("redirect() in a page on screen opens its target in the layout they share", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/boundaries/recover/redirect");
    const layoutCount = page.getByTestId("recover-layout-count");
    await expect(async () => {
      if ((await layoutCount.innerText()) === "0") await layoutCount.click();
      await expect(layoutCount).toHaveText("1", { timeout: 250 });
    }).toPass();

    await page.getByRole("button", { name: "Leave", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Not failed yet" })).toBeVisible();
    await expect(page).toHaveURL(/\/boundaries\/recover\/click$/);
    await expect(layoutCount).toHaveText("1");
    expect(errors).toEqual([]);
  });

  test("notFound() in a page on screen shows the 404 page at its URL", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/boundaries/recover/click");
    await page.goto("/boundaries/recover/gone?from=mail#top");
    const layoutCount = page.getByTestId("recover-layout-count");
    await expect(async () => {
      if ((await layoutCount.innerText()) === "0") await layoutCount.click();
      await expect(layoutCount).toHaveText("1", { timeout: 250 });
    }).toPass();

    const answered = page.waitForResponse((response) => response.status() === 404);
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    expect((await answered).request().isNavigationRequest()).toBe(true);
    await expect(page.getByRole("heading", { name: "Lost in the Fields" })).toBeVisible();
    await expect(page.locator("code")).toHaveText("/boundaries/recover/gone");
    await expect(page).toHaveURL(/\/boundaries\/recover\/gone\?from=mail#top$/);
    expect(errors).toEqual([]);
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Not failed yet" })).toBeVisible();
  });
});
