import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createApp as js } from "@farm.js/mini";
import { createApp as rust } from "@farm.js/mini/rust";
import { createApp as blood } from "@farm.js/mini/blood";
import { checkPages } from "./contract.mjs";

test("the Rust writer preserves the entire UTF-8 body with or without escaping", async () => {
  for (const options of [{}, { renderer: { renderToString: (html) => html } }]) {
    const native = rust(options);
    const portable = js(options);
    for (const body of [
      "",
      "plain",
      "雪".repeat(8192),
      "🌱".repeat(4096),
      "雪".repeat(8191) + "<&'\"",
      '"'.repeat(8192),
    ]) {
      const input = {
        metadata: { title: "A & B", description: "☀".repeat(1000) },
        default: () => body,
      };
      const bytes = await native.renderDocument(input);
      assert.ok(bytes instanceof Uint8Array);
      assert.equal(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        await portable.renderDocument(input),
      );
    }
  }
});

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
  test(name + " requires and calls its shell writer without a fallback", async (t) => {
    const addon = createRequire(import.meta.url)(
      `../dist/${name}-${process.platform}-${process.arch}.node`,
    );
    const original = addon.renderShell;
    t.after(() => {
      addon.renderShell = original;
    });
    const config = { shell: "<main>{{farm:bodyHtml}}</main>" };
    const page = { metadata: { title: "" }, default: () => "" };
    addon.renderShell = undefined;
    assert.throws(() => create(config), { code: "WRITER_UNAVAILABLE" });
    const cause = new Error("Shell failure.");
    addon.renderShell = () => {
      throw cause;
    };
    await assert.rejects(create(config).renderDocument(page), (error) => error === cause);
    for (const value of [null, "bad", new Uint8Array()]) {
      addon.renderShell = () => value;
      await assert.rejects(create(config).renderPage(page), { code: "INVALID_OUTPUT" });
    }
  });
}

test("all writers return identical, independent UTF-8 documents", async () => {
  const renderer = { renderToString: (html) => html };
  const shell = "雪{{farm:title}}{{farm:bodyHtml}}{{farm:description}}{{farm:title}}!";
  for (const config of [{}, { renderer }, { shell }, { shell, renderer }]) {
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
    // A Response copies its body, so check the buffers a host gets directly.
    const page = { metadata: { title: "A", description: "B" }, default: () => "C" };
    for (const app of apps.slice(1)) {
      const first = await app.renderDocument(page);
      const expected = Buffer.from(first);
      (await app.renderDocument(page)).fill(0);
      assert.deepEqual(Buffer.from(first), expected);
      assert.deepEqual(Buffer.from(await app.renderDocument(page)), expected);
    }
  }
});

test("a built writer fails when Node.js runs with --no-addons", () => {
  const script = `
    import assert from "node:assert/strict";
    for (const name of ["rust", "blood"]) {
      const { createApp } = await import("@farm.js/mini/" + name);
      assert.throws(
        () => createApp(),
        (error) =>
          error.code === "WRITER_UNAVAILABLE" && error.cause.code === "ERR_DLOPEN_DISABLED",
      );
    }
  `;
  execFileSync(process.execPath, ["--no-addons", "--input-type=module", "-e", script], {
    cwd: new URL("../", import.meta.url),
    stdio: "inherit",
  });
});

test("the native entries keep the types of the portable one", () => {
  const tsc = fileURLToPath(import.meta.resolve("typescript/bin/tsc"));
  const options = ["--noEmit", "--strict", "--skipLibCheck", "--module", "NodeNext"];
  const file = fileURLToPath(new URL("native-consumer.mts", import.meta.url));
  execFileSync(process.execPath, [tsc, ...options, "--target", "ES2024", file], {
    stdio: "inherit",
  });
});
