import assert from "node:assert/strict";
import test from "node:test";

import { resend } from "../dist/index.js";

test("rejects malformed and non-object JSON before calling Resend", async () => {
  let sendCalls = 0;
  const integration = resend({
    instance: {
      emails: {
        async send() {
          sendCalls += 1;
          return { data: { id: "email_1" }, error: null };
        },
      },
      webhooks: { verify() {} },
    },
    templates: {
      welcome: {
        component() {
          return null;
        },
        subject: "Welcome",
      },
    },
    allowUnauthenticated: true,
  });

  for (const path of ["/api/email/send", "/api/email/schedule", "/api/email/preview"]) {
    const route = integration.routes.find((entry) => entry.path === path);
    assert.ok(route, `expected ${path} to be mounted`);

    for (const body of ["{", "null", "[]"]) {
      const response = await route.handler(
        new Request(`http://localhost${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        }),
        {},
      );

      assert.equal(response.status, 400, `${path} should reject ${body}`);
      assert.deepEqual(await response.json(), {
        error: "Email request body must be a valid JSON object.",
      });
    }
  }

  assert.equal(sendCalls, 0);
});

test("authorize can read the request body without breaking the route", async () => {
  const sent = [];
  const seen = [];
  const integration = resend({
    instance: {
      emails: {
        async send(payload) {
          sent.push(payload);
          return { data: { id: `email_${sent.length}` }, error: null };
        },
      },
      webhooks: { verify() {} },
    },
    defaults: { from: "noreply@app.test" },
    templates: { welcome: { component: () => null, subject: "Welcome" } },
    // The docs' advice: check the recipient in authorize.
    authorize: async (request, { route }) => {
      const body = await request.json();
      seen.push([route, body.to ?? null]);
      return body.to === undefined || body.to === "ok@app.test";
    },
  });
  const call = (path, body) =>
    integration.routes
      .find((entry) => entry.path === path)
      .handler(
        new Request(`http://app.test${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://app.test" },
          body: JSON.stringify({ templateId: "welcome", data: {}, ...body }),
        }),
        { req: new Map() },
      );

  assert.equal((await call("/api/email/send", { to: "ok@app.test" })).status, 200);
  assert.equal(
    (await call("/api/email/schedule", { to: "ok@app.test", when: "in 1 hour" })).status,
    200,
  );
  const preview = await call("/api/email/preview", {});
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).subject, "Welcome");
  assert.equal((await call("/api/email/send", { to: "other@evil.test" })).status, 401);

  assert.deepEqual(seen, [
    ["send", "ok@app.test"],
    ["schedule", "ok@app.test"],
    ["preview", null],
    ["send", "other@evil.test"],
  ]);
  assert.deepEqual(
    sent.map((payload) => payload.to),
    ["ok@app.test", "ok@app.test"],
  );
});

