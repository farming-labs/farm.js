import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { Miniflare } from "miniflare";
import { html, markdown } from "./runtime-site.mjs";

/** Read the bytes on the wire. `fetch` would decode them and hide a body compressed twice. */
async function read(url, { method = "GET", headers, body } = {}) {
  const req = request(url, { method, headers, agent: false });
  const [res] = await once(req.end(body), "response");
  const bytes = Buffer.concat(await res.toArray());
  const decode = { br: brotliDecompressSync, gzip: gunzipSync }[res.headers["content-encoding"]];
  const text = (decode && bytes.length ? decode(bytes) : bytes).toString();
  return { status: res.statusCode, headers: res.headers, text };
}

async function checkSite(origin) {
  const file = await read(origin + "/files/42");
  assert.equal(file.status, 200);
  assert.equal(file.headers["cache-control"], "private, no-store");
  assert.match(file.text, /<body>File 42</);
  for (const encoding of ["identity", "gzip", "br", "gzip, deflate, br"]) {
    const page = await read(origin + "/share", { headers: { "accept-encoding": encoding } });
    assert.equal(page.status, 200);
    assert.ok(page.text.startsWith("<!doctype html>") && page.text.includes(html), encoding);
  }
  const source = await read(origin + "/share", { headers: { accept: "text/markdown" } });
  assert.equal(source.text, markdown);
  const part = await read(origin + "/share.md?section=stop-sharing");
  assert.equal(part.text, "## Stop sharing\n\nRemove them.\n");
  const { etag } = (await read(origin + "/share")).headers;
  const cached = await read(origin + "/share", { headers: { "if-none-match": etag } });
  assert.deepEqual([cached.status, cached.text], [304, ""]);
  const head = await read(origin + "/share", { method: "HEAD" });
  assert.deepEqual([head.status, head.text], [200, ""]);
  const moved = await read(origin + "/old?a=1");
  assert.deepEqual([moved.status, moved.headers.location], [301, "/share?a=1"]);
  assert.equal((await read(origin + "/missing")).status, 404);

  const ask = (body) =>
    read(origin + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
  const found = await ask(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "search_pages", arguments: { query: "How do I stop sharing?" } },
    }),
  );
  const [page] = JSON.parse(found.text).result.structuredContent.pages;
  assert.deepEqual([page.path, page.section], ["/share", "stop-sharing"]);
  assert.equal((await ask(" ".repeat(70_000))).status, 413);
}

for (const [runtime, ...flags] of [["bun"], ["deno", "run", "--allow-all", "--no-lock"]]) {
  const installed = spawnSync(runtime, ["--version"], { stdio: "ignore" }).status === 0;
  for (const mode of ["fetch", "listener"]) {
    test(`${runtime} serves the docs with its ${mode}`, { skip: !installed }, async (t) => {
      const file = fileURLToPath(new URL("runtime-server.mjs", import.meta.url));
      const server = spawn(runtime, [...flags, file, mode], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      t.after(() => server.kill());
      const [line] = await Promise.race([
        once(server.stdout, "data"),
        once(server, "exit").then(([code]) => assert.fail(`${runtime} exited with ${code}`)),
      ]);
      await checkSite(line.toString().trim());
    });
  }
}

test("a Cloudflare Worker serves the docs, compressed once", async (t) => {
  const dist = new URL("../dist/", import.meta.url);
  const esm = (path, contents) => ({ type: "ESModule", path, contents });
  const worker = new Miniflare({
    compatibilityDate: "2026-07-01",
    compatibilityFlags: ["nodejs_compat"],
    modules: [
      esm(
        "worker.js",
        `import { createHandler } from "./dist/node.js";
        import { options } from "./site.js";
        const docs = await createHandler(options);
        export default { fetch: docs.fetch };`,
      ),
      esm("site.js", readFileSync(new URL("runtime-site.mjs", import.meta.url), "utf8")),
      ...readdirSync(dist)
        .filter((file) => file.endsWith(".js"))
        .map((file) => esm("dist/" + file, readFileSync(new URL(file, dist), "utf8"))),
    ],
  });
  t.after(() => worker.dispose());
  await checkSite((await worker.ready).origin);
});
