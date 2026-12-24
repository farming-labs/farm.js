import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "./fixtures";

test.skip(
  process.env.FARM_SERVER_COMPONENTS_SERVER !== "dev" ||
    process.env.FARM_SERVER_COMPONENTS_MODE === "islands",
  "Edits while farm dev serves the rsc engine",
);

const source = path.resolve("examples/server-components/src");

/** Edits a file for the duration of `check`. */
async function withEdit(file: string, from: string, to: string, check: () => Promise<void>) {
  const target = path.join(source, file);
  const original = await readFile(target, "utf8");
  if (!original.includes(from)) throw new Error(`${file} does not contain ${from}`);
  await writeFile(target, original.replace(from, to));
  try {
    await check();
  } finally {
    await writeFile(target, original);
  }
}

/** Opens the home page and counts to 7. A reload or a new mount would start at 5 again. */
async function openCounter(page: Page) {
  const payloads: string[] = [];
  await page.goto("/");
  const counter = page.getByRole("button");
  await expect(async () => {
    if ((await counter.innerText()) === "Count: 5") await counter.click();
    await expect(counter).toHaveText("Count: 6", { timeout: 250 });
  }).toPass();
  await counter.click();
  await expect(counter).toHaveText("Count: 7");
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/" || pathname.endsWith(".rsc")) payloads.push(pathname);
  });
  return { counter, payloads };
}

test("an edited page or layout renders once and keeps client state", async ({ page }) => {
  const { counter, payloads } = await openCounter(page);
  const heading = page.getByRole("heading", { level: 1 });
  await withEdit("app/page.tsx", "<h1>Home</h1>", "<h1>Home edited</h1>", async () => {
    await expect(heading).toHaveText("Home edited");
    await expect(counter).toHaveText("Count: 7");
    // A second render would have asked for the page again by now.
    await page.waitForTimeout(500);
    expect(payloads).toEqual(["/index.rsc"]);
  });
  await expect(heading).toHaveText("Home");

  await withEdit(
    "app/layout.tsx",
    'title: "Server components contract"',
    'title: "Edited title"',
    () => expect(page).toHaveTitle("Edited title"),
  );
  await expect(page).toHaveTitle("Server components contract");
  await expect(counter).toHaveText("Count: 7");
});

test("an edited client component keeps its state and renders no page", async ({ page }) => {
  const { counter, payloads } = await openCounter(page);
  await withEdit("components/counter.tsx", 'label = "Count"', 'label = "Edited"', async () => {
    await expect(counter).toHaveText("Edited: 7");
    await page.waitForTimeout(500);
    await expect(counter).toHaveText("Edited: 7");
    expect(payloads).toEqual([]);
  });
  await expect(counter).toHaveText("Count: 7");
});

test("a page that does not compile shows the error over the page until it is fixed", async ({
  page,
}) => {
  const { counter } = await openCounter(page);
  const overlay = page.locator("vite-error-overlay");
  await withEdit("app/page.tsx", "<h1>Home</h1>", "<h1>Home</h1", () =>
    expect(overlay).toHaveCount(1),
  );
  await expect(overlay).toHaveCount(0);
  await expect(counter).toHaveText("Count: 7");
});
