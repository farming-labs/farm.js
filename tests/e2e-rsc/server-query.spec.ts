import { expect, test } from "@playwright/test";

test("server queries prefetch, dedupe, and refetch after invalidation", async ({ page }) => {
  let actionRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.headers()["x-farm-action-id"]) actionRequests++;
  });
  // Whether each answer brought the page again. Read in the page: Chromium does not always keep the
  // body of an answer for Playwright's response.text().
  await page.addInitScript(() => {
    const answers: Promise<boolean>[] = [];
    const { fetch } = window;
    Object.assign(window, { answeredWithPage: answers });
    window.fetch = async (input, init) => {
      const response = await fetch(input, init);
      if (new Headers(init?.headers).has("x-farm-action-id")) {
        const answer = response.clone().text();
        answers.push(answer.then((text) => text.includes("rootContent")));
      }
      return response;
    };
  });

  await page.goto("/server-query");

  await page.getByTestId("prefetch-product-query").click();
  await expect(page.getByTestId("product-prefetch-status")).toHaveText("prefetched:1:1");
  expect(actionRequests).toBe(1);

  await page.getByTestId("show-product-consumers").click();
  const first = page.getByTestId("product-query-first");
  const second = page.getByTestId("product-query-second");
  await expect(first).toContainText('"version":1');
  await expect(first).toContainText('"queryCalls":1');
  await expect(second).toHaveText((await first.textContent()) ?? "");
  expect(actionRequests).toBe(1);

  await page.getByTestId("update-product-query").click();
  await expect(first).toContainText('"version":2');
  await expect(first).toContainText('"queryCalls":2');
  await expect(second).toHaveText((await first.textContent()) ?? "");
  expect(actionRequests).toBe(3);
  // The server function refreshes the page. The queries before and after it only read.
  const answeredWithPage = () =>
    page.evaluate(() =>
      Promise.all((window as unknown as { answeredWithPage: Promise<boolean>[] }).answeredWithPage),
    );
  expect(await answeredWithPage()).toEqual([false, true, false]);

  // redirect() throws, and what the function invalidated before it still reaches the queries.
  await page.getByTestId("update-product-query-and-redirect").click();
  await expect(page).toHaveURL(/\/server-query\?updated=123$/);
  await expect(first).toContainText('"version":3');
  await expect(second).toHaveText((await first.textContent()) ?? "");
  // The browser asks for the redirect's target, so its answer does not bring the page it leaves.
  expect(await answeredWithPage()).toEqual([false, true, false, false, false]);
});
