import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { createHandler } from "@farm.js/mini/node";
import { listen, serve, siteUrl } from "./serve.mjs";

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
  const docs = await createHandler({ metadata: { url: siteUrl, title: "Example docs" }, pages });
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
  // An object with its own toString used to end the connection without a reply.
  for (const protocolVersion of ["1999-01-01", "2026-07-28", { toString: 1, valueOf: 1 }]) {
    const newest = await call("initialize", { protocolVersion });
    assert.equal(newest.result.protocolVersion, "2025-11-25");
  }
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
      url: siteUrl + "/docs/start",
      description: "Create a project.",
    },
    { path: "/docs/keys", title: "Keys", url: siteUrl + "/docs/keys" },
  ]);
  assert.deepEqual(JSON.parse(list.content[0].text), list.structuredContent);

  const search = async (args) =>
    (await tool("search_pages", args)).structuredContent.pages.map(({ path }) => path);
  assert.deepEqual(await search({ query: "KEYS" }), ["/docs/keys", "/docs/start"]);
  assert.deepEqual(await search({ query: "rotate monthly" }), ["/docs/keys", "/docs/start"]);
  assert.deepEqual(await search({ query: "keys", limit: 1 }), ["/docs/keys"]);
  assert.deepEqual(await search({ query: "draft" }), []);

  for (const path of [
    "/docs/keys",
    "/files/keys.md",
    "/docs/keys/",
    "docs/keys",
    siteUrl + "/docs/keys?x#y",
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
    ["read_page", { path: "/docs/keys", section: "" }],
    ["read_page", { path: "/docs/keys", section: 1 }],
    ["read_page", { path: "/docs/keys", outline: "yes" }],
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

test("search answers a question and says which section to read", async (t) => {
  const guide = (title, description, markdown) => ({
    metadata: { title, description },
    markdown,
    default: () => title,
  });
  const site = {
    "/docs/share": guide(
      "Share a file",
      "Invite someone.",
      "# Share a file\n\nChoose who can read it.\n\n## Stop sharing\n\nRemove the person, or see [limits](/docs/tokens).\n",
    ),
    "/docs/tokens": guide(
      "Tokens",
      "Sign requests.",
      "---\ntitle: Tokens\n---\n# Tokens\n\nEvery request needs one.\n\n## What’s in a token?\n\n" +
        "A token names the **account** and its `scopes`. ".repeat(9) +
        "\n\n## Permissions\n\nAsk before you use the camera. 共有する方法\n",
    ),
    "/docs/email": guide(
      "Email",
      "Send mail.",
      "# Email\n\nHow do I do it? Send the email again.\n",
    ),
  };
  const { tool } = client(await serve(t, site));
  const search = async (query) => (await tool("search_pages", { query })).structuredContent.pages;
  const first = async (query) => (await search(query))[0];

  assert.equal((await first("How do I share a file?")).path, "/docs/share");
  // The whole page is about it, so there is no single section to read.
  assert.equal((await first("share a file")).section, undefined);
  const stop = await first("how can I stop sharing?");
  assert.deepEqual([stop.path, stop.section], ["/docs/share", "stop-sharing"]);
  assert.equal(stop.excerpt, "Remove the person, or see limits.");
  const token = await first("what's in the token's scopes");
  assert.equal(token.section, "whats-in-a-token");
  assert.match(token.excerpt, /^A token names the \S+ and its scopes\. .{100,}…$/);
  assert.ok(token.excerpt.length <= 201);
  // Another form of a word, and a word in a script that has no spaces.
  assert.equal((await first("camera permission")).section, "permissions");
  assert.equal((await first("方法")).path, "/docs/tokens");
  // A link's address says nothing about the page that links, and "ai" is not in "email".
  assert.deepEqual(
    (await search("tokens")).map(({ path }) => path),
    ["/docs/tokens"],
  );
  assert.deepEqual(await search("ai"), []);
  // Filler still works when a query has nothing else.
  assert.equal((await first("how do I")).path, "/docs/email");
  assert.deepEqual(await search("?!"), []);

  const read = async (args) =>
    (await tool("read_page", { path: "/docs/tokens", ...args })).content[0].text;
  assert.equal(
    await read({ section: "stop" }).then((text) => text.split("\n")[0]),
    "# Section not found",
  );
  assert.equal(
    await read({ section: "permissions" }),
    "## Permissions\n\nAsk before you use the camera. 共有する方法\n",
  );
  const outline = await read({ outline: true });
  assert.match(outline, /^# Outline of \/docs\/tokens\.md\n/);
  assert.match(outline, /\n {2}- `whats-in-a-token` What’s in a token\? ~\d+ tokens\n/);
  assert.equal(await read({ outline: false }), site["/docs/tokens"].markdown);
});

test("no query or page can stall the server", async (t) => {
  // Every three letters of the query are inside many different words of every section.
  const letters = (n) => String(n).replace(/\d/g, (digit) => "abcdefghij"[digit]);
  const section = (i) =>
    `## ${letters(i)}\n\n` +
    Array.from({ length: 200 }, (_, n) => letters(10_000 + ((i * 200 + n * 7) % 20_000))).join(" ");
  const dense = Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => {
      const markdown = Array.from({ length: 20 }, (_, n) => section(i * 20 + n)).join("\n\n");
      return ["/dense/" + i, { ...pages["/docs/start"], markdown }];
    }),
  );
  const huge = { ...pages["/docs/start"], markdown: "# A word\n".repeat(100_000) };
  const { tool } = client(await serve(t, { ...pages, ...dense, "/huge": huge }));
  const query = Array.from({ length: 50 }, (_, i) => letters(100 + i * 18))
    .join(" ")
    .slice(0, 200);
  const { structuredContent } = await tool("search_pages", { query, limit: 50 });
  assert.equal(structuredContent.pages.length, 50);
  // Windows counts CPU time in steps of 16 ms, so measure until a step no longer matters.
  async function cost(args) {
    const start = process.cpuUsage();
    let calls = 0;
    let used = 0;
    for (; calls < 10 || used < 300_000; used = process.cpuUsage(start).user) {
      await tool("search_pages", args);
      calls++;
    }
    return used / calls;
  }
  // Compare with one ordinary word, so that a slow machine changes both.
  const word = { query: query.slice(0, 3), limit: 1 };
  await cost(word);
  const ratio = (await cost({ query, limit: 50 })) / (await cost(word));
  t.diagnostic(`The worst query costs ${ratio.toFixed(1)} times as much as one word.`);
  assert.ok(ratio < 25);
  assert.ok((await tool("search_pages", { query: "a word" })).structuredContent.pages.length);
});

test("a client of the 2026-07-28 revision needs no handshake", async (t) => {
  const current = "2026-07-28";
  const meta = (version = current) => ({
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientCapabilities": {},
  });
  const { send } = client(await serve(t, pages, { metadata: { title: "Example docs" } }));
  async function ask(method, params, headers, more) {
    const res = await send(
      { jsonrpc: "2.0", id: "a", method, params: { _meta: meta(), ...params }, ...more },
      {
        "mcp-protocol-version": current,
        "mcp-method": method,
        ...(params?.name && { "mcp-name": params.name }),
        ...headers,
      },
    );
    const text = await res.text();
    const reply = text && JSON.parse(text);
    return { status: res.status, reply, result: reply.result, code: reply.error?.code };
  }

  const { status, result } = await ask("server/discover");
  assert.equal(status, 200);
  assert.equal(result.resultType, "complete");
  assert.deepEqual(result.supportedVersions.slice(0, 2), [current, "2025-11-25"]);
  assert.deepEqual(result.capabilities, { tools: {} });
  assert.equal(result._meta["io.modelcontextprotocol/serverInfo"].title, "Example docs");
  const list = (await ask("tools/list")).result;
  assert.equal(list.tools.length, 3);
  for (const { ttlMs, cacheScope } of [result, list]) {
    assert.ok(Number.isInteger(ttlMs) && ttlMs > 0);
    assert.equal(cacheScope, "public");
  }
  const call = { name: "read_page", arguments: { path: "/docs/keys" } };
  const read = (await ask("tools/call", call)).result;
  assert.equal(read.resultType, "complete");
  assert.equal(read.content[0].text, pages["/docs/keys"].markdown.content);
  const encoded = { "mcp-name": `=?base64?${Buffer.from("read_page").toString("base64")}?=` };
  assert.equal((await ask("tools/call", call, encoded)).status, 200);

  const refused = async (...args) => {
    const { status, code } = await ask(...args);
    return [status, code];
  };
  // Nothing between the client and Mini may read one thing in the headers and another in the body.
  assert.deepEqual(await refused("tools/call", call, { "mcp-name": "list_pages" }), [400, -32020]);
  assert.deepEqual(await refused("tools/list", {}, { "mcp-method": "ping" }), [400, -32020]);
  assert.deepEqual(await refused("tools/list", { _meta: meta("2025-11-25") }), [400, -32020]);
  const envelope = { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta() } };
  for (const headers of [{}, { "mcp-protocol-version": current }]) {
    const res = await send(envelope, headers);
    assert.deepEqual([res.status, (await res.json()).error.code], [400, -32020]);
  }
  for (const key of Object.keys(meta())) {
    const partial = { _meta: { ...meta(), [key]: undefined } };
    assert.deepEqual(await refused("tools/list", partial), [400, -32602]);
  }
  for (const method of ["ping", "initialize", "resources/list"])
    assert.deepEqual(await refused(method), [404, -32601]);
  assert.deepEqual(await refused("tools/call", { name: "delete_page" }), [200, -32602]);
  assert.deepEqual(await refused("tools/list", {}, {}, { id: null }), [400, -32600]);
  assert.deepEqual(await refused("tools/list", {}, {}, { id: undefined }), [202, undefined]);
  const batch = await send([envelope], { "mcp-protocol-version": current });
  assert.deepEqual([batch.status, (await batch.json()).error.code], [400, -32600]);

  const later = "2099-01-01";
  const { reply } = await ask(
    "tools/list",
    { _meta: meta(later) },
    { "mcp-protocol-version": later },
  );
  assert.equal(reply.error.code, -32022);
  assert.equal(reply.id, "a");
  assert.equal(reply.error.data.requested, later);
  assert.deepEqual(reply.error.data.supported, result.supportedVersions);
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
  assert.equal((await send(ping, { origin: siteUrl })).status, 200);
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
  const endpoint = siteUrl + "/mcp";
  assert.ok((await (await get("/llms.txt")).text()).includes("## MCP\n\n- [Example docs]"));
  assert.ok((await (await get("/llms.txt")).text()).includes("](" + endpoint + "): "));
  const res = await get("/mcp/server-card");
  assert.match(res.headers.get("content-type"), /^application\/mcp-server-card\+json/);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const card = await res.json();
  assert.equal(card.name, "example.public/docs");
  assert.equal(card.remotes[0].url, endpoint);
  assert.equal(card.remotes[0].supportedProtocolVersions[0], "2026-07-28");
  assert.ok(card.description.length <= 100);
  const catalog = await (await get("/.well-known/ai-catalog.json")).json();
  assert.equal(catalog.specVersion, "1.0");
  assert.equal(catalog.entries[0].url, endpoint + "/server-card");
  assert.equal(catalog.entries[0].type, "application/mcp-server-card+json");
  const ard = await get("/.well-known/ard.json");
  assert.match(ard.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await ard.json(), catalog);

  const local = await serve(t, pages, {
    metadata: { url: "http://[::1]:3000" },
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
  await assert.rejects(createHandler({ metadata: { url: siteUrl }, pages: { "/mcp": own } }), {
    code: "INVALID_INPUT",
  });
  await assert.rejects(createHandler({ metadata: { url: siteUrl }, pages, mcp: "yes" }), {
    code: "INVALID_OPTIONS",
  });
});
