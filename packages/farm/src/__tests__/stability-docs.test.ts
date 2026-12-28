// @vitest-environment node

import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

const packagesDir = new URL("../../../", import.meta.url);

describe("stability docs", () => {
  it("gives every published package a stability level", async () => {
    const page = await fs.readFile(
      new URL("../../../../docs/src/app/docs/stability/page.md", import.meta.url),
      "utf8",
    );
    const entries = await fs.readdir(packagesDir, { withFileTypes: true });
    const published: string[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      let manifest: { name?: string; private?: boolean };
      try {
        manifest = JSON.parse(
          await fs.readFile(new URL(`${entry.name}/package.json`, packagesDir), "utf8"),
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (manifest.private === true || !manifest.name) continue;
      published.push(manifest.name);
    }

    expect(published.length).toBeGreaterThan(0);
    const missing = published.filter((name) => !page.includes(`\`${name}\``)).sort();
    expect(missing).toEqual([]);
  });
});