test("callers cannot set the sender, copy, or attachment fields unless the app opts in", async () => {
  const sent = [];
  const create = (options = {}) =>
    resend({
      instance: {
        emails: {
          async send(payload) {
            sent.push(payload);
            return { data: { id: "email_1" }, error: null };
          },
        },
        webhooks: { verify() {} },
      },
      defaults: { from: "noreply@app.test", replyTo: "support@app.test" },
      templates: { reset: { component: () => null, subject: "Reset your password" } },
      authorize: async () => true,
      ...options,
    });
  const call = (integration, path, body) =>
    integration.routes
      .find((entry) => entry.path === path)
      .handler(
        new Request(`http://app.test${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://app.test" },
          body: JSON.stringify({ templateId: "reset", to: "user@app.test", data: {}, ...body }),
        }),
        { req: new Map() },
      );

  const integration = create();
  for (const path of ["/api/email/send", "/api/email/schedule"]) {
    const when = path.endsWith("schedule") ? { when: "in 1 hour" } : {};
    for (const field of [
      { from: "security@app.test" },
      { replyTo: "attacker@evil.test" },
      { cc: "copy@evil.test" },
      { bcc: "hidden@evil.test" },
      // Resend fetches an attachment `path` itself and forwards `content` as is.
      { attachments: [{ filename: "invoice.pdf", path: "https://evil.test/payload.pdf" }] },
      { attachments: [{ filename: "a.txt", content: "aGk=" }] },
      { tags: [{ name: "campaign", value: "spoofed" }] },
      { topicId: "topic_123" },
    ]) {
      const response = await call(integration, path, { ...when, ...field });
      assert.equal(response.status, 400, `${path} should reject ${Object.keys(field)[0]}`);
    }
    const response = await call(integration, path, when);
    assert.equal(response.status, 200);
  }
  assert.equal(sent.length, 2);
  for (const payload of sent) {
    assert.equal(payload.from, "noreply@app.test");
    assert.equal(payload.replyTo, "support@app.test");
    assert.equal(payload.cc, undefined);
    assert.equal(payload.bcc, undefined);
    assert.equal(payload.attachments, undefined);
    assert.equal(payload.tags, undefined);
    assert.equal(payload.topicId, undefined);
  }

  sent.length = 0;
  const response = await call(create({ allowCallerHeaders: true }), "/api/email/send", {
    from: "team@app.test",
    bcc: "audit@app.test",
    attachments: [{ filename: "a.txt", content: "aGk=" }],
    tags: [{ name: "kind", value: "reset" }],
  });
  assert.equal(response.status, 200);
  assert.equal(sent[0].from, "team@app.test");
  assert.equal(sent[0].bcc, "audit@app.test");
  assert.deepEqual(sent[0].attachments, [{ filename: "a.txt", content: "aGk=" }]);
  assert.deepEqual(sent[0].tags, [{ name: "kind", value: "reset" }]);
});

test("the send route never schedules, so authorize can gate scheduling by route", async () => {
  const sent = [];
  const routes = [];
  const create = (options = {}) =>
    resend({
      instance: {
        emails: {
          async send(payload) {
            sent.push(payload);
            return { data: { id: `email_${sent.length}` }, error: null };
          },
        },
        webhooks: { verify() {} },
      },
      defaults: { from: "noreply@app.test" },
      templates: { welcome: { component: () => null, subject: "Welcome" } },
      // The docs' pattern: only staff may schedule; any signed-in user may send.
      authorize: (request, { route }) => {
        routes.push(route);
        return route === "schedule" ? request.headers.get("x-user") === "staff" : true;
      },
      ...options,
    });
  const call = (integration, path, user, body) =>
    integration.routes
      .find((entry) => entry.path === path)
      .handler(
        new Request(`http://app.test${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://app.test",
            "x-user": user,
          },
          body: JSON.stringify({ templateId: "welcome", to: "a@app.test", data: {}, ...body }),
        }),
        { req: new Map() },
      );
  const at = "2030-01-01T09:00:00.000Z";

  const integration = create();
  assert.equal(
    (await call(integration, "/api/email/schedule", "member", { when: at })).status,
    401,
  );
  const viaSend = await call(integration, "/api/email/send", "member", { scheduledAt: at });
  assert.equal(viaSend.status, 400);
  assert.match((await viaSend.json()).error, /\/api\/email\/schedule/);
  // Not a caller header: opting in to those does not let /send schedule either.
  const optedIn = create({ allowCallerHeaders: true });
  assert.equal((await call(optedIn, "/api/email/send", "staff", { scheduledAt: at })).status, 400);
  assert.equal(sent.length, 0);

  assert.equal((await call(integration, "/api/email/send", "member", {})).status, 200);
  assert.equal(sent[0].scheduledAt, undefined);
  assert.equal((await call(integration, "/api/email/schedule", "staff", { when: at })).status, 200);
  assert.equal(sent[1].scheduledAt, at);
  assert.deepEqual(routes, ["schedule", "send", "send", "send", "schedule"]);
});
