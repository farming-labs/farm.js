import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { createPreviewMcpServer } = require("../dist/index.js");
const cliBin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/farm.js");

const call = (server, name, args = {}, id = 1) =>
  server.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

const fakeAuthRuntime = () => ({
  interactive: false,
  fetch,
  async openBrowser() {
    return true;
  },
  async wait() {},
  credentials: { async get() {}, async set() {}, async delete() {} },
  async promptDuration() {
    return 60_000;
  },
  async confirm() {
    return false;
  },
});

/** A stand-in for previewFarm: ready at once, open until aborted. */
function fakeOpen(opened = []) {
  return (options) => {
    opened.push(options);
    const port = options.port ?? 3000;
    options.onReady({
      publicUrl: `https://${options.name ?? "app"}-${port}.preview.farmjs.dev`,
      localUrl: `http://localhost:${port}`,
      expiresAt: Date.parse("2026-12-21T00:00:00Z"),
    });
    return new Promise((resolve) => options.signal.addEventListener("abort", () => resolve({})));
  };
}

test("speaks the MCP handshake and lists the preview tools", async () => {
  const server = createPreviewMcpServer({}, { version: "9.9.9", open: fakeOpen() });
  const init = await server.handle({
    jsonrpc: "2.0",
    id: 0,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t" } },
  });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  assert.equal(init.result.serverInfo.version, "9.9.9");

  const unknownVersion = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "1999-01-01" },
  });
  assert.equal(unknownVersion.result.protocolVersion, "2025-11-25");

  assert.equal(
    await server.handle({ jsonrpc: "2.0", method: "notifications/initialized" }),
    undefined,
  );
  assert.deepEqual((await server.handle({ jsonrpc: "2.0", id: 2, method: "ping" })).result, {});
  const list = await server.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
  assert.deepEqual(
    list.result.tools.map((tool) => tool.name),
    ["start_preview", "list_previews", "stop_preview"],
  );
  const missing = await server.handle({ jsonrpc: "2.0", id: 4, method: "resources/list" });
  assert.equal(missing.error.code, -32601);
});

test("opens a preview, reuses it for the same app, lists it and stops it", async () => {
  const opened = [];
  const server = createPreviewMcpServer({ root: "/app" }, { open: fakeOpen(opened) });

  const first = await call(server, "start_preview", { port: 4321, name: "pricing" });
  assert.equal(first.result.isError, undefined);
  assert.deepEqual(first.result.structuredContent, {
    url: "https://pricing-4321.preview.farmjs.dev",
    localUrl: "http://localhost:4321",
    expiresAt: "2026-12-21T00:00:00.000Z",
  });
  assert.equal(
    first.result.content[0].text,
    "Preview ready: https://pricing-4321.preview.farmjs.dev\n" +
      "It forwards to http://localhost:4321. Nothing was built or deployed.\n" +
      "Expires 2026-12-21T00:00:00.000Z.",
  );
  assert.equal(opened[0].root, "/app");
  assert.equal(opened[0].port, 4321);

  const again = await call(server, "start_preview", { port: "4321" });
  assert.equal(again.result.structuredContent.url, "https://pricing-4321.preview.farmjs.dev");
  assert.equal(opened.length, 1);

  const list = await call(server, "list_previews");
  assert.equal(list.result.structuredContent.previews.length, 1);

  const stopped = await call(server, "stop_preview", {
    url: "https://pricing-4321.preview.farmjs.dev/",
  });
  assert.deepEqual(stopped.result.structuredContent.closed, [
    "https://pricing-4321.preview.farmjs.dev",
  ]);
  assert.equal(opened[0].signal.aborted, true);
  assert.equal((await call(server, "list_previews")).result.structuredContent.previews.length, 0);

  const unknown = await call(server, "stop_preview", { url: "https://nope.preview.farmjs.dev" });
  assert.equal(unknown.result.isError, true);
});

