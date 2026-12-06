import { describe, expect, it } from "vitest";
import { createEndpoint } from "../api/endpoint";
import { invokeAPIRouteEndpoint } from "../api/runtime";
import { notFound, permanentRedirect, redirect } from "../navigation-errors";
import { createFarmTestHarness } from "../testing";

// A handler, or a helper it calls (auth.user({ required: true }), TanStack AI's
// chatParamsFromRequest), may throw a Response to end the request with it, or call redirect() or
// notFound(). Pages and middleware already answer those; API routes answered them with a 500.
describe("a Response, redirect() or notFound() thrown by an API route", () => {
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

  it("answers redirect() and permanentRedirect() with their status and Location", async () => {
    const GET = () => redirect("/login");
    const temporary = await invokeAPIRouteEndpoint(GET, new Request("https://farm.test/api/me"));
    expect(temporary.status).toBe(307);
    expect(temporary.headers.get("location")).toBe("/login");

    const moved = createEndpoint("/api/old", { method: "GET" }, async () =>
      permanentRedirect("/api/new"),
    );
    const permanent = await invokeAPIRouteEndpoint(moved, new Request("https://farm.test/api/old"));
    expect(permanent.status).toBe(308);
    expect(permanent.headers.get("location")).toBe("/api/new");
  });

  it("answers notFound() with the JSON 404 an unknown API path gets", async () => {
    const GET = () => notFound();
    const response = await invokeAPIRouteEndpoint(GET, new Request("https://farm.test/api/item"));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Not Found" });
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
