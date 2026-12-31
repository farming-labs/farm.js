import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@farm.js/mini/config";
import { createFarmApp } from "@farm.js/mini";
import { react } from "../../farm-react/dist/index.mjs";
import { preact } from "../../farm-preact/dist/index.mjs";
import { createElement } from "react";
import { h } from "preact";

for (const [descriptor, element] of [
  [react(), createElement],
  [preact(), h],
]) {
  test("render with the installed Farm.js " + descriptor.name + " adapter", async () => {
    const config = defineConfig({
      root: fileURLToPath(new URL("../../farm-" + descriptor.name, import.meta.url)),
      renderer: descriptor,
    });
    const app = createFarmApp(config);
    const page = {
      metadata: { title: "Index" },
      default: ({ name }) => element("h1", null, name),
    };
    const props = { name: "A & B" };
    const html = await (await app.renderPage(page, props)).text();
    assert.match(html, /<body><h1>A &amp; B<\/h1><\/body>/);
    assert.equal(Buffer.from(await app.renderDocument(page, props)).toString(), html);
  });
}