test("signs in without a terminal: the URL and code come back, the next call waits for approval", async () => {
  let approve;
  const approved = new Promise((resolve) => (approve = resolve));
  let runtime;
  const open = async (options) => {
    runtime = options.authRuntime;
    // What authorizePreviewGatewayPlan does on first use: open the device page, wait, ask.
    await runtime.openBrowser("https://app.farmjs.dev/device?user_code=W7KDQ2PL");
    await approved;
    assert.equal(await runtime.confirm("Create an API key for this machine? (Y/n) "), true);
    assert.equal(await runtime.promptDuration({}), undefined);
    options.onReady({
      publicUrl: "https://my-app.preview.farmjs.dev",
      localUrl: "http://localhost:3000",
    });
    await new Promise((resolve) => options.signal.addEventListener("abort", resolve));
  };
  const server = createPreviewMcpServer(
    {},
    { open, authRuntime: fakeAuthRuntime, signInWaitMs: 50 },
  );

  const first = await call(server, "start_preview", { name: "my-app" });
  assert.deepEqual(first.result.structuredContent, {
    signIn: { url: "https://app.farmjs.dev/device?user_code=W7KDQ2PL", code: "W7KDQ2PL" },
  });
  assert.match(first.result.content[0].text, /confirm the code W7KDQ2PL/);
  assert.equal(runtime.interactive, !process.env.CI);

  const waiting = await call(server, "start_preview", { name: "my-app" });
  assert.match(waiting.result.content[0].text, /^Still waiting for sign-in/);

  approve();
  const ready = await call(server, "start_preview", { name: "my-app" });
  assert.equal(ready.result.structuredContent.url, "https://my-app.preview.farmjs.dev");
  server.close();
});

test("reports a declined sign-in once, then starts over", async () => {
  let decline;
  const declined = new Promise((resolve) => (decline = resolve));
  let attempts = 0;
  const open = async (options) => {
    attempts += 1;
    if (attempts === 1) {
      await options.authRuntime.openBrowser("https://app.farmjs.dev/device?user_code=AAAA1111");
      await declined;
      throw new Error("Farm.js Infrastructure sign-in was declined. Try again when ready.");
    }
    return fakeOpen()(options);
  };
  const server = createPreviewMcpServer(
    {},
    { open, authRuntime: fakeAuthRuntime, signInWaitMs: 1000 },
  );

  await call(server, "start_preview");
  decline();
  const failed = await call(server, "start_preview");
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /declined/);

  const retried = await call(server, "start_preview");
  assert.equal(retried.result.structuredContent.url, "https://app-3000.preview.farmjs.dev");
  assert.equal(attempts, 2);
  server.close();
});

test("returns preview failures and bad arguments as tool errors", async () => {
  const server = createPreviewMcpServer(
    {},
    {
      open: async () => {
        throw new Error(
          'No running Farm app was found (http://localhost:3000). Start "farm dev" first.',
        );
      },
      authRuntime: fakeAuthRuntime,
    },
  );
  const failed = await call(server, "start_preview", { port: 3000 });
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /Start "farm dev" first/);

  const badPort = await call(server, "start_preview", { port: 70000 });
  assert.equal(badPort.result.isError, true);
  assert.match(badPort.result.content[0].text, /port must be an integer/);
});

test("farm preview --mcp keeps stdout for protocol messages", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-preview-mcp-"));
  // A running app, so the preview code gets far enough to log; a gateway nobody answers at.
  const app = createHttpServer((_req, res) => res.end("ok"));
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  const port = app.address().port;
  const gateway = `http://127.0.0.1:${await unusedPort()}`;
  const args = [
    cliBin,
    "preview",
    "--mcp",
    "--root",
    root,
    "--host",
    "127.0.0.1",
    "--gateway",
    gateway,
  ];
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: {
      ...process.env,
      FARM_PREVIEW_PROVIDER: "farm",
      FARM_PREVIEW_RELAY_URL: gateway.replace("http:", "ws:") + "/agent",
      NODE_PATH: "",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const responses = async (count) => {
    while (stdout.split("\n").filter(Boolean).length < count) {
      if (child.exitCode !== null) throw new Error(`exited early: ${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };

  try {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "start_preview", arguments: { port } },
    });
    const [init, list, started] = (await responses(3)).sort((a, b) => a.id - b.id);
    assert.equal(init.result.serverInfo.name, "farm-preview");
    assert.equal(list.result.tools.length, 3);
    assert.equal(started.result.isError, true);
    // The preview code logged as it went; all of it went to stderr.
    assert.match(stderr, /Creating public preview/);
    assert.match(stderr, new RegExp(`Local: +http://127\\.0\\.0\\.1:${port}`));

    child.stdin.end();
    const code = await new Promise((resolve) => child.once("exit", resolve));
    assert.equal(code, 0);
    // Every stdout line was a protocol message; anything else would have failed JSON.parse.
    assert.equal(stdout.split("\n").filter(Boolean).length, 3);
  } finally {
    child.kill();
    app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

function unusedPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}
