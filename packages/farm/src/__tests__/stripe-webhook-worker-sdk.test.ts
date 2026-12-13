// @vitest-environment node

import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { stripe } from "../../../farm-integrations/src/stripe/index";

// Bun, Deno and Cloudflare Workers load Stripe's worker build, which can only verify
// signatures asynchronously.
const stripeEntry = createRequire(
  path.resolve(fileURLToPath(import.meta.url), "../../../../farm-stripe/package.json"),
).resolve("stripe");
const { default: WorkerStripe } = await import(
  pathToFileURL(path.resolve(path.dirname(stripeEntry), "../esm/stripe.esm.worker.js")).href
);

const secret = "whsec_test_secret";
const payload = JSON.stringify({
  id: "evt_1",
  object: "event",
  type: "customer.created",
  data: { object: { id: "cus_1", object: "customer" } },
});

function postWebhook(signature: string) {
  const integration = stripe({
    instance: new WorkerStripe("sk_test_123"),
    webhookSecret: secret,
  });
  const route = integration.routes!.find((entry) => entry.path === "/billing/webhook")!;
  const request = new Request("http://localhost/billing/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": signature },
    body: payload,
  });
  return route.handler(request, { request, route: { path: route.path } } as never);
}

function sign(body: string, timestamp = Math.floor(Date.now() / 1000)) {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

describe("Stripe webhooks with the worker SDK build", () => {
  it("accepts a correctly signed event", async () => {
    const response = await postWebhook(sign(payload));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ received: true, eventId: "evt_1" });
  });

  it("still refuses a forged signature", async () => {
    const response = await postWebhook(sign(`${payload} `));
    expect(response.status).toBe(400);
  });
});
