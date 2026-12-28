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

function createIntegration() {
  const sdk = {
    customers: {
      getStateExternal: vi.fn(async () => null),
    },
    products: {
      get: vi.fn(async () => ({ prices: [] })),
    },
    checkouts: {
      create: vi.fn(async (input: { products: string[] }) => ({
        id: `chk_${input.products[0]}`,
        url: `https://polar.sh/checkout/chk_${input.products[0]}`,
      })),
    },
  };
  const integration = polar({
    instance: sdk as unknown as PolarIntegrationInstance,
    billing: {
      resolveOwner: () => ({ kind: "user", id: "checkout-user" }),
      plans: { pro: { features: { pro: true } } },
      products: {
        proMonthly: { kind: "subscription", planId: "pro", polar: { productId: "prod_pro" } },
        // A grandfathered launch price, hidden from the catalog.
        proLegacy: {
          kind: "subscription",
          planId: "pro",
          public: false,
          polar: { productId: "prod_pro_legacy" },
        },
        // A price the sales team links to directly.
        proPartner: {
          kind: "subscription",
          planId: "pro",
          public: false,
          purchasable: true,
          polar: { productId: "prod_pro_partner" },
        },
      },
    },
  });

  return { sdk, integration };
}

describe("polar billing checkout", () => {
  it("does not sell a hidden product unless it is marked purchasable", async () => {
    const { sdk, integration } = createIntegration();

    const catalog = (await (
      await callRoute(integration, "GET", "/billing/products")
    ).json()) as Array<{ id: string }>;
    expect(catalog.map((product) => product.id)).toEqual(["proMonthly"]);

    const hidden = await callRoute(integration, "POST", "/billing/checkout", {
      productId: "proLegacy",
    });
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).toBe('Unknown Polar product "proLegacy".');
    expect(sdk.checkouts.create).not.toHaveBeenCalled();

    const partner = await callRoute(integration, "POST", "/billing/checkout", {
      productId: "proPartner",
    });
    expect(partner.status).toBe(200);
    const listed = await callRoute(integration, "POST", "/billing/checkout", {
      productId: "proMonthly",
    });
    expect(listed.status).toBe(200);
    expect(sdk.checkouts.create.mock.calls.map(([input]) => input.products)).toEqual([
      ["prod_pro_partner"],
      ["prod_pro"],
    ]);
  });
});
