// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { FarmIntegrationHandlerContext } from "../integrations";
import { stripe, type StripeIntegrationInstance } from "../../../farm-stripe/src/index";

const PRODUCT = { id: "prod_pro", object: "product", name: "Pro", metadata: { tier: "gold" } };

/** Like Stripe, sends a price's product only when the request expands it. */
function createStripe(product: unknown = PRODUCT, answers: Promise<unknown> = Promise.resolve()) {
  const requests: string[] = [];
  const answer = async <T>(request: string, value: T): Promise<T> => {
    requests.push(request);
    await answers;
    return value;
  };
  const price = (id: string, expandsProduct: boolean | undefined) => ({
    id,
    object: "price",
    currency: "usd",
    type: "recurring",
    recurring: { interval: "month", interval_count: 1 },
    billing_scheme: "per_unit",
    unit_amount: 2900,
    unit_amount_decimal: "2900",
    nickname: null,
    metadata: {},
    lookup_key: id === "price_pro" ? null : "pro_monthly",
    product: expandsProduct ? product : "prod_pro",
  });
  return {
    requests,
    sdk: {
      billingPortal: {},
      webhooks: {},
      checkout: {
        sessions: {
          create: (input: { line_items: { price: string }[] }) =>
            answer(`create session for ${input.line_items[0]!.price}`, {
              id: "cs_1",
              url: "https://checkout.stripe.test/cs_1",
            }),
        },
      },
      products: { retrieve: (id: string) => answer(`product ${id}`, product) },
      prices: {
        retrieve: (id: string, options?: { expand?: string[] }) =>
          answer(`price ${id}`, price(id, options?.expand?.includes("product"))),
        list: (options: { lookup_keys: string[]; expand?: string[] }) =>
          answer(`prices ${options.lookup_keys}`, {
            data: [price("price_listed", options.expand?.includes("data.product"))],
          }),
      },
    } as unknown as StripeIntegrationInstance,
  };
}

function createIntegration(
  instance: StripeIntegrationInstance,
  prices: Record<string, unknown> = { priceId: "price_pro" },
) {
  const integration = stripe({
    instance,
    appBaseUrl: "https://app.example.com",
    billing: {
      resolveOwner: () => ({ kind: "user", id: "user_1" }),
      hooks: {
        getBillingAccount: () => null,
        ensureCustomer: () => ({ customerId: "cus_1" }),
      },
      plans: { pro: {} },
      products: { pro: { kind: "subscription", planId: "pro", stripe: prices } },
      meters: { api: { aggregation: "sum", eventName: "api_request" } },
    },
  } as Parameters<typeof stripe>[0]);
  return async (path: string, init?: RequestInit) => {
    const route = integration.routes.find((candidate) => candidate.path === path)!;
    const request = new Request(`https://app.example.com${path}`, init);
    const response = await route.handler(request, {
      request,
      url: new URL(request.url),
      params: {},
      integration: { instance: integration.instance },
      config: {},
    } as unknown as FarmIntegrationHandlerContext);
    return { status: response.status, body: await response.json() };
  };
}

describe("requests to Stripe", () => {
  it.each([
    ["a price id", { priceId: "price_pro" }, "price price_pro", "price_pro"],
    ["a lookup key", { lookupKey: "pro_monthly" }, "prices pro_monthly", "price_listed"],
  ])("gets a price and its product at once, for %s", async (_case, prices, request, priceId) => {
    const { sdk, requests } = createStripe();

    const { body } = await createIntegration(sdk, prices)("/billing/products");

    expect(body).toMatchObject([
      { id: "pro", name: "Pro", priceId, productId: "prod_pro", metadata: { tier: "gold" } },
    ]);
    expect(requests).toEqual([request]);
  });

  it("asks for all prices of a product at the same time", async () => {
    let sendAnswers!: () => void;
    const { sdk, requests } = createStripe(
      PRODUCT,
      new Promise<void>((resolve) => (sendAnswers = resolve)),
    );
    const catalog = createIntegration(sdk, {
      priceId: "price_pro",
      seatPriceId: "price_seat",
      meterPriceIds: { api: "price_api" },
    })("/billing/products");

    await new Promise((resolve) => setImmediate(resolve));
    const askedBeforeTheFirstAnswer = [...requests];
    sendAnswers();

    expect((await catalog).body[0]).toMatchObject({
      priceId: "price_pro",
      seatUnitAmount: 2900,
      meterPrices: [{ key: "api", priceId: "price_api" }],
    });
    expect(askedBeforeTheFirstAnswer).toHaveLength(3);
    expect(requests).toHaveLength(3);
  });

  it("leaves out a product that was deleted in Stripe", async () => {
    const { sdk } = createStripe({ id: "prod_pro", object: "product", deleted: true });

    const { body } = await createIntegration(sdk)("/billing/products");

    expect(body).toMatchObject([{ id: "pro", name: "pro", productId: null }]);
  });

  it("does not ask for the product at checkout", async () => {
    const { sdk, requests } = createStripe();

    const { body, status } = await createIntegration(sdk)("/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "x-farm-integration-client": "1" },
      body: JSON.stringify({ productId: "pro" }),
    });

    expect({ status, body }).toMatchObject({
      status: 200,
      body: { redirectTo: "https://checkout.stripe.test/cs_1" },
    });
    expect(requests).toEqual(["price price_pro", "create session for price_pro"]);
  });
});
