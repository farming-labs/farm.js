// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { FarmIntegrationHandlerContext } from "../integrations";
import { stripe } from "../../../farm-integrations/src/stripe/index";
import type {
  StripeBillingOwner,
  StripeBillingSnapshot,
} from "../../../farm-integrations/src/stripe/storage";

function createContext(request: Request, path: string, instance: unknown) {
  const req = {
    get: () => undefined,
    set() {},
    has: () => false,
    delete: () => false,
    clear() {},
    snapshot: () => new Map<string, unknown>(),
  };
  return {
    request,
    requestId: "req_test",
    url: new URL(request.url),
    pathname: new URL(request.url).pathname,
    method: request.method,
    params: {},
    input: {},
    data: {},
    integration: { category: "payment", slot: "payment", type: "stripe", instance },
    route: { kind: "route", path, methods: [request.method] },
    req,
    requestContext: req,
    config: {} as FarmIntegrationHandlerContext["config"],
    isDev: true,
    isProd: false,
  } as FarmIntegrationHandlerContext;
}

const owner: StripeBillingOwner = { kind: "user", id: "user_credits" };

function createBilling(
  initial: StripeBillingSnapshot | null,
  session: Record<string, unknown> = {},
) {
  let snapshot = initial;
  const hooks = {
    onCheckoutCompleted: vi.fn(),
    onPaymentFailed: vi.fn(),
    onPaymentSucceeded: vi.fn(),
  };
  const integration = stripe({
    instance: {
      async createCheckoutSession() {
        throw new Error("not needed");
      },
      async createPortalSession() {
        throw new Error("not needed");
      },
      async retrieveCheckoutSession(id: string) {
        return {
          id,
          status: "complete",
          paymentStatus: "paid",
          mode: "payment" as const,
          customerId: "cus_credits",
          customerEmail: null,
          subscriptionId: null,
          subscriptionStatus: null,
          currentPeriodEnd: null,
          trialEndsAt: null,
          cancelAtPeriodEnd: false,
          amountSubtotal: 100,
          amountTotal: 100,
          currency: "usd",
          // Checkout stamps the plan the owner already had: credits sell no plan of their own.
          metadata: {
            productId: "credits",
            planId: snapshot?.planId ?? "free",
            ownerId: owner.id,
            ownerKind: owner.kind,
          },
          lineItems: [
            {
              description: "Credits",
              quantity: 1,
              amountSubtotal: 100,
              amountTotal: 100,
              currency: "usd",
              priceId: "price_credits",
              productId: "credits",
            },
          ],
          ...session,
        } as never;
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
      resolveOwner: () => null,
      plans: { free: { features: { pro: false } }, pro: { features: { pro: true } } },
      products: {
        pro: { kind: "subscription", planId: "pro", priceId: "price_pro" },
        credits: { kind: "one_time", priceId: "price_credits" },
      },
      hooks: {
        getBillingAccount: async () => snapshot,
        getBillingAccountByStripeCustomerId: async () => snapshot,
        async saveBillingSnapshot(next) {
          snapshot = next;
        },
        async claimCheckoutSession() {
          return true;
        },
        ...hooks,
      },
    },
  });
  const webhook = async (type: string, data: Record<string, unknown>) => {
    const route = integration.routes.find((entry) => entry.path === "/billing/webhook")!;
    const request = new Request("http://example.com/billing/webhook", {
      method: "POST",
      headers: { "stripe-signature": "test" },
      body: JSON.stringify({ id: `evt_${type}`, type, data }),
    });
    const response = await route.handler(
      request,
      createContext(request, "/billing/webhook", integration.instance),
    );
    expect(response.status).toBe(200);
  };
  return { snapshot: () => snapshot, hooks, webhook };
}

describe("stripe one-time purchases without a plan", () => {
  it("keep a past_due subscription past_due and attached", async () => {
    const billing = createBilling({
      owner,
      planId: "pro",
      productId: "pro",
      status: "active",
      stripeCustomerId: "cus_credits",
      stripeSubscriptionId: "sub_pro",
      currentPeriodEnd: new Date("2026-04-30T00:00:00.000Z"),
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      trialUsedAt: null,
      seatQuantity: null,
      seatAllowanceOverride: null,
      metadata: {},
    });
    await billing.webhook("invoice.payment_failed", {
      customer: "cus_credits",
      subscription: "sub_pro",
    });
    expect(billing.snapshot()?.status).toBe("past_due");
    billing.hooks.onPaymentFailed.mockClear();

    await billing.webhook("checkout.session.completed", { id: "cs_credits" });

    expect(billing.snapshot()).toMatchObject({
      planId: "pro",
      productId: "pro",
      status: "past_due",
      stripeSubscriptionId: "sub_pro",
      currentPeriodEnd: new Date("2026-04-30T00:00:00.000Z"),
    });
    expect(billing.hooks.onCheckoutCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "cs_credits",
        purchasedProductId: "credits",
        status: "past_due",
      }),
      expect.anything(),
    );
    expect(billing.hooks.onPaymentFailed).not.toHaveBeenCalled();
    expect(billing.hooks.onPaymentSucceeded).not.toHaveBeenCalled();
  });

  it("link a new customer without granting a plan or an active status", async () => {
    const billing = createBilling({
      owner,
      planId: "free",
      productId: null,
      status: "free",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      trialUsedAt: null,
      seatQuantity: null,
      seatAllowanceOverride: null,
      metadata: {},
    });
    await billing.webhook("checkout.session.completed", { id: "cs_credits" });
    expect(billing.snapshot()).toMatchObject({
      planId: "free",
      status: "free",
      productId: null,
      stripeCustomerId: "cus_credits",
    });
  });
});

