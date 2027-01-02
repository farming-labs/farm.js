import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { createApp } from "@farm.js/mini/rust";
import { serve } from "../server/index.js";

test("serve live documents from Rust without Bun, hide failures and release the port", async () => {
  const app = createApp();
  const page = {
    metadata: { title: "A & B" },
    default: ({ value }) => value,
  };
  const html = await app.renderDocument(page, { value: "<static>" });
  assert.ok(html instanceof Uint8Array);
  const expected = new TextDecoder("utf-8", { fatal: true }).decode(html);
  const errors = [];
  let visits = 0;
  const server = await serve({
    files: new Map([["/guide", new Response(html, { headers: { "Content-Type": "text/html" } })]]),
    async render(request) {
      assert.ok(request instanceof Request);
      switch (new URL(request.url).pathname) {
        case "/fail":
          throw new Error("Private details");
        case "/moved":
          return new Response(null, { status: 307, headers: { Location: "/guide" } });
        case "/invalid":
          return 42;
        case "/live":
          return app.renderDocument(page, { value: "<visit " + ++visits + ">" });
        default:
          return null;
      }
    },
    onError: (error) => errors.push(error),
  });
  const { port } = server;
  const get = (path, method = "GET") => fetch(new URL(path, server.url), { method });
  try {
    assert.equal(server.hostname, "127.0.0.1");
    assert.equal(await (await get("/guide")).text(), expected);
    assert.equal(await (await get("/guide?ref=1")).text(), expected);
    const head = await get("/guide", "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(Buffer.byteLength(html)));
    assert.equal(await head.text(), "");
    for (const path of ["/guide", "/live"]) {
      const response = await get(path, "POST");
      assert.equal(response.status, 405);
      assert.equal(response.headers.get("allow"), "GET, HEAD");
    }
    assert.equal((await get("/unknown")).status, 404);
    assert.equal((await get("/guide/extra")).status, 404);
    const moved = await fetch(new URL("/moved", server.url), { redirect: "manual" });
    assert.equal(moved.status, 307);
    assert.equal(moved.headers.get("location"), "/guide");
    const first = await get("/live");
    assert.equal(first.headers.get("cache-control"), "private, no-store");
    assert.equal(first.headers.get("content-type"), "text/html; charset=utf-8");
    assert.match(await first.text(), /&lt;visit 1&gt;/);
    const failed = await get("/fail");
    assert.equal(failed.status, 500);
    assert.equal(await failed.text(), "Internal Server Error");
    assert.equal(errors[0].message, "Private details");
    assert.equal((await get("/invalid")).status, 500);
    assert.match(errors[1].message, /document/);
    assert.match(await (await get("/live")).text(), /&lt;visit 2&gt;/);
    const liveHead = await get("/live", "HEAD");
    assert.equal(liveHead.status, 200);
    assert.equal(liveHead.headers.get("content-length"), first.headers.get("content-length"));
    assert.equal(await liveHead.text(), "");
    assert.equal(visits, 3);
    await assert.rejects(serve({ port }));
  } finally {
    await Promise.all([server.stop(), server.stop()]);
  }
  const replacement = await serve({ port });
  try {
    assert.equal(replacement.port, port);
    assert.equal((await get("/guide")).status, 404);
  } finally {
    await replacement.stop();
  }
});

test("reject route patterns and unusable responses before listening", async () => {
  for (const path of ["/docs/*", "/:slug", "/../test", "/%2f", "//", "/foo?bar"]) {
    await assert.rejects(serve({ files: new Map([[path, new Response("body")]]) }), /path/);
  }
  await assert.rejects(serve({ files: new Map([["/x", null]]) }), /Response/);
  await assert.rejects(serve({ paths: ["/live"] }), /paths/);
  await assert.rejects(serve({ paths: null, render: () => null }), /paths/);
  await assert.rejects(serve({ paths: ["/docs/*"], render: () => null }), /path/);
  await assert.rejects(
    serve({
      paths: ["/live"],
      render: () => "private",
      files: new Map([["/live", new Response("public")]]),
    }),
    /path/,
  );
  await assert.rejects(
    serve({
      files: new Map([
        ["/", new Response("body", { headers: { "Transfer-Encoding": "chunked" } })],
      ]),
    }),
    /header/,
  );
  for (const port of [-1, 65536, 1.5]) await assert.rejects(serve({ port }), /port/);
});

test("start the production example, render a fresh React page and shut down", async (t) => {
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.js"], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout });
  const exit = once(child, "exit");
  t.after(async () => {
    lines.close();
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    await exit;
  });
  const [url] = await Promise.race([
    once(lines, "line"),
    exit.then(() => {
      throw new Error("Rust listener stopped before serving.");
    }),
  ]);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/live$/);
  const ids = new Set();
  for (let i = 0; i < 2; i++) {
    const res = await fetch(url);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<h1>Run locally<\/h1>/);
    assert.match(html, /<meta property="og:title" content="Run locally">/);
    const id = html.match(/data-request="([^"]+)"/)?.[1];
    assert.ok(id);
    ids.add(id);
  }
  assert.equal(ids.size, 2);
  const fixed = await fetch(new URL("/docs/start", url));
  assert.equal(fixed.headers.get("cache-control"), "private, no-store");
  assert.match(await fixed.text(), /Create &amp; run a Farm.js app/);
  child.kill("SIGTERM");
  const result = await exit;
  if (process.platform !== "win32") assert.deepEqual(result, [0, null]);
});

