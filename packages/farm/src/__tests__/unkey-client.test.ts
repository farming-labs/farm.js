// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import { createUnkeyClient, UnkeyAPIError } from "../../../farm-unkey/src/index";

function deleteKeyWithResponse(response: Response) {
  const client = createUnkeyClient({ rootKey: "test", fetch: async () => response });
  return client.deleteKey({ keyId: "key_test" });
}

afterEach(() => vi.unstubAllGlobals());

describe("createUnkeyClient", () => {
  it("calls the global fetch without a receiver, as Cloudflare Workers require", async () => {
    vi.stubGlobal("fetch", function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(Response.json({ data: { valid: true } }));
    });

    const client = createUnkeyClient({ rootKey: "test" });
    await expect(client.verifyKey({ key: "key" })).resolves.toEqual({ valid: true });
  });

  it("reports the v2 error detail and preserves the response metadata", async () => {
    const body = {
      meta: { requestId: "req_test" },
      error: {
        title: "Insufficient Permissions",
        detail: "The root key lacks permission to delete this key.",
        status: 403,
        type: "https://unkey.com/docs/errors/unkey/authorization/insufficient_permissions",
      },
    };
    const request = deleteKeyWithResponse(
      Response.json(body, { status: 403, statusText: "Forbidden" }),
    );

    await expect(request).rejects.toBeInstanceOf(UnkeyAPIError);
    await expect(request).rejects.toMatchObject({
      message: body.error.detail,
      status: 403,
      requestId: body.meta.requestId,
      data: body,
    });
  });

  it("uses the error title when the detail is empty", async () => {
    const response = Response.json(
      { error: { detail: "", title: "Insufficient Permissions" } },
      { status: 403, statusText: "Forbidden" },
    );

    await expect(deleteKeyWithResponse(response)).rejects.toMatchObject({
      message: "Insufficient Permissions",
    });
  });

  it("preserves a plain-text gateway error message", async () => {
    const response = new Response("The upstream service is unavailable.", {
      status: 502,
      statusText: "Bad Gateway",
    });

    await expect(deleteKeyWithResponse(response)).rejects.toMatchObject({
      message: "The upstream service is unavailable.",
    });
  });
});
