// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  unkey,
  type UnkeyClient,
  type UnkeyProtectionOptions,
} from "../../../farm-unkey/src/index";
import { dispatchIntegrationRequest, dispatchIntegrationRequests } from "../integrations";
import { getRequestContext } from "../request-context";

const runtime = { config: {}, isDev: false, isProd: true };
const protectedUrl = "https://app.example.com/api/private";

function setup(protection?: UnkeyProtectionOptions) {
  const instance = {
    verifyKey: vi.fn<UnkeyClient["verifyKey"]>().mockResolvedValue({ valid: true }),
    createKey: vi
      .fn<UnkeyClient["createKey"]>()
      .mockResolvedValue({ keyId: "test-id", key: "test-key" }),
    updateKey: vi.fn<UnkeyClient["updateKey"]>().mockResolvedValue({}),
    revokeKey: vi.fn<UnkeyClient["revokeKey"]>().mockResolvedValue({}),
    deleteKey: vi.fn<UnkeyClient["deleteKey"]>().mockResolvedValue({}),
  };
  const integration = unkey({ instance, protectedRoutes: ["/api/private"], protection });
  return {
    instance,
    integration,
    dispatch(request: Request) {
      return dispatchIntegrationRequests({ unkey: integration }, runtime, request, {
        currentRequest: request,
      });
    },
  };
}

afterEach(() => vi.restoreAllMocks());

