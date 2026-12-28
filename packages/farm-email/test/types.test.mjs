import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Compile an app-shaped file against the built declarations. Every
 * `@ts-expect-error` must be needed, so a type that silently widens fails here.
 */
function typeCheck(file, source) {
  const filename = path.join(packageDir, file).replace(/\\/g, "/");
  const options = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) =>
    name === filename
      ? ts.createSourceFile(name, source, languageVersion, true)
      : getSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram({ rootNames: [filename], options, host });
  return ts.formatDiagnostics(ts.getPreEmitDiagnostics(program), {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => packageDir,
    getNewLine: () => "\n",
  });
}

test("smtp() is type-safe from options to typed callers", () => {
  const source = `
import { createElement } from "react";
import { createTransport } from "nodemailer";
import { createIntegrations } from "@farm.js/core/client";
import { smtp, template, type SmtpService, type SmtpMessage } from "./dist/smtp.js";

function Welcome(props: { name: string }) {
  return createElement("p", null, props.name);
}
const templates = { welcome: template(Welcome, { subject: ({ name }) => \`Hi \${name}\` }) };

const email = smtp({
  service: "postmark",
  auth: { user: "u", pass: "p" },
  templates,
  authorize: (_request, { route }) => route === "send" || route === "preview",
});
smtp({ host: "smtp.example.com", port: 587, secure: false, templates, allowUnauthenticated: true });
smtp({ templates, allowUnauthenticated: true });
smtp({ instance: createTransport({ host: "smtp.example.com" }), templates });
smtp({
  instance: {
    async sendMail(message: SmtpMessage) {
      const html: string = message.html;
      const noFiles: true = message.disableFileAccess;
      return { messageId: html.length ? "<1@app.test>" : "", accepted: message.to };
    },
  },
  templates,
});
const region: SmtpService = "ses-eu-west-1";

// @ts-expect-error a typo in the service name is caught
smtp({ service: "postmarkk", templates });
// @ts-expect-error service and host are alternatives
smtp({ service: "postmark", host: "smtp.example.com", templates });
// @ts-expect-error an instance replaces the connection options
smtp({ instance: createTransport({}), auth: { user: "u", pass: "p" }, templates });
// @ts-expect-error the delivery layer must report a messageId
smtp({ instance: { async sendMail() { return { accepted: [] }; } }, templates });
// @ts-expect-error authorize never sees a schedule route
smtp({ service: "resend", templates, authorize: (_request, { route }) => route === "schedule" });
// @ts-expect-error templates are required
smtp({ service: "resend" });

type AppIntegrations = { email: typeof email };
const { apiClient } = createIntegrations<AppIntegrations>();

apiClient.email.send.post({
  body: { templateId: "welcome", to: ["a@app.test"], data: { name: "Ada" } },
});
apiClient.email.preview.post({ body: { templateId: "welcome", data: { name: "Ada" } } });
// @ts-expect-error data must match the template's props
apiClient.email.send.post({ body: { templateId: "welcome", to: "a@app.test", data: { nope: 1 } } });
// @ts-expect-error unknown template id
apiClient.email.send.post({ body: { templateId: "missing", to: "a@app.test", data: {} } });
apiClient.email.send.post({
  // @ts-expect-error SMTP cannot honor idempotency keys
  body: { templateId: "welcome", to: "a@app.test", data: { name: "Ada" }, idempotencyKey: "k" },
});
apiClient.email.send.post({
  // @ts-expect-error attachments are inline base64 only, never a path
  body: { templateId: "welcome", to: "a@app.test", data: { name: "Ada" }, attachments: [{ filename: "x", path: "/etc/passwd" }] },
});
// @ts-expect-error SMTP has no schedule route
apiClient.email.schedule;

async function readResult() {
  const { data } = await apiClient.email.send.post({
    body: { templateId: "welcome", to: "a@app.test", data: { name: "Ada" } },
  });
  if (!data) return;
  const provider: "smtp" = data.provider;
  const rejected: string[] = data.rejected;
  const id: string = data.id;
  // @ts-expect-error SMTP results carry no schedule time
  data.when;
}
`;
  assert.equal(typeCheck("smtp.type-test.ts", source), "");
});

test("resend() schedules only through the schedule route", () => {
  const source = `
import { createElement } from "react";
import { createIntegrations } from "@farm.js/core/client";
import { resend, template } from "./dist/index.js";

function Welcome(props: { name: string }) {
  return createElement("p", null, props.name);
}
const email = resend({
  apiKey: "re_test",
  templates: { welcome: template(Welcome, { subject: "Hi" }) },
  authorize: () => true,
});
type AppIntegrations = { email: typeof email };
const { apiClient } = createIntegrations<AppIntegrations>();

apiClient.email.send.post({
  body: { templateId: "welcome", to: "a@app.test", data: { name: "Ada" }, idempotencyKey: "k" },
});
apiClient.email.schedule.post({
  body: { templateId: "welcome", to: "a@app.test", data: { name: "Ada" }, when: "2030-01-01T09:00:00Z" },
});
apiClient.email.send.post({
  // @ts-expect-error the send route refuses scheduledAt; schedule through the schedule route
  body: { templateId: "welcome", to: "a@app.test", data: { name: "Ada" }, scheduledAt: "2030-01-01T09:00:00Z" },
});
`;
  assert.equal(typeCheck("resend.type-test.ts", source), "");
});
