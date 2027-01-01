import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { createHandler } from "@farm.js/mini/node";
import { listen, metadataBase, serve } from "./serve.mjs";

const pages = {
  "/docs/start": {
    metadata: { title: "Start here", description: "Create a project." },
    markdown: "# Start here\n\nRun `pnpm dev`. Rotate keys later.\n",
    default: () => "Run pnpm dev.",
  },
  "/docs/keys": {
    metadata: { title: "Keys" },
    markdown: { path: "/files/keys.md", content: "# Keys\n\nRotate them monthly.\n" },
    default: () => "Rotate them monthly.",
  },
  "/docs/html": { metadata: { title: "HTML only" }, default: () => "Rotate" },
  "/draft": {
    metadata: { title: "Draft keys", robots: { index: false } },
    markdown: "# Draft",
    default: () => "Draft",
  },
};
const json = { "content-type": "application/json", accept: "application/json, text/event-stream" };

function client(get) {
  let id = 0;
  const send = (message, headers) =>
    get("/mcp", { ...json, ...headers }, "POST", JSON.stringify(message));
  async function call(method, params) {
    const res = await send({ jsonrpc: "2.0", id: ++id, method, params });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const reply = await res.json();
    assert.equal(reply.jsonrpc, "2.0");
    assert.equal(reply.id, id);
    return reply;
  }
  const tool = async (name, args) =>
    (await call("tools/call", { name, arguments: args })).result ?? {};
  return { send, call, tool };
}

