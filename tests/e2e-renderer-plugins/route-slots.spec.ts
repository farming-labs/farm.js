import { expect, test, type Page } from "@playwright/test";

// A layout's named slots: an element in a prop with Preact and Solid, a slot with Vue. serve.mjs adds
// the pages.

test.beforeEach(() => {
  const [renderer] = test.info().project.name.split("-");
  test.skip(!["preact", "solid", "vue"].includes(renderer!), "No layout with slots");
});

function collectProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (/Could not hydrate route slot|\[Vue warn\]|mismatch/i.test(message.text())) {
      problems.push(message.text());
    }
  });
  return problems;
}

/** Clicks until the counter runs, and returns its text. */
async function clickCounter(page: Page, id: string, initial: string): Promise<string> {
  await expect(page.locator(id)).toHaveText(initial);
  await expect(async () => {
    await page.locator(id).click();
    await expect(page.locator(id)).not.toHaveText(initial, { timeout: 500 });
  }).toPass();
  return (await page.locator(id).textContent())!;
}

for (const [route, layout] of [
  ["slot-page", "a layout the server renders"],
  ["slot-live", "a layout that hydrates"],
] as const) {
  test(`${layout} shows the slot of each page`, async ({ page }) => {
    const [renderer] = test.info().project.name.split("-");
    const problems = collectProblems(page);
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
    });

    await page.goto(`/${route}/one`);
    await expect(page.locator("#side")).toHaveText("side one");
    const tools = await clickCounter(page, "#slot-tools", "tools 0");
    const count = route === "slot-live" ? await clickCounter(page, "#slot-layout", "0") : "0";

    await page.locator("#slot-two").click();
    await expect(page.locator("#slot-page")).toHaveText("Two");
    await clickCounter(page, "#slot-count", "side two 0");
    await page.locator("#slot-one").click();
    await expect(page.locator("#side")).toHaveText("side one");
    await expect(page.locator("#slot-layout")).toHaveText(count);
    // A slot that shows the same page keeps its state, and starts over in Solid, whose roots rebuild.
    const kept = renderer === "solid" ? "tools 0" : tools;
    await clickCounter(page, "#slot-tools", kept);
    expect(documents).toEqual([`/${route}/one`]);
    expect(problems).toEqual([]);
  });

  test(`a client component in a slot of ${layout} hydrates on a page load`, async ({ page }) => {
    const problems = collectProblems(page);
    await page.goto(`/${route}/two`);
    await clickCounter(page, "#slot-count", "side two 0");
    expect(problems).toEqual([]);
  });
}
