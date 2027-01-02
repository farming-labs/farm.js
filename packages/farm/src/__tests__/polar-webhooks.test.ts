// @vitest-environment node

import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FarmIntegrationHandlerContext } from "../integrations";
import { polar } from "../../../farm-integrations/src/polar/index";

// Resolve the real SDK from the integration that owns it, independent of pnpm's layout.
const { Webhook } = createRequire(new URL("../../../farm-polar/package.json", import.meta.url))(
  "standardwebhooks",
);

function createRequestContextStore() {
  return {
    get() {
      return undefined;
    },
    set() {},
    has() {
      return false;
    },
    delete() {
      return false;
    },
    clear() {},
    snapshot() {
      return new Map<string, unknown>();
    },
  };
}

function createContext(
  request: Request,
  method: string,
  path: string,
  instance: unknown,
): FarmIntegrationHandlerContext {
  const req = createRequestContextStore();

  return {
    request,
    requestId: "req_test",
    url: new URL(request.url),
    pathname: new URL(request.url).pathname,
    method,
    params: {},
    input: {},
    data: {},
    integration: {
      category: "payment",
      slot: "payment",
      type: "polar",
      instance,
    },
    route: {
      kind: "route",
      path,
      methods: [method],
    },
    req,
    requestContext: req,
    config: {} as FarmIntegrationHandlerContext["config"],
    isDev: true,
    isProd: false,
  };
}

function createProductWebhookPayload() {
  const productId = randomUUID();
  return {
    type: "product.created",
    timestamp: new Date().toISOString(),
    data: {
      id: productId,
      created_at: new Date().toISOString(),
      modified_at: null,
      trial_interval: null,
      trial_interval_count: null,
      name: "Product",
      description: null,
      visibility: "public",
      recurring_interval: null,
      recurring_interval_count: null,
      is_recurring: false,
      is_archived: false,
      organization_id: randomUUID(),
      metadata: {},
      prices: [
        {
          id: randomUUID(),
          created_at: new Date().toISOString(),
          modified_at: null,
          source: "catalog",
          amount_type: "fixed",
          price_currency: "usd",
          tax_behavior: null,
          is_archived: false,
          product_id: productId,
          price_amount: 1000,
        },
      ],
      benefits: [],
      medias: [],
      attached_custom_fields: [],
    },
  };
}

async function signPolarWebhook(body: string, webhookId = "wh_123") {
  const timestamp = new Date();
  const secret = "polar_webhook_secret";
  const signature = new Webhook(Buffer.from(secret, "utf-8").toString("base64")).sign(
    webhookId,
    timestamp,
    body,
  );

  return {
    secret,
    headers: {
      "webhook-id": webhookId,
      "webhook-timestamp": Math.floor(timestamp.getTime() / 1000).toString(),
      "webhook-signature": signature,
    },
  };
}

describe("polar webhooks", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("verifies and dispatches Polar webhook events through webhooks.onEvent", async () => {
    const seen: Array<{ id: string; type: string; provider: string }> = [];
    const body = JSON.stringify(createProductWebhookPayload());
    const signed = await signPolarWebhook(body);

    const integration = polar({
      accessToken: "polar_test_token",
      webhooks: {
        path: "/billing/webhook",
        secret: signed.secret,
        async onEvent(event) {
          seen.push({
            id: event.id,
            type: event.type,
            provider: event.provider,
          });
        },
      },
      billing: {
        resolveOwner() {
          return null;
        },
      },
    });

    const route = integration.routes.find(
      (candidate) => candidate.path === "/billing/webhook" && candidate.method === "POST",
    );
    expect(route).toBeTruthy();

    const request = new Request("http://example.com/billing/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...signed.headers,
      },
      body,
    });
    const response = await route!.handler(
      request,
      createContext(request, "POST", "/billing/webhook", integration.instance),
    );

    expect(response.status).toBe(200);
    expect(JSON.parse(await response.text())).toMatchObject({
      received: true,
      provider: "polar",
      webhook: "default",
      eventId: "wh_123",
      type: "product.created",
    });
    expect(seen).toEqual([
      {
        id: "wh_123",
        type: "product.created",
        provider: "polar",
      },
    ]);
  });

  it("logs an event whose handler failed, and not a wrong signature", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = JSON.stringify(createProductWebhookPayload());
    const signed = await signPolarWebhook(body);
    const receive = (definition: { secret?: string; onError?: () => void }) => {
      const integration = polar({
        accessToken: "polar_test_token",
        webhooks: {
          path: "/billing/webhook",
          ...definition,
          onEvent: async () => {
            throw new Error("the database is down");
          },
        },
        billing: { resolveOwner: () => null },
      });
      const route = integration.routes.find((candidate) => candidate.path === "/billing/webhook")!;
      return async () => {
        const request = new Request("http://example.com/billing/webhook", {
          method: "POST",
          headers: signed.headers,
          body,
        });
        return route.handler(
          request,
          createContext(request, "POST", "/billing/webhook", integration.instance),
        );
      };
    };

    expect((await receive({ secret: "wrong_secret" })()).status).toBe(403);
    const onError = vi.fn();
    expect((await receive({ secret: signed.secret, onError })()).status).toBe(400);
    expect(onError).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();

    expect((await receive({ secret: signed.secret })()).status).toBe(400);
    expect(error).toHaveBeenCalledExactlyOnceWith(
      '[Farm.js] Polar webhook "default": event product.created (wh_123) failed:',
      expect.objectContaining({ message: "the database is down" }),
    );

    // Without a secret nothing can be verified, so each request fails. That is logged once.
    error.mockClear();
    vi.stubEnv("POLAR_WEBHOOK_SECRET", undefined);
    const withoutSecret = receive({});
    expect((await withoutSecret()).status).toBe(400);
    expect((await withoutSecret()).status).toBe(400);
    expect(error).toHaveBeenCalledExactlyOnceWith(
      '[Farm.js] Polar webhook "default": event failed:',
      expect.objectContaining({ message: expect.stringContaining("secret is required") }),
    );
    vi.unstubAllEnvs();
  });

  it("returns a 403 response for Polar signature verification failures", async () => {
    const body = JSON.stringify(createProductWebhookPayload());
    const signed = await signPolarWebhook(body);

    const integration = polar({
      accessToken: "polar_test_token",
      webhooks: {
        path: "/billing/webhook",
        secret: "wrong_secret",
      },
      billing: {
        resolveOwner() {
          return null;
        },
      },
    });

    const route = integration.routes.find(
      (candidate) => candidate.path === "/billing/webhook" && candidate.method === "POST",
    );
    expect(route).toBeTruthy();

    const request = new Request("http://example.com/billing/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...signed.headers,
      },
      body,
    });
    const response = await route!.handler(
      request,
      createContext(request, "POST", "/billing/webhook", integration.instance),
    );

    expect(response.status).toBe(403);
    expect(JSON.parse(await response.text()).error).toMatch(/signature/i);
  });

  it("refuses named webhooks whose paths differ only by slashes", () => {
    // The router ignores empty path segments, so the second route could never be reached.
    expect(() =>
      polar({
        accessToken: "polar_test_token",
        webhooks: {
          billing: { path: "/billing/webhook", secret: "whsec_billing" },
          connect: { path: "/billing/webhook/", secret: "whsec_connect" },
        },
        billing: {
          resolveOwner() {
            return null;
          },
        },
      }),
    ).toThrow(/webhooks "billing" and "connect" use the same route/);
  });
});