describe("stripe checkouts that sell no plan", () => {
  const pastDuePro: StripeBillingSnapshot = {
    owner,
    planId: "pro",
    productId: "pro",
    status: "past_due",
    stripeCustomerId: "cus_credits",
    stripeSubscriptionId: "sub_pro",
    currentPeriodEnd: new Date("2026-04-30T00:00:00.000Z"),
    cancelAtPeriodEnd: false,
    trialEndsAt: null,
    trialUsedAt: null,
    seatQuantity: null,
    seatAllowanceOverride: null,
    metadata: {},
  };
  // Sessions the app or Stripe created without Farm.js checkout: no owner or product metadata,
  // bound to the owner through the customer.
  const madeOutsideCheckout = { metadata: {}, subscriptionId: null, subscriptionStatus: null };

  async function expectSubscriptionKept(billing: ReturnType<typeof createBilling>) {
    expect(billing.snapshot()).toMatchObject({
      planId: "pro",
      productId: "pro",
      status: "past_due",
      stripeSubscriptionId: "sub_pro",
    });
    // The subscription stays linked, so its end still ends the plan.
    await billing.webhook("customer.subscription.deleted", {
      customer: "cus_credits",
      id: "sub_pro",
      status: "canceled",
    });
    expect(billing.snapshot()).toMatchObject({ planId: "free", status: "canceled" });
  }

  it("keep the subscription when a known customer saves a card in setup mode", async () => {
    // The SDK adapter reports a setup-mode session with no mode and nothing paid.
    const billing = createBilling(pastDuePro, {
      ...madeOutsideCheckout,
      mode: null,
      paymentStatus: "no_payment_required",
      amountSubtotal: null,
      amountTotal: null,
      currency: null,
      lineItems: [],
    });
    await billing.webhook("checkout.session.completed", { id: "cs_setup" });
    await expectSubscriptionKept(billing);
  });

  it("keep the subscription when a known customer pays for a product missing from billing.products", async () => {
    const billing = createBilling(pastDuePro, {
      ...madeOutsideCheckout,
      lineItems: [{ description: "Add-on", quantity: 1, priceId: "price_addon", productId: null }],
    });
    await billing.webhook("checkout.session.completed", { id: "cs_addon" });
    expect(billing.hooks.onCheckoutCompleted).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "cs_addon", purchasedProductId: null }),
      expect.anything(),
    );
    await expectSubscriptionKept(billing);
  });
});
