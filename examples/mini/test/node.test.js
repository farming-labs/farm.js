import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { request } from "node:http";
import { join, relative } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { renderFiles } from "@farm.js/mini/node";
import { createElement } from "react";
import { docs, server } from "../server.ts";
import { site } from "../src/site.ts";
import { markdown } from "../src/app/docs/start/page.tsx";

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
    default: () => createElement("h1", null, metadata.title),
  });
  assert.match(await (await fetch(url)).text(), /<h1>Build &amp; preview<\/h1>/);
  assert.match(await (await fetch(url + ".md")).text(), /pnpm build/);
});

test("print a single page without starting a server", async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--no-addons", "--import", "tsx", "scripts/render.ts"],
    { cwd: new URL("../", import.meta.url) },
  );
  assert.match(stdout, /^<!doctype html>/);
  assert.match(stdout, /<h1>Create &amp; run a Farm\.js app<\/h1>/);
  assert.match(stdout, /<code>pnpm dev<\/code>/);
  assert.match(stdout, /<meta property="og:title" content="Create &amp; run a Farm\.js app">/);
});

test("the same pages export as files for a static host", async () => {
  const [{ stdout }, files] = await Promise.all([
    promisify(execFile)(
      process.execPath,
      ["--no-addons", "--import", "tsx", "scripts/export-files.ts"],
      {
        cwd: new URL("../", import.meta.url),
      },
    ),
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
  const index = await readFile(join(output, "index.html"), "utf8");
  assert.match(index, /<h1>Farm\.js Mini<\/h1>/);
  assert.ok(index.includes('href="/users/ada"'));
  assert.ok(!index.includes('href="/live"'));
  assert.match(index, /<style>/);
  assert.match(await readFile(join(output, "404.html"), "utf8"), /<h1>Page not found<\/h1>/);
  const ada = await readFile(join(output, "users", "ada.html"), "utf8");
  assert.match(ada, /<title>User ada \| Farm\.js Mini<\/title>/);
  assert.ok(!ada.includes('href="/users/grace"'));
  assert.ok(!files.has("users/grace.html") && !files.has("live.html"));
  const html = await readFile(join(output, "docs", "start.html"), "utf8");
  assert.match(html, /<link rel="canonical" href="https:\/\/example\.org\/docs\/start">/);
  assert.match(html, /<h1>Create &amp; run a Farm\.js app<\/h1>/);
});

test("Node serves fixed and dynamic React pages without addons", async (t) => {
  const child = spawn(process.execPath, ["--no-addons", ".farm/build/server.js"], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, NODE_ENV: "production", PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exit = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exit;
  });
  const address = await Promise.race([
    once(child.stdout, "data").then(([chunk]) => new URL(chunk.toString().trim())),
    exit.then(() => {
      throw new Error("Server stopped before listening.");
    }),
  ]);
  assert.equal(address.pathname, "/");
  const get = (path, options) => fetch(new URL(path, address), options);
  const home = await get("/");
  assert.equal(home.status, 200);
  const index = await home.text();
  for (const path of [
    "/docs/start",
    "/users/ada",
    "/live",
    "/missing",
    "/docs/start.md",
    "/sitemap.xml",
    "/llms.txt",
  ]) {
    assert.ok(index.includes(`href="${path}"`), path);
  }
  assert.ok(index.includes("users/[id]/page.tsx"));
  assert.doesNotMatch(index, /<script(?! type="application\/ld\+json")/);
  const guide = await (await get("/docs/start")).text();
  assert.match(guide, /<h1>Create &amp; run a Farm\.js app<\/h1>/);
  assert.match(guide, /<title>Create &#38; run a Farm\.js app \| Farm\.js Mini<\/title>/);
  assert.doesNotMatch(guide, /<script[^>]+src=/);
  assert.equal(await (await get("/docs/start")).text(), guide);
  assert.equal(
    await (await get("/docs/start", { headers: { accept: "text/markdown" } })).text(),
    markdown,
  );
  assert.equal(await (await get("/docs/start.md")).text(), markdown);
  const user = await get("/users/grace");
  assert.equal(user.status, 200);
  assert.equal(user.headers.get("cache-control"), "private, no-store");
  const profile = await user.text();
  assert.match(profile, /<title>User grace \| Farm\.js Mini<\/title>/);
  assert.ok(profile.includes('href="/users/ada"'));
  assert.ok(profile.includes('rel="canonical" href="https://example.org/users/grace"'));
  assert.match(profile, /<h1>User (?:<!-- -->)?grace<\/h1>/);
  for (const path of ["/sitemap.xml", "/llms.txt", "/llms-full.txt"]) {
    const body = await (await get(path)).text();
    assert.ok(body.includes("https://example.org/docs/start"));
    assert.doesNotMatch(body, /live|\/users\//);
  }
  assert.match(await (await get("/robots.txt")).text(), /Sitemap: https:\/\/example\.org/);
  assert.match(await (await get("/docs/begin")).text(), /<h1>Create &amp; run/);
  const missing = await get("/docs/missing");
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<h1>Page not found<\/h1>/);
  const proxy = request({
    host: address.hostname,
    port: address.port,
    path: "http://example.org/live?a=1",
  });
  const [forwarded] = await once(proxy.end(), "response");
  assert.equal(forwarded.statusCode, 200);
  assert.match(Buffer.concat(await forwarded.toArray()).toString(), /data-request="/);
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
  assert.match(html, /<meta property="og:title" content="Live render \| Farm\.js Mini">/);
  assert.match(html, /data-request="/);
  const id = html.match(/data-request="([0-9a-f-]{36})"/)?.[1];
  assert.ok(id && html.includes(`<code>${id}</code>`));
  assert.ok(html.includes('href="/live"'));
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
