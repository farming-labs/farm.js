import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";
import { createFarmApp as js } from "@farm.js/mini/js";
import { createFarmApp as rust } from "@farm.js/mini/rust";
import { createFarmApp as blood } from "@farm.js/mini/blood";
import { checkPages } from "./contract.mjs";

describe("Rust", () => checkPages(rust));
describe("Blood", () => checkPages(blood));

for (const [name, create] of [
  ["rust", rust],
  ["blood", blood],
]) {
  test(name + " rejects broken bindings without a retry", async (t) => {
    const addon = createRequire(import.meta.url)(
      `../dist/${name}-${process.platform}-${process.arch}.node`,
    );
    const original = addon.render;
    t.after(() => {
      addon.render = original;
    });
    addon.render = null;
    assert.throws(() => create(), { code: "WRITER_UNAVAILABLE" });
    const page = { metadata: { title: "Index" }, default: () => "body" };
    const cause = new Error("Native render failed.");
    let calls = 0;
    addon.render = () => {
      calls++;
      throw cause;
    };
    await assert.rejects(create().renderPage(page), (error) => error === cause);
    assert.equal(calls, 1);
    for (const value of ["bad", new Uint8Array(), null]) {
      addon.render = () => value;
      await assert.rejects(create().renderPage(page), { code: "INVALID_OUTPUT" });
    }
  });
}

test("all writers return identical, independent UTF-8 documents", async () => {
  for (const config of [{}, { renderer: { renderToString: (html) => html } }]) {
    const apps = [js, rust, blood].map((create) => create(config));
    const inputs = [
      "",
      "&".repeat(32768),
      "\n\rA<🦊>e\u0301",
      "雪".repeat(50000),
      "</title><script>alert(1)</script>",
      "a".repeat(8192) + "'<&>\"",
    ];
    const pages = await Promise.all(
      inputs.map((value) => {
        const page = { metadata: { title: value, description: value }, default: () => value };
        return Promise.all(apps.map((app) => app.renderPage(page)));
      }),
    );
    for (const [reference, ...actual] of pages) {
      const bytes = await reference.bytes();
      for (const response of actual) assert.deepEqual(await response.bytes(), bytes);
    }
  }
});
