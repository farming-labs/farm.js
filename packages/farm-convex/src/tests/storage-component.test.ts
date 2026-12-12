import { describe, expect, it } from "vitest";

import * as storage from "../component/storage.js";
import { createComponentContext, runHandler } from "./component-context.js";

const keys = [
  "cache:a",
  "cache:😀",
  "cache:\u{10FFFF}",
  "cachf",
  "other:😀",
  "😀:root",
  "\u{10FFFF}:last",
];

async function contextWithKeys() {
  const component = createComponentContext();
  for (const key of keys) {
    await runHandler(storage.setItem, component.context, { key, value: "1" });
  }
  return component;
}

describe("storage prefix scans", () => {
  it("lists keys whose next character is outside the BMP", async () => {
    const { context } = await contextWithKeys();
    const list = (prefix: string) => runHandler<string[]>(storage.listKeys, context, { prefix });

    expect(await list("cache:")).toEqual(["cache:a", "cache:😀", "cache:\u{10FFFF}"]);
    expect([...(await list(""))].sort()).toEqual([...keys].sort());
    expect(await list("\u{10FFFF}")).toEqual(["\u{10FFFF}:last"]);
  });

  it("clears every key with the prefix and nothing else", async () => {
    const { context, rows } = await contextWithKeys();

    await expect(runHandler(storage.clearItems, context, { prefix: "cache:" })).resolves.toBe(3);
    const remaining = rows("storageItems").map((row) => row.key);
    expect(remaining.sort()).toEqual(["cachf", "other:😀", "😀:root", "\u{10FFFF}:last"].sort());
  });
});
