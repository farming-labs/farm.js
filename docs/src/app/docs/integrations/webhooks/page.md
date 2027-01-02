---
title: "Webhooks"
description: "Send signed webhooks to your users, manage endpoints and retries, and verify incoming webhooks from any sender."
section: "Integrations"
---

# Webhooks

**`@farm.js/webhooks` sends Standard Webhooks-signed events to your users' endpoints with built-in storage and retries, and verifies and deduplicates incoming webhooks from any sender.** It speaks [Standard Webhooks](https://www.standardwebhooks.com) (which Svix-based senders such as Clerk, Resend, and Autumn use) and GitHub's scheme, and any other scheme plugs in as a plain object.

```bash
pnpm add @farm.js/webhooks
```

All signing and verification runs on Web Crypto and the Fetch API with no Node-only cryptography dependencies, so the same code works on Node and Cloudflare Workers (`workerd`).

## Webhooks integration

Mount `webhooks(...)` in your Farm.js integrations to send typed events to customer-managed endpoints, run cron-driven retries, inspect and replay deliveries, and receive deduplicated webhooks through any `@farm.js/core/storage` client.

### 1. Define your outgoing events

Declare each outgoing event with `defineEvents` and `event` using any Standard Schema validator (such as Zod, Valibot, or ArkType):

```ts
// src/lib/webhooks.ts
import { defineEvents, event } from "@farm.js/webhooks";
import { z } from "zod";

export const events = defineEvents({
  invoicePaid: event({
    type: "invoice.paid",
    schema: z.object({
      id: z.string(),
      amountCents: z.number(),
      paidAt: z.string(),
    }),
  }),
});
```

### 2. Mount the integration

Pass your `events`, a persistent `@farm.js/core/storage` client (or storage mount name), an `authorize` callback for browser/HTTP management calls, and any `receive` handlers:

```ts
// src/lib/integrations.ts
import { postgresStorage } from "@farm.js/core/storage";
import { github, webhooks } from "@farm.js/webhooks";
import { events } from "./webhooks";

export const appIntegrations = {
  webhooks: webhooks({
    events,
    storage: postgresStorage({ url: process.env.DATABASE_URL! }),
    async authorize(request) {
      const session = await getSession(request);
      if (!session) return new Response("Sign in first", { status: 401 });
      return { owner: session.teamId };
    },
    async onEndpointDisabled({ endpoint, reason, consecutiveFailures }) {
      console.warn(
        `Disabled endpoint ${endpoint.id} after ${consecutiveFailures} failures: ${reason}`,
      );
    },
    receive: {
      github: {
        path: "/api/hooks/github",
        scheme: github(),
        secret: process.env.GITHUB_WEBHOOK_SECRET,
        async onEvent(event) {
          // Duplicate x-github-delivery IDs are dropped through the same storage.
        },
      },
    },
  }),
} as const;

export type AppIntegrations = typeof appIntegrations;
```

### 3. Schedule the retry cron route

Built-in delivery stores one message per subscribed endpoint, attempts the first delivery in `after()`, and runs exponential-backoff retries and retention pruning from a cron-driven retry route (`/api/webhooks/retry` by default).

Add a `cron` entry targeting the retry route in `farm.config.ts`. Production builds fail and print the exact entry to add if no `cron` job targets it:

```ts
// farm.config.ts
import { defineConfig } from "@farm.js/core";
import { appIntegrations } from "./src/lib/integrations";

export default defineConfig({
  integrations: appIntegrations,
  cron: {
    webhookRetries: {
      schedule: "* * * * *",
      path: "/api/webhooks/retry",
    },
  },
});
```

Set `CRON_SECRET` in production; `/api/webhooks/retry` verifies `Authorization: Bearer <CRON_SECRET>` through `@farm.js/core/cron`.

### 4. Send typed events from server code

Call `api.webhooks.<event>.send` on the server. `data` is validated against the event's schema before anything is queued:

```ts
import { api } from "../lib/api.server";

await api.webhooks.invoicePaid.send({
  body: {
    owner: invoice.teamId,
    data: {
      id: invoice.id,
      amountCents: invoice.amountCents,
      paidAt: invoice.paidAt,
    },
  },
});
```

