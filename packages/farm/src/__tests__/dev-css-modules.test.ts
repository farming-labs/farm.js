// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { UserConfig } from "vite";
import { farmDevCssModulesPlugin } from "../server/dev-css-modules";

function readNames(config: UserConfig) {
  const hook = farmDevCssModulesPlugin().config as (
    config: UserConfig,
  ) => { css: { modules: { generateScopedName(name: string, file: string): string } } } | undefined;
  return hook(config)?.css.modules.generateScopedName;
}

describe("CSS module class names in farm dev", () => {
  it("come from the file's path in the project, not its content", () => {
    const names = readNames({ root: "/project" })!;
    const card = names("card", "/project/src/card.module.css");

    expect(card).toMatch(/^_card_[0-9a-f]{8}$/);
    expect(readNames({ root: "/elsewhere" })!("card", "/elsewhere/src/card.module.css")).toBe(card);
    expect(names("card", "/project/src/other/card.module.css")).not.toBe(card);
    // The stylesheet as text has the names its module exports.
    expect(names("card", "/project/src/card.module.css?inline")).toBe(card);
  });

  it("tell a Vue file's style blocks apart", () => {
    const names = readNames({ root: "/project" })!;
    const block = (index: number) =>
      `/project/src/Card.vue?vue&type=style&index=${index}&module=true&lang.module.css`;

    expect(names("card", block(0))).not.toBe(names("card", block(1)));
    // As a document links the block.
    expect(names("card", block(0).replace("?", "?direct&"))).toBe(names("card", block(0)));
  });

  it("are the app's own when it names them, and use its hash prefix", () => {
    expect(readNames({ css: { modules: false } })).toBeUndefined();
    expect(readNames({ css: { modules: { generateScopedName: "[local]" } } })).toBeUndefined();
    const file = "/project/src/card.module.css";
    expect(
      readNames({ root: "/project", css: { modules: { hashPrefix: "a" } } })!("card", file),
    ).not.toBe(readNames({ root: "/project" })!("card", file));
  });
});