test("an MCP client can list, search and read the public Markdown", async (t) => {
  const docs = await createHandler({ metadata: { metadataBase, title: "Example docs" }, pages });
  const { send, call, tool } = client(await listen(t, docs));
  const { result } = await call("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.deepEqual(result.capabilities, { tools: {} });
  assert.equal(result.serverInfo.title, "Example docs");
  assert.equal(result.serverInfo.name, "example.public/docs");
  const newest = await call("initialize", { protocolVersion: "1999-01-01" });
  assert.equal(newest.result.protocolVersion, "2025-11-25");
  const ready = await send({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(ready.status, 202);
  assert.equal(await ready.text(), "");
  assert.deepEqual((await call("ping")).result, {});

  const { tools } = (await call("tools/list")).result;
  assert.deepEqual(
    tools.map(({ name }) => name),
    ["list_pages", "search_pages", "read_page"],
  );
  for (const { inputSchema, annotations } of tools) {
    assert.equal(inputSchema.type, "object");
    assert.equal(annotations.readOnlyHint, true);
  }
  // Clients validate structured results against these.
  assert.deepEqual(
    tools.map(({ outputSchema }) => outputSchema?.required),
    [["pages"], ["pages"], undefined],
  );

  const list = await tool("list_pages");
  assert.deepEqual(list.structuredContent.pages, [
    {
      path: "/docs/start",
      title: "Start here",
      url: metadataBase + "/docs/start",
      description: "Create a project.",
    },
    { path: "/docs/keys", title: "Keys", url: metadataBase + "/docs/keys" },
  ]);
  assert.deepEqual(JSON.parse(list.content[0].text), list.structuredContent);

  const search = async (args) =>
    (await tool("search_pages", args)).structuredContent.pages.map(({ path }) => path);
  assert.deepEqual(await search({ query: "KEYS" }), ["/docs/keys", "/docs/start"]);
  assert.deepEqual(await search({ query: "rotate monthly" }), ["/docs/keys"]);
  assert.deepEqual(await search({ query: "keys", limit: 1 }), ["/docs/keys"]);
  assert.deepEqual(await search({ query: "draft" }), []);

  for (const path of [
    "/docs/keys",
    "/files/keys.md",
    "/docs/keys/",
    "docs/keys",
    metadataBase + "/docs/keys?x#y",
  ])
    assert.equal(
      (await tool("read_page", { path })).content[0].text,
      pages["/docs/keys"].markdown.content,
      path,
    );

  await docs.revalidatePath("/docs/keys", { ...pages["/docs/keys"], markdown: "# Vault" });
  assert.equal((await tool("read_page", { path: "/docs/keys" })).content[0].text, "# Vault");
  assert.deepEqual(await search({ query: "monthly" }), []);
});

test("bad tool calls explain themselves, and unknown methods are protocol errors", async (t) => {
  const { call, tool } = client(await serve(t, { ...pages, "/": pages["/docs/start"] }));
  for (const [name, args] of [
    ["read_page", { path: "/docs/html" }],
    ["read_page", { path: "/draft" }],
    ["read_page", { path: "https://evil.example/docs/keys" }],
    ["read_page", { path: "//[" }],
    ["read_page", { path: 4 }],
    ["read_page", { path: "" }],
    ["read_page", { path: " " }],
    ["read_page", {}],
    ["search_pages", { query: " " }],
    ["search_pages", { query: "a".repeat(201) }],
    ["search_pages", { query: "keys", limit: 0 }],
    ["search_pages", { query: "keys", limit: 51 }],
    ["list_pages", { path: "/" }],
    ["list_pages", []],
  ]) {
    const result = await tool(name, args);
    assert.equal(result.isError, true, name + JSON.stringify(args));
    assert.match(result.content[0].text, /\w+\.$/);
  }
  const code = async (method, params) => (await call(method, params)).error.code;
  assert.equal(await code("resources/list"), -32601);
  assert.equal(await code("tools/call", { name: "delete_page" }), -32602);
  assert.equal(await code("tools/call"), -32602);
});

test("the MCP endpoint follows the transport rules", async (t) => {
  const get = await serve(t, pages);
  const { send } = client(get);
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  for (const method of ["GET", "HEAD", "DELETE"]) {
    const res = await get("/mcp", {}, method);
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "POST");
  }
  assert.equal((await send(ping, { origin: "https://evil.example" })).status, 403);
  assert.equal((await send(ping, { origin: "null" })).status, 403);
  assert.equal((await send(ping, { origin: metadataBase })).status, 200);
  const { origin } = new URL((await get("/docs/start")).url);
  assert.equal((await send(ping, { origin })).status, 200);
  // What a browser sends through a proxy that ends TLS and passes the request on over HTTP.
  assert.equal((await send(ping, { origin: origin.replace("http:", "https:") })).status, 200);
  assert.equal((await send(ping, { "mcp-protocol-version": "2020-01-01" })).status, 400);
  assert.equal((await send(ping, { "mcp-protocol-version": "2025-06-18" })).status, 200);
  assert.equal((await send(ping, { "content-type": "text/plain" })).status, 415);

  const post = async (body) => {
    const res = await get("/mcp", json, "POST", body);
    return [res.status, (await res.json()).error?.code];
  };
  assert.deepEqual(await post("{"), [400, -32700]);
  assert.deepEqual(await post(JSON.stringify({ ...ping, pad: "a".repeat(65536) })), [413, -32000]);
  for (const message of ["[]", JSON.stringify(Array(17).fill(ping))])
    assert.deepEqual(await post(message), [400, -32600]);
  for (const message of [
    4,
    null,
    { id: 1, method: "ping" },
    { ...ping, id: null },
    { ...ping, id: {} },
    { ...ping, method: 4 },
  ])
    assert.deepEqual(await post(JSON.stringify(message)), [400, -32600], JSON.stringify(message));
  assert.equal((await send({ jsonrpc: "2.0", id: 1, result: {} })).status, 202);

  const batch = await send([ping, { jsonrpc: "2.0", method: "a" }, { ...ping, id: "b" }]);
  assert.deepEqual(
    (await batch.json()).map(({ id }) => id),
    [1, "b"],
  );
  assert.equal((await send([{ jsonrpc: "2.0", method: "a" }])).status, 202);
});

test("an oversized or abandoned MCP body does not hold the server", async (t) => {
  const get = await serve(t, pages);
  const url = new URL("/mcp", (await get("/docs/start")).url);
  const endless = request(url, { method: "POST", headers: json });
  for (let i = 0; i < 20; i++) endless.write(" ".repeat(8192));
  const [res] = await once(endless, "response");
  assert.equal(res.statusCode, 413);
  endless.destroy();

  await new Promise((resolve) => {
    const abandoned = request(url, { method: "POST", headers: json });
    abandoned.on("error", () => {}).on("close", resolve);
    abandoned.write("{", () => abandoned.destroy());
  });
  assert.equal((await get("/docs/start")).status, 200);
});

test("agents can discover the MCP server, and nothing mentions it when it is off", async (t) => {
  const get = await serve(t, pages, { metadata: { title: "Example docs" } });
  const endpoint = metadataBase + "/mcp";
  assert.ok((await (await get("/llms.txt")).text()).includes("## MCP\n\n- [Example docs]"));
  assert.ok((await (await get("/llms.txt")).text()).includes("](" + endpoint + "): "));
  const res = await get("/mcp/server-card");
  assert.match(res.headers.get("content-type"), /^application\/mcp-server-card\+json/);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const card = await res.json();
  assert.equal(card.name, "example.public/docs");
  assert.equal(card.remotes[0].url, endpoint);
  assert.ok(card.description.length <= 100);
  const catalog = await (await get("/.well-known/ai-catalog.json")).json();
  assert.equal(catalog.specVersion, "1.0");
  assert.equal(catalog.entries[0].url, endpoint + "/server-card");
  assert.equal(catalog.entries[0].type, "application/mcp-server-card+json");
  const ard = await get("/.well-known/ard.json");
  assert.match(ard.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await ard.json(), catalog);

  const local = await serve(t, pages, {
    metadata: { metadataBase: "http://[::1]:3000" },
  });
  const { entries } = await (await local("/.well-known/ai-catalog.json")).json();
  assert.equal(entries[0].identifier, "urn:air:%5B%3A%3A1%5D:mcp:docs");

  const html = { "/docs/html": pages["/docs/html"] };
  for (const off of [await serve(t, pages, { mcp: false }), await serve(t, html)]) {
    for (const path of [
      "/mcp",
      "/mcp/server-card",
      "/.well-known/ai-catalog.json",
      "/.well-known/ard.json",
    ])
      assert.equal((await off(path)).status, 404, path);
    assert.equal((await off("/mcp", json, "POST", "{}")).status, 405);
    assert.doesNotMatch(await (await off("/llms.txt")).text(), /mcp/i);
  }
  const own = { metadata: { title: "MCP" }, default: () => "Connect an agent." };
  const guide = await serve(t, { "/mcp": own }, { mcp: false });
  assert.match(await (await guide("/mcp")).text(), /Connect an agent/);
  await assert.rejects(createHandler({ metadata: { metadataBase }, pages: { "/mcp": own } }), {
    code: "INVALID_INPUT",
  });
  await assert.rejects(createHandler({ metadata: { metadataBase }, pages, mcp: "yes" }), {
    code: "INVALID_OPTIONS",
  });
});
