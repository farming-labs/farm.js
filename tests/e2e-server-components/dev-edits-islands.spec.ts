import { withEdit } from "./edit-source";
import { expect, test } from "./fixtures";

test.skip(
  process.env.FARM_SERVER_COMPONENTS_SERVER !== "dev" ||
    process.env.FARM_SERVER_COMPONENTS_MODE !== "islands",
  "Edits while farm dev serves islands",
);

for (const { when, crash } of [
  { when: "in its first render", crash: 'if (typeof window !== "undefined")' },
  { when: "after a click", crash: "if (count > start)" },
]) {
  test(`an island that crashes ${when} works again once it is fixed`, async ({ page }) => {
    const counter = page.getByRole("button", { name: /^Count/ });
    const failed: string[] = [];
    page.on("console", (message) => {
      if (message.text().includes("Could not hydrate Counter")) failed.push(message.text());
    });
    const line = "  return (";
    const throws = `  ${crash} throw new Error("browser only");\n${line}`;
    await withEdit("components/counter.tsx", line, throws, async () => {
      await page.goto("/");
      const overlay = page.getByRole("alertdialog");
      await expect(async () => {
        if (!(await overlay.isVisible())) await counter.click({ timeout: 250 });
        expect(failed).not.toHaveLength(0);
      }).toPass();
      await expect(overlay).toContainText("browser only");
      await overlay.getByRole("button", { name: "Dismiss" }).click();
      // The crashed island keeps the server's HTML, which does nothing.
      await counter.click();
      await expect(counter).toHaveText("Count: 5");
    });
    await expect(async () => {
      await counter.click();
      await expect(counter).not.toHaveText("Count: 5", { timeout: 250 });
    }).toPass({ timeout: 10_000 });
  });
}
