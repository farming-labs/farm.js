import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { findServedApp } from "./served-app";

// The `<style>` blocks of Vue and Svelte components. The browser never loads the modules of a page
// that does not hydrate, so the document links their styles. serve.mjs adds the pages.

function readProject() {
  const [renderer, server] = test.info().project.name.split("-");
  test.skip(renderer !== "vue" && renderer !== "svelte", "Components with style blocks");
  return { renderer, server };
}

test("a page that does not hydrate has the styles of its components", async ({ page }) => {
  readProject();
  await page.goto("/styled-page");
  await expect(page.locator("#styled-page")).toHaveCSS("padding-top", "7px");
  await expect(page.locator("#styled-card")).toHaveCSS("padding-top", "7px");
});

test("a page that hydrates has the styles of its components", async ({ page }) => {
  readProject();
  await page.goto("/styled-page/live");
  await expect(page.locator("#styled-count")).toHaveCSS("padding-top", "7px");
  await expect(page.locator("#live-card")).toHaveCSS("padding-top", "7px");
});

for (const { name, url, component, selector, keepsState } of [
  {
    name: "a component only the server renders",
    url: "/styled-page",
    component: "Card",
    selector: "#styled-card",
    keepsState: false,
  },
  {
    name: "a component the browser runs, in place",
    url: "/styled-page/live",
    component: "live/LiveCard",
    selector: "#live-card",
    keepsState: true,
  },
]) {
  test(`farm dev shows an edit to the styles of ${name}`, async ({ page }) => {
    const { renderer, server } = readProject();
    test.skip(server !== "dev", "Edits in farm dev");
    const file = path.join(
      await findServedApp(),
      "src/app/styled-page",
      `${component}.${renderer}`,
    );
    const original = await readFile(file, "utf8");

    await page.goto(url);
    const styled = page.locator(selector);
    await expect(styled).toHaveCSS("padding-top", "7px");
    const count = page.locator("#styled-count");
    if (keepsState) {
      await expect(async () => {
        await count.click();
        await expect(count).not.toHaveText("0", { timeout: 500 });
      }).toPass();
    }
    const state = keepsState ? await count.textContent() : null;
    try {
      // Twice: the first edit replaces the document's link with a style element.
      for (const padding of ["9px", "11px"]) {
        await writeFile(file, original.replace("padding-top: 7px", `padding-top: ${padding}`));
        await expect(styled).toHaveCSS("padding-top", padding);
      }
      if (keepsState) await expect(count).toHaveText(state!);
    } finally {
      await writeFile(file, original);
    }
    await expect(styled).toHaveCSS("padding-top", "7px");
  });
}
