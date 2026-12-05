import { describe, expect, it } from "vitest";
import { createEndpoint } from "../api/endpoint";
import { invokeAPIRouteEndpoint } from "../api/runtime";
import { createFarmTestHarness } from "../testing";

// A handler, or a helper it calls (auth.user({ required: true }), TanStack AI's
// chatParamsFromRequest), may throw a Response to end the request with it. Pages already send
// one; API routes answered it with a 500.
describe("a Response thrown by an API route", () => {
  it("is the response of a plain route export", async () => {
    const GET = () => {
      throw Response.json({ code: "FARM_AUTH_REQUIRED" }, { status: 401 });
    };
    const response = await invokeAPIRouteEndpoint(GET, new Request("https://farm.test/api/me"));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code: "FARM_AUTH_REQUIRED" });
  });

  it("is the response of a createEndpoint handler", async () => {
    const endpoint = createEndpoint("/api/chat", { method: "POST" }, async () => {
      throw new Response("not a run", { status: 400, headers: { "x-reason": "body" } });
    });
    const response = await invokeAPIRouteEndpoint(
      endpoint,
      new Request("https://farm.test/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("x-reason")).toBe("body");
    expect(await response.text()).toBe("not a run");
  });

  it("keeps its status and drops its body for HEAD", async () => {
    const HEAD = () => {
      throw new Response("gone", { status: 410 });
    };
    const response = await invokeAPIRouteEndpoint(
      HEAD,
      new Request("https://farm.test/api/item", { method: "HEAD" }),
    );
    expect(response.status).toBe(410);
    expect(await response.text()).toBe("");
  });

  it("still reaches the caller as an error when the value is not a Response", async () => {
    const GET = () => {
      throw new Error("boom");
    };
    await expect(
      invokeAPIRouteEndpoint(GET, new Request("https://farm.test/api/boom")),
    ).rejects.toThrow("boom");
  });

  it("is the response the test harness returns", async () => {
    const GET = () => {
      throw Response.json({ error: "Authentication required" }, { status: 401 });
    };
    const response = await createFarmTestHarness().endpoint(GET, { path: "/api/me" });
    expect(response.status).toBe(401);
  });
});
