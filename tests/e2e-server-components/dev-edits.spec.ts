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
async function withSource(
  file: string,
  edit: (source: string) => string,
  check: () => Promise<void>,
) {
  const target = path.join(source, file);
  const original = await readFile(target, "utf8");
  await writeFile(target, edit(original));
  // Vite's watcher reports a file once in 50 ms and drops a change that comes sooner.
  const reportsAgain = new Promise((resolve) => setTimeout(resolve, 100));
  try {
    await check();
  } finally {
    await reportsAgain;
    await writeFile(target, original);
  }
}

/** Replaces a part of a file for the duration of `check`. */
function withEdit(file: string, from: string, to: string, check: () => Promise<void>) {
  const edit = (original: string) => {
    if (!original.includes(from)) throw new Error(`${file} does not contain ${from}`);
    return original.replace(from, to);
  };
  return withSource(file, edit, check);
}

/** Clicks the counter once the page is interactive. */
async function hydrated(page: Page) {
  const counter = page.getByRole("button");
  await expect(async () => {
    if ((await counter.innerText()) === "Count: 5") await counter.click();
    await expect(counter).toHaveText("Count: 6", { timeout: 250 });
  }).toPass();
  return counter;
}

/** Opens the home page and counts to 7. A reload or a new mount would start at 5 again. */
async function openCounter(page: Page) {
  const payloads: string[] = [];
  await page.goto("/");
  const counter = await hydrated(page);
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

test("a client component that starts to throw shows error.tsx until it is fixed", async ({
  page,
}) => {
  const boundary = page.getByTestId("error-boundary");
  const withCounter = `import { Counter } from "../../../components/counter";
export default function Page() {
  return <Counter start={5} />;
}
`;
  await withSource(
    "app/next/broken/page.tsx",
    () => withCounter,
    async () => {
      await page.goto("/next/broken");
      await hydrated(page);
      // Twice: the document that shows error.tsx never loaded the component it waits for.
      for (let round = 0; round < 2; round++) {
        await withEdit(
          "components/counter.tsx",
          "  const [",
          '  throw new Error("failed");\n  const [',
          async () => {
            await expect(boundary).toBeVisible();
            // The document hears of the next edit once its scripts run.
            await page.waitForFunction(() => "__FARM_RSC_HYDRATED" in globalThis);
          },
        );
        await expect(boundary).toHaveCount(0);
        await hydrated(page);
      }
    },
  );
  await expect(boundary).toBeVisible();
});

for (const { when, crash } of [
  { when: "in its first render", crash: 'if (typeof window !== "undefined")' },
  { when: "after a click", crash: "if (count > start)" },
]) {
  test(`a page that crashes in the browser ${when} comes back once it is fixed`, async ({
    page,
  }) => {
    const line = "  return (";
    const throws = `  ${crash} throw new Error("browser only");\n${line}`;
    await withEdit("components/counter.tsx", line, throws, async () => {
      const failed = page.waitForEvent("pageerror");
      await page.goto("/");
      await expect(async () => {
        if (when === "after a click") await page.getByRole("button", { name: "Count: 5" }).click();
        await expect(page.getByRole("alertdialog")).toBeVisible({ timeout: 250 });
      }).toPass();
      expect((await failed).message).toBe("browser only");
    });
    await hydrated(page);
  });
}

for (const { name, file, before } of [
  { name: "a page", file: "app/page.tsx", before: "  return (" },
  { name: "a client component", file: "components/counter.tsx", before: "  const [" },
]) {
  test(`${name} that throws shows the error page with its source until it is fixed`, async ({
    page,
  }) => {
    const { counter } = await openCounter(page);
    const heading = page.getByRole("heading", { level: 1 });
    // The error page hears of the next edit once it is connected to the dev server.
    const connected = page.waitForEvent("console", (message) =>
      message.text().includes("[vite] connected"),
    );
    await withEdit(file, before, `  throw new Error("it failed");\n${before}`, async () => {
      await expect(heading).toHaveText("Something went wrong");
      await expect(page.getByText("it failed", { exact: true })).toBeVisible();
      await expect(page.getByText(`src/${file}:5:9`, { exact: true })).toBeVisible();
      await connected;
    });
    await expect(heading).toHaveText("Home");
    await expect(counter).toHaveText("Count: 5");
  });
}