Customers verify deliveries with any Standard Webhooks library (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,...`) and do not need Farm.js. Retries reuse the same `webhook-id` so receivers can deduplicate reliably.

Event send routes (`/api/webhooks/events/<event>/send`) accept only internal server calls; direct HTTP requests receive `403`.

### 5. Manage endpoints and deliveries from settings pages

Endpoint management and delivery log routes return `403` to HTTP callers unless `authorize` permits the request. `owner` always comes from `authorize`, never from the request body or query string.

```ts
// Browser settings page
const { data } = await apiClient.webhooks.endpoints.create({
  body: {
    url: "https://acme.example/hooks",
    events: ["invoice.paid"],
  },
});
// `data.secret` (`whsec_...`) is returned once on create and rotateSecret.
```

Available client operations:

| Operation                | Route                                        | Purpose                                                                    |
| ------------------------ | -------------------------------------------- | -------------------------------------------------------------------------- |
| `endpoints.create`       | `POST /api/webhooks/endpoints/create`        | Create an endpoint and return its `whsec_` secret once                     |
| `endpoints.list`         | `GET /api/webhooks/endpoints/list`           | List the owner's endpoints (never includes secrets)                        |
| `endpoints.update`       | `POST /api/webhooks/endpoints/update`        | Update URL, subscribed events, description, or re-enable an endpoint       |
| `endpoints.rotateSecret` | `POST /api/webhooks/endpoints/rotate-secret` | Issue a new secret and dual-sign with both secrets during the grace period |
| `endpoints.delete`       | `POST /api/webhooks/endpoints/delete`        | Delete an endpoint                                                         |
| `endpoints.test`         | `POST /api/webhooks/endpoints/test`          | Send a signed `webhook.test` delivery immediately and record it            |
| `deliveries.list`        | `GET /api/webhooks/deliveries/list`          | List recent deliveries (filterable by `endpointId`, `status`, `limit`)     |
| `deliveries.get`         | `GET /api/webhooks/deliveries/get`           | Inspect one delivery and its attempt history                               |
| `deliveries.replay`      | `POST /api/webhooks/deliveries/replay`       | Re-send a stored delivery payload immediately                              |

### Endpoint lifecycle and rotation

- **Auto-disable:** After `disableAfterFailures` consecutive failed attempts (default `10`), the endpoint is disabled (`enabled: false`), `disabledAt` and `disabledReason` are recorded, and `onEndpointDisabled` is called. Re-enabling via `endpoints.update({ body: { id, enabled: true } })` resets the failure counter.
- **Secret rotation:** `endpoints.rotateSecret` replaces the primary secret and keeps the previous secret active for `gracePeriodSeconds` (default `86400`, 24 hours). Every delivery during the grace window is signed with both secrets so receivers can switch over with zero downtime.
- **Retention pruning:** Finished deliveries and receive deduplication records are pruned automatically by the retry cron route after `retentionDays` (default `7`).

### Destination guard

Outgoing destinations are validated at endpoint creation, endpoint update, and delivery time:

- Non-HTTP(S) schemes and URLs containing credentials are rejected.
- Private, loopback, and link-local addresses (including `localhost`, `*.local`, `*.internal`, `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254`, `::1`, `fc00::/7`, `fe80::/10`, and IPv4-mapped IPv6 forms) are refused.
- Redirects (`3xx`) are never followed.
- Local URLs require an explicit `allowLocalUrls: true` option and never turn on silently in development.
- **Runtime difference:** On Node, deliveries use `@farm.js/core/safe-fetch` to pin DNS and block private addresses at connect time. **Cloudflare Workers (`workerd`) cannot pin DNS**, so the destination guard on Workers checks hostnames and literal IPs only (and still refuses redirects).

### Receive webhooks with deduplication

Every entry in `receive` follows the shared `FarmWebhookConfig` shape (`path`, `secret`, `onEvent`, `onError`) plus:

- `scheme`: `standardWebhooks()` (default), `github()`, or a custom `WebhookScheme`.
- `schema`: optional Standard Schema validator to type `event.data`.
- `toleranceSeconds`: replay window in seconds (default `300`).
- `dedupeTtlSeconds`: how long duplicate event IDs are suppressed in the same `storage` (defaults to `retentionDays`).

Duplicate event IDs return `200 { received: true, duplicate: true }` without running `onEvent` again. If `onEvent` throws on the first attempt, the deduplication lock is released so the sender's retry can re-run it.

### Limits

- **At-least-once delivery:** Receivers should deduplicate on `webhook-id`. Key-value storage has no atomic compare-and-swap claim across instances, so overlapping retry sweeps can deliver a message more than once.
- **Not transactional:** A process crash between your application's database write and `api.webhooks.<event>.send` loses the event.
- **Cron granularity:** Retries run at the granularity of your host's cron scheduler (at best once per minute). Cloudflare Pages output installs no cron triggers, so Cloudflare deployments with built-in retries need `deploy: { target: "cloudflare", preset: "cloudflare-module" }`, and host cron plan limits apply.
- **Workers DNS guard:** Workers cannot pin DNS, so the destination guard there checks hostnames and literal IP addresses only.
- **Not an event bus:** `@farm.js/webhooks` is for HTTP webhook delivery and verification, not exactly-once internal event streaming.

---

## Standalone verify and sign helpers

You can also use `verifyWebhook` and `signWebhook` directly in any route handler without mounting the integration.

### Receive a webhook directly

```ts
// src/app/api/hooks/billing/route.ts
import { verifyWebhook, WebhookVerificationError } from "@farm.js/webhooks";

export async function POST(request: Request) {
  try {
    const event = await verifyWebhook(request, { secret: process.env.BILLING_WEBHOOK_SECRET! });
    await recordEvent(event.id, event.type, event.payload);
    return new Response(null, { status: 204 });
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      return Response.json({ error: error.code }, { status: 400 });
    }
    throw error;
  }
}
```

`verifyWebhook` reads the raw body, checks the signature against `secret`, refuses a timestamp more than 5 minutes from now, and parses the JSON body. Nothing reaches your code unverified.

The event has:

| Field       | Meaning                                                                   |
| ----------- | ------------------------------------------------------------------------- |
| `id`        | The sender's message id. The same message can arrive twice: dedupe on it  |
| `type`      | The event type, from the scheme's headers or the payload's `type` field   |
| `timestamp` | When the sender signed it, as a `Date`, for schemes that sign a timestamp |
| `payload`   | The parsed body, validated by `schema` when one is given                  |
| `body`      | The raw body, exactly as signed                                           |

When something else already read the request, pass the raw body and headers instead: `verifyWebhook({ body, headers }, options)`. The body must be the exact bytes the sender signed, not JSON you re-serialized.

### Type the payload

Pass any Standard Schema validator, such as Zod, Valibot, or ArkType:

```ts
import { z } from "zod";

