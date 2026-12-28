import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test, { after } from "node:test";

import { createElement } from "react";

/**
 * A stand-in for Resend's HTTP API on loopback, so the real Resend SDK runs
 * end to end. The SDK reads RESEND_BASE_URL when it loads, so the server
 * starts and the variable is set before the integration is imported.
 */
let reply = (_request, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ id: "email_1" }));
};
const api = createServer((request, response) => {
  request.resume();
  request.on("end", () => reply(request, response));
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
process.env.RESEND_BASE_URL = `http://127.0.0.1:${api.address().port}`;
after(() => {
  if (api.listening) api.close();
  api.closeAllConnections();
});
const { resend } = await import("../dist/index.js");

const integration = resend({
  apiKey: "re_test",
  defaults: { from: "noreply@app.test" },
  templates: { welcome: { component: () => createElement("p", null, "Hi"), subject: "Welcome" } },
  allowUnauthenticated: true,
});

async function call(path) {
  const route = integration.routes.find((entry) => entry.path === path);
  const response = await route.handler(
    new Request(`http://app.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        templateId: "welcome",
        to: "user@app.test",
        data: {},
        ...(path.endsWith("/schedule") ? { when: "2030-01-01T09:00:00.000Z" } : {}),
      }),
    }),
    { req: new Map() },
  );
  return { status: response.status, error: (await response.json()).error };
}

const routes = ["/api/email/send", "/api/email/schedule"];

test("keeps the status of an error Resend answers with", async () => {
  for (const [status, name, message] of [
    [422, "validation_error", "Invalid `to` field."],
    [429, "rate_limit_exceeded", "Too many requests."],
    [500, "internal_server_error", "Something went wrong."],
  ]) {
    reply = (_request, response) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ name, message, statusCode: status }));
    };
    for (const path of routes) {
      assert.deepEqual(await call(path), { status, error: message }, `${path} on ${status}`);
    }
  }
});

test("answers 502 when Resend sends no email id", async () => {
  reply = (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  };
  for (const path of routes) {
    assert.equal((await call(path)).status, 502, path);
  }
});

// Last in the file: it stops the stand-in API.
test("answers 502 when Resend cannot be reached", async () => {
  const seen = [];
  // The connection drops before any response.
  reply = (request) => request.socket.destroy();
  for (const path of routes) seen.push([path, "dropped", await call(path)]);

  // Nothing listens on the port any more.
  api.close();
  api.closeAllConnections();
  await once(api, "close");
  for (const path of routes) seen.push([path, "refused", await call(path)]);

  const unreachable = {
    status: 502,
    error: "Unable to fetch data. The request could not be resolved.",
  };
  assert.deepEqual(seen, [
    ["/api/email/send", "dropped", unreachable],
    ["/api/email/schedule", "dropped", unreachable],
    ["/api/email/send", "refused", unreachable],
    ["/api/email/schedule", "refused", unreachable],
  ]);
});
