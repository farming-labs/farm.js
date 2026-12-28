import type { FarmDocsSidebarItem } from "@farm.js/core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import docsConfig from "../docs.config";

it("links each official plugin once in the plugin overview table", () => {
  const sidebar: FarmDocsSidebarItem[] = docsConfig.navigation.sidebar;
  const plugins = sidebar.find((item) => item.label === "Plugin Ecosystem");
  const official = plugins?.children?.find((item) => item.label === "Official Plugins");
  const expected = official?.children?.map(({ slug }) => slug).sort();

  const overview = readFileSync(
    new URL("../src/app/docs/plugins/page.md", import.meta.url),
    "utf8",
  );
  const section = overview.split(/^## /m).find((part) => /^Official plugins\r?\n/.test(part));
  const links = section?.matchAll(/^\|[ \t]*\[[^\]]+\]\(\/docs\/([^)]+)\)[ \t]*\|/gm);
  expect(Array.from(links ?? [], (match) => match[1]).sort()).toEqual(expected);
});