describe("Unkey protected routes", () => {
  it("verifies keys with the fetch given to the integration, and logs why that failed", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data: { valid: true, keyId: "key-id" } }))
      .mockRejectedValueOnce(
        Object.assign(
          new TypeError("fetch failed for test-key", {
            cause: Object.assign(new Error("no route to Unkey"), { code: "ENOTFOUND" }),
          }),
          { request: { headers: { authorization: "Bearer test" }, body: "test-key" } },
        ),
      );
    const integration = unkey({ rootKey: "test", fetch, protectedRoutes: ["/api/private"] });
    const send = () => {
      const request = new Request(protectedUrl, { headers: { "x-api-key": "test-key" } });
      return dispatchIntegrationRequests({ unkey: integration }, runtime, request, {
        currentRequest: request,
      });
    };

    expect((await send()).response).toBeNull();
    expect(error).not.toHaveBeenCalled();

    expect((await send()).response?.status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(2);
    // Neither key is logged, also when the error carries the whole request.
    expect(error.mock.calls).toEqual([
      [
        "[Farm.js] Unkey could not verify an API key: TypeError: fetch failed for [redacted], " +
          "caused by Error: no route to Unkey (ENOTFOUND)",
      ],
    ]);
  });

  it.each([
    { callback: "onVerified", valid: true },
    { callback: "onDenied", valid: false },
  ])("does not report an error in $callback as a failed verification", async (testCase) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const callback = vi.fn(() => {
      throw new Error("the database is down");
    });
    const { instance, dispatch } = setup({ [testCase.callback]: callback });
    instance.verifyKey.mockResolvedValue({ valid: testCase.valid });

    const request = new Request(protectedUrl, { headers: { "x-api-key": "test-key" } });
    await expect(dispatch(request)).rejects.toThrow("the database is down");
    expect(callback).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();
  });

  describe.each([
    { code: "MISSING_KEY", status: 401, result: undefined },
    { code: "INVALID", status: 401, result: { valid: false } },
    { code: "EXPIRED", status: 401, result: { valid: false, code: "EXPIRED" } },
    { code: "RATE_LIMITED", status: 429, result: { valid: false, code: "RATE_LIMITED" } },
    { code: "VERIFY_ERROR", status: 401, result: new Error("Verification unavailable") },
  ])("$code", ({ code, status, result }) => {
    async function dispatchDenied(onDenied?: UnkeyProtectionOptions["onDenied"]) {
      const { instance, dispatch } = setup({ onDenied });
      const request = new Request(protectedUrl);
      if (result) {
        request.headers.set("x-api-key", "test-key");
        if (result instanceof Error) instance.verifyKey.mockRejectedValue(result);
        else instance.verifyKey.mockResolvedValue(result);
      }
      const { response } = await dispatch(request);
      expect(instance.verifyKey).toHaveBeenCalledTimes(result ? 1 : 0);
      return response;
    }

    it("returns the default status and error code", async () => {
      const response = await dispatchDenied();
      expect(response?.status).toBe(status);
      expect(await response!.json()).toMatchObject({ code });
    });

    it("passes the denial reason to onDenied and uses its response", async () => {
      const onDenied = vi.fn(() => new Response("Custom denial", { status: 403 }));
      const response = await dispatchDenied(onDenied);
      expect(onDenied).toHaveBeenCalledExactlyOnceWith(
        expect.any(Request),
        expect.anything(),
        result && !(result instanceof Error) ? result : { valid: false, code },
      );
      expect(response?.status).toBe(403);
      expect(await response!.text()).toBe("Custom denial");
    });
  });

  it.each<[string, Record<string, string>, UnkeyProtectionOptions["headers"], string]>([
    [
      "Bearer authorization first",
      { authorization: "bEaReR primary", "x-api-key": "fallback" },
      undefined,
      "primary",
    ],
    ["raw authorization", { authorization: "raw-key" }, undefined, "raw-key"],
    ["x-api-key alone", { "x-api-key": "fallback" }, undefined, "fallback"],
    ["a custom header", { authorization: "ignored", "x-token": "custom" }, "x-token", "custom"],
    [
      "custom header order",
      { "x-first": "first", "x-second": "second" },
      ["x-second", "x-first"],
      "second",
    ],
  ])("verifies the key from %s", async (_name, headers, configuredHeaders, key) => {
    const { instance, dispatch } = setup({ headers: configuredHeaders });
    const { response } = await dispatch(new Request(protectedUrl, { headers }));
    expect(response).toBeNull();
    expect(instance.verifyKey).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key }));
  });

  it.each([undefined, "verifiedKey"])(
    "stores the verified identity with contextKey %s",
    async (contextKey) => {
      const { instance, dispatch } = setup({ contextKey });
      const result = { valid: true, keyId: "test-id", identity: { externalId: "owner-id" } };
      instance.verifyKey.mockResolvedValue(result);
      const request = new Request(protectedUrl, { headers: { "x-api-key": "test-key" } });
      const { response } = await dispatch(request);
      expect(response).toBeNull();
      expect(getRequestContext(request, contextKey ?? "unkey")).toEqual(result);
      expect(getRequestContext(request, "apiKey")).toEqual(result);
      expect(getRequestContext(request, "apiKeyId")).toBe(result.keyId);
      expect(getRequestContext(request, "apiKeyOwnerId")).toBe(result.identity.externalId);
      if (contextKey) expect(getRequestContext(request, "unkey")).toBeUndefined();
    },
  );
});

function managementRequest(route: string, body: object) {
  return new Request(`https://app.example.com/api/unkey/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Unkey server-only management routes", () => {
  it.each([
    ["create", { apiId: "test-api" }],
    ["verify", { key: "test-key" }],
    ["update", { keyId: "test-id", name: "updated" }],
    ["revoke", { keyId: "test-id" }],
    ["delete-key", { keyId: "test-id" }],
  ] as const)("returns 404 for a public POST to %s before calling Unkey", async (route, body) => {
    const { instance, dispatch } = setup();
    const { response } = await dispatch(managementRequest(route, body));
    expect(response?.status).toBe(404);
    for (const method of Object.values(instance)) expect(method).not.toHaveBeenCalled();
  });

  it("allows an internal create request", async () => {
    const { integration, instance } = setup();
    const body = { apiId: "test-api" };
    const response = await dispatchIntegrationRequest(
      { ...runtime, integration },
      managementRequest("create", body),
      { internal: true },
    );
    expect(response?.status).toBe(200);
    expect(await response!.json()).toEqual({ keyId: "test-id", key: "test-key" });
    expect(instance.createKey).toHaveBeenCalledExactlyOnceWith(body);
  });
});
