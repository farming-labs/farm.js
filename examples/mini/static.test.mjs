import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createApp } from "@farm.js/mini";

const target = process.env.CARGO_TARGET_DIR
  ? resolve(process.env.CARGO_TARGET_DIR)
  : fileURLToPath(new URL("./static-server/target/", import.meta.url));
const binary = join(
  target,
  "release",
  process.platform === "win32" ? "mini-static.exe" : "mini-static",
);

async function fixture(t, entries) {
  const dir = await mkdtemp(join(tmpdir(), "mini-public-"));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, "public.json");
  await writeFile(path, JSON.stringify(entries));
  return path;
}

async function start(path) {
  const child = spawn(binary, [path], { stdio: ["ignore", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout });
  const exit = once(child, "exit");
  const deadline = setTimeout(() => child.kill("SIGKILL"), 15000);
  try {
    const base = await Promise.race([
      once(lines, "line").then(([line]) => line),
      exit.then(() => {
        throw new Error("Static server exited before listening.");
      }),
    ]);
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
    return {
      base,
      async stop() {
        child.kill("SIGTERM");
        const [code, signal] = await exit;
        clearTimeout(deadline);
        if (process.platform !== "win32") assert.deepEqual([code, signal], [0, null]);
      },
    };
  } catch (error) {
    clearTimeout(deadline);
    child.kill("SIGKILL");
    throw error;
  } finally {
    lines.close();
  }
}

test("serve only the selected public export until restart", async (t) => {
  const bytes = await createApp().renderDocument({
    metadata: { title: "A & B" },
    default: () => "☀ <north>",
  });
  assert.ok(bytes instanceof Uint8Array);
  const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const path = await fixture(t, [
    { path: "/docs/start", kind: "html", body: html },
    { path: "/guide.css", kind: "css", body: "body{}" },
    { path: "/logo.svg", kind: "svg", body: "<svg/>", revalidate: true },
  ]);
  const host = await start(path);
  try {
    const url = host.base + "/docs/start";
    const first = await fetch(url + "?lang=en", { headers: { Cookie: "theme=dark" } });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "private, no-store");
    assert.equal(first.headers.get("x-content-type-options"), "nosniff");
    assert.equal(first.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(await first.text(), html);
    const head = await fetch(url, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(Buffer.byteLength(html)));
    assert.equal(await head.text(), "");
    const style = await fetch(host.base + "/guide.css");
    assert.equal(style.headers.get("content-type"), "text/css; charset=utf-8");
    assert.equal(await style.text(), "body{}");
    assert.equal(style.headers.get("cache-control"), "private, no-store");
    for (const method of ["GET", "HEAD"]) {
      const logo = await fetch(host.base + "/logo.svg", { method });
      assert.equal(logo.status, 200);
      assert.equal(logo.headers.get("content-type"), "image/svg+xml");
      assert.equal(logo.headers.get("cache-control"), "public, max-age=0, must-revalidate");
      assert.equal(logo.headers.get("content-length"), "6");
      assert.equal(await logo.text(), method === "GET" ? "<svg/>" : "");
    }
    for (const route of ["/", "/docs/start/extra", "/docs%2Fstart", "/public.json", "/live"]) {
      const missing = await fetch(host.base + route);
      assert.equal(missing.status, 404);
      await missing.text();
    }
    const post = await fetch(url, { method: "POST", body: "data" });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get("allow"), "GET, HEAD");
    await post.text();
    await writeFile(path, JSON.stringify([{ path: "/", kind: "html", body: "updated" }]));
    assert.equal(await (await fetch(url)).text(), html);
  } finally {
    await host.stop();
  }
  const next = await start(path);
  try {
    assert.equal((await fetch(next.base + "/docs/start")).status, 404);
    assert.equal(await (await fetch(next.base)).text(), "updated");
  } finally {
    await next.stop();
  }
});

test("reject an invalid export before advertising a port", async (t) => {
  const entry = { path: "/guide", kind: "html", body: "ok" };
  const file = await fixture(t, []);
  for (const invalid of [
    "{",
    "[]",
    JSON.stringify([entry, entry]),
    JSON.stringify([{ ...entry, kind: "binary" }]),
    JSON.stringify([{ ...entry, revalidate: "yes" }]),
    JSON.stringify([{ ...entry, path: "/../secret" }]),
  ]) {
    await writeFile(file, invalid);
    const result = spawnSync(binary, [file], { encoding: "utf8", timeout: 10000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /public export/i);
  }
});