const InvoicePaid = z.object({
  type: z.literal("invoice.paid"),
  data: z.object({ id: z.string(), amountCents: z.number() }),
});

const event = await verifyWebhook(request, { secret, schema: InvoicePaid });
event.payload.data.amountCents; // number
```

A body that doesn't match fails with `INVALID_PAYLOAD`, and `error.issues` lists why.

### GitHub

```ts
import { github, verifyWebhook } from "@farm.js/webhooks";

const event = await verifyWebhook(request, {
  secret: process.env.GITHUB_WEBHOOK_SECRET!,
  scheme: github(),
});
event.type; // "pull_request", from `x-github-event`
```

GitHub signs no timestamp, so a replayed delivery passes the signature check. Dedupe on `event.id` (`x-github-delivery`) — or use `webhooks({ receive: { github: ... } })` to dedupe automatically through storage. Set the webhook's content type to `application/json`.

### Another sender

A scheme is an object with a `name` and a `verify` function that throws unless the signature is valid:

```ts
import { verifyWebhook, WebhookVerificationError, type WebhookScheme } from "@farm.js/webhooks";

const sharedToken: WebhookScheme = {
  name: "shared-token",
  async verify({ headers, secrets }) {
    if (!secrets.includes(headers.get("x-token") ?? "")) {
      throw new WebhookVerificationError("INVALID_SIGNATURE", "Wrong token.");
    }
    return { id: headers.get("x-request-id") ?? crypto.randomUUID() };
  },
};
```

### Sign an outgoing webhook manually

`signWebhook` returns Standard Webhooks headers for a body. Your users verify it with `verifyWebhook`, or, when the secret is a `whsec_` secret, with any Standard Webhooks library. Those libraries read a secret as base64, so they reject a signature made with a plain string secret (see [Secrets and rotation](#secrets-and-rotation)).

```ts
import { safeFetch } from "@farm.js/core/safe-fetch";
import { signWebhook } from "@farm.js/webhooks";

