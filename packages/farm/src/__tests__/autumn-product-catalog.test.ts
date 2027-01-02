// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { FarmIntegrationHandlerContext } from "../integrations";
import { autumn, type AutumnIntegrationInstance } from "../../../farm-autumn/src/index";

function createPlan(id: string, name: string, amount: number, version = 1) {
  return {
    id,
    name,
    version,
    description: `${name} plan`,
    group: null,
    addOn: false,
    autoEnable: false,
    price: { amount, interval: "month", intervalCount: 1 },
    items: [
      {
        featureId: "api",
        included: 1_000,
        unlimited: false,
        reset: null,
        price: {
          amount: 0.01,
          interval: "month",
          billingUnits: 1,
          billingMethod: "usage_based",
          maxPurchase: null,
        },
      },
    ],
    createdAt: 0,
    env: "sandbox",
    archived: false,
    baseVariantId: null,
  };
}

async function readCatalog(list: () => Promise<{ list: unknown[] }>) {
  const plans = { list: vi.fn(list), get: vi.fn() };
  const integration = autumn({
    instance: { plans } as unknown as AutumnIntegrationInstance,
    billing: {
      resolveOwner: () => null,
      products: {
        starter: { kind: "subscription", planId: "starter", autumn: { planId: "starter_plan" } },
        pro: { kind: "subscription", planId: "pro", autumn: { planId: "pro_plan" } },
      },
      meters: { api: { aggregation: "sum", featureId: "api", unit: "request" } },
    },
  });
  const route = integration.routes.find(({ path }) => path === "/billing/products")!;
  const request = new Request("https://app.example.com/billing/products");
  const response = await route.handler(request, {} as FarmIntegrationHandlerContext);
  expect(response.status).toBe(200);
  return { catalog: await response.json(), plans };
}

describe("Autumn's product catalog", () => {
  it("reads every plan with one request", async () => {
    const { catalog, plans } = await readCatalog(async () => ({
      list: [createPlan("starter_plan", "Starter", 10), createPlan("pro_plan", "Pro", 29)],
    }));

    expect(catalog).toMatchObject([
      { id: "starter", name: "Starter", unitAmount: 1_000, interval: "month" },
      {
        id: "pro",
        name: "Pro",
        description: "Pro plan",
        unitAmount: 2_900,
        meterPrices: [{ key: "api", unitAmountDecimal: "0.010000", includedUnits: 1_000 }],
      },
    ]);
    expect(plans.list).toHaveBeenCalledTimes(1);
    expect(plans.get).not.toHaveBeenCalled();
  });

  it("takes the newest version of a plan that is listed more than once", async () => {
    const { catalog } = await readCatalog(async () => ({
      list: [createPlan("pro_plan", "Pro", 39, 2), createPlan("pro_plan", "Pro", 29, 1)],
    }));

    expect(catalog[1]).toMatchObject({ id: "pro", unitAmount: 3_900 });
  });

  it("shows the configured products while Autumn cannot be reached", async () => {
    const { catalog } = await readCatalog(async () => {
      throw new Error("Autumn is down");
    });

    expect(catalog).toMatchObject([
      { id: "starter", unitAmount: null },
      { id: "pro", unitAmount: null },
    ]);
  });
});
