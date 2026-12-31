import { readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pack } from "./pack.mjs";

test("packed JS and declarations work without native addons or a renderer", (t) => {
  const { dir, node, compile } = pack(t);
  for (const file of readdirSync(join(dir, "dist"))) {
    if (file.endsWith(".node")) unlinkSync(join(dir, "dist", file));
  }
  compile("consumer.mts");
  node("--no-addons", "consumer.mjs");
  compile(
    "node-consumer.mts",
    "--typeRoots",
    fileURLToPath(new URL("../node_modules/@types", import.meta.url)),
    "--types",
    "node",
  );
  node("--no-addons", "node-consumer.mjs");
  node(
    "--input-type=module",
    "-e",
    `
    import assert from "node:assert/strict";
    for (const path of ["@farm.js/mini", "@farm.js/mini/rust", "@farm.js/mini/blood"]) {
      const { createApp } = await import(path);
      assert.throws(() => createApp(), error =>
        error.code === "WRITER_UNAVAILABLE" && error.cause.code === "MODULE_NOT_FOUND" && /build:/.test(error.message)
      );
    }
  `,
  );
});
