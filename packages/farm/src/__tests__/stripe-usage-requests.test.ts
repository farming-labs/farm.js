// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { FarmIntegrationHandlerContext } from "../integrations";
import { stripe, type StripeIntegrationInstance } from "../../../farm-stripe/src/index";

const PERIOD = {
  current_period_start: Date.UTC(2027, 0, 1) / 1000,
  current_period_end: Date.UTC(2027, 1, 1) / 1000,
};
const BASE_ITEM = {
  id: "si_pro",
  quantity: 1,
  price: { id: "price_pro", product: "prod_pro" },
  ...PERIOD,
};
const METER_PRICE = {
  id: "price_api",
  product: "prod_pro",
  recurring: { interval: "month", meter: "mtr_api" },
};
const METER_ITEM = { id: "si_api", price: METER_PRICE, ...PERIOD };

let customers = 0;

function createApp(items: unknown[] = [BASE_ITEM, METER_ITEM]) {
  const customer = `cus_${++customers}`;
  const requests: string[] = [];
  const answer = async <T>(request: string, value: T): Promise<T> => {
    requests.push(request);
    return value;
  };
  const subscription = () => ({
    id: "sub_1",
    customer: customer,
    status: "active",
    items: { data: [...items] },
  });
  const sdk = {
    checkout: {},
    billingPortal: {},
    webhooks: {},
    subscriptions: {
      retrieve: () => answer("subscription", subscription()),
      update: () => {
        items.push(METER_ITEM);
        return answer("update subscription", subscription());
      },
    },
    prices: { retrieve: (id: string) => answer(`price ${id}`, { ...METER_PRICE, id }) },
    billing: {
      meters: {
        listEventSummaries: (meter: string) =>
          answer(`usage of ${meter}`, { data: [{ aggregated_value: 40 }] }),
      },
      meterEvents: {
        create: (event: object) => answer("report usage", { ...event }),
      },
    },
  } as unknown as StripeIntegrationInstance;

  const integration = stripe({
    instance: sdk,
    appBaseUrl: "https://app.example.com",
    billing: {
      resolveOwner: () => ({ kind: "user", id: customer }),
      plans: { pro: { limits: { api: 100 } } },
      products: {
        pro: {
          kind: "subscription",
          planId: "pro",
          stripe: { priceId: "price_pro", meterPriceIds: { api: "price_api" } },
        },
      },
      meters: { api: { aggregation: "sum", eventName: "api_request" } },
      hooks: {
        getBillingAccount: () => ({
          owner: { kind: "user", id: customer },
          planId: "pro",
          productId: "pro",
          status: "active",
          stripeCustomerId: customer,
          stripeSubscriptionId: "sub_1",
          currentPeriodEnd: null,
        }),
        saveBillingSnapshot: () => {},
      },
    },
  } as unknown as Parameters<typeof stripe>[0]);

  return {
    requests,
    async post(path: string, body: object) {
      const route = integration.routes.find((candidate) => candidate.path === path)!;
      const request = new Request(`https://app.example.com${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-farm-integration-client": "1" },
        body: JSON.stringify(body),
      });
      const response = await route.handler(request, {
        request,
        url: new URL(request.url),
        params: {},
        config: {},
        integration: { instance: integration.instance },
      } as unknown as FarmIntegrationHandlerContext);
      return { status: response.status, body: await response.json() };
    },
  };
}

const report = { key: "api", quantity: 2, idempotencyKey: "job-1" };

describe("requests to Stripe for metered usage", () => {
  it("reads the subscription once, with the meter of its price, to report usage", async () => {
    const app = createApp();

    expect(await app.post("/billing/report-usage", report)).toMatchObject({
      status: 200,
      body: { currentPeriodUsed: 40, projectedCurrentPeriodUsed: 42 },
    });
    expect(app.requests).toEqual(["subscription", "usage of mtr_api", "report usage"]);
  });

  it("reads the subscription once to show usage", async () => {
    const app = createApp();

    expect(await app.post("/billing/meter-usage", { key: "api" })).toMatchObject({
      status: 200,
      body: { currentPeriodUsed: 40 },
    });
    expect(app.requests).toEqual(["subscription", "usage of mtr_api"]);
  });

  it("reads the subscription again after it attached the metered price", async () => {
    const app = createApp([BASE_ITEM]);

    expect(await app.post("/billing/report-usage", report)).toMatchObject({ status: 200 });
    expect(app.requests).toContain("update subscription");
    const change = app.requests.indexOf("update subscription");
    expect(app.requests.slice(change + 1)).toEqual([
      "subscription",
      "usage of mtr_api",
      "report usage",
    ]);
  });
});
