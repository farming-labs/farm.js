import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { createApp } from "@farm.js/mini";
import { checkPages } from "./contract.mjs";

checkPages(createApp);

test("a native writer that was never built fails when the app is created", () => {
  const script = `
    import assert from "node:assert/strict";
    for (const path of ["@farm.js/mini/rust", "@farm.js/mini/blood"]) {
      const { createApp } = await import(path);
      assert.throws(() => createApp(), (error) => {
        assert.equal(error.code, "WRITER_UNAVAILABLE");
        assert.match(error.message, /build:/);
        return /^(?:MODULE_NOT_FOUND|ERR_DLOPEN_DISABLED)$/.test(error.cause.code);
      });
    }
  `;
  execFileSync(process.execPath, ["--no-addons", "--input-type=module", "-e", script], {
    cwd: new URL("../", import.meta.url),
    stdio: "inherit",
  });
});
