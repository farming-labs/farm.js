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

test("a host that only calls createApp never loads the public docs code", (t) => {
  const { dir, node } = pack(t);
  for (const file of ["handler", "site", "response", "mcp", "markdown"]) {
    unlinkSync(join(dir, "dist", file + ".js"));
  }
  node(
    "--no-addons",
    "--input-type=module",
    "-e",
    `
    import assert from "node:assert/strict";
    import { createApp, createHandler, renderFiles } from "@farm.js/mini/node";
    const page = { metadata: { title: "Live" }, default: () => "Now" };
    assert.match((await createApp().renderDocument(page)).toString(), /<body>Now</);
    for (const load of [createHandler, renderFiles]) {
      await assert.rejects(load({ metadataBase: "https://example.org", pages: { "/": page } }), {
        code: "ERR_MODULE_NOT_FOUND",
      });
    }
  `,
  );
});
