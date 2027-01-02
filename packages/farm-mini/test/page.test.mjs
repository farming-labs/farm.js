import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "@farm.js/mini";
import { checkPages } from "./contract.mjs";

checkPages(createApp);

for (const name of ["rust", "blood"]) {
  test(name + " fails when the app is created if its writer was never built", async () => {
    const { createApp } = await import("@farm.js/mini/" + name);
    assert.throws(
      () => createApp(),
      (error) => {
        assert.equal(error.code, "WRITER_UNAVAILABLE");
        assert.ok(error.message.includes("build:" + name));
        assert.equal(error.cause.code, "MODULE_NOT_FOUND");
        return true;
      },
    );
  });
}
