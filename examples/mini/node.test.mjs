import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { renderFiles } from "@farm.js/mini/node";
import { docs, server } from "./node.mjs";
import { site } from "./site.mjs";
import { markdown } from "./src/app/docs/start/page.mjs";

test("publish new guide content without restarting Node", async (t) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = "http://127.0.0.1:" + server.address().port + "/docs/start";
  assert.equal(await (await fetch(url + ".md")).text(), markdown);
  const metadata = { title: "Build & preview", description: "Run the production build." };
  await docs.revalidatePath("/docs/start", {
    metadata,
    markdown: "# Build & preview\n\nRun `pnpm build`.",
    default: () => ({ title: metadata.title, steps: ["pnpm build"] }),
  });
  assert.match(await (await fetch(url)).text(), /<h1>Build &amp; preview<\/h1>/);
  assert.match(await (await fetch(url + ".md")).text(), /pnpm build/);
});

test("the same pages export as files for a static host", async () => {
  const [{ stdout }, files] = await Promise.all([
    promisify(execFile)(process.execPath, ["--no-addons", "export-files.mjs"], {
      cwd: import.meta.dirname,
    }),
    renderFiles(site),
  ]);
  const output = stdout.trim();
  assert.deepEqual(
    (await readdir(output, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => relative(output, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
      .sort(),
    [...files.keys()].sort(),
  );
  const html = await readFile(join(output, "docs", "start.html"), "utf8");
  assert.match(html, /<link rel="canonical" href="https:\/\/example\.org\/docs\/start">/);
  assert.match(html, /<h1>Create &amp; run a Farm\.js app<\/h1>/);
});

test("Node serves the public snapshot and separate live React requests without addons", async (t) => {
  const child = spawn(process.execPath, ["--no-addons", "node.mjs"], {
    cwd: import.meta.dirname,
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  const exit = once(child, "exit");
  const address = await Promise.race([
    once(child.stdout, "data").then(([chunk]) => new URL(chunk.toString().trim())),
    exit.then(() => {
      throw new Error("Server stopped before listening.");
    }),
  ]);
  const get = (path, options) => fetch(new URL(path, address), options);
  assert.match(await (await get("")).text(), /<h1>Create &amp; run a Farm.js app<\/h1>/);
  assert.equal(await (await get("", { headers: { accept: "text/markdown" } })).text(), markdown);
  assert.equal(await (await get("/docs/start.md")).text(), markdown);
  for (const path of ["/sitemap.xml", "/llms.txt", "/llms-full.txt"]) {
    const body = await (await get(path)).text();
    assert.ok(body.includes("https://example.org/docs/start"));
    assert.doesNotMatch(body, /live/);
  }
  assert.match(await (await get("/robots.txt")).text(), /Sitemap: https:\/\/example\.org/);
  assert.match(await (await get("/docs/begin")).text(), /<h1>Create &amp; run/);
  const missing = await get("/docs/missing");
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<h1>Page not found<\/h1>/);
  const params = { name: "search_pages", arguments: { query: "pnpm" } };
  const found = await get("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
  });
  assert.equal((await found.json()).result.structuredContent.pages[0].path, "/docs/start");
  const first = await get("/live");
  assert.equal(first.headers.get("cache-control"), "private, no-store");
  const html = await first.text();
  assert.equal(first.headers.get("content-length"), String(Buffer.byteLength(html)));
  assert.match(html, /<meta property="og:title" content="Run locally">/);
  assert.match(html, /data-request="/);
  assert.notEqual(await (await get("/live")).text(), html);
  const head = await get("/live", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), first.headers.get("content-length"));
  assert.equal(await head.text(), "");
  assert.equal((await get("/live", { method: "POST" })).status, 405);
  child.kill("SIGTERM");
  const [code, signal] = await exit;
  assert.ok(code === 0 || (process.platform === "win32" && signal === "SIGTERM"));
});
