import { test as base, type Page } from "@playwright/test";

export { expect, type Locator, type Page, type Request } from "@playwright/test";

// The contract's tests, with a `request` that opens a connection for each request. Playwright's
// default one reuses idle keep-alive connections without reading the server's `Keep-Alive:
// timeout` hint, so a request sent as the server's idle timeout ends can reach a socket the server
// is closing (a Node server closes an expired idle socket before it reads one that just arrived)
// and fail with "socket hang up" or ECONNRESET. A new connection has no idle timeout to race.
export const test = base.extend({
  request: async ({ playwright, baseURL }, use) => {
    const request = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { Connection: "close" },
    });
    await use(request);
    await request.dispose();
  },
});

// Farm.js marks each eager island when React commits it. RSC roots and pages without
// eager islands have no such signal, so keep waiting for the network to settle there.
export async function hydrated(page: Page) {
  const eager = 'f-island[strategy="load"]';
  if (
    process.env.FARM_SERVER_COMPONENTS_MODE === "islands" &&
    (await page.locator(eager).count())
  ) {
    await page.waitForFunction((selector) => {
      const islands = Array.from(document.querySelectorAll(selector));
      return (
        islands.length > 0 &&
        islands.every((island) => island.getAttribute("data-farm-hydrated") === "true")
      );
    }, eager);
    return;
  }
  await page.waitForLoadState("networkidle");
}
