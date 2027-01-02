# @farm.js/webhooks

**Send signed Standard Webhooks events to your users, and verify and deduplicate incoming webhooks from any sender.**

```ts
import { defineEvents, event, github, webhooks } from "@farm.js/webhooks";
import { z } from "zod";

export const events = defineEvents({
  invoicePaid: event({
    type: "invoice.paid",
    schema: z.object({ id: z.string(), amountCents: z.number(), paidAt: z.string() }),
  }),
});

export const appIntegrations = {
  webhooks: webhooks({
    events,
    storage: "webhooks",
    async authorize(request) {
      const session = await getSession(request);
      if (!session) return new Response("Sign in first", { status: 401 });
      return { owner: session.teamId };
    },
    receive: {
      github: {
        path: "/api/hooks/github",
        scheme: github(),
        secret: process.env.GITHUB_WEBHOOK_SECRET,
        async onEvent(event) {},
      },
    },
  }),
} as const;
```

- Typed `defineEvents` + `event` + `webhooks(...)` Farm.js integration with `api.webhooks.<event>.send`.
- Built-in storage-backed delivery: first attempt in `after()`, exponential-backoff retries from a cron-driven retry route, endpoint CRUD, rotation with dual-secret signing, auto-disable lifecycle (`onEndpointDisabled`), delivery log & replay, and retention pruning.
- SSRF destination guard (blocks private, loopback, and link-local addresses and never follows redirects; requires explicit `allowLocalUrls: true`).
- Standalone `verifyWebhook`, `signWebhook`, `standardWebhooks()`, and `github()` helpers using Web Crypto only.
- Tested on Node and Cloudflare Workers (`workerd`).

This package is stable as of 0.2.0 and is versioned independently from `@farm.js/core`. See [Stability and Support](https://farmjs.dev/docs/stability).

Docs: https://farmjs.dev/docs/integrations/webhooks
