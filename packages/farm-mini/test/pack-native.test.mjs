import { test } from "node:test";
import { pack } from "./pack.mjs";

test("packed native entries load the selected host addon and propagate errors", (t) => {
  const { node, compile } = pack(t);
  compile("native-consumer.mts");
  node("native-consumer.mjs");
  node(
    "--no-addons",
    "--input-type=module",
    "-e",
    `
    import assert from "node:assert/strict";
    for (const name of ["@farm.js/mini", "@farm.js/mini/blood", "@farm.js/mini/rust"]) {
      const { createFarmApp } = await import(name);
      assert.throws(() => createFarmApp(), error =>
        error.code === "WRITER_UNAVAILABLE" && error.cause.code === "ERR_DLOPEN_DISABLED"
      );
    }
  `,
  );
});
