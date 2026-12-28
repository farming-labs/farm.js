// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { FarmIntegrationHandlerContext } from "../integrations";
import { polar, type PolarIntegrationInstance } from "../../../farm-integrations/src/polar/index";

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

function createFakeSdk(state: unknown, product?: unknown) {
  return {
    customers: {
      getStateExternal: vi.fn(async () => state),
    },
    events: {
      ingest: vi.fn(async () => ({ inserted: 1 })),
    },
    products: {
      get: vi.fn(async () => product),
    },
  };
}

async function callRoute(
  integration: ReturnType<typeof polar>,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = { "content-type": "application/json" },
): Promise<Response> {
  const route = integration.routes.find(
    (candidate) => candidate.path === path && candidate.method === "POST",
  );
  expect(route).toBeTruthy();

  const request = new Request(`http://example.com${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return route!.handler(request, createContext(request, "POST", path, integration.instance));
}

describe("polar billing usage", () => {
  it("refuses a cross-site POST before reporting usage for the signed-in caller", async () => {
    const sdk = createFakeSdk({
      id: "cus_csrf",
      activeSubscriptions: [],
      activeMeters: [{ meterId: "mtr_api", consumedUnits: 0, creditedUnits: 0, balance: 0 }],
    });
    const integration = polar({
      instance: sdk as unknown as PolarIntegrationInstance,
      billing: {
        resolveOwner: () => ({ kind: "user", id: "csrf-user" }),
        meters: { api: { aggregation: "sum", eventName: "api.called", meterId: "mtr_api" } },
      },
    });

    // A text/plain form on another site, sent with the visitor's session cookie.
    const response = await callRoute(
      integration,
      "/billing/report-usage",
      { key: "api", quantity: 100000, idempotencyKey: "csrf-1" },
      {
        origin: "https://evil.example",
        "content-type": "text/plain",
        "sec-fetch-site": "cross-site",
      },
    );
    expect(response.status).toBe(403);
    expect(sdk.events.ingest).not.toHaveBeenCalled();
  });

  it("lets a gauge (last) meter report a decrease without tripping the hard cap", async () => {
    const sdk = createFakeSdk({
      id: "cus_gauge",
      activeSubscriptions: [],
      activeMeters: [{ meterId: "mtr_gauge", consumedUnits: 90, creditedUnits: 0, balance: 0 }],
    });
    const integration = polar({
      instance: sdk as unknown as PolarIntegrationInstance,
      billing: {
        resolveOwner: () => ({ kind: "user", id: "gauge-user" }),
        meters: {
          concurrency: {
            aggregation: "last",
            eventName: "concurrency.sampled",
            meterId: "mtr_gauge",
            guard: { hardLimit: 100 },
          },
        },
      },
    });

    const response = await callRoute(integration, "/billing/report-usage", {
      key: "concurrency",
      quantity: 50,
      idempotencyKey: "evt-gauge-1",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      key: "concurrency",
      currentPeriodUsed: 90,
      projectedCurrentPeriodUsed: 50,
      state: "ok",
    });
    expect(sdk.events.ingest).toHaveBeenCalledTimes(1);
  });

  it("keeps each customer's usage idempotency keys to that customer", async () => {
    const sdk = createFakeSdk({
      id: "cus_shared",
      activeSubscriptions: [],
      activeMeters: [{ meterId: "mtr_api", consumedUnits: 0, creditedUnits: 0, balance: 0 }],
    });
    let ownerId = "user-a";
    const integration = polar({
      instance: sdk as unknown as PolarIntegrationInstance,
      billing: {
        resolveOwner: () => ({ kind: "user", id: ownerId }),
        meters: { api: { aggregation: "sum", eventName: "api.called", meterId: "mtr_api" } },
      },
    });

    // Polar dedupes externalId organization-wide: user B choosing user A's
    // key must not make Polar drop A's event, or B's.
    for (const owner of ["user-a", "user-b"]) {
      ownerId = owner;
      const response = await callRoute(integration, "/billing/report-usage", {
        key: "api",
        quantity: 1,
        idempotencyKey: "evt-shared",
      });
      expect(response.status).toBe(200);
    }

    const events = sdk.events.ingest.mock.calls.map(
      (call) => (call as unknown as [{ events: Array<Record<string, string>> }])[0].events[0]!,
    );
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.externalId).toBe(`${event.externalCustomerId}:evt-shared`);
    }
    expect(events[0]!.externalId).not.toBe(events[1]!.externalId);
  });

  it("counts a retried usage report once against the hard cap", async () => {
    // Polar dedupes events by externalId, so its meter only ever counts one copy.
    const meter = { meterId: "mtr_retry", consumedUnits: 0, creditedUnits: 0, balance: 0 };
    const sdk = createFakeSdk({ id: "cus_retry", activeSubscriptions: [], activeMeters: [meter] });
    const onUsageReported = vi.fn();
    const integration = polar({
      instance: sdk as unknown as PolarIntegrationInstance,
      billing: {
        resolveOwner: () => ({ kind: "user", id: "retry-user" }),
        meters: {
          api: {
            aggregation: "sum",
            eventName: "api.called",
            meterId: "mtr_retry",
            guard: { hardLimit: 100 },
          },
        },
        hooks: { onUsageReported },
      },
    });

    const first = await callRoute(integration, "/billing/report-usage", {
      key: "api",
      quantity: 40,
      idempotencyKey: "job-1",
    });
    expect(first.status).toBe(200);
    const firstResult = await first.json();
    meter.consumedUnits = 40;

    // The caller retries job-1, say after a timeout, and gets the first answer back.
    const retry = await callRoute(integration, "/billing/report-usage", {
      key: "api",
      quantity: 40,
      idempotencyKey: "job-1",
    });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(firstResult);
    expect(sdk.events.ingest).toHaveBeenCalledTimes(1);
    expect(onUsageReported).toHaveBeenCalledTimes(1);

    // 40 used and 30 more stays under the cap of 100.
    const next = await callRoute(integration, "/billing/report-usage", {
      key: "api",
      quantity: 30,
      idempotencyKey: "job-2",
    });
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({
      currentPeriodUsed: 40,
      projectedCurrentPeriodUsed: 70,
      state: "ok",
    });
  });

  it("lets a usage projection lapse after two minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Polar's customer state never shows the reported event.
      const sdk = createFakeSdk({
        id: "cus_lapse",
        activeSubscriptions: [],
        activeMeters: [{ meterId: "mtr_lapse", consumedUnits: 0, creditedUnits: 0, balance: 0 }],
      });
      const integration = polar({
        instance: sdk as unknown as PolarIntegrationInstance,
        billing: {
          resolveOwner: () => ({ kind: "user", id: "lapse-user" }),
          meters: {
            api: {
              aggregation: "sum",
              eventName: "api.called",
              meterId: "mtr_lapse",
              guard: { hardLimit: 100 },
            },
          },
        },
      });
      const report = (quantity: number, idempotencyKey: string) =>
        callRoute(integration, "/billing/report-usage", { key: "api", quantity, idempotencyKey });

      expect(await (await report(60, "job-1")).json()).toMatchObject({
        projectedCurrentPeriodUsed: 60,
      });
      expect((await report(60, "job-2")).status).toBe(409);

      vi.advanceTimersByTime(2 * 60 * 1000);
      const later = await report(60, "job-3");
      expect(later.status).toBe(200);
      expect(await later.json()).toMatchObject({
        currentPeriodUsed: 0,
        projectedCurrentPeriodUsed: 60,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("still blocks sum meters whose projection exceeds the hard cap", async () => {
    const sdk = createFakeSdk({
      id: "cus_sum",
      activeSubscriptions: [],
      activeMeters: [{ meterId: "mtr_sum", consumedUnits: 90, creditedUnits: 0, balance: 0 }],
    });
    const integration = polar({
      instance: sdk as unknown as PolarIntegrationInstance,
      billing: {
        resolveOwner: () => ({ kind: "user", id: "sum-user" }),
        meters: {
          api_calls: {
            aggregation: "sum",
            eventName: "api.called",
            meterId: "mtr_sum",
            guard: { hardLimit: 100 },
          },
        },
      },
    });

    const response = await callRoute(integration, "/billing/report-usage", {
      key: "api_calls",
      quantity: 20,
      idempotencyKey: "evt-sum-1",
    });

    expect(response.status).toBe(409);
    expect(sdk.events.ingest).not.toHaveBeenCalled();
  });

  it("estimates catalog meter charges in cents without scaling by 100 again", async () => {
    const sdk = createFakeSdk(
      {
        id: "cus_charge",
        activeSubscriptions: [
          {
            id: "sub_1",
            productId: "prod_1",
            status: "active",
            createdAt: new Date("2026-08-01T00:00:00Z"),
            currentPeriodEnd: new Date("2026-09-01T00:00:00Z"),
            amount: 1500,
            currency: "usd",
            meters: [{ meterId: "mtr_calls", consumedUnits: 500, creditedUnits: 0 }],
          },
        ],
        activeMeters: [{ meterId: "mtr_calls", consumedUnits: 500, creditedUnits: 0, balance: 0 }],
      },
      {
        prices: [
          {
            amountType: "metered_unit",
            meterId: "mtr_calls",
            // Polar expresses the metered unit amount in cents.
            unitAmount: "2",
            capAmount: null,
            meter: { name: "API calls" },
          },
        ],
      },
    );
    const integration = polar({
      instance: sdk as unknown as PolarIntegrationInstance,
      billing: {
        resolveOwner: () => ({ kind: "user", id: "charge-user" }),
        products: {
          pro: { kind: "subscription", planId: "pro", productId: "prod_1" },
        },
        plans: { pro: {} },
        meters: {
          api_calls: { aggregation: "sum", eventName: "api.called", meterId: "mtr_calls" },
        },
      },
    });

    const response = await callRoute(integration, "/billing/meter-usage", {
      key: "api_calls",
    });

    expect(response.status).toBe(200);
    const result = await response.json();
    // 500 units at 2 cents each: 1000 cents, not 100000.
    expect(result).toMatchObject({
      key: "api_calls",
      currentPeriodUsed: 500,
      chargeSource: "catalog_rate",
      baseSubscriptionAmount: 1500,
      estimatedMeterChargeAmount: 1000,
      estimatedCombinedAmount: 2500,
    });
  });

  it("caps the estimated charge at the configured cap amount", async () => {
    const sdk = createFakeSdk(
      {
        id: "cus_cap",
        activeSubscriptions: [
          {
            id: "sub_2",
            productId: "prod_2",
            status: "active",
            createdAt: new Date("2026-08-01T00:00:00Z"),
            currentPeriodEnd: new Date("2026-09-01T00:00:00Z"),
            amount: 0,
            currency: "usd",
            meters: [{ meterId: "mtr_capped", consumedUnits: 5000, creditedUnits: 0 }],
          },
        ],
        activeMeters: [
          { meterId: "mtr_capped", consumedUnits: 5000, creditedUnits: 0, balance: 0 },
        ],
      },
      {
        prices: [
          {
            amountType: "metered_unit",
            meterId: "mtr_capped",
            unitAmount: "2",
            capAmount: 5000,
            meter: { name: "API calls" },
          },
        ],
      },
    );
    const integration = polar({
      instance: sdk as unknown as PolarIntegrationInstance,
      billing: {
        resolveOwner: () => ({ kind: "user", id: "cap-user" }),
        products: {
          pro: { kind: "subscription", planId: "pro", productId: "prod_2" },
        },
        plans: { pro: {} },
        meters: {
          api_calls: { aggregation: "sum", eventName: "api.called", meterId: "mtr_capped" },
        },
      },
    });

    const response = await callRoute(integration, "/billing/meter-usage", {
      key: "api_calls",
    });

    expect(response.status).toBe(200);
    const result = await response.json();
    // 5000 units at 2 cents is 10000 cents, capped at 5000. Before the fix the
    // uncapped estimate (1,000,000) pinned every reading at the cap.
    expect(result.estimatedMeterChargeAmount).toBe(5000);
  });
});
