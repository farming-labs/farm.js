import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

it("requires a visible catalog row for each example folder", () => {
  const root = mkdtempSync(path.join(tmpdir(), "farm-example-catalog-"));
  try {
    function directory(relative: string) {
      const dir = path.join(root, relative);
      mkdirSync(dir, { recursive: true });
      return dir;
    }
    const script = "scripts/check-docs-navigation.mjs";
    const page = path.join(directory("docs/src/app/docs/examples"), "page.md");
    directory("scripts");
    directory("packages");
    copyFileSync(
      new URL("../../scripts/check-docs-navigation.mjs", import.meta.url),
      path.join(root, script),
    );
    for (const name of ["mobile", "mobile-minimal", "stripe-integrations/sqlite"]) {
      writeFileSync(path.join(directory(`examples/${name}`), "package.json"), "{}");
    }
    writeFileSync(
      path.join(root, "docs/docs.config.ts"),
      'const sidebar = [{ slug: "examples" }] satisfies FarmDocsSidebarItem[];',
    );
    const header = "| Example | Shows |\n| --- | --- |";
    const table = [
      "## Example apps",
      "",
      header,
      "| [examples/mobile-minimal](https://example.org/mobile-minimal) | See examples/mobile. |",
      "",
    ].join("\n");
    const row = "| examples/mobile | Native tabs. |";
    const groupRow = "| examples/stripe-integrations/\\* | Billing apps. |";
    const check = () => spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });

    const hiddenTable = `${header}\n${row}`;
    writeFileSync(
      page,
      `${table}${groupRow}\n\n<!--\n${hiddenTable}\n-->\n\n~~~md\n${hiddenTable}\n~~~\n\n${row}\n`,
    );
    const hidden = check();
    expect(hidden.status).toBe(1);
    expect(hidden.stderr).toContain("  - examples/mobile\n");

    writeFileSync(page, `${table}${row}\n`);
    const missingGroup = check();
    expect(missingGroup.status).toBe(1);
    expect(missingGroup.stderr).toContain("  - examples/stripe-integrations\n");

    writeFileSync(page, `${table}${row}\n${groupRow}\n`);
    expect(check().status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
