# @farm.js/email

**Typed transactional email for Farm.js, sent through any SMTP provider or through Resend.**

Templates are React components registered under typed ids. `smtp()` sends them through Postmark,
Resend, Amazon SES, SendGrid, Mailgun, any other SMTP server, or a delivery layer you write.
`resend()` uses Resend's API and adds scheduling, idempotency keys, and webhooks. Both mount routes
to send and preview templates and to list them.

See [Stability and Support](https://farmjs.dev/docs/stability) for what this package guarantees.

## Install

```bash
pnpm add @farm.js/email
```

`nodemailer`, `resend`, and `@react-email/render` are dependencies, and `react` is a peer
dependency. To scaffold the Resend registry entry and an email console at `/integrations/resend`
in an existing app, run `farm add integration resend --ui`.

## Send through any SMTP provider

```ts
// src/lib/integrations.ts
import { smtp, template } from "@farm.js/email/smtp";
import { WelcomeEmail } from "../emails/welcome";
import { getUser } from "./session";

export const appIntegrations = {
  email: smtp({
    service: "postmark", // or "resend", "sendgrid", "ses-eu-west-1", ... 92 in all
    defaults: { from: "Acme <hello@acme.dev>" },
    templates: {
      welcome: template(WelcomeEmail, {
        subject: ({ name }) => `Welcome, ${name}`,
      }),
    },
    async authorize(request) {
      return Boolean(await getUser(request));
    },
  }),
} as const;
```

Connect with a nodemailer `service` name, a `host` and `port`, or the `SMTP_HOST`, `SMTP_PORT`,
`SMTP_USER`, and `SMTP_PASS` environment variables. `SMTP_FROM_EMAIL` and `SMTP_REPLY_TO_EMAIL`
set the default sender and reply-to. A service name typo is a type error, and `smtp()` reports
every configuration problem at once.

To deliver the rendered message yourself, pass `instance`: a nodemailer transporter, or any object
with `sendMail(message: SmtpMessage): Promise<{ messageId: string }>`, such as one that calls a
provider's HTTP API. Farm.js closes only the transport it creates.

What SMTP doesn't do:

- No schedule route. `idempotencyKey`, `scheduledAt`, `tags`, and `topicId` are refused with `400`.
- Attachments are inline base64 `content` only; the integration never reads a file path or fetches
  a URL.
- One address string never names several recipients. A comma-separated list or a group in `to`,
  `cc`, `bcc`, or `replyTo` is refused with `400`; pass an array.
- Mail to a remote server always uses TLS. Only loopback hosts such as a local Mailpit may skip it.
- Delivery webhooks stay with your provider.
- It needs a runtime with TCP sockets. It is tested on Node.

## Send through Resend

```ts
// src/lib/integrations.ts
import { resend, template } from "@farm.js/email";
import { WelcomeEmail } from "../emails/welcome";
import { getUser } from "./session";

export const appIntegrations = {
  email: resend({
    defaults: { from: "Acme <hello@acme.dev>" },
    templates: {
      welcome: template(WelcomeEmail, {
        subject: ({ name }) => `Welcome, ${name}`,
      }),
    },
    async authorize(request) {
      return Boolean(await getUser(request));
    },
  }),
} as const;
```

`template(Component, config)` takes the component first, so `data` is typed from its props. The
config sets `subject` and may set `previewText`, `from`, and `replyTo`, each a value or a function
of the data.

| Variable                | Purpose                                                                  |
| ----------------------- | ------------------------------------------------------------------------ |
| `RESEND_API_KEY`        | Builds the Resend client. Required unless `instance` or `apiKey` is set. |
| `RESEND_FROM_EMAIL`     | Default sender when a template and `defaults.from` set none.             |
| `RESEND_REPLY_TO_EMAIL` | Default reply-to address.                                                |
| `RESEND_WEBHOOK_SECRET` | Default secret for the webhook route.                                    |

Sending fails without a sender from the template, `defaults.from`, or `RESEND_FROM_EMAIL`.

## Who can send

The send, schedule, and preview routes spend the app's Resend credits and send from its verified
domain, so they refuse anonymous callers.

- Pass `authorize(request, { route })`. Return `true` to allow, `false` for `401`, or a `Response`.
  The request is a copy, so `authorize` can read its body, for example to check `to`.
- Without `authorize`, the routes answer `401` unless `allowUnauthenticated: true` is set, which is
  only for apps that already gate the base path in middleware.
- Requests from other origins get `403` unless listed in `allowedOrigins`.
- Callers cannot set `from`, `replyTo`, `cc`, `bcc`, `attachments`, `tags`, or `topicId` unless
  `allowCallerHeaders: true` is set. `to` always comes from the caller, so check it in `authorize`.

## Send and schedule

Call the routes through `apiClient` or `api` from `createIntegrations` in `@farm.js/core/client`.
Scheduling is Resend only.

```ts
const sent = await apiClient.email.send({
  body: { templateId: "welcome", to: "ada@example.com", data: { name: "Ada" } },
});
```

```ts
import { emailSchedule } from "@farm.js/email/schedule";

await apiClient.email.schedule({
  body: {
    templateId: "welcome",
    to: "ada@example.com",
    data: { name: "Ada" },
    when: emailSchedule.after.minutes(30),
  },
});
```

`when` accepts a `Date`, a number of seconds from now, an `emailSchedule` delay or preset, or a
string, which is passed to Resend as is. The send route always sends now and refuses `scheduledAt`
with `400`, so `authorize` can gate scheduling by `route`.

## Routes

| Route                      | Purpose                                                        |
| -------------------------- | -------------------------------------------------------------- |
| `POST /api/email/send`     | Render and send a template.                                    |
| `POST /api/email/schedule` | Render and schedule a template. Resend only.                   |
| `POST /api/email/preview`  | Render a template without sending it.                          |
| `GET /api/email/templates` | List template ids and preview props. Not gated by `authorize`. |
| `POST /api/email/webhook`  | Verify a Resend event and call `onEvent`. Resend only.         |

`basePath` moves them all. The webhook route mounts only when `webhooks` is set, with its secret
defaulting to `RESEND_WEBHOOK_SECRET`. A failed verification gets `400`, and `onError` can return a
response of its own.

When Resend refuses a send or schedule, the route answers with Resend's status and message. When
Resend can't be reached or answers without an email id, it answers `502`.

## Entry points

`@farm.js/email/smtp` exports `smtp`, `template`, `SMTP_SERVICES`, and the SMTP types without
loading the Resend SDK. `@farm.js/email/client` exports `template`, `resendClient`,
`createResendClientApi`, `createSmtpClientApi`, and the types without loading either SDK.
`@farm.js/email/schedule` exports `emailSchedule` on its own.

## Documentation

- [Email integration](https://farmjs.dev/docs/integrations/email)
- [`examples/email-integrations/resend-example`](https://github.com/farming-labs/farm.js/tree/main/examples/email-integrations/resend-example)

Report issues and find examples in the
[Farm.js repository](https://github.com/farming-labs/farm.js).
