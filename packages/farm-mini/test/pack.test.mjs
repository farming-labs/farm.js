import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pack } from "./pack.mjs";

test("packed JS and declarations work without native addons or a renderer", (t) => {
  const { node, compile } = pack(t);
  compile("consumer.ts");
  node("--no-addons", "consumer.js");
  compile(
    "node-consumer.ts",
    "--typeRoots",
    fileURLToPath(new URL("../node_modules/@types", import.meta.url)),
    "--types",
    "node",
  );
  node("--no-addons", "node-consumer.js");
});

test("a host that only calls createApp never loads the public docs code", (t) => {
  const { dir, node } = pack(t);
  for (const file of ["directory", "dynamic", "router"]) {
    unlinkSync(join(dir, "dist", file + ".js"));
  }
  node(
    "--no-addons",
    "--input-type=module",
    "-e",
    `
    import { createHandler, renderFiles } from "@farm.js/mini/node";
    const page = { metadata: { title: "Guide" }, default: () => "Hello" };
    const site = { metadata: { url: "https://example.org" }, pages: { "/": page } };
    await createHandler(site);
    await renderFiles(site);
  `,
  );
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
      await assert.rejects(load({ metadata: { url: "https://example.org" }, pages: { "/": page } }), {
        code: "ERR_MODULE_NOT_FOUND",
      });
    }
  `,
  );
});