test("preserve Web headers, query values and buffered response semantics on live paths", async (t) => {
  const seen = [];
  const server = await serve({
    paths: ["/live"],
    render(request) {
      seen.push(request);
      const url = new URL(request.url);
      if (url.searchParams.has("empty")) return new Response(null, { status: 204 });
      return new Response("¥", {
        status: 201,
        headers: [
          ["Content-Length", "98"],
          ["Set-Cookie", "first=1; Path=/"],
          ["Set-Cookie", "second=2; HttpOnly"],
          ["Cache-Control", "no-store"],
        ],
      });
    },
  });
  t.after(() => server.stop());
  const path = new URL("/live?name=a%2Fb&name=two", server.url);
  for (const method of ["GET", "HEAD"]) {
    const response = await fetch(path, {
      method,
      headers: { "X-Note": "draft", Cookie: "test=1" },
    });
    assert.equal(response.status, 201);
    assert.equal(await response.text(), method === "GET" ? "¥" : "");
    assert.equal(response.headers.get("content-length"), "2");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(response.headers.getSetCookie(), ["first=1; Path=/", "second=2; HttpOnly"]);
    const request = seen.at(-1);
    assert.equal(request.method, method);
    assert.equal(request.url, path.href);
    assert.equal(request.headers.get("x-note"), "draft");
    assert.equal(request.headers.get("cookie"), "test=1");
  }
  for (const route of ["/other", "/LIVE", "/live/", "/live%2Fextra"]) {
    assert.equal((await fetch(new URL(route, server.url))).status, 404);
  }
  assert.equal(seen.length, 2);
  const empty = await fetch(new URL("/live?empty", server.url));
  assert.equal(empty.status, 204);
  assert.equal(empty.headers.get("content-length"), null);
  assert.equal(await empty.text(), "");
});

test("drain concurrent renders without mixing up their responses", async () => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  let active = 0;
  const server = await serve({
    async render(request) {
      if (++active === 8) started.resolve();
      await gate.promise;
      return new URL(request.url).search;
    },
  });
  try {
    const replies = Array.from({ length: 8 }, (_, i) =>
      fetch(new URL("/live?n=" + i, server.url)).then((r) => r.text()),
    );
    await started.promise;
    const stopped = server.stop();
    gate.resolve();
    assert.deepEqual(
      await Promise.all(replies),
      replies.map((_, i) => "?n=" + i),
    );
    await stopped;
  } finally {
    gate.resolve();
    await server.stop();
  }
});

test("execute React hooks and escape request props on each render", async (t) => {
  const { createElement, useState } = await import("react");
  const { renderToString } = await import("react-dom/server");
  const app = createApp({ renderer: { createElement, renderToString } });
  let renders = 0;
  const page = {
    metadata: { title: "React & Rust" },
    default({ value }) {
      const [visit] = useState(() => ++renders);
      return createElement("main", { "data-render": visit }, value);
    },
  };
  const server = await serve({
    paths: ["/live"],
    render(request) {
      const value = new URL(request.url).searchParams.get("q");
      return app.renderDocument(page, { value });
    },
  });
  t.after(() => server.stop());
  const url = new URL("/live?q=%3Cspan%3E%26%E9%9B%AA", server.url);
  for (const visit of [1, 2]) {
    const res = await fetch(url);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes("<title>React &amp; Rust</title>"));
    assert.ok(html.includes('<main data-render="' + visit + '">&lt;span&gt;&amp;雪</main>'));
  }
});
