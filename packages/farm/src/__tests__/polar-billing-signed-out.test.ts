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

async function callRoute(
  integration: ReturnType<typeof polar>,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
): Promise<Response> {
  const route = integration.routes.find(
    (candidate) => candidate.path === path && candidate.method === method,
  );
  expect(route).toBeTruthy();

  const url = `http://example.com${path}`;
  const request =
    method === "GET"
      ? new Request(url)
      : new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body ?? {}),
        });
  return route!.handler(request, createContext(request, method, path, integration.instance));
}

function createSignedOutIntegration() {
  const sdk = {
    customers: { getStateExternal: vi.fn() },
    events: { ingest: vi.fn() },
    checkouts: { create: vi.fn() },
    customerSessions: { create: vi.fn() },
  };
  const resolveOwner = vi.fn(() => null);
  const integration = polar({
    instance: sdk as unknown as PolarIntegrationInstance,
    billing: {
      resolveOwner,
      products: {
        pro: { kind: "subscription", polar: { productId: "prod_pro" } },
      },
      meters: {
        api: { aggregation: "sum", eventName: "api.called", meterId: "mtr_api" },
      },
    },
  });

  return { sdk, resolveOwner, integration };
}

describe("polar billing for a signed-out caller", () => {
  it.each([
    ["GET", "/billing/status", undefined],
    ["GET", "/billing/features", undefined],
    ["GET", "/billing/limits", undefined],
    ["POST", "/billing/usage", { key: "api" }],
    ["POST", "/billing/meter-usage", { key: "api" }],
    ["POST", "/billing/report-usage", { key: "api", quantity: 1, idempotencyKey: "job-1" }],
    ["POST", "/billing/check", { key: "api" }],
    ["POST", "/billing/checkout", { productId: "pro" }],
    ["POST", "/billing/portal", {}],
  ] as const)("answers %s %s with 401", async (method, path, body) => {
    const { sdk, integration } = createSignedOutIntegration();

    const response = await callRoute(integration, method, path, body);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: "You need to sign in before using Polar billing.",
    });
    expect(sdk.customers.getStateExternal).not.toHaveBeenCalled();
    expect(sdk.events.ingest).not.toHaveBeenCalled();
    expect(sdk.checkouts.create).not.toHaveBeenCalled();
    expect(sdk.customerSessions.create).not.toHaveBeenCalled();
  });

  it("still answers current charges with an empty free-plan summary", async () => {
    const { sdk, resolveOwner, integration } = createSignedOutIntegration();

    const response = await callRoute(integration, "GET", "/billing/current-charges");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      owner: null,
      planId: "free",
      lineItems: [],
    });
    expect(resolveOwner).toHaveBeenCalledTimes(1);
    expect(sdk.customers.getStateExternal).not.toHaveBeenCalled();
  });
});
