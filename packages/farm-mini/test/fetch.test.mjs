import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { test } from "node:test";
import { createHandler } from "@farm.js/mini/node";
import { listen, siteUrl } from "./serve.mjs";

const page = {
  metadata: { title: "Guide" },
  markdown: "# Guide\n\n" + "Read this. ".repeat(200) + "\n\n## End\n\nDone.\n",
  default: () => "Read this. ".repeat(200),
};
const options = {
  metadata: { url: siteUrl },
  pages: { "/": page, "/guide": page, "/mcp-guide": page },
  redirects: { "/old": "/guide" },
};

test("a Web Request gets the same answer as node:http, with nothing compressed", async (t) => {
  const docs = await createHandler(options);
  const get = await listen(t, docs);
  // A host passes the method on by itself.
  const { fetch: answer } = docs;
  for (const path of [
    "/",
    "/guide",
    "/guide/",
    "/guide/?a=1",
    "/old?b=2",
    "/guide.md",
    "/guide.md?outline",
    "/guide.md?section=end",
    "/guide.md?section=none",
    "/mcp-guide",
    "/missing",
    "/missing.md",
    "/llms.txt",
    "/sitemap.xml",
    "/mcp/server-card",
    "/mcp",
  ])
    for (const method of ["GET", "HEAD", "POST"])
      for (const headers of [{}, { accept: "text/markdown" }, { "if-none-match": "*" }]) {
        const plain = { "accept-encoding": "identity", ...headers };
        const node = await get(path, plain, method);
        const web = await answer(
          new Request(siteUrl + path, { method, headers: { "accept-encoding": "br", ...headers } }),
        );
        const label = [method, path, JSON.stringify(headers)].join(" ");
        assert.equal(web.status, node.status, label);
        assert.equal(await web.text(), await node.text(), label);
        for (const name of ["content-type", "etag", "link", "location", "vary", "allow"])
          assert.equal(web.headers.get(name), node.headers.get(name), label + " " + name);
        // A Worker that gets a compressed body with this header compresses it again.
        assert.equal(web.headers.get("content-encoding"), null, label);
        const length = method === "HEAD" ? node.headers.get("content-length") : null;
        assert.equal(web.headers.get("content-length"), length, label);
      }

  await docs.revalidatePath("/guide", { ...page, default: () => "Edited" });
  assert.match(await (await answer(new Request(siteUrl + "/guide"))).text(), /Edited/);
});

test("the MCP server answers Web Requests under the same rules", async () => {
  const { fetch: answer } = await createHandler(options);
  const post = (body, headers) =>
    answer(
      new Request(siteUrl + "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
        duplex: "half",
      }),
    );
  const call = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "read_page", arguments: { path: "/guide", section: "end" } },
  });
  const res = await post(call);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal((await res.json()).result.content[0].text, "## End\n\nDone.\n");
  assert.equal((await post(call, { origin: siteUrl })).status, 200);
  assert.equal((await post(call, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post("{")).status, 400);
  assert.equal((await post()).status, 400);

  let sent = 0;
  const endless = new ReadableStream({
    pull(controller) {
      sent++;
      controller.enqueue(new Uint8Array(8192).fill(32));
    },
  });
  assert.equal((await post(endless)).status, 413);
  assert.ok(sent < 20, "read " + sent + " chunks");
});

test("a proxy can send the whole URL", async (t) => {
  const server = createServer(await createHandler(options)).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const ask = async (path) => {
    const req = request({ port: server.address().port, host: "127.0.0.1", path, agent: false });
    const [res] = await once(req.end(), "response");
    res.resume();
    return [res.statusCode, res.headers.location];
  };
  assert.deepEqual(await ask(siteUrl + "/guide?a"), [200, undefined]);
  assert.deepEqual(await ask("HTTP://public.example"), [200, undefined]);
  assert.deepEqual(await ask(siteUrl + "/old?a"), [301, "/guide?a"]);
  for (const path of ["*", "file:///guide"])
    assert.deepEqual(await ask(path), [404, undefined], path);
});
