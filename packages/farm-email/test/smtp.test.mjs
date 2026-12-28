import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";

import services from "nodemailer/lib/well-known/services.json" with { type: "json" };
import { createElement } from "react";
import { SMTPServer } from "smtp-server";

import { SMTP_SERVICES, smtp } from "../dist/smtp.js";
import { resolveSmtpTransportOptions } from "../dist/smtp-transport.js";

const templates = {
  welcome: {
    component: (props) => createElement("p", null, `Hello ${props.name}`),
    subject: ({ name }) => `Welcome ${name}`,
    previewText: () => "Your account is ready",
  },
};

/**
 * A real SMTP server on loopback. It records every session and lets a test
 * refuse recipients, so the integration is exercised over an actual SMTP
 * conversation rather than a stubbed transport.
 */
async function startSmtpServer({ refuse = () => false, requireAuth = false } = {}) {
  const messages = [];
  const logins = [];
  const server = new SMTPServer({
    disabledCommands: requireAuth ? ["STARTTLS"] : ["STARTTLS", "AUTH"],
    authOptional: !requireAuth,
    allowInsecureAuth: true,
    logger: false,
    onAuth(auth, _session, callback) {
      logins.push({ username: auth.username, password: auth.password });
      callback(null, { user: auth.username });
    },
    onRcptTo(address, _session, callback) {
      if (refuse(address.address)) {
        callback(Object.assign(new Error("Mailbox unavailable"), { responseCode: 550 }));
        return;
      }
      callback();
    },
    onData(stream, session, callback) {
      const chunks = [];
      stream.on("data", (chunk) => chunks.push(chunk));
      stream.on("end", () => {
        messages.push({
          from: session.envelope.mailFrom.address,
          to: session.envelope.rcptTo.map((entry) => entry.address),
          raw: Buffer.concat(chunks).toString("utf8"),
        });
        callback();
      });
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server.server, "listening");
  return {
    port: server.server.address().port,
    messages,
    logins,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Undo quoted-printable soft breaks and escapes so assertions can read the body. */
function decode(raw) {
  return raw
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function headerBlock(raw) {
  return raw.slice(0, raw.indexOf("\r\n\r\n"));
}

function call(integration, path, body, init = {}) {
  const route = integration.routes.find((entry) => entry.path === path);
  assert.ok(route, `expected ${path} to be mounted`);
  return route.handler(
    new Request(`http://app.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://app.test", ...init.headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { req: new Map() },
  );
}

function send(integration, body) {
  return call(integration, "/api/email/send", {
    templateId: "welcome",
    to: "user@app.test",
    data: { name: "Ada" },
    ...body,
  });
}

test("sends a rendered template through a real SMTP server and logs in with the configured account", async (t) => {
  const server = await startSmtpServer({ requireAuth: true });
  t.after(server.close);
  const integration = smtp({
    host: "127.0.0.1",
    port: server.port,
    auth: { user: "smtp-user", pass: "smtp-pass" },
    defaults: { from: "Farm <noreply@app.test>", replyTo: "support@app.test" },
    templates,
    authorize: () => true,
  });

  const response = await send(integration, {});
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.provider, "smtp");
  assert.equal(result.templateId, "welcome");
  assert.equal(result.from, "Farm <noreply@app.test>");
  assert.deepEqual(result.to, ["user@app.test"]);
  assert.equal(result.subject, "Welcome Ada");
  assert.equal(result.previewText, "Your account is ready");
  assert.match(result.id, /^<.+@app\.test>$/);
  assert.deepEqual(result.accepted, ["user@app.test"]);
  assert.deepEqual(result.rejected, []);

  assert.deepEqual(server.logins, [{ username: "smtp-user", password: "smtp-pass" }]);
  assert.equal(server.messages.length, 1);
  const [message] = server.messages;
  assert.equal(message.from, "noreply@app.test");
  assert.deepEqual(message.to, ["user@app.test"]);
  const headers = headerBlock(message.raw);
  assert.match(headers, /^Subject: Welcome Ada$/m);
  assert.match(headers, /^Reply-To: support@app\.test$/m);
  assert.match(headers, new RegExp(`^Message-ID: ${result.id}$`, "m"));
  const body = decode(message.raw);
  assert.match(body, /Content-Type: text\/html/);
  assert.match(body, /<p>Hello Ada<\/p>/);
  assert.match(body, /Content-Type: text\/plain/);
  assert.match(body, /\r\nHello Ada\r\n/);
});

test("connects to a named service with the same rules as a host", async (t) => {
  const server = await startSmtpServer();
  t.after(server.close);
  const fromEnv = resolveSmtpTransportOptions(
    {},
    { SMTP_HOST: "127.0.0.1", SMTP_PORT: String(server.port), SMTP_USER: "u", SMTP_PASS: "p" },
  );
  assert.deepEqual(fromEnv.issues, []);
  assert.deepEqual(fromEnv.options, {
    host: "127.0.0.1",
    port: server.port,
    secure: false,
    requireTLS: false,
    auth: { user: "u", pass: "p" },
  });

  const postmark = resolveSmtpTransportOptions({ service: "postmark" }, {});
  assert.deepEqual(postmark.options, {
    host: "smtp.postmarkapp.com",
    port: 2525,
    secure: false,
    requireTLS: true,
  });
  const resend = resolveSmtpTransportOptions({ service: "resend" }, { SMTP_HOST: "ignored" });
  assert.equal(resend.options.host, "smtp.resend.com");
  assert.equal(resend.options.port, 465);
  assert.equal(resend.options.secure, true);
  assert.equal(resend.options.requireTLS, false);
  const maildev = resolveSmtpTransportOptions({ service: "maildev" }, {});
  assert.deepEqual(maildev.options, {
    host: "localhost",
    port: 1025,
    secure: false,
    requireTLS: false,
    ignoreTLS: true,
  });
});

test("never sends credentials or mail over plaintext to a remote server", () => {
  for (const host of ["smtp.example.com", "10.0.0.5", "mail.localhost.example.com"]) {
    const { options } = resolveSmtpTransportOptions({ host, auth: { user: "u", pass: "p" } }, {});
    assert.equal(options.secure, false);
    assert.equal(options.port, 587);
    assert.equal(options.requireTLS, true, `${host} must require STARTTLS`);
  }
  for (const host of ["localhost", "mail.localhost", "127.0.0.1", "127.1.2.3", "::1", "[::1]"]) {
    const { options } = resolveSmtpTransportOptions({ host }, {});
    assert.equal(options.requireTLS, false, `${host} is loopback`);
  }
  const implicit = resolveSmtpTransportOptions({ host: "smtp.example.com", port: 465 }, {});
  assert.equal(implicit.options.secure, true);
  assert.equal(implicit.options.requireTLS, false);
});

test("reports every connection problem at once and refuses to start", () => {
  const { options, issues } = resolveSmtpTransportOptions(
    { service: "postmarkk", host: "smtp.example.com", port: 70000 },
    { SMTP_USER: "only-user" },
  );
  assert.equal(options, undefined);
  assert.equal(issues.length, 4);
  assert.match(issues.join("\n"), /either `service` or `host`/);
  assert.match(issues.join("\n"), /Unknown SMTP service "postmarkk"/);
  assert.match(issues.join("\n"), /`port` must be an integer from 1 to 65535; got 70000/);
  assert.match(issues.join("\n"), /SMTP_USER and SMTP_PASS/);

  assert.throws(
    () => smtp({ templates, allowUnauthenticated: true }),
    /Set SMTP_HOST, or pass `host`, `service`, or `instance`/,
  );
  assert.throws(
    () => smtp({ host: "smtp.example.com", port: "abc", templates }),
    /`port` must be an integer/,
  );
  assert.throws(
    () =>
      smtp({
        instance: { async sendMail() {} },
        host: "smtp.example.com",
        auth: { user: "u", pass: "p" },
        templates,
      }),
    /`instance` replaces the SMTP connection; remove `host`, `auth`/,
  );
  assert.throws(
    () => smtp({ instance: {}, templates }),
    /must have a `sendMail\(message\)` method/,
  );
});

test("keeps the typed service list in step with the pinned nodemailer", () => {
  const nodemailerNames = Object.keys(services).map((name) =>
    name.replace(/[^a-zA-Z0-9.-]/g, "").toLowerCase(),
  );
  assert.deepEqual([...SMTP_SERVICES].sort(), nodemailerNames.sort());
});

test("reports refused recipients and turns a refused message into a 502 without leaking the server", async (t) => {
  const server = await startSmtpServer({ refuse: (address) => address.startsWith("blocked") });
  t.after(server.close);
  const integration = smtp({
    host: "127.0.0.1",
    port: server.port,
    defaults: { from: "noreply@app.test" },
    templates,
    allowUnauthenticated: true,
  });
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args));

  const partial = await send(integration, { to: ["user@app.test", "blocked@app.test"] });
  assert.equal(partial.status, 200);
  const result = await partial.json();
  assert.deepEqual(result.accepted, ["user@app.test"]);
  assert.deepEqual(result.rejected, ["blocked@app.test"]);
  assert.deepEqual(server.messages[0].to, ["user@app.test"]);

  const refused = await send(integration, { to: "blocked@app.test" });
  assert.equal(refused.status, 502);
  assert.deepEqual(await refused.json(), {
    error: "The mail server did not accept the message (EENVELOPE).",
    code: "EENVELOPE",
  });
  assert.equal(server.messages.length, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0][0], /SMTP send failed \(EENVELOPE\)/);

  await server.close();
  const down = await send(integration, {});
  assert.equal(down.status, 502);
  const downBody = await down.json();
  assert.equal(downBody.code, "ESOCKET");
  assert.doesNotMatch(JSON.stringify(downBody), /127\.0\.0\.1|ECONNREFUSED/);
});

test("refuses anonymous callers unless the app opts out", async () => {
  let sends = 0;
  const instance = {
    async sendMail() {
      sends += 1;
      return { messageId: "<1@app.test>" };
    },
  };
  const closed = smtp({ instance, defaults: { from: "noreply@app.test" }, templates });
  for (const path of ["/api/email/send", "/api/email/preview"]) {
    const response = await call(closed, path, {
      templateId: "welcome",
      to: "user@app.test",
      data: { name: "Ada" },
    });
    assert.equal(response.status, 401);
    assert.match((await response.json()).error, /send from your mail server/);
  }

  const crossSite = await call(
    smtp({ instance, defaults: { from: "noreply@app.test" }, templates, authorize: () => true }),
    "/api/email/send",
    { templateId: "welcome", to: "user@app.test", data: { name: "Ada" } },
    { headers: { origin: "https://evil.test" } },
  );
  assert.equal(crossSite.status, 403);

  const routes = [];
  const gated = smtp({
    instance,
    defaults: { from: "noreply@app.test" },
    templates,
    authorize: (_request, { route }) => {
      routes.push(route);
      return route === "preview";
    },
  });
  assert.equal((await send(gated, {})).status, 401);
  assert.equal(
    (await call(gated, "/api/email/preview", { templateId: "welcome", data: { name: "Ada" } }))
      .status,
    200,
  );
  assert.deepEqual(routes, ["send", "preview"]);
  assert.equal(sends, 0);
});

test("authorize can read the request body and the message still goes out", async (t) => {
  const server = await startSmtpServer();
  t.after(server.close);
  const integration = smtp({
    host: "127.0.0.1",
    port: server.port,
    defaults: { from: "noreply@app.test" },
    templates,
    // The docs' advice: check the recipient in authorize.
    authorize: async (request) => {
      const { to } = await request.json();
      return to === undefined || to === "ok@app.test";
    },
  });
  t.after(() => integration.dispose?.());

  const sent = await send(integration, { to: "ok@app.test" });
  assert.equal(sent.status, 200);
  assert.deepEqual((await sent.json()).to, ["ok@app.test"]);
  assert.deepEqual(
    server.messages.map((message) => message.to),
    [["ok@app.test"]],
  );

  const preview = await call(integration, "/api/email/preview", {
    templateId: "welcome",
    data: { name: "Ada" },
  });
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).subject, "Welcome Ada");

  assert.equal((await send(integration, { to: "other@evil.test" })).status, 401);
  assert.equal(server.messages.length, 1);
});

test("refuses Resend-only options instead of dropping them", async () => {
  let sends = 0;
  const integration = smtp({
    instance: {
      async sendMail() {
        sends += 1;
        return { messageId: "<1@app.test>" };
      },
    },
    defaults: { from: "noreply@app.test" },
    templates,
    allowUnauthenticated: true,
    allowCallerHeaders: true,
  });
  for (const field of [
    { idempotencyKey: "welcome-1" },
    { scheduledAt: "2030-01-01T00:00:00.000Z" },
    { tags: [{ name: "kind", value: "welcome" }] },
    { topicId: "topic_1" },
  ]) {
    const response = await send(integration, field);
    assert.equal(response.status, 400, `should refuse ${Object.keys(field)[0]}`);
    assert.match((await response.json()).error, /cannot honor/);
  }
  assert.equal(sends, 0);
  assert.deepEqual(
    integration.routes.map((route) => `${route.method} ${route.path}`),
    ["POST /api/email/send", "POST /api/email/preview", "GET /api/email/templates"],
  );
});

test("callers cannot set sender, copies, or attachments, and attachments never read files or URLs", async () => {
  const sent = [];
  const create = (options = {}) =>
    smtp({
      instance: {
        async sendMail(message) {
          sent.push(message);
          return { messageId: "<1@app.test>", accepted: ["user@app.test"], rejected: [] };
        },
      },
      defaults: { from: "noreply@app.test", replyTo: "support@app.test" },
      templates,
      authorize: () => true,
      ...options,
    });

  const locked = create();
  for (const field of [
    { from: "security@app.test" },
    { replyTo: "attacker@evil.test" },
    { cc: "copy@evil.test" },
    { bcc: "hidden@evil.test" },
    { attachments: [{ filename: "a.txt", content: "aGk=" }] },
  ]) {
    const response = await send(locked, field);
    assert.equal(response.status, 400, `should refuse ${Object.keys(field)[0]}`);
  }
  assert.equal((await send(locked, {})).status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].from, "noreply@app.test");
  assert.deepEqual(sent[0].replyTo, ["support@app.test"]);
  assert.equal(sent[0].cc, undefined);
  assert.equal(sent[0].bcc, undefined);
  assert.equal(sent[0].attachments, undefined);
  assert.equal(sent[0].disableFileAccess, true);
  assert.equal(sent[0].disableUrlAccess, true);
  assert.match(sent[0].html, /<p>Hello Ada<\/p>/);
  assert.equal(sent[0].text, "Hello Ada");

  const open = create({ allowCallerHeaders: true });
  for (const attachments of [
    [{ filename: "passwd", path: "/etc/passwd" }],
    [{ filename: "payload.pdf", href: "https://evil.test/payload.pdf" }],
    [{ filename: "passwd", content: "aGk=", path: "/etc/passwd" }],
    [{ filename: "a.txt", content: "not base64!" }],
    [{ content: "aGk=" }],
    "aGk=",
  ]) {
    const response = await send(open, { attachments });
    assert.equal(response.status, 400, `should refuse ${JSON.stringify(attachments)}`);
    assert.match((await response.json()).error, /never reads a file path or fetches a URL/);
  }

  sent.length = 0;
  const response = await send(open, {
    from: "team@app.test",
    bcc: ["audit@app.test"],
    attachments: [{ filename: "a.txt", content: "aGk=", contentType: "text/plain" }],
  });
  assert.equal(response.status, 200);
  assert.equal(sent[0].from, "team@app.test");
  assert.deepEqual(sent[0].bcc, ["audit@app.test"]);
  assert.deepEqual(sent[0].attachments, [
    { filename: "a.txt", content: "aGk=", encoding: "base64", contentType: "text/plain" },
  ]);
});

test("delivers bcc copies and attachments over SMTP without header injection", async (t) => {
  const server = await startSmtpServer();
  t.after(server.close);
  const integration = smtp({
    host: "127.0.0.1",
    port: server.port,
    defaults: { from: "noreply@app.test" },
    templates,
    allowUnauthenticated: true,
    allowCallerHeaders: true,
  });

  const response = await send(integration, {
    data: { name: "Ada\r\nBcc: stolen@evil.test" },
    bcc: "audit@app.test",
    attachments: [{ filename: "report.txt", content: "aGVsbG8=", contentType: "text/plain" }],
  });
  assert.equal(response.status, 200);
  const [message] = server.messages;
  // The bcc copy travels in the envelope only, and the CRLF in template data
  // stays inside the Subject header instead of starting a header of its own.
  assert.deepEqual(message.to.sort(), ["audit@app.test", "user@app.test"]);
  const headers = headerBlock(message.raw);
  assert.doesNotMatch(headers, /^Bcc:/im);
  assert.match(headers, /^Subject: Welcome Ada Bcc: stolen@evil\.test$/m);
  assert.match(message.raw, /filename=report\.txt/);
  assert.match(message.raw, /\r\naGVsbG8=\r\n/);
});

test("each address entry names one recipient, so authorize sees where the mail goes", async (t) => {
  const server = await startSmtpServer();
  t.after(server.close);
  const fields = ["to", "cc", "bcc", "replyTo"];
  // The docs' advice, for every address field: check each recipient.
  const guarded = smtp({
    host: "127.0.0.1",
    port: server.port,
    defaults: { from: "noreply@app.test" },
    templates,
    allowCallerHeaders: true,
    authorize: async (request) => {
      const body = await request.clone().json();
      return fields.every(
        (field) =>
          body[field] === undefined ||
          [body[field]]
            .flat()
            .every((address) => typeof address === "string" && address.endsWith("@app.test")),
      );
    },
  });

  for (const field of fields) {
    for (const value of [
      "victim@evil.test, ok@app.test",
      "victim@evil.test;ok@app.test",
      "Friends: victim@evil.test, ok@app.test",
      "victim@evil.test\r\nX: ok@app.test",
      "victim@evil.test ok@app.test",
      ["ok@app.test", "victim@evil.test,ok@app.test"],
    ]) {
      // Each value passes the check above, so a 400 here is the route's own.
      const response = await send(guarded, { [field]: value });
      assert.equal(response.status, 400, `should refuse ${field}: ${JSON.stringify(value)}`);
      assert.match((await response.json()).error, new RegExp(`${field} .*as an array`));
    }
  }
  assert.equal(server.messages.length, 0);

  const listed = await send(guarded, { to: ["a@app.test", "b@app.test"] });
  assert.equal(listed.status, 200);
  assert.deepEqual((await listed.json()).to, ["a@app.test", "b@app.test"]);
  assert.deepEqual(server.messages[0].to, ["a@app.test", "b@app.test"]);

  // A display name is still one recipient.
  const named = smtp({
    host: "127.0.0.1",
    port: server.port,
    defaults: { from: "noreply@app.test" },
    templates,
    allowUnauthenticated: true,
  });
  const to = ["Ada <ada@app.test>", '"Lovelace, Ada" <lovelace@app.test>'];
  const response = await send(named, { to });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).to, to);
  assert.deepEqual(server.messages[1].to, ["ada@app.test", "lovelace@app.test"]);
});

test("validates recipients and templates before contacting the server", async () => {
  let sends = 0;
  const integration = smtp({
    instance: {
      async sendMail() {
        sends += 1;
        return { messageId: "<1@app.test>" };
      },
    },
    templates,
    allowUnauthenticated: true,
    allowCallerHeaders: true,
  });
  for (const body of [{ to: undefined }, { to: "" }, { to: [] }, { to: [1] }, { cc: "" }]) {
    const response = await send(integration, body);
    assert.equal(response.status, 400, `should refuse ${JSON.stringify(body)}`);
  }
  const unknown = await send(integration, { templateId: "missing" });
  assert.equal(unknown.status, 400);
  assert.deepEqual(await unknown.json(), { error: 'Unknown email template "missing".' });
  const noSender = await send(integration, {});
  assert.equal(noSender.status, 400);
  assert.match((await noSender.json()).error, /SMTP_FROM_EMAIL/);
  for (const body of ["{", "null", "[]"]) {
    assert.equal((await call(integration, "/api/email/send", body)).status, 400);
  }
  assert.equal(sends, 0);
});

test("previews and lists templates without a mail server", async () => {
  const integration = smtp({
    instance: {
      async sendMail() {
        throw new Error("preview must not send");
      },
    },
    templates,
    allowUnauthenticated: true,
  });
  const preview = await call(integration, "/api/email/preview", {
    templateId: "welcome",
    data: { name: "Ada" },
  });
  assert.equal(preview.status, 200);
  const rendered = await preview.json();
  assert.equal(rendered.subject, "Welcome Ada");
  assert.match(rendered.html, /<p>Hello Ada<\/p>/);
  assert.equal(rendered.text, "Hello Ada");

  const list = integration.routes.find((route) => route.path === "/api/email/templates");
  const listed = await (
    await list.handler(new Request("http://app.test/api/email/templates"))
  ).json();
  assert.deepEqual(listed, [
    {
      id: "welcome",
      hasPreviewText: true,
      hasCustomFrom: false,
      hasCustomReplyTo: false,
      previewProps: null,
    },
  ]);
});

test("closes the transport it created and leaves an app-owned instance open", async () => {
  const owned = smtp({ host: "127.0.0.1", port: 2525, templates, allowUnauthenticated: true });
  assert.equal(typeof owned.dispose, "function");
  await owned.dispose();

  let closed = false;
  const instance = {
    async sendMail() {
      return { messageId: "<1@app.test>" };
    },
    close() {
      closed = true;
    },
  };
  const borrowed = smtp({ instance, templates, allowUnauthenticated: true });
  assert.equal(borrowed.dispose, undefined);
  assert.equal(closed, false);
});
