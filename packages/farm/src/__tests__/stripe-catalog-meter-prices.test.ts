// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { FarmIntegrationHandlerContext } from "../integrations";
import { stripe, type StripeIntegrationInstance } from "../../../farm-stripe/src/index";

const METER_PRICE = {
  object: "price",
  currency: "usd",
  billing_scheme: "per_unit",
  tiers_mode: null,
  unit_amount: null,
  unit_amount_decimal: null,
  nickname: null,
  metadata: {},
};

/** As Stripe does, `flat_amount` is set only for a whole number of cents. */
const tier = (up_to: number | null, unit_amount_decimal: string, flat = "0") => ({
  up_to,
  unit_amount_decimal,
  unit_amount: null,
  flat_amount: flat !== "0" && Number.isInteger(Number(flat)) ? Number(flat) : null,
  flat_amount_decimal: flat === "0" ? null : flat,
});

/** Stripe's own rule: `tiers` comes only with `expand: ["tiers"]`. */
function createStripe(meterPrice: Record<string, unknown>) {
  const price = { ...METER_PRICE, ...meterPrice };
  return {
    checkout: {},
    billingPortal: {},
    webhooks: {},
    products: { retrieve: vi.fn(async (id: string) => ({ id, name: "Pro", metadata: {} })) },
    prices: {
      retrieve: vi.fn(async (id: string, options?: { expand?: string[] }) => {
        if (id === "price_base") {
          return { ...METER_PRICE, id, product: "prod_pro", unit_amount: 2900, type: "recurring" };
        }
        const { tiers, ...rest } = price as { tiers?: unknown };
        return { id, ...rest, ...(options?.expand?.includes("tiers") ? { tiers } : {}) };
      }),
    },
  };
}

async function readSummary(meterPrice: Record<string, unknown>) {
  const integration = stripe({
    instance: createStripe(meterPrice) as unknown as StripeIntegrationInstance,
    appBaseUrl: "https://app.example.com",
    billing: {
      resolveOwner: () => null,
      plans: { pro: {} },
      products: {
        pro: {
          kind: "subscription",
          planId: "pro",
          stripe: { priceId: "price_base", meterPriceIds: { api: "price_api" } },
        },
      },
      meters: { api: { aggregation: "sum", eventName: "api_request", unit: "request" } },
    },
  });
  const route = integration.routes.find(({ path }) => path === "/billing/products")!;
  const request = new Request("https://app.example.com/billing/products");
  const response = await route.handler(request, {} as FarmIntegrationHandlerContext);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body[0].meterPrices[0].summary;
}

describe("metered prices in Stripe's product catalog", () => {
  it("names the included units and the price after them", async () => {
    expect(
      await readSummary({
        billing_scheme: "tiered",
        tiers_mode: "graduated",
        tiers: [tier(10_000, "0"), tier(null, "0.2")],
      }),
    ).toBe("Includes first 10,000 request, then $0.002 per request.");
  });

  it.each([
    ["the first units cost something", "graduated", [tier(1_000, "1"), tier(null, "0.5")]],
    ["the first units have a flat fee", "graduated", [tier(1_000, "0", "500"), tier(null, "1")]],
    ["the later units have a flat fee", "graduated", [tier(1_000, "0"), tier(null, "1", "500")]],
    ["the flat fee has a fraction", "graduated", [tier(1_000, "0"), tier(null, "1", "0.5")]],
    ["there are more tiers", "graduated", [tier(10, "0"), tier(100, "5"), tier(null, "3")]],
    ["the last tier sets the price of all units", "volume", [tier(1_000, "0"), tier(null, "1")]],
  ])("says nothing about included units when %s", async (_case, tiers_mode, tiers) => {
    expect(await readSummary({ billing_scheme: "tiered", tiers_mode, tiers })).toBeNull();
  });

  it.each([
    ["usd", "12.5", "$0.125 per request."],
    ["jpy", "500", "¥500 per request."],
    ["kwd", "1500", "KWD 1.500 per request."],
    ["isk", "50000", "ISK 500 per request."],
  ])("writes an amount in %s", async (currency, unit_amount_decimal, summary) => {
    expect((await readSummary({ currency, unit_amount_decimal })).replace(/\s/g, " ")).toBe(
      summary,
    );
  });
});
