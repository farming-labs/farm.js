import { expect, test } from "@playwright/test";

// A layout's named slot, which the layout receives as an element in a prop. serve.mjs adds the pages.

test.beforeEach(() => {
  const [renderer] = test.info().project.name.split("-");
  test.skip(renderer !== "preact" && renderer !== "solid", "Layouts written in JSX");
});

test("a layout shows the slot of each page, from the server or a client component", async ({
  page,
}) => {
  const [renderer] = test.info().project.name.split("-");
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Could not hydrate route slot")) problems.push(message.text());
  });
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
  });

  await page.goto("/slot-page/one");
  await expect(page.locator("#side")).toHaveText("side one");
  await expect(async () => {
    await page.locator("#slot-tools").click();
    await expect(page.locator("#tools")).not.toHaveText("tools 0", { timeout: 500 });
  }).toPass();
  const tools = (await page.locator("#tools").textContent())!;

  await page.locator("#slot-two").click();
  await expect(page.locator("#slot-page")).toHaveText("Two");
  await expect(page.locator("#side")).toHaveText("side two 0");
  await expect(async () => {
    await page.locator("#slot-count").click();
    await expect(page.locator("#side")).not.toHaveText("side two 0", { timeout: 500 });
  }).toPass();
  await page.locator("#slot-one").click();
  await expect(page.locator("#side")).toHaveText("side one");
  // A slot that shows the same page keeps its state, and starts over in Solid, whose roots rebuild.
  await expect(page.locator("#tools")).toHaveText(renderer === "solid" ? "tools 0" : tools);
  await page.locator("#slot-tools").click();
  await expect(page.locator("#tools")).not.toHaveText(renderer === "solid" ? "tools 0" : tools);
  expect(documents).toEqual(["/slot-page/one"]);
  expect(problems).toEqual([]);
});

test("a client component in a slot hydrates on a page load", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Could not hydrate route slot")) problems.push(message.text());
  });
  await page.goto("/slot-page/two");
  await expect(page.locator("#side")).toHaveText("side two 0");
  await expect(async () => {
    await page.locator("#slot-count").click();
    await expect(page.locator("#side")).not.toHaveText("side two 0", { timeout: 500 });
  }).toPass();
  expect(problems).toEqual([]);
});