const body = JSON.stringify({ type: "invoice.paid", data: invoice });
const headers = await signWebhook({ secret: endpoint.secret, body, id: message.id });

await safeFetch(endpoint.url, {
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body,
  redirect: "error",
  signal: AbortSignal.timeout(10_000),
});
```

- Reuse the message `id` when you retry, so the receiver can drop the repeat.
- Send to user-supplied URLs with [`safeFetch`](/docs/safe-fetch), so an endpoint can't point at your private network.

## Managed webhooks

Farm.js Infra can store incoming JSON events and retry delivery while your app is offline.
Install the managed webhook SDK in the sending and receiving apps.

```bash
pnpm add @farm.js/webhook
```

In the Infra dashboard, open **Webhooks**, choose the project and environment, and click
**New webhook**. Under **Who sends the events?**, choose **My own backend**, and set
**Deliver events to** to your app's HTTPS route.

Copy the webhook URL and send key to the sending backend. It can reuse one sender instance:

```ts
import { createWebhook } from "@farm.js/webhook/sender";

const stock = createWebhook({ url: env.FARM_WEBHOOK_URL, sendKey: env.FARM_WEBHOOK_SEND_KEY });
await stock.send({ sku: "blue-shirt", quantity: 12 }, { idempotencyKey: change.id });
```

Copy the delivery signing secret to the receiving app. Mount this integration in the
app's `integrations` configuration:

```ts
import { webhooks } from "@farm.js/webhook";

export const appIntegrations = {
  webhooks: webhooks({
    stock: {
      path: "/api/hooks/stock",
      secret: process.env.STOCK_SIGNING_SECRET,
      async onEvent({ id, data }) {
        await applyStockUpdateOnce(id, data);
      },
    },
  }),
};
```

The sender gets a receipt after Infra commits the event. The receiving app verifies the
signature before running `onEvent`. In `applyStockUpdateOnce`, validate the payload and
commit its delivery ID with the inventory update so a retry can safely repeat the call.
For development, start the receiving app and run `farm preview --name stock`. Use the
HTTPS URL printed by the CLI plus `/api/hooks/stock` for a separate development webhook.
For production, use the app's stable HTTPS URL.

For a service that signs its own events, such as GitHub, Stripe, or a Standard Webhooks
sender like Clerk, choose **A service** instead and paste the secret the service shows you
into **Signing secret**. Infra checks the service's signature before keeping each event, then
signs every delivery with the delivery signing secret, so the receiving app above stays the
same. Point the service at the webhook URL.

## Secrets and rotation

A secret that starts with `whsec_` is a Standard Webhooks secret: the rest is the base64 key. Any other string is used as its UTF-8 bytes, as Farm.js's Polar and Autumn integrations already do.

To rotate, pass both secrets. `verifyWebhook` accepts a signature made with either, and `signWebhook` signs with both, so receivers on either secret keep working:

```ts
await verifyWebhook(request, {
  secret: [process.env.WEBHOOK_SECRET!, process.env.OLD_WEBHOOK_SECRET!],
});
```

An empty secret, such as an unset environment variable, fails with `INVALID_SECRET` instead of accepting everything.

## Errors

`WebhookVerificationError` has a stable `code`. Answer with a 4xx status: senders retry a 5xx.

| `code`                   | When                                                                 |
| ------------------------ | -------------------------------------------------------------------- |
| `INVALID_SECRET`         | `secret` is empty, or a `whsec_` secret isn't valid base64           |
| `MISSING_HEADERS`        | A signature header is missing; the message names each one            |
| `INVALID_TIMESTAMP`      | `webhook-timestamp` isn't Unix seconds                               |
| `TIMESTAMP_OUT_OF_RANGE` | The timestamp is more than `toleranceSeconds` (default 300) from now |
| `INVALID_SIGNATURE`      | No signature matches any secret                                      |
| `INVALID_BODY`           | The signature is valid, but the body isn't JSON                      |
| `INVALID_PAYLOAD`        | The body doesn't match `schema`                                      |
