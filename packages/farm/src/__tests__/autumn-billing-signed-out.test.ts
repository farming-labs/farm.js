// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { FarmIntegrationHandlerContext } from "../integrations";
import {
  autumn,
  type AutumnIntegrationInstance,
} from "../../../farm-integrations/src/autumn/index";

function createContext(request: Request, instance: unknown): FarmIntegrationHandlerContext {
  const req = {
    get: () => undefined,
    set() {},
    has: () => false,
    delete: () => false,
    clear() {},
    snapshot: () => new Map<string, unknown>(),
  };
  const url = new URL(request.url);
  return {
    request,
    requestId: "req_test",
    url,
    pathname: url.pathname,
    method: request.method,
    params: {},
    input: {},
    data: {},
    integration: { category: "payment", slot: "payment", type: "autumn", instance },
    route: { kind: "route", path: url.pathname, methods: [request.method] },
    req,
    requestContext: req,
    config: {} as FarmIntegrationHandlerContext["config"],
    isDev: true,
    isProd: false,
  };
}

function createSignedOutBilling() {
  const getOrCreate = vi.fn();
  const integration = autumn({
    instance: {
      customers: { getOrCreate },
      plans: { get: vi.fn(), list: vi.fn(async () => ({ list: [] })) },
    } as unknown as AutumnIntegrationInstance,
    billing: {
      resolveOwner: () => null,
      products: { pro: { kind: "subscription", planId: "pro", autumn: { planId: "pro_plan" } } },
      meters: { api: { aggregation: "sum", featureId: "api" } },
    },
  });
  return { integration, getOrCreate };
}

describe("autumn billing for a signed-out caller", () => {
  it.each([
    ["/billing/usage", { key: "api" }],
    ["/billing/meter-usage", { key: "api" }],
    ["/billing/report-usage", { key: "api", quantity: 1, idempotencyKey: "job-1" }],
    ["/billing/check", { key: "api" }],
    ["/billing/checkout", { productId: "pro" }],
    ["/billing/portal", {}],
  ])("answers POST %s with 401", async (path, body) => {
    const { integration, getOrCreate } = createSignedOutBilling();
    const route = integration.routes.find(
      (candidate) => candidate.path === path && candidate.method === "POST",
    )!;
    const request = new Request(`http://example.com${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    const response = await route.handler(request, createContext(request, integration.instance));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: "You need to sign in before using Autumn billing.",
    });
    expect(getOrCreate).not.toHaveBeenCalled();
  });

  it("still answers status with the free plan", async () => {
    const { integration } = createSignedOutBilling();
    const route = integration.routes.find(
      (candidate) => candidate.path === "/billing/status" && candidate.method === "GET",
    )!;
    const request = new Request("http://example.com/billing/status");

    const response = await route.handler(request, createContext(request, integration.instance));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ owner: null, planId: "free", status: "free" });
  });
});
