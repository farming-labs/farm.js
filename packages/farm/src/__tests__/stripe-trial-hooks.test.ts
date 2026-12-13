// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { FarmIntegrationHandlerContext } from "../integrations";
import { stripe } from "../../../farm-integrations/src/stripe/index";
import type {
  StripeBillingOwner,
  StripeBillingSnapshot,
} from "../../../farm-integrations/src/stripe/storage";

type HookCall =
  | ["onBillingSync", string]
  | ["onCheckoutCreated", boolean, number | null]
  | ["onCheckoutCompleted", string]
  | ["onTrialStarted", string, number]
  | ["onTrialWillEnd", string]
  | ["onTrialEnded", string]
  | ["onTrialExpired", string]
  | ["onPaymentSucceeded", string]
  | ["onPaymentFailed", string];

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
      type: "stripe",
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

describe("stripe trial hooks", () => {
  it("fires checkout and lifecycle hooks across trial transitions", async () => {
    const hookCalls: HookCall[] = [];
    const snapshotByOwner = new Map<string, StripeBillingSnapshot>();
    const customerIdByOwner = new Map<string, string>();
    const owner: StripeBillingOwner = {
      kind: "organization",
      id: "org_123",
      email: "owner@example.com",
    };
    const ownerKey = `${owner.kind}:${owner.id}`;

    const storage = {
      async getBillingAccount(nextOwner: StripeBillingOwner) {
        return snapshotByOwner.get(`${nextOwner.kind}:${nextOwner.id}`) ?? null;
      },
      async getBillingAccountByStripeCustomerId(customerId: string) {
        for (const snapshot of snapshotByOwner.values()) {
          if (snapshot.stripeCustomerId === customerId) {
            return snapshot;
          }
        }

        return null;
      },
      async ensureCustomer(input: { owner: StripeBillingOwner }) {
        const key = `${input.owner.kind}:${input.owner.id}`;
        const existing = customerIdByOwner.get(key);
        if (existing) {
          return { customerId: existing };
        }

        const customerId = "cus_test_123";
        customerIdByOwner.set(key, customerId);
        return { customerId };
      },
      async saveBillingSnapshot(snapshot: StripeBillingSnapshot) {
        snapshotByOwner.set(`${snapshot.owner.kind}:${snapshot.owner.id}`, snapshot);
      },
      async clearBillingSnapshot(nextOwner: StripeBillingOwner) {
        snapshotByOwner.delete(`${nextOwner.kind}:${nextOwner.id}`);
      },
    };

    let retrievedSession = {
      id: "cs_test_123",
      status: "complete",
      paymentStatus: "paid",
      mode: "subscription" as const,
      customerId: "cus_test_123",
      customerEmail: "owner@example.com",
      subscriptionId: "sub_test_123",
      subscriptionStatus: "trialing",
      currentPeriodEnd: new Date("2026-04-07T00:00:00.000Z").toISOString(),
      trialEndsAt: new Date("2026-04-07T00:00:00.000Z").toISOString(),
      cancelAtPeriodEnd: false,
      amountSubtotal: 1200,
      amountTotal: 1200,
      currency: "usd",
      metadata: {
        ownerId: owner.id,
        ownerKind: owner.kind,
        planId: "pro",
        productId: "proMonthly",
      },
      lineItems: [
        {
          description: "Pro Monthly",
          quantity: 5,
          amountSubtotal: 1200,
          amountTotal: 1200,
          currency: "usd",
          priceId: null,
          productId: "proMonthly",
        },
      ],
    };

    const integration = stripe({
      instance: {
        async createCheckoutSession() {
          return {
            id: "cs_test_123",
            url: "https://example.com/checkout/cs_test_123",
          };
        },
        async createPortalSession() {
          return {
            url: "https://example.com/portal",
          };
        },
        async retrieveCheckoutSession() {
          return retrievedSession;
        },
        async constructWebhookEvent(input: { payload: string }) {
          return JSON.parse(input.payload) as {
            id: string;
            type: string;
            data: Record<string, unknown>;
          };
        },
      },
      billing: {
        async resolveOwner() {
          return owner;
        },
        plans: {
          free: {
            public: true,
            limits: {
              seats: 1,
            },
          },
          pro: {
            public: true,
            trial: {
              days: 7,
            },
            limits: {
              seats: 5,
            },
          },
        },
        products: {
          proMonthly: {
            public: true,
            kind: "subscription",
            planId: "pro",
            name: "Pro Monthly",
            currency: "usd",
            unitAmount: 1200,
            interval: "month",
            quantity: 5,
          },
        },
        seats: {
          mode: "subscription_quantity",
        },
        usage: {
          async resolve(_owner, key) {
            return key === "seats" ? 2 : null;
          },
        },
        hooks: {
          async getBillingAccount(nextOwner) {
            return storage.getBillingAccount(nextOwner);
          },
          async getBillingAccountByStripeCustomerId(customerId) {
            return storage.getBillingAccountByStripeCustomerId(customerId);
          },
          async ensureCustomer(nextOwner) {
            return storage.ensureCustomer({ owner: nextOwner });
          },
          async saveBillingSnapshot(snapshot) {
            await storage.saveBillingSnapshot(snapshot);
          },
          async clearBillingSnapshot(nextOwner) {
            await storage.clearBillingSnapshot(nextOwner);
          },
          async onBillingSync(snapshot) {
            hookCalls.push(["onBillingSync", snapshot.status]);
          },
          async onCheckoutCreated(payload) {
            hookCalls.push(["onCheckoutCreated", payload.trialApplied, payload.trialDays]);
          },
          async onCheckoutCompleted(snapshot) {
            hookCalls.push(["onCheckoutCompleted", snapshot.status]);
          },
          async onTrialStarted(snapshot) {
            hookCalls.push(["onTrialStarted", snapshot.status, snapshot.trialDays]);
          },
          async onTrialWillEnd(snapshot) {
            hookCalls.push(["onTrialWillEnd", snapshot.status]);
          },
          async onTrialEnded(snapshot) {
            hookCalls.push(["onTrialEnded", snapshot.status]);
          },
          async onTrialExpired(snapshot) {
            hookCalls.push(["onTrialExpired", snapshot.status]);
          },
          async onPaymentSucceeded(snapshot) {
            hookCalls.push(["onPaymentSucceeded", snapshot.status]);
          },
          async onPaymentFailed(snapshot) {
            hookCalls.push(["onPaymentFailed", snapshot.status]);
          },
        },
      },
    });

    function findRoute(path: string, method: string) {
      const route = integration.routes.find(
        (entry) => entry.path === path && String(entry.method).toUpperCase() === method,
      );

      if (!route) {
        throw new Error(`Route not found: ${method} ${path}`);
      }

      return route;
    }

    async function callJsonRoute(
      path: string,
      method: string,
      body?: unknown,
      headers?: Record<string, string>,
    ) {
      const route = findRoute(path, method);
      const request = new Request(`http://example.com${path}`, {
        method,
        headers: {
          ...(route.rawBody ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : route.rawBody ? String(body) : JSON.stringify(body),
      });
      const response = await route.handler(
        request,
        createContext(request, method, path, integration.instance),
      );

      return {
        status: response.status,
        json: JSON.parse(await response.text()) as Record<string, unknown>,
      };
    }

    const checkout = await callJsonRoute(
      "/billing/checkout",
      "POST",
      { productId: "proMonthly" },
      { "x-farm-integration-client": "1" },
    );
    expect(checkout.status).toBe(200);
    expect(checkout.json.trialApplied).toBe(true);
    expect(checkout.json.trialDays).toBe(7);

    const completed = await callJsonRoute(
      "/billing/webhook",
      "POST",
      JSON.stringify({
        id: "evt_completed",
        type: "checkout.session.completed",
        data: {
          id: "cs_test_123",
        },
      }),
      { "stripe-signature": "test" },
    );
    expect(completed.status).toBe(200);

    const willEnd = await callJsonRoute(
      "/billing/webhook",
      "POST",
      JSON.stringify({
        id: "evt_trial_will_end",
        type: "customer.subscription.trial_will_end",
        data: {
          customer: "cus_test_123",
          trial_end: Math.floor(new Date("2026-04-07T00:00:00.000Z").getTime() / 1000),
        },
      }),
      { "stripe-signature": "test" },
    );
    expect(willEnd.status).toBe(200);

    const paid = await callJsonRoute(
      "/billing/webhook",
      "POST",
      JSON.stringify({
        id: "evt_paid",
        type: "invoice.paid",
        data: {
          customer: "cus_test_123",
          subscription: "sub_test_123",
        },
      }),
      { "stripe-signature": "test" },
    );
    expect(paid.status).toBe(200);

    snapshotByOwner.set(ownerKey, {
      owner,
      planId: "pro",
      productId: "proMonthly",
      status: "trialing",
      stripeCustomerId: "cus_test_123",
      stripeSubscriptionId: "sub_test_123",
      currentPeriodEnd: new Date("2026-04-07T00:00:00.000Z"),
      cancelAtPeriodEnd: false,
      trialEndsAt: new Date("2026-04-07T00:00:00.000Z"),
      trialUsedAt: new Date("2026-03-31T00:00:00.000Z"),
      seatQuantity: 5,
      seatAllowanceOverride: null,
      metadata: {},
    });

    retrievedSession = {
      ...retrievedSession,
      subscriptionStatus: "canceled",
      trialEndsAt: null,
    };

    const expired = await callJsonRoute(
      "/billing/webhook",
      "POST",
      JSON.stringify({
        id: "evt_canceled",
        type: "customer.subscription.updated",
        data: {
          customer: "cus_test_123",
          id: "sub_test_123",
          status: "canceled",
          current_period_end: Math.floor(new Date("2026-04-07T00:00:00.000Z").getTime() / 1000),
          cancel_at_period_end: true,
          items: {
            data: [{ quantity: 5 }],
          },
        },
      }),
      { "stripe-signature": "test" },
    );
    expect(expired.status).toBe(200);

    expect(hookCalls).toEqual([
      ["onCheckoutCreated", true, 7],
      ["onBillingSync", "trialing"],
      ["onTrialStarted", "trialing", 7],
      ["onPaymentSucceeded", "trialing"],
      ["onCheckoutCompleted", "trialing"],
      ["onTrialWillEnd", "trialing"],
      ["onBillingSync", "active"],
      ["onTrialEnded", "active"],
      ["onPaymentSucceeded", "active"],
      ["onBillingSync", "canceled"],
      ["onTrialExpired", "canceled"],
    ]);
  });

  it("supports explicit trial behavior in checkout", async () => {
    const owner: StripeBillingOwner = {
      kind: "organization",
      id: "org_checkout",
      email: "owner@example.com",
    };
    let existingSnapshot: StripeBillingSnapshot | null = null;

    const integration = stripe({
      instance: {
        async createCheckoutSession() {
          return {
            id: "cs_checkout",
            url: "https://example.com/checkout/cs_checkout",
          };
        },
        async createPortalSession() {
          return {
            url: "https://example.com/portal",
          };
        },
        async retrieveCheckoutSession() {
          throw new Error("not needed");
        },
        async constructWebhookEvent() {
          throw new Error("not needed");
        },
      },
      billing: {
        async resolveOwner() {
          return owner;
        },
        plans: {
          free: {
            public: true,
            limits: {
              seats: 1,
            },
          },
          pro: {
            public: true,
            trial: {
              days: 7,
            },
            limits: {
              seats: 5,
            },
          },
        },
        products: {
          proMonthly: {
            public: true,
            kind: "subscription",
            planId: "pro",
            name: "Pro Monthly",
            currency: "usd",
            unitAmount: 1200,
            interval: "month",
            quantity: 5,
          },
        },
        hooks: {
          async getBillingAccount() {
            return existingSnapshot;
          },
          async ensureCustomer() {
            return {
              customerId: "cus_checkout",
            };
          },
        },
      },
    });

    const route = integration.routes.find(
      (entry) =>
        entry.path === "/billing/checkout" && String(entry.method).toUpperCase() === "POST",
    );

    if (!route) {
      throw new Error("Checkout route not found.");
    }

    async function callCheckout(body: Record<string, unknown>) {
      const request = new Request("http://example.com/billing/checkout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-farm-integration-client": "1",
        },
        body: JSON.stringify(body),
      });

      const response = await route.handler(
        request,
        createContext(request, "POST", "/billing/checkout", integration.instance),
      );

      return {
        status: response.status,
        json: JSON.parse(await response.text()) as Record<string, unknown>,
      };
    }

    const noTrialCheckout = await callCheckout({
      productId: "proMonthly",
      trialBehavior: "none",
    });
    expect(noTrialCheckout.status).toBe(200);
    expect(noTrialCheckout.json.trialApplied).toBe(false);
    expect(noTrialCheckout.json.trialDays).toBe(null);

    existingSnapshot = {
      owner,
      planId: "free",
      productId: null,
      status: "free",
      stripeCustomerId: "cus_checkout",
      stripeSubscriptionId: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      trialUsedAt: new Date("2026-03-01T00:00:00.000Z"),
      seatQuantity: null,
      seatAllowanceOverride: null,
      metadata: {},
    };

    const requiredTrialCheckout = await callCheckout({
      productId: "proMonthly",
      trialBehavior: "require",
    });
    expect(requiredTrialCheckout.status).toBe(400);
    expect(requiredTrialCheckout.json.error).toBe(
      "This billing owner is not eligible for a free trial on the selected product.",
    );
  });

  it("attaches hybrid meter prices to bundled monthly checkout sessions", async () => {
    const owner: StripeBillingOwner = {
      kind: "organization",
      id: "org_hybrid_checkout",
      email: "owner@example.com",
    };
    const capturedLineItems: Array<
      Array<{ productId: string; priceId?: string; quantity?: number }>
    > = [];

    const integration = stripe({
      instance: {
        async createCheckoutSession(input) {
          capturedLineItems.push(
            input.lineItems.map((lineItem) => ({
              productId: lineItem.product.id,
              priceId: lineItem.product.priceId,
              quantity: lineItem.quantity,
            })),
          );

          return {
            id: `cs_hybrid_${capturedLineItems.length}`,
            url: `https://example.com/checkout/cs_hybrid_${capturedLineItems.length}`,
          };
        },
        async createPortalSession() {
          throw new Error("not needed");
        },
        async retrieveCheckoutSession() {
          throw new Error("not needed");
        },
        async constructWebhookEvent() {
          throw new Error("not needed");
        },
      },
      billing: {
        async resolveOwner() {
          return owner;
        },
        plans: {
          free: {
            public: true,
            limits: {
              seats: 1,
            },
          },
          pro: {
            public: true,
            limits: {
              seats: 5,
            },
          },
        },
        products: {
          proMonthly: {
            public: true,
            kind: "subscription",
            planId: "pro",
            name: "Pro Monthly",
            currency: "usd",
            unitAmount: 1200,
            interval: "month",
            quantity: 5,
            seatBilling: "included_plus_add_on",
            seatPriceId: "price_pro_extra",
            meterPriceIds: {
              tokensMonthly: "price_pro_tokens_metered",
              apiCalls: "price_pro_api_metered",
            },
          },
        },
        meters: {
          tokensMonthly: {
            aggregation: "sum",
            ingestion: "raw",
            eventName: "ai_tokens",
            unit: "tokens",
          },
          apiCalls: {
            aggregation: "count",
            ingestion: "raw",
            eventName: "api_calls",
            unit: "requests",
          },
        },
        hooks: {
          async ensureCustomer() {
            return {
              customerId: "cus_hybrid_checkout",
            };
          },
          async getBillingAccount() {
            return null;
          },
        },
      },
    });

    const route = integration.routes.find(
      (entry) =>
        entry.path === "/billing/checkout" && String(entry.method).toUpperCase() === "POST",
    );

    if (!route) {
      throw new Error("Checkout route not found.");
    }

    async function callCheckout(body: Record<string, unknown>) {
      const request = new Request("http://example.com/billing/checkout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-farm-integration-client": "1",
        },
        body: JSON.stringify(body),
      });

      const response = await route.handler(
        request,
        createContext(request, "POST", "/billing/checkout", integration.instance),
      );

      return {
        status: response.status,
        json: JSON.parse(await response.text()) as Record<string, unknown>,
      };
    }

    const includedSeatsCheckout = await callCheckout({
      productId: "proMonthly",
    });
    expect(includedSeatsCheckout.status).toBe(200);

    const extraSeatsCheckout = await callCheckout({
      productId: "proMonthly",
      quantity: 8,
    });
    expect(extraSeatsCheckout.status).toBe(200);

    expect(capturedLineItems).toEqual([
      [
        {
          productId: "proMonthly",
          priceId: undefined,
          quantity: 1,
        },
        {
          productId: "proMonthly:meter:tokensMonthly",
          priceId: "price_pro_tokens_metered",
          quantity: undefined,
        },
        {
          productId: "proMonthly:meter:apiCalls",
          priceId: "price_pro_api_metered",
          quantity: undefined,
        },
      ],
      [
        {
          productId: "proMonthly",
          priceId: undefined,
          quantity: 1,
        },
        {
          productId: "proMonthly:seat-addon",
          priceId: "price_pro_extra",
          quantity: 3,
        },
        {
          productId: "proMonthly:meter:tokensMonthly",
          priceId: "price_pro_tokens_metered",
          quantity: undefined,
        },
        {
          productId: "proMonthly:meter:apiCalls",
          priceId: "price_pro_api_metered",
          quantity: undefined,
        },
      ],
    ]);
  });

  it("surfaces hybrid meter usage through the upcoming invoice preview", async () => {
    const owner: StripeBillingOwner = {
      kind: "organization",
      id: "org_hybrid_invoice_preview",
      email: "owner@example.com",
    };
    let storedSnapshot: StripeBillingSnapshot = {
      owner,
      planId: "pro",
      productId: "proMonthly",
      status: "active",
      stripeCustomerId: "cus_hybrid_invoice",
      stripeSubscriptionId: "sub_hybrid_invoice",
      currentPeriodEnd: new Date("2026-05-01T00:00:00.000Z"),
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      trialUsedAt: null,
      seatQuantity: 8,
      seatAllowanceOverride: null,
      metadata: {},
    };
    const capturedCheckoutLineItems: Array<
      Array<{ productId: string; priceId?: string; quantity?: number }>
    > = [];
    let meteredTokens = 0;

    const integration = stripe({
      instance: {
        async createCheckoutSession(input) {
          capturedCheckoutLineItems.push(
            input.lineItems.map((lineItem) => ({
              productId: lineItem.product.id,
              priceId: lineItem.product.priceId,
              quantity: lineItem.quantity,
            })),
          );

          return {
            id: "cs_hybrid_invoice",
            url: "https://example.com/checkout/cs_hybrid_invoice",
          };
        },
        async createPortalSession() {
          throw new Error("not needed");
        },
        async reportUsage(input) {
          if (input.key === "tokensMonthly") {
            meteredTokens += input.quantity;
          }

          return {
            customerId: input.customerId,
            eventName: input.meter.eventName,
            identifier: input.idempotencyKey,
            occurredAt: input.occurredAt,
          };
        },
        async previewUpcomingInvoice() {
          const billableTokenOverage = Math.max(0, meteredTokens - 1_000_000);
          const meteredAmount = Math.round((billableTokenOverage / 1_000_000) * 500);

          return {
            currency: "usd",
            totals: {
              recurring: 4200,
              prorations: 0,
              metered: meteredAmount,
              other: 0,
              total: 4200 + meteredAmount,
            },
            lines: [
              {
                description: "Pro Monthly",
                kind: "base_subscription",
                quantity: 1,
                amount: 1200,
                currency: "usd",
                periodStart: new Date("2026-05-01T00:00:00.000Z").toISOString(),
                periodEnd: new Date("2026-06-01T00:00:00.000Z").toISOString(),
                priceId: "price_pro_base",
                stripeProductId: "prod_pro_base",
                meterKey: null,
              },
              {
                description: "Pro Extra Seat",
                kind: "seat_add_on",
                quantity: 3,
                amount: 3000,
                currency: "usd",
                periodStart: new Date("2026-05-01T00:00:00.000Z").toISOString(),
                periodEnd: new Date("2026-06-01T00:00:00.000Z").toISOString(),
                priceId: "price_pro_extra",
                stripeProductId: "prod_pro_extra",
                meterKey: null,
              },
              {
                description: "Pro Token Overage",
                kind: "metered",
                quantity: billableTokenOverage,
                amount: meteredAmount,
                currency: "usd",
                periodStart: new Date("2026-04-01T00:00:00.000Z").toISOString(),
                periodEnd: new Date("2026-05-01T00:00:00.000Z").toISOString(),
                priceId: "price_pro_tokens_metered",
                stripeProductId: "prod_pro_tokens",
                meterKey: "tokensMonthly",
              },
            ],
          };
        },
        async retrieveCheckoutSession() {
          throw new Error("not needed");
        },
        async constructWebhookEvent() {
          throw new Error("not needed");
        },
      },
      billing: {
        async resolveOwner() {
          return owner;
        },
        plans: {
          free: {
            public: true,
            limits: {
              seats: 1,
              tokensMonthly: 100_000,
            },
          },
          pro: {
            public: true,
            limits: {
              seats: 5,
              tokensMonthly: 1_000_000,
            },
          },
        },
        products: {
          proMonthly: {
            public: true,
            kind: "subscription",
            planId: "pro",
            name: "Pro Monthly",
            currency: "usd",
            unitAmount: 1200,
            interval: "month",
            quantity: 5,
            seatBilling: "included_plus_add_on",
            seatPriceId: "price_pro_extra",
            meterPriceIds: {
              tokensMonthly: "price_pro_tokens_metered",
              apiCalls: "price_pro_api_metered",
            },
          },
        },
        seats: {
          mode: "subscription_quantity",
        },
        meters: {
          tokensMonthly: {
            aggregation: "sum",
            ingestion: "raw",
            eventName: "ai_tokens",
            unit: "tokens",
            guard: {
              softLimit: "plan_limit",
              hardOverageByPlan: {
                pro: 2_000_000,
              },
            },
          },
          apiCalls: {
            aggregation: "count",
            ingestion: "raw",
            eventName: "api_calls",
            unit: "requests",
          },
        },
        hooks: {
          async ensureCustomer() {
            return {
              customerId: "cus_hybrid_invoice",
            };
          },
          async getBillingAccount() {
            return storedSnapshot;
          },
          async saveBillingSnapshot(snapshot) {
            storedSnapshot = snapshot;
          },
        },
      },
    });

    function findRoute(path: string, method: string) {
      const route = integration.routes.find(
        (entry) => entry.path === path && String(entry.method).toUpperCase() === method,
      );

      if (!route) {
        throw new Error(`Route not found: ${method} ${path}`);
      }

      return route;
    }

    async function callRoute(
      path: string,
      method: string,
      body?: unknown,
      headers?: Record<string, string>,
    ) {
      const route = findRoute(path, method);
      const request = new Request(`http://example.com${path}`, {
        method,
        headers: {
          ...(route.rawBody ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : route.rawBody ? String(body) : JSON.stringify(body),
      });
      const response = await route.handler(
        request,
        createContext(request, method, path, integration.instance),
      );

      return {
        status: response.status,
        json: JSON.parse(await response.text()) as Record<string, unknown>,
      };
    }

    const checkout = await callRoute(
      "/billing/checkout",
      "POST",
      {
        productId: "proMonthly",
        quantity: 8,
      },
      {
        "x-farm-integration-client": "1",
      },
    );
    expect(checkout.status).toBe(200);
    expect(capturedCheckoutLineItems).toEqual([
      [
        {
          productId: "proMonthly",
          priceId: undefined,
          quantity: 1,
        },
        {
          productId: "proMonthly:seat-addon",
          priceId: "price_pro_extra",
          quantity: 3,
        },
        {
          productId: "proMonthly:meter:tokensMonthly",
          priceId: "price_pro_tokens_metered",
          quantity: undefined,
        },
        {
          productId: "proMonthly:meter:apiCalls",
          priceId: "price_pro_api_metered",
          quantity: undefined,
        },
      ],
    ]);

    const reported = await callRoute(
      "/billing/report-usage",
      "POST",
      {
        key: "tokensMonthly",
        quantity: 1_250_000,
        idempotencyKey: "meter_evt_1",
      },
      {
        "x-farm-integration-client": "1",
      },
    );
    expect(reported.status).toBe(200);
    expect(reported.json.stripeEventName).toBe("ai_tokens");

    const upcomingInvoice = await callRoute("/billing/upcoming-invoice", "GET");
    expect(upcomingInvoice.status).toBe(200);
    expect(upcomingInvoice.json.monthlyMeteringActive).toBe(true);
    expect(upcomingInvoice.json.productId).toBe("proMonthly");
    expect(upcomingInvoice.json.totals).toEqual({
      recurring: 4200,
      prorations: 0,
      metered: 125,
      other: 0,
      total: 4325,
    });
    expect(upcomingInvoice.json.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          description: "Pro Token Overage",
          kind: "metered",
          quantity: 250000,
          amount: 125,
          meterKey: "tokensMonthly",
        }),
      ]),
    );
  });

  it("updates bundled seat subscriptions through the Stripe-backed change route", async () => {
    const owner: StripeBillingOwner = {
      kind: "organization",
      id: "org_change",
      email: "owner@example.com",
    };
    let storedSnapshot: StripeBillingSnapshot = {
      owner,
      planId: "pro",
      productId: "proMonthly",
      status: "active",
      stripeCustomerId: "cus_change",
      stripeSubscriptionId: "sub_change",
      currentPeriodEnd: new Date("2026-04-30T00:00:00.000Z"),
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      trialUsedAt: null,
      seatQuantity: 5,
      seatAllowanceOverride: null,
      metadata: {},
    };
    let receivedLineItems: Array<{ productId: string; priceId?: string; quantity: number }> | null =
      null;

    const integration = stripe({
      instance: {
        async createCheckoutSession() {
          throw new Error("not needed");
        },
        async createPortalSession() {
          throw new Error("not needed");
        },
        async updateSubscription(input) {
          receivedLineItems = input.lineItems.map((lineItem) => ({
            productId: lineItem.product.id,
            priceId: lineItem.product.priceId,
            quantity: lineItem.quantity,
          }));

          return {
            customerId: "cus_change",
            subscriptionId: "sub_change",
            subscriptionStatus: "active",
            currentPeriodEnd: new Date("2026-04-30T00:00:00.000Z").toISOString(),
            trialEndsAt: null,
            cancelAtPeriodEnd: false,
            lineItems: [
              {
                description: "Pro Monthly",
                quantity: 1,
                amountSubtotal: null,
                amountTotal: null,
                currency: "usd",
                priceId: "price_pro_base",
                productId: "proMonthly",
              },
              {
                description: "Pro Extra Seat",
                quantity: 3,
                amountSubtotal: null,
                amountTotal: null,
                currency: "usd",
                priceId: "price_pro_extra",
                productId: null,
              },
            ],
          };
        },
        async retrieveCheckoutSession() {
          throw new Error("not needed");
        },
        async constructWebhookEvent() {
          throw new Error("not needed");
        },
      },
      billing: {
        async resolveOwner() {
          return owner;
        },
        plans: {
          free: {
            public: true,
            limits: {
              seats: 1,
            },
          },
          pro: {
            public: true,
            limits: {
              seats: 5,
            },
          },
        },
        products: {
          proMonthly: {
            public: true,
            kind: "subscription",
            planId: "pro",
            name: "Pro Monthly",
            currency: "usd",
            unitAmount: 6000,
            interval: "month",
            quantity: 5,
            seatBilling: "included_plus_add_on",
            seatPriceId: "price_pro_extra",
          },
        },
        seats: {
          mode: "subscription_quantity",
        },
        usage: {
          async resolve(_owner, key) {
            return key === "seats" ? 5 : null;
          },
        },
        hooks: {
          async getBillingAccount() {
            return storedSnapshot;
          },
          async saveBillingSnapshot(snapshot) {
            storedSnapshot = snapshot;
          },
        },
      },
    });

    const route = integration.routes.find(
      (entry) => entry.path === "/billing/upgrade" && String(entry.method).toUpperCase() === "POST",
    );

    if (!route) {
      throw new Error("Change route not found.");
    }

    const request = new Request("http://example.com/billing/upgrade", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-farm-integration-client": "1",
      },
      body: JSON.stringify({
        quantity: 8,
      }),
    });

    const response = await route.handler(
      request,
      createContext(request, "POST", "/billing/upgrade", integration.instance),
    );
    const payload = JSON.parse(await response.text()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(receivedLineItems).toEqual([
      {
        productId: "proMonthly",
        priceId: undefined,
        quantity: 1,
      },
      {
        productId: "proMonthly:seat-addon",
        priceId: "price_pro_extra",
        quantity: 3,
      },
    ]);
    expect(payload.seatQuantity).toBe(8);
    expect(storedSnapshot.seatQuantity).toBe(8);
  });

  it("never lets the upgrade request body choose Stripe proration", async () => {
    const owner: StripeBillingOwner = { kind: "user", id: "user_seats" };
    const snapshot: StripeBillingSnapshot = {
      owner,
      planId: "pro",
      productId: "pro",
      status: "active",
      stripeCustomerId: "cus_seats",
      stripeSubscriptionId: "sub_seats",
      currentPeriodEnd: new Date("2026-04-30T00:00:00.000Z"),
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      trialUsedAt: null,
      seatQuantity: 1,
      seatAllowanceOverride: null,
      metadata: {},
    };

    async function upgrade(
      seats: { mode: "subscription_quantity"; prorationBehavior?: "always_invoice" },
      body: Record<string, unknown>,
    ) {
      const received: unknown[] = [];
      const integration = stripe({
        instance: {
          async createCheckoutSession() {
            throw new Error("not needed");
          },
          async createPortalSession() {
            throw new Error("not needed");
          },
          async updateSubscription(input) {
            received.push(input.prorationBehavior);
            return {
              customerId: "cus_seats",
              subscriptionId: "sub_seats",
              subscriptionStatus: "active",
              currentPeriodEnd: "2026-04-30T00:00:00.000Z",
              trialEndsAt: null,
              cancelAtPeriodEnd: false,
              lineItems: [
                {
                  description: "Pro",
                  quantity: Number(body.quantity),
                  amountSubtotal: null,
                  amountTotal: null,
                  currency: "usd",
                  priceId: "price_pro",
                  productId: "pro",
                },
              ],
            };
          },
          async retrieveCheckoutSession() {
            throw new Error("not needed");
          },
          async constructWebhookEvent() {
            throw new Error("not needed");
          },
        },
        billing: {
          resolveOwner: () => owner,
          seats,
          plans: { free: {}, pro: { limits: { seats: 1 } } },
          products: { pro: { kind: "subscription", planId: "pro", priceId: "price_pro" } },
          hooks: {
            getBillingAccount: async () => snapshot,
            async saveBillingSnapshot() {},
          },
        },
      });
      const route = integration.routes.find(
        (entry) =>
          entry.path === "/billing/upgrade" && String(entry.method).toUpperCase() === "POST",
      );
      if (!route) throw new Error("Change route not found.");
      const request = new Request("http://example.com/billing/upgrade", {
        method: "POST",
        headers: { "content-type": "application/json", "x-farm-integration-client": "1" },
        body: JSON.stringify(body),
      });
      const response = await route.handler(
        request,
        createContext(request, "POST", "/billing/upgrade", integration.instance),
      );
      expect(response.status).toBe(200);
      return received;
    }

    // Raising seats without proration, then lowering them before renewal, skipped the charge.
    await expect(
      upgrade({ mode: "subscription_quantity" }, { quantity: 100, prorationBehavior: "none" }),
    ).resolves.toEqual(["create_prorations"]);
    await expect(
      upgrade(
        { mode: "subscription_quantity", prorationBehavior: "always_invoice" },
        { quantity: 100, prorationBehavior: "none" },
      ),
    ).resolves.toEqual(["always_invoice"]);
  });

  it("persists a checkout session once and does not replay billing hooks", async () => {
    const owner: StripeBillingOwner = {
      kind: "organization",
      id: "org_session_lookup",
      email: "owner@example.com",
    };
    let retrievedSessionId: string | null = null;
    let storedSnapshot: StripeBillingSnapshot | null = null;
    let saveCount = 0;
    let billingSyncCount = 0;
    let paymentSucceededCount = 0;
    const claimedSessions = new Set<string>();
    const hookCalls: Array<{ status: string; sessionId: string }> = [];

    const integration = stripe({
      instance: {
        async createCheckoutSession() {
          throw new Error("not needed");
        },
        async createPortalSession() {
          throw new Error("not needed");
        },
        async retrieveCheckoutSession(sessionId) {
          retrievedSessionId = sessionId;

          return {
            id: sessionId,
            status: "complete",
            paymentStatus: "paid",
            mode: "subscription",
            customerId: "cus_session_lookup",
            customerEmail: "owner@example.com",
            subscriptionId: "sub_session_lookup",
            subscriptionStatus: "active",
            currentPeriodEnd: new Date("2026-04-30T00:00:00.000Z").toISOString(),
            trialEndsAt: null,
            cancelAtPeriodEnd: false,
            amountSubtotal: 6000,
            amountTotal: 6000,
            currency: "usd",
            metadata: {
              ownerId: owner.id,
              ownerKind: owner.kind,
              planId: "pro",
              productId: "proMonthly",
            },
            lineItems: [
              {
                description: "Pro Monthly",
                quantity: 1,
                amountSubtotal: 6000,
                amountTotal: 6000,
                currency: "usd",
                priceId: "price_pro_base",
                productId: "proMonthly",
              },
            ],
          };
        },
        async constructWebhookEvent(input) {
          return JSON.parse(input.payload) as {
            id: string;
            type: string;
            data: Record<string, unknown>;
          };
        },
      },
      webhooks: {
        path: "/billing/webhook",
        secret: "whsec_session_lookup",
      },
      billing: {
        async resolveOwner() {
          return owner;
        },
        plans: {
          free: {
            public: true,
            limits: {
              seats: 1,
            },
          },
          pro: {
            public: true,
            limits: {
              seats: 5,
            },
          },
        },
        products: {
          proMonthly: {
            public: true,
            kind: "subscription",
            planId: "pro",
            name: "Pro Monthly",
            currency: "usd",
            unitAmount: 6000,
            interval: "month",
            quantity: 5,
            seatBilling: "included_plus_add_on",
          },
        },
        seats: {
          mode: "subscription_quantity",
        },
        hooks: {
          async claimCheckoutSession(claim) {
            if (claimedSessions.has(claim.sessionId)) {
              return false;
            }
            claimedSessions.add(claim.sessionId);
            return true;
          },
          async getBillingAccountByStripeCustomerId(customerId) {
            return storedSnapshot?.stripeCustomerId === customerId ? storedSnapshot : null;
          },
          async saveBillingSnapshot(snapshot) {
            saveCount += 1;
            storedSnapshot = snapshot;
          },
          async onBillingSync() {
            billingSyncCount += 1;
          },
          async onPaymentSucceeded() {
            paymentSucceededCount += 1;
          },
          async onCheckoutCompleted(snapshot) {
            hookCalls.push({
              status: snapshot.status,
              sessionId: snapshot.sessionId,
            });
          },
        },
      },
    });

    const route = integration.routes.find(
      (entry) => entry.path === "/billing/session" && String(entry.method).toUpperCase() === "GET",
    );

    if (!route) {
      throw new Error("Session route not found.");
    }

    const webhookRoute = integration.routes.find(
      (entry) => entry.path === "/billing/webhook" && String(entry.method).toUpperCase() === "POST",
    );

    if (!webhookRoute) {
      throw new Error("Webhook route not found.");
    }

    const callSessionRoute = async () => {
      const request = new Request(
        "http://example.com/billing/session?sessionId=cs_session_lookup",
        {
          method: "GET",
        },
      );
      const response = await route.handler(
        request,
        createContext(request, "GET", "/billing/session", integration.instance),
      );
      return {
        response,
        payload: JSON.parse(await response.text()) as Record<string, unknown>,
      };
    };

    const [{ response, payload }, replay] = await Promise.all([
      callSessionRoute(),
      callSessionRoute(),
    ]);
    const sequentialReplay = await callSessionRoute();

    expect(response.status).toBe(200);
    expect(replay.response.status).toBe(200);
    expect(sequentialReplay.response.status).toBe(200);
    expect(retrievedSessionId).toBe("cs_session_lookup");
    expect(payload.id).toBe("cs_session_lookup");
    expect(payload.subscriptionStatus).toBe("active");
    expect(storedSnapshot?.planId).toBe("pro");
    expect(storedSnapshot?.productId).toBe("proMonthly");
    expect(storedSnapshot?.status).toBe("active");
    expect(storedSnapshot?.seatQuantity).toBe(5);
    expect(saveCount).toBe(1);
    expect(billingSyncCount).toBe(1);
    expect(paymentSucceededCount).toBe(1);
    expect(hookCalls).toEqual([
      {
        status: "active",
        sessionId: "cs_session_lookup",
      },
    ]);

    const webhookRequest = new Request("http://example.com/billing/webhook", {
      method: "POST",
      headers: { "stripe-signature": "test" },
      body: JSON.stringify({
        id: "evt_session_lookup",
        type: "checkout.session.completed",
        data: { id: "cs_session_lookup" },
      }),
    });
    const webhookReplay = await webhookRoute.handler(
      webhookRequest,
      createContext(webhookRequest, "POST", "/billing/webhook", integration.instance),
    );

    expect(webhookReplay.status).toBe(200);
    expect(saveCount).toBe(1);
    expect(billingSyncCount).toBe(1);
    expect(paymentSucceededCount).toBe(1);
    expect(hookCalls).toHaveLength(1);

    const distinctCheckout = await (async () => {
      const request = new Request(
        "http://example.com/billing/session?sessionId=cs_session_lookup_2",
        { method: "GET" },
      );
      return route.handler(
        request,
        createContext(request, "GET", "/billing/session", integration.instance),
      );
    })();

    expect(distinctCheckout.status).toBe(200);
    expect(saveCount).toBe(2);
    expect(billingSyncCount).toBe(2);
    expect(paymentSucceededCount).toBe(2);
    expect(hookCalls.at(-1)).toEqual({
      status: "active",
      sessionId: "cs_session_lookup_2",
    });
  });

  it("moves the plan with the subscription's price on customer.subscription.updated", async () => {
    const owner: StripeBillingOwner = { kind: "user", id: "user_switch" };
    let storedSnapshot: StripeBillingSnapshot = {
      owner,
      planId: "pro",
      productId: "pro",
      status: "active",
      stripeCustomerId: "cus_switch",
      stripeSubscriptionId: "sub_switch",
      currentPeriodEnd: new Date("2026-04-30T00:00:00.000Z"),
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      trialUsedAt: null,
      seatQuantity: 1,
      seatAllowanceOverride: null,
      metadata: {},
    };
    const integration = stripe({
      instance: {
        async createCheckoutSession() {
          throw new Error("not needed");
        },
        async createPortalSession() {
          throw new Error("not needed");
        },
        async retrieveCheckoutSession() {
          throw new Error("not needed");
        },
        async constructWebhookEvent(input: { payload: string }) {
          return JSON.parse(input.payload) as {
            id: string;
            type: string;
            data: Record<string, unknown>;
          };
        },
      },
      billing: {
        resolveOwner: () => owner,
        plans: {
          free: { features: { pro: false } },
          basic: { features: { pro: false } },
          pro: { features: { pro: true, sso: true } },
          team: { features: { pro: true } },
        },
        products: {
          basic: { kind: "subscription", planId: "basic", priceId: "price_basic" },
          pro: {
            kind: "subscription",
            planId: "pro",
            priceId: "price_pro",
            seatPriceId: "price_pro_seat",
            meterPriceIds: { api: "price_pro_meter" },
          },
          team: { kind: "subscription", planId: "team", lookupKey: "team_monthly" },
        },
        meters: { api: { aggregation: "sum", ingestion: "raw", eventName: "api_calls" } },
        hooks: {
          getBillingAccount: async () => storedSnapshot,
          getBillingAccountByStripeCustomerId: async () => storedSnapshot,
          async saveBillingSnapshot(snapshot) {
            storedSnapshot = snapshot;
          },
        },
      },
    });
    const findRoute = (path: string, method: string) => {
      const route = integration.routes.find(
        (entry) => entry.path === path && String(entry.method).toUpperCase() === method,
      );
      if (!route) throw new Error(`Route not found: ${method} ${path}`);
      return route;
    };

    async function switchTo(prices: Array<{ id: string; lookup_key?: string }>) {
      const request = new Request("http://example.com/billing/webhook", {
        method: "POST",
        headers: { "stripe-signature": "test" },
        body: JSON.stringify({
          id: "evt_switch",
          type: "customer.subscription.updated",
          data: {
            id: "sub_switch",
            customer: "cus_switch",
            status: "active",
            items: { data: prices.map((price) => ({ quantity: 1, price })) },
          },
        }),
      });
      const response = await findRoute("/billing/webhook", "POST").handler(
        request,
        createContext(request, "POST", "/billing/webhook", integration.instance),
      );
      expect(response.status).toBe(200);

      const featuresRequest = new Request("http://example.com/billing/features");
      const features = await findRoute("/billing/features", "GET").handler(
        featuresRequest,
        createContext(featuresRequest, "GET", "/billing/features", integration.instance),
      );
      return JSON.parse(await features.text()) as Record<string, unknown>;
    }

    // Paying for basic must not keep pro's features.
    await expect(switchTo([{ id: "price_basic" }])).resolves.toMatchObject({
      planId: "basic",
      features: { pro: false },
    });
    expect(storedSnapshot.productId).toBe("basic");

    await expect(
      switchTo([{ id: "price_new", lookup_key: "team_monthly" }]),
    ).resolves.toMatchObject({ planId: "team" });

    // Seat add-on and meter prices are never the base plan.
    await expect(
      switchTo([{ id: "price_pro" }, { id: "price_pro_seat" }, { id: "price_pro_meter" }]),
    ).resolves.toMatchObject({ planId: "pro", features: { pro: true, sso: true } });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(
        switchTo([{ id: "price_pro_seat" }, { id: "price_unknown" }]),
      ).resolves.toMatchObject({ planId: "free", features: { pro: false } });
      expect(storedSnapshot.productId).toBeNull();
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps the trial when the subscription's first invoice is paid", async () => {
    const owner: StripeBillingOwner = { kind: "user", id: "user_trial" };
    let storedSnapshot: StripeBillingSnapshot = {
      owner,
      planId: "pro",
      productId: "pro",
      status: "trialing",
      stripeCustomerId: "cus_trial",
      stripeSubscriptionId: "sub_trial",
      currentPeriodEnd: new Date("2026-04-07T00:00:00.000Z"),
      cancelAtPeriodEnd: false,
      trialEndsAt: new Date("2026-04-07T00:00:00.000Z"),
      trialUsedAt: new Date("2026-03-31T00:00:00.000Z"),
      seatQuantity: null,
      seatAllowanceOverride: null,
      metadata: {},
    };
    const trialEnded: string[] = [];
    const integration = stripe({
      instance: {
        async createCheckoutSession() {
          throw new Error("not needed");
        },
        async createPortalSession() {
          throw new Error("not needed");
        },
        async retrieveCheckoutSession() {
          throw new Error("not needed");
        },
        async constructWebhookEvent(input: { payload: string }) {
          return JSON.parse(input.payload) as {
            id: string;
            type: string;
            data: Record<string, unknown>;
          };
        },
      },
      billing: {
        resolveOwner: () => owner,
        plans: { free: {}, pro: { trial: { days: 7 } } },
        products: { pro: { kind: "subscription", planId: "pro", priceId: "price_pro" } },
        hooks: {
          getBillingAccount: async () => storedSnapshot,
          getBillingAccountByStripeCustomerId: async () => storedSnapshot,
          async saveBillingSnapshot(snapshot) {
            storedSnapshot = snapshot;
          },
          onTrialEnded(snapshot) {
            trialEnded.push(snapshot.status);
          },
        },
      },
    });
    const webhookRoute = integration.routes.find((entry) => entry.path === "/billing/webhook")!;
    async function invoicePaid(invoice: Record<string, unknown>) {
      const request = new Request("http://example.com/billing/webhook", {
        method: "POST",
        headers: { "stripe-signature": "test" },
        body: JSON.stringify({
          id: `evt_${String(invoice.id)}`,
          type: "invoice.paid",
          data: { object: "invoice", customer: "cus_trial", status: "paid", ...invoice },
        }),
      });
      const response = await webhookRoute.handler(
        request,
        createContext(request, "POST", "/billing/webhook", integration.instance),
      );
      expect(response.status).toBe(200);
    }

    // Stripe creates and pays a trialing subscription's first invoice at signup: $0 for a free
    // trial, or just a setup fee charged with it.
    await invoicePaid({
      id: "in_trial_start",
      billing_reason: "subscription_create",
      amount_paid: 0,
      parent: { subscription_details: { subscription: "sub_trial" } },
    });
    await invoicePaid({
      id: "in_setup_fee",
      billing_reason: "subscription_create",
      amount_paid: 500,
      subscription: "sub_trial",
    });
    expect(storedSnapshot.status).toBe("trialing");
    expect(trialEnded).toEqual([]);

    // The invoice for the first paid period ends it.
    await invoicePaid({
      id: "in_first_period",
      billing_reason: "subscription_cycle",
      amount_paid: 1200,
      subscription: "sub_trial",
    });
    expect(storedSnapshot.status).toBe("active");
    expect(trialEnded).toEqual(["active"]);
  });
});
